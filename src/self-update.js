/**
 * Host half of the self-update flow: version check + one-click update.
 *
 *   GET  /plugins/dsh-pet-remielle/check   -> 注册表安装由 DSH 筛选兼容版本，链接安装检查 GitHub
 *   POST /plugins/dsh-pet-remielle/update  -> 停止桌面窗后交给 DSH 更新，链接安装使用 git pull
 *   GET  /plugins/dsh-pet-remielle/info    -> install mode, versions, command
 *   GET  /plugins/dsh-pet-remielle/update-progress
 *                                          -> running state, elapsed time and the
 *                                             tail of live output while updating
 *
 * Every route requires a loopback peer, a pinned HTTP method (POST for
 * `update`, GET for the reads), *and*, when the browser sends one, a
 * same-origin Origin — see the shared `localHostOk` helper. Host-header checking alone is
 * not a CSRF guard, and neither is the Origin check on its own: browsers omit
 * `Origin` on cross-origin GET/HEAD, so the method pin is what makes the
 * missing header unreachable for a hostile page.
 */

import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { dirname, sep } from 'node:path'
import { existsSync, readFileSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'
import { localHostOk } from './local-access.js'

// Keep the previous named export for internal consumers while sharing the implementation.
export { localHostOk }

export const REPO = 'Gin-7/dsh-pet-remielle'
export const PKG = 'dsh-pet-remielle'
export const GITHUB = `https://github.com/${REPO}`
export const RELEASES_API = `https://api.github.com/repos/${REPO}/releases/latest`
export const TAGS_API = `https://api.github.com/repos/${REPO}/tags`

export const CHECK_ENDPOINT = '/plugins/dsh-pet-remielle/check'
export const UPDATE_ENDPOINT = '/plugins/dsh-pet-remielle/update'
export const PROGRESS_ENDPOINT = '/plugins/dsh-pet-remielle/update-progress'
export const INFO_ENDPOINT = '/plugins/dsh-pet-remielle/info'

// 包名/行 id 自 0.3.0 起变动（0.2.0 之前为 @dsh-external/dsh-client-ui-pet-remielle，
// 0.2.0–0.3.0 为 dsh-pet-remielle）：低于该版本的安装形态不同，无法增量更新，必须卸载重装。
export const PACKAGE_RENAME_MIN = '0.3.0'

function semverLt(a, b) {
  const pa = (a || '').replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0)
  const pb = (b || '').replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0
    const y = pb[i] || 0
    if (x !== y) return x < y
  }
  return false
}

export function needsCleanReinstallFor(version) {
  return semverLt(version, PACKAGE_RENAME_MIN)
}

const isWin = process.platform === 'win32'

/** Local HTTP proxy candidates (in priority order) for reaching GitHub from CN networks. */
export function proxyCandidates() {
  const out = []
  for (const key of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']) {
    const v = process.env[key]
    if (v && typeof v === 'string' && v.includes('://')) {
      try {
        const u = new URL(v)
        out.push(`${u.hostname}:${u.port || (u.protocol === 'http:' ? 80 : 443)}`)
      } catch { /* skip malformed */ }
    }
  }
  for (const p of ['127.0.0.1:7890', '127.0.0.1:7897', '127.0.0.1:10809', '127.0.0.1:1080']) {
    if (!out.includes(p)) out.push(p)
  }
  return out
}

function isProxyUp(hostPort, timeoutMs = 600) {
  const [host, port] = hostPort.split(':')
  return new Promise((resolvePromise) => {
    let done = false
    const finish = (v) => {
      if (done) return
      done = true
      resolvePromise(v)
    }
    // RFC 6066: never send SNI for an IP literal.
    const servername = /^\d+\.\d+\.\d+\.\d+$/.test(host) ? undefined : host
    const sock = tls.connect({ host, port: Number(port) || 443, servername, rejectUnauthorized: false, timeout: timeoutMs })
    sock.once('secureConnect', () => { sock.destroy(); finish(true) })
    sock.once('timeout', () => { sock.destroy(); finish(false) })
    sock.once('error', () => { sock.destroy(); finish(false) })
  })
}

