import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { test } from 'node:test'
import { createContext, runInContext } from 'node:vm'
import channelApi from '../../src/desktop-channel.cjs'
import { DesktopWindow } from '../../src/desktop-window.js'
import { setSelfUpdateHooks, updateHandler } from '../../src/self-update.js'
import {
  ASSETS_PREFIX, CONFIG_ENDPOINT, createBrowserHandoff, createSessionOpenHandler, DESKTOP_ENDPOINT,
  DESKTOP_READY_TIMEOUT_MS, dispatchDesktopRoute, PET_VIEW_ENDPOINT, SESSION_OPEN_ENDPOINT, STATE_ENDPOINT, STREAM_ENDPOINT,
} from '../../src/index.js'
import { invoke, startHost } from '../helpers/host.mjs'

const { DESKTOP_ORIGIN, OPEN_WEB_PATH, READY_PATH, SESSION_WINDOW_PATH, openDesktopChannel, requestDesktopChannel, isDesktopRequest } = channelApi

async function connect(context) {
  const config = { scale: 1 }
  const host = startHost(context, {}, config)
  const channel = openDesktopChannel((req, res) => {
    assert.ok(isDesktopRequest(req))
    return dispatchDesktopRoute(host.routes, req, res)
  }, console)
  context.after(() => channel.close())
  await channel.ready
  const render = (path, method = 'GET', body) => requestDesktopChannel(channel,
    new Request(DESKTOP_ORIGIN + path, { method, body: JSON.stringify(body) }), { renderer: true })
  return { channel, config, host, render }
}

test('网页开启桌面模式或热重载插件后，桌面配置写入不继承启动时的 HMR 事务', async context => {
  const previous = process.env.DSH_PET_ELECTRON
  process.env.DSH_PET_ELECTRON = process.execPath
  context.after(() => {
    if (previous === undefined) delete process.env.DSH_PET_ELECTRON
    else process.env.DSH_PET_ELECTRON = previous
  })
  const executing = new AsyncLocalStorage()
  let channel
  context.mock.method(DesktopWindow.prototype, 'start', function () { channel = this.channel })
  for (const desktopMode of [false, true]) {
    channel = undefined
    const config = { desktopMode }
    const start = () => startHost(context, { hmr: { executing } }, config)
    const host = desktopMode ? executing.run(true, start) : start()
    const update = host.settings.update
    host.settings.update = (...args) => {
      if (executing.getStore()) throw new Error('HMR transactions cannot be nested')
      return executing.run(true, () => update(...args))
    }
    if (!desktopMode) host.settings.update('dsh-pet-remielle', { desktopMode: true })
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(channel)
    const response = await requestDesktopChannel(channel, new Request(DESKTOP_ORIGIN + CONFIG_ENDPOINT, {
      method: 'PATCH', body: JSON.stringify({ mirror: true }),
    }), { renderer: true })
    const result = await response.json()
    assert.equal(response.status, 200, result.error)
    assert.equal(config.mirror, true)
    host.close()
  }
})

