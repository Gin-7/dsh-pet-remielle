/**
 * dsh-pet-remielle host half.
 *
 * Design:
 *  - listens to the real `session/event` / `session/disposed` bus (global
 *    scope, so it sees every session, not only scoped ones);
 *  - feeds events into the pure PetReducer, which emits typed messages;
 *  - keeps the latest state plus any active PULSE overlay, and serves them
 *    to the browser client over the webServer HTTP endpoints;
 *  - registers a persisted schemastery config namespace with live watch;
 *  - hosts a multi-pet registry (assets/pets/<id>/01..06.gif) with its own
 *    Settings section UI: enable/disable pets, rename, pick the active pet.
 *
 * No child process is spawned: the pet renders in the DSH web page, which
 * polls the state endpoint, or in an optional desktop floating window.
 */

import { randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import Schema from '@deepseek-ai/schemastery'
import { PetReducer, isSubagent } from './pet-reducer.js'
import { PetMessageKind, PetState, createMessage } from './protocol.js'
import { DesktopWindow, isForegroundBrowserWindow, openBrowser, resolveBackend, windowsStartupFallback } from './desktop-window.js'
import { electronArtifact, ensureElectronRuntime, isUsableElectronRoot, missingRuntimeFiles, runtimeCacheDir } from './electron-fetch.mjs'
import { clearRuntime, runtimeInfo, userDataDirOf } from './runtime-info.js'
import {
  CHECK_ENDPOINT, UPDATE_ENDPOINT, PROGRESS_ENDPOINT, INFO_ENDPOINT,
  checkHandler, updateHandler, progressHandler, infoHandler, setSelfUpdateHooks, killActiveUpdate, getUpdateProgress, trackUpdateStep,
} from './self-update.js'
import {
  DEFAULT_PET_ID,
  DEFAULT_PETS,
  PET_MOOD_EXT,
  PET_MANIFEST,
  PET_ID_RE,
  buildRegistry,
  isValidPetId,
  parseAssetPath,
  parsePetManifest,
  upsertPet,
} from './pets.js'
import { createBalanceService, normalizeUsageMode } from './balance.js'
import { statusCopy } from './status-copy.js'
import { localHostOk } from './local-access.js'
import { TURN_WATCHDOG_INTERVAL_MS, createTurnWatchdog } from './turn-watchdog.js'

const { compareSessions, requestSessionOf } = createRequire(import.meta.url)('./session-order.cjs')
const { layoutConfig, layoutDefaults, unreadCopy } = createRequire(import.meta.url)('./bubble-title.cjs')
const { DESKTOP_ORIGIN, OPEN_WEB_PATH, SESSION_OPEN_PATH, SESSION_WINDOW_PATH, isDesktopRequest, openDesktopChannel } = createRequire(import.meta.url)('./desktop-channel.cjs')
const {
  isProcessAlive: isPetWindowPidAlive,
  lockPathOf: petWindowLockPathOf,
  readOccupantPid: readPetWindowOccupantPid,
} = createRequire(import.meta.url)('./pet-window-paths.cjs')
// 平台账户接口要求声明调用方身份（x-client-version），用插件自身版本即可。
const { version: PET_VERSION } = createRequire(import.meta.url)('../package.json')

export const name = 'dsh-pet-remielle'
export const inject = ['sessions']
export const CONFIG_ENDPOINT = '/plugins/dsh-pet-remielle/config'
export const VISUAL_ORDER_ENDPOINT = '/plugins/dsh-pet-remielle/visual-order'
export const STATE_ENDPOINT = '/plugins/dsh-pet-remielle/state'
export const STREAM_ENDPOINT = '/plugins/dsh-pet-remielle/stream'
export const COMPLETION_ACK_ENDPOINT = '/plugins/dsh-pet-remielle/completion/ack'
export const SESSION_OPEN_ENDPOINT = SESSION_OPEN_PATH
export const SESSION_CURRENT_ENDPOINT = '/plugins/dsh-pet-remielle/session/current'
export const THEME_ENDPOINT = '/plugins/dsh-pet-remielle/theme'
export const PETS_ENDPOINT = '/plugins/dsh-pet-remielle/pets'
export const ASSETS_PREFIX = '/plugins/dsh-pet-remielle/assets'
export const PET_VIEW_ENDPOINT = '/plugins/dsh-pet-remielle/pet-view'
export const DESKTOP_ENDPOINT = '/plugins/dsh-pet-remielle/desktop'
/** 桌面窗从进程启动到回报「已显示」的最长等待（毫秒）；超时即放弃本次启动。 */
export const DESKTOP_READY_TIMEOUT_MS = 6000
const DESKTOP_RETRY_DELAYS = [1000, 3000]
const DESKTOP_STABLE_MS = 30_000
export const PLUGIN_KEY = name
export const BALANCE_ENDPOINT = '/plugins/dsh-pet-remielle/balance'
export const RUNTIME_ENDPOINT = '/plugins/dsh-pet-remielle/runtime'

export function dispatchDesktopRoute(routes, req, res) {
  const path = req.url.split('?')[0]
  const key = [ASSETS_PREFIX, DESKTOP_ENDPOINT].find(prefix => path.startsWith(`${prefix}/`)) ?? path
  const handler = routes.get(key)
  if (!handler) return res.writeHead(404).end()
  return handler(req, res)
}

const petEntry = Schema.object({
  id: Schema.string().required().pattern(PET_ID_RE).description('宠物 id（assets/pets/<id> 目录名）'),
  name: Schema.string().required().description('宠物显示名'),
  enabled: Schema.boolean().default(true).description('是否启用该宠物'),
})

export const Config = Schema.object({
  enabled: Schema.boolean().default(true).description('启用桌宠').volatile(),
  scale: Schema.number().min(0.5).max(2).step(0.05).default(1).role('slider').description('角色大小').volatile(),
  mirror: Schema.boolean().default(false).description('左右镜像角色图案').volatile(),
  bubbleScaleSync: Schema.boolean().default(true).description('消息气泡随桌宠同步缩放（关闭后气泡使用固定大小）').volatile(),
  bubbleScaleRatio: Schema.number().min(0.5).max(2).step(0.05).default(1).description('气泡相对桌宠的大小（同步缩放时生效，1 = 与桌宠等比）').volatile(),
  bubbleFixedSize: Schema.number().min(0.5).max(2).step(0.05).default(1).description('气泡固定大小（不随桌宠同步缩放时生效，1 = 基准大小）').volatile(),
  bubbleAutoWidth: Schema.boolean().default(layoutDefaults.bubbleAutoWidth).description('气泡宽度随内容调整').volatile(),
  bubbleMaxWidth: Schema.number().min(200).max(600).step(10).default(layoutDefaults.bubbleMaxWidth).description('自适应气泡最大宽度（px）').volatile(),
  bubbleFixedWidth: Schema.number().min(200).max(600).step(10).default(layoutDefaults.bubbleFixedWidth).description('气泡固定宽度（px）').volatile(),
  bubbleAutoHeight: Schema.boolean().default(layoutDefaults.bubbleAutoHeight).description('气泡高度随内容调整').volatile(),
  bubblePaddingY: Schema.number().min(4).max(24).step(1).default(layoutDefaults.bubblePaddingY).description('自适应气泡上下留白（px）').volatile(),
  bubbleFixedHeight: Schema.number().min(50).max(150).step(1).default(layoutDefaults.bubbleFixedHeight).description('气泡固定高度（px），内容放不下时自动增高').volatile(),
  bubbleIdleSec: Schema.number().min(0).max(120).step(5).default(60).description('气泡空闲多少秒后自动收起（0 或 120 = 常驻永不收起；5–115 秒）').volatile(),
  opacity: Schema.number().min(0.3).max(1).step(0.05).default(1).role('slider').description('透明度').volatile(),
  locked: Schema.boolean().default(false).description('锁定位置（禁止拖动）').volatile(),
  openRequestOnClick: Schema.boolean().default(true).description('等待处理时单击桌宠打开对应会话').volatile(),
  paused: Schema.boolean().default(false).description('暂停动画').volatile(),
  hidden: Schema.boolean().default(false).description('隐藏桌宠').volatile(),
  includeSubagents: Schema.boolean().default(false).description('允许子 Agent 抢占宠物状态').volatile(),
  showBubble: Schema.boolean().default(true).description('在宠物上方显示状态气泡（阶段/待办/进度）').volatile(),
  showBubbleStatus: Schema.boolean().default(true).description('气泡中显示会话状态（任务阶段/进度）').volatile(),
  showBubbleUsage: Schema.boolean().default(false).description('气泡中显示 DeepSeek 余额/今日已用').volatile(),
  usageMode: Schema.string().default('ledger').description('今日已用统计模式：小鲸鱼记账（ledger，免令牌）或 实时·令牌（token，需平台会话令牌）').volatile(),
  platformToken: Schema.string().default('').role('secret').description('DEEPSEEK_PLATFORM_TOKEN 平台会话令牌（实时·令牌模式需要，留空时回落到 DSH 凭据服务）').volatile(),
  desktopMode: Schema.boolean().default(false).description('桌面悬浮模式：用独立置顶窗口显示宠物（打开时如无 Electron 会自动下载运行时，下载失败则回落页面内）').volatile(),
  posX: Schema.number().default(null).description('宠物 X 位置（null = 使用默认位置）').volatile(),
  posY: Schema.number().default(null).description('宠物 Y 位置（null = 使用默认位置）').volatile(),
  posRelX: Schema.number().default(null).description('旧版宠物相对 X（0–1，仅用于迁移）').volatile(),
  posRelY: Schema.number().default(null).description('旧版宠物相对 Y（0–1，仅用于迁移）').volatile(),
  posAnchorX: Schema.string().default(null).description('横向锚点（left / right，宠物贴着哪条边）').volatile(),
  posGapX: Schema.number().default(null).description('到横向锚点那条边的像素距离').volatile(),
  posAnchorY: Schema.string().default(null).description('纵向锚点（top / bottom，宠物贴着哪条边）').volatile(),
  posGapY: Schema.number().default(null).description('到纵向锚点那条边的像素距离').volatile(),
  desktopX: Schema.number().default(null).description('桌面悬浮窗 X（自动记忆，坐标与窗口 bounds API 同空间；null = 使用默认位置）').volatile(),
  desktopY: Schema.number().default(null).description('桌面悬浮窗 Y（自动记忆，坐标与窗口 bounds API 同空间；null = 使用默认位置）').volatile(),
  activePetId: Schema.string().default(DEFAULT_PET_ID).pattern(PET_ID_RE).description('当前展示的宠物').volatile(),
  pets: Schema.array(petEntry).default([{ id: DEFAULT_PET_ID, name: '蕾米埃尔', enabled: true }]).description('宠物注册表').volatile(),
}).description('由 DeepSeek Harness 会话事件驱动的多宠物 Web 桌宠')

export const defaults = Object.freeze({
  enabled: true,
  scale: 1,
  mirror: false,
  bubbleScaleSync: true,
  bubbleScaleRatio: 1,
  bubbleFixedSize: 1,
  ...layoutDefaults,
  bubbleIdleSec: 60,
  opacity: 1,
  locked: false,
  openRequestOnClick: true,
  paused: false,
  hidden: false,
  includeSubagents: false,
  showBubble: true,
  showBubbleStatus: true,
  showBubbleUsage: false,
  usageMode: 'ledger',
  platformToken: '',
  desktopMode: false,
  posX: null,
  posY: null,
  posRelX: null,
  posRelY: null,
  posAnchorX: null,
  posGapX: null,
  posAnchorY: null,
  posGapY: null,
  desktopX: null,
  desktopY: null,
  activePetId: DEFAULT_PET_ID,
  pets: DEFAULT_PETS,
})

export function publicConfig(config = {}) {
  return {
    enabled: config.enabled ?? defaults.enabled,
    scale: config.scale ?? defaults.scale,
    mirror: config.mirror ?? defaults.mirror,
    bubbleScaleSync: config.bubbleScaleSync ?? defaults.bubbleScaleSync,
    bubbleScaleRatio: config.bubbleScaleRatio ?? defaults.bubbleScaleRatio,
    bubbleFixedSize: config.bubbleFixedSize ?? defaults.bubbleFixedSize,
    ...layoutConfig(config),
    bubbleIdleSec: config.bubbleIdleSec ?? defaults.bubbleIdleSec,
    opacity: config.opacity ?? defaults.opacity,
    locked: config.locked ?? defaults.locked,
    openRequestOnClick: config.openRequestOnClick ?? defaults.openRequestOnClick,
    paused: config.paused ?? defaults.paused,
    hidden: config.hidden ?? defaults.hidden,
    includeSubagents: config.includeSubagents ?? defaults.includeSubagents,
    showBubble: config.showBubble ?? defaults.showBubble,
    showBubbleStatus: config.showBubbleStatus ?? defaults.showBubbleStatus,
    showBubbleUsage: config.showBubbleUsage ?? defaults.showBubbleUsage,
    usageMode: normalizeUsageMode(config.usageMode),
    platformToken: config.platformToken ?? defaults.platformToken,
    desktopMode: config.desktopMode ?? defaults.desktopMode,
    posX: config.posX ?? defaults.posX,
    posY: config.posY ?? defaults.posY,
    posRelX: config.posRelX ?? defaults.posRelX,
    posRelY: config.posRelY ?? defaults.posRelY,
    posAnchorX: config.posAnchorX ?? defaults.posAnchorX,
    posGapX: config.posGapX ?? defaults.posGapX,
    posAnchorY: config.posAnchorY ?? defaults.posAnchorY,
    posGapY: config.posGapY ?? defaults.posGapY,
    desktopX: config.desktopX ?? defaults.desktopX,
    desktopY: config.desktopY ?? defaults.desktopY,
  }
}

/** Configuration sent to browser settings pages; secret values are write-only. */
export function clientConfig(config = {}) {
  const { platformToken, ...safe } = publicConfig(config)
  return safe
}

function localSettingsScope(value) {
  return {
    get: () => value,
    watch: () => () => {},
  }
}

function readConfig(config = {}) {
  const value = {}
  for (const key of Object.keys(defaults)) {
    const current = config[key]
    const raw = current && typeof current.get === 'function' ? current.get() : current
    value[key] = raw ?? defaults[key]
  }
  return value
}

export function createSettingsScope(ctx, config = {}, eventCtx = ctx) {
  // settings 是可选的（静态 inject 只有 sessions），属性访问在未 inject 时会抛，
  // 必须走 ctx.get()：降级挂载与「settings 尚未就绪」的路径都会走到这里。
  const forms = hostService(ctx, 'settings')
  const get = () => readConfig(config)
  if (typeof forms?.describe !== 'function') return localSettingsScope(publicConfig(get()))
  const dispose = forms.configure?.({ auto: false }, eventCtx.fiber)
  if (dispose) {
    if (typeof ctx.effect === 'function') ctx.effect(() => dispose)
    else if (typeof eventCtx.effect === 'function') eventCtx.effect(() => dispose)
  }
  return {
    get,
    watch(listener) {
      return eventCtx.on('loader/volatile-update', () => listener(get()), { global: true })
    },
    update(patch) {
      return forms.update(PLUGIN_KEY, patch)
    },
  }
}

function jsonResponse(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

/**
 * 同机 + 同源守卫，供全部宿主端点复用。
 *
 * DSH 监听地址只能是具体字面量（wildcard 在加载期被拒），部署可以绑
 * LAN IP，此时 127.0.0.1 根本不监听——只认回环会让本机桌面窗也连不上。这里
 * 额外接受「连接自身的本地地址」，即仅限本机经该绑定地址建立的连接；跨机 LAN
 * 客户端仍被拒，带副作用的更新端点另用严格回环（见 self-update.js）。
 */
function localOnly(req, res) {
  if (isDesktopRequest(req) || localHostOk(req, { allowLocalAddress: true })) return true
  jsonResponse(res, 403, { error: 'local access only' })
  return false
}

async function readJsonBody(req) {
  const chunks = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > 8192) throw new Error('request body is too large')
    chunks.push(chunk)
  }
  const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('patch must be an object')
  return value
}

