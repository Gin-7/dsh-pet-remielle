import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { Script } from 'node:vm'
import bubbleTitle from '../src/bubble-title.cjs'
import channel from '../src/desktop-channel.cjs'
import { DESKTOP_ENDPOINT } from '../src/index.js'
import { invoke, startHost } from './helpers/host.mjs'
import petTip from '../src/pet-tip.cjs'
import sessionOrder from '../src/session-order.cjs'

const source = (file) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
const html = source('pet-view.html')
const viewScript = new Script(html.match(/<script>([\s\S]*?)<\/script>/)[1], { filename: 'pet-view.html' })
const mainScript = new Script(source('pet-window.cjs'), { filename: 'pet-window.cjs' })
const preload = new Script(source('pet-preload.cjs'), { filename: 'pet-preload.cjs' })
const root = '/plugins/dsh-pet-remielle'

function element() {
  return {
    style: {}, dataset: {}, classList: { remove() {}, toggle() {} },
    setAttribute(name, value) { this[name] = value },
    appendChild(child) { this.firstChild ??= child; child.parentNode = this },
    addEventListener(name, callback) { this['on' + name] = callback },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 90 }),
  }
}

function loadView(context, options = {}) {
  context.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const brand = html.match(/<template id="bubbleBrand">([\s\S]*?)<\/template>/)[1]
  const template = { content: { firstElementChild: { cloneNode: () => ({ svg: brand }) } } }
  const posts = []
  let opened = 0
  const view = {
    __rm2PetTip: petTip, __rm2SessionOrder: sessionOrder, __rm2BubbleTitle: bubbleTitle,
    document: {
      body: element(), documentElement: element(), createElement: element, querySelector: element,
      getElementById: (id) => id === 'bubbleBrand' ? template : element(),
      addEventListener() {},
    },
    petBridge: {
      async openDshPage() { opened++; return true },
      async openPendingSession(sessionId) { posts.push(['open-pending-session', sessionId]) },
    },
    setInterval, setTimeout, clearTimeout, addEventListener() {}, removeEventListener() {},
    EventSource: class { constructor(url) { this.url = url } },
    async fetch(url, options) {
      if (options.method === 'POST') posts.push([url, JSON.parse(options.body)])
      return { ok: true, json: async () => options.method === 'POST' ? { delivered: true } : null }
    },
  }
  Object.assign(view, options)
  view.window = view
  viewScript.runInNewContext(view)
  return { view, posts, opened: () => opened }
}