/** HTTPS GET through an HTTP proxy (CONNECT tunnel) using OpenSSL TLS. */
export function httpsGetViaProxy(url, proxyHostPort, timeoutMs = 12000) {
  return new Promise((resolvePromise, rejectPromise) => {
    const u = new URL(url)
    const [ph, pp] = proxyHostPort.split(':')
    const targetHost = u.hostname
    const targetPort = u.port || '443'
    const connectReq = http.request({
      host: ph,
      port: Number(pp) || 8080,
      method: 'CONNECT',
      path: `${targetHost}:${targetPort}`,
      headers: { Host: `${targetHost}:${targetPort}` },
      timeout: timeoutMs,
    })
    connectReq.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy()
        rejectPromise(new Error(`proxy CONNECT failed: ${res.statusCode}`))
        return
      }
      const tlsSocket = tls.connect({
        socket,
        servername: /^\d+\.\d+\.\d+\.\d+$/.test(targetHost) ? undefined : targetHost,
        timeout: timeoutMs,
      }, () => {
        const req = https.request({
          socket: tlsSocket,
          method: 'GET',
          path: u.pathname + u.search,
          headers: {
            'User-Agent': 'dsh-pet-remielle',
            Accept: 'application/vnd.github+json',
            Host: targetHost,
          },
        }, (resp) => {
          let body = ''
          resp.on('data', (d) => (body += String(d)))
          resp.on('end', () => resolvePromise({ status: resp.statusCode || 0, body }))
        })
        req.on('error', (err) => rejectPromise(err))
        req.end()
      })
      tlsSocket.on('error', (err) => rejectPromise(err))
    })
    connectReq.on('timeout', () => { connectReq.destroy(); rejectPromise(new Error('proxy connect timeout')) })
    connectReq.on('error', (err) => rejectPromise(err))
    connectReq.end()
  })
}

/** Direct GET via the global fetch. */
export async function httpsGetDirect(url, timeoutMs = 5000) {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'dsh-pet-remielle', Accept: 'application/vnd.github+json' },
      signal: ctrl.signal,
    })
    return { status: res.status, body: await res.text() }
  } finally {
    clearTimeout(t)
  }
}

/** Fetch the newest release (falling back to the newest tag), trying direct then proxies. */
export async function fetchRemoteLatest() {
  const attempt = async (fetchFn) => {
    try {
      const rel = await fetchFn(RELEASES_API)
      if (rel.status === 200) {
        const j = JSON.parse(rel.body)
        if (j && typeof j.tag_name === 'string') {
          return {
            latest: j.tag_name,
            notes: typeof j.body === 'string' ? j.body : '',
            htmlUrl: typeof j.html_url === 'string' ? j.html_url : GITHUB + '/releases',
          }
        }
      }
      const tags = await fetchFn(TAGS_API)
      if (tags.status === 200) {
        const arr = JSON.parse(tags.body)
        if (Array.isArray(arr) && arr.length > 0 && arr[0] && typeof arr[0].name === 'string') {
          return { latest: arr[0].name, notes: '', htmlUrl: GITHUB + '/releases' }
        }
      }
      return null
    } catch {
      return null
    }
  }

  // 1) plain direct fetch
  const direct = await attempt(httpsGetDirect)
  if (direct) return direct
  // 2) classic HTTP proxy (CONNECT)
  for (const hostPort of proxyCandidates()) {
    if (!(await isProxyUp(hostPort))) continue
    const via = await attempt((u) => httpsGetViaProxy(u, hostPort))
    if (via) return via
  }
  return null
}

/** True when we reached GitHub's API (even a 404 = repo exists but no release). */
export async function githubReachable() {
  try {
    const r = await httpsGetDirect(RELEASES_API, 4000)
    if (r.status === 200 || r.status === 404) return true
  } catch { /* keep trying */ }
  for (const hostPort of proxyCandidates()) {
    if (!(await isProxyUp(hostPort))) continue
    try {
      const r = await httpsGetViaProxy(RELEASES_API, hostPort, 4000)
      if (r.status === 200 || r.status === 404) return true
    } catch { /* try next */ }
  }
  return false
}

