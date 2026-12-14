import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import channelApi from '../../src/desktop-channel.cjs'
import { backendCandidates, DesktopWindow, resolveBackend, windowsStartupFallback } from '../../src/desktop-window.js'
import { ELECTRON_VERSION, requiredRuntimeFiles, runtimeCacheDir } from '../../src/electron-fetch.mjs'
import { PET_VIEW_ENDPOINT } from '../../src/index.js'

const { DESKTOP_ORIGIN } = channelApi
const entry = fileURLToPath(new URL('../../src/pet-window.cjs', import.meta.url))
const windows = { platform: 'win32', arch: 'x64' }

function installBackend(dir) {
  mkdirSync(join(dir, 'resources'), { recursive: true })
  for (const file of requiredRuntimeFiles('win32')) writeFileSync(join(dir, file), 'runtime')
  return join(dir, 'electron.exe')
}

test('从 DSH 入口发现可用后端，优先级依次为指定路径、缓存、旧目录、npm、DSH 和 cwd', context => {
  const root = mkdtempSync(join(tmpdir(), 'pet-backends-'))
  context.after(() => rmSync(root, { recursive: true, force: true }))
  const npmGlobalPrefix = join(root, 'npm')
  const dshRoot = join(root, 'dsh')
  const cwd = join(root, 'profile')
  const env = { DSH_PET_ELECTRON_CACHE: root }
  const options = { ...windows, env, cwd, npmGlobalPrefix, legacyVendorRoot: join(root, 'vendor') }
  const argv = process.argv
  const script = join(dshRoot, 'lib', 'bin.js')
  context.after(() => { process.argv = argv })
  process.argv = [process.execPath, script]
  const dist = join('node_modules', 'electron', 'dist')
  const broken = join(dshRoot, dist)
  mkdirSync(broken, { recursive: true })
  writeFileSync(join(broken, 'electron.exe'), '残留')
  assert.equal(desktop({ backend: resolveBackend(options) }).start(), undefined)
  mkdirSync(join(dshRoot, 'lib'))
  writeFileSync(join(dshRoot, 'package.json'), '{}')
  writeFileSync(script, '')
  env.DSH_PET_ELECTRON = join(root, 'custom.exe')
  const commands = [
    env.DSH_PET_ELECTRON,
    installBackend(runtimeCacheDir(options)),
    installBackend(options.legacyVendorRoot),
    installBackend(join(npmGlobalPrefix, dist)),
    installBackend(join(dshRoot, 'desktop', dist)),
    installBackend(join(cwd, dist)),
  ]
  assert.deepEqual(backendCandidates(options), commands.map(command => ({ kind: 'electron', command, args: [entry] })))
})

function desktop(options) {
  return new DesktopWindow({
    url: DESKTOP_ORIGIN + PET_VIEW_ENDPOINT, logger: {},
    backend: { kind: 'electron', command: join(tmpdir(), 'custom', 'electron.exe'), args: [entry] },
    spawnImpl: (command, args, { env }) => Object.assign(new EventEmitter(), {
      command, args, env, exitCode: null, stderr: new EventEmitter(),
    }),
    ...options,
  })
}

test('停止遇到进程已退出仍等待 exit，迟到的事件不能关闭重启后的窗口', async context => {
  const close = context.mock.fn()
  const onExit = context.mock.fn()
  const channel = { socketPath: 'pipe', key: 'a'.repeat(64), close }
  const window = desktop({ onExit, posX: 120.4, posY: -380.6 })
  const previous = window.start()
  previous.kill = context.mock.fn(() => { throw new Error('ESRCH') })
  let stopped = false
  const stopping = window.stop().then(() => { stopped = true })
  await Promise.resolve()
  assert.equal(previous.kill.mock.callCount(), 1)
  assert.equal(stopped, false)
  assert.equal(window.running, false)
  window.channel = channel
  const current = window.start()
  assert.equal(current.env.DSH_PET_SOCKET, channel.socketPath)
  assert.equal(current.env.DSH_PET_SOCKET_KEY, channel.key)
  for (const name of ['DSH_WEB_URL', 'DSH_PET_RENDERER_HEADER_NAME', 'DSH_PET_RENDERER_HEADER_VALUE']) {
    assert.ok(Object.hasOwn(current.env, name) && current.env[name] === undefined, name)
  }
  assert.deepEqual([current.env.DSH_PET_POS_X, current.env.DSH_PET_POS_Y], ['120', '-381'])
  previous.emit('exit')
  await stopping
  assert.equal(window.start(), current)
  assert.equal(close.mock.callCount(), 0)
  assert.equal(onExit.mock.callCount(), 0)
  current.emit('error', new Error('ENOENT'))
  assert.equal(window.running, false)
  current.emit('exit', 1)
  assert.equal(close.mock.callCount(), 1)
  assert.equal(onExit.mock.callCount(), 1)
})

test('P1 Windows 非默认目录启动遇到 0x80000003 时只回退一次到系统默认缓存', context => {
  const env = { LOCALAPPDATA: join(tmpdir(), 'local'), DSH_PET_ELECTRON_CACHE: join(tmpdir(), 'custom') }
  const options = { ...windows, env }
  const backend = { kind: 'electron', command: join(runtimeCacheDir(options), 'electron.exe'), args: [entry] }
  const onExit = context.mock.fn()
  const window = desktop({ backend, onExit })
  const child = window.start()
  assert.equal(child.command, backend.command)
  const stderr = context.mock.method(process.stderr, 'write', () => true)
  child.stderr.emit('data', '\n')
  child.stderr.emit('data', 'startup breakpoint\n')
  stderr.mock.restore()
  assert.deepEqual(stderr.mock.calls.map(call => call.arguments[0]), ['startup breakpoint\n'])
  child.exitCode = 0x80000003
  child.emit('exit')
  const [owner, code] = onExit.mock.calls[0].arguments
  assert.equal(owner, window)
  const fallback = windowsStartupFallback(owner.backend, code, options)
  const command = join(env.LOCALAPPDATA, 'dsh-pet-remielle', 'electron', `v${ELECTRON_VERSION}-win32-x64`, 'electron.exe')
  assert.deepEqual(fallback, { ...backend, command })
  assert.deepEqual(windowsStartupFallback(backend, code | 0, options), fallback)
  assert.equal(windowsStartupFallback(fallback, code, options), null)
  assert.equal(windowsStartupFallback(backend, 1, options), null)
  assert.equal(windowsStartupFallback(backend, code, { ...options, platform: 'linux' }), null)
})