test('桌面气泡按当前卡片分派点击，待机复用网页，只有审批勾号允许一次', (context) => {
  const { view, posts, opened } = loadView(context)
  const click = (node) => node.onclick({ preventDefault() {}, stopPropagation() {} })
  assert.equal(view.source.url, root + '/stream?client=pet')
  view.apply({ petId: 'pet', sessions: [], webClients: 1 })
  const idle = view.bubbleEls.get('__pet_idle__')
  assert.match(idle.action.firstChild.svg, /<path\b[^>]*\bd="[^"]+"/)
  click(idle.node)
  assert.equal(opened(), 0)
  assert.match(view.petTip.textContent, /网页端/)
  view.apply({ petId: 'pet', sessions: [], webClients: 0 })
  click(idle.node)
  assert.equal(opened(), 1)
  const entry = { sessionId: 'work', state: 'WAITING', message: '确认操作', approval: true, approvalId: 'request' }
  const plan = { sessionId: 'plan', state: 'WAITING', planReview: true, message: '确认计划' }
  view.apply({ petId: 'pet', sessions: [plan], locked: true })
  function press({ cancelled, moved, doubleClick } = {}) {
    view.imgEl.onpointerdown({ button: 0, screenX: 10, screenY: 10 })
    if (moved) view.dragState.moved = true
    view.endPetDrag(cancelled)
    if (doubleClick) view.playDraw()
    context.mock.timers.tick(600)
  }
  press({ cancelled: true })
  press({ moved: true })
  press({ doubleClick: true })
  assert.deepEqual(posts, [])
  press()
  assert.deepEqual(posts.pop(), ['open-pending-session', 'plan'])
  view.apply({ petId: 'pet', sessions: [plan, entry] })
  const card = view.bubbleEls.get('work')
  assert.equal(card.action.textContent, '✓')
  const board = view.bubbleEls.get(view.BUBBLE_BACKBOARD_ID)
  assert.equal(board.stackCount.textContent, '+1')
  click(board.node)
  click(card.node)
  click(card.action)
  view.apply({ petId: 'pet', sessions: [{ ...plan, sessionId: 'work' }] })
  assert.equal(card.action.textContent, '?')
  click(card.action)
  view.apply({ petId: 'pet', sessions: [{ sessionId: 'work', state: 'ERROR', attention: true, message: '需要处理' }] })
  assert.equal(card.action.textContent, '!')
  click(card.action)
  view.apply({ petId: 'pet', sessions: [{ sessionId: 'work', state: 'SUCCESS', message: '完成', completionNotification: true }] })
  assert.equal(posts.length, 5, '显示完成卡不能自动已读')
  click(card.node)
  assert.deepEqual(posts, [
    [root + '/session/open', { sessionId: 'plan', approve: false, completed: false }],
    [root + '/session/open', { sessionId: 'work', approve: false, completed: false }],
    [root + '/session/open', { sessionId: 'work', approve: true, completed: false, approvalId: 'request' }],
    [root + '/session/open', { sessionId: 'work', approve: false, completed: false }],
    [root + '/session/open', { sessionId: 'work', approve: false, completed: false }],
    [root + '/session/open', { sessionId: 'work', approve: false, completed: true }],
    [root + '/completion/ack', { sessionId: 'work', clearPulse: true }],
  ])
})

function startWindow(context) {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const url = channel.DESKTOP_ORIGIN + root + '/pet-view'
  const mainFrame = {}
  const cursor = { x: 320, y: 10 }
  const requests = []
  const handlers = new Map()
  const register = (name, handler) => handlers.set(name, handler)
  const workArea = { x: 0, y: 0, width: 1200, height: 900 }
  let bounds
  const win = {
    webContents: { mainFrame, on: register, setWindowOpenHandler() {}, async executeJavaScript() {} },
    on: register, setAlwaysOnTop() {}, isFocused: () => true,
    getNativeWindowHandle: () => Buffer.alloc(8),
    async loadURL(target) { mainFrame.url = target },
    show() { win.visible = win.canShow },
    isDestroyed: () => false, isVisible: () => win.visible,
    getPosition: () => [bounds.x, bounds.y], getContentBounds: () => bounds,
    setBounds(next) { bounds = next },
    setContentBounds(next) { bounds = next },
  }
  const electron = {
    shell: { openExternal: context.mock.fn() },
    app: {
      getPath: () => 'appData', setPath() {}, on() {}, commandLine: { appendSwitch() {} },
      whenReady: () => ({ then: (start) => start() }), quit: context.mock.fn(),
    },
    BrowserWindow: class {
      constructor(options) {
        win.options = options
        bounds = { x: options.x ?? 0, y: options.y ?? 0 }
        return win
      }
    },
    protocol: { registerSchemesAsPrivileged() {}, handle() {} },
    screen: {
      getPrimaryDisplay: () => ({ workArea, scaleFactor: 1 }),
      getAllDisplays: () => [{ bounds: workArea }], getCursorScreenPoint: () => cursor,
    },
    ipcMain: { on: register, handle: register },
  }
  const launches = []
  const modules = {
    electron, 'node:path': path, 'node:fs': { existsSync: () => true },
    'node:child_process': {
      execFile(command, args, options, done) {
        win.onProbe?.(args, options.signal)
        done(win.probeError, win.probe ?? '')
      },
      spawn(command, args) {
        launches.push([command, ...args])
        const child = Object.assign(new EventEmitter(), { unref() {} })
        queueMicrotask(() => child.emit('spawn'))
        return child
      },
    },
    './pet-window-paths.cjs': {
      staleFallbackDirs: () => [],
      acquireUserDataDir: () => ({ dir: 'profile' }),
    },
    './desktop-channel.cjs': {
      ...channel,
      async requestDesktopChannel(connection, request) {
        requests.push(request)
        if (win.onRequest) return win.onRequest(request)
        return { ok: true, json: async () => win.reply ?? { ok: true, desktopHost: true } }
      },
    },
  }
  const env = { DSH_PET_URL: url, DSH_PET_SOCKET: 'mock', DSH_PET_SOCKET_KEY: 'mock', DSH_PET_POS_X: '300', DSH_PET_POS_Y: '-100' }
  const runtime = { env, platform: 'linux' }
  mainScript.runInNewContext({
    require: (name) => modules[name], __dirname: '.', process: runtime,
    Request, AbortSignal, AbortController, setTimeout, clearTimeout,
  })
  const event = { senderFrame: mainFrame }
  const dispatch = (name, ...args) => handlers.get(name)(event, ...args)
  const bridges = {}
  preload.runInNewContext({ require: () => ({
    contextBridge: { exposeInMainWorld(name, api) { bridges[name] = api } },
    ipcRenderer: { send: dispatch, invoke: async (...args) => dispatch(...args) },
  }) })
  return { win, event, bridge: bridges.petBridge, cursor, requests, dispatch, runtime, launches, quit: electron.app.quit, open: electron.shell.openExternal }
}