export function resolveInstall(pkgDir = dirname(dirname(fileURLToPath(import.meta.url)))) {
  let version
  try {
    const pj = JSON.parse(readFileSync(`${pkgDir}/package.json`, 'utf8'))
    if (pj && typeof pj.version === 'string') version = pj.version
  } catch { /* 包正在替换时版本可能暂不可读，不能用占位版本断言更新成功。 */ }
  const marker = `${sep}node_modules${sep}`
  const idx = pkgDir.indexOf(marker)
  // 只在源码仓库根目录允许 git pull。由 DSH 安装的 Git 包和注册表包都交给管理器辨认。
  if (idx === -1 && existsSync(`${pkgDir}/.git`)) return { mode: 'link', repoDir: pkgDir, version }
  return { mode: 'managed', profileDir: idx === -1 ? undefined : pkgDir.slice(0, idx), version }
}

// ---- 更新进度（环形缓冲 + 实时端点） ----
// 本地链接更新可能持续较久。持续有输出时只受总时长限制。
export const IDLE_TIMEOUT_MS = 60000
export const TOTAL_TIMEOUT_MS = 600000

// 进度只保留末尾 ~50 行：进度卡片只需要最近的下载/安装动态，全量输出仍在
// 最终响应里返回（done 态展示）。进度条用 \r 刷新，这里按行切开后自然会
// 只留最后一帧附近的内容。
const PROGRESS_TAIL_LINES = 50

let updateProgress = { running: false, startedAt: 0, lastActivityAt: 0, tail: [] }

/** 追加一段子进程输出到进度缓冲（按行切分，超出保留窗口的旧行丢弃）。 */
function pushProgressOutput(text) {
  const lines = String(text).split(/\r?\n|\r/)
  for (const ln of lines) {
    if (!ln) continue
    updateProgress.tail.push(ln)
  }
  while (updateProgress.tail.length > PROGRESS_TAIL_LINES) updateProgress.tail.shift()
  updateProgress.lastActivityAt = Date.now()
}

function beginUpdateProgress(req) {
  const id = req.headers?.['x-remielle-update-id']
  const requestId = typeof id === 'string' && /^[a-zA-Z0-9_-]{12,64}$/.test(id) ? id : randomUUID()
  updateProgress = { running: true, requestId, startedAt: Date.now(), lastActivityAt: Date.now(), tail: [] }
}

// 官方事件只表示步骤。成功、失败和恢复结果一律由 updateBundle 的最终返回值写入。
export function trackUpdateStep(progress) {
  if (!updateProgress.running || progress?.requestId !== updateProgress.requestId) return
  updateProgress.step = progress.step
}

function endUpdateProgress() {
  updateProgress.running = false
}

/** 进度端点负载：更新是否进行中、已耗时、最近输出尾部。 */
export function getUpdateProgress() {
  return {
    running: updateProgress.running,
    requestId: updateProgress.requestId,
    step: updateProgress.step,
    result: updateProgress.result,
    elapsedMs: updateProgress.running ? Date.now() - updateProgress.startedAt : 0,
    outputTail: updateProgress.tail.join('\n'),
  }
}

export function progressHandler(req, res) {
  if (!localHostOk(req)) {
    json(res, 403, { ok: false, error: 'forbidden: progress route is local-only' })
    return
  }
  if (req.method !== 'GET') {
    json(res, 405, { ok: false, error: 'method not allowed (GET only)' })
    return
  }
  json(res, 200, { ok: true, ...getUpdateProgress() })
}