/**
 * 允许通过 config 端点 PATCH 的字段。其余 schema 字段（`activePetId` / `pets`）走宠物
 * 注册表端点，不进这里。字段清单散在 schema / defaults / publicConfig / 本白名单四处，
 * 加字段时最容易漏掉某一处——`test/host-snapshot.test.js` 用集合差把四处钉在一起。
 */
export const CONFIG_PATCH_FIELDS = Object.freeze([
  'enabled', 'scale', 'mirror', 'bubbleScaleSync', 'bubbleScaleRatio', 'bubbleFixedSize',
  ...Object.keys(layoutDefaults),
  'opacity', 'locked', 'openRequestOnClick', 'paused', 'hidden', 'includeSubagents', 'showBubble', 'showBubbleStatus',
  'showBubbleUsage', 'usageMode', 'platformToken', 'bubbleIdleSec', 'desktopMode', 'posX', 'posY',
  'posRelX', 'posRelY', 'posAnchorX', 'posGapX', 'posAnchorY', 'posGapY', 'desktopX', 'desktopY',
])

// 同一代插件的 PATCH 回执、推送和轮询共用序号。只比较读到的有效外观值，
// 同一变化经多条路径送达只记一次，调回原值仍会推进版本。
function createVisualRevision() {
  let revision = 0, lastScale, lastOpacity
  return ({ scale, opacity }) => {
    if (scale !== lastScale || opacity !== lastOpacity) {
      revision++
      lastScale = scale
      lastOpacity = opacity
    }
    return revision
  }
}

// 同一字段按输入时间筛选，已开始的写入串行完成。DSH 写回原值时修订号
// 不变，单凭修订号无法阻止较早放行的表单随后覆盖它。这里只保存本轮的次序。
function createVisualOrder(bootId) {
  const latest = { scale: null, opacity: null }

  function entries(edit) {
    const fields = Object.entries(edit?.stamps ?? {})
    const limit = (Date.now() + 1000) * 1000
    if (!bootId || edit?.bootId !== bootId || !fields.length || fields.some(([field, stamp]) =>
      !Object.hasOwn(latest, field) || !Number.isSafeInteger(stamp) || stamp <= 0 || stamp > limit)) {
      throw new Error('invalid visual edit')
    }
    return fields
  }

  async function claim(edit, source) {
    const fields = entries(edit)
    // 一次取得本批要写的全部字段，避免两端各占一个字段互等。
    // 晚到的旧字段直接跳过，同批另一个字段仍能独立保存。
    for (;;) {
      const busy = fields.find(([key, stamp]) => latest[key]?.pending && stamp >= latest[key].stamp)
      if (!busy) break
      await latest[busy[0]].pending
    }
    const accepted = []
    for (const [field, stamp] of fields) {
      if (latest[field]?.stamp >= stamp) continue
      const { promise, resolve } = Promise.withResolvers()
      const item = { stamp, source, pending: promise, release }
      latest[field] = item
      // 正常完成立即释放。表单页面意外关闭时，最多等待一个写入超时。
      const timer = setTimeout(release, 30000)
      timer.unref?.()
      function release() {
        clearTimeout(timer)
        item.pending = null
        resolve()
      }
      accepted.push(field)
    }
    return accepted
  }

  async function settle(edit, source) {
    const fields = entries(edit)
    for (const [field, stamp] of fields) {
      const item = latest[field]
      if (item?.stamp === stamp && item.source === source) item.release()
    }
    // 被跳过的旧输入也要拿到新值，不能用另一端保存前的快照结束预览。
    await Promise.all(fields.map(([field]) => latest[field]?.pending))
  }

  return { claim, settle }
}

export function createConfigHandler(settings, { bootId, getVisualRevision = createVisualRevision(), order = createVisualOrder(bootId) } = {}) {
  const allowed = new Set(CONFIG_PATCH_FIELDS)
  return async (req, res) => {
    if (!localOnly(req, res)) return
    if (req.method === 'GET') {
      jsonResponse(res, 200, clientConfig(settings.get()))
      return
    }
    if (req.method !== 'PATCH') {
      jsonResponse(res, 405, { error: 'method not allowed' })
      return
    }
    try {
      const { visualEdit, ...value } = await readJsonBody(req)
      if (visualEdit !== undefined) {
        const fields = Object.keys(value)
        if (!fields.length || fields.length !== Object.keys(visualEdit?.stamps ?? {}).length
          || fields.some(key => !Object.hasOwn(visualEdit.stamps, key))) throw new Error('visual edit fields do not match')
        const accepted = await order.claim(visualEdit, 'patch')
        for (const key of fields) if (!accepted.includes(key)) delete value[key]
      }
      if (Object.keys(value).some((key) => !allowed.has(key))) throw new Error('patch contains an unknown setting')
      if (isDesktopRequest(req) && Object.hasOwn(value, 'platformToken')) {
        throw new Error('desktop channel cannot edit credentials')
      }
      try {
        if (Object.keys(value).length) await settings.update(value)
      } finally {
        if (visualEdit) await order.settle(visualEdit, 'patch')
      }
      const config = clientConfig(settings.get())
      if (visualEdit || Object.hasOwn(value, 'scale') || Object.hasOwn(value, 'opacity')) {
        config.bootId = bootId
        config.visualRevision = getVisualRevision(config)
      }
      jsonResponse(res, 200, config)
    } catch (error) {
      jsonResponse(res, 400, { error: error instanceof Error ? error.message : String(error) })
    }
  }
}

export function applyCompletionAck(completionQueue, pulse, sessionId, { clearPulse = false } = {}) {
  if (!completionQueue.get(sessionId)?.fromReading) completionQueue.delete(sessionId)
  if (clearPulse && pulse?.sessionId === sessionId && pulse.state === PetState.SUCCESS) return null
  return pulse
}