test('桌宠只上报一次就绪，失焦取消唤起，仅找不到原窗口时允许本机换窗', async (context) => {
  const { win, event, bridge, requests, dispatch, runtime, launches, quit, open } = startWindow(context)
  const { webPreferences } = win.options
  assert.equal(win.options.show, false)
  assert.equal(webPreferences.contextIsolation && webPreferences.sandbox, true)
  assert.equal(webPreferences.nodeIntegration, false)
  win.canShow = true
  event.senderFrame = { ...win.webContents.mainFrame }
  bridge.viewReady()
  await bridge.openPendingSession('work')
  event.senderFrame = win.webContents.mainFrame
  const original = event.senderFrame.url
  event.senderFrame.url = 'about:blank'
  bridge.viewReady()
  event.senderFrame.url = original
  win.canShow = false
  bridge.viewReady()
  assert.equal(requests.length, 0)
  win.canShow = true
  bridge.viewReady()
  bridge.viewReady()
  assert.deepEqual(requests.map(({ method, url }) => [method, url]), [['POST', channel.DESKTOP_ORIGIN + channel.READY_PATH]])
  const stale = bridge.openPendingSession('work')
  dispatch('blur')
  await stale
  assert.equal(open.mock.callCount(), 0)
  await bridge.openPendingSession('work')
  assert.deepEqual(await requests.at(-1).json(), { sessionId: 'work', petClick: true })
  assert.deepEqual(open.mock.calls.map(call => [...call.arguments]), [['dsh://open']])
  runtime.platform = 'win32'
  Object.assign(runtime.env, { SystemRoot: 'system', ProgramFiles: 'apps' })
  win.reply = { ok: true, delivered: true, focusId: '1234567890abcdef', browser: 'edge', origin: 'http://localhost:3080' }
  await bridge.openPendingSession('work')
  win.probeError = new Error('PowerShell unavailable')
  assert.equal(await bridge.openPendingSession('work'), 'web-failed')
  win.probeError = null
  assert.equal(launches.length, 0)
  win.probe = 'missing\r\n'
  await bridge.openPendingSession('work')
  assert.equal(requests.at(-1).url, channel.DESKTOP_ORIGIN + channel.SESSION_WINDOW_PATH)
  assert.deepEqual(launches, [[path.join('apps', 'Microsoft/Edge/Application/msedge.exe'), '--new-window', 'http://localhost:3080/#rm2-window-1234567890abcdef']])
  win.reply.origin = 'https://example.invalid'
  await bridge.openPendingSession('work')
  assert.equal(launches.length, 1)
  Object.assign(win.reply, { browser: 'chrome', origin: 'http://localhost:3080' })
  const probes = []
  win.onProbe = (args, signal) => {
    probes.push(Array.from(args.slice(6)))
    if (args.includes('-NewWindow')) {
      assert.equal(signal.aborted, false)
      dispatch('blur')
      assert.equal(signal.aborted, true)
    }
  }
  await bridge.openPendingSession('work')
  assert.deepEqual(probes, [['1234567890abcdef'], ['1234567890abcdef', '-NewWindow']])
  assert.equal(launches.length, 2)
  assert.equal(launches[1][0], path.join('apps', 'Google/Chrome/Application/chrome.exe'))
  win.reply.browser = 'firefox'
  await bridge.openPendingSession('work')
  assert.deepEqual(launches[2], [path.join('apps', 'Mozilla Firefox/firefox.exe'), '-new-window', 'http://localhost:3080/#rm2-window-1234567890abcdef'])
  assert.deepEqual(probes.slice(2), [['1234567890abcdef']])
  const { routes } = startHost(context)
  const response = await invoke(routes.get(DESKTOP_ENDPOINT), 'POST', undefined, { url: channel.READY_PATH })
  assert.equal(response.status, 403)
  assert.equal(response.body.error, 'desktop channel only')
  dispatch('render-process-gone', { reason: 'crashed', exitCode: 1 })
  assert.equal(quit.mock.callCount(), 1)
})