/** Windows 上 shell:true 包了层 cmd.exe，taskkill /T 连树一起杀，避免 git.exe 孤儿。 */
function killChildTree(child, spawnImpl = spawn) {
  try {
    if (isWin && child.pid) {
      const killer = spawnImpl('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      killer.on?.('error', () => { try { child.kill() } catch { /* ignore */ } })
    } else {
      child.kill()
    }
  } catch {
    try { child.kill() } catch { /* ignore */ }
  }
}

export function run(cmd, args, cwd, opts) {
  const idleTimeoutMs = (opts && opts.idleTimeoutMs) || IDLE_TIMEOUT_MS
  const totalTimeoutMs = (opts && opts.totalTimeoutMs) || TOTAL_TIMEOUT_MS
  const spawnImpl = opts?.spawnImpl || spawn
  const setTimeoutImpl = opts?.setTimeoutImpl || setTimeout
  const clearTimeoutImpl = opts?.clearTimeoutImpl || clearTimeout
  const killChildTreeImpl = opts?.killChildTreeImpl || ((child) => killChildTree(child, spawnImpl))
  return new Promise((resolvePromise) => {
    let settled = false
    let idleTimer = null
    let totalTimer = null
    const finish = (ok, output) => {
      if (settled) return
      settled = true
      if (idleTimer) clearTimeoutImpl(idleTimer)
      if (totalTimer) clearTimeoutImpl(totalTimer)
      if (activeChild === child) activeChild = null
      resolvePromise({ ok, output })
    }
    // 超时先终止进程树，避免用户重试时前一次拉取仍在改写文件。
    const finishTimedOut = (output) => {
      killChildTreeImpl(child)
      finish(false, output)
    }
    let child
    try {
      if (isWin) {
        // .cmd shims (git may resolve through PATHEXT) need cmd.exe.
        const quoted = [cmd, ...args].map((a) => (/\s/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a)).join(' ')
        child = spawnImpl(quoted, { cwd, windowsHide: true, shell: true })
      } else {
        child = spawnImpl(cmd, args, { cwd, windowsHide: true })
      }
    } catch (err) {
      finish(false, String(err))
      return
    }
    activeChild = child
    let out = ''
    // 空闲超时：任何一段输出（stdout/stderr）都重置计时器。
    const armIdleTimer = () => {
      if (idleTimer) clearTimeoutImpl(idleTimer)
      idleTimer = setTimeoutImpl(
        () => finishTimedOut(out + `\n[timeout: no output for ${Math.max(1, Math.round(idleTimeoutMs / 1000))}s — 更新进程疑似挂起]`),
        idleTimeoutMs,
      )
      idleTimer.unref?.()
    }
    child.stdout?.on('data', (d) => { out += String(d); pushProgressOutput(String(d)); armIdleTimer() })
    child.stderr?.on('data', (d) => { out += String(d); pushProgressOutput(String(d)); armIdleTimer() })
    child.on('error', (err) => finish(false, out + '\n' + String(err.message)))
    child.on('close', (code) => finish(code === 0, out))
    // 总上限兜底：输出一直有但进程永不结束（如交互式提示卡住）也能退出
    totalTimer = setTimeoutImpl(
      () => finishTimedOut(out + `\n[timeout: exceeded total ${Math.max(1, Math.round(totalTimeoutMs / 1000))}s]`),
      totalTimeoutMs,
    )
    totalTimer.unref?.()
    armIdleTimer()
  })
}

/** 进行中的更新子进程（git）。宿主退出时 killActiveUpdate() 终止它——
 *  否则孤儿进程继续改写 node_modules，半成品包会让下一次启动崩溃。 */
let activeChild = null
export function killActiveUpdate() {
  const child = activeChild
  if (!child || child.exitCode !== null) return
  killChildTree(child)
}

// ---- 失败后旧安装完整性自检 ----
// 链接安装的更新可能中途失败。检查磁盘文件，提示当前安装能否在重启后加载。
export function verifyInstallIntegrity(pkgDir) {
  const dir = pkgDir || dirname(dirname(fileURLToPath(import.meta.url)))
  const problems = []
  let pj = null
  try {
    pj = JSON.parse(readFileSync(`${dir}/package.json`, 'utf8'))
  } catch (err) {
    problems.push(`package.json 不可读（${String((err && err.message) || err).slice(0, 80)}）`)
  }
  if (pj) {
    const entry = typeof pj.main === 'string' && pj.main ? pj.main : 'src/index.js'
    if (!existsSync(`${dir}/${entry}`)) problems.push(`入口文件缺失: ${entry}`)
  }
  if (!existsSync(`${dir}/src`)) problems.push('src/ 目录缺失')
  return { ok: problems.length === 0, problems, pkgDir: dir }
}

/**
 * Loopback + same-origin guard, same standard as `localOnly` in src/index.js.
 *
 * The Host header alone is not a CSRF guard: it is derived from the request
 * target, so a hostile page reaching `http://127.0.0.1:<port>/…` produces a
 * request that passes a Host check while coming from somewhere else entirely.
 * Only `socket.remoteAddress` is unforgeable by page script.
 *
 * The Origin check is the second layer, and it is **not sufficient alone**:
 * browsers only attach `Origin` to a cross-origin request when the request is
 * CORS-tainted or the method is outside GET/HEAD/POST-with-simple-headers. A
 * hostile page's `<img src="…/update">` arrives with no `Origin` at all and
 * passes everything below. That is why every handler here also pins its
 * method — see `updateHandler`, which is the one route with side effects.
 */
function json(res, code, payload) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(payload))
}

