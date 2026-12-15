import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createContext, runInContext } from 'node:vm'
import channelApi from '../../src/desktop-channel.cjs'
import { DesktopWindow } from '../../src/desktop-window.js'
import { setSelfUpdateHooks, updateHandler } from '../../src/self-update.js'
import { ASSETS_PREFIX, CONFIG_ENDPOINT, createSessionOpenHandler, DESKTOP_ENDPOINT, DESKTOP_READY_TIMEOUT_MS, dispatchDesktopRoute, PET_VIEW_ENDPOINT, SESSION_OPEN_ENDPOINT, STATE_ENDPOINT, STREAM_ENDPOINT } from '../../src/index.js'
import { invoke, startHost } from '../helpers/host.mjs'

const { DESKTOP_ORIGIN, OPEN_WEB_PATH, READY_PATH, openDesktopChannel, requestDesktopChannel, isDesktopRequest } = channelApi

async function connect(context) {
  const config = { scale: 1 }
  const scope = { get: () => config, update: patch => Object.assign(config, patch), watch: () => () => {} }
  const host = startHost(context, { settings: { register: () => scope } })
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

test('private desktop transport limits renderer actions and delivers live state without counting a web client', async (context) => {
  const { channel, config, host, render } = await connect(context)
  const denied = await requestDesktopChannel({ ...channel, key: '0'.repeat(64) }, new Request(DESKTOP_ORIGIN + STATE_ENDPOINT))
  assert.equal(denied.status, 403)
  await denied.body?.cancel()
  assert.equal((await render('/outside')).status, 404)
  assert.equal((await render(STATE_ENDPOINT, 'DELETE')).status, 404)
  assert.equal((await render(STREAM_ENDPOINT)).status, 404)
  for (const path of [READY_PATH, OPEN_WEB_PATH, '/plugins/dsh-pet-remielle/update']) {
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
  const allowed = await render(CONFIG_ENDPOINT, 'PATCH', { scale: 1.25 })
  assert.equal((await allowed.json()).scale, 1.25)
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
  const opened = []
  const desktop = createSessionOpenHandler({
    desktopHost: true, isRequestPending: () => true, notify: payload => { assert.equal(payload.approve, false); return 1 },
    open: async url => { opened.push(url) },
  })
  host.routes.set(SESSION_OPEN_ENDPOINT, desktop)
  assert.equal((await invoke(desktop, 'POST', petClick)).status, 403)
  assert.deepEqual(await (await click({ url: 'https://example.invalid' })).json(), { ok: true, delivered: true, desktopOpened: true })
  assert.deepEqual(opened, ['dsh://open'])
  host.close()
  const frames = (await stream.text()).split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)))
  assert.equal(frames[0].scale, 1)
  const pending = frames.find(frame => frame.sessions?.[0]?.approvalId === 'pending')
  assert.equal(pending.scale, 1.25)
  assert.equal(pending.webClients, 0)
  assert.equal(frames.some(frame => frame.kind === 'session-action'), false)
  assert.equal(frames.at(-1).kind, 'plugin-gone')
})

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
  const listeners = new Set()
  const scope = {
    get: () => config,
    watch(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    update(patch) {
      Object.assign(config, patch)
      for (const listener of listeners) listener(config)
    },
  }
  const host = startHost(context, { settings: { register: () => scope } })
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
  scope.update({ desktopMode: false })
  assert.equal((await action('confirm-download')).status, 409)
  scope.update({ desktopMode: true })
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
  for (const key of ['__petBalance', '__rm2SessionOrder', '__rm2PetTip', '__rm2GifFrame', '__rm2BubbleTitle']) {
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
