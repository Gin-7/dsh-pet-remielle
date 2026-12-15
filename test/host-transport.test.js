import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  advertisedOrigin, listenerOrigin, COMPLETION_ACK_ENDPOINT, STATE_ENDPOINT,
  SESSION_CURRENT_ENDPOINT, SESSION_OPEN_ENDPOINT, THEME_ENDPOINT,
} from '../src/index.js'
import { invoke, startHost } from './helpers/host.mjs'

test('the session bridge forwards only the current approval, never a stale or queued approval', async (context) => {
  const { listeners, routes, subscribe } = startHost(context)
  const sessionId = 'build'
  const session = { header: { id: sessionId } }
  let seq = 0
  const emit = (type, data) => listeners.get('session/event')(session, { seq: ++seq, type, data })
  const approve = approvalId => invoke(routes.get(SESSION_OPEN_ENDPOINT), 'POST', { sessionId, approve: true, approvalId })
  emit('turn/start', { turn: 1 })
  emit('tool/call', { callId: 'tool-A', name: 'read' })
  emit('tool/call', { callId: 'tool-B', name: 'edit' })
  const observer = await subscribe('?client=pet')
  emit('approval/asked', { id: 'A', callId: 'tool-A', toolName: 'read' })
  assert.equal(observer.frames.at(-1).sessions[0].approvalCallId, 'tool-A')
  assert.equal(observer.frames.at(-1).sessions[0].approvalId, 'A')
  emit('approval/asked', { id: 'B', callId: 'tool-B', toolName: 'edit' })
  assert.equal(observer.frames.at(-1).sessions[0].approvalId, undefined)
  assert.equal((await approve('A')).status, 409)
  emit('approval/decided', { id: 'B', outcome: 'cancelled' })
  assert.equal(observer.frames.at(-1).sessions[0].approvalId, 'A')
  emit('approval/decided', { id: 'A', outcome: 'cancelled' })
  emit('approval/asked', { id: 'first', toolName: 'bash' })
  assert.equal((await approve('first')).body.delivered, false)
  emit('approval/decided', { id: 'first', outcome: 'cancelled' })
  emit('approval/asked', { id: 'second', toolName: 'bash' })

  const browser = await subscribe()
  assert.equal(browser.frames[0].sessions[0].approvalId, 'second')
  assert.equal((await approve()).status, 409)
  assert.equal((await approve('first')).status, 409)
  assert.deepEqual(browser.actions(), [])
  assert.deepEqual((await approve('second')).body, { ok: true, delivered: true })
  assert.deepEqual(observer.actions(), [])
  assert.deepEqual(browser.actions(), [{
    protocolVersion: 1, kind: 'session-action', sessionId, approve: true, approvalId: 'second', completed: false,
  }])

  const ask = listeners.get('user-questions/request')
  const question = id => ({ id, detail: 'private detail', intent: { kind: 'approval' } })
  const agent = { session }
  const current = () => observer.frames.at(-1).sessions[0]
  await ask({ agent, questions: [question('other')] }, () => assert.equal(current().approvalId, 'second'))
  const controller = new AbortController()
  const answer = Promise.withResolvers()
  let calls = 0
  const waiting = ask({ agent, signal: controller.signal, questions: [question('cua-app-access')] }, () => {
    calls++
    return answer.promise
  })
  assert.match(current().message, /应用访问/)
  await ask({ agent, questions: [question('cua-system-input')] }, async () => {
    assert.match(current().message, /系统输入/)
    assert.equal(current().approvalId, undefined)
    assert.doesNotMatch(JSON.stringify(current()), /private detail/)
    assert.equal((await approve('second')).status, 409)
    await invoke(routes.get(SESSION_OPEN_ENDPOINT), 'POST', { sessionId })
    assert.equal(browser.actions().at(-1).approve, false)
  })
  assert.match(current().message, /应用访问/)
  controller.abort()
  assert.equal(current().approvalId, 'second')
  answer.resolve('host answer')
  assert.equal(await waiting, 'host answer')
  assert.equal(calls, 1)
  await ask({ agent, questions: [question('cua-app-access')] }, () => {
    listeners.get('session/disposed')(session)
    assert.equal(current(), undefined)
  })
})