export function infoHandler(req, res) {
  // The payload carries absolute profileDir / repoDir paths. Guard it like every
  // other route here instead of leaving it as the one unguarded read endpoint.
  if (!localHostOk(req)) {
    json(res, 403, { ok: false, error: 'forbidden: info route is local-only' })
    return
  }
  if (req.method !== 'GET') {
    json(res, 405, { ok: false, error: 'method not allowed (GET only)' })
    return
  }
  try {
    const info = hooks.resolveInstall()
    const needsReinstall = !!info.version && needsCleanReinstallFor(info.version)
    const linked = info.mode === 'link'
    const source = linked ? 'git' : updateManager() ? 'plugin-manager' : 'unavailable'
    const cmd = needsReinstall
      ? '（版本低于 0.3.0：包名已变更，需彻底卸载后重新安装）'
      : linked && info.repoDir ? `cd /d "${info.repoDir}" && git pull`
      : source === 'plugin-manager' ? '在 DSH 插件页面检查版本并更新' : ''
    json(res, 200, {
      pkg: PKG,
      repo: REPO,
      github: GITHUB,
      mode: info.mode,
      version: info.version,
      profileDir: info.profileDir || null,
      repoDir: info.repoDir || null,
      needsCleanReinstall: needsReinstall,
      updateCommand: cmd,
      updateSource: source,
    })
  } catch (err) {
    json(res, 500, { ok: false, error: String(err && err.message ? err.message : err) })
  }
}

// Git 安装更新必须固定同源提交，只有官方详情页有可选目标。不要把它当作本地源码链接。
async function registryVersions(manager) {
  if (typeof manager.listBundles === 'function') {
    const bundles = await manager.listBundles({ names: [PKG] })
    const bundle = bundles.find(entry => entry.name === PKG)
    if (bundle?.update === 'git') {
      return { status: 'git', reason: '此插件从 Git 安装，请在 DSH 插件页面选择同一仓库的更新。' }
    }
    if (bundle?.update !== 'registry') {
      return { status: 'unsupported', reason: '此安装来源不支持注册表更新，请在 DSH 插件页面查看详情。' }
    }
  }
  return manager.listVersions(PKG, {})
}

function candidate(list, requested) {
  return list.versions.find(entry => entry.bundle && !entry.incompatible && !entry.deprecated
    && !entry.prerelease && (!requested || entry.version === requested))
}

export async function checkHandler(req, res) {
  if (!localHostOk(req)) {
    json(res, 403, { ok: false, error: 'forbidden: check route is local-only' })
    return
  }
  if (req.method !== 'GET') {
    json(res, 405, { ok: false, error: 'method not allowed (GET only)' })
    return
  }
  try {
    const info = hooks.resolveInstall()
    if (info.mode !== 'link') {
      const manager = updateManager()
      if (!manager) return json(res, 503, { ok: false, error: MANAGER_UNAVAILABLE, updateSource: 'unavailable' })
      const list = await registryVersions(manager)
      if (list.status !== 'listed') {
        json(res, 200, { ok: false, status: list.status, error: list.reason, updateSource: 'plugin-manager' })
        return
      }
      const version = candidate(list)
      const omitted = list.omitted ?? 0
      if (!version && (list.versions.length || omitted)) {
        const blocked = list.versions.some(entry => !entry.prerelease && entry.incompatible)
        const error = blocked ? '新版与当前 DSH 版本不兼容。' : '已检查的版本中没有可安装的正式版。'
        return json(res, 200, {
          ok: false, status: blocked ? 'incompatible' : 'no-stable', updateSource: 'plugin-manager', omitted,
          error: error + (omitted ? `另有 ${omitted} 个版本未列出。` : ''),
        })
      }
      json(res, 200, {
        ok: true, status: version ? 'available' : 'latest', latest: version?.version ?? list.installed, notes: '',
        updateSource: 'plugin-manager', needsCleanReinstall: false,
      })
      return
    }
    const remote = await fetchRemoteLatest()
    if (!remote) {
      const reachable = await githubReachable()
      if (reachable) {
        json(res, 200, { ok: false, error: 'no version yet', reachable: true })
        return
      }
      let direct = false
      let proxiesUp = []
      try {
        await fetch('https://api.github.com', { signal: AbortSignal.timeout(3000) })
        direct = true
      } catch { /* direct blocked */ }
      for (const hp of proxyCandidates()) {
        if (await isProxyUp(hp)) proxiesUp.push(hp)
      }
      json(res, 200, { ok: false, error: 'network unreachable', direct, proxiesUp })
      return
    }
    json(res, 200, { ok: true, ...remote, updateSource: 'git', needsCleanReinstall: needsCleanReinstallFor(info.version) })
  } catch (err) {
    json(res, 500, { ok: false, error: 'check failed: ' + String(err && err.message ? err.message : err) })
  }
}