test('桌面窗刚显示就打开菜单时，启动后的尺寸校正不能裁掉菜单', async context => {
  const { win, bridge } = startWindow(context)
  const base = win.getContentBounds()
  win.canShow = true
  bridge.viewReady()
  await bridge.menuExpand(0, 0, 550, 720)
  context.mock.timers.tick(250)
  assert.equal(win.getContentBounds().width, 550)
  assert.equal(win.getContentBounds().height, 720)
  await bridge.menuRestore()
  assert.deepEqual(win.getContentBounds(), base)
})

test('菜单扩窗不会污染拖动存档，重置同时清空新旧坐标并阻止菜单恢复旧位置', async (context) => {
  const { win, bridge, cursor, requests } = startWindow(context)
  const move = async (pending) => {
    await setImmediate()
    context.mock.timers.tick(16)
    return pending
  }
  assert.deepEqual(win.getPosition(), [300, -100])
  bridge.dragStart(20, 110)
  cursor.x += 50
  cursor.y += 20
  bridge.dragMove()
  bridge.dragEnd()
  assert.equal(requests.length, 1)
  assert.equal(requests[0].method, 'PATCH')
  assert.equal(requests[0].url, channel.DESKTOP_ORIGIN + root + '/config')
  assert.deepEqual(await requests[0].json(), { desktopX: 350, desktopY: -80 })
  await move(bridge.menuExpand(-80, 0, 400, 520))
  assert.equal(win.getPosition()[0], 270)
  bridge.dragEnd()
  assert.equal(requests.length, 1)
  await move(bridge.resetPosition())
  await move(bridge.menuRestore())
  assert.deepEqual(win.getPosition(), [400, 190])
  assert.deepEqual(await requests[1].json(), {
    posX: null, posY: null, posRelX: null, posRelY: null,
    posAnchorX: null, posGapX: null, posAnchorY: null, posGapY: null,
    desktopX: null, desktopY: null,
  })
  assert.match(html, /localStorage\.removeItem\('dsh-pet-window-pos'\)/)
})

