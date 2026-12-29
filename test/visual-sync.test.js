import assert from 'node:assert/strict'
import { test } from 'node:test'
import visualSync from '../src/visual-sync.cjs'

const snapshot = (visualRevision, scale, opacity = 1, bootId = 'a') => ({ bootId, visualRevision, scale, opacity })

test('表单两项只合读一次，断线、写前轮询和同值推送都不提前结束预览', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  let reads = 0
  const sync = visualSync.create({ save: () => true, refresh() { reads++ } })
  sync.receive(snapshot(1, 1))
  const early = sync.beginRead()
  sync.edit('scale', 1.25)
  sync.edit('opacity', 0.6)
  await sync.flush()
  sync.beginRead()(null)
  context.mock.timers.tick(30000)
  assert.equal(reads, 1)
  sync.receive(snapshot(2, 1.25, 0.6))
  early(snapshot(3, 0.8))
  assert.deepEqual(sync.getSnapshot(), { scale: 1.25, opacity: 0.6 })
  // 读取时外部又改过一次，两者中取版本更新的状态。
  const retry = sync.beginRead()
  sync.receive(snapshot(5, 1.5, 0.9))
  retry(snapshot(4, 1.25, 0.6), true)
  assert.deepEqual(sync.getSnapshot(), { scale: 1.5, opacity: 0.9 })
})

test('保存超时只核实一次，迟到回执和卸载后的结果不影响下一批', async context => {
  const clock = context.mock.timers
  clock.enable({ apis: ['setTimeout'] })
  const writes = []
  let reads = 0
  const sync = visualSync.create({
    save(patch, signal) {
      const request = Promise.withResolvers()
      writes.push({ signal, ...request })
      return request.promise
    },
    refresh() { reads++ },
  })
  sync.receive(snapshot(0, 1))
  sync.edit('opacity', 0.5)
  const first = sync.flush()
  clock.tick(30000)
  assert.ok(writes[0].signal.aborted)
  assert.equal(sync.getSnapshot().opacity, 0.5)
  sync.beginRead()({ ...snapshot(0, 1), visualPending: true })
  assert.equal(sync.getSnapshot().opacity, 0.5)
  sync.beginRead()(snapshot(1, 1, 0.7))
  assert.equal(sync.getSnapshot().opacity, 0.7)
  sync.edit('opacity', 0.9)
  const second = sync.flush()
  writes[0].resolve(true)
  await first
  assert.equal(sync.getSnapshot().opacity, 0.9)
  sync.dispose()
  assert.ok(writes[1].signal.aborted)
  writes[1].resolve(false)
  await second
  assert.equal(reads, 1)
})

test('宿主重启后从低版本重新计数，忽略旧宿主未完成的保存和轮询', async () => {
  const request = Promise.withResolvers()
  const sync = visualSync.create({ save: () => request.promise })
  sync.receive(snapshot(7, 1.25))
  const oldRead = sync.beginRead()
  sync.edit('scale', 1.5)
  const write = sync.flush()
  sync.receive(snapshot(1, 0.8, 1, 'b'))
  oldRead(snapshot(8, 1.5), true)
  request.resolve({ ok: true, json: async () => snapshot(8, 1.5) })
  await write
  assert.equal(sync.getSnapshot().scale, 0.8)
})