// ---- 注入点（宿主注册路由时设置，测试可覆盖）----
// - stopDesktopWindow：更新前停掉桌面宠物窗并等待其进程退出，避免旧窗口在
//   包文件被替换期间继续运行（同时释放它对页面/运行时文件的占用）。
//   运行时本体已改为缓存在插件包外（runtimeCacheDir），更新不再删除它。
//   未注入（单测/无桌面窗）则跳过。
// - run / resolveInstall：测试注入假实现用。
const hooks = {
  manager: null,
  stopDesktopWindow: null,
  onUpdateSuccess: null,
  onUpdateFinished: null,
  run,
  resolveInstall,
}
const MANAGER_UNAVAILABLE = 'DSH 插件管理器不可用，暂时无法检查兼容版本或更新'
function updateManager() {
  const manager = typeof hooks.manager === 'function' ? hooks.manager() : hooks.manager
  return typeof manager?.listVersions === 'function' && typeof manager?.updateBundle === 'function' ? manager : null
}
export function setSelfUpdateHooks(next = {}) {
  if ('manager' in next) hooks.manager = next.manager
  if ('stopDesktopWindow' in next) {
    hooks.stopDesktopWindow = typeof next.stopDesktopWindow === 'function' ? next.stopDesktopWindow : null
  }
  if ('onUpdateSuccess' in next) {
    hooks.onUpdateSuccess = typeof next.onUpdateSuccess === 'function' ? next.onUpdateSuccess : null
  }
  if ('onUpdateFinished' in next) {
    hooks.onUpdateFinished = typeof next.onUpdateFinished === 'function' ? next.onUpdateFinished : null
  }
  if ('run' in next) hooks.run = typeof next.run === 'function' ? next.run : run
  if ('resolveInstall' in next) {
    hooks.resolveInstall = typeof next.resolveInstall === 'function' ? next.resolveInstall : resolveInstall
  }
}

async function quiesceDesktopWindow() {
  if (await hooks.stopDesktopWindow?.() === false) throw new Error('桌宠窗口未退出，请关闭窗口后重试更新')
}