test('宿主同步只移动桌面窗，在虚拟桌面钳位，不回写配置或中断正在进行的拖动', async context => {
  const { win, bridge, requests, dispatch } = startWindow(context)
  const move = async pos => {
    const pending = bridge.syncPosition(pos)
    await setImmediate()
    context.mock.timers.tick(16)
    return pending
  }
  await move({ x: 460, y: -80 })
  assert.deepEqual(win.getPosition(), [460, -80])
  await move({ x: 9000, y: -9000 })
  assert.deepEqual(win.getPosition(), [1120, -440])
  await move(null)
  assert.deepEqual(win.getPosition(), [400, 190])
  bridge.dragStart(20, 110)
  assert.equal(await bridge.syncPosition({ x: 1, y: 2 }), null)
  bridge.dragEnd()
  assert.equal(dispatch('sync-position', { x: NaN, y: 3 }), null)
  assert.deepEqual(win.getPosition(), [400, 190])
  assert.equal(requests.length, 0)
})

test('桌面连续拖动按提交顺序保存，拒写时不会把预览当成已确认位置', async context => {
  const { win, bridge, cursor, requests } = startWindow(context)
  let finish
  win.onRequest = () => new Promise(resolve => { finish = resolve })
  function drag() {
    bridge.dragStart(20, 110)
    cursor.x += 50
    cursor.y += 20
    bridge.dragMove()
    bridge.dragEnd()
    return bridge.getPosition()
  }
  const first = drag()
  const second = drag()
  assert.equal(requests.length, 1)
  finish({ ok: true })
  assert.deepEqual({ ...await first }, { x: 350, y: -80 })
  assert.equal(requests.length, 2)
  assert.deepEqual(await requests[1].json(), { desktopX: 400, desktopY: -60 })
  finish({ ok: false, status: 409 })
  assert.equal(await second, null)
})

test('桌面窗以宿主坐标为准，忽略本地旧缓存和落后于 SSE 的轮询，菜单和拖动期间延后同步', async context => {
  const changes = []
  const storage = []
  const enabled = []
  let finishPoll
  const { view } = loadView(context, {
    localStorage: {
      getItem: () => { storage.push('read'); return '{"x":300,"y":90}' },
      setItem: () => storage.push('write'),
      removeItem: key => storage.push(key),
    },
    petBridge: {
      getInitialPosition: async () => null,
      syncPosition: async pos => { changes.push(pos ? [pos.x, pos.y] : null); return {} },
    },
    fetch: () => new Promise(resolve => { finishPoll = resolve }),
    moveTo: () => changes.push('legacy'),
  })
  view.__petBalance = { setEnabled: (...args) => enabled.push(args), init() {} }
  const saved = { desktopX: 50, desktopY: -80, hidden: true, showBubbleUsage: true, balanceRevision: 11 }
  const reset = { ...saved, desktopX: null, desktopY: null }
  const send = snapshot => view.source.onmessage({ data: JSON.stringify(snapshot) })
  send(reset)
  finishPoll({ ok: true, json: async () => saved })
  await setImmediate()
  assert.deepEqual(enabled, [[true, 11]])
  assert.deepEqual(changes, [])
  assert.deepEqual(storage, ['dsh-pet-window-pos'])
  send(saved)
  await setImmediate()
  send(saved)
  view.dragState = { locked: true }
  send(reset)
  assert.deepEqual(changes, [[50, -80]])
  view.endPetDrag(true)
  await setImmediate()
  assert.deepEqual(changes, [[50, -80], null])
  view.menuOpen = true
  send({ ...saved, hidden: false, petId: 'pet', sessions: [], showBubbleUsage: false })
  assert.deepEqual(changes, [[50, -80], null])
  view.closeMenu()
  await setImmediate()
  assert.deepEqual(changes, [[50, -80], null, [50, -80]])
  assert.deepEqual(storage, ['dsh-pet-window-pos'])
  view.petBridge.getPosition = async () => null
  view.persistWindowPos()
  await setImmediate()
  assert.deepEqual(changes.at(-1), [50, -80])
  assert.equal(changes.length, 4, '主进程拒写后应重新应用宿主落点')
})
