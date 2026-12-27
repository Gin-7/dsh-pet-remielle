import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHarness } from './helpers/client-harness.mjs'

const ACCOUNT_EVENTS = [
  'credentials/record-updated',
  'deepseek-account/session-expired',
  'deepseek-account/model-sign-in-required',
]

test('宿主账号事件和主题独立于 remote，普通登录进度、重复主题不刷新，重挂载正确释放', async () => {
  const listeners = new Map()
  const harness = createHarness('other', true, {}, true, {
    remote: null,
    theme: { getTheme: () => ({ active: { colorScheme: 'dark' } }) },
    on(name, listener) {
      assert.ok(!listeners.has(name))
      listeners.set(name, listener)
      return () => listeners.delete(name)
    },
  })
  const themes = () => harness.fetches.filter(f => f.url.endsWith('/theme')).map(f => JSON.parse(f.options.body).theme)
  assert.deepEqual(themes(), ['dark'])
  const update = listeners.get('theme/change')
  update({ active: { colorScheme: 'dark' } })
  update({ active: { colorScheme: 'light' } })
  assert.deepEqual(themes(), ['dark', 'light'])
  const calls = []
  harness.window.__petBalance = { subscribe() {}, refresh({ accountChanged }) { calls.push(accountChanged) } }
  listeners.get('account-ui/change')({}, false)
  listeners.get('account-ui/change')({}, true)
  await listeners.get('account-ui/refresh')()
  assert.deepEqual(calls, [true, false])
  harness.applyAgain()
  assert.equal(listeners.size, 3)
  harness.dispose()
  assert.equal(listeners.size, 0)
})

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
  assert.equal(refreshes, ACCOUNT_EVENTS.length, '缺少凭据名时不应刷新余额')
  harness.emitRemote('credentials/record-updated', 'unrelated/default')
  harness.emitRemote('credentials/record-updated', 'deepseek-account-platform/default')
  harness.emitRemote('credentials/reference-updated', 'DEEPSEEK_API_KEY')
  assert.equal(refreshes, ACCOUNT_EVENTS.length + 2)
  harness.dispose()
  assert.deepEqual(harness.remoteSubs, [])
  harness.emitRemote('deepseek-account/session-expired')
  assert.equal(refreshes, ACCOUNT_EVENTS.length + 2)
})
