/**
 * Desktop-window bridge: discover an Electron backend and spawn the pet
 * window process (src/pet-window.cjs, which loads the pet-view page).
 *
 * Electron backends, in preference order:
 *   1. DSH_PET_ELECTRON env var override.
 *   2. 包外运行时缓存 runtimeCacheDir()（v<版本>-<platform>-<arch>）——插件
 *      自更新不会再清掉它，所以升级后无需重新下载。
 *   3. 旧 vendor/electron-<platform>-<arch>（升级兼容；迁移失败时仍可用）。
 *   4. npm global install (`npm install -g electron`) — find via
 *      `npm prefix -g` → node_modules/electron/dist/.
 *   5. The dsh binary root (derived from process.argv[1]) →
 *      node_modules/electron/dist/ or desktop/node_modules/electron/dist/.
 *   6. cwd fallback — the profile directory's own node_modules, or a local
 *      dev checkout that has electron in its tree.
 *
 * Configuration travels via environment variables (DSH_PET_URL /
 * DSH_PET_PARENT_PID): passing extra CLI args to a spawned Electron on
 * Windows crashes with exit -1, while env is stable.
 */

import { execFile, execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runtimeTarget, electronBinaryIn, isUsableElectronRoot, runtimeCacheDir } from './electron-fetch.mjs'
import { appDataRoot } from './runtime-info.js'
import windowPaths from './pet-window-paths.cjs'

const here = dirname(fileURLToPath(import.meta.url))

/**
 * Walk up from `startDir` looking for a directory containing the given
 * `marker` path (relative to the candidate root). Returns the first
 * matching root, or `null` after `maxDepth` levels.
 */