export async function updateHandler(req, res) {
  if (!localHostOk(req)) {
    json(res, 403, { ok: false, output: 'forbidden: update route is local-only' })
    return
  }
  // 方法必须钉死：Fetch 规范下跨源 GET/HEAD（<img src=...>、<form method=GET>）不带
  // Origin 头，mode 是 no-cors 而非 cors，于是上面三项守卫全部通过。不钉方法的话，
  // 恶意页面一个 <img> 就能触发插件更新。
  if (req.method !== 'POST') {
    json(res, 405, { ok: false, output: 'method not allowed (POST only)' })
    return
  }
  if (updateProgress.running) {
    json(res, 409, { ok: false, output: '更新正在进行，请等待当前更新完成后再试。' })
    return
  }
  // 首次 await 前占用更新状态，覆盖停窗、执行和收尾；拒绝的请求不能重置进度。
  beginUpdateProgress(req)
  let outcome = 'unchanged'
  // 全量兜底：更新链路上任何意外异常（如包目录正处于被替换的中间态）
  // 都必须落成 500 响应——异步路由抛未处理拒绝会直接拖垮宿主进程
  try {
    const info = hooks.resolveInstall()
    if (info.version && needsCleanReinstallFor(info.version)) {
      json(res, 500, {
        ok: false,
        needsCleanReinstall: true,
        output: '版本低于 0.3.0，包名/行 id 已变更，无法自动增量更新。\n请先卸载当前安装、再重装最新版：\n  · 若旧版为 0.2.0 及之前：dsh plugin --profile web remove @dsh-external/dsh-client-ui-pet-remielle\n  · 若旧版为 0.2.0–0.3.0：dsh plugin --profile web remove dsh-pet-remielle\n  然后：dsh plugin --profile web add dsh-pet-remielle\n（详见 README 的升级说明。）',
      })
      return
    }
    if (info.mode !== 'link') {
      const manager = updateManager()
      if (!manager) return json(res, 503, { ok: false, output: MANAGER_UNAVAILABLE, updateSource: 'unavailable' })
      let raw = ''
      for await (const chunk of req) {
        raw += chunk
        if (raw.length > 8192) throw new Error('更新请求过大')
      }
      const requested = raw ? JSON.parse(raw).version : undefined
      const list = await registryVersions(manager)
      if (list.status !== 'listed') throw new Error(list.reason)
      const version = candidate(list, requested)
      if (!version) throw new Error('没有可更新的兼容版本，请在 DSH 插件页面检查')
      await quiesceDesktopWindow()
      outcome = 'update-failed'
      const answer = await manager.updateBundle(PKG, version.version, {
        registry: list.registry, requestId: updateProgress.requestId,
      })
      const result = answer.result
      const success = ['applied', 'restart-required']
      const ok = !answer.restore && success.includes(result.application)
      if (ok) outcome = result.application
      else if (success.includes(answer.restore?.application)) outcome = answer.restore.application
      else if (!answer.restore && result.changed === false) outcome = 'unchanged'
      updateProgress.result = {
        ok, target: answer.to ?? version.version, application: result.application, restore: answer.restore?.application,
      }
      const diagnostic = result.pendingBuilds?.length
        ? '有安装脚本等待确认，请在 DSH 插件页面查看并处理。'
        : result.error?.diagnostic || result.error?.message || result.error?.code
      const recovery = answer.restore?.application === 'applied' ? '已恢复原版本。'
        : answer.restore?.application === 'restart-required' ? '已恢复原版本，重启 DSH 后生效。'
          : '原版本未能恢复，请在 DSH 插件页面检查安装状态。'
      json(res, ok ? 200 : 500, {
        ...updateProgress.result, updateSource: 'plugin-manager',
        output: ok ? `DSH 已更新 ${PKG}：${answer.from} → ${answer.to}。${result.application === 'restart-required' ? '重启 DSH 后生效。' : '已应用。'}`
          : [answer.restore && recovery, diagnostic || '更新失败'].filter(Boolean).join('\n'),
      })
      return
    }
    if (!info.repoDir) throw new Error('unknown install shape')
    await quiesceDesktopWindow()
    outcome = 'update-failed'
    let result = await hooks.run('git', ['-C', info.repoDir, 'pull'], info.repoDir)
    if (result.ok) outcome = 'restart-required'
    updateProgress.result = { ok: result.ok, application: result.ok ? 'restart-required' : 'failed' }
    if (result.ok && typeof hooks.onUpdateSuccess === 'function') {
      try {
        const note = hooks.onUpdateSuccess()
        if (typeof note === 'string' && note) result = { ok: true, output: result.output + '\n' + note }
      } catch { /* 收尾失败不影响更新结果 */ }
    }
    if (!result.ok) {
      try {
        const integrity = verifyInstallIntegrity(info.repoDir)
        result.output += integrity.ok
          ? '\n\n✅ 自检：当前安装完好，旧版本可继续正常使用，稍后可重试更新。'
          : `\n\n⚠️ 自检：当前安装完整性异常（${integrity.problems.join('；')}）——旧版本重启后可能无法加载，建议到 GitHub Releases 按指引手动重装。`
      } catch { /* 自检失败不影响原有错误响应 */ }
    }
    json(res, result.ok ? 200 : 500, { ...updateProgress.result, updateSource: 'git', output: result.output.slice(-6000) })
  } catch (err) {
    try { json(res, 500, { ok: false, output: 'update failed: ' + String(err && err.message ? err.message : err) }) } catch { /* response already sent */ }
  } finally {
    endUpdateProgress()
    try {
      hooks.onUpdateFinished?.(outcome)
    } catch (error) {
      console.warn(`dsh-pet-remielle: 更新后恢复桌面窗失败 (${error?.code || error?.name})`)
    }
  }
}