test('private desktop transport limits renderer actions and delivers live state without counting a web client', async (context) => {
  const { channel, config, host, render } = await connect(context)
  const denied = await requestDesktopChannel({ ...channel, key: '0'.repeat(64) }, new Request(DESKTOP_ORIGIN + STATE_ENDPOINT))
  assert.equal(denied.status, 403)
  await denied.body?.cancel()
  assert.equal((await render('/outside')).status, 404)
  assert.equal((await render(STATE_ENDPOINT, 'DELETE')).status, 404)
  assert.equal((await render(STREAM_ENDPOINT)).status, 404)
  for (const path of [READY_PATH, OPEN_WEB_PATH, SESSION_WINDOW_PATH, '/plugins/dsh-pet-remielle/update']) {
    assert.equal((await render(path, 'POST')).status, 404, path)
  }
  const ready = new Request(DESKTOP_ORIGIN + READY_PATH, { method: 'POST' })
  const accepted = await requestDesktopChannel(channel, ready)
  assert.deepEqual(await accepted.json(), { ok: true, desktopActive: false })
  const stream = await render(`${STREAM_ENDPOINT}?client=pet`)
  assert.equal(stream.headers.get('content-type'), 'text/event-stream; charset=utf-8')
  const forbidden = await render(CONFIG_ENDPOINT, 'PATCH', { platformToken: 'blocked', scale: 2 })
  assert.equal(forbidden.status, 400)
  await forbidden.body.cancel()
  assert.deepEqual(config, { scale: 1 })
  const written = await (await render(CONFIG_ENDPOINT, 'PATCH', { scale: 1.25 })).json()
  const state = await (await render(STATE_ENDPOINT)).json()
  assert.equal(written.scale, 1.25)
  assert.ok(written.bootId)
  assert.equal(written.bootId, state.bootId)
  assert.equal(written.visualRevision, state.visualRevision)
  const session = { header: { id: 'work' } }
  const emit = host.listeners.get('session/event')
  emit(session, { seq: 1, type: 'turn/start', data: { turn: 1 } })
  const petClick = { sessionId: 'work', petClick: true }
  const click = body => render(SESSION_OPEN_ENDPOINT, 'POST', { ...petClick, ...body })
  assert.equal((await click()).status, 409)
  emit(session, { seq: 2, type: 'approval/asked', data: { id: 'pending', toolName: 'bash' } })
  assert.equal((await click({ approve: true, approvalId: 'pending' })).status, 403)
  assert.deepEqual(await (await click()).json(), { ok: true, delivered: false })
  const action = await render(SESSION_OPEN_ENDPOINT, 'POST', { sessionId: 'work', approve: true, approvalId: 'pending' })
  assert.deepEqual(await action.json(), { ok: true, delivered: false })
  async function reconnect() {
    const web = await host.subscribe()
    web.emit('close')
    return web.actions().map(entry => entry.sessionId)
  }
  assert.deepEqual(await reconnect(), ['work'])
  context.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  await (await click()).json()
  context.mock.timers.tick(12000)
  assert.deepEqual(await reconnect(), [], '离线跳转超时后不再重放')
  await (await click()).json()
  config.openRequestOnClick = false
  assert.deepEqual(await reconnect(), [], '关闭跳转后不再重放')
  config.openRequestOnClick = true
  await (await click()).json()
  emit(session, { seq: 3, type: 'approval/decided', data: { id: 'pending', outcome: 'cancelled' } })
  assert.deepEqual(await reconnect(), [], '请求结束后不再重放')
  await checkSessionNavigation(host.routes, channel, click, petClick)
  const reset = await (await render(CONFIG_ENDPOINT, 'PATCH', { scale: 1 })).json()
  assert.equal(reset.visualRevision, written.visualRevision + 1)
  host.close()
  const frames = (await stream.text()).split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)))
  assert.equal(frames[0].scale, 1)
  assert.equal(written.visualRevision, frames[0].visualRevision + 1)
  const pending = frames.find(frame => frame.sessions?.[0]?.approvalId === 'pending')
  assert.equal(pending.scale, 1.25)
  assert.equal(pending.visualRevision, written.visualRevision)
  assert.equal(pending.webClients, 0)
  assert.equal(frames.some(frame => frame.kind === 'session-action'), false)
  assert.equal(frames.at(-1).kind, 'plugin-gone')
})