export function createCompletionAckHandler({ acknowledge, broadcast = () => {} }) {
  return async (req, res) => {
    if (!localOnly(req, res)) return
    if (req.method !== 'POST') {
      jsonResponse(res, 405, { ok: false, error: 'method not allowed' })
      return
    }
    try {
      const body = await readJsonBody(req)
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
      if (!sessionId) throw new Error('sessionId must be a non-empty string')
      acknowledge(sessionId, { clearPulse: body.clearPulse === true })
      broadcast()
      jsonResponse(res, 200, { ok: true })
    } catch (error) {
      jsonResponse(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  }
}

/**
 * Slot for the latest undelivered session-action: when no web client was
 * online (`delivered === 0`), a desktop bubble-card click would be silently
 * lost. The action is stashed here and replayed exactly once to the next SSE
 * subscriber (stream handshake), so the browser still lands on the chat.
 */
export function createPendingActionStore() {
  let pending = null
  return {
    stash: (action) => { pending = action },
    discard(sessionId) {
      if (pending?.action?.sessionId === sessionId) pending = null
    },
    /** Take-and-clear: returns the stashed action or null. */
    take: () => { const action = pending; pending = null; return action },
  }
}

/**
 * Subscriber type from a stream request url. The desktop pet window
 * identifies itself with ?client=pet; everything else (including malformed
 * urls) is treated as a web client.
 * @param reqUrl - raw request url (path + query).
 */
export function streamClientOf(reqUrl) {
  try {
    return new URL(reqUrl ?? '/', 'http://localhost').searchParams.get('client') === 'pet' ? 'pet' : 'web'
  } catch {
    return 'web'
  }
}

export function createBrowserHandoff({ canFocusBrowser, isRequestPending, localOrigin, now = Date.now, isForeground = isForegroundBrowserWindow }) {
  let pending
  let nextWindowAt = 0
  const valid = (current) => pending === current && now() < current.expires
    && (current.newWindow || canFocusBrowser()) && isRequestPending(current.sessionId)
  return {
    track({ focusId, sessionId }) {
      pending?.hidden.resolve()
      pending = focusId && { focusId, sessionId, expires: now() + 2500, hidden: Promise.withResolvers(), newWindow: false }
    },
    async handle(req, res) {
      if (!localOnly(req, res)) return
      if (req.method !== 'POST') return jsonResponse(res, 405, { ok: false })
      try {
        const { focusId, browser, verify } = await readJsonBody(req)
        const current = pending
        const reject = () => jsonResponse(res, 200, { ok: false })
        if (!current || current.focusId !== focusId || current.verifying || !valid(current)) return reject()
        if (verify === true) {
          if ((!current.newWindow && current.browser !== 'firefox') || !localHostOk(req)
            || req.headers.origin !== current.origin) return reject()
          current.verifying = true
          const ok = await isForeground(focusId, current.newWindow) && valid(current)
          if (pending === current) pending = null
          return jsonResponse(res, 200, { ok })
        }
        if (current.newWindow) return reject()
        if (isDesktopRequest(req)) {
          if (now() < nextWindowAt) return reject()
          const timer = setTimeout(current.hidden.resolve, 450)
          await current.hidden.promise
          clearTimeout(timer)
          if (!valid(current) || current.verifying) return reject()
          pending = null
          if (!current.browser) return reject()
          nextWindowAt = now() + 12000
          if (current.browser === 'chrome') pending = { ...current, newWindow: true, expires: nextWindowAt }
          return jsonResponse(res, 200, { ok: true, browser: current.browser, origin: current.origin })
        }
        if (current.browser) return reject()
        const origin = new URL(req.headers.origin)
        const listener = new URL(localOrigin())
        if (!localHostOk(req) || origin.protocol !== listener.protocol || origin.port !== listener.port
          || !['edge', 'chrome', 'firefox'].includes(browser)) return jsonResponse(res, 403, { ok: false })
        current.browser = browser
        current.origin = origin.origin
        current.hidden.resolve()
        jsonResponse(res, 200, { ok: true })
      } catch {
        jsonResponse(res, 400, { ok: false })
      }
    },
  }
}

export function createSessionOpenHandler({
  notify, onUndelivered, isKnownSession, isApprovalPending, isRequestPending, desktopHost, canFocusBrowser,
}) {
  return async (req, res) => {
    if (!localOnly(req, res)) return
    if (req.method !== 'POST') {
      jsonResponse(res, 405, { ok: false, error: 'method not allowed' })
      return
    }
    try {
      const body = await readJsonBody(req)
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
      if (!sessionId) throw new Error('sessionId must be a non-empty string')
      if (isKnownSession && !isKnownSession(sessionId)) {
        jsonResponse(res, 403, { ok: false, error: 'unknown or expired session' })
        return
      }
      const petClick = body.petClick === true
      if (petClick && (!isDesktopRequest(req) || body.approve === true || body.completed === true)) {
        jsonResponse(res, 403, { ok: false, error: 'invalid pet click' })
        return
      }
      if (petClick && !isRequestPending?.(sessionId)) {
        jsonResponse(res, 409, { ok: false, error: 'session request is no longer pending' })
        return
      }
      if (body.approve === true && isApprovalPending && !isApprovalPending(sessionId, body.approvalId)) {
        jsonResponse(res, 409, { ok: false, error: 'session approval is no longer pending' })
        return
      }
      const action = {
        protocolVersion: 1,
        kind: 'session-action',
        sessionId,
        approve: body.approve === true,
        ...(body.approve === true ? { approvalId: body.approvalId } : {}),
        // 完成卡点击：网页端需要 completed 决定是否顺带 ack
        completed: body.completed === true,
      }
      const focusId = petClick && !desktopHost && canFocusBrowser?.() ? randomBytes(8).toString('hex') : null
      const delivered = notify(focusId ? { ...action, focusId } : action) > 0
      if (!delivered && !action.approve) onUndelivered?.(action, petClick)
      const result = { ok: true, delivered }
      if (petClick && desktopHost) result.desktopHost = true
      if (delivered && focusId) result.focusId = focusId
      jsonResponse(res, 200, result)
    } catch (error) {
      jsonResponse(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  }
}

/**
 * Per-browser-tab current-session state. A single global lastReported value lets a
 * hidden tab clear the visible tab's selection; keeping one short-lived record per
 * client avoids that cross-tab race while retaining the existing TTL fallback.
 */
export function createCurrentSessionStore({ ttlMs = 10 * 60 * 1000, now = () => Date.now() } = {}) {
  const reports = new Map()
  const keyOf = (clientId) => typeof clientId === 'string' && clientId.length > 0 && clientId.length <= 128
    ? clientId
    : 'legacy'
  const prune = (timestamp) => {
    for (const [key, report] of reports) {
      if (timestamp - report.at >= ttlMs) reports.delete(key)
    }
  }
  return {
    accept(clientId, sessionId) {
      const timestamp = now()
      prune(timestamp)
      const key = keyOf(clientId)
      const previous = reports.get(key)
      reports.set(key, { sessionId, at: timestamp })
      return { changed: !previous || previous.sessionId !== sessionId }
    },
    discard(sessionId) {
      for (const [key, report] of reports) {
        if (report.sessionId === sessionId) reports.delete(key)
      }
    },
    current() {
      const timestamp = now()
      prune(timestamp)
      let latest = null
      for (const report of reports.values()) {
        if (!report.sessionId || (latest && latest.at > report.at)) continue
        latest = report
      }
      return latest?.sessionId || ''
    },
  }
}

/**
 * Web-client current-session uplink: POST { sessionId, clientId } (empty string clears).
 * Fire-and-forget，但值真的变化时通过 `accept` 的第二个参数把 changed 交给调用方：
 * 桌面窗的「当前会话已读」完全依赖宿主快照里的 `currentSessionId`，这里不主动广播的话
 * 它只能等下一次任意广播、或自己 5 秒轮询，完成卡绿点因此比网页端慢半拍。
 * @param accept - (sessionId, { changed, clientId }) => void；changed = 该标签页上报值不同。
 * @param store - 可注入的按标签页状态存储；省略时为该 handler 独立创建。
 */
export function createSessionCurrentHandler({ accept, store = createCurrentSessionStore() }) {
  return async (req, res) => {
    if (!localOnly(req, res)) return
    if (req.method !== 'POST') {
      jsonResponse(res, 405, { ok: false, error: 'method not allowed' })
      return
    }
    try {
      const body = await readJsonBody(req)
      if (typeof body.sessionId !== 'string') throw new Error('sessionId must be a string')
      const clientId = typeof body.clientId === 'string' ? body.clientId : ''
      const { changed } = store.accept(clientId, body.sessionId)
      accept(body.sessionId, { changed, clientId })
      jsonResponse(res, 200, { ok: true })
    } catch (error) {
      jsonResponse(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  }
}

/**
 * 宿主主题取值归一：只认 'dark' / 'light'，空值表示「清除上报」（桌面窗回落系统主题）。
 * 其他值直接报错而不是静默当空——客户端笔误（如 'Dark'）会安静地把配色带歪，
 * 而这类错误在两端截图对比前几乎看不出来。
 */
export function normalizeHostTheme(value) {
  if (value === '' || value === undefined || value === null) return ''
  if (value === 'dark' || value === 'light') return value
  throw new Error("theme must be 'dark', 'light' or ''")
}

/**
 * Web-client host-theme uplink: POST { theme: 'dark' | 'light' | '', clientId }（空串=清除）。
 * 桌面悬浮窗是独立 Electron 窗口，读不到宿主页面的 body[data-ds-dark-theme]，
 * 主题只能由网页端上报：有网页在线时桌面窗跟随宿主主题，两端菜单/气泡同色；
 * 没有网页在线（或上报过期）时快照里不带 hostTheme，桌面窗回落系统主题。
 * fire-and-forget，值真变化时通过 `accept` 的第二个参数把 changed 交给调用方广播。
 * @param accept - (theme, { changed, clientId }) => void；changed = 有效主题与上次不同。
 */
export function createThemeHandler({ accept, ttlMs = 10 * 60 * 1000, now = () => Date.now() }) {
  const reports = new Map()
  const keyOf = (clientId) => typeof clientId === 'string' && clientId.length > 0 && clientId.length <= 128
    ? clientId
    : 'legacy'
  const currentTheme = (timestamp) => {
    for (const [key, report] of reports) {
      if (timestamp - report.at >= ttlMs) reports.delete(key)
    }
    let latest = null
    for (const report of reports.values()) {
      if (!report.theme || (latest && latest.at > report.at)) continue
      latest = report
    }
    return latest?.theme || ''
  }
  return async (req, res) => {
    if (!localOnly(req, res)) return
    if (req.method !== 'POST') {
      jsonResponse(res, 405, { ok: false, error: 'method not allowed' })
      return
    }
    try {
      const body = await readJsonBody(req)
      const theme = normalizeHostTheme(body.theme)
      const clientId = typeof body.clientId === 'string' ? body.clientId : ''
      const timestamp = now()
      const previous = currentTheme(timestamp)
      const key = keyOf(clientId)
      if (theme) reports.set(key, { theme, at: timestamp })
      else reports.delete(key)
      const next = currentTheme(timestamp)
      accept(next, { changed: next !== previous, clientId })
      jsonResponse(res, 200, { ok: true })
    } catch (error) {
      jsonResponse(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  }
}

/**
 * Scan assets/pets/ for pet directories and their GIF files.
 * @param root - the absolute assets/pets directory.
 * @returns discovery entries `[{ id, gifs }]`.
 */
export async function scanPetDirs(root) {
  let names
  try {
    names = await readdir(root, { withFileTypes: true })
  } catch {
    return []
  }
  const out = []
  for (const entry of names) {
    if (!entry.isDirectory() || !isValidPetId(entry.name)) continue
    const dir = join(root, entry.name)
    let gifs = []
    let manifest = { pics: 0 }
    try {
      const files = await readdir(dir)
      gifs = files.filter((f) => f.endsWith(PET_MOOD_EXT))
      if (files.includes(PET_MANIFEST)) {
        manifest = parsePetManifest(await readFile(join(dir, PET_MANIFEST), 'utf8'))
      }
      // 自动统计作品图数量：pics/<n>.png 有多少张就画多少张，
      // 直接往 pics/ 文件夹放图即可，无需手动改 pet-manifest.json。
      let pics = 0
      try {
        pics = (await readdir(join(dir, 'pics'))).filter((f) => /^\d{1,3}\.png$/i.test(f)).length
      } catch { /* 无 pics 目录 */ }
      if (pics > 0) manifest.pics = pics
    } catch {
      gifs = []
    }
    out.push({ id: entry.name, gifs, manifest })
  }
  return out
}

/**
 * The pets endpoint: GET the merged registry view; PATCH /pets/<id> with
 * `{ enabled?, name?, active? }` to enable/disable, rename, or activate one
 * pet. All mutations go through settings.update, so they persist and the
 * settings watch refreshes the registry.
 */
export function createPetsHandler({ settings, refreshRegistry }) {
  return async (req, res) => {
    if (!localOnly(req, res)) return
    const pathname = new URL(req.url ?? '/', 'http://x').pathname
    const rest = pathname.slice(PETS_ENDPOINT.length)
    if (req.method === 'GET') {
      if (rest !== '' && rest !== '/') {
        jsonResponse(res, 404, { error: 'not found' })
        return
      }
      jsonResponse(res, 200, { ok: true, ...(await refreshRegistry()) })
      return
    }
    if (req.method !== 'PATCH') {
      jsonResponse(res, 405, { error: 'method not allowed' })
      return
    }
    const id = rest.startsWith('/') ? decodeURIComponent(rest.slice(1)) : null
    if (!id || !isValidPetId(id)) {
      jsonResponse(res, 404, { error: 'unknown pet' })
      return
    }
    try {
      const value = await readJsonBody(req)
      if (Object.keys(value).some((key) => !['enabled', 'name', 'active'].includes(key))) {
        throw new Error('patch contains an unknown field')
      }
      const current = settings.get()
      const next = { ...current, pets: upsertPet(current.pets ?? [], { id, ...value }) }
      if (value.active === true) next.activePetId = id
      await settings.update(next)
      jsonResponse(res, 200, { ok: true, ...(await refreshRegistry()) })
    } catch (error) {
      jsonResponse(res, 400, { error: error instanceof Error ? error.message : String(error) })
    }
  }
}

/**
 * Serve one pet's mood sticker: GET /assets/<petId>/<mood>.gif.
 * `parseAssetPath` is the traversal gate; missing files answer 404.
 */
export function createAssetsHandler(petsRoot) {
  return async (req, res) => {
    if (!localOnly(req, res)) return
    if (req.method !== 'GET') {
      jsonResponse(res, 405, { error: 'method not allowed' })
      return
    }
    const pathname = new URL(req.url ?? '/', 'http://x').pathname
    const parsed = parseAssetPath(pathname, ASSETS_PREFIX)
    if (!parsed) {
      jsonResponse(res, 404, { error: 'not found' })
      return
    }
    let file
    let type
    if (parsed.kind === 'pic') {
      file = join(petsRoot, parsed.petId, 'pics', `${parsed.index}.png`)
      type = 'image/png'
    } else {
      file = join(petsRoot, parsed.petId, `${parsed.mood}${PET_MOOD_EXT}`)
      type = 'image/gif'
    }
    try {
      const data = await readFile(file)
      res.writeHead(200, {
        'content-type': type,
        'cache-control': 'private, max-age=3600',
        'content-length': data.length,
      })
      res.end(data)
    } catch {
      jsonResponse(res, 404, { error: 'not found' })
    }
  }
}

/**
 * 一个会话的标题，只读宿主 `sessionTitle` 服务的权威口径。
 *
 * 该服务覆盖恢复运行的老会话：DSH 重启后不会重放 `session/title` 事件，但
 * `get()` 内部按会话日志折出最新标题，插件不必再自行翻日志。2026-09-09 起
 * DSH 已把同步读事件（`snapshotEvents`/`eventAt`/`ownEvents`）标为弃用并
 * 禁止新增调用，原先的日志折取回退因此下线；服务不在（非 DSH 宿主）时宁缺标题。
 * 服务读取统一走 `hostService()`：cordis 的属性访问在未 inject 时会直接抛错，
 * 可选链拦不住，只有 `ctx.get(name)` 能安全读到可选服务。
 */

/**
 * 读一个宿主服务。
 *
 * cordis 里 `ctx.foo` 只在 `foo` 对当前上下文可见（已 inject 或已 provide）时才是
 * 服务；否则属性访问直接抛 `cannot get property "foo" without inject`，可选链拦
 * 不住。本插件把 settings / credentials / sessionTitle 都当可选能力，静态 inject
 * 只声明 sessions，所以这些服务必须走 `ctx.get(name)`。纯对象 mock 没有
 * `get()` 时才回落到属性访问。取不到时统一返回 null，调用方据此降级。
 */
export function hostService(ctx, name) {
  if (typeof ctx?.get === 'function') {
    try {
      return ctx.get(name) ?? null
    } catch {
      return null
    }
  }
  try {
    return ctx?.[name] ?? null
  } catch {
    return null
  }
}

function sessionTitleOf(ctx, session) {
  if (!session) return undefined
  const service = hostService(ctx, 'sessionTitle')
  const get = service?.get
  // 服务未安装/已停用（例如 profile 停用了 session-title）：返回 null 表示
  // 「不可用」，与「服务在、但会话还没有标题」的 undefined 区分开，调用方据此
  // 决定是否保留后续重试机会。
  if (typeof get !== 'function') return null
  try {
    const title = get.call(service, session)?.title
    return title ? String(title).trim() || undefined : undefined
  } catch {
    return null // 调用期异常（context 失活等）：同样允许重试
  }
}

/** `sessionTitleOf` 的按 id 取 Session 版本。 */
export function readSessionTitle(ctx, sessionId) {
  let session
  try {
    session = ctx?.sessions?.get?.(sessionId)
  } catch {
    return undefined
  }
  const title = sessionTitleOf(ctx, session)
  return title === null ? undefined : title
}

/**
 * 关掉「响应子 Agent」时，把队列里仍留着的子会话完成卡一并撤掉。那些卡是开关还开着时
 * 入队的，网页端那层合成卡过滤管不到宿主队列，会一直显示到被点掉或该会话重新活动。
 * 判定走宿主自己记录的 id 集合而不是 live Session：短命子会话往往在关开关前就已 dispose，
 * 那时取不到 Session，靠它判断会漏清。
 * @param completionQueue - 宿主完成提醒队列（key 是真实 sessionId）。
 * @param isSubagentSession - 该 sessionId 是否属于子会话。
 * @returns 是否真的删掉了条目（调用方据此决定要不要广播）。
 */
export function dropSubagentCompletions(completionQueue, isSubagentSession) {
  let dropped = false
  for (const sessionId of [...completionQueue.keys()]) {
    let subagent = false
    try {
      subagent = isSubagentSession(sessionId) === true
    } catch {
      continue
    }
    if (subagent) {
      completionQueue.delete(sessionId)
      dropped = true
    }
  }
  return dropped
}

/**
 * Build the pet snapshot served to the browser: the active PULSE overlay
 * wins while its deadline is live, otherwise the reducer's latest state.
 * `petId` (the active pet) rides along so the client can resolve sticker
 * URLs; it resolves through the registry, not the raw config.
 */
export function createStateSnapshot({ getLatest, getPulse, getConfig, getPetId, getBootId, getDesktopActive, getDesktopStatus, getWebClients, getActivePet, getStates, getCompletions, getCurrent, getTheme, getSessionTitle, getProject, getBalanceRevision, getVisualRevision = createVisualRevision(), isReadingReady }) {
  const petIdOf = typeof getPetId === 'function' ? getPetId : () => DEFAULT_PET_ID
  const bootIdOf = typeof getBootId === 'function' ? getBootId : () => undefined
  const webClientsOf = typeof getWebClients === 'function' ? getWebClients : () => 0
  const activePetOf = typeof getActivePet === 'function' ? getActivePet : () => undefined
  const statesOf = typeof getStates === 'function' ? getStates : () => []
  const completionsOf = typeof getCompletions === 'function' ? getCompletions : () => []
  const currentOf = typeof getCurrent === 'function' ? getCurrent : () => undefined
  const themeOf = typeof getTheme === 'function' ? getTheme : () => ''
  const titleOf = typeof getSessionTitle === 'function' ? getSessionTitle : () => undefined
  const projectOf = typeof getProject === 'function' ? getProject : () => undefined
  // 工作区标题（用户可改名）由宿主注入；没有则保留 reducer 的 cwd 回退值。
  const withProject = (entry) => {
    if (!entry) return entry
    const sid = entry.targetSessionId || entry.sessionId
    const project = sid ? projectOf(sid) : undefined
    if (!project || project === entry.project) return entry
    const next = { ...entry, project }
    // reducer 早已把旧的 cwd 名拼进 detail 首段（`project · 阶段`）。只换 project
    // 字段会出现「悬停提示/背板 tip 是工作区名、卡片第二行还是旧名」，故同步替换。
    const prefix = typeof entry.project === 'string' && entry.project ? entry.project + ' · ' : ''
    if (prefix && typeof entry.detail === 'string' && entry.detail.startsWith(prefix)) {
      next.detail = project + ' · ' + entry.detail.slice(prefix.length)
    }
    return next
  }
  const withTitle = (entry) => {
    if (!entry || entry.title) return entry
    const sid = entry.targetSessionId || entry.sessionId
    const title = sid ? titleOf(sid) : undefined
    return title ? { ...entry, title } : entry
  }
  return () => {
    const config = publicConfig(getConfig())
    const desktopStatus = getDesktopStatus?.() ?? (getDesktopActive?.() ? 'ready' : 'off')
    const now = Date.now()
    const pulse = getPulse()
    const base = getLatest()
    const activePulse = pulse && pulse.until > now ? pulse : undefined
    const source = withProject(activePulse ?? base)
    // One entry per tracked session for the stacked-bubble view. The active
    // PULSE overlay (success / error flash) overrides its own session's entry
    // so the flash lands on the right bubble, not on the primary.
    const stateEntries = statesOf()
    let pulseMatched = false
    const sessions = stateEntries.map((entry) => {
      if (activePulse && activePulse.sessionId === entry.sessionId) {
        pulseMatched = true
        if (entry.state === PetState.WAITING) return withTitle(entry)
        return withTitle({
          ...entry,
          state: activePulse.state,
          mood: activePulse.mood ?? entry.mood,
          phase: activePulse.phase ?? entry.phase,
          message: activePulse.message ?? entry.message,
          detail: activePulse.detail ?? entry.detail,
          title: activePulse.title ?? entry.title,
          approval: entry.approval === true,
          planReview: entry.planReview === true,
          ask: entry.ask === true,
          completed: activePulse.state === PetState.SUCCESS,
          pulseUntil: activePulse.until,
        })
      }
      return withTitle(entry)
    })
    // Completed sessions are absent from reducer.states(). Add the transient
    // pulse card while it is live; persistent reminders are merged below.
    if (activePulse && activePulse.sessionId && !pulseMatched) {
      sessions.push(withTitle({
        sessionId: activePulse.sessionId,
        state: activePulse.state,
        mood: activePulse.mood ?? '06',
        phase: activePulse.phase ?? 'pulse',
        message: activePulse.message ?? '',
        detail: activePulse.detail ?? 'DSH',
        project: activePulse.project,
        task: activePulse.task,
        progress: activePulse.progress,
        attention: activePulse.state === PetState.WAITING || activePulse.state === PetState.ERROR,
        approval: false,
        ask: false,
        planReview: false,
        completed: activePulse.state === PetState.SUCCESS,
        updatedAt: now,
        pulseUntil: activePulse.until,
        title: activePulse.title,
      }))
    }
    const currentId = currentOf() || undefined
    for (const completion of completionsOf()) {
      if (!completion.manualUnread && completion.sessionId === currentId && completion.fromReading) continue
      const liveIndex = sessions.findIndex((entry) => entry.sessionId === completion.sessionId)
      if (liveIndex >= 0) {
        const live = sessions[liveIndex]
        if (live.state === PetState.SUCCESS && live.pulseUntil > now) {
          sessions[liveIndex] = {
            ...live,
            targetSessionId: completion.sessionId,
            completionNotification: true,
            manualUnread: completion.manualUnread,
            fromReading: completion.fromReading,
          }
        } else if (live.state === PetState.ERROR && completion.manualUnread) {
          sessions[liveIndex] = { ...live, manualUnread: true }
        }
        continue
      }
      sessions.push(withTitle({
        ...completion,
        sessionId: `completion:${completion.sessionId}`,
        targetSessionId: completion.sessionId,
        state: completion.failed ? PetState.ERROR : PetState.SUCCESS,
        mood: completion.mood ?? '03',
        completed: !completion.failed,
        completionNotification: !completion.failed,
        attention: !!completion.failed,
        approval: false,
        ask: false,
        planReview: false,
      }))
    }
    for (let i = 0; i < sessions.length; i += 1) sessions[i] = withProject(sessions[i])
    sessions.sort((left, right) => compareSessions(left, right, currentId))
    return {
      ok: true,
      enabled: config.enabled === true,
      visualRevision: getVisualRevision(config),
      scale: config.scale,
      mirror: config.mirror === true,
      bubbleScaleSync: config.bubbleScaleSync !== false,
      bubbleScaleRatio: config.bubbleScaleRatio,
      bubbleFixedSize: config.bubbleFixedSize,
      ...layoutConfig(config),
      opacity: config.opacity,
      locked: config.locked === true,
      openRequestOnClick: config.openRequestOnClick !== false,
      bubble: config.showBubble !== false,
      // 客户端统一读 showBubble（与配置字段同名）；bubble 为旧字段别名，保留兼容
      showBubble: config.showBubble !== false,
      showBubbleStatus: config.showBubbleStatus !== false,
      showBubbleUsage: config.showBubbleUsage === true,
      bubbleIdleSec: config.bubbleIdleSec ?? defaults.bubbleIdleSec,
      usageMode: config.usageMode ?? 'ledger',
      // 独立桌面窗没有账号服务。快照只同步失效次数，断线重连也能撤下旧金额。
      balanceRevision: getBalanceRevision?.(),
      // platformToken 不进 /state 快照：快照经 SSE 广播给所有订阅者（任意网页标签
      // 页、桌面窗），明文带令牌等于把平台凭证散给每个连上快照的页面。
      // /config 也只返回 clientConfig，不会收到令牌明文。令牌的权威存放地是
      // DSH 凭据中心（设置页写入）；旧配置字段只服务升级迁移与读取回落。
      paused: config.paused === true,
      hidden: config.hidden === true,
      desktopActive: desktopStatus === 'ready',
      desktopStatus,
      // 网页端订阅者数（不含桌宠窗）：桌面端据此判断「有没有网页开着」，
      // 待机气泡不再重复打开系统浏览器。
      webClients: webClientsOf(),
      // 已有完整的官方已读基线时，网页不得从滞后的侧栏再次合成宿主已撤下的卡片。
      readingReady: isReadingReady?.() === true,
      desktopMode: config.desktopMode === true,
      // 没有任何可显示宠物时 activePetId 为 null（resolveActive 的约定）：
      // 快照带 petId=undefined（JSON 序列化省略），客户端据此整体隐藏桌宠。
      // 不能回落 DEFAULT_PET_ID——那会把用户刚禁用的宠物原样画回来（issue #34）。
      petId: petIdOf() ?? undefined,
      // 本代插件的代际标识：客户端发现快照里的 bootId 与自己首次见到的不一致，
      // 说明自己是宿主重挂载后残留的上一代僵尸，立即自拆（issue #34）。
      bootId: bootIdOf() || undefined,
      // 网页端上报的「用户正在看的会话」；空串=清除，回落为缺失（JSON 序列化时省略该字段）
      currentSessionId: currentId,
      // 网页端上报的宿主主题（'dark' / 'light'）；字段缺失=没有网页在线或上报过期，
      // 桌面悬浮窗据此回落系统主题。桌面窗是独立窗口，本身读不到宿主页面主题。
      hostTheme: themeOf() || undefined,
      posX: config.posX ?? null,
      posY: config.posY ?? null,
      // 旧版相对位置（仅供迁移）
      posRelX: config.posRelX ?? null,
      posRelY: config.posRelY ?? null,
      // 位置锚点：最近那条边 + 到它的像素距离，换屏后边距不变
      posAnchorX: config.posAnchorX ?? null,
      posGapX: config.posGapX ?? null,
      posAnchorY: config.posAnchorY ?? null,
      posGapY: config.posGapY ?? null,
      desktopX: config.desktopX ?? null,
      desktopY: config.desktopY ?? null,
      pics: activePetOf()?.pics ?? 0,
      state: source?.state ?? PetState.IDLE,
      mood: activePulse?.mood ?? source?.mood ?? '06',
      phase: source?.phase ?? 'no-session',
      message: activePulse?.message ?? source?.message ?? '蕾米埃尔待机中~',
      detail: source?.detail ?? 'DSH',
      project: source?.project ?? base?.project,
      task: base?.task ?? undefined,
      progress: base?.progress ?? undefined,
      pulseUntil: activePulse ? activePulse.until : 0,
      sessions,
      updatedAt: now,
      ts: now,
    }
  }
}

/**
 * Server-Sent Events hub for the pet state stream.
 *
 * A fresh subscriber immediately receives the current snapshot (so the
 * EventSource handshake doubles as a state read), then every `broadcast()`
 * pushes the latest snapshot. Heartbeat comment frames keep proxies from
 * timing the connection out; `close()` ends every client.
 *
 * Subscribers carry a client type: `add(res, { client: 'pet' })` marks the
 * desktop pet window, which keeps a permanent subscription but drops any
 * frame carrying a `kind` field. `notify()` therefore counts only web
 * clients as delivered — otherwise a running desktop window would make
 * every session-action look delivered and starve the pending-action replay.
 */
export function createStreamHub({
  serve,
  onClientsChanged,
  maxClients = 64,
  maxClientsPerSource = 8,
  maxBufferedBytes = 64 * 1024,
  slowClientTimeoutMs = 5000,
}) {
  const clients = new Map() // res -> { client: 'pet' | 'web' }
  // 订阅者集合变化（接入/断开/失败清理）时通知调用方：快照里的 webClients 就来自这里，
  // 没有它的话「有没有网页开着」得等下一次广播才知道（待机气泡、自动已读都要用它）。
  const notifyClientsChanged = typeof onClientsChanged === 'function' ? onClientsChanged : () => {}
  const drop = (res) => {
    const meta = clients.get(res)
    if (!meta) return
    if (meta.slowTimer) clearTimeout(meta.slowTimer)
    clients.delete(res)
    try {
      res.end?.()
    } catch {
      /* already closed */
    }
    notifyClientsChanged()
  }
  const sourceCount = (client) => {
    let count = 0
    for (const meta of clients.values()) if (meta.client === client) count++
    return count
  }
  const writeFrame = (res, frame) => {
    const meta = clients.get(res)
    if (!meta) return false
    const bytes = Buffer.byteLength(frame)
    if (bytes > maxBufferedBytes || Number(res.writableLength) > maxBufferedBytes) {
      drop(res)
      return false
    }
    try {
      const ok = res.write(frame)
      if (Number(res.writableLength) > maxBufferedBytes) {
        drop(res)
        return false
      }
      if (!ok && !meta.slowTimer) {
        meta.slowTimer = setTimeout(() => drop(res), slowClientTimeoutMs)
        meta.slowTimer.unref?.()
        res.once?.('drain', () => {
          if (meta.slowTimer) {
            clearTimeout(meta.slowTimer)
            meta.slowTimer = null
          }
        })
      }
      return true
    } catch {
      drop(res)
      return false
    }
  }
  const send = (res, payload) => {
    return writeFrame(res, `data: ${JSON.stringify(payload)}\n\n`)
  }
  const heartbeat = setInterval(() => {
    for (const res of [...clients.keys()]) {
      writeFrame(res, ': ping\n\n')
    }
  }, 25000)
  heartbeat.unref?.()
  return {
    accepts({ client } = {}) {
      const source = client === 'pet' ? 'pet' : 'web'
      return clients.size < maxClients && sourceCount(source) < maxClientsPerSource
    },
    add(res, { client } = {}) {
      const source = client === 'pet' ? 'pet' : 'web'
      if (!this.accepts({ client: source })) return false
      clients.set(res, { client: source, slowTimer: null })
      try {
        writeFrame(res, 'retry: 3000\n\n')
        send(res, serve())
      } catch {
        drop(res)
      }
      res.on?.('close', () => drop(res))
      res.on?.('error', () => drop(res))
      notifyClientsChanged()
      return clients.has(res)
    },
    broadcast() {
      const payload = serve()
      for (const res of [...clients.keys()]) send(res, payload)
    },
    send(res, payload) {
      return send(res, payload)
    },
    notify(payload) {
      let delivered = 0
      for (const [res, meta] of [...clients]) {
        if (payload.kind === 'session-action' && meta.client === 'pet') continue
        if (writeFrame(res, `data: ${JSON.stringify(payload)}\n\n`) && meta.client !== 'pet') delivered++
      }
      return delivered
    },
    get size() {
      return clients.size
    },
    /** 网页端订阅者数（不含桌宠窗）：判断「有没有网页开着」的权威信号。 */
    get webSize() {
      let total = 0
      for (const meta of clients.values()) if (meta.client !== 'pet') total++
      return total
    },
    close() {
      clearInterval(heartbeat)
      for (const [res, meta] of [...clients]) {
        if (meta.slowTimer) clearTimeout(meta.slowTimer)
        try {
          res.end()
        } catch {
          /* already closed */
        }
      }
      clients.clear()
      notifyClientsChanged()
    },
  }
}

function sseHeaders(res) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  })
}

/** 使用宿主实际监听的协议和地址。尚未绑定时，仅凭端口无法确定可用的 URL。 */
export function listenerOrigin(httpCtx) {
  try {
    const url = new URL(httpCtx.webServer.getOrigin())
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.origin
  } catch { /* 未绑定或监听地址无法表示为 URL */ }
  return ''
}

/**
 * 「在浏览器打开 DSH」优先使用宿主公布的应用 URL，包含 --public-url 设置。
 * @param httpCtx - 宿主上下文。
 * @param fallback - 无 webApp 服务时的回落值。
 */
export function advertisedOrigin(httpCtx, fallback) {
  try {
    const advertised = httpCtx?.get?.('webApp')?.getAdvertisedUrl?.()
    if (typeof advertised === 'string' && advertised) return advertised
  } catch { /* webApp 不可用 */ }
  return fallback
}

/**
 * 把旧配置里的平台令牌迁进 DSH 凭据中心，成功后清空配置里的明文。
 * 凭据服务不可用、只读或写入失败时保持原样（不丢值）；凭据中心已有值时
 * 不覆盖它，但仍会清掉配置里的旧明文副本。迁移是尽力而为。
 * @returns 是否把令牌写进了凭据中心（已配置时只清理旧副本，返回 false）
 */
export async function migratePlatformToken({ settings, credentials, logger = console }) {
  const legacy = String(settings?.get?.().platformToken || '').trim()
  if (!legacy) return false
  if (!credentials || typeof credentials.describe !== 'function' || typeof credentials.set !== 'function') return false
  try {
    const info = await credentials.describe('DEEPSEEK_PLATFORM_TOKEN')
    if (info?.configured === true) {
      if (typeof settings.update === 'function') await settings.update({ platformToken: '' })
      return false
    }
    if (info && info.writable === false) return false
    await credentials.set('DEEPSEEK_PLATFORM_TOKEN', legacy)
    if (typeof settings.update === 'function') await settings.update({ platformToken: '' })
    logger.info?.('dsh-pet-remielle: platform token migrated to the DSH credential store')
    return true
  } catch (error) {
    logger.warn?.(`dsh-pet-remielle: platform token migration skipped (${error?.message ?? error})`)
    return false
  }
}

function followSessionReading(scope, accept, logger) {
  const service = hostService(scope, 'sessionStatus')
  if (typeof service?.follow !== 'function') return
  const controller = new AbortController()
  const { signal } = controller
  let retry
  scope.effect(() => () => {
    clearTimeout(retry)
    controller.abort()
  })
  async function follow() {
    try {
      for await (const frame of service.follow(signal)) {
        if (signal.aborted) return
        if (frame.type === 'baseline') await accept(frame.items, true, signal)
        if (frame.type === 'changed') await accept([frame.state], false, signal)
      }
    } catch {
      if (!signal.aborted) logger.warn?.('DSH 阅读状态同步中断，稍后重试')
    }
    if (!signal.aborted) {
      retry = setTimeout(follow, 3000)
      retry.unref?.()
    }
  }
  follow()
}

const CUA_FIRST_USE_INTRO = 'DeepSeek Harness can now operate desktop apps for you. '
const CUA_MAC_PERMISSIONS = 'Computer use needs the Accessibility and Screen Recording permissions. Open Plugin settings and grant them before you start. '
const CUA_FIRST_USE_BODY = 'You will be asked to approve any app before the agent accesses it, '
  + 'actions run in the background whenever possible without taking over your mouse or keyboard unless you allow it, '
  + 'and pressing Stop in the conversation stops all operations. '
  + 'In Plugins → Computer use, you can turn this feature on or off and configure app permissions and preferences.'
const CUA_FIRST_USE_DETAILS = new Set([
  CUA_FIRST_USE_INTRO + CUA_FIRST_USE_BODY,
  CUA_FIRST_USE_INTRO + CUA_MAC_PERMISSIONS + CUA_FIRST_USE_BODY,
])

function computerRequestMessage(item) {
  if (item?.intent?.kind === 'approval') {
    if (item.id === 'cua-app-access') return '等待应用访问授权'
    if (item.id === 'cua-system-input') return '等待系统输入授权'
  }
  if (item?.id === 'cua-first-use' && item.intent === undefined && item.multiSelect !== true
    && item.question === 'New feature: computer use'
    && CUA_FIRST_USE_DETAILS.has(item.detail)
    && item.options?.length === 1 && item.options[0]?.label === 'Got it') {
    return '请确认电脑操作首次使用说明'
  }
}

function mount(ctx, config = {}, eventCtx = ctx) {
  const logger = ctx.logger ?? console
  const settings = createSettingsScope(ctx, config, eventCtx)
  const base = publicConfig(settings.get())

  // 代际标识：每次插件激活（含宿主停用后再启用）都会重新执行 mount，生成新值。
  // 快照带上它，让页面里上一代残留的僵尸客户端能在下一次轮询时识别
  // 「宿主已重挂载新实例」并自拆（issue #34：DSH 0.2 live patch 卸载不调用
  // 客户端清理钩子，单靠 404 连击检测会被快速停用→启用绕过）。
  const bootId = `boot-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

  const resolveCredential = (name) => {
    // credentials 是可选的（静态 inject 只有 sessions），属性访问在未 inject 时
    // 会抛 `cannot get property "credentials" without inject`，必须走 ctx.get()。
    const cred = hostService(eventCtx, 'credentials') ?? hostService(ctx, 'credentials')
    if (!cred || typeof cred.resolve !== 'function') return Promise.resolve(null) // 可选服务：未挂载/被隔离时余额降级
    try {
      return cred.resolve(name)
    } catch (err) {
      return Promise.reject(err)
    }
  }
  // 登录账号优先：余额与平台会话令牌都取宿主 deepseekAccount 服务（设置页「账号与余额」
  // 同源）。未登录、服务未挂载或查询失败时返回空，由 balance.js 回落 API key / 手填令牌。
  const accountMetadata = () => ({
    version: PET_VERSION,
    locale: 'zh_CN',
    timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
  })
  const accountService = () => hostService(eventCtx, 'deepseekAccount') ?? hostService(ctx, 'deepseekAccount')
  const balanceService = createBalanceService({
    resolveCredential,
    getPlatformToken: () => String(settings.get().platformToken || ''),
    getAccountBalance: async () => {
      const account = accountService()
      if (!account || typeof account.getBalance !== 'function') return null
      return account.getBalance(accountMetadata())
    },
    getAccountPlatformToken: async () => {
      const account = accountService()
      if (!account || typeof account.getPlatformSession !== 'function') return ''
      const session = await account.getPlatformSession()
      return session && session.token ? String(session.token) : ''
    },
    log: (code, error) => logger.error?.(`dsh-pet-remielle: ${code} ${error}`),
  })
  let usageModeNow = normalizeUsageMode(settings.get().usageMode)
  let balanceRevision = 0

  // 一次性迁移：旧配置里的平台令牌写进 DSH 凭据中心后清空配置，避免明文继续留在
  // profile 的 cordis.patch.yml。凭据服务可能晚于插件挂载（0.4.7 的 inject 只有
  // sessions，实测启动那一刻取不到 credentials），因此补「服务到达监听 + 几次短重试」；
  // 凭据不可用、只读或写入失败时保持原样，绝不丢值。
  let platformTokenMigrated = false
  let warnedMissingCredentials = false
  const ensurePlatformTokenMigrated = () => {
    if (platformTokenMigrated) return
    let legacy = ''
    try {
      legacy = String(settings.get().platformToken || '').trim()
    } catch {
      // 插件已停用/上下文失活：延迟重试没必要再跑，直接收尾。
      platformTokenMigrated = true
      return
    }
    if (!legacy) {
      platformTokenMigrated = true
      return
    }
    const credentials = hostService(eventCtx, 'credentials') ?? hostService(ctx, 'credentials')
    if (!credentials) {
      if (!warnedMissingCredentials) {
        warnedMissingCredentials = true
        logger.info?.('dsh-pet-remielle: waiting for the credentials service to migrate the platform token')
      }
      return
    }
    void migratePlatformToken({ settings, credentials, logger }).then((done) => {
      if (done) platformTokenMigrated = true
    })
  }
  ensurePlatformTokenMigrated()
  const offCredentialsArrived = (() => {
    try {
      return eventCtx.on('internal/service', (name) => {
        if (name === 'credentials') ensurePlatformTokenMigrated()
      })
    } catch { return undefined }
  })()
  if (typeof offCredentialsArrived === 'function' && typeof ctx.effect === 'function') {
    ctx.effect(() => offCredentialsArrived)
  }
  for (const delay of [1000, 4000, 10000]) {
    const timer = setTimeout(ensurePlatformTokenMigrated, delay)
    timer.unref?.()
    // 停用插件后定时器不能继续跑：否则会对已失活的 settings 取配置。
    if (typeof ctx.effect === 'function') ctx.effect(() => () => clearTimeout(timer))
  }

  const petsRoot = fileURLToPath(new URL('../assets/pets/', import.meta.url))

  const reducer = new PetReducer({
    includeSubagents: base.includeSubagents === true,
    // 标题的唯一来源：宿主 sessionTitle 服务（含恢复会话）。reducer 不再读会话日志。
    resolveTitle: (session) => sessionTitleOf(ctx, session),
  })
  let latest = createMessage(PetMessageKind.STATE, {
    state: PetState.IDLE,
    mood: '06',
    phase: 'plugin-start',
    stage: '待机中',
    message: '蕾米埃尔待机中~',
    detail: 'DSH · 等待下一次任务',
  })
  let pulse = null
  // 网页端按标签页上报当前会话（空串=清除）：只存内存，随下次快照/SSE 自然带出，
  // 上报本身 fire-and-forget，不触发 broadcast。每个标签页独立保存，避免隐藏页的
  // 清除请求抹掉可见页；页面崩溃/被杀时仍以 TTL 兜底，防止陈旧 currentSessionId
  // 持续误置顶或误自动 ack。TTL 取 10 分钟，远大于正常浏览间隔。
  const CURRENT_SESSION_TTL_MS = 10 * 60 * 1000
  const currentSessionStore = createCurrentSessionStore({ ttlMs: CURRENT_SESSION_TTL_MS })
  // 网页端上报的宿主主题（'dark' / 'light'，空串=清除/未上报）：桌面悬浮窗是独立
  // 窗口，拿不到宿主页面的 body[data-ds-dark-theme]，只能靠这条上报与网页端同色。
  // 与 currentSessionId 同理带 TTL：页面被杀时 pagehide 的清除上报不会执行，没有
  // TTL 桌面窗会一直挂着过期的宿主配色。主题变化比会话切换稀疏得多（网页端另有
  // 5 分钟心跳续期），TTL 留 10 分钟足够宽裕。
  const HOST_THEME_TTL_MS = 10 * 60 * 1000
  let reportedHostTheme = ''
  let reportedHostThemeAt = 0
  // Completed turns stay visible until the user opens their conversation.
  const completionQueue = new Map()
  let readingReady = false
  // 事件流里见过并被判定为子会话的 sessionId。关掉「响应子 Agent」时据此清掉队列里的
  // 残留完成卡——不能靠 live Session 判断：短命子会话往往在关开关前就已 dispose。
  const subagentSessionIds = new Set()

  const onMessage = (message) => {
    if (message.kind === PetMessageKind.PULSE) {
      pulse = { ...message, until: Date.now() + (message.ttlMs ?? 3000) }
      if (message.state === PetState.SUCCESS && message.sessionId) {
        completionQueue.set(message.sessionId, {
          sessionId: message.sessionId,
          // 用会话 ID 作为种子，让同一会话的兜底文案保持稳定。
          message: message.message ?? statusCopy('success', message.sessionId ?? ''),
          detail: message.detail ?? '任务已完成',
          project: message.project,
          title: message.title,
          task: message.task,
          progress: message.progress,
          phase: 'turn-end',
          updatedAt: Date.now(),
          completedAt: Date.now(),
        })
      }
      // The durable state beneath the overlay: after the pulse expires the
      // pet falls back to what the reducer remembered at pulse time.
      const resumed = reducer.sessions.get(reducer.selectedSessionId)
      latest = {
        protocolVersion: message.protocolVersion,
        kind: PetMessageKind.STATE,
        timestamp: Date.now(),
        sessionId: resumed?.id ?? message.sessionId,
        state: message.resumeState ?? PetState.IDLE,
        mood: message.resumeMood ?? '06',
        phase: resumed?.payload.phase ?? 'pulse-end',
        message: message.resumeMessage ?? '蕾米埃尔待机中~',
        detail: message.resumeDetail ?? 'DSH',
        task: resumed?.task,
        progress: resumed?.progress,
        project: resumed?.project,
      }
      return
    }
    if (message.kind === PetMessageKind.TASK) {
      // Attach task/progress to the durable state snapshot.
      latest = { ...latest, task: message.task, progress: message.progress, project: message.project, detail: message.detail }
      return
    }
    if (message.kind === PetMessageKind.STATE) {
      latest = message
      if (
        message.sessionId
        && message.state !== PetState.IDLE
        && message.state !== PetState.DISCONNECTED
      ) {
        completionQueue.delete(message.sessionId)
      }
    }
  }

  const settingsNow = () => settings.get()

  // Registry: merged view of discovered pet dirs + persisted config. Refreshed
  // on boot, on every config change, and on each registry request; the state
  // snapshot reads the last resolved active pet synchronously.
  let registry = { activePetId: DEFAULT_PET_ID, pets: [] }
  let refreshing = null
  const refreshRegistry = () => {
    if (refreshing) return refreshing
    refreshing = (async () => {
      try {
        const dirs = await scanPetDirs(petsRoot)
        const config = settings.get()
        registry = buildRegistry(dirs, config.pets ?? [], config.activePetId)
      } catch (error) {
        logger.error?.(`dsh-pet-remielle: registry refresh failed: ${String(error)}`)
      } finally {
        refreshing = null
      }
      return registry
    })()
    return refreshing
  }

  // webClients 要在快照里读 hub，而 hub 又要靠这份快照做 serve —— 用延迟绑定打破这个环。
  let hubRef = null
  // 网页端上报的当前会话：按标签页独立 TTL，宿主退出/页面崩溃后不残留僵尸 id。
  // 快照与「当前会话失败即已读」判定共用这一个口径。
  const currentSessionNow = () => currentSessionStore.current()
  // 0.4 允许工作区共用目录，也允许会话移出原工作区。按归属查找，
  // 没有归属时保留卡片自己的 cwd 末段，不用路径反查其它工作区。
  let workspaceTitles
  const workspaceTitleOf = (sessionId) => {
    const registry = hostService(ctx, 'workspaceRegistry')
    if (!registry) return
    try {
      if (typeof registry.resolveBySession === 'function') return registry.resolveBySession(sessionId)?.title
      // 0.3 只能枚举成员。流式输出期间复用索引，工作区变更时立即失效。
      if (workspaceTitles?.registry !== registry || workspaceTitles.until <= Date.now()) {
        const titles = new Map()
        for (const workspace of registry.list()) {
          for (const id of workspace.sessionIds) {
            if (!titles.has(id)) titles.set(id, workspace.title)
          }
        }
        workspaceTitles = { registry, titles, until: Date.now() + 3000 }
      }
      return workspaceTitles.titles.get(sessionId)
    } catch { /* 工作区服务尚未就绪 */ }
  }
  const computerRequests = new Set()
  // Agent 与 Session 共用 id。通用暂停只覆盖运行态，不能推断它是审批或提问。
  const pauses = new Map()
  const withPause = entry => {
    if (!pauses.has(entry.sessionId) || (entry.state !== PetState.THINKING && entry.state !== PetState.WORKING)) return entry
    return { ...entry, state: PetState.WAITING, mood: '05', phase: 'paused', message: '任务已暂停', attention: true }
  }
  const visibleStates = () => {
    const states = reducer.states().map(withPause)
    if (!computerRequests.size) return states
    const byId = new Map(states.map(entry => [entry.sessionId, entry]))
    for (const request of computerRequests) {
      if (request.subagent && !reducer.includeSubagents) continue
      const { sessionId, message, updatedAt } = request
      byId.set(sessionId, {
        sessionId, message, updatedAt, state: PetState.WAITING, phase: 'computer-use', mood: '05',
        project: byId.get(sessionId)?.project, detail: '请在会话中确认', ask: true, attention: true,
      })
    }
    return [...byId.values()]
  }
  const getVisualRevision = createVisualRevision()
  const order = createVisualOrder(bootId)
  const serveState = createStateSnapshot({
    getLatest: () => withPause(latest),
    getPulse: () => pulse,
    getConfig: settingsNow,
    getPetId: () => registry.activePetId,
    getBootId: () => bootId,
    getVisualRevision,
    getDesktopStatus: () => desktopStatus,
    getWebClients: () => (hubRef ? hubRef.webSize : 0),
    getBalanceRevision: () => balanceRevision,
    getActivePet: () => registry.pets.find((pet) => pet.id === registry.activePetId),
    getStates: visibleStates,
    getCompletions: () => [...completionQueue.values()],
    isReadingReady: () => readingReady,
    getCurrent: () => currentSessionNow(),
    getTheme: () => (Date.now() - reportedHostThemeAt < HOST_THEME_TTL_MS ? reportedHostTheme : ''),
    getSessionTitle: (sessionId) => readSessionTitle(ctx, sessionId),
    getProject: workspaceTitleOf,
  })

  const hub = createStreamHub({
    serve: serveState,
    // 订阅者接入/断开都要重算一次快照：webClients 变了，而待机气泡与自动已读都读它。
    onClientsChanged: () => { if (hubRef) hubRef.broadcast() },
  })
  hubRef = hub
  // domain/changed 早于实体完成赋值。等本轮写入结束，再向网页和桌面推送新标题。
  let workspaceRefresh
  const offWorkspace = eventCtx.on('domain/changed', (change) => {
    if (change.domain !== 'workspace' || change.table !== 'workspaces' || workspaceRefresh) return
    workspaceRefresh = setImmediate(() => {
      workspaceRefresh = undefined
      workspaceTitles = undefined
      hub.broadcast()
    })
  }, { global: true })
  // 无网页在线时的点击卡兜底：只保留最新一条，下一个 SSE 订阅者握手时重放
  const pendingActions = createPendingActionStore()

  let desktopStatus = 'off'

  // 先清除 Host 缓存，再通知各窗口读取。平台用量令牌轮换和登录提示不代表换号。
  const invalidateBalance = (accountChanged) => {
    balanceService.invalidate({ accountChanged })
    balanceRevision++
    hub.broadcast()
  }
  const accountListeners = [
    eventCtx.on('credentials/record-updated', (key) => {
      if (key === 'deepseek-account-platform/default') invalidateBalance(true)
    }),
    eventCtx.on('credentials/reference-updated', (ref) => {
      if (ref === 'DEEPSEEK_API_KEY') invalidateBalance(true)
      if (ref === 'DEEPSEEK_PLATFORM_TOKEN') invalidateBalance(false)
    }),
    eventCtx.on('deepseek-account/session-expired', () => invalidateBalance(true)),
    eventCtx.on('deepseek-account/model-sign-in-required', () => invalidateBalance(false)),
  ]
  ctx.effect(() => () => {
    for (const off of accountListeners) off?.()
    balanceService.invalidate()
  })

  // Observe every DSH session. Loader entries may live inside a scoped
  // composition, so use the unscoped root bus and dispose explicitly.
  // 会话重新开工或永久删除时直接清队列，普通释放保留宿主确认的未读。
  // 这些变更需要独立广播，因为后台卡片可能不会触发选中会话的渲染。
  const completionSessionIdOf = (session) => {
    const id = String(session?.header?.id ?? session?.id ?? '')
    return id || null
  }
  const clearComputerRequests = (sessionId) => {
    const before = computerRequests.size
    for (const request of computerRequests) {
      if (request.sessionId === sessionId) computerRequests.delete(request)
    }
    return before !== computerRequests.size
  }
  const notifyQuestions = () => {
    try { hub.broadcast() } catch { logger.warn?.('电脑操作提醒刷新失败') }
  }
  const watchdog = createTurnWatchdog({ signal: ctx.fiber?.signal })
  const offPaused = eventCtx.on('agent/paused', ({ agent, id }) => {
    const sessionId = agent?.id ?? completionSessionIdOf(agent?.session)
    if (!sessionId || !id) return
    const active = pauses.get(sessionId)
    if (active) {
      active.add(id)
      return
    }
    pauses.set(sessionId, new Set([id]))
    watchdog.feed(sessionId)
    hub.broadcast()
  }, { global: true })
  const offResumed = eventCtx.on('agent/resumed', ({ agent, id }) => {
    const sessionId = agent?.id ?? completionSessionIdOf(agent?.session)
    const active = pauses.get(sessionId)
    // 取消也只结束对应的暂停，最后一个等待结束后重新计时。
    if (!active?.delete(id) || active.size) return
    pauses.delete(sessionId)
    watchdog.feed(sessionId)
    hub.broadcast()
  }, { global: true })
  const offAgentDisposed = eventCtx.on('agent/disposed', ({ agent }) => {
    const sessionId = agent?.id ?? completionSessionIdOf(agent?.session)
    // Agent 可能早于 session/disposed 消失，缺少 turn/end 的卡仍需复核。
    if (reducer.sessions.get(sessionId)?.turnActive) watchdog.feed(sessionId)
    else watchdog.end(sessionId)
    if (pauses.delete(sessionId)) hub.broadcast()
  }, { global: true })
  const offQuestions = eventCtx.on('user-questions/request', async (request, next) => {
    const message = request.questions?.length === 1 && computerRequestMessage(request.questions[0])
    const session = request.agent?.session
    const sessionId = completionSessionIdOf(session)
    if (!message || !sessionId || request.signal?.aborted) return next()
    const reminder = { sessionId, subagent: isSubagent(session), updatedAt: Date.now(), message }
    const remove = () => {
      if (!computerRequests.delete(reminder)) return
      watchdog.feed(sessionId)
      notifyQuestions()
    }
    watchdog.feed(sessionId)
    computerRequests.add(reminder)
    request.signal?.addEventListener('abort', remove, { once: true })
    try {
      notifyQuestions()
      return await next()
    } finally {
      request.signal?.removeEventListener('abort', remove)
      remove()
    }
  }, { global: true, prepend: true })
  const dropCompletion = (session) => {
    const id = completionSessionIdOf(session)
    if (!id || !completionQueue.delete(id)) return
    // 记账集合跟着队列走：卡没了就不必再记着它是子会话，集合大小因此与队列同阶。
    subagentSessionIds.delete(id)
    hub.broadcast()
  }
  const dismissErrorIfNeeded = (sessionId) => {
    if (reducer.sessions.get(sessionId)?.state !== PetState.ERROR) return
    for (const message of reducer.dismissError(sessionId)) onMessage(message)
    // #render 只在选中会话签名变化时发消息；后台 ERROR 已读时可能返回 []，
    // 但 states() 已经少了这张卡，必须照样推快照。
    hub.broadcast()
  }
  // followSessionReading 串行处理记录，删除通知可使正在等待的那一次冷读失效。
  let readingSessionId
  const syncReading = async (records, baseline, signal) => {
    let changed = false
    if (baseline) {
      const available = new Set(records.map(record => record.sessionId))
      for (const [id, entry] of completionQueue) {
        if (entry.fromReading && !available.has(id)) {
          completionQueue.delete(id)
          subagentSessionIds.delete(id)
          changed = true
        }
      }
    }
    for (const { sessionId, completedTurn, readTurn, manualUnread, failed } of records) {
      if (completedTurn < (reducer.sessions.get(sessionId)?.turn ?? 0)) continue
      if (!manualUnread && completedTurn <= readTurn) {
        if (completionQueue.delete(sessionId)) {
          subagentSessionIds.delete(sessionId)
          changed = true
        }
        // DSH 仅把 error 标为 failed，max-tokens 和 interrupted 同样会生成耐久错误卡。
        // 前面的回合检查排除了旧记录，dismissError 不会清掉审批或工具报错脉冲。
        dismissErrorIfNeeded(sessionId)
        continue
      }
      let session = ctx.sessions?.get?.(sessionId)
      if (!session && !completionQueue.has(sessionId)) {
        readingSessionId = sessionId
        try {
          session = await hostService(ctx, 'sessionPersistence')?.stat?.(sessionId, { signal })
          if (readingSessionId !== sessionId) continue
        } catch {
          if (signal.aborted) return
          continue
        } finally {
          readingSessionId = undefined
        }
        if (signal.aborted) return
        if (!session || completedTurn < (reducer.sessions.get(sessionId)?.turn ?? 0)) continue
      }
      const existing = completionQueue.get(sessionId)
      if (isSubagent(session)) {
        if (!reducer.includeSubagents) continue
        subagentSessionIds.add(sessionId)
      }
      const project = existing?.project ?? session?.header?.cwd?.split(/[\\/]/).filter(Boolean).pop()
      completionQueue.set(sessionId, {
        sessionId, project, updatedAt: existing?.updatedAt ?? Date.now(),
        ...(existing?.completedAt && !failed ? existing : unreadCopy(project, failed)),
        fromReading: true, manualUnread, failed,
      })
      changed = true
    }
    if (baseline && !readingReady) {
      readingReady = true
      changed = true
    }
    if (changed) hub.broadcast()
  }
  ctx.inject?.(['sessionStatus'], scope => {
    scope.effect(() => () => {
      if (!readingReady) return
      readingReady = false
      hub.broadcast()
    })
    followSessionReading(scope, syncReading, logger)
  })
  // timed 提问：阻塞式 schema 不会进 userQuestions 投影，只有 timed 模式在前台
  // 等待结束后仍可回答，投影里保留 state==='continued' 的条目。未挂载投影服务时跳过。
  const syncAnswerable = (session) => {
    if (reducer.includeSubagents !== true && isSubagent(session)) return []
    const projections = hostService(eventCtx, 'sessionProjections') ?? hostService(ctx, 'sessionProjections')
    const read = projections?.getProjections
    if (typeof read !== 'function') return []
    let active
    try {
      const snapshot = read.call(projections, session, ['userQuestions'])
      if (snapshot?.meta?.userQuestions?.error) return []
      active = snapshot?.values?.userQuestions?.active
    } catch { return [] }
    const continued = Array.isArray(active) ? active.filter((entry) => entry?.state === 'continued') : []
    return reducer.syncAnswerable(session, continued)
  }
  // 回合是否打开由 Agent 和边界决定，提问和待办各自恢复。已结束回合可能仍留有旧清单。
  const restoreActiveTurns = sessions => {
    const projections = hostService(eventCtx, 'sessionProjections') ?? hostService(ctx, 'sessionProjections')
    try { sessions ??= ctx.sessions?.list?.() ?? [] } catch { return }
    const agents = hostService(ctx, 'agents')
    for (const session of sessions) {
      const id = completionSessionIdOf(session)
      if (!id || (!reducer.includeSubagents && isSubagent(session))) continue
      const record = reducer.sessions.get(id)
      if (record && !record.turnActive && record.state !== PetState.IDLE) continue
      let boundary, snapshot
      try {
        if (!record?.turnActive) {
          if (agents?.get?.(id)?.status !== 'running') continue
          boundary = agents.turnBoundaryOf(session)
          if (boundary?.openTurnStartSeq == null || !Number.isInteger(boundary.lastTurn)
            || boundary.lastTurn <= (record?.turn ?? -1)) continue
        }
      } catch { continue }
      if (boundary) {
        if (isSubagent(session)) subagentSessionIds.add(id)
        watchdog.feed(id)
        const start = { type: 'turn/start', seq: boundary.openTurnStartSeq, data: { turn: boundary.lastTurn } }
        for (const message of reducer.handle(session, start)) onMessage(message)
      }
      for (const message of syncAnswerable(session)) onMessage(message)
      try { snapshot = projections?.getProjections?.(session, ['todos']) } catch { continue }
      const todos = snapshot?.values?.todos
      if (snapshot?.meta?.todos?.error || (todos !== null && !Array.isArray(todos))) continue
      const replace = { type: 'todo/write', data: { todos: todos ?? [] } }
      for (const message of reducer.handle(session, replace)) onMessage(message)
    }
  }
  restoreActiveTurns()
  const offEvent = eventCtx.on('session/event', (session, event) => {
    const eventType = String(event?.type ?? '')
    // 子会话 id 记账：供「响应子 Agent」关闭时清理残留完成卡（见 subagentSessionIds）。
    if (isSubagent(session)) {
      const subagentId = completionSessionIdOf(session)
      if (subagentId) subagentSessionIds.add(subagentId)
    }
    // 看门狗活跃度：任何事件都刷新该会话的「最近活动」时间戳；
    // turn/end 已收尾回合，条目随之移除，不再参与悬挂判定。
    const sessionId = completionSessionIdOf(session)
    const boundary = eventType === 'turn/end' || eventType === 'turn/start'
    if (!boundary && !reducer.sessions.has(sessionId)) restoreActiveTurns([session])
    const clearedQuestion = boundary && clearComputerRequests(sessionId)
    const clearedPause = boundary && pauses.delete(sessionId)
    if (eventType === 'turn/end') watchdog.end(sessionId)
    else watchdog.feed(sessionId)
    if (pulse?.sessionId === sessionId
      && (eventType === 'turn/start' || (eventType === 'todo/write' && pulse.state === PetState.ERROR))) pulse = null
    if (eventType === 'turn/start' || eventType === 'tool/call') dropCompletion(session)
    const outgoing = [...reducer.handle(session, event), ...syncAnswerable(session)]
    const currentFailed = eventType === 'turn/end'
      && sessionId
      && sessionId === currentSessionNow()
      && reducer.states().some((entry) => entry.sessionId === sessionId && entry.state === PetState.ERROR)
    // 失败发生时人已经在这个对话里：当场已读，不进粉圈提醒。
    if (currentFailed) outgoing.push(...reducer.dismissError(sessionId))
    for (const message of outgoing) onMessage(message)
    if (outgoing.length || currentFailed || clearedQuestion || clearedPause
      || eventType === 'todo/write' || eventType === 'session/title'
      || eventType === 'approval/asked' || eventType === 'approval/decided') hub.broadcast()
  }, { global: true })
  const disposeSession = (sessionId, deleted = false) => {
    if (!sessionId) return
    clearComputerRequests(sessionId)
    pauses.delete(sessionId)
    // 普通释放只结束内存中的运行态。官方未读记录仍属于持久会话，保留子代理标记供开关过滤。
    if (deleted || !completionQueue.get(sessionId)?.fromReading) {
      completionQueue.delete(sessionId)
      subagentSessionIds.delete(sessionId)
    }
    if (pulse?.sessionId === sessionId) pulse = null
    watchdog.end(sessionId)
    for (const message of reducer.disposeSession({ id: sessionId })) onMessage(message)
  }
  const offDisposed = eventCtx.on('session/disposed', (session) => {
    disposeSession(completionSessionIdOf(session))
    hub.broadcast()
  }, { global: true })
  // 冷会话可能从未触发 disposed。只清理宿主确认已删除的成员，归档和删除失败不走这里。
  const offDeleted = eventCtx.on('workspace/session-deleted', ({ sessionIds }) => {
    for (const id of sessionIds) {
      if (readingSessionId === id) readingSessionId = undefined
      currentSessionStore.discard(id)
      pendingActions.discard(id)
      disposeSession(id, true)
    }
    hub.broadcast()
  }, { global: true })
  const offStream = eventCtx.on('agent/assistant-stream', ({ agent, frame }) => {
    if (frame?.type !== 'chunk' || !agent?.session) return
    const sessionId = completionSessionIdOf(agent.session)
    if (!reducer.sessions.has(sessionId)) restoreActiveTurns([agent.session])
    watchdog.feed(sessionId)
    const outgoing = reducer.handle(agent.session, { type: 'assistant/chunk', data: { chunk: frame.chunk } })
    for (const message of outgoing) onMessage(message)
    if (outgoing.length) hub.broadcast()
  }, { global: true })

  // 强杀可能不广播 turn/end。只在本地收起失联卡片，绝不终止宿主的实际任务。
  const retireStalledTurn = sessionId => {
    const record = reducer.sessions.get(sessionId)
    if (!record) return
    logger.info?.('dsh-pet-remielle: 收起长时间无事件的空闲会话')
    const session = { header: { id: sessionId, origin: record.subagent ? 'subagent' : undefined } }
    for (const message of reducer.handle(session, { type: 'turn/end', data: { reason: { kind: 'aborted' } } })) {
      onMessage(message)
    }
    hub.broadcast()
  }
  const watchdogTimer = setInterval(() => {
    for (const sessionId of watchdog.tick(visibleStates())) {
      if (ctx.fiber?.signal?.aborted) return
      const service = hostService(ctx, 'sessionController')
      const verify = () => watchdog.verify(sessionId, service, retireStalledTurn)
      const task = ctx.fiber?.task ? ctx.fiber.task(verify) : verify()
      task.catch(() => logger.warn?.('刷新超时会话失败'))
    }
  }, TURN_WATCHDOG_INTERVAL_MS)
  watchdogTimer.unref?.() // 双保险：即使宿主未走下方 dispose 钩子也不阻止进程退出

  let enabled = base.enabled
  const unwatch = settings.watch((next) => {
    const includeSubagents = next.includeSubagents === true
    const wasIncluding = reducer.includeSubagents === true
    for (const message of reducer.setIncludeSubagents(includeSubagents)) {
      onMessage(message)
      hub.broadcast()
    }
    // 开关由开转关：队列里此前入队的子会话完成卡要一起撤掉（网页端过滤只管合成卡）。
    if (wasIncluding && !includeSubagents) {
      for (const id of subagentSessionIds) watchdog.end(id)
      if (dropSubagentCompletions(completionQueue, (sessionId) => subagentSessionIds.has(sessionId))) {
        hub.broadcast()
      }
    }
    if ((!enabled && next.enabled) || (!wasIncluding && includeSubagents)) restoreActiveTurns()
    enabled = next.enabled
    // 用量模式切换时使余额缓存失效，下次请求立即按新模式计算
    const mode = normalizeUsageMode(next.usageMode)
    if (mode !== usageModeNow) {
      usageModeNow = mode
      balanceService.invalidate()
    }
    // enabled/scale/opacity/locked are read live by the client on every poll.
    refreshRegistry().then(() => hub.broadcast())
  })

  void refreshRegistry()

  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (httpCtx) => {
      // ---- desktop pet window (transparent always-on-top Electron) ----
      let desktop = undefined
      const closingWindows = new Map()
      let desktopDisposed = false
      const desktopRoutes = new Map()
      let desktopModeNow = settings.get().desktopMode === true
      let updateBlock = null
      let retryTimer
      let retries = 0
      let startedAt = 0
      let readyAt = 0
      let desktopReadyTimer
      const setDesktopStatus = status => {
        if (desktopStatus === status) return
        desktopStatus = status
        if (!desktopDisposed) hub.broadcast()
      }
      const clearDesktopTimers = () => {
        clearTimeout(desktopReadyTimer)
        clearTimeout(retryTimer)
        desktopReadyTimer = retryTimer = undefined
      }
      const markDesktopReady = () => {
        if (!desktop || desktopStatus !== 'starting') return
        clearDesktopTimers()
        readyAt = Date.now()
        logger.info?.(`dsh-pet-remielle: 桌面窗已就绪，耗时 ${readyAt - startedAt} ms`)
        setDesktopStatus('ready')
      }
      const stopDesktop = (reason, status = 'off') => {
        clearDesktopTimers()
        if (desktop) {
          const window = desktop
          desktop = undefined
          logger.info?.(`dsh-pet-remielle: 关闭桌面窗 (${reason})`)
          const stopping = window.stop(reason)
          closingWindows.set(window, stopping)
          stopping.then(result => {
            if (result !== false) closingWindows.delete(window)
          })
        }
        setDesktopStatus(status)
      }
      const desktopFailed = reason => {
        if (desktopStatus === 'ready' && Date.now() - readyAt >= DESKTOP_STABLE_MS) retries = 0
        const delay = DESKTOP_RETRY_DELAYS[retries]
        const shouldRetry = desktopModeNow && !desktopDisposed && delay !== undefined
        logger.warn?.(`dsh-pet-remielle: 桌面窗异常 (${reason})，${shouldRetry ? `${delay} ms 后重试` : '保留网页宠物，停止自动重试'}`)
        stopDesktop(reason, shouldRetry ? 'retrying' : reason)
        if (shouldRetry) {
          retries++
          retryTimer = setTimeout(() => {
            retryTimer = undefined
            startDesktop()
          }, delay)
          retryTimer.unref?.()
        }
      }
      const localOrigin = () => listenerOrigin(httpCtx)
      const openDshPage = async (res) => {
        try {
          const base = new URL(advertisedOrigin(httpCtx, localOrigin()))
          const entries = []
          httpCtx.emit(httpCtx.webServer, 'webserver/entry-url', base.href, entries)
          const entry = entries.find((candidate) => candidate.open)
          const connection = hostService(httpCtx, 'connection')
          const url = new URL(entry?.url ?? connection?.authenticatedUrl?.(base.href) ?? base.href)
          if (!['http:', 'https:'].includes(url.protocol) || url.origin !== base.origin) throw new Error()
          await openBrowser(url.href)
          res.writeHead(204).end()
        } catch {
          logger.warn?.('dsh-pet-remielle: 无法打开 DSH 网页，请从宿主的登录入口打开')
          res.writeHead(503).end()
        }
      }
      let fallbackBackend = null
      const desktopCacheDir = () => fallbackBackend ? dirname(fallbackBackend.command) : runtimeCacheDir()
      const onDesktopExit = (owner, code, userClosed, allowFetch) => {
        if (closingWindows.delete(owner) && !closingWindows.size && desktopStatus === 'stop-failed') {
          startDesktop()
        }
        // stop() 先清空旧实例的 child，但旧 Electron 的 exit 事件可能迟到；
        // 只有仍然挂在宿主 desktop 引用上的实例才能清理当前窗口。
        if (desktop !== owner) return
        const fallback = !desktopDisposed && desktopStatus === 'starting' && !fallbackBackend
          && windowsStartupFallback(owner.backend, code)
        clearDesktopTimers()
        desktop = undefined
        if (userClosed) {
          logger.info?.('dsh-pet-remielle: 已手动关闭桌面窗，保留网页宠物')
          setDesktopStatus('inactive')
        } else if (fallback) {
          fallbackBackend = fallback
          logger.warn?.('dsh-pet-remielle: Electron 启动时退出 (0x80000003)，改用 Windows 默认缓存')
          startDesktop(allowFetch)
        } else {
          desktopFailed(desktopStatus === 'ready' ? 'exited' : 'start-failed')
        }
      }
      const spawnWindow = (backend, allowFetch) => {
        if (getUpdateProgress().running) return setDesktopStatus('updating')
        startedAt = Date.now()
        setDesktopStatus('starting')
        let channel
        try {
          const window = new DesktopWindow({
            url: `${DESKTOP_ORIGIN}${PET_VIEW_ENDPOINT}`, backend,
            logger, onExit: (owner, code, userClosed) => onDesktopExit(owner, code, userClosed, allowFetch),
            posX: settings.get().desktopX, posY: settings.get().desktopY,
          })
          const connect = () => openDesktopChannel((req, res) => {
            if (desktop !== window) return res.writeHead(404).end()
            if (req.url === OPEN_WEB_PATH) return openDshPage(res)
            return dispatchDesktopRoute(desktopRoutes, req, res)
          }, logger)
          // 设置变更或热重载可能在 HMR 事务中启窗。监听器会把上下文传给之后的
          // 每个请求，令独立的 settings.update 被误判为嵌套事务。沿用宿主
          // watchConfig 的做法，仅在可用时让监听器脱离当前事务。
          const executing = hostService(httpCtx, 'hmr')?.executing
          channel = executing?.getStore?.() === true && typeof executing.exit === 'function'
            ? executing.exit(connect) : connect()
          window.channel = channel
          desktop = window
          void channel.ready.then(() => {
            if (desktop !== window) return
            logger.info?.(`dsh-pet-remielle: 启动桌面窗，第 ${retries + 1} 次尝试`)
            window.start()
            if (desktop !== window || desktopStatus !== 'starting') return
            desktopReadyTimer = setTimeout(() => {
              if (desktop === window && desktopStatus === 'starting') desktopFailed('timeout')
            }, DESKTOP_READY_TIMEOUT_MS)
            desktopReadyTimer.unref?.()
          }).catch((error) => {
            logger.error?.(`dsh-pet-remielle: 启动桌面窗失败：${String(error)}`)
            if (desktop === window) desktopFailed('start-failed')
          })
        } catch (error) {
          channel?.close()
          logger.error?.(`dsh-pet-remielle: 创建桌面窗失败：${String(error)}`)
          desktopFailed('start-failed')
        }
      }
      // 升级兼容：旧版把 Electron 下载在插件包内 vendor/，而自更新会清掉包内文件。
      // 本次启动若缓存还没有、旧 vendor 仍完整可用，就先把它迁移到包外缓存——
      // 走 ensureElectronRuntime 的迁移分支，旧目录可用时绝不会触发下载。
      const legacyVendorRoot = electronArtifact().vendorDir
      if (
        !isUsableElectronRoot(runtimeCacheDir({ platform: process.platform, arch: process.arch }), process.platform)
        && isUsableElectronRoot(legacyVendorRoot, process.platform)
      ) {
        void ensureElectronRuntime({
          onProgress: (m) => logger.info?.(`dsh-pet-remielle: ${m}`),
        }).catch((error) => {
          logger.info?.(`dsh-pet-remielle: 旧 Electron 运行时迁移失败，继续使用插件包内目录（${error?.message ?? error}）`)
        })
      }
      let confirmSent = false // prevent duplicate confirm dialogs
      let downloading = false
      const startDesktop = (allowFetch = false) => {
        if (desktop || desktopDisposed || !desktopModeNow) return
        if (getUpdateProgress().running) return setDesktopStatus('updating')
        if (updateBlock) return setDesktopStatus(updateBlock)
        if (downloading) return setDesktopStatus('downloading')
        if (closingWindows.size) {
          setDesktopStatus('starting')
          void Promise.all(closingWindows.values()).then(results => {
            if (desktopDisposed || desktop || desktopStatus !== 'starting') return
            if (results.includes(false)) setDesktopStatus('stop-failed')
            else startDesktop(allowFetch)
          })
          return
        }
        const backend = fallbackBackend ?? resolveBackend()
        if (backend && (!fallbackBackend || isUsableElectronRoot(desktopCacheDir()))) {
          spawnWindow(backend, allowFetch)
          return
        }
        // No Electron runtime yet.  Only fetch on demand when the user
        // *actively* turns desktop mode on (settings toggle or in-page
        // "open desktop window"); boot-time call stays on the in-page pet.
        setDesktopStatus('missing-runtime')
        if (!allowFetch) {
          logger.info?.('dsh-pet-remielle: desktop pet window unavailable (no backend), browser pet stays')
          return
        }
        if (confirmSent) return // already waiting for user confirmation
        if (fallbackBackend) {
          confirmSent = hub.notify({ protocolVersion: 1, kind: 'download', phase: 'confirm', defaultCache: true }) > 0
          return
        }
        confirmSent = true
        // 缺什么文件一并打出：运行时根残缺时「no backend」只有一句会看不出残缺点。
        // 运行时现在装在包外缓存；缓存不存在时回落到旧 vendor 目录做诊断。
        const cacheRoot = runtimeCacheDir({ platform: process.platform, arch: process.arch })
        const runtimeRoot = existsSync(cacheRoot) ? cacheRoot : electronArtifact().vendorDir
        const missing = missingRuntimeFiles(runtimeRoot, process.platform)
        logger.info?.(`dsh-pet-remielle: no Electron backend — requesting user confirmation to fetch (runtime root ${runtimeRoot}: ${missing.length ? missing.join(', ') : 'nothing, other candidates empty'})`)
        hub.notify({ protocolVersion: 1, kind: 'download', phase: 'confirm' })
      }
      // Only react when desktopMode itself flips: the watch fires on every
      // config change (scale/opacity/locked/bubble from wheel zoom, sliders
      // or the in-page menu), and starting the desktop window on those would
      // yank the pet out of the page against the user's choice.
      const unwatchDesktop = settings.watch((next) => {
        const mode = next.desktopMode === true
        if (mode === desktopModeNow) return
        desktopModeNow = mode
        retries = 0
        confirmSent = false
        if (mode === false) stopDesktop('settings-change')
        else startDesktop(true)
      })
      startDesktop()

      /** Actually perform the Electron download with SSE progress pushes. */
      const runDownload = () => {
        if (!desktopModeNow || desktopDisposed || updateBlock || getUpdateProgress().running) return false
        if (downloading) return true
        if (!confirmSent || desktopStatus !== 'missing-runtime') return false
        downloading = true
        setDesktopStatus('downloading')
        hub.notify({ protocolVersion: 1, kind: 'download', phase: 'start', percent: 0 })
        ensureElectronRuntime({
          vendorDir: fallbackBackend ? desktopCacheDir() : undefined,
          onProgress: (m) => {
            logger.info?.(`dsh-pet-remielle: ${m}`)
            const pct = /(\d+)%/.exec(m)
            hub.notify({ protocolVersion: 1, kind: 'download', phase: 'progress', percent: pct ? Number(pct[1]) : -1, text: m })
          },
        })
          .then((exe) => {
            hub.notify({ protocolVersion: 1, kind: 'download', phase: 'done', percent: 100 })
            logger.info?.(`dsh-pet-remielle: Electron ready at ${exe}, starting desktop window`)
            downloading = false
            confirmSent = false
            if (desktop || desktopDisposed || !desktopModeNow || desktopStatus !== 'downloading') return
            // Open the window directly using the known path instead of
            // relying on resolveBackend() which re-scans and may not
            // find the freshly installed runtime in time.
            const petWindowCjs = new URL('../src/pet-window.cjs', import.meta.url)
            const backend = { kind: 'electron', command: exe, args: [petWindowCjs.href.startsWith('file://') ? fileURLToPath(petWindowCjs) : String(petWindowCjs)] }
            spawnWindow(backend, true)
          })
          .catch((error) => {
            hub.notify({ protocolVersion: 1, kind: 'download', phase: 'error', text: error.message })
            downloading = false
            confirmSent = false
            if (!desktopDisposed && desktopStatus === 'downloading') setDesktopStatus('download-failed')
            logger.info?.(`dsh-pet-remielle: desktop window unavailable — ${error.message} (browser pet stays)`)
          })
        return true
      }

      // ---- endpoints ----
      let petViewHtml = null
      const readPetView = async () => {
        if (petViewHtml) return petViewHtml
        petViewHtml = await readFile(new URL('../src/pet-view.html', import.meta.url), 'utf8')
        return petViewHtml
      }
      let balanceWidgetJs = null
      const readBalanceWidget = async () => {
        if (balanceWidgetJs) return balanceWidgetJs
        balanceWidgetJs = await readFile(new URL('../src/balance-widget.js', import.meta.url), 'utf8')
        return balanceWidgetJs
      }
      let sessionOrderJs = null
      const readSessionOrder = async () => {
        if (sessionOrderJs) return sessionOrderJs
        sessionOrderJs = await readFile(new URL('../src/session-order.cjs', import.meta.url), 'utf8')
        return sessionOrderJs
      }
      let petTipJs = null
      const readPetTip = async () => {
        if (petTipJs) return petTipJs
        petTipJs = await readFile(new URL('../src/pet-tip.cjs', import.meta.url), 'utf8')
        return petTipJs
      }
      let gifFrameJs = null
      const readGifFrame = async () => {
        if (gifFrameJs) return gifFrameJs
        gifFrameJs = await readFile(new URL('../src/gif-frame.cjs', import.meta.url), 'utf8')
        return gifFrameJs
      }
      let bubbleTitleJs = null
      const readBubbleTitle = async () => {
        if (bubbleTitleJs) return bubbleTitleJs
        bubbleTitleJs = await readFile(new URL('../src/bubble-title.cjs', import.meta.url), 'utf8')
        return bubbleTitleJs
      }
      let visualSyncJs

      // 单条路由注册失败（例如下游插件已占用同一路径）不能拖垮整张表：逐条隔离，
      // 失败只记日志并跳过该条，其余端点照常注册。
      const registerRoute = (route) => {
        try {
          const dispose = httpCtx.webServer.register(route)
          desktopRoutes.set(route.path, route.handler)
          return () => {
            if (desktopRoutes.get(route.path) === route.handler) desktopRoutes.delete(route.path)
            dispose?.()
          }
        } catch (error) {
          logger.error?.(`dsh-pet-remielle: 路由注册失败 ${route?.path ?? '?'}：${String(error)}`)
          return () => {}
        }
      }
      httpCtx.effect(
        () => registerRoute({ kind: 'exact', path: CONFIG_ENDPOINT, handler: createConfigHandler(settings, { bootId, getVisualRevision, order }) }),
        'dsh-pet-remielle: local settings endpoint',
      )
      // 表单仍由 DSH 按配置修订号保存。这里仅比较输入顺序，不接收配置值。
      httpCtx.effect(
        () => registerRoute({ kind: 'exact', path: VISUAL_ORDER_ENDPOINT, handler: async (req, res) => {
          if (!localOnly(req, res)) return
          if (req.method !== 'POST') return jsonResponse(res, 405, { error: 'method not allowed' })
          try {
            const edit = await readJsonBody(req)
            if (!edit.settle) return jsonResponse(res, 200, { accepted: await order.claim(edit, 'form') })
            await order.settle(edit, 'form')
            const config = settings.get()
            jsonResponse(res, 200, {
              bootId, visualRevision: getVisualRevision(config),
              scale: config.scale, opacity: config.opacity,
            })
          } catch {
            jsonResponse(res, 400, { error: 'invalid visual edit' })
          }
        } }),
        'dsh-pet-remielle: visual input order',
      )
      httpCtx.effect(
        () => registerRoute({ kind: 'exact', path: STATE_ENDPOINT, handler: async (req, res) => {
          if (!localOnly(req, res)) return
          jsonResponse(res, 200, serveState())
        } }),
        'dsh-pet-remielle: local state endpoint',
      )
      httpCtx.effect(
        () => registerRoute({
          kind: 'exact',
          path: COMPLETION_ACK_ENDPOINT,
          handler: createCompletionAckHandler({
            acknowledge: (sessionId, opts) => {
              pulse = applyCompletionAck(completionQueue, pulse, sessionId, opts)
              if (!completionQueue.has(sessionId)) subagentSessionIds.delete(sessionId)
            },
            broadcast: () => hub.broadcast(),
          }),
        }),
        'dsh-pet-remielle: completion notification acknowledgement',
      )
      const canFocusBrowser = () => process.platform === 'win32' && hub.webSize === 1
      const isRequestPending = (id) => settings.get().openRequestOnClick !== false
        && visibleStates().some((entry) => requestSessionOf(entry) === id)
      const handoff = createBrowserHandoff({ canFocusBrowser, isRequestPending, localOrigin })
      httpCtx.effect(
        () => registerRoute({ kind: 'exact', path: SESSION_WINDOW_PATH, handler: handoff.handle }),
        'dsh-pet-remielle: hidden browser tab handoff',
      )
      httpCtx.effect(
        () => registerRoute({
          kind: 'exact',
          path: SESSION_OPEN_ENDPOINT,
          handler: createSessionOpenHandler({
            desktopHost: hostService(httpCtx, 'profileContext')?.name === 'desktop',
            canFocusBrowser, isRequestPending,
            isKnownSession: (id) => !!ctx.sessions?.get?.(id) || completionQueue.has(id)
              || visibleStates().some((entry) => entry.sessionId === id),
            isApprovalPending: (id, approvalId) => !!approvalId && visibleStates().some((entry) =>
              entry.sessionId === id && entry.approval && entry.approvalId === approvalId),
            notify: (payload) => {
              handoff.track(payload)
              const delivered = hub.notify(payload)
              if (payload?.sessionId) dismissErrorIfNeeded(payload.sessionId)
              return delivered
            },
            onUndelivered: (action, petClick) => pendingActions.stash({
              action, expires: petClick ? Date.now() + 12000 : null,
            }),
          }),
        }),
        'dsh-pet-remielle: desktop session open/approve bridge',
      )
      httpCtx.effect(
        () => registerRoute({
          kind: 'exact',
          path: SESSION_CURRENT_ENDPOINT,
          handler: createSessionCurrentHandler({
            store: currentSessionStore,
            accept: (sessionId, { changed }) => {
              dismissErrorIfNeeded(sessionId)
              // 值变了就广播：桌面窗要靠快照里的 currentSessionId 才知道你在看哪个会话，
              // 不广播它就得等下一次任意广播或自己的 5 秒轮询（绿点消失比网页端慢半拍）。
              if (changed) hub.broadcast()
            },
          }),
        }),
        'dsh-pet-remielle: web client current-session uplink',
      )
      httpCtx.effect(
        () => registerRoute({
          kind: 'exact',
          path: THEME_ENDPOINT,
          handler: createThemeHandler({
            accept: (theme, { changed }) => {
              reportedHostTheme = theme
              // 清除上报（空串）同样刷新时间戳：清除态本身也是有效状态
              reportedHostThemeAt = Date.now()
              // 值变了就广播：桌面悬浮窗靠快照里的 hostTheme 决定菜单/气泡配色，
              // 宿主主题一换它得立刻跟上，否则两端会出现一段时间的水土不服。
              if (changed) hub.broadcast()
            },
          }),
        }),
        'dsh-pet-remielle: web client host-theme uplink',
      )
      httpCtx.effect(
        () => registerRoute({ kind: 'exact', path: BALANCE_ENDPOINT, handler: async (req, res) => {
          if (!localOnly(req, res)) return
          try {
            // 账号页手动刷新跳过 25 秒缓存，多个网页仍共用同一笔在途查询。
            const payload = await balanceService.getBalance(settings.get().usageMode, { fresh: req.method === 'POST' })
            jsonResponse(res, 200, payload)
          } catch (err) {
            jsonResponse(res, 200, { ok: false, code: 'ERROR', error: String((err && err.message) || err).slice(0, 200) })
          }
        } }),
        'dsh-pet-remielle: balance endpoint',
      )
      httpCtx.effect(
        () => registerRoute({ kind: 'exact', path: RUNTIME_ENDPOINT, handler: async (req, res) => {
          if (!localOnly(req, res)) return
          const cacheDir = desktopCacheDir()
          const userDataDir = userDataDirOf()
          if (req.method === 'GET') {
            try {
              jsonResponse(res, 200, { ok: true, desktopRunning: Boolean(desktop), ...(await runtimeInfo({ cacheDir, userDataDir })) })
            } catch (err) {
              jsonResponse(res, 200, { ok: false, error: String((err && err.message) || err).slice(0, 200) })
            }
            return
          }
          if (req.method !== 'POST') {
            jsonResponse(res, 405, { ok: false, error: 'method not allowed' })
            return
          }
          try {
            const body = await readJsonBody(req)
            const target = body && body.target
            // 桌面窗运行时 electron.exe 在缓存目录里，窗口还占着 userData 里的
            // Chromium profile——两个目录都不能删，先关桌面模式。
            if (desktop || closingWindows.size || retryTimer || downloading || getUpdateProgress().running) {
              jsonResponse(res, 200, { ok: false, error: '桌面运行时正在使用中，请稍后关闭桌面模式再清理' })
              return
            }
            // userData 目录是全机共享的：另一个 DSH 实例（例如同时开着 web 与桌面版）
            // 的桌宠窗可能正用它。删之前看窗口锁里的 pid，活着的进程一律不动。
            if (target === 'userData') {
              const occupant = readPetWindowOccupantPid(petWindowLockPathOf(dirname(userDataDir)))
              if (occupant !== null && occupant !== process.pid && isPetWindowPidAlive(occupant)) {
                jsonResponse(res, 200, { ok: false, error: '另一个 DSH 实例的桌宠窗正在使用这个窗口数据目录，请先关闭它再清理' })
                return
              }
            }
            const result = await clearRuntime({ target, cacheDir, userDataDir })
            logger.info?.(`dsh-pet-remielle: runtime cleanup ${target} -> ${result.ok ? 'ok' : 'failed'}`)
            // 与 GET 同样回 desktopRunning：客户端清理后会用整包结果覆盖状态，
            // 少了它会让「桌面窗运行中」的提示与禁用态在清理后消失。
            jsonResponse(res, 200, { ok: result.ok, result, desktopRunning: Boolean(desktop), ...(await runtimeInfo({ cacheDir, userDataDir })) })
          } catch (err) {
            jsonResponse(res, 400, { ok: false, error: String((err && err.message) || err).slice(0, 200) })
          }
        } }),
        'dsh-pet-remielle: desktop runtime info/cleanup',
      )
      httpCtx.effect(
        () => registerRoute({ kind: 'exact', path: STREAM_ENDPOINT, handler: async (req, res) => {
          if (!localOnly(req, res)) return
          restoreActiveTurns()
          sseHeaders(res)
          // 订阅者类型入 hub：?client=pet（桌宠窗口）不参与 delivered 计数，
          // 否则它常驻订阅会让 session-action 永远“已送达”，暂存兜底成死代码。
          const client = streamClientOf(req.url)
          if (!hub.add(res, { client })) return res.end()
          // 无网页在线时点卡的动作在此重放：新网页订阅者握手即补收最新一条
          // session-action。桌宠窗口会丢弃带 kind 的帧——跳过重放，防止
          // 它断线重连时把暂存动作抢收吞掉。
          if (client !== 'pet') {
            const replay = pendingActions.take()
            if (replay && (replay.expires === null || (Date.now() < replay.expires && isRequestPending(replay.action.sessionId)))) {
              if (!hub.send(res, replay.action)) pendingActions.stash(replay)
            }
          }
        } }),
        'dsh-pet-remielle: local state stream endpoint',
      )
      httpCtx.effect(
        () => registerRoute({ kind: 'exact', path: PET_VIEW_ENDPOINT, handler: async (req, res) => {
          if (!localOnly(req, res)) return
          const html = await readPetView()
          res.writeHead(200, {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-store',
          })
          res.end(html)
        } }),
        'dsh-pet-remielle: pet window view',
      )
      httpCtx.effect(
        () => registerRoute({ kind: 'exact', path: '/plugins/dsh-pet-remielle/balance-widget.js', handler: async (req, res) => {
          if (!localOnly(req, res)) return
          const js = await readBalanceWidget()
          res.writeHead(200, {
            'content-type': 'application/javascript; charset=utf-8',
            'cache-control': 'no-store',
          })
          res.end(js)
        } }),
        'dsh-pet-remielle: balance bubble client script',
      )
      httpCtx.effect(
        () => registerRoute({ kind: 'exact', path: '/plugins/dsh-pet-remielle/session-order.js', handler: async (req, res) => {
          if (!localOnly(req, res)) return
          const js = await readSessionOrder()
          res.writeHead(200, {
            'content-type': 'application/javascript; charset=utf-8',
            'cache-control': 'no-store',
          })
          res.end(js)
        } }),
        'dsh-pet-remielle: shared bubble order script',
      )
      httpCtx.effect(
        () => registerRoute({ kind: 'exact', path: '/plugins/dsh-pet-remielle/pet-tip.js', handler: async (req, res) => {
          if (!localOnly(req, res)) return
          const js = await readPetTip()
          res.writeHead(200, {
            'content-type': 'application/javascript; charset=utf-8',
            'cache-control': 'no-store',
          })
          res.end(js)
        } }),
        'dsh-pet-remielle: shared pet tip script',
      )
      httpCtx.effect(
        () => registerRoute({ kind: 'exact', path: '/plugins/dsh-pet-remielle/gif-frame.js', handler: async (req, res) => {
          if (!localOnly(req, res)) return
          const js = await readGifFrame()
          res.writeHead(200, {
            'content-type': 'application/javascript; charset=utf-8',
            'cache-control': 'no-store',
          })
          res.end(js)
        } }),
        'dsh-pet-remielle: shared gif frame script',
      )
      httpCtx.effect(
        () => registerRoute({ kind: 'exact', path: '/plugins/dsh-pet-remielle/bubble-title.js', handler: async (req, res) => {
          if (!localOnly(req, res)) return
          const js = await readBubbleTitle()
          res.writeHead(200, {
            'content-type': 'application/javascript; charset=utf-8',
            'cache-control': 'no-store',
          })
          res.end(js)
        } }),
        'dsh-pet-remielle: shared bubble card script',
      )
      httpCtx.effect(
        () => registerRoute({ kind: 'exact', path: '/plugins/dsh-pet-remielle/visual-sync.js', handler: async (req, res) => {
          if (!localOnly(req, res)) return
          visualSyncJs ??= await readFile(new URL('./visual-sync.cjs', import.meta.url), 'utf8')
          res.writeHead(200, {
            'content-type': 'application/javascript; charset=utf-8',
            'cache-control': 'no-store',
          })
          res.end(visualSyncJs)
        } }),
        'dsh-pet-remielle: shared visual sync script',
      )
      httpCtx.effect(
        () => registerRoute({
          kind: 'prefix',
          path: DESKTOP_ENDPOINT,
          handler: async (req, res) => {
            if (!localOnly(req, res)) return
            if (req.method !== 'POST') {
              jsonResponse(res, 405, { ok: false, error: 'method not allowed (POST only)' })
              return
            }
            let action = 'unknown'
            try {
              action = new URL(req.url, 'http://localhost').pathname.split('/').pop() || 'unknown'
            } catch {
              /* keep unknown */
            }
            if (action === 'start') {
              if (!desktop && !downloading && desktopModeNow) {
                clearDesktopTimers()
                retries = 0
                confirmSent = false
                startDesktop(true)
              }
            } else if (action === 'stop') stopDesktop('in-page menu')
            else if (action === 'confirm-download') {
              if (!runDownload()) {
                jsonResponse(res, 409, { ok: false, error: '下载请求已失效，请重新开启桌面模式' })
                return
              }
            }
            // cancel-download 分支自行响应后必须 return：落到末尾会二次
            // jsonResponse → ERR_HTTP_HEADERS_SENT（实测宿主日志反复告警）。
            else if (action === 'cancel-download') { confirmSent = false; jsonResponse(res, 200, { ok: true }); return }
            // 窗口主进程 show() 之后回报：宿主据此才把 desktopActive 置 true（隐藏页面宠物）。
            else if (action === 'ready') {
              if (!isDesktopRequest(req)) { jsonResponse(res, 403, { error: 'desktop channel only' }); return }
              markDesktopReady()
              jsonResponse(res, 200, { ok: true, desktopActive: desktopStatus === 'ready' })
              return
            }
            else {
              jsonResponse(res, 400, { ok: false, error: 'expected /desktop/start, /desktop/stop, /desktop/confirm-download, /desktop/cancel-download, or /desktop/ready' })
              return
            }
            jsonResponse(res, 200, { ok: true, desktopActive: desktopStatus === 'ready' })
          },
        }),
        'dsh-pet-remielle: desktop window start/stop/confirm-download',
      )
      httpCtx.effect(
        () => registerRoute({
          kind: 'prefix',
          path: PETS_ENDPOINT,
          handler: createPetsHandler({ settings, refreshRegistry }),
        }),
        'dsh-pet-remielle: pets registry endpoint',
      )
      httpCtx.effect(
        () => registerRoute({
          kind: 'prefix',
          path: ASSETS_PREFIX,
          handler: createAssetsHandler(petsRoot),
        }),
        'dsh-pet-remielle: pet sticker assets',
      )
      // ---- self-update routes (version check + one-click update) ----
      httpCtx.effect(() => eventCtx.on('plugin-manager/update-state', trackUpdateStep, { global: true }),
        'dsh-pet-remielle: 官方插件更新步骤')
      // 一键更新会替换插件目录内的文件：先停掉桌宠窗并等进程退出，避免窗口
      // 进程在更新期间继续占用旧页面/运行时（Runtime 本身现已缓存在包外）。
      setSelfUpdateHooks({
        manager: () => hostService(httpCtx, 'pluginManager'),
        stopDesktopWindow: async (reason = 'self-update') => {
          stopDesktop(reason, desktopModeNow ? 'updating' : 'off')
          const results = await Promise.all(closingWindows.values())
          return !results.includes(false)
        },
        onUpdateFinished: outcome => {
          if (desktopDisposed) return
          if (outcome !== 'unchanged') updateBlock = outcome === 'applied' ? null : outcome
          if (!desktopModeNow || desktopStatus !== 'updating') return
          retries = 0
          startDesktop()
        },
        onUpdateSuccess: () => {
          if (settings.get().desktopMode !== false) {
            return '桌面窗已随更新停止；Electron 运行时缓存在包外，未随更新删除，重启 DSH 后可继续使用桌面悬浮模式。'
          }
          return null
        },
      })
      httpCtx.effect(
        () => registerRoute({ kind: 'exact', path: CHECK_ENDPOINT, handler: checkHandler }),
        'dsh-pet-remielle: version check endpoint',
      )
      httpCtx.effect(
        () => registerRoute({ kind: 'exact', path: UPDATE_ENDPOINT, handler: updateHandler }),
        'dsh-pet-remielle: one-click update endpoint',
      )
      httpCtx.effect(
        () => registerRoute({ kind: 'exact', path: PROGRESS_ENDPOINT, handler: progressHandler }),
        'dsh-pet-remielle: live update progress endpoint',
      )
      httpCtx.effect(
        () => registerRoute({ kind: 'exact', path: INFO_ENDPOINT, handler: infoHandler }),
        'dsh-pet-remielle: install info endpoint',
      )
      httpCtx.effect(() => () => {
        desktopDisposed = true
        unwatchDesktop()
        stopDesktop('dsh-host-stop')
        // 宿主退出时终止进行中的 git：孤儿进程可能将本地链接目录改成
        // 半成品，下一次启动插件加载直接崩溃
        killActiveUpdate()
      })
    })
  }

  ctx.effect(() => () => {
    clearInterval(watchdogTimer)
    watchdog.dispose()
    pauses.clear()
    offPaused?.()
    offResumed?.()
    offAgentDisposed?.()
    clearImmediate(workspaceRefresh)
    offWorkspace?.()
    offEvent?.()
    offDisposed?.()
    offDeleted?.()
    offStream?.()
    offQuestions?.()
    computerRequests.clear()
    unwatch()
    // 告别帧（issue #34）：此刻 SSE 连接还活着、路由尚未被宿主注销，先推
    // plugin-gone 让页面里所有客户端立即自拆（毫秒级消失），再关流。推不出去
    // 也没关系——客户端还有 404 藏匿 + 连击自毁 + bootId 代际检测三层兜底。
    try { hub.notify({ kind: 'plugin-gone' }) } catch { /* dispose 期连接可能已不可用 */ }
    hub.close()
  })
}

export function apply(ctx, config = {}) {
  if (typeof ctx.inject === 'function') {
    // settings 是可选能力：未就绪时不能把整个插件（含全部路由）一起 gate 掉。
    // 正常路径仍等 settings 就绪；超时后按本地配置 scope 降级挂载。
    let mounted = false
    const start = (settingsCtx) => {
      if (mounted) return
      mounted = true
      try {
        mount(settingsCtx ?? ctx, config, ctx)
      } catch (err) {
        // 降级路径（settings 未就绪，或宿主缺其它可选服务）会走到这里：异常绝不能
        // 落进 setTimeout 变成未捕获异常——那会比 base 的「静默不挂载」更糟。
        ctx.logger?.error?.(`dsh-pet-remielle: 挂载失败 ${err?.message ?? err}`)
      }
    }
    ctx.inject(['settings'], (settingsCtx) => start(settingsCtx))
    const timer = setTimeout(() => {
      if (mounted) return
      ctx.logger?.warn?.('dsh-pet-remielle: settings 服务未就绪，降级为本地配置挂载')
      start(ctx)
    }, 5000)
    timer.unref?.()
    return
  }
  mount(ctx, config)
}

export {
  PetMessageKind,
  PetReducer,
  PetState,
}