export function findRoot(startDir, marker, maxDepth = 10) {
  let dir = startDir
  for (let i = 0; i < maxDepth; i++) {
    if (existsSync(resolve(dir, marker))) return dir
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

/**
 * Locate the dsh binary root by walking up from process.argv[1] (the main
 * script, typically `@deepseek-ai/dsh/lib/bin.js`). Falls back to cwd.
 */
export function findDshRoot(fallbackCwd) {
  const argv1 = process.argv[1]
  if (argv1) {
    const root = findRoot(dirname(resolve(argv1)), 'package.json')
    if (root) {
      if (existsSync(resolve(root, 'lib', 'bin.js')) || existsSync(resolve(root, 'node_modules', '@deepseek-ai', 'dsh'))) {
        return root
      }
    }
  }
  return fallbackCwd ?? null
}

/**
 * Try to find the npm global prefix by running `npm prefix -g`.
 * Returns the prefix path on success, null on failure.
 */
function getNpmGlobalPrefix() {
  try {
    const out = execFileSync('npm', ['prefix', '-g'], { encoding: 'utf8', timeout: 5000, stdio: ['pipe', 'pipe', 'pipe'] }).trim()
    return out || null
  } catch {
    return null
  }
}

/**
 * Candidate Electron backends, in preference order. Platform, cwd, env and the
 * discovered roots are injectable for tests.
 * @returns `[{ kind: 'electron', command, args }]`.
 */
export function backendCandidates({
  platform = process.platform,
  cwd = process.cwd(),
  arch = process.arch,
  env = process.env,
  legacyVendorRoot = resolve(here, '..', 'vendor', runtimeTarget(platform, arch).folder),
  npmGlobalPrefix = getNpmGlobalPrefix(),
  dshRoot = findDshRoot(cwd),
} = {}) {
  const candidates = []
  const args = [resolve(here, 'pet-window.cjs')]

  // --- 1. DSH_PET_ELECTRON env var override (highest priority) ---
  if (env.DSH_PET_ELECTRON) {
    candidates.push({ kind: 'electron', command: env.DSH_PET_ELECTRON, args })
  }

  // --- 2. 包外运行时缓存（插件更新不会清掉） ---
  // 发现候选一律做完整性校验（issue #24）：exe-only 残缺目录必须跳过，让调用方
  // 走 ensureElectronRuntime 的自动重装，而不是永远启动残缺运行时。
  const cachedRoot = runtimeCacheDir({ platform, arch, env })
  if (isUsableElectronRoot(cachedRoot, platform)) {
    candidates.push({ kind: 'electron', command: electronBinaryIn(cachedRoot, platform, arch), args })
  }

  // --- 3. 旧 vendor 运行时（升级兼容：还没迁移或迁移失败时继续可用） ---
  if (isUsableElectronRoot(legacyVendorRoot, platform)) {
    candidates.push({ kind: 'electron', command: electronBinaryIn(legacyVendorRoot, platform, arch), args })
  }

  // --- 4. npm global install — user ran `npm install -g electron` somewhere ---
  if (npmGlobalPrefix) {
    const globalRoot = resolve(npmGlobalPrefix, 'node_modules', 'electron', 'dist')
    const globalElectron = electronBinaryIn(globalRoot, platform, arch)
    if (isUsableElectronRoot(globalRoot, platform)) {
      candidates.push({ kind: 'electron', command: globalElectron, args })
    }
  }

  // --- 5. dsh binary root (from process.argv[1]) — the harness or any
  //     sibling project that happens to have electron in its node_modules ---
  if (dshRoot) {
    for (const base of [
      resolve(dshRoot, 'node_modules', 'electron', 'dist'),
      resolve(dshRoot, 'desktop', 'node_modules', 'electron', 'dist'),
    ]) {
      if (isUsableElectronRoot(base, platform)) {
        candidates.push({ kind: 'electron', command: electronBinaryIn(base, platform, arch), args })
        break
      }
    }
  }

  // --- 6. cwd fallback — profile directory or local dev checkout ---
  for (const base of [
    resolve(cwd, 'desktop/node_modules/electron/dist'),
    resolve(cwd, 'node_modules/electron/dist'),
  ]) {
    if (isUsableElectronRoot(base, platform)) {
      candidates.push({ kind: 'electron', command: electronBinaryIn(base, platform, arch), args })
      break
    }
  }

  return candidates
}

/** First usable backend, or null when none is available. */
export function resolveBackend(options) {
  return backendCandidates(options)[0] ?? null
}

export function windowsStartupFallback(backend, code, { platform = process.platform, arch = process.arch, env = process.env } = {}) {
  if (platform !== 'win32' || (code >>> 0) !== 0x80000003) return null
  const root = runtimeCacheDir({ platform, arch, env: { ...env, DSH_PET_ELECTRON_CACHE: undefined } })
  const command = electronBinaryIn(root, platform, arch)
  if (resolve(backend.command).toLowerCase() === command.toLowerCase()) return null
  return { ...backend, command }
}

export function isForegroundBrowserWindow(focusId, newWindow) {
  if (process.platform !== 'win32' || !process.env.SystemRoot || !/^[0-9a-f]{16}$/.test(focusId)) return false
  const powershell = resolve(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return new Promise(done => {
    execFile(powershell, [
      '-NoProfile', '-NonInteractive', '-File', resolve(here, 'focus-browser.ps1'),
      '-FocusId', focusId, '-ForegroundOnly', ...(newWindow ? ['-NewWindow'] : []),
    ], { windowsHide: true, timeout: 2500 }, (error, stdout) => done(!error && stdout.trim() === 'foreground'))
  })
}

export function openBrowser(url) {
  const [command, ...args] = process.platform === 'win32'
    ? ['rundll32.exe', 'url.dll,FileProtocolHandler', url]
    : [process.platform === 'darwin' ? 'open' : 'xdg-open', url]
  return new Promise((resolve, reject) => {
    execFile(command, args, { windowsHide: true, timeout: 4000 }, (error) => {
      if (error) reject(error)
      else resolve()
    })
  })
}

/**
 * Manages the spawned pet window process. `start()` is a no-op when the
 * window already runs or when no backend was found (the browser pet stays
 * as the fallback). `stop()` tears the process down; `running` reflects whether
 * a window process is alive; `onExit` fires when the window dies and receives this instance.
 */
export class DesktopWindow {
  constructor({
    url,
    backend = resolveBackend(),
    parentPid = process.pid,
    appDataDir = appDataRoot(),
    logger = console,
    spawnImpl = spawn,
    onExit,
    posX = null,
    posY = null,
    channel = null,
  } = {}) {
    if (!url) throw new Error('DesktopWindow requires a --url')
    this.url = url
    this.backend = backend
    this.parentPid = parentPid
    this.lockPath = windowPaths.lockPathOf(appDataDir)
    this.logger = logger
    this.spawnImpl = spawnImpl
    this.onExit = onExit
    this.channel = channel
    // 上次关闭时的窗口位置（config.desktopX/desktopY）：有效坐标经 env 传给
    // pet-window.cjs 建窗即定位。坐标与 bounds API 同空间（见 pet-window.cjs
    // 顶部 force-device-scale-factor 注释：非 macOS 下为物理像素，macOS 为逻辑点）。
    this.posX = Number.isFinite(Number(posX)) && posX !== null ? Number(posX) : null
    this.posY = Number.isFinite(Number(posY)) && posY !== null ? Number(posY) : null
    this.child = undefined
    this.startNonce = Date.now()
  }

  get running() {
    return this.child !== undefined && this.child.exitCode === null && !this.child.killed
  }

  start() {
    if (this.running) return this.child
    if (!this.backend) {
      this.logger.info?.('dsh-pet-remielle: no Electron backend found, browser pet remains')
      return undefined
    }
    const ownerId = randomUUID()
    const child = this.spawnImpl(this.backend.command, this.backend.args, {
      cwd: dirname(this.backend.command),
      // pipe 而非 inherit：Electron/Chromium 启动时常往宿主控制台写一个空行。
      // 有内容的诊断日志仍转发；纯空白块丢掉。
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: false,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: undefined,
        DSH_WEB_URL: undefined,
        DSH_PET_RENDERER_HEADER_NAME: undefined,
        DSH_PET_RENDERER_HEADER_VALUE: undefined,
        DSH_PET_URL: this.url + (this.url.includes('?') ? '&' : '?') + 'v=' + this.startNonce,
        DSH_PET_PARENT_PID: String(this.parentPid),
        DSH_PET_LOCK_ID: ownerId,
        // 上次位置持久化：仅在坐标齐全时传入，子进程据此建窗即定位。
        ...(this.posX !== null && this.posY !== null
          ? { DSH_PET_POS_X: String(Math.round(this.posX)), DSH_PET_POS_Y: String(Math.round(this.posY)) }
          : {}),
        ...(this.channel
          ? { DSH_PET_SOCKET: this.channel.socketPath, DSH_PET_SOCKET_KEY: this.channel.key }
          : {}),
      },
    })
    this.child = child
    let userClosed = false
    child.on('message', message => {
      if (message?.type === 'pet-window-closed') userClosed = true
    })
    let exitNotified = false
    const notifyExit = () => {
      if (exitNotified) return
      exitNotified = true
      // 这个退出回调属于 child。宿主可能已经因为别的原因换上了新进程
      // （用户重启桌面模式，而本进程的 exit 事件姗姗来迟），此时 this.child
      // 指向的是**别人**。
      //
      // 上一版对两件事的处理不对称：this.child 的清理有 `=== child` 保护，
      // onExit 却是无条件调用。宿主侧的 onExit 会把 desktop 引用置空，于是
      // 「旧进程的迟到退出」抹掉了「正在跑的新进程」——宿主认为没有桌宠窗，
      // 用户再开一次就出现两个置顶窗，外加一个失去引用的僵尸 electron 进程。
      //
      // 判 stale 只认「确实有另一个进程顶上」：this.child 已是 undefined 是
      // stop() 主动停掉的正常路径，那种退出仍要通知 onExit（宿主有别处依赖
      // 退出回调做收尾），不能一并吞掉。
      const stopped = this.child === undefined
      const superseded = !stopped && this.child !== child
      if (!superseded) {
        this.child = undefined
        this.channel?.close()
      }
      // 退出原因必须可见：桌面窗进程死得无声会让「位置/启动类」问题完全没法
      // 排查（DSH Desktop 宿主不转发子进程 stdio 到日志，只有这条能落盘）。
      const code = child.exitCode
      const signal = child.signalCode
      this.logger.info?.(`dsh-pet-remielle: pet window exited (code=${code === null ? 'signal:' + String(signal) : code}${superseded ? ', superseded by a newer window' : ''})`)
      if (!superseded) this.onExit?.(this, stopped ? null : code, userClosed)
    }
    const forward = (stream, dest) => {
      if (!stream || typeof stream.on !== 'function' || !dest || typeof dest.write !== 'function') return
      stream.on('data', (chunk) => {
        const text = String(chunk)
        if (!text.trim()) return
        dest.write(text)
      })
    }
    forward(child.stdout, process.stdout)
    forward(child.stderr, process.stderr)
    child.on('error', (error) => {
      this.logger.error?.(`dsh-pet-remielle: pet window process error: ${error.message}`)
      if (!child.pid) notifyExit()
    })
    child.once('exit', () => {
      if (child.pid) windowPaths.releaseLock(this.lockPath, child.pid, ownerId)
      notifyExit()
    })
    return child
  }

  /** Stop the pet window and resolve once its process has exited (immediately
   *  when it was not running). Callers that must release file locks before
   *  replacing plugin files (self-update) await the returned promise. */
  stop(reason = 'stopped') {
    const child = this.child
    this.child = undefined
    this.channel?.close()
    if (!child || child.exitCode !== null) return Promise.resolve()
    return new Promise((resolve) => {
      // 兜底定时：万一 kill 失败且 exit 事件不来，也不能把更新流程卡死
      const fallback = setTimeout(() => {
        this.child ??= child
        this.logger.warn?.(`dsh-pet-remielle: pet window did not exit (${reason})`)
        resolve(false)
      }, 5000)
      if (typeof fallback.unref === 'function') fallback.unref()
      let forceTimer
      child.once('exit', () => {
        clearTimeout(forceTimer)
        clearTimeout(fallback)
        resolve()
      })
      const forceStop = () => {
        if (child.exitCode !== null || child.signalCode || child.killed) return
        try {
          child.kill()
        } catch (error) {
          this.logger.warn?.(`dsh-pet-remielle: pet window kill failed (${reason}): ${String(error)}`)
        }
      }
      if (!child.connected) return forceStop()
      forceTimer = setTimeout(forceStop, 750)
      forceTimer.unref?.()
      try {
        child.disconnect()
      } catch {
        clearTimeout(forceTimer)
        forceStop()
      }
    })
  }
}