async function checkSessionNavigation(routes, channel, click, petClick) {
  const desktop = createSessionOpenHandler({
    desktopHost: true, isRequestPending: () => true, notify: payload => { assert.equal(payload.approve, false); return 1 },
  })
  routes.set(SESSION_OPEN_ENDPOINT, desktop)
  assert.equal((await invoke(desktop, 'POST', petClick)).status, 403)
  assert.deepEqual(await (await click({ url: 'https://example.invalid' })).json(), { ok: true, delivered: true, desktopHost: true })
  let navigation, replay
  let clients = 1
  const checks = { isRequestPending: id => id === 'work', canFocusBrowser: () => clients === 1 }
  routes.set(SESSION_OPEN_ENDPOINT, createSessionOpenHandler({
    ...checks,
    notify: payload => { navigation = payload; return clients },
    onUndelivered: payload => { replay = payload },
  }))
  const { focusId } = await (await click({ focusId: 'untrusted' })).json()
  assert.match(focusId, /^[a-f0-9]{16}$/)
  assert.equal(navigation.focusId, focusId)
  const origin = 'http://127.0.0.1:3080'
  let time = 0
  const foregroundChecks = []
  let replaceDuringCheck = false
  let concurrentClaim
  const transfer = createBrowserHandoff({
    ...checks, now: () => time, localOrigin: () => origin,
    isForeground: async (id, newWindow) => {
      foregroundChecks.push([id, newWindow])
      if (replaceDuringCheck) {
        concurrentClaim = await claim()
        transfer.track(navigation)
      }
      return true
    },
  })
  routes.set(SESSION_WINDOW_PATH, transfer.handle)
  const claim = async () => (await requestDesktopChannel(channel, new Request(DESKTOP_ORIGIN + SESSION_WINDOW_PATH, {
    method: 'POST', body: JSON.stringify({ focusId }),
  }))).json()
  const report = (browser, id = focusId) => invoke(transfer.handle, 'POST', { browser, focusId: id }, { origin })
  const verify = (id = focusId) => invoke(transfer.handle, 'POST', { verify: true, focusId: id }, { origin })
  transfer.track(navigation)
  assert.equal((await verify()).body.ok, false)
  assert.equal((await report('chrome', 'unrelated')).body.ok, false)
  assert.equal((await report('unknown')).status, 403)
  const first = claim()
  assert.equal((await report('chrome')).body.ok, true)
  assert.deepEqual(await first, { ok: true, browser: 'chrome', origin })
  assert.equal((await verify('wrong')).body.ok, false)
  assert.equal((await verify()).body.ok, true)
  assert.equal((await verify()).body.ok, false)
  assert.deepEqual(foregroundChecks, [[focusId, true]])
  assert.equal((await claim()).ok, false)
  transfer.track(navigation)
  assert.equal((await report('firefox')).body.ok, true)
  assert.equal((await claim()).ok, false, '冷却期间禁止再次开窗')
  assert.equal((await verify()).body.ok, true, '开窗冷却不影响 Firefox 原窗口核验')
  transfer.track(navigation)
  time += 13000
  assert.equal((await report('firefox')).body.ok, false)
  transfer.track(navigation)
  assert.equal((await report('firefox')).body.ok, true)
  assert.equal((await report('chrome')).body.ok, false, '重复上报不能替换原浏览器')
  replaceDuringCheck = true
  assert.equal((await verify()).body.ok, false, '核验期间被替换的导航失效')
  assert.equal(concurrentClaim.ok, false, '原窗口核验中不能同时换窗')
  replaceDuringCheck = false
  assert.equal((await report('firefox')).body.ok, true)
  assert.equal((await verify()).body.ok, true)
  assert.deepEqual(foregroundChecks.at(-1), [focusId, false])
  assert.equal((await claim()).ok, false, '已恢复 Firefox 原窗口时不再换窗')
  transfer.track(navigation)
  assert.equal((await report('edge')).body.ok, true)
  clients = 2
  assert.equal((await claim()).ok, false)
  await (await click()).json()
  assert.equal(navigation.focusId, undefined)
  clients = 0
  await (await click()).json()
  assert.equal(replay.focusId, undefined)
}

