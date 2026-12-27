import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

function loadPreload(ipcRenderer) {
  const exposed = []
  const contextBridge = { exposeInMainWorld: (name, api) => exposed.push({ name, api }) }
  runInNewContext(readFileSync(new URL('../src/pet-preload.cjs', import.meta.url), 'utf8'), {
    require(name) {
      assert.equal(name, 'electron')
      return { contextBridge, ipcRenderer }
    },
  }, { filename: 'pet-preload.cjs' })
  assert.deepEqual(exposed.map(entry => entry.name), ['petBridge'])
  return exposed[0].api
}

test('沙箱只暴露受限的 petBridge，就绪和打开网页都不能夹带渲染页指定的地址', async () => {
  const calls = []
  const bridge = loadPreload({
    send: (...args) => calls.push(['send', ...args]),
    invoke: async (...args) => { calls.push(['invoke', ...args]); return true },
  })
  assert.deepEqual(Object.keys(bridge).sort(), [
    'artworkClear', 'artworkClose', 'artworkFade', 'artworkOpen', 'artworkSet',
    'dragEnd', 'dragMove', 'dragStart', 'getInitialPosition', 'getPosition', 'getWorkArea',
    'menuExpand', 'menuRestore', 'onClickThroughChanged', 'openDshPage', 'openPendingSession', 'resetPosition',
    'setClickThrough', 'setForceInteractive', 'setHitRects', 'syncPosition', 'viewReady',
  ])
  bridge.viewReady('https://other.test')
  assert.equal(await bridge.openDshPage('https://other.test'), true)
  await bridge.openPendingSession('work', 'https://other.test')
  assert.deepEqual(calls, [['send', 'pet-view-ready'], ['invoke', 'open-dsh-page'], ['invoke', 'open-pending-session', 'work']])
  await bridge.syncPosition({ x: 3.2, y: -6, extra: 'ignored' })
  await bridge.syncPosition({ x: '12', y: 0 })
  await bridge.syncPosition(null)
  assert.deepEqual(JSON.parse(JSON.stringify(calls.slice(3))), [
    ['invoke', 'sync-position', { x: 3, y: -6 }],
    ['invoke', 'sync-position', null],
  ])
})

test('点击穿透双向只传布尔状态，隔离原生 IPC 事件并支持退订', () => {
  const ipc = new EventEmitter()
  const sent = []
  ipc.send = (...args) => sent.push(args)
  const bridge = loadPreload(ipc)
  const seen = []
  const unsubscribe = bridge.onClickThroughChanged((...args) => seen.push(args))
  bridge.setClickThrough(1)
  assert.deepEqual(sent, [['set-click-through', true]])
  ipc.emit('click-through-changed', { sender: ipc }, 1)
  ipc.emit('click-through-changed', { sender: ipc }, 0)
  unsubscribe()
  assert.deepEqual(seen, [[true], [false]])
  assert.equal(ipc.listenerCount('click-through-changed'), 0)
})

function launchPetWindow() {
  const windows = []
  class BrowserWindow extends EventEmitter {
    constructor({ webPreferences }) {
      super()
      this.preferences = webPreferences
      this.webContents = new EventEmitter()
      this.webContents.setWindowOpenHandler = handler => { this.openWindow = handler }
      windows.push(this)
    }
    getPosition() { return [0, 0] }
    setBounds() {}
    setAlwaysOnTop() {}
    async loadURL() {}
  }
  const ipcMain = Object.assign(new EventEmitter(), { handle() {} })
  const app = Object.assign(new EventEmitter(), {
    getPath: () => 'profiles', setPath() {}, quit() { this.emit('will-quit') },
    commandLine: { appendSwitch: name => assert.notEqual(name, 'no-sandbox') },
    whenReady: () => ({ then: run => run() }),
  })
  const locks = []
  const modules = {
    electron: {
      app, BrowserWindow, ipcMain, protocol: { registerSchemesAsPrivileged() {}, handle() {} },
      screen: { getPrimaryDisplay: () => ({ scaleFactor: 1, workArea: { x: 0, y: 0, width: 1280 } }) },
    },
    'node:path': path, 'node:fs': {}, 'node:child_process': { execFileSync: () => '' },
    './desktop-channel.cjs': { DESKTOP_ORIGIN: 'remielle-pet://app' },
    './pet-window-paths.cjs': {
      staleFallbackDirs: () => [],
      acquireUserDataDir({ pid, ownerId }) {
        locks.push(['write', 'pet.lock', pid, ownerId])
        return { dir: 'profiles/pet', ownsLock: true, lockPath: 'pet.lock' }
      },
      releaseLock: (...args) => locks.push(['release', ...args]),
    },
  }
  const env = { DSH_PET_URL: 'remielle-pet://app/pet-view', DSH_PET_SOCKET: 'pipe', DSH_PET_SOCKET_KEY: 'test', DSH_PET_LOCK_ID: 'launch' }
  const child = Object.assign(new EventEmitter(), { env, platform: 'win32', pid: 123, connected: true })
  runInNewContext(readFileSync(new URL('../src/pet-window.cjs', import.meta.url), 'utf8'), {
    __dirname: 'src', process: child, require: name => modules[name],
  }, { filename: 'pet-window.cjs' })
  return { env, ipcMain, windows, child, locks }
}

test('主窗和画作窗都启用沙箱，主窗禁止页面导航和弹出新窗口', () => {
  const { env, ipcMain, windows, child, locks } = launchPetWindow()
  assert.equal(env.DSH_PET_SOCKET_KEY, undefined)
  assert.equal(env.DSH_PET_LOCK_ID, undefined)
  const bridge = loadPreload({ send: (channel, ...args) => ipcMain.emit(channel, {}, ...args) })
  bridge.artworkOpen()
  const [main, artwork] = windows
  assert.equal(main.preferences.sandbox, true)
  assert.equal(main.preferences.contextIsolation, true)
  assert.equal(main.preferences.nodeIntegration, false)
  assert.equal(main.preferences.preload, path.join('src', 'pet-preload.cjs'))
  assert.equal(artwork.preferences.sandbox, true)
  const navigation = new Event('will-navigate', { cancelable: true })
  main.webContents.emit('will-navigate', navigation)
  assert.equal(navigation.defaultPrevented, true)
  assert.equal(main.openWindow().action, 'deny')
  assert.deepEqual(locks, [['write', 'pet.lock', 123, 'launch']])
  child.emit('disconnect')
  assert.deepEqual(locks[1], ['release', 'pet.lock', 123, 'launch'])
})
