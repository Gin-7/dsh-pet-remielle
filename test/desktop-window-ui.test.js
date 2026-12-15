import assert from 'node:assert/strict'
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

function loadView(context) {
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
    petBridge: { async openDshPage() { opened++; return true } },
    setInterval, setTimeout, clearTimeout, addEventListener() {},
    EventSource: class { constructor(url) { this.url = url } },
    async fetch(url, options) {
      if (options.method === 'POST') posts.push([url, JSON.parse(options.body)])
      return { ok: true, json: async () => options.method === 'POST' ? { delivered: true } : null }
    },
  }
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
  const press = () => view.imgEl.onpointerdown({ button: 0, screenX: 10, screenY: 10 })
  press()
  view.endPetDrag(true)
  press()
  view.dragState.moved = true
  view.endPetDrag()
  press()
  view.endPetDrag()
  view.playDraw()
  context.mock.timers.tick(600)
  assert.deepEqual(posts, [])
  press()
  view.endPetDrag()
  context.mock.timers.tick(600)
  assert.deepEqual(posts.pop(), [root + '/session/open', { sessionId: 'plan', petClick: true, approve: false, completed: false }])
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
    on() {}, setAlwaysOnTop() {},
    async loadURL(target) { mainFrame.url = target },
    show() { win.visible = win.canShow },
    isDestroyed: () => false, isVisible: () => win.visible,
    getPosition: () => [bounds.x, bounds.y], getContentBounds: () => bounds,
    setBounds(next) { bounds = next },
    setContentBounds(next) { bounds = next },
  }
  const electron = {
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
  const modules = {
    electron, 'node:path': path, 'node:fs': {}, 'node:child_process': {},
    './pet-window-paths.cjs': {
      staleFallbackDirs: () => [],
      acquireUserDataDir: () => ({ dir: 'profile' }),
    },
    './desktop-channel.cjs': {
      ...channel,
      async requestDesktopChannel(connection, request) { requests.push(request); return { ok: true } },
    },
  }
  const env = { DSH_PET_URL: url, DSH_PET_SOCKET: 'mock', DSH_PET_SOCKET_KEY: 'mock', DSH_PET_POS_X: '300', DSH_PET_POS_Y: '-100' }
  mainScript.runInNewContext({
    require: (name) => modules[name], __dirname: '.', process: { env, platform: 'linux' },
    Request, AbortSignal, AbortController, setTimeout, clearTimeout,
  })
  const event = { senderFrame: mainFrame }
  const dispatch = (name, ...args) => handlers.get(name)(event, ...args)
  const bridges = {}
  preload.runInNewContext({ require: () => ({
    contextBridge: { exposeInMainWorld(name, api) { bridges[name] = api } },
    ipcRenderer: { send: dispatch, invoke: async (...args) => dispatch(...args) },
  }) })
  return { win, event, bridge: bridges.petBridge, cursor, requests, dispatch, quit: electron.app.quit }
}

test('只有来源正确且窗口可见时才通过桌面通道上报一次就绪', async (context) => {
  const { win, event, bridge, requests, dispatch, quit } = startWindow(context)
  const { webPreferences } = win.options
  assert.equal(win.options.show, false)
  assert.equal(webPreferences.contextIsolation && webPreferences.sandbox, true)
  assert.equal(webPreferences.nodeIntegration, false)
  win.canShow = true
  event.senderFrame = { ...win.webContents.mainFrame }
  bridge.viewReady()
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
  const { routes } = startHost(context)
  const response = await invoke(routes.get(DESKTOP_ENDPOINT), 'POST', undefined, { url: channel.READY_PATH })
  assert.equal(response.status, 403)
  assert.equal(response.body.error, 'desktop channel only')
  dispatch('render-process-gone', { reason: 'crashed', exitCode: 1 })
  assert.equal(quit.mock.callCount(), 1)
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
