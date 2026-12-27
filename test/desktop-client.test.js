import assert from 'node:assert/strict'
import { test } from 'node:test'
import { base, createHarness } from './helpers/client-harness.mjs'

test('桌面一次性导航等待服务或目录，完成卡仅在选中后确认，审批不跟随重试', () => {
  const items = {}
  const pending = { kind: 'session-action', sessionId: 'new', completed: true }
  const opened = []
  const workspace = { openSession(id) {
    if (!items[id]) throw new Error('sessions.retain: unknown session ' + id)
    opened.push(id)
  } }
  const services = { uiWorkspace: undefined }
  const h = createHarness('first', true, items, true, services)
  const acks = () => h.fetches.filter(f => f.url.endsWith('/completion/ack'))
  h.send(base)
  h.send(pending)
  services.uiWorkspace = workspace
  h.flushTitleTimers()
  assert.deepEqual(opened, [])
  items.new = { id: 'new' }
  h.select('first')
  assert.deepEqual(opened, ['new'])
  assert.equal(acks().length, 0)
  h.select('new')
  h.flushTitleTimers()
  assert.equal(acks().length, 1)
  assert.deepEqual(opened, ['new'])
  services.uiWorkspace = undefined
  h.send({ ...pending, approve: true, approvalId: 'old' })
  services.uiWorkspace = workspace
  h.select('first')
  h.flushTitleTimers()
  assert.deepEqual(opened, ['new'])
  h.dispose()
})

test('普通导航可由新导航、用户输入、页面离开、超时和实例卸载取消', context => {
  context.mock.timers.enable({ apis: ['Date'], now: 1000 })
  for (const event of ['pointerdown', 'keydown', 'pagehide', 'timeout', 'dispose', 'replace', 'ready']) {
    const opened = []
    const services = { uiWorkspace: undefined }
    const h = createHarness('first', true, {}, true, services)
    h.send({ kind: 'session-action', sessionId: 'old' })
    if (event === 'timeout') context.mock.timers.tick(5100)
    else if (event === 'dispose') h.dispose()
    else if (event === 'replace') h.send({ kind: 'session-action', sessionId: 'next' })
    else if (event !== 'ready') h.dispatchWindowEvent(event)
    services.uiWorkspace = { openSession: id => opened.push(id) }
    h.flushTitleTimers()
    h.select('first')
    assert.deepEqual(opened, event === 'replace' ? ['next'] : event === 'ready' ? ['old'] : [], event)
    h.dispose()
  }
})

test('同一标签页定期续报主题和前台会话，往返缓存恢复时立即重读，卸载后停止', () => {
  let colorScheme = 'dark'
  const h = createHarness('first', true, {}, true, {
    theme: { getTheme: () => ({ active: { colorScheme } }) },
    on: () => () => {},
  })
  const tick = () => h.tickInterval(5 * 60 * 1000)
  const reports = suffix => h.fetches.filter(r => r.url.endsWith(suffix)).map(r => JSON.parse(r.options.body))
  const sessions = () => reports('/session/current').map(v => v.sessionId)
  const themes = () => reports('/theme').map(v => v.theme)
  const id = reports('/session/current')[0].clientId
  h.dispatchWindowEvent('pageshow')
  for (let i = 0; i < 3; i++) tick()
  assert.deepEqual(sessions(), Array(4).fill('first'))
  assert.deepEqual(themes(), Array(4).fill('dark'))
  h.setFocus(false)
  tick()
  assert.equal(sessions().length, 4)
  h.setFocus(true)
  h.setPanelActive(true)
  tick()
  assert.equal(sessions().length, 5)
  h.setPanelActive(false)
  h.setVisibility('hidden')
  tick()
  assert.equal(sessions().length, 6)
  h.setVisibility('visible')
  h.dispatchWindowEvent('pagehide')
  const before = [themes().length, sessions().length]
  colorScheme = 'light'
  h.select('next')
  tick()
  assert.deepEqual([themes().length, sessions().length], before)
  h.dispatchWindowEvent('pageshow', { persisted: true })
  assert.deepEqual(reports('/theme').at(-1), { clientId: id, theme: 'light' })
  assert.deepEqual(reports('/session/current').at(-1), { clientId: id, sessionId: 'next' })
  h.dispose()
  h.dispatchWindowEvent('pageshow', { persisted: true })
  tick()
  assert.deepEqual([themes().length, sessions().length], before.map(n => n + 1))
})

test('离开时浏览器拒收 Beacon 会退回 keepalive，恢复时重新发送同一主题和会话', () => {
  const h = createHarness('first')
  h.navigator.sendBeacon = () => false
  h.dispatchWindowEvent('pagehide')
  const last = suffix => h.fetches.findLast(req => req.url.endsWith(suffix)).options
  assert.equal(last('/theme').keepalive, true)
  assert.equal(last('/session/current').keepalive, true)
  assert.equal(JSON.parse(last('/theme').body).theme, '')
  assert.equal(JSON.parse(last('/session/current').body).sessionId, '')
  h.dispatchWindowEvent('pageshow', { persisted: true })
  assert.ok(JSON.parse(last('/theme').body).theme)
  assert.equal(JSON.parse(last('/session/current').body).sessionId, 'first')
  h.dispose()
})