test('only a browser can consume the latest offline navigation, exactly once', async (context) => {
  const { listeners, routes, subscribe } = startHost(context)
  await subscribe('?client=pet')
  const open = routes.get(SESSION_OPEN_ENDPOINT)
  assert.equal((await invoke(open, 'POST', { sessionId: 'unknown' })).status, 403)
  for (const sessionId of ['older', 'latest']) {
    listeners.get('session/event')({ header: { id: sessionId } }, { seq: 1, type: 'turn/start', data: { turn: 1 } })
    const result = await invoke(open, 'POST', { sessionId, completed: true })
    assert.equal(result.body.delivered, false)
  }
  assert.deepEqual((await subscribe('?client=pet')).actions(), [])
  assert.deepEqual((await subscribe()).actions(), [{
    protocolVersion: 1, kind: 'session-action', sessionId: 'latest', approve: false, completed: true,
  }])
  assert.equal((await invoke(open, 'POST', { sessionId: 'older' })).body.delivered, true)
  assert.deepEqual((await subscribe()).actions(), [])
})

test('current session and theme survive a hidden tab and expire without a heartbeat', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: 10_000 })
  const { routes } = startHost(context)
  const state = async () => (await invoke(routes.get(STATE_ENDPOINT))).body
  async function report(clientId, sessionId, theme) {
    assert.equal((await invoke(routes.get(SESSION_CURRENT_ENDPOINT), 'POST', { clientId, sessionId })).status, 200)
    assert.equal((await invoke(routes.get(THEME_ENDPOINT), 'POST', { clientId, theme })).status, 200)
  }
  await report('tab-a', 'older', 'light')
  context.mock.timers.tick(1)
  await report('tab-b', 'visible', 'dark')
  await report('tab-a', '', '')
  const visible = await state()
  assert.equal(visible.currentSessionId, 'visible')
  assert.equal(visible.hostTheme, 'dark')
  context.mock.timers.tick(600_001)
  const expired = await state()
  assert.equal('currentSessionId' in expired, false)
  assert.equal('hostTheme' in expired, false)
  await report(undefined, 'legacy', 'light')
  const legacy = await state()
  assert.equal(legacy.currentSessionId, 'legacy')
  assert.equal(legacy.hostTheme, 'light')
  await report(undefined, '', null)
  assert.equal((await state()).hostTheme, undefined)
})

test('session and theme routes require POST and valid payloads', async (context) => {
  const { routes } = startHost(context)
  for (const [path, invalid] of [
    [COMPLETION_ACK_ENDPOINT, {}], [SESSION_OPEN_ENDPOINT, {}],
    [SESSION_CURRENT_ENDPOINT, { sessionId: 42 }], [THEME_ENDPOINT, { theme: 'Dark' }],
  ]) {
    const handler = routes.get(path)
    assert.equal((await invoke(handler)).status, 405, path)
    assert.equal((await invoke(handler, 'POST', invalid)).status, 400, path)
    assert.equal((await invoke(handler, 'POST', invalid, { origin: 'https://other.example' })).status, 403, path)
  }
})

test('desktop uses the listener origin and browser navigation prefers the public URL', () => {
  const listener = listenerOrigin({ webServer: { getOrigin: () => 'https://[::1]:8443' } }, 3080)
  assert.equal(listener, 'https://[::1]:8443')
  assert.equal(advertisedOrigin({ get: () => ({ getAdvertisedUrl: () => 'https://pet.example.com' }) }, listener), 'https://pet.example.com')
  assert.equal(advertisedOrigin({ get: () => undefined }, listener), listener)
  assert.equal(advertisedOrigin({ get() { throw new Error('disposed') } }, listener), listener)
  assert.equal(listenerOrigin({ webServer: { getOrigin() { throw new Error('unbound') } } }, 3080), 'http://127.0.0.1:3080')
  assert.equal(listenerOrigin({ webServer: { getOrigin: () => 'bad' } }, 3080), 'http://127.0.0.1:3080')
  assert.equal(listenerOrigin({ webServer: {} }, 70000), '')
})
