/**
 * Pet window main script — spawned by src/desktop-window.js.
 *
 * CommonJS on purpose: Electron's ESM main script support is unreliable on
 * Windows (crashes with exit -1 during app startup), while .cjs works.
 *
 * Configuration arrives via environment variables (DSH_PET_URL,
 * DSH_PET_SOCKET, DSH_PET_PARENT_PID): passing extra CLI args to a spawned
 * Electron on Windows crashes with exit -1, while env is stable.
 *
 * Creates a frameless, transparent, always-on-top window that loads the
 * plugin's pet-view page (pet GIF + status bubble over the SSE stream).
 * The window watches the parent host pid and quits when the host exits, so
 * closing DSH tears the pet down without leaving a stray process.
 */

const { app, BrowserWindow, ipcMain, protocol, screen, shell } = require('electron')
const { existsSync, rmSync } = require('node:fs')
const path = require('node:path')
const { execFile, execFileSync, spawn } = require('node:child_process')
const petWindowPaths = require('./pet-window-paths.cjs')
const { DESKTOP_ORIGIN, READY_PATH, OPEN_WEB_PATH, SESSION_OPEN_PATH, SESSION_WINDOW_PATH, requestDesktopChannel } = require('./desktop-channel.cjs')

const channel = { socketPath: process.env.DSH_PET_SOCKET, key: process.env.DSH_PET_SOCKET_KEY }
delete process.env.DSH_PET_SOCKET_KEY
protocol.registerSchemesAsPrivileged([
  { scheme: 'remielle-pet', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
])

// Electron 在 macOS 上为透明窗（transparent:true）触发 'textured' 弃用警告。
// 它无害（窗口正常工作），但会被子进程 stderr 转发进宿主终端造成噪音。
// 关闭 DeprecationWarning 打印，保持终端干净；不影响任何功能。
process.noDeprecation = true

// userData 目录（issue #21 追加建议）：从 %TEMP% 迁到稳定位置，并保证同一时刻
// 只有一个 pet-window 进程在用它。
//  ① 仍与宿主隔离：共享默认的 %APPDATA%/Electron 会锁住磁盘缓存、服务到陈旧
//     响应（历史 bug：页面继续跑已经删掉的旧右键逻辑），所以必须是独立目录。
//  ② 不再放 %TEMP%：系统磁盘清理会整目录删掉，Electron 缓存与渲染层
//     localStorage 的位置兜底一起丢。
//  ③ 稳定目录被别的存活实例占用时（宿主看门狗有延迟，快速重启宿主会重叠）
//     退避到带自己 pid 的兄弟目录，避免两个进程共用一个 Chromium profile
//     重新引出 ① 的陈旧缓存问题。
// 判定与标记读写的细节见 pet-window-paths.cjs（纯逻辑，可单测）。
const appDataDir = app.getPath('appData')
const lockOwnerId = process.env.DSH_PET_LOCK_ID
delete process.env.DSH_PET_LOCK_ID
// 稳定目录被别的存活实例占着时，先同步等它释放最多约 1.5 秒。宿主看门狗每秒
// 轮询，快速重启时旧窗口通常马上就退出，等一下就能复用稳定目录，少生成一个
// 几十 MB 的退避目录；等不到再按原规则退避，不改变互斥判定。
const userData = petWindowPaths.acquireUserDataDir({
  appDataDir,
  pid: process.pid,
  ownerId: lockOwnerId,
})
app.setPath('userData', userData.dir)
if (userData.fallback) {
  const reason = userData.occupantPid ? `busy (pid ${userData.occupantPid})` : 'lock unavailable'
  console.error(`dsh-pet-window: userData dir ${reason}, falling back to ${userData.dir}`)
}

// 启动时清一次历史残留的退避目录：进程已死的不会再被使用，但每个都是
// 完整 Chromium userData（几十 MB），不清理会无限堆积。逐项
// best-effort 删除，被占用／无权限就静默跳过，绝不让异常影响启动。
try {
  for (const stale of petWindowPaths.staleFallbackDirs({ appDataDir })) {
    try {
      rmSync(stale.dir, { recursive: true, force: true })
    } catch { /* 仍被占用，留给下次启动再试 */ }
  }
} catch { /* 清理逻辑自身的异常同样忽略：启动优先 */ }

const url = process.env.DSH_PET_URL
const parentPid = Number(process.env.DSH_PET_PARENT_PID || 0)

// 上次关闭时的窗口位置（宿主 config.desktopX/desktopY 经 DSH_PET_POS_X/Y 传入）。
// 与 bounds API 同空间（见下方 force-device-scale-factor 注释）：非 macOS 为物理
// 像素，macOS 为逻辑点——保存（getPosition）与恢复（构造 x/y）走同一套 API，空间
// 自洽。换显示器/改分辨率后可能落到屏幕外，建窗后按最近 workArea clamp。
const envPosX = Number(process.env.DSH_PET_POS_X)
const envPosY = Number(process.env.DSH_PET_POS_Y)
const persistedPos = Number.isFinite(envPosX) && Number.isFinite(envPosY)
  ? { x: Math.round(envPosX), y: Math.round(envPosY) }
  : null

// 该 vendor 运行时在部分 100% 缩放的机器上会把 scaleFactor 误报为 1.1，
// 导致 DIP↔物理换算有损：窗口随每次定位按 ~1.1 倍膨胀、拖动坐标漂移。
// 真实屏幕缩放由系统决定；这里强制按 1 处理，使所有边界换算无损。
// macOS 例外：Electron 在 darwin 上自动按 Retina 背板尺寸渲染，强制 dsf=1
// 让内容以 1x 物理像素绘制、窗口尺寸按点计算产生错位，故仅在非
// macOS 上强制（macOS 走原生逻辑点，见下方 scaleRoot 的 darwin 分支）。
const isMac = process.platform === 'darwin'
if (!isMac) {
  app.commandLine.appendSwitch('force-device-scale-factor', '1')
}

// 拖动定位时同时锁定的内容尺寸（与 BrowserWindow 创建参数一致），
// 防止任何 bounds 往返误差累积改变窗口大小。
const PET_CONTENT_W = 400
const PET_CONTENT_H = 520

// 从注册表读真实系统 DPI 缩放（96=100%），任何失败返回 null 由调用方回退。
// 为什么不能信 screen API：上方 appendSwitch('force-device-scale-factor','1')
// 生效后，screen.getPrimaryDisplay().scaleFactor 会被一起钉成 1（实测 200%
// 屏上无此开关返回 2、加上开关变成 1），拿它算补偿恒为 1、完全失效——
// 这正是高缩放屏上桌宠物理尺寸减半的根因。因此改读注册表的 AppliedDPI
// （REG_DWORD，十六进制如 0xc0=192），它不受 force-dsf 开关影响。
function readSystemScaleFactor() {
  // 注册表是 Windows 专属；其它平台直接回退，由调用方用 screen API 兜底。
  if (process.platform !== 'win32') return null
  try {
    const out = execFileSync(
      'reg.exe',
      ['query', 'HKCU\\Control Panel\\Desktop\\WindowMetrics', '/v', 'AppliedDPI'],
      { encoding: 'utf8' }
    )
    const m = /AppliedDPI\s+REG_DWORD\s+(0x[0-9a-fA-F]+)/i.exec(out)
    const dpi = m ? Number.parseInt(m[1], 16) : NaN
    return Number.isFinite(dpi) && dpi > 0 ? dpi / 96 : null
  } catch {
    return null
  }
}

if (!url || !url.startsWith(`${DESKTOP_ORIGIN}/`) || !channel.socketPath || !channel.key) {
  console.error('dsh-pet-window: missing desktop channel')
  app.exit(1)
}

app.whenReady().then(() => {
  protocol.handle('remielle-pet', (incoming) => requestDesktopChannel(channel, incoming, { renderer: true }))
  const requestHost = (endpoint, init) => requestDesktopChannel(channel, new Request(`${DESKTOP_ORIGIN}${endpoint}`, init))
  // UI 缩放补偿：上方 force-device-scale-factor=1 把渲染钉在 100%，高缩放屏
  // （真实缩放 R，如 200%）上网页端元素物理大小 = CSS×R，桌宠若不补偿就只有
  // 一半。坐标系事实（Per-Monitor-V2 感知进程实测，200% 屏）：force-dsf=1 下
  // BrowserWindow bounds、getCursorScreenPoint、display.workArea 全部同属
  // 物理像素世界、1:1 直通——此前「bounds = 物理×R 的镜像世界」结论是
  // DPI-unaware 测量进程被 Windows 按 ÷R 虚拟化读数造成的假象，已废弃。
  // 因此 zoom 因子取 R 即可同时满足：窗口物理 = PET_CONTENT×R（网页端基线）、
  // CSS 视口 = 物理/R = PET_CONTENT（布局不变）、元素物理 = CSS×R 与网页一致。
  // R 不能取自 screen API：force-dsf=1 会把 scaleFactor 一起钉成 1（见
  // readSystemScaleFactor 注释），故优先从注册表读真实值，读不到才回退主屏
  // scaleFactor；对 R 按 [0.5,2] 夹取（上限防极端缩放下窗口超出常规显示器）。
// 不采用「去掉 force-dsf 让 Electron 按
  // 真实缩放渲染」的做法：非整数缩放下 DIP↔物理往返有截断误差，拖拽闭环会
  // 复发持续漂移（见 drag-move 去重注释）；保持 dsf=1 的无损换算再补偿。
  // 局限：多显示器缩放不同时以主屏为准，不做跨屏动态切换。
  // macOS：Electron 以逻辑点渲染，且自动按 Retina 背板倍数缩放；
  // 无需强制 1x，也不用缩放补偿，window/内容都按 400×520 逻辑点即可。
  // 其它平台沿用 readSystemScaleFactor（Windows）→ screen.scaleFactor 回退。
  const scaleRoot = isMac ? 1 : Math.min(2, Math.max(0.5, readSystemScaleFactor() || screen.getPrimaryDisplay().scaleFactor || 1))
  const uiZoom = scaleRoot
  const petW = Math.round(PET_CONTENT_W * uiZoom)
  const petH = Math.round(PET_CONTENT_H * uiZoom)
  const win = new BrowserWindow({
    width: petW,
    height: petH,
    // 有持久化坐标就建窗即定位（Electron 对显式 x/y 不做 fit 钳制）；无坐标
    // 保持原行为：自动 fit 进 workArea，高窗口被钳到底部（历史默认位置）。
    ...(persistedPos ? { x: persistedPos.x, y: persistedPos.y } : {}),
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    hasShadow: false,
    fullscreenable: false,
    maximizable: false,
    minimizable: false,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'pet-preload.cjs'),
    },
  })
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  // 实测：构造不带 x/y 时 Electron 会把窗口自动 fit 进 workArea；窗口高超过
  // 工作区时会被钳制裁底。setBounds 显式坐标不受此钳制，故创建后立即按当前
  // 位置补回完整尺寸。持久化坐标只做「可达性」钳制：对所有显示器 bounds 求
  // 并集（虚拟桌面），保证窗口至少留 KEEP 边条在并集内。不能按单屏 workArea
  // 整窗钳制——宠物图贴窗口底部（.pet 为 flex-end），把图拖到屏幕顶缘时窗口
  // 上部必然伸出屏幕外（实测保存值 y=-381），整窗钳制会把窗口拽回 y=0，
  // 表现为「位置没记忆」（issue #21 追加反馈：切换模式后位置丢失）。
  function positionBounds(px, py, clamp) {
    if (clamp) {
      try {
        let u0x = Infinity, u0y = Infinity, u1x = -Infinity, u1y = -Infinity
        for (const d of screen.getAllDisplays()) {
          u0x = Math.min(u0x, d.bounds.x)
          u0y = Math.min(u0y, d.bounds.y)
          u1x = Math.max(u1x, d.bounds.x + d.bounds.width)
          u1y = Math.max(u1y, d.bounds.y + d.bounds.height)
        }
        const KEEP = 80 // 窗口至少留在虚拟桌面内的边条（物理像素），保证还能抓回来
        const loX = u0x - petW + KEEP, hiX = u1x - KEEP
        const loY = u0y - petH + KEEP, hiY = u1y - KEEP
        // 虚拟桌面极小（< 2*KEEP）时上下界可能倒挂，取中点退化成单点钳制
        const cx = loX > hiX ? (loX + hiX) / 2 : null
        const cy = loY > hiY ? (loY + hiY) / 2 : null
        px = cx !== null ? cx : Math.min(Math.max(px, loX), hiX)
        py = cy !== null ? cy : Math.min(Math.max(py, loY), hiY)
      } catch { /* 屏幕枚举失败时保留原坐标 */ }
    }
    return { x: px, y: py, width: petW, height: petH }
  }
  win.setBounds(positionBounds(...win.getPosition(), !!persistedPos))

  // Click-through: transparent margins must not block the desktop. Renderer
  // mousemove + { forward: true } does not work on Windows when only the
  // wallpaper is behind the window, so the main process polls the cursor
  // against hit rects reported by the page.
  let clickThrough = false
  let forceInteractive = false
  let hitRects = null
  let hitTimer = null
  function ensureHitTimer() {
    if (hitTimer != null) return
    hitTimer = setInterval(syncIgnore, 16)
  }
  function stopHitTimer() {
    if (hitTimer == null) return
    clearInterval(hitTimer)
    hitTimer = null
  }
  function applyIgnore(on) {
    on = Boolean(on)
    if (on === clickThrough) return
    clickThrough = on
    if (clickThrough) ensureHitTimer()
    else stopHitTimer()
    try {
      win.setIgnoreMouseEvents(on, { forward: true })
    } catch {
      win.setIgnoreMouseEvents(on)
    }
    // Windows 穿透后 renderer 收不到 mousemove/mouseleave；由主进程主动通知，
    // 页面才能立即收起悬停浮层，而不是等 20s 兜底计时器。
    if (win.webContents && typeof win.webContents.send === 'function' && !win.webContents.isDestroyed()) {
      win.webContents.send('click-through-changed', on)
    }
  }
  function cursorHits() {
    if (forceInteractive) return true
    if (!hitRects || hitRects.length === 0) return false
    const pt = screen.getCursorScreenPoint()
    const b = win.getContentBounds()
    // hitRects 由渲染层按 CSS px 上报；光标与 bounds 同为物理像素（force-dsf=1
    // 直通），相减得窗口内物理偏移，除 uiZoom 回 CSS。
    const x = (pt.x - b.x) / uiZoom
    const y = (pt.y - b.y) / uiZoom
    for (const r of hitRects) {
      if (x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h) return true
    }
    return false
  }
  function syncIgnore() {
    if (!win || win.isDestroyed()) return
    if (forceInteractive) {
      applyIgnore(false)
      return
    }
    // Only recover interactivity. Leaving the pet is driven by renderer
    // mousemove; Windows will not forward those events over the wallpaper.
    if (clickThrough && cursorHits()) applyIgnore(false)
  }
  ipcMain.on('set-click-through', (_event, on) => {
    if (forceInteractive) return
    applyIgnore(Boolean(on))
  })
  ipcMain.on('force-interactive', (_event, on) => {
    forceInteractive = Boolean(on)
    if (forceInteractive) applyIgnore(false)
    else syncIgnore()
  })
  ipcMain.on('hit-rects', (_event, rects) => {
    if (!Array.isArray(rects)) return
    hitRects = []
    for (const r of rects) {
      if (!r) continue
      const x = Number(r.x)
      const y = Number(r.y)
      const w = Number(r.w)
      const h = Number(r.h)
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h)) continue
      if (w < 1 || h < 1) continue
      hitRects.push({ x, y, w, h })
    }
    syncIgnore()
  })

  // JS-driven dragging from the pet image: closed-loop absolute positioning.
  // The renderer only signals drag lifecycle; the main process keeps the
  // window pinned at (cursor - grab offset). Some Electron/Windows builds
  // return PHYSICAL pixels from getCursorScreenPoint() while bounds APIs are
  // DIP; the ratio is measured at drag start from the known on-page grab
  // point (cursorDip ≈ windowPos + clientX/Y), so either convention works.
  let drag = null
  ipcMain.on('drag-start', (_event, clientX, clientY) => {
    clientX = Number(clientX) || 0
    clientY = Number(clientY) || 0
    const [x, y] = win.getPosition()
    const physical = screen.getCursorScreenPoint()
    // 抓取偏移按 CSS px 上报，乘 uiZoom 换算到物理像素世界（与 bounds 同系）
    const dipX = x + clientX * uiZoom
    const dipY = y + clientY * uiZoom
    // force-dsf=1 下光标与 bounds 同为物理像素，physical/dipX 恒为 1；此自校准
    // 仅作为跨 Electron/Windows 构建差异的兜底（见 drag-start 英文注释），
    // 夹取 [0.25,4] 防异常测量值放大位移。
    const clamp = (v) => Math.min(4, Math.max(0.25, v))
    // 比例按轴独立实测；抓取点太靠边（除数过小）时该轴退回 1。
    const sx = clientX > 4 && Math.abs(physical.x - dipX) > 1 ? clamp(physical.x / dipX) : 1
    const sy = clientY > 4 && Math.abs(physical.y - dipY) > 1 ? clamp(physical.y / dipY) : 1
    drag = { ox: clientX * uiZoom, oy: clientY * uiZoom, sx: sx, sy: sy, tx: NaN, ty: NaN }
  })
  ipcMain.on('drag-move', () => {
    if (!drag) return
    const pt = screen.getCursorScreenPoint()
    const nx = Math.round(pt.x / drag.sx - drag.ox)
    const ny = Math.round(pt.y / drag.sy - drag.oy)
    // 关键：以「目标是否变化」为去重依据，而不是 getPosition() 读回值。
    // 非整数缩放（如 110%）下 DIP→物理→DIP 回读存在截断误差，读回值会
    // 永远比目标差 1px；若据此重试，每次合成 mousemove 都会把窗口向右下
    // 再推 1 物理像素，表现为按住不动时窗口持续漂移。
    if (nx === drag.tx && ny === drag.ty) return
    drag.tx = nx
    drag.ty = ny
    win.setBounds({ x: nx, y: ny, width: petW, height: petH })
  })
  let readyAttempts = 0
  const reportDesktopReady = () => {
    readyAttempts += 1
    requestHost(READY_PATH, { method: 'POST', signal: AbortSignal.timeout(1500) })
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        return response.body?.cancel()
      })
      .catch(error => {
        if (readyAttempts < 3) setTimeout(reportDesktopReady, 800)
        else console.error(`dsh-pet-window: 就绪通知失败 (${error.code || error.name})`)
      })
  }
  // Windows 程序化移动不一定触发 moved，统一在拖动结束时读取实际坐标并保存。
  let pendingPositionWrite
  function savePosition(body, label) {
    const submit = () => patchHostConfig(body, label)
    const write = pendingPositionWrite ? pendingPositionWrite.then(submit) : submit()
    pendingPositionWrite = write
    return write
  }
  function patchHostConfig(body, label) {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 2000)
    return requestHost('/plugins/dsh-pet-remielle/config', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    }).then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      void res.body?.cancel()?.catch(() => {})
      return true
    }).catch((err) => {
      // 窗口/页面销毁（宿主退出、插件卸载、窗口关闭）会让在途请求以 AbortError
      // 结束，这是预期路径，不刷错误日志；其余失败仍要可见。
      if (err && (err.name === 'AbortError' || /aborted/i.test(String(err.message)))) return false
      console.error(`dsh-pet-window: ${label} failed: ${err.message}`)
      return false
    }).finally(() => clearTimeout(timer))
  }
  function persistPosition() {
    if (!win || win.isDestroyed()) return
    const [x, y] = win.getPosition()
    const body = { desktopX: Math.round(x), desktopY: Math.round(y) }
    void savePosition(body, 'persist position')
  }

  ipcMain.on('drag-end', () => {
    // 渲染层 endPetDrag 对「任何左键抬起」都发 drag-end：点菜单项、点气泡也算。
    // 而菜单贴右扩窗会左移窗口 x（宠物视觉不动），此时 getPosition 读到的是
    // 扩窗坐标——无条件回写就会把扩窗 x 存进档，表现为「y 记忆（菜单不改
    // y）而 x 丢失」。只有真实拖动（drag 非空）才允许存档。
    const wasDragging = Number.isFinite(drag?.tx)
    drag = null
    if (wasDragging) persistPosition()
  })

  // 等待对应拖动的写入完成再确认落点。拒写时渲染层按宿主状态恢复。
  ipcMain.handle('get-position', async () => {
    const [x, y] = win.getPosition()
    if (pendingPositionWrite && !await pendingPositionWrite) return null
    return { x: Math.round(x), y: Math.round(y) }
  })

  // 渲染层用建窗坐标和第一条状态快照比对，避免重复定位。
  ipcMain.handle('get-initial-position', () => persistedPos)

  // 右键菜单：渲染层按工作区用与网页相同的右→左→上公式选出落点，再把窗口
  // 扩到菜单+光晕的包围盒。优先只增加宽/高（原点不动）：.pet 顶左锚 400×520，
  // 向右/下长时内容屏幕位置不变。贴右翻左才会减小 x，返回 dx/dy 让渲染层把
  // .pet 推回。force-dsf=1 下 bounds/workArea 同为物理像素，CSS 先乘 uiZoom。
  let menuBase = null
  ipcMain.handle('get-work-area', () => {
    const b = win.getContentBounds()
    let wa = null
    try { wa = screen.getDisplayMatching(b).workArea } catch { /* 无工作区时退回当前窗 */ }
    if (!wa) {
      return { left: 0, top: 0, right: b.width / uiZoom, bottom: b.height / uiZoom }
    }
    return {
      left: (wa.x - b.x) / uiZoom,
      top: (wa.y - b.y) / uiZoom,
      right: (wa.x + wa.width - b.x) / uiZoom,
      bottom: (wa.y + wa.height - b.y) / uiZoom,
    }
  })
  const applyShiftInPage = (dx, dy) => {
    const dxN = Number(dx) || 0
    const dyN = Number(dy) || 0
    return win.webContents.executeJavaScript(
      `void (window.__rm2ApplyPetShift && window.__rm2ApplyPetShift(${dxN},${dyN}))`,
    ).catch(() => {})
  }
  // resizable:false 时 Windows 常忽略 setBounds 的 x，只从当前左上角改宽；
  // 透明窗 opacity:0 时 DWM 还可能在揭回时把位置弹回隐藏前的 bounds。
  const applyBounds = (bounds) => {
    if (win.isDestroyed()) return
    let locked = false
    try { locked = !win.isResizable(); if (locked) win.setResizable(true) } catch { locked = false }
    try {
      win.setContentBounds(bounds)
    } finally {
      try { if (locked) win.setResizable(false) } catch { /* 还原失败也不要抛 */ }
    }
  }
  const withHiddenMove = async (originMoves, run) => {
    if (originMoves && !win.isDestroyed()) {
      try { win.setOpacity(0) } catch { /* 透明窗仍可 setOpacity */ }
    }
    try {
      await run()
      // 只等一帧让 DWM 吃下 bounds+shift；揭回后再写 bounds 会在可见时挪窗=闪动。
      if (originMoves) await new Promise((r) => setTimeout(r, 16))
    } finally {
      if (originMoves && !win.isDestroyed()) {
        try { win.setOpacity(1) } catch { /* 必须揭回，否则宠物会消失 */ }
      }
    }
  }
  ipcMain.handle('menu-expand', async (_event, cssLeft, cssTop, cssRight, cssBottom) => {
    const b = win.getContentBounds()
    const left = Math.round((Number(cssLeft) || 0) * uiZoom)
    const top = Math.round((Number(cssTop) || 0) * uiZoom)
    const right = Math.round((Number(cssRight) || 0) * uiZoom)
    const bottom = Math.round((Number(cssBottom) || 0) * uiZoom)
    let x = Math.min(0, left)
    let y = Math.min(0, top)
    let rgt = Math.max(b.width, right)
    let bot = Math.max(b.height, bottom)
    let wa = null
    try { wa = screen.getDisplayMatching(b).workArea } catch { /* 查询异常时按请求值扩 */ }
    if (wa) {
      const waL = wa.x - b.x
      const waT = wa.y - b.y
      const waR = wa.x + wa.width - b.x
      const waB = wa.y + wa.height - b.y
      x = Math.max(x, waL)
      y = Math.max(y, waT)
      rgt = Math.min(Math.max(rgt, b.width), waR)
      bot = Math.min(Math.max(bot, b.height), waB)
      if (x > 0) x = 0
      if (y > 0) y = 0
      if (rgt < b.width) rgt = b.width
      if (bot < b.height) bot = b.height
    }
    const nb = { x: b.x + x, y: b.y + y, width: rgt - x, height: bot - y }
    const dx = Math.round(-x / uiZoom)
    const dy = Math.round(-y / uiZoom)
    if (nb.width === b.width && nb.height === b.height && x === 0 && y === 0) {
      return { width: Math.round(b.width / uiZoom), height: Math.round(b.height / uiZoom), dx: 0, dy: 0 }
    }
    if (menuBase == null) menuBase = { x: b.x, y: b.y, width: b.width, height: b.height }
    const originMoves = x !== 0 || y !== 0
    await withHiddenMove(originMoves, async () => {
      if (originMoves) await applyShiftInPage(dx, dy)
      applyBounds(nb)
      if (originMoves) applyBounds(nb)
    })
    return {
      width: Math.round(nb.width / uiZoom),
      height: Math.round(nb.height / uiZoom),
      dx,
      dy,
    }
  })
  ipcMain.handle('menu-restore', async () => {
    if (menuBase == null || win.isDestroyed()) return
    const base = menuBase
    menuBase = null
    const b = win.getContentBounds()
    const originMoved = base.x !== b.x || base.y !== b.y
    await withHiddenMove(originMoved, async () => {
      // 先搬回窗口（此时页面 shift 仍在，视觉位置正确），再清 shift。
      // 若先清 shift 而 x 没写回去，宠物会停在扩窗后的左侧。
      applyBounds(base)
      if (originMoved) await applyShiftInPage(0, 0)
      applyBounds(base)
    })
  })

  // 右键菜单「重置位置」：把窗口搬回默认落点，并清空宿主持久化坐标。
  // 默认落点复刻「建窗不带 x/y」时 Electron 的行为（按主屏工作区居中，窗口比
  // 工作区还高时贴底），与构造后那次补尺寸的结果一致。
  // 必须先清 menuBase 与页面 shift：点这一项时菜单还开着，随后的 closeMenu →
  // menu-restore 会按 menuBase 把窗口搬回重置前的位置，重置就白做了。
  // 页面内宠物的位置存档（锚点 + 两套旧存档）也一并清空——两端是两个位置存储，
  // 只清一个会让「重置位置」在切换模式后失效。
  function defaultPosition() {
    let x = 0
    let y = 0
    try {
      const wa = screen.getPrimaryDisplay().workArea
      x = Math.round(wa.x + (wa.width - petW) / 2)
      y = petH > wa.height
        ? Math.round(wa.y + wa.height - petH)
        : Math.round(wa.y + (wa.height - petH) / 2)
    } catch { /* 屏幕枚举失败就退 (0,0)：至少动一下，别让用户以为没生效 */ }
    return positionBounds(x, y, false)
  }
  async function movePosition(pos) {
    if (!win || win.isDestroyed() || drag) return null
    menuBase = null
    const next = pos ? positionBounds(pos.x, pos.y, true) : defaultPosition()
    const b = win.getContentBounds()
    const originMoves = b.x !== next.x || b.y !== next.y
    await withHiddenMove(originMoves, async () => {
      applyBounds(next)
      if (originMoves) await applyShiftInPage(0, 0)
      applyBounds(next)
    })
    return next
  }
  ipcMain.handle('sync-position', (event, pos) => {
    if (!fromPet(event) || (pos !== null && !(Number.isFinite(pos?.x) && Number.isFinite(pos?.y)))) return null
    return movePosition(pos)
  })
  ipcMain.handle('reset-position', async () => {
    const next = await movePosition(null)
    if (!next) return null
    const saved = await savePosition({
      posX: null, posY: null, posRelX: null, posRelY: null,
      posAnchorX: null, posGapX: null, posAnchorY: null, posGapY: null,
      desktopX: null, desktopY: null,
    }, 'reset position')
    return saved ? next : null
  })

  const fromPet = (event) => !win.isDestroyed() && event.senderFrame === win.webContents.mainFrame && event.senderFrame?.url === url
  async function openDshPage(signal = AbortSignal.timeout(5000)) {
    try {
      const response = await requestHost(OPEN_WEB_PATH, { method: 'POST', signal })
      await response.body?.cancel()
      return response.ok
    } catch {
      return false
    }
  }
  ipcMain.handle('open-dsh-page', (event) => fromPet(event) && openDshPage())

  const canFocus = signal => !signal.aborted && !win.isDestroyed() && win.isFocused()
  async function postSession(endpoint, body, signal) {
    const response = await requestHost(endpoint, { method: 'POST', signal, body: JSON.stringify(body) })
    if (response.ok) return response.json()
    await response.body?.cancel()
  }
  async function focusBrowser(focusId, signal, interaction) {
    if (process.platform !== 'win32' || !process.env.SystemRoot) return
    if (typeof focusId !== 'string' || !/^[0-9a-f]{16}$/.test(focusId)) return
    const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const handle = win.getNativeWindowHandle().readBigUInt64LE().toString()
    const probe = (cancel, ...options) => new Promise(resolve => {
      execFile(powershell, [
        '-NoProfile', '-NonInteractive', '-File', path.join(__dirname, 'focus-browser.ps1'),
        handle, String(process.pid), focusId, ...options,
      ], { windowsHide: true, signal: cancel }, (error, stdout) => resolve(error ? null : stdout.trim()))
    })
    const result = await probe(signal)
    if (!canFocus(signal)) return
    if (result === null) return 'web-failed'
    if (result !== 'missing') return
    const target = await postSession(SESSION_WINDOW_PATH, { focusId }, signal)
    if (!target?.ok || !canFocus(signal)) return
    const { browser, origin } = target
    if (!/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(origin)) return
    const paths = {
      edge: 'Microsoft/Edge/Application/msedge.exe',
      chrome: 'Google/Chrome/Application/chrome.exe',
      firefox: 'Mozilla Firefox/firefox.exe',
    }
    if (!Object.hasOwn(paths, browser)) return
    const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
    const command = roots.filter(Boolean).map(root => path.join(root, paths[browser])).find(existsSync)
    if (!command) return 'web-failed'
    if (!canFocus(signal)) return
    const flag = browser === 'firefox' ? '-new-window' : '--new-window'
    const launched = await new Promise(resolve => {
      const child = spawn(command, [flag, `${origin}/#rm2-window-${focusId}`], { stdio: 'ignore' })
      child.once('error', () => resolve(false))
      child.once('spawn', () => { child.unref(); resolve(true) })
    })
    if (!launched) return 'web-failed'
    if (browser === 'chrome' && canFocus(interaction)) {
      const result = await probe(AbortSignal.any([interaction, AbortSignal.timeout(6000)]), '-NewWindow')
      if (result === null && canFocus(interaction)) return 'web-failed'
    }
  }

  let pendingFocus
  function cancelFocus() {
    pendingFocus?.abort()
    pendingFocus = null
  }
  win.on('blur', cancelFocus)
  ipcMain.handle('open-pending-session', async (event, sessionId) => {
    if (!fromPet(event) || !win.isFocused() || typeof sessionId !== 'string' || !sessionId) return
    cancelFocus()
    const controller = new AbortController()
    pendingFocus = controller
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(2500)])
    try {
      const result = await postSession(SESSION_OPEN_PATH, { sessionId, petClick: true }, signal)
      if (!result?.ok || !canFocus(signal) || !fromPet(event)) return
      if (result.desktopHost === true) {
        try {
          await shell.openExternal('dsh://open')
        } catch {
          return 'desktop-failed'
        }
      } else if (result.delivered === false) {
        if (!await openDshPage(signal) && !signal.aborted) return 'web-failed'
      } else if (result.delivered === true) {
        return await focusBrowser(result.focusId, signal, controller.signal)
      }
    } catch (error) {
      if (!signal.aborted) throw error
    } finally {
      if (pendingFocus === controller) pendingFocus = null
    }
  })

  // Draw-artwork popup: a separate transparent always-on-top window parked at
  // the desktop (screen) top-right, so the painting never covers the pet or
  // its bubble. The page streams frames as data URLs.
  const ART_HTML = '<html><body style="margin:0;background:transparent;overflow:hidden"><img id="art" style="width:100%;height:100%;display:block;border-radius:10px"></body></html>'
  let artWin = null
  let artPending = null
  let artLoaded = false
  function artSet(dataUrl) {
    if (!artWin || artWin.isDestroyed()) return
    if (!artLoaded) {
      artPending = dataUrl
      return
    }
    artWin.webContents.executeJavaScript(`document.getElementById('art').src = ${JSON.stringify(dataUrl)}`).catch(() => {})
  }
  ipcMain.on('artwork-open', (_event, w, h) => {
    // 渲染层按 CSS px 上报尺寸；force-dsf=1 下 artWin 内容 1 CSS px = 1 物理
    // 像素，不乘 uiZoom 会在高缩放屏上比网页端显示偏小，与主窗口同倍放大。
    w = Math.max(60, Math.round((Number(w) || 220) * uiZoom))
    h = Math.max(60, Math.round((Number(h) || 220) * uiZoom))
    if (artWin && !artWin.isDestroyed()) { artWin.setBounds({ width: w, height: h }); return }
    const work = screen.getPrimaryDisplay().workArea
    artWin = new BrowserWindow({
      width: w,
      height: h,
      // workArea 与窗口定位同为物理像素，直接算停靠点（右上留 24 物理间隙）。
      x: Math.round(work.x + work.width - 24 - w),
      y: Math.round(work.y + 24),
      transparent: true,
      frame: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      hasShadow: false,
      fullscreenable: false,
      show: false,
      webPreferences: { sandbox: true },
    })
    artWin.setAlwaysOnTop(true, 'screen-saver')
    artWin.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true })
    artWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(ART_HTML))
    artWin.webContents.once('did-finish-load', () => {
      artLoaded = true
      artWin.show()
      if (artPending) {
        artWin.webContents.executeJavaScript(`document.getElementById('art').src = ${JSON.stringify(artPending)}`).catch(() => {})
        artPending = null
      }
    })
    artWin.on('closed', () => { artWin = null; artPending = null; artLoaded = false })
  })
  ipcMain.on('artwork-set', (_event, dataUrl) => artSet(String(dataUrl)))
  // 连续双击重开：清空画面并复位淡出状态。若在上一幅的得意停留/淡出过程中
  // 重开，img 的 src 还挂着旧图、opacity 可能已被置 0——不清理的话，新一轮
  // 加载完成前会闪现旧画，甚至新画推帧后也因 opacity=0 而不可见。
  const ART_BLANK = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
  ipcMain.on('artwork-clear', () => {
    artPending = null
    if (!artWin || artWin.isDestroyed() || !artLoaded) return
    artWin.webContents.executeJavaScript(
      `const i=document.getElementById('art');i.style.transition='none';i.style.opacity='1';i.src=${JSON.stringify(ART_BLANK)}`
    ).catch(() => {})
  })
  ipcMain.on('artwork-fade', () => {
    if (!artWin || artWin.isDestroyed() || !artLoaded) return
    artWin.webContents.executeJavaScript(
      `const i=document.getElementById('art');i.style.transition='opacity 0.8s ease-out';i.style.opacity='0'`
    ).catch(() => {})
  })
  ipcMain.on('artwork-close', () => {
    if (artWin && !artWin.isDestroyed()) artWin.close()
    artWin = null
    artPending = null
    artLoaded = false
  })

  win.setAlwaysOnTop(true, 'screen-saver')
  win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true })

  // zoom 必须在导航完成后设置：loadURL 之前调用的 setZoomFactor 会在导航提交
  // 时被重置回 1（活体实测：内容未放大、图案只剩一半大，且拖动自校准随之测出
  // ~0.54 的错误系数，位移被放大近一倍、一拖就冲出屏幕），故挂在导航完成后。
  win.webContents.on('did-finish-load', () => {
    win.webContents.setZoomFactor(uiZoom)
    // 阴影 CSS 按 1/zoom 反缩放，使透明窗光晕物理尺寸不随 DPI 膨胀。
    win.webContents.insertCSS(`:root{--rm2-ui-zoom:${uiZoom};}`).catch(() => {})
  })
  win.webContents.on('did-fail-load', (_e, code, desc, furl) => console.log('[pet] FAIL:', code, desc, furl))
  win.webContents.on('render-process-gone', (_event, details) => {
    if (win.isDestroyed()) return
    console.error(`dsh-pet-window: 渲染进程退出 (${details.reason}, code=${details.exitCode})`)
    app.quit()
  })
  win.webContents.on('console-message', (_e, level, msg) => console.log('[pet-console]', level, String(msg).slice(0, 160)))
  let shown = false
  ipcMain.on('pet-view-ready', (event) => {
    if (shown || !fromPet(event)) return
    win.show()
    if (!win.isVisible()) return
    shown = true
    reportDesktopReady()
    // show 时 Electron 可能对超出 workArea 的窗口再做一次 fit 钳制；显示稳定
    // 后重申完整尺寸兜底。此时若菜单已扩窗，保留菜单尺寸直至关闭。
    setTimeout(() => {
      if (win.isDestroyed() || menuBase != null) return
      try {
        const [lx, ly] = win.getPosition()
        win.setBounds({ x: lx, y: ly, width: petW, height: petH })
      } catch { /* 窗口销毁竞态，忽略 */ }
    }, 250)
  })
  let quitting = false
  app.on('before-quit', () => { quitting = true })
  win.on('close', () => {
    if (!quitting && process.connected) process.send({ type: 'pet-window-closed' }, () => {})
  })
  win.on('closed', () => {
    cancelFocus()
    stopHitTimer()
    app.quit()
  })
  void win.loadURL(url).catch(error => {
    console.error(`dsh-pet-window: 页面加载失败 (${error.code || error.name})`)
    app.quit()
  })

  // Watchdog: when the DSH host process goes away, take the pet with it.
  // kill(pid, 0) 的语义：ESRCH=进程不存在；EPERM=存在但无权发信号——后者
  // 恰恰说明父进程还活着，绝不能当成「宿主已退」误杀窗口（DSH Desktop 的
  // NodeService 宿主下曾表现为桌面窗弹出数秒内自动消失）。
  // 轮询从 3000ms 收到 1000ms：宿主退出后窗口最多滞留 1 秒（用户感知是「一起
  // 退出」），同时把「宿主已重启、旧窗口还没走」的 userData 重叠窗口一起缩短
  // ——重叠越短，退避目录这条兜底路径越少被触发。
  if (parentPid) {
    const hostGone = () => {
      try {
        process.kill(parentPid, 0)
        return false
      } catch (error) {
        // 只有 ESRCH 才算宿主没了；EPERM 等其余错误一律视为仍在，继续观察。
        return Boolean(error && error.code === 'ESRCH')
      }
    }
    const timer = setInterval(() => {
      if (!hostGone()) return
      clearInterval(timer)
      console.error('dsh-pet-window: host process gone, exiting')
      app.quit()
    }, 1000)
    timer.unref?.()
  }
})

app.on('window-all-closed', () => {
  app.quit()
})

if (lockOwnerId && process.connected) process.once('disconnect', () => app.quit())

app.on('will-quit', () => {
  if (userData.ownsLock) petWindowPaths.releaseLock(userData.lockPath, process.pid, lockOwnerId)
  // 退避目录是本进程专属的临时 profile。退出时尽力删掉，避免在 %APPDATA% 下
  // 持续堆积完整的 Chromium userData；Electron 可能还占着文件，失败就留给
  // 下次启动的残留清理（那时 pid 已死，必被选中）。
  if (userData.fallback) {
    try {
      rmSync(userData.dir, { recursive: true, force: true })
    } catch { /* 仍有文件句柄，忽略 */ }
  }
})
