import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createStreamHub } from '../src/index.js'

function stubRes(writable = true) {
  return Object.assign(new EventEmitter(), {
    writes: [],
    writableLength: 0,
    write(chunk) { this.writes.push(String(chunk)); return writable },
    end() { this.closed = true },
  })
}

test('subscriber limits and notifications distinguish browser and pet clients', (context) => {
  context.mock.timers.enable({ apis: ['setInterval'] })
  const counts = []
  const hub = createStreamHub({
    serve: () => ({ state: 'IDLE' }),
    maxClients: 3,
    maxClientsPerSource: 2,
    onClientsChanged: () => counts.push([hub.size, hub.webSize]),
  })
  const web = stubRes()
  const pet = { client: 'pet' }
  assert.equal(hub.add(web), true)
  const other = stubRes()
  assert.equal(hub.add(other), true)
  assert.equal(hub.add(stubRes()), false, '网页端达到上限')
  assert.equal(hub.add(stubRes(), pet), true)
  assert.equal(hub.add(stubRes(), pet), false, '总连接数达到上限')
  context.mock.timers.tick(25_000)
  assert.equal(web.writes.at(-1), ': ping\n\n')
  web.emit('close')
  assert.equal(hub.add(stubRes(), pet), true)
  other.emit('close')
  assert.equal(hub.add(stubRes(), pet), false, '桌宠端达到上限')
  hub.close()
  assert.deepEqual(counts, [[1, 1], [2, 2], [3, 2], [2, 1], [3, 1], [2, 0], [0, 0]])
})

test('oversized frames and stalled subscribers are dropped while a draining subscriber recovers', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  let snapshot = { message: 'x'.repeat(65) }
  const hub = createStreamHub({
    serve: () => snapshot,
    maxBufferedBytes: 64,
    slowClientTimeoutMs: 5,
  })
  const large = stubRes()
  const slow = stubRes(false)
  assert.equal(hub.add(large), false)
  assert.equal(large.closed, true)
  snapshot = { state: 'IDLE' }
  assert.equal(hub.add(slow), true)
  const recovering = stubRes(false)
  assert.equal(hub.add(recovering), true)
  hub.broadcast()
  recovering.emit('drain')
  context.mock.timers.tick(5)
  assert.equal(slow.closed, true)
  assert.equal(hub.size, 1)
  recovering.write = () => { throw new Error('disconnected') }
  assert.equal(hub.notify({ kind: 'session-action' }), 0)
  assert.equal(hub.size, 0)
  hub.close()
})
