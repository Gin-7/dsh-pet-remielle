import assert from 'node:assert/strict'
import { test } from 'node:test'
import { base, createHarness } from './helpers/client-harness.mjs'
import { startHost } from './helpers/host.mjs'

test('unloading the plugin sends a final frame that removes the web pet and subscriptions', async (context) => {
  const host = startHost(context)
  const stream = await host.subscribe()
  const client = createHarness()
  context.after(client.dispose)
  client.send(stream.frames[0])
  assert.equal(client.roots(), 1)
  assert.ok(client.remoteSubs.length > 0)
  host.close()
  assert.equal(stream.closed, true)
  assert.equal(stream.frames.at(-1).kind, 'plugin-gone')
  client.send(stream.frames.at(-1))
  assert.equal(client.roots(), 0)
  assert.equal(client.remoteSubs.length, 0)
})

test('a new boot retires the previous client even if it missed the goodbye frame', () => {
  const client = createHarness()
  client.send({ ...base, bootId: 'old' })
  assert.equal(client.roots(), 1)
  client.send({ ...base, bootId: 'new' })
  assert.equal(client.roots(), 0)
  client.dispose()
})

test('a transient 404 hides the pet, a healthy response restores it and repeated 404s retire it', async (context) => {
  const client = createHarness()
  context.after(client.dispose)
  const root = client.elements.find(element => 'data-rm2-pet-root' in element.attrs)
  client.send(base)
  assert.equal(root.style.display, '')
  await client.pollState(404)
  assert.equal(root.style.display, 'none')
  await client.pollState(200, base)
  assert.equal(root.style.display, '')
  for (let count = 0; count < 4; count++) await client.pollState(404)
  assert.equal(client.roots(), 1)
  await client.pollState(404)
  assert.equal(client.roots(), 0)
})
