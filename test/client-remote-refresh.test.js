import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHarness } from './helpers/client-harness.mjs'

const ACCOUNT_EVENTS = [
  'credentials/record-updated',
  'deepseek-account/session-expired',
  'deepseek-account/model-sign-in-required',
]

test('重挂载后每个账号事件只刷新一次余额，卸载后停止刷新', () => {
  const harness = createHarness()
  harness.emitRemote('credentials/record-updated')
  harness.applyAgain()
  let refreshes = 0
  harness.window.__petBalance = { refresh() { refreshes++ } }
  for (const name of ACCOUNT_EVENTS) {
    const before = refreshes
    harness.emitRemote(name)
    assert.equal(refreshes, before + 1, name)
  }
  harness.emitRemote('credentials/reference-updated')
  assert.equal(refreshes, ACCOUNT_EVENTS.length, '设置页令牌事件不应刷新余额')
  harness.dispose()
  assert.deepEqual(harness.remoteSubs, [])
  harness.emitRemote('deepseek-account/session-expired')
  assert.equal(refreshes, ACCOUNT_EVENTS.length)
})