test('桌面超时重试有上限，手动恢复后能处理意外退出，停用时取消重试', async context => {
  const windows = []
  const previous = process.env.DSH_PET_ELECTRON
  process.env.DSH_PET_ELECTRON = process.execPath
  context.after(() => {
    if (previous === undefined) delete process.env.DSH_PET_ELECTRON
    else process.env.DSH_PET_ELECTRON = previous
  })
  context.mock.method(DesktopWindow.prototype, 'start', function () { windows.push(this) })
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const config = { desktopMode: true }
  const host = startHost(context, {}, config)
  const advance = async ms => {
    context.mock.timers.tick(ms)
    await new Promise(resolve => setImmediate(resolve))
    return (await invoke(host.routes.get(STATE_ENDPOINT))).body
  }
  const action = name => invoke(host.routes.get(DESKTOP_ENDPOINT), 'POST', undefined, { url: `${DESKTOP_ENDPOINT}/${name}` })
  assert.equal((await advance(0)).desktopStatus, 'starting')
  for (const delay of [1000, 3000]) {
    assert.equal((await advance(DESKTOP_READY_TIMEOUT_MS)).desktopStatus, 'retrying')
    assert.equal((await advance(delay)).desktopStatus, 'starting')
  }
  assert.equal((await advance(DESKTOP_READY_TIMEOUT_MS)).desktopStatus, 'timeout')
  assert.equal((await advance(60000)).desktopActive, false)
  assert.equal(windows.length, 3)
  await action('start')
  await advance(0)
  const current = windows.at(-1)
  const response = await requestDesktopChannel(current.channel, new Request(DESKTOP_ORIGIN + READY_PATH, { method: 'POST' }))
  assert.equal((await response.json()).desktopActive, true)
  assert.equal((await advance(DESKTOP_READY_TIMEOUT_MS)).desktopStatus, 'ready')
  current.channel.close()
  current.onExit(current, 1)
  assert.equal((await advance(0)).desktopStatus, 'retrying')
  await action('stop')
  await advance(60000)
  assert.equal(windows.length, 4)
  await action('start')
  await advance(0)
  const closed = windows.at(-1)
  closed.channel.close()
  closed.onExit(closed, 0, true)
  assert.equal((await advance(60000)).desktopStatus, 'inactive')
  assert.equal(windows.length, 5)

  let answer = { result: { application: 'applied' } }
  context.after(() => setSelfUpdateHooks({ manager: null, resolveInstall: null }))
  setSelfUpdateHooks({
    resolveInstall: () => ({ mode: 'registry' }),
    manager: {
      listVersions: () => ({ status: 'listed', versions: [{ bundle: true, version: '1.0.0' }] }),
      async updateBundle() {
        assert.equal((await advance(0)).desktopStatus, 'updating')
        return answer
      },
    },
  })
  await action('start')
  await advance(0)
  assert.equal((await invoke(updateHandler, 'POST')).status, 200)
  assert.equal((await advance(0)).desktopStatus, 'starting')
  answer = { step: 'check', result: { application: 'failed', changed: false } }
  assert.equal((await invoke(updateHandler, 'POST')).status, 500)
  assert.equal((await advance(0)).desktopStatus, 'starting')
  answer = { result: { application: 'restart-required' } }
  assert.equal((await invoke(updateHandler, 'POST')).status, 200)
  host.settings.update('dsh-pet-remielle', { desktopMode: false })
  assert.equal((await action('confirm-download')).status, 409)
  host.settings.update('dsh-pet-remielle', { desktopMode: true })
  await action('start')
  assert.equal((await advance(60000)).desktopStatus, 'restart-required')
  assert.equal(windows.length, 8)
})

test('the desktop page can load its shared scripts and bundled artwork over the private channel', async (context) => {
  const { render } = await connect(context)
  const page = await render(PET_VIEW_ENDPOINT)
  assert.match(page.headers.get('content-type'), /text\/html/)
  const scripts = [...(await page.text()).matchAll(/<script src="([^"]+)"/g)].map(match => match[1])
  const browser = createContext({ window: {}, setInterval() {} })
  for (const path of scripts) {
    const response = await render(path)
    assert.match(response.headers.get('content-type'), /javascript/, path)
    runInContext(await response.text(), browser, { filename: path })
  }
  for (const key of ['__petBalance', '__rm2SessionOrder', '__rm2PetTip', '__rm2GifFrame', '__rm2BubbleTitle', '__rm2VisualSync']) {
    assert.ok(browser.window[key], key)
  }
  for (const [file, type] of [['01.gif', 'image/gif'], ['pics/1.png', 'image/png']]) {
    const response = await render(`${ASSETS_PREFIX}/remielle/${file}`)
    assert.equal(response.headers.get('content-type'), type)
    assert.ok((await response.arrayBuffer()).byteLength)
  }
  for (const path of ['unknown.png', 'pics/999.png']) {
    const missing = await render(`${ASSETS_PREFIX}/remielle/${path}`)
    assert.equal(missing.status, 404, path)
    await missing.body.cancel()
  }
})
