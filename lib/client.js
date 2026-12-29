window.__ModuleLoader__.load({ id: "dsh-pet-remielle", factory: (require) => {
const module = { exports: {} }
const exports = module.exports
const RM_PLUGIN_PACKAGE = "dsh-pet-remielle"
const RM_PLUGIN_VERSION = "0.4.12"
/**
 * Shared bubble-deck ordering used by both the desktop floating window
 * (src/pet-view.html, served by the host at /plugins/dsh-pet-remielle/session-order.js)
 * and the web client (src/client.core.js, inlined by scripts/build-client.mjs).
 *
 * 文件用 .cjs：包是 "type":"module"，宿主 ESM 经 createRequire 才能拿到导出。
 * 对外 URL 仍是 session-order.js（浏览器 script 不认 .cjs 扩展语义）。
 *
 * Priority: approval > plan review > ask (ask_user_question) > completion > attention
 * > current session > state rank > updatedAt.
 */
;(function (global) {
  'use strict'

  function stateRank(state) {
    switch (state) {
      case 'WAITING': return 60
      case 'ERROR': return 50
      case 'SUCCESS': return 70
      case 'WORKING': return 30
      case 'THINKING': return 20
      case 'DISCONNECTED': return -1
      default: return 0
    }
  }
  function attentionOf(entry) {
    return entry.attention === true || entry.state === 'WAITING' || entry.state === 'ERROR'
  }
  function completionOf(entry) {
    return entry.completionNotification === true
  }
  function targetSessionOf(entry) {
    return entry.targetSessionId || entry.sessionId
  }
  function approvalOf(entry) {
    return entry.approval === true
  }
  function planReviewOf(entry) {
    return entry.planReview === true
  }
  function askOf(entry) {
    return entry.ask === true
  }
  function requestSessionOf(entry) {
    if (entry?.state !== 'WAITING' || !(approvalOf(entry) || planReviewOf(entry) || askOf(entry))) return null
    return targetSessionOf(entry) || null
  }
  function createRequestClick(view, open) {
    var target = null
    var timer = null
    function cancel() {
      if (timer === null) return
      view.clearTimeout(timer)
      timer = null
      view.removeEventListener('blur', cancel)
      view.removeEventListener('pointerdown', cancel, true)
    }
    function update(snapshot, top, currentSessionId) {
      var enabled = snapshot.openRequestOnClick !== false
      if (enabled && !top && Array.isArray(snapshot.sessions)) {
        top = orderSessions(snapshot.sessions.filter(requestSessionOf), currentSessionId)[0]
      }
      var next = enabled ? requestSessionOf(top) : null
      if (next !== target) cancel()
      target = next
    }
    function click() {
      if (!target) return false
      cancel()
      view.addEventListener('blur', cancel)
      view.addEventListener('pointerdown', cancel, true)
      timer = view.setTimeout(function () {
        cancel()
        open(target)
      }, 500)
      return true
    }
    return { update, click, cancel }
  }
  function tierOf(entry) {
    if (approvalOf(entry)) return 6
    if (planReviewOf(entry)) return 5
    if (askOf(entry)) return 4
    if (completionOf(entry)) return 3
    if (attentionOf(entry)) return 2
    return 0
  }
  // 前 2 名滞回：两个会话完全同级（tier/current/stateRank 都相同）时，
  // 不因 updatedAt（每个流式 chunk 都会刷新）互换前两名的顺序——
  // 堆叠卡宽度由最上层决定，否则方框宽度会在两会话间高频抖动。
  // 记住上一次的前两名 id 序列；本次纯排序若恰好互为倒序则交换回来。
  // 审批/回答/完成/attention 等层级变化不受影响，照常上位。
  var lastTopIds = []
  // 纯比较、无滞回：宿主 states()/快照与客户端 orderSessions 共用，避免两套优先级。
  function compareSessions(a, b, currentSessionId) {
    var aTier = tierOf(a)
    var bTier = tierOf(b)
    if (aTier !== bTier) return bTier - aTier
    var aCur = a.sessionId === currentSessionId ? 1 : 0
    var bCur = b.sessionId === currentSessionId ? 1 : 0
    if (aCur !== bCur) return bCur - aCur
    var priority = stateRank(b.state) - stateRank(a.state)
    return priority || (b.updatedAt || 0) - (a.updatedAt || 0)
  }
  function orderSessions(sessions, currentSessionId) {
    var ranked = sessions.slice().sort(function (a, b) {
      return compareSessions(a, b, currentSessionId)
    })
    if (lastTopIds.length === 2 && ranked.length >= 2) {
      var first = ranked[0]
      var second = ranked[1]
      if (String(targetSessionOf(second) || '') === lastTopIds[0]
        && String(targetSessionOf(first) || '') === lastTopIds[1]
        && sameRankKey(first, second, currentSessionId)) {
        ranked[0] = second
        ranked[1] = first
      }
    }
    lastTopIds = [
      ranked.length > 0 ? String(targetSessionOf(ranked[0]) || '') : '',
      ranked.length > 1 ? String(targetSessionOf(ranked[1]) || '') : '',
    ]
    return ranked
  }
  function sameRankKey(a, b, currentSessionId) {
    return tierOf(a) === tierOf(b)
      && (a.sessionId === currentSessionId ? 1 : 0) === (b.sessionId === currentSessionId ? 1 : 0)
      && stateRank(a.state) === stateRank(b.state)
  }

  // 网页/桌面解构 attentionOf 等；compareSessions 给宿主 ESM 经 CJS 复用。
  // stateRank/askOf/tierOf 仍仅内部使用。
  global.__rm2SessionOrder = {
    attentionOf: attentionOf,
    completionOf: completionOf,
    targetSessionOf: targetSessionOf,
    approvalOf: approvalOf,
    planReviewOf: planReviewOf,
    requestSessionOf: requestSessionOf,
    createRequestClick: createRequestClick,
    orderSessions: orderSessions,
    compareSessions: compareSessions,
  }
  // 浏览器 script / 构建拼接里存在 window，不得写 module.exports，否则会盖掉
  // client bundle 的 module.exports。Node require 无 window，可当 CJS 导出。
  if (typeof module === 'object' && module.exports && typeof window === 'undefined') {
    module.exports = global.__rm2SessionOrder
  }
})(typeof window !== 'undefined' ? window : globalThis)

/**
 * Shared page-switch-dot hover copy, leave routing, tip layout clamp, and
 * bubble zoom resolution.
 * Web: inlined by scripts/build-client.mjs ahead of client.core.js.
 * Desktop: served at /plugins/dsh-pet-remielle/pet-tip.js.
 *
 * 文件用 .cjs：包是 "type":"module"，与 session-order.cjs 同一套加载约定。
 */
;(function (global) {
  'use strict'

  function dotTipText(page) {
    return page === 0 ? '点一下看看余额？' : '点一下切回状态哦~'
  }

  function backboardTipText(project, title) {
    var parts = []
    var p = String(project || '').trim()
    var t = String(title || '').trim()
    if (p) parts.push(p)
    if (t && t !== p) parts.push(t)
    if (!parts.length) return '点一下跳过去看热闹吧~'
    return '去看看 ' + parts.join(' · ') + ' 吧，共犯~'
  }

  // 让背板的点击目标和提示文字成对更新，并在候选目标稳定后再提交。
  function createBackboardStabilizer(commit, delay, schedule, cancel) {
    var currentTarget = ''
    var currentTip = ''
    var pendingTarget = ''
    var pendingTip = ''
    var timer = 0
    var commitFn = typeof commit === 'function' ? commit : function () {}
    var scheduleFn = typeof schedule === 'function' ? schedule : function (fn, ms) { return setTimeout(fn, ms) }
    var cancelFn = typeof cancel === 'function' ? cancel : function (id) { clearTimeout(id) }

    function clearTimer() {
      if (!timer) return
      cancelFn(timer)
      timer = 0
    }

    function commitNow(target, tip) {
      clearTimer()
      currentTarget = target
      currentTip = tip
      pendingTarget = ''
      pendingTip = ''
      commitFn(target, tip)
    }

    function update(target, tip) {
      target = String(target || '')
      tip = String(tip || '')
      if (!target) {
        commitNow('', '')
        return
      }
      if (target === currentTarget && tip === currentTip) {
        pendingTarget = ''
        pendingTip = ''
        clearTimer()
        return
      }
      if (!currentTarget) {
        commitNow(target, tip)
        return
      }
      pendingTarget = target
      pendingTip = tip
      clearTimer()
      timer = scheduleFn(function () {
        timer = 0
        commitNow(pendingTarget, pendingTip)
      }, delay)
    }

    return {
      update: update,
      target: function () { return currentTarget },
      tip: function () { return currentTip },
    }
  }

  function openIdleDshPage(bridge) {
    if (!bridge || typeof bridge.openDshPage !== 'function') return false
    bridge.openDshPage()
    return true
  }

  // ---- 气泡缩放口径（网页端与桌面端共用，防两端口径漂移）----
  // 同步模式（bubbleScaleSync !== false）：气泡 zoom = 桌宠 scale × 相对比例；
  // 固定模式（bubbleScaleSync === false）：气泡 zoom = 固定大小系数。
  // 字段缺失时回落旧口径（zoom = scale），与 0.3.6 及之前行为一致。
  var BUBBLE_ZOOM_MIN = 0.3
  var BUBBLE_ZOOM_MAX = 3

  function clampZoom(value) {
    if (!isFinite(value) || value <= 0) return 1
    // 4 位小数内取整：scale/ratio 步进 0.05，乘积最多 4 位小数，
    // 同时消掉 1.5×0.8=1.2000000000000002 这类浮点噪声。
    var clamped = Math.min(BUBBLE_ZOOM_MAX, Math.max(BUBBLE_ZOOM_MIN, value))
    return Math.round(clamped * 1e4) / 1e4
  }

  function bubbleZoomOf(snapshot) {
    if (!snapshot) return 1
    var scale = Number(snapshot.scale)
    if (!isFinite(scale) || scale <= 0) scale = 1
    if (snapshot.bubbleScaleSync === false) {
      var fixed = Number(snapshot.bubbleFixedSize)
      return clampZoom(isFinite(fixed) && fixed > 0 ? fixed : 1)
    }
    var ratio = Number(snapshot.bubbleScaleRatio)
    return clampZoom(scale * (isFinite(ratio) && ratio > 0 ? ratio : 1))
  }

  function applyDotTip(dot, page, anchor, show) {
    if (!dot || !dot.dataset) return
    dot.dataset.rm2Tip = dotTipText(page)
    dot.title = ''
    if (anchor === dot && typeof show === 'function') show(dot)
  }

  function onDotLeave(e, dot, dots, show, hide) {
    var related = e && e.relatedTarget
    if (related === dot || related === dots) return
    var host = dots && dots.parentNode
    if (related && host && host.dataset && host.dataset.rm2Tip && typeof host.contains === 'function' && host.contains(related)) {
      if (typeof show === 'function') show(host)
      return
    }
    if (typeof hide === 'function') hide()
  }

  // 先按单行量自然宽，超出可见 maxW 再换行；文案自带换行（审批全文）直接 wrap。
  function fitTipWrap(petTip, maxW) {
    if (!petTip || !petTip.style) return
    var text = String(petTip.textContent || '')
    if (text.indexOf('\n') !== -1) {
      petTip.style.whiteSpace = 'pre-wrap'
      petTip.style.wordBreak = 'break-all'
      return
    }
    petTip.style.whiteSpace = 'nowrap'
    petTip.style.wordBreak = 'normal'
    petTip.style.maxWidth = 'none'
    if (petTip.offsetWidth > maxW) {
      petTip.style.whiteSpace = 'pre-wrap'
      petTip.style.wordBreak = 'break-all'
    }
  }

  // 校验锚点是否仍在文档树中且具有非零可见盒：已 remove() 或 display:none 的节点
  // getBoundingClientRect() 会返回全 0，继续排布会把浮层画到窗口左上角（pad=24）。
  function isAnchorVisible(anchor) {
    if (!anchor || typeof anchor.getBoundingClientRect !== 'function') return false
    if (anchor.isConnected === false || anchor.removed === true) return false
    var r = anchor.getBoundingClientRect()
    if (!r || !isFinite(r.left) || !isFinite(r.top)) return false
    var w = isFinite(r.width) ? r.width : (isFinite(r.right) ? r.right - r.left : 0)
    var h = isFinite(r.height) ? r.height : (isFinite(r.bottom) ? r.bottom - r.top : 0)
    if (!(w > 0 && h > 0)) return false
    return true
  }

  // 网页/桌面同一套钳位：用可见宽度自然展开，再把盒子钳进光晕内（可向空侧偏置）。
  // 桌面 showPetTip 在首帧后再按 getWorkArea 收紧 L/T/R/B，算法仍走这里。
  // 返回 true 表示已成功定位，false 表示锚点失效（调用方应收起浮层）。
  function layoutPetTip(petTip, anchor, L, T, R, B) {
    if (!petTip || !isAnchorVisible(anchor)) return false
    var pad = 24
    var gap = 6
    var win = typeof window !== 'undefined' ? window : null
    var W = (win && win.innerWidth) || 1280
    var H = (win && win.innerHeight) || 800
    var visL = Math.max(0, L)
    var visT = Math.max(0, T)
    var visR = Math.min(W, R)
    var visB = Math.min(H, B)
    if (visR - visL < 80) { visL = 0; visR = W }
    if (visB - visT < 40) { visT = 0; visB = H }
    var r = anchor.getBoundingClientRect()
    var rw = isFinite(r.width) ? r.width : r.right - r.left
    var rb = isFinite(r.bottom) ? r.bottom : r.top + r.height
    var cx = r.left + rw / 2
    var visW = visR - visL - pad * 2
    var maxW = Math.min(420, Math.max(80, visW))
    fitTipWrap(petTip, maxW)
    petTip.style.maxWidth = maxW + 'px'
    var tw = petTip.offsetWidth
    var th = petTip.offsetHeight
    var minL = visL + pad
    var maxL = visR - tw - pad
    var left = cx - tw / 2
    if (maxL < minL) left = visL + Math.max(0, (visR - visL - tw) / 2)
    else left = Math.min(Math.max(minL, left), maxL)
    var minT = visT + pad
    var maxT = visB - th - pad
    var above = r.top - th - gap
    var below = rb + gap
    var top
    if (above >= minT) top = above
    else if (below + th <= visB - pad) top = below
    else if (maxT >= minT) top = Math.min(Math.max(minT, above), maxT)
    else top = visT + Math.max(0, (visB - visT - th) / 2)
    petTip.style.left = left + 'px'
    petTip.style.top = top + 'px'
    return true
  }

  global.__rm2PetTip = {
    dotTipText: dotTipText,
    backboardTipText: backboardTipText,
    createBackboardStabilizer: createBackboardStabilizer,
    openIdleDshPage: openIdleDshPage,
    bubbleZoomOf: bubbleZoomOf,
    applyDotTip: applyDotTip,
    onDotLeave: onDotLeave,
    isAnchorVisible: isAnchorVisible,
    layoutPetTip: layoutPetTip,
  }
  if (typeof module === 'object' && module.exports && typeof window === 'undefined') {
    module.exports = global.__rm2PetTip
  }
})(typeof window !== 'undefined' ? window : globalThis)

/**
 * 页面内桌宠的位置记忆：像素落点 <-> 锚点（最近的边 + 边距）。
 * 网页端独占，由 scripts/build-client.mjs 拼在 client.core.js 之前。
 *
 * 不存像素：视口尺寸会变，换屏/改窗口后越界。
 * 不存比例：边距会按屏幕伸缩（118px 到竖屏上缩成 49px），看着就是「差了一截」。
 * 存锚点：贴左下角就一直是左下角、留同样宽的边距；放不下时以「能放下」为界钳住。
 */
;(function (global) {
  'use strict'

  /** 非有限值（null/NaN/Infinity/非数字串）一律回落。 */
  function finiteOr(value, fallback) {
    var n = typeof value === 'number' ? value : Number(value)
    return typeof n === 'number' && isFinite(n) ? n : fallback
  }

  function clamp(value, min, max) {
    var n = finiteOr(value, min)
    return n < min ? min : n > max ? max : n
  }

  function clamp01(value) {
    return clamp(value, 0, 1)
  }

  /** 可移动空间 = 视口 − 宠物尺寸（负值按 0，宠物比视口大时只能贴左上角）。 */
  function freeSpace(viewport, pet) {
    var vw = Math.max(0, finiteOr(viewport && viewport.w, 0))
    var vh = Math.max(0, finiteOr(viewport && viewport.h, 0))
    var pw = Math.max(0, finiteOr(pet && pet.w, 0))
    var ph = Math.max(0, finiteOr(pet && pet.h, 0))
    return { w: Math.max(0, vw - pw), h: Math.max(0, vh - ph) }
  }

  /** 像素落点 → 锚点：横竖各自取较近的边，平局归左/上以保持稳定。 */
  function anchorFromPx(px, viewport, pet) {
    var space = freeSpace(viewport, pet)
    var x = clamp(px && px.x, 0, space.w)
    var y = clamp(px && px.y, 0, space.h)
    var rightGap = space.w - x
    var bottomGap = space.h - y
    var sideX = x <= rightGap ? 'left' : 'right'
    var sideY = y <= bottomGap ? 'top' : 'bottom'
    return {
      sideX: sideX,
      gapX: Math.round(sideX === 'left' ? x : rightGap),
      sideY: sideY,
      gapY: Math.round(sideY === 'top' ? y : bottomGap),
    }
  }

  /** 锚点 → 像素落点：边距原样保留，放不下时钳到还能放下的位置。 */
  function pxFromAnchor(anchor, viewport, pet) {
    var space = freeSpace(viewport, pet)
    var a = anchor || {}
    var sideX = a.sideX === 'right' ? 'right' : 'left'
    var sideY = a.sideY === 'bottom' ? 'bottom' : 'top'
    var gapX = Math.max(0, finiteOr(a.gapX, 0))
    var gapY = Math.max(0, finiteOr(a.gapY, 0))
    var x = sideX === 'left' ? gapX : space.w - gapX
    var y = sideY === 'top' ? gapY : space.h - gapY
    return { x: Math.round(clamp(x, 0, space.w)), y: Math.round(clamp(y, 0, space.h)) }
  }

  /** 清洗配置里的锚点；缺项返回 null，调用方据此回落到旧存档。 */
  function normalizeAnchor(raw) {
    if (!raw) return null
    var sideX = raw.sideX
    var sideY = raw.sideY
    if (sideX !== 'left' && sideX !== 'right') return null
    if (sideY !== 'top' && sideY !== 'bottom') return null
    var gapX = finiteOr(raw.gapX, null)
    var gapY = finiteOr(raw.gapY, null)
    if (gapX === null || gapY === null) return null
    return { sideX: sideX, sideY: sideY, gapX: Math.max(0, gapX), gapY: Math.max(0, gapY) }
  }

  /** 以下两个比例函数只用于迁移旧版 posRelX/posRelY 存档。 */
  function pxFromRatio(rx, ry, viewport, pet) {
    var space = freeSpace(viewport, pet)
    return {
      x: Math.round(clamp01(rx) * space.w),
      y: Math.round(clamp01(ry) * space.h),
    }
  }

  function ratioFromPx(x, y, viewport, pet) {
    var space = freeSpace(viewport, pet)
    return {
      rx: space.w > 0 ? clamp01(finiteOr(x, 0) / space.w) : 0,
      ry: space.h > 0 ? clamp01(finiteOr(y, 0) / space.h) : 0,
    }
  }

  global.__rm2PetPos = {
    finiteOr: finiteOr,
    clamp: clamp,
    clamp01: clamp01,
    freeSpace: freeSpace,
    anchorFromPx: anchorFromPx,
    pxFromAnchor: pxFromAnchor,
    normalizeAnchor: normalizeAnchor,
    pxFromRatio: pxFromRatio,
    ratioFromPx: ratioFromPx,
  }
  if (typeof module === 'object' && module.exports && typeof window === 'undefined') {
    module.exports = global.__rm2PetPos
  }
})(typeof window !== 'undefined' ? window : globalThis)

/**
 * 取动态 GIF「此刻正在显示的那一帧」——右键菜单的「暂停动画」用它把宠物冻在
 * 点下去那一刻的造型，而不是永远弹回首帧。
 *
 * 为什么需要这个文件：Chromium 的 canvas.drawImage(<img src=动图>) 永远只画首帧。
 * 本地实测（vendor/electron-win32-x64，360x360 / 120 帧的贴纸 06.gif）：
 * 20 次采样跨 462ms、覆盖 7 个完整循环，像素签名完全一致，且等于 ImageDecoder
 * 的第 0 帧。旧实现暂停后宠物会瞬间跳回起始造型，就是这个原因。
 *
 * 解法走 WebCodecs 的 ImageDecoder：读每帧时长 → 按「已播放毫秒数」定位帧号 →
 * 按需解码那一帧（disposal / 局部帧由浏览器合成，结果与屏幕上一致）→ 画成静态 PNG。
 * 它要求安全上下文：127.0.0.1、localhost、https 都算，纯 http 的局域网地址不算。
 * 不可用时 freeze() 返回 null，调用方回退成首帧快照（旧行为）——暂停开关本身
 * 不会失效，只是冻结的造型不精确。
 *
 * 文件用 .cjs：包是 "type":"module"，宿主 ESM 经 createRequire 才能拿到导出。
 * 对外 URL 仍是 gif-frame.js（浏览器 script 不认 .cjs 扩展语义）；
 * 网页端则由 scripts/build-client.mjs 直接拼进 lib/client.js。
 */
;(function (global) {
  'use strict'

  /** 帧时长总和（毫秒）。非法/非正时长按 0 计。 */
  function totalDuration(durations) {
    var total = 0
    if (!durations) return 0
    for (var i = 0; i < durations.length; i++) {
      var d = Number(durations[i])
      if (isFinite(d) && d > 0) total += d
    }
    return total
  }

  /**
   * 已播放 elapsed 毫秒时，GIF 正在显示第几帧。
   * elapsed 可以任意大或为负：按整轮时长取模（GIF 循环播放）。取不了帧时返回 0。
   */
  function indexAt(durations, elapsed) {
    var n = durations ? durations.length : 0
    if (!n) return 0
    var total = totalDuration(durations)
    if (!(total > 0)) return 0
    var t = Number(elapsed)
    if (!isFinite(t)) t = 0
    t = t % total
    if (t < 0) t += total
    var acc = 0
    for (var i = 0; i < n; i++) {
      var d = Number(durations[i])
      if (!isFinite(d) || d <= 0) continue
      acc += d
      if (t < acc) return i
    }
    return n - 1
  }

  /** 只对 GIF 走解码取帧；PNG 贴纸（画画）原样交给调用方的首帧快照兜底。 */
  function isGif(url) {
    return /\.gif(?:[?#]|$)/i.test(String(url || ''))
  }

  function now() {
    if (global.performance && typeof global.performance.now === 'function') return global.performance.now()
    return Date.now()
  }

  /** ImageDecoder 需要安全上下文；缺任何一项就整条链路让位给首帧兜底。 */
  function supported() {
    return typeof global.ImageDecoder === 'function'
      && typeof global.fetch === 'function'
      && !!global.document
  }

  /**
   * 给 <img> 挂动画起表：GIF 的播放进度从「首帧解码完成并绘制」开始算，
   * load 事件正好落在那个时刻之后（这些贴纸每帧 30ms，误差 ≤ 1 帧），
   * 所以直接用 load 时刻当 0 点。每次换 src 都会重新起表。
   */
  function watch(img) {
    if (!img || img.__rm2GifWatch || typeof img.addEventListener !== 'function') return
    img.__rm2GifWatch = true
    img.__rm2GifStart = 0
    img.addEventListener('load', function () {
      img.__rm2GifStart = now()
    })
  }

  /** 该 <img> 当前这张图已经播放了多久（毫秒）。没起过表返回 0 → 等价首帧。 */
  function livedMs(img) {
    var t0 = img && img.__rm2GifStart
    if (!t0) return 0
    return Math.max(0, now() - t0)
  }

  var entries = new Map() // url -> { bytes, promise }
  var MAX_ENTRIES = 3 // 贴纸单张 0.5–2.5MB，只留最近用过的几张

  function trim() {
    while (entries.size > MAX_ENTRIES) {
      var oldest = entries.keys().next()
      if (oldest.done) return
      entries.delete(oldest.value)
    }
  }

  function fetchBytes(url) {
    return global.fetch(url, { credentials: 'same-origin' }).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status)
      return res.arrayBuffer()
    })
  }

  /** 逐个解码读时长：只需要数字，读一帧关一帧，不驻留 VideoFrame。 */
  function readDurations(buf) {
    var dec = new global.ImageDecoder({ data: buf, type: 'image/gif' })
    return dec.completed
      .then(function () { return dec.tracks.ready })
      .then(function () {
        var track = dec.tracks.selectedTrack
        var n = (track && track.frameCount) || 0
        var durations = []
        var chain = Promise.resolve()
        for (var i = 0; i < n; i++) chain = stepDuration(chain, dec, durations, i)
        return chain.then(function () {
          try { dec.close() } catch (e) { /* already closed */ }
          if (!durations.length) return null
          return {
            durations: durations,
            total: totalDuration(durations),
            width: (track && track.codedWidth) || 0,
            height: (track && track.codedHeight) || 0,
          }
        })
      })
  }

  function stepDuration(chain, dec, out, index) {
    return chain.then(function () {
      return dec.decode({ frameIndex: index }).then(function (res) {
        out.push(res.image.duration / 1000) // 微秒 -> 毫秒
        res.image.close()
      })
    })
  }

  /**
   * 帧表（含字节缓存）：菜单 hover 时就可以先 warm()，把解帧表的几百毫秒藏到
   * 用户移动到菜单项的那点时间里，点下去基本立刻能冻结。
   * 失败也会被缓存为 null，避免每次暂停都重跑一遍解码。
   */
  function timeline(url) {
    if (!supported() || !isGif(url)) return Promise.resolve(null)
    var hit = entries.get(url)
    if (hit) return hit.promise
    var entry = { bytes: null, promise: null }
    entry.promise = fetchBytes(url).then(function (buf) {
      entry.bytes = buf
      return readDurations(buf)
    }).catch(function () { return null })
    entries.set(url, entry)
    trim()
    return entry.promise
  }

  function warm(url) {
    return timeline(url).catch(function () { return null })
  }

  /** 解出指定帧并转成 PNG data URL（尺寸取 GIF 逻辑屏幕，避免局部帧被裁小）。 */
  function frameDataUrl(url, index, size) {
    var entry = entries.get(url)
    var bytes = entry && entry.bytes
      ? Promise.resolve(entry.bytes)
      : fetchBytes(url).then(function (buf) {
        if (entry) entry.bytes = buf
        return buf
      })
    return bytes.then(function (buf) {
      var dec = new global.ImageDecoder({ data: buf, type: 'image/gif' })
      return dec.completed
        .then(function () { return dec.decode({ frameIndex: index }) })
        .then(function (res) {
          var frame = res.image
          var w = (size && size.width) || frame.displayWidth
          var h = (size && size.height) || frame.displayHeight
          var canvas = global.document.createElement('canvas')
          canvas.width = w
          canvas.height = h
          var g = canvas.getContext('2d')
          g.drawImage(frame, 0, 0, w, h)
          var dataUrl = canvas.toDataURL('image/png')
          frame.close()
          try { dec.close() } catch (e) { /* already closed */ }
          return dataUrl
        })
    }).catch(function () { return null })
  }

  /**
   * 冻结入口：url 是动态 GIF 地址，elapsedMs 是「点下暂停那一刻」它已播放的时长。
   * 返回 PNG data URL；任何一环不可用（非安全上下文、非 GIF、取帧失败）都返回 null。
   */
  function freeze(url, elapsedMs) {
    if (!supported() || !isGif(url)) return Promise.resolve(null)
    return timeline(url).then(function (info) {
      if (!info) return null
      return frameDataUrl(url, indexAt(info.durations, elapsedMs), info)
    }).catch(function () { return null })
  }

  var api = {
    supported: supported,
    isGif: isGif,
    indexAt: indexAt,
    totalDuration: totalDuration,
    watch: watch,
    livedMs: livedMs,
    warm: warm,
    timeline: timeline,
    freeze: freeze,
  }

  global.__rm2GifFrame = api
  // 浏览器 script / 构建拼接里存在 window，不得写 module.exports，否则会盖掉
  // client bundle 的 module.exports。Node require 无 window，可当 CJS 导出。
  if (typeof module === 'object' && module.exports && typeof window === 'undefined') {
    module.exports = api
  }
})(typeof window !== 'undefined' ? window : globalThis)

/**
 * 气泡会话卡的共享呈现层：标题节流、文字宽度测量，以及审批 / 计划待审 /
 * 完成三种状态的文案、类名与牌叠布局。网页端与桌面端同一份实现——
 * 这层文案一改就必须两端同步，历史上的「计划待审」提示就因此漂移过一次。
 * Web: inlined by scripts/build-client.mjs ahead of client.core.js.
 * Desktop: served at /plugins/dsh-pet-remielle/bubble-title.js.
 *
 * 文件用 .cjs：包是 "type":"module"，与 pet-tip.cjs 同一套加载约定。
 */
;(function (global) {
  'use strict'

  // 气泡首行：同贴纸最多每 2s 换一次（0.3.1 锁定，避免 think/干活逐 chunk 翻文案）。
  var BUBBLE_TITLE_MS = 2000
  var STACK_EDGE = 11
  var SIDE_GAP = 12
  var PET_GAP = 16
  var MIN_CARD_WIDTH = 150
  var PLAN_MARKER = '计划待审'

  var layoutDefaults = Object.freeze({
    bubbleAutoWidth: true, bubbleMaxWidth: 440, bubbleFixedWidth: 300,
    bubbleAutoHeight: true, bubblePaddingY: 10, bubbleFixedHeight: 91,
  })

  function layoutConfig(config) {
    function pixels(key, min, max) {
      var value = config[key]
      return Number.isFinite(value) ? Math.max(min, Math.min(max, Math.round(value))) : layoutDefaults[key]
    }
    return {
      bubbleAutoWidth: config.bubbleAutoWidth !== false,
      bubbleMaxWidth: pixels('bubbleMaxWidth', 200, 600),
      bubbleFixedWidth: pixels('bubbleFixedWidth', 200, 600),
      bubbleAutoHeight: config.bubbleAutoHeight !== false,
      bubblePaddingY: pixels('bubblePaddingY', 4, 24),
      bubbleFixedHeight: pixels('bubbleFixedHeight', 50, 150),
    }
  }

  function bubbleBounds(pet, area, height, zoom) {
    var roomWidth = Math.max(1, area.right - area.left)
    var roomHeight = Math.max(1, area.bottom - area.top)
    var above = pet.top - area.top
    var below = area.bottom - pet.bottom
    var placeBelow = above < (height + PET_GAP) * zoom && below > above
    var room = Math.min(roomHeight, placeBelow ? below : above)
    var scale = Math.min(zoom, roomWidth / (MIN_CARD_WIDTH + 2 * SIDE_GAP),
      roomHeight / Math.max(1, height), Math.max(0.3, room / (height + PET_GAP)))
    return {
      zoom: scale,
      maxWidth: Math.floor(roomWidth / scale - 2 * SIDE_GAP),
      below: placeBelow,
    }
  }

  function createBubbleLayout(clock, reflow) {
    var timer = 0
    var previousCard = null
    var previousWidth = 0
    var previousZoom = 0
    function reset() {
      if (timer) clock.clearTimeout(timer)
      timer = 0
      previousCard = null
      previousWidth = 0
    }
    function fit(container, card, snapshot, zoom, pet, area) {
      var options = layoutConfig(snapshot)
      card.style.paddingBlock = (options.bubbleAutoHeight ? options.bubblePaddingY : 4) + 'px'
      card.style.minHeight = options.bubbleAutoHeight ? '0px' : options.bubbleFixedHeight + 'px'
      if (container !== card) card.style.width = '100%'
      container.style.zoom = String(zoom)
      var height = container.offsetHeight || 0
      var bounds = bubbleBounds(pet, area, height, zoom)
      var scale = bounds.zoom
      if (scale !== zoom) {
        container.style.zoom = String(scale)
        height = container.offsetHeight || 0
      }
      var width = Math.min(bounds.maxWidth, options.bubbleFixedWidth)
      if (options.bubbleAutoWidth) {
        var limit = Math.min(bounds.maxWidth, options.bubbleMaxWidth)
        container.style.width = 'max-content'
        container.style.minWidth = MIN_CARD_WIDTH + 'px'
        container.style.maxWidth = limit + 'px'
        width = container.offsetWidth
        if (previousCard === card && scale === previousZoom && width < previousWidth && previousWidth <= limit) {
          width = previousWidth
          container.style.minWidth = width + 'px'
          if (!timer) timer = clock.setTimeout(function () { reset(); reflow() }, 250)
        } else {
          reset()
        }
        previousCard = card
        previousWidth = width
        previousZoom = scale
      } else {
        reset()
        container.style.minWidth = ''
        container.style.maxWidth = ''
        container.style.width = width + 'px'
      }
      var center = pet.left + pet.width / 2
      var inset = (width / 2 + SIDE_GAP) * scale
      var allowedCenter = Math.max(area.left + inset, Math.min(center, area.right - inset))
      var top = bounds.below ? pet.bottom + PET_GAP * scale : pet.top - (height + PET_GAP) * scale
      var maxTop = area.bottom - Math.ceil((height + 0.5) * scale)
      container.style.left = (allowedCenter / scale - width / 2) + 'px'
      container.style.top = (Math.max(area.top, Math.min(top, maxTop)) / scale) + 'px'
      container.style.transformOrigin = bounds.below ? '50% 0%' : '50% 100%'
    }
    return { fit: fit, reset: reset }
  }

  function setStackEdge(stack, board) {
    stack.style.paddingBottom = board ? STACK_EDGE + 'px' : '0px'
    if (board) board.style.top = STACK_EDGE + 'px'
  }

  function clearBubbleTitleTimer(el) {
    if (el && el.titleTimer) {
      window.clearTimeout(el.titleTimer)
      el.titleTimer = 0
    }
  }

  function commitBubbleTitle(el, text, mood) {
    clearBubbleTitleTimer(el)
    el.titleMood = mood
    el.titleChangedAt = Date.now()
    el.pendingTitle = ''
    el.pendingMood = ''
    if (text !== el.lastText) {
      el.lastText = text
      el.title.textContent = text
    }
  }

  // 贴纸变了，或 WAITING / ERROR / SUCCESS / attention / 完成卡 / 占位卡，
  // 立即更新；否则等 BUBBLE_TITLE_MS 到期再刷出等待中的 pending。
  function applyBubbleTitle(el, entry, onDeferredTitle) {
    var text = entry.message || ''
    var mood = entry.mood || ''
    var state = entry.state || ''
    var immediate = !text
      || state === 'WAITING' || state === 'ERROR' || state === 'SUCCESS'
      || entry.attention === true
      || entry.completionNotification === true
      || entry.idlePlaceholder === true
    if (!el.titleChangedAt) {
      commitBubbleTitle(el, text, mood)
      return
    }
    var moodChanged = mood !== el.titleMood
    var elapsed = Date.now() - el.titleChangedAt
    if (immediate || moodChanged || elapsed >= BUBBLE_TITLE_MS) {
      commitBubbleTitle(el, text, mood)
      return
    }
    if (text === el.lastText) {
      el.pendingTitle = ''
      clearBubbleTitleTimer(el)
      return
    }
    el.pendingTitle = text
    el.pendingMood = mood
    if (!el.titleTimer) {
      el.titleTimer = window.setTimeout(function () {
        el.titleTimer = 0
        if (el.pendingTitle && el.pendingTitle !== el.lastText) {
          commitBubbleTitle(el, el.pendingTitle, el.pendingMood || el.titleMood)
          if (onDeferredTitle) onDeferredTitle()
        }
      }, Math.max(16, BUBBLE_TITLE_MS - elapsed))
    }
  }

  // 详情行归一化成单行文本：统一分隔点，display:flex 会让 text-overflow 失效，
  // 所以渲染时用 block。
  function detailShown(detail) {
    return String(detail || '').replace(/^\s*[·•]\s*/, '· ')
  }

  // 详情形如 `<项目> · 计划待审 · <摘要>`：提示里只取标记之后的摘要，
  // 避免项目名与「计划待审」在气泡提示里重复出现。
  function planSummaryOf(text) {
    var parts = String(text || '').split(/\s*·\s*/).filter(Boolean)
    var marker = parts.indexOf(PLAN_MARKER)
    return marker >= 0 ? parts.slice(marker + 1).join(' · ') : ''
  }

  function unreadCopy(project, failed) {
    return {
      phase: failed ? 'error' : 'unread',
      message: failed ? '任务遇到问题了，回来看看吧~' : '有未读的会话，回来看看吧~',
      detail: [project, failed ? '需要处理' : '未读消息'].filter(Boolean).join(' · '),
      mood: failed ? '04' : '03',
    }
  }

  function cardView(entry, derived) {
    derived = derived || {}
    return {
      detailShown: derived.detailShown || '',
      planSummary: derived.planSummary || '',
      approval: derived.approval === true,
      planReview: derived.planReview === true,
      ask: derived.ask === true,
      askSummary: derived.askSummary || '',
      current: derived.current === true,
      completed: derived.completed === true,
      attention: derived.attention === true,
      idlePlaceholder: entry.idlePlaceholder === true,
      phase: entry.phase,
      summaryCount: entry.summaryCount,
    }
  }

  function classNameOf(view, index) {
    return 'rm2-pet-bubble'
      + (index === 0 ? ' top' : '')
      + (view.attention ? ' attention' : '')
      + (view.completed ? ' completed' : '')
      + (view.idlePlaceholder ? ' idle-placeholder' : '')
      + (view.summaryCount ? ' summary-backboard' : '')
  }

  // 审批卡悬停用第二行全文（工作区 · preview）：气泡宽度会 CSS 省略，自绘
  // 浮层才能读到请求内容；原生 title 不随 zoom 缩放已废弃；操作说明在勾号
  // aria-label 里。title 置空避免与自绘浮层双重提示。
  function tipTextOf(view) {
    if (view.idlePlaceholder) return ''
    if (view.approval) return view.detailShown || ''
    // 卡片点击只会打开/切换会话，不会直接回答问题或批准计划——提示只说这个动作。
    // 已经在当前会话时连切换都没有，改成说明它就在这里。
    var where = view.current ? '（就在这儿呢~）' : '，点一下跳过去瞧瞧吧~'
    if (view.phase === 'computer-use') return '电脑操作需要你确认' + where
    if (view.phase === 'unread') return '会话有未读消息' + where
    if (view.planReview) {
      return (view.planSummary ? PLAN_MARKER + '：' + view.planSummary : PLAN_MARKER) + where
    }
    if (view.ask) {
      return (view.askSummary ? '问答游戏：「' + view.askSummary + '」' : '有场问答游戏等你呢') + where
    }
    if (view.completed) return '这一幕落幕啦~ 点一下验收成果吧，共犯'
    if (view.current) return '就在这儿呢，不用乱找啦~'
    if (view.attention) return '轮到你出场啦，共犯~ 点一下跳过去处理'
    return '点一下跳过去看热闹吧~'
  }

  function applyBackboardChrome(el, entry, index) {
    el.detail.style.display = 'none'
    el.action.style.display = 'none'
    el.stackCount.textContent = entry.summaryCount ? '+' + entry.summaryCount : ''
    el.node.className = 'rm2-pet-bubble' + (entry.summaryCount ? ' summary-backboard' : '')
    el.node.setAttribute('aria-disabled', 'false')
    el.node.style.cursor = 'pointer'
    el.node.title = ''
    el.node.dataset.rm2Tip = entry.backboardTip || ''
    el.node.style.zIndex = String(100 - index)
    el.node.style.order = String(index)
    el.node.style.width = '100%'
    el.node.style.opacity = String(Math.max(0.46, 0.82 - index * 0.1))
    el.node.style.display = 'block'
  }

  function applyCardChrome(el, entry, index, derived) {
    var view = cardView(entry, derived)
    el.stackCount.textContent = view.summaryCount ? '+' + view.summaryCount : ''
    el.node.className = classNameOf(view, index)
    el.node.setAttribute('aria-disabled', view.idlePlaceholder ? 'true' : 'false')
    // 光标策略：点击行为统一为整卡跳转后，工作卡同样可点，仅待机占位卡显示 default。
    el.node.style.cursor = view.idlePlaceholder ? 'default' : 'pointer'
    el.node.dataset.idlePlaceholder = view.idlePlaceholder ? 'true' : 'false'
    el.node.dataset.rm2Tip = tipTextOf(view)
    el.node.title = ''
    if (view.approval || view.planReview || (view.attention && !view.completed)) {
      var glyph = view.approval ? '✓' : (view.planReview || view.phase === 'ask') ? '?' : '!'
      if (el.action.textContent !== glyph) el.action.textContent = glyph
      el.action.setAttribute('aria-label', view.approval
        ? '允许一次，点击直接确认'
        : view.planReview ? '计划待审，点击打开审核' : '需要处理，点击跳转')
    } else if (el.action.firstChild !== el.brandImg) {
      el.action.textContent = ''
      el.action.appendChild(el.brandImg)
      el.action.setAttribute('aria-label', '蕾米埃尔桌宠')
    }
    el.node.style.zIndex = String(100 - index)
    el.node.style.order = String(index)
    el.node.style.opacity = index === 0 ? '1' : String(Math.max(0.46, 0.82 - index * 0.1))
    el.node.style.display = 'flex'
  }

  // normalizeIdleSec: 0 或 120 = 常驻（统一归 0）；5–115 = 秒数；非法值回落 60。
  // idleMsOf: 0 → 0（不收起），否则毫秒数。
  // bubbleNeedsEye: 快照里是否有需要用户看的活动（工作中/审批/提问/计划待审/完成）。
  var IDLE_DEFAULT_SEC = 60
  var IDLE_MAX_SEC = 120
  function normalizeIdleSec(sec) {
    var n = Number(sec)
    if (!isFinite(n) || n < 0 || n > IDLE_MAX_SEC) return IDLE_DEFAULT_SEC
    if (n <= 0 || n >= IDLE_MAX_SEC) return 0
    return Math.min(IDLE_MAX_SEC - 5, Math.max(5, n))
  }
  function idleMsOf(sec) {
    var n = normalizeIdleSec(sec)
    return n > 0 ? n * 1000 : 0
  }
  function bubbleNeedsEye(snapshot) {
    if (!snapshot) return false
    if (snapshot.state && snapshot.state !== 'IDLE') return true
    var sessions = snapshot.sessions || []
    for (var i = 0; i < sessions.length; i++) {
      var entry = sessions[i]
      if (!entry) continue
      if (entry.approval === true || entry.ask === true || entry.planReview === true
        || entry.attention === true || entry.completionNotification === true || entry.completed === true) return true
    }
    return false
  }

  function createBubbleIdle(clock, stack, single, onChange) {
    var collapsed = false
    var delay = 0
    var timer = null
    function visible() {
      return stack.style.display !== 'none' || single.style.display !== 'none'
    }
    function setCollapsed(next) {
      if (collapsed === next) return
      collapsed = next
      stack.classList.toggle('bubble-collapsed', next)
      single.classList.toggle('bubble-collapsed', next)
      onChange(next)
    }
    function cancel() {
      if (timer !== null) clock.clearTimeout(timer)
      timer = null
    }
    function arm() {
      if (!delay || collapsed || timer !== null) return
      timer = clock.setTimeout(function () {
        timer = null
        if (visible()) setCollapsed(true)
      }, delay)
    }
    function sync(snapshot, shown) {
      if (!shown) return cancel()
      var next = idleMsOf(snapshot.bubbleIdleSec)
      if (delay !== next) cancel()
      delay = next
      if (delay && !bubbleNeedsEye(snapshot)) return arm()
      cancel()
      setCollapsed(false)
    }
    function expand() {
      if (!collapsed || !visible()) return false
      setCollapsed(false)
      arm()
      return true
    }
    return { sync, expand, cancel, get collapsed() { return collapsed } }
  }

  global.__rm2BubbleTitle = {
    BUBBLE_TITLE_MS: BUBBLE_TITLE_MS,
    layoutDefaults: layoutDefaults,
    layoutConfig: layoutConfig,
    createBubbleLayout: createBubbleLayout,
    setStackEdge: setStackEdge,
    createBubbleIdle: createBubbleIdle,
    clearBubbleTitleTimer: clearBubbleTitleTimer,
    commitBubbleTitle: commitBubbleTitle,
    applyBubbleTitle: applyBubbleTitle,
    detailShown: detailShown,
    unreadCopy: unreadCopy,
    planSummaryOf: planSummaryOf,
    classNameOf: classNameOf,
    tipTextOf: tipTextOf,
    applyBackboardChrome: applyBackboardChrome,
    applyCardChrome: applyCardChrome,
  }
  if (typeof module === 'object' && module.exports && typeof window === 'undefined') {
    module.exports = global.__rm2BubbleTitle
  }
})(typeof window !== 'undefined' ? window : {})

// 桌面和网页共用。所有渲染入口读取同一份外观，输入不改写宿主快照。
;(function (global) {
  'use strict'

  const WRITE_TIMEOUT = 30000
  const SCALE_STEPS = 20 // 每格 5%，按整数格计算，避免连续累加产生误差

  // 官方表单只返回布尔值。HTTP 成功时读取写后实际配置，连接中断时结果未知。
  async function receipt(response) {
    if (typeof response === 'boolean') return response
    if (!response || response.status >= 500) return null
    if (!response.ok) return false
    return response.json().catch(() => true)
  }

  function hasVisual(snapshot) {
    return Number.isFinite(snapshot?.scale) && Number.isFinite(snapshot.opacity)
  }

  function create({ save, refresh }) {
    const clock = typeof window === 'undefined' ? globalThis : window
    const listeners = new Set()
    let host = {}           // 最近的宿主外观和版本
    let awaitingRead        // 保存后尚需读取核实的字段
    let active              // 正在写入的批次
    let pending = {}        // 下一批，每个字段只留最后一次输入
    let desktopMode = false
    let stamps = {}         // 与 pending 一一对应的输入时间
    let lastStamp = 0
    let debounce, disposed = false

    function getSnapshot(fallback = {}) {
      const { scale, opacity } = { ...host, ...awaitingRead, ...active?.patch, ...pending }
      return { scale: scale ?? fallback.scale ?? 1, opacity: opacity ?? fallback.opacity ?? 1 }
    }

    function notify(status) {
      for (const listener of listeners) listener(status)
    }

    function edit(field, value, delay = 200) {
      if (disposed) return
      pending[field] = value
      // 同机两个进程使用相同时间原点的微秒数。必须在输入时记录，
      // 不能在防抖结束或上一笔保存返回时才给旧值打上新的时间。
      const timer = clock.performance
      const now = timer?.timeOrigin ? timer.timeOrigin + timer.now() : Date.now()
      lastStamp = Math.max(lastStamp + 1, Math.round(now * 1000))
      stamps[field] = lastStamp
      clock.clearTimeout(debounce)
      debounce = clock.setTimeout(flush, delay)
      notify('preview')
    }

    function wheel(deltaY) {
      if (!deltaY) return
      const scale = getSnapshot().scale
      const steps = Math.round(scale * SCALE_STEPS) - Math.sign(deltaY)
      const next = Math.min(2, Math.max(0.5, steps / SCALE_STEPS))
      if (next !== scale) edit('scale', next)
    }

    function cancelPending() {
      clock.clearTimeout(debounce)
      debounce = undefined
      pending = {}
      stamps = {}
      notify('cancelled')
    }

    function reset() {
      clock.clearTimeout(debounce)
      clock.clearTimeout(active?.timer)
      active?.controller?.abort()
      debounce = active = awaitingRead = undefined
      desktopMode = false
      pending = {}
      stamps = {}
    }

    function updateHost({ bootId, visualRevision, scale, opacity }) {
      if (host.bootId === bootId && host.visualRevision != null && visualRevision <= host.visualRevision) return
      host = { bootId, visualRevision, scale, opacity }
    }

    // 读取开始时捕获批次。推送和写前发出的读取即使数值相同，也不能确认新批次。
    function beginRead() {
      const batch = awaitingRead
      return (snapshot, superseded) => receive(snapshot, batch, superseded)
    }

    function receive(snapshot, batch, superseded = false) {
      if (disposed || !hasVisual(snapshot) || snapshot.kind) return
      // 旧请求只合并同代带版本的外观。已经见过版本的客户端也不能被无版本的响应覆盖。
      const sameHost = snapshot.bootId === host.bootId
      if (!sameHost && (superseded || !snapshot.bootId)) return
      if ((superseded || (sameHost && host.visualRevision != null)) && !Number.isSafeInteger(snapshot.visualRevision)) return
      const previous = host
      const restarted = !sameHost && host.bootId
      if (restarted) reset()
      updateHost(snapshot)
      // 切换桌面模式不一定改变外观版本。
      if (!superseded && snapshot.desktopMode != null) desktopMode = snapshot.desktopMode
      const confirmed = batch && awaitingRead === batch
      if (confirmed) awaitingRead = undefined
      if (confirmed || restarted || host.scale !== previous.scale || host.opacity !== previous.opacity) {
        notify(superseded ? 'refresh' : 'snapshot')
      }
    }

    async function flush() {
      clock.clearTimeout(debounce)
      debounce = undefined
      if (disposed || active || !Object.keys(pending).length) return
      const controller = typeof AbortController === 'function' ? new AbortController() : null
      const job = active = { patch: pending, controller }
      const visualEdit = desktopMode && host.bootId ? { bootId: host.bootId, stamps } : undefined
      pending = {}
      stamps = {}
      job.timer = clock.setTimeout(() => {
        controller?.abort()
        finish(job, null)
      }, WRITE_TIMEOUT)
      let result
      try {
        result = await receipt(await save(job.patch, controller?.signal, visualEdit))
      } catch {
        result = null
      }
      finish(job, result)
    }

    function finish(job, result) {
      if (active !== job) return
      clock.clearTimeout(job.timer)
      active = undefined
      const stamped = hasVisual(result) && Number.isSafeInteger(result.visualRevision)
        && (!host.bootId || result.bootId === host.bootId)
      if (stamped) {
        updateHost(result)
        awaitingRead = undefined
      } else if (result !== false) {
        // 即使已有后续输入，也保留本次成功值供拒写回退。超时后同样等待读取，不自动重发。
        awaitingRead = { ...awaitingRead, ...job.patch }
      }
      if (stamped || Object.keys(job.patch).some(key => !(key in pending))) {
        notify(result === false ? 'failed' : result == null ? 'unknown' : 'saved')
      }
      // 连续保存只在最后主动读取一次。失败后由现有轮询继续核实。
      if (!Object.keys(pending).length) {
        if (!stamped) refresh()
      } else if (debounce === undefined) void flush()
    }

    function dispose() {
      disposed = true
      reset()
      listeners.clear()
    }

    return {
      edit, wheel, flush, cancelPending, getSnapshot, receive, beginRead, dispose,
      subscribe(listener) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    }
  }

  global.__rm2VisualSync = { create }
  if (typeof module === 'object' && module.exports && typeof window === 'undefined') {
    module.exports = global.__rm2VisualSync
  }
})(typeof window !== 'undefined' ? window : {})

/**
 * release 说明的 markdown 渲染器（设置页「关于」tab 与一键更新的更新卡共用）。
 *
 * GitHub release body 是 markdown，原先当纯文本 <pre> 展示，标题/列表/链接全糊成一行。
 * 这里实现一个够用的子集：标题、列表、代码块/行内代码、引用、分隔线、粗斜体、删除线、链接。
 *
 * 安全约定：先整体 HTML 转义再做 markdown 变换（转义后的 &lt; 等不会再被二次解释），
 * 链接目标只放行 http(s)/mailto，其余一律置为 '#'——release body 来自远端，不可信任。
 *
 * 文件用 .cjs：包是 "type":"module"，宿主 ESM 经 createRequire 才能拿到导出；
 * 网页端由 scripts/build-client.mjs 拼在 client.core.js 之前，经 window.__rm2Markdown 取用。
 * 纯函数，无需 DOM 桩即可单测（见 test/markdown.test.js）。
 */
;(function (global) {
  'use strict'

  function mdEscapeHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
  }
  function mdSafeUrl(url) {
    var u = String(url || '').trim()
    return /^(https?:\/\/|mailto:)/i.test(u) ? u.replace(/"/g, '%22') : '#'
  }
  function mdInline(text) {
    var s = mdEscapeHtml(text)
    s = s.replace(/`([^`]+)`/g, function (_, c) { return '<code>' + c + '</code>' })
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, function (_, t, u) {
      return '<a href="' + mdSafeUrl(u) + '" target="_blank" rel="noopener noreferrer">' + t + '</a>'
    })
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    s = s.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')
    s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>')
    return s
  }
  function renderMarkdown(src) {
    var lines = String(src || '').split(/\r?\n/)
    var html = []
    var inCode = false
    var listTag = null
    var para = []
    function flushPara() { if (para.length) { html.push('<p>' + para.join('<br>') + '</p>'); para = [] } }
    function closeList() { if (listTag) { html.push('</' + listTag + '>'); listTag = null } }
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i]
      if (/^\s*```/.test(line)) {
        if (inCode) { html.push('</code></pre>'); inCode = false }
        else { flushPara(); closeList(); html.push('<pre><code>'); inCode = true }
        continue
      }
      if (inCode) { html.push(mdEscapeHtml(line)); continue }
      var h = line.match(/^(#{1,6})\s+(.*)$/)
      if (h) { flushPara(); closeList(); var lv = h[1].length; html.push('<h' + lv + '>' + mdInline(h[2]) + '</h' + lv + '>'); continue }
      if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { flushPara(); closeList(); html.push('<hr>'); continue }
      var ul = line.match(/^\s*[-*+]\s+(.*)$/)
      var ol = line.match(/^\s*\d+[.)]\s+(.*)$/)
      if (ul || ol) {
        flushPara()
        var want = ul ? 'ul' : 'ol'
        if (listTag !== want) { closeList(); html.push('<' + want + '>'); listTag = want }
        html.push('<li>' + mdInline((ul || ol)[1]) + '</li>')
        continue
      }
      var q = line.match(/^\s*>\s?(.*)$/)
      if (q) { flushPara(); closeList(); html.push('<blockquote>' + mdInline(q[1]) + '</blockquote>'); continue }
      if (!line.trim()) { flushPara(); closeList(); continue }
      para.push(mdInline(line))
    }
    if (inCode) html.push('</code></pre>')
    flushPara(); closeList()
    return html.join('')
  }

  global.__rm2Markdown = {
    mdEscapeHtml: mdEscapeHtml,
    mdSafeUrl: mdSafeUrl,
    mdInline: mdInline,
    renderMarkdown: renderMarkdown,
  }
  // 浏览器 script / 构建拼接里存在 window，不得写 module.exports，否则会盖掉
  // client bundle 的 module.exports。Node require 无 window，可当 CJS 导出。
  if (typeof module === 'object' && module.exports && typeof window === 'undefined') {
    module.exports = global.__rm2Markdown
  }
})(typeof window !== 'undefined' ? window : globalThis)

/**
 * dsh-pet-remielle client core.
 *
 * This file is the body of the browser plugin: the build script wraps it in
 * the web shell's module loader (`window.__ModuleLoader__.load`). Do not add
 * top-level imports here.
 *
 * Three responsibilities:
 *  1. 设置页与插件详情页共用的 React 配置组件：宠物注册表及所有
 *     持久化外观/行为设置，同时提供 `settings.section` 和
 *     `plugins.bundle.config` 两个入口。
 *  2. The floating sticker pet itself (plain DOM) — instead of scraping the
 *     page DOM for work state, it polls the host state endpoint, which is
 *     driven by real session events through the PetReducer. Sticker GIFs are
 *     served by the host at
 *     /plugins/dsh-pet-remielle/assets/<petId>/<mood>.gif;
 *     scale/opacity/locked/enabled/petId ride along on the snapshot.
 *  3. The update overlay and shared browser helpers used by the pet view.
 */

var CONFIG_ENDPOINT = '/plugins/dsh-pet-remielle/config'
var VISUAL_ORDER_ENDPOINT = '/plugins/dsh-pet-remielle/visual-order'
var STATE_ENDPOINT = '/plugins/dsh-pet-remielle/state'
var COMPLETION_ACK_ENDPOINT = '/plugins/dsh-pet-remielle/completion/ack'
var SESSION_CURRENT_ENDPOINT = '/plugins/dsh-pet-remielle/session/current'
var SESSION_WINDOW_ENDPOINT = '/plugins/dsh-pet-remielle/session/window'
var THEME_ENDPOINT = '/plugins/dsh-pet-remielle/theme'
// 主题上报心跳：宿主侧对上报值有 10 分钟 TTL（index.js 的 HOST_THEME_TTL_MS），
// 5 分钟续一次，留一半余量。
var HOST_THEME_HEARTBEAT_MS = 5 * 60 * 1000
var PETS_ENDPOINT = '/plugins/dsh-pet-remielle/pets'
var ASSETS_PREFIX = '/plugins/dsh-pet-remielle/assets'
var DESKTOP_ENDPOINT = '/plugins/dsh-pet-remielle/desktop'
var CHECK_ENDPOINT = '/plugins/dsh-pet-remielle/check'
var UPDATE_ENDPOINT = '/plugins/dsh-pet-remielle/update'
var PROGRESS_ENDPOINT = '/plugins/dsh-pet-remielle/update-progress'
var INFO_ENDPOINT = '/plugins/dsh-pet-remielle/info'
var RUNTIME_ENDPOINT = '/plugins/dsh-pet-remielle/runtime'
var DEFAULT_PET_ID = 'remielle'

// `require` is provided by the module-loader factory wrapper.
var React = require('react')
var primitives
try { primitives = require('@deepseek-ai/dsh-client-ui-primitives/client') } catch (e) { /* 精简宿主 */ }

var MOODS = {
  '01': '绘制中',
  '02': '摸鱼中',
  '03': '得意中',
  '04': '思考中',
  '05': '等待中',
  '06': '待机中',
}

var MOOD_ORDER = ['01', '02', '03', '04', '05', '06']

var STREAM_ENDPOINT = '/plugins/dsh-pet-remielle/stream'
var POLL_MS = 800
var STABLE_POLL_MS = 3000

// Gateway-prefix detection (fnOS / TRIM app-center style mounting).
// When the dsh web is served under a path prefix (e.g. /app/<appId>/ via the
// NAS webui), the host rewrites static HTML src/href and intercepts
// fetch/EventSource/script-src, but runtime DOM assignments like
// img.src = '/plugins/...' are NOT rewritten and would 404 at the NAS root.
// Detect the prefix from this bundle's own <script> load URL (the bridge
// rewrites it when mounted), falling back to the page path; '' when served
// directly (127.0.0.1:3080).
var RM_GATEWAY_PREFIX = (function () {
  try {
    var scripts = document.querySelectorAll('script[src*="dsh-pet-remielle"]')
    for (var i = 0; i < scripts.length; i++) {
      var s = scripts[i].src || ''
      var idx = s.indexOf('/plugins/dsh-pet-remielle/')
      if (idx > 0) return s.slice(0, idx)
    }
    var m = (location.pathname || '').match(/^\/app\/[^/]+/)
    if (m) return m[0]
  } catch (e) { /* non-browser context */ }
  return ''
})()
function withPrefix(p) { return RM_GATEWAY_PREFIX + p }

var CSS = [
  // Right-click menu — pink palette, matching the status bubble on both the
  // in-page pet and the desktop window (hardcoded, not DSW vars).
  // 宽度定死 240px（原先靠内容撑开，状态行一长菜单就跟着变宽）。行内间距收窄，
  // 滑块行改成「名称列 flex:1 + 定宽滑块 + 定宽百分比」：名称列吃掉余量后，
  // 滑块与百分比被推到行尾，「角色大小」「透明度」两行的滑块左右边缘严格对齐
  // （旧写法两行名称字数不同，space-between 把滑块放在了不同位置）。
  '.rm2-pet-menu{position:fixed;z-index:2147483000;box-sizing:border-box;width:240px;background:#fff0f5;border:1px solid rgba(240,120,160,.45);border-radius:10px;corner-shape:round!important;box-shadow:0 8px 24px rgba(190,70,110,.22);padding:6px;font-family:system-ui,sans-serif;font-size:13px;color:#8a2f52;display:none;user-select:none;}',
  '.rm2-pet-menu-controls{width:min(232px,calc(100vw - 32px));font-size:13px;line-height:20px;user-select:none;}',
  'button.rm2-pet-menu-item{background:transparent;border:0;color:inherit;font:inherit;text-align:start;width:100%;box-sizing:border-box;}',
  '.rm2-pet-menu-item{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:7px 9px;border-radius:7px;corner-shape:round!important;cursor:pointer;white-space:nowrap;}',
  '.rm2-pet-menu-item>span:first-child{flex:1 1 auto;}',
  '.rm2-pet-menu-item:hover{background:rgba(240,120,160,.14);}',
  '.rm2-pet-menu-item .mute{color:#c2607f;font-size:12px;}',
  // line-height:1 不是装饰：勾选符「✓」(U+2713) 在本机走字体回退，字形盒高 19px
  // 而标签只有 16px，line-height:normal 下行框被撑到 33px（未勾选行 30px），
  // 于是「勾上 / 取消」会让整行抖 3px。压掉 tick 自己的行高贡献即可，
  // 实测 tick 盒 19→13px、行高恒为 30px，勾的视觉位置不变（中心偏移 0）。
  // 桌面端 .menu-item .tick 同款（两端必须同步）。
  '.rm2-pet-menu-item .tick{color:#b03a60;font-weight:600;line-height:1;}',
  '.rm2-pet-menu-status{opacity:.85;cursor:default;}',
  '.rm2-pet-menu-status>span:first-child{min-width:0;overflow:hidden;text-overflow:ellipsis;}',
  '.rm2-pet-menu-slider{flex:none;width:92px;margin:0 2px;accent-color:#e8508a;}',
  '.rm2-pet-menu-pct{flex:none;min-width:36px;text-align:right;font-size:12px;}',
  '.rm2-pet-menu-sep{height:1px;background:rgba(240,120,160,.25);margin:5px 6px;}',
  '.rm2-pet-bubble{position:absolute;box-sizing:border-box;flex-direction:column;justify-content:center;min-width:0;padding:10px 27px 10px 40px;border-radius:29px;corner-shape:round!important;background:#fff0f5;border:1px solid rgba(240,120,160,.45);box-shadow:0 11px 32px rgba(190,70,110,.22);font-size:16px;line-height:1.45;text-align:left;pointer-events:none;white-space:nowrap;text-overflow:ellipsis;cursor:default;}',
  '.rm2-pet-bubble-title{font-weight:600;color:#b03a60;}',
  '.rm2-pet-bubble-detail{color:#c2607f;margin-top:3px;font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%;}',
  // 自绘悬停提示浮层：原生 title 不吃 setZoomFactor，高缩放屏（如 200%）上文字过小。
  '.rm2-pet-tip{position:fixed;z-index:2147483400;box-sizing:border-box;max-width:min(420px,calc(100vw - 48px));padding:8px 12px;border-radius:10px;corner-shape:round!important;background:#fff0f5;border:1px solid rgba(240,120,160,.45);box-shadow:0 8px 24px rgba(190,70,110,.22);font-family:system-ui,sans-serif;font-size:13px;line-height:1.5;color:#8a2f52;white-space:pre-wrap;word-break:break-all;display:none;pointer-events:none;}',
  'body[data-ds-dark-theme] .rm2-pet-tip{background:rgba(72,20,42,.96);border-color:rgba(255,150,185,.42);color:#ffd6e4;}',
  // 气泡翻页圆点
  '.rm2-bubble-dots{position:absolute;left:13px;top:50%;transform:translateY(-50%);display:flex;align-items:center;justify-content:center;z-index:120;}',
  '.rm2-bubble-dot{width:13px;height:13px;border-radius:50%;corner-shape:round!important;background:#e8508a;cursor:pointer;box-shadow:0 0 0 3px rgba(255,255,255,.65);transition:transform .18s,background .18s;}',
  '.rm2-bubble-dot:hover{transform:scale(1.25);}',
  '.rm2-pet-bubble::after{content:\"\";position:absolute;top:100%;left:50%;transform:translateX(-50%);corner-shape:round!important;border:8px solid transparent;border-top-color:rgba(240,120,160,.45);}',
  'body[data-ds-dark-theme] .rm2-pet-bubble{background:rgba(72,20,42,.96);border-color:rgba(255,150,185,.42);color:#ffd6e4;}',
  'body[data-ds-dark-theme] .rm2-pet-bubble-title{color:#ffd6e4;}',
  'body[data-ds-dark-theme] .rm2-pet-bubble-detail{color:#f0a8c0;}',
  'body[data-ds-dark-theme] .rm2-pet-bubble::after{border-top-color:rgba(255,150,185,.42);}',
  // Progress bar inside confirmation dialog
  '.rm2-pet-dl-text{color:#b03a60;font-weight:600;font-size:12px;font-family:system-ui,sans-serif;}',
  '.rm2-pet-dl-bar{width:100%;height:4px;border-radius:2px;background:rgba(240,120,160,.2);overflow:hidden;}',
  '.rm2-pet-dl-bar-fill{height:100%;width:0%;border-radius:2px;background:#b03a60;transition:width .3s;}',
  'body[data-ds-dark-theme] .rm2-pet-dl-text{color:#ffd6e4;}',
  'body[data-ds-dark-theme] .rm2-pet-dl-bar{background:rgba(255,150,185,.2);}',
  'body[data-ds-dark-theme] .rm2-pet-dl-bar-fill{background:#ffd6e4;}',
  // Confirmation dialog — modal overlay matching dsh style
  '.rm2-pet-confirm-overlay{position:fixed;inset:0;z-index:2147483200;display:none;align-items:center;justify-content:center;background:rgba(0,0,0,.35);}',
  '.rm2-pet-confirm{width:min(380px,90vw);background:var(--dsw-alias-bg-overlay,#f8faff);border:1px solid var(--dsw-alias-border-l2,rgba(71,91,145,.3));border-radius:14px;corner-shape:round!important;box-shadow:0 20px 56px rgba(15,30,72,.34);padding:24px;font-family:system-ui,sans-serif;color:var(--dsw-alias-label-primary,#172347);}',
  '.rm2-pet-confirm-title{font-size:15px;font-weight:600;margin-bottom:8px;color:#b03a60;}',
  '.rm2-pet-confirm-body{font-size:13px;line-height:1.55;color:var(--dsw-alias-label-secondary,#6f7c99);margin-bottom:20px;}',
  '.rm2-pet-confirm-body b{color:#b03a60;}',
  '.rm2-pet-confirm-actions{display:flex;justify-content:flex-end;gap:10px;margin-top:16px;}',
  '.rm2-pet-confirm-btn{padding:7px 18px;border-radius:8px;corner-shape:round!important;border:1px solid rgba(240,120,160,.3);background:transparent;color:#8a2f52;font-size:13px;cursor:pointer;font-family:inherit;transition:background .15s;}',
  '.rm2-pet-confirm-btn:hover{background:rgba(240,120,160,.12);}',
  '.rm2-pet-confirm-btn.primary{background:#b03a60;color:#fff;border-color:#b03a60;}',
  '.rm2-pet-confirm-btn.primary:hover{background:#9a2e54;}',
  'body[data-ds-dark-theme] .rm2-pet-confirm{background:rgba(13,25,59,.98);border-color:rgba(151,169,216,.34);color:#e7ecf7;}',
  'body[data-ds-dark-theme] .rm2-pet-confirm-title{color:#ffd6e4;}',
  'body[data-ds-dark-theme] .rm2-pet-confirm-body{color:#96a6c9;}',
  'body[data-ds-dark-theme] .rm2-pet-confirm-body b{color:#ffd6e4;}',
  'body[data-ds-dark-theme] .rm2-pet-confirm-btn{color:#c2a0b8;border-color:rgba(255,150,185,.3);}',
  'body[data-ds-dark-theme] .rm2-pet-confirm-btn:hover{background:rgba(255,150,185,.15);}',
  'body[data-ds-dark-theme] .rm2-pet-confirm-btn.primary{background:#b03a60;color:#fff;}',
  'body[data-ds-dark-theme] .rm2-pet-menu{background:rgba(72,20,42,.96);border-color:rgba(255,150,185,.42);color:#ffd6e4;}',
  'body[data-ds-dark-theme] .rm2-pet-menu-item .mute{color:#f0a8c0;}',
  'body[data-ds-dark-theme] .rm2-pet-menu-item .tick{color:#ffb3c9;}',
  'body[data-ds-dark-theme] .rm2-pet-menu-item:hover{background:rgba(255,150,185,.16);}',
  // DSH 官方 Switch 几何与主题令牌：轨道和滑块跟随宿主主题
  '.rm2-pet-switch{box-sizing:border-box;position:relative;flex:0 0 auto;width:36px;height:20px;padding:2px;border:0;border-radius:999px;corner-shape:round;background:var(--dsw-alias-border-l3,rgba(0,0,0,.2));cursor:pointer;transition:background-color .12s ease;}',
  '.rm2-pet-switch[aria-checked="true"]{background:var(--dsw-alias-brand-primary,#526aa8);}',
  '.rm2-pet-switch::after{content:"";display:block;position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;corner-shape:round;background:var(--dsw-alias-label-primary-foreground,#fff);box-shadow:0 1px 2px rgba(20,20,19,.18);transition:transform 120ms ease;}',
  '.rm2-pet-switch[aria-checked="false"]::after{background:var(--dsw-alias-switch-thumb,var(--dsw-alias-label-primary,#172347));}',
  '.rm2-pet-switch[aria-checked="true"]::after{transform:translateX(16px);}',
  '.rm2-pet-switch:disabled{cursor:default;opacity:.5;}',
  '.rm2-pet-switch:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px;}',
  // Settings section spacing
  '.rm2-pet-settings-field{display:flex;justify-content:space-between;align-items:center;gap:20px;padding:10px 0;border-bottom:1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.06));}',
  '.rm2-pet-settings-field:last-child{border-bottom:none;}',
  '.rm2-pet-tabs [role=tab]{padding-inline:2px;min-width:0;font-size:13px;}',
  '.rm2-pet-settings-slider{accent-color:var(--dsw-alias-brand-primary,#526aa8);}',
  '[data-testid="dsh-pet-remielle-settings"]:hover{border-color:var(--dsw-alias-label-dimmed);}',
  // 插件配置页按钮/输入框 — 只用 DSH 原生 --dsw-alias-* 变量，浅/深色由宿主变量自动切换，
  // 不再手写 body[data-ds-dark-theme] 覆盖（此前用的 --border-color/--danger-color
  // 是不存在的变量，永远落浅色 fallback，深色下边框是浅灰）。
  '.rm2-pet-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:4px 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,#d8d8d8);background:var(--dsw-alias-bg-layer-2,transparent);color:var(--dsw-alias-label-primary,inherit);font-family:inherit;font-size:12px;line-height:20px;white-space:nowrap;cursor:pointer;transition:background .15s,border-color .15s;}',
  '.rm2-pet-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05));}',
  '.rm2-pet-btn:disabled{opacity:.45;cursor:default;}',
  '.rm2-pet-btn-primary{border-color:transparent;background:var(--dsw-alias-brand-primary,#526aa8);color:var(--dsw-alias-bg-layer-1,#fff);}',
  // 主按钮文字色不用 --dsw-alias-brand-primary-invert：实测它浅色主题下与
  // brand-primary 同值（都是 #0f1115 近黑）→ 黑底黑字。DSH 浅色的强调色是
  // 近黑、深色是近白，bg-layer-1（浅 #fff / 深 #232324）与之天然互反。
  // 主按钮 hover 必须显式写回主色背景：.rm2-pet-btn-primary 元素同时挂 .rm2-pet-btn，
  // 上面那条 .rm2-pet-btn:hover（特异度 0,3,0）会压过 .rm2-pet-btn-primary（0,1,0），
  // 把主按钮悬浮底色换成浅灰 interactive-bg-hover → 白字浅底撞色。
  // 这里同特异度 + 靠后声明取胜，悬浮只做 opacity 减淡、底色不变。
  '.rm2-pet-btn-primary:hover:not(:disabled){background:var(--dsw-alias-brand-primary,#526aa8);opacity:.85;}',
  '.rm2-pet-input{box-sizing:border-box;padding:4px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,#d8d8d8);background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-primary,inherit);font-family:inherit;font-size:12px;line-height:20px;}',
  '.rm2-pet-input::placeholder{color:var(--dsw-alias-label-quaternary,#9aa5bd);}',
  '.rm2-pet-input:focus{outline:none;border-color:var(--dsw-alias-brand-primary,#526aa8);}',
  '.rm2-pet-input:disabled{opacity:.45;}',
  // markdown 渲染区（更新卡 + 插件配置页关于 tab 的 release 说明）。容器底色由使用处
  // 内联给定；这里只排内部元素。半透明白/黑叠色两主题通用，深色只需微调代码底色。
  '.rm2-md h1,.rm2-md h2,.rm2-md h3,.rm2-md h4,.rm2-md h5,.rm2-md h6{margin:10px 0 4px;line-height:1.4;}',
  '.rm2-md h1{font-size:1.25em;}.rm2-md h2{font-size:1.15em;}.rm2-md h3{font-size:1.08em;}.rm2-md h4,.rm2-md h5,.rm2-md h6{font-size:1em;}',
  '.rm2-md p{margin:6px 0;}',
  '.rm2-md ul,.rm2-md ol{margin:6px 0;padding-left:20px;}',
  '.rm2-md li{margin:2px 0;}',
  '.rm2-md code{font-family:ui-monospace,Consolas,monospace;font-size:.95em;background:rgba(103,126,183,.14);border-radius:4px;padding:1px 4px;}',
  '.rm2-md pre{margin:6px 0;padding:8px 10px;overflow:auto;background:rgba(103,126,183,.12);border-radius:6px;}',
  '.rm2-md pre code{background:transparent;padding:0;}',
  '.rm2-md a{color:var(--dsw-alias-brand-primary,#526aa8);}',
  '.rm2-md blockquote{margin:6px 0;padding:2px 10px;border-left:3px solid var(--dsw-alias-border-l2,#d8d8d8);color:var(--dsw-alias-label-secondary,#6f7c99);}',
  '.rm2-md hr{border:none;border-top:1px solid var(--dsw-alias-border-l2,#d8d8d8);margin:10px 0;}',
  '.rm2-md>:first-child{margin-top:0;}',
  '.rm2-md>:last-child{margin-bottom:0;}',
  'body[data-ds-dark-theme] .rm2-md code{background:rgba(255,255,255,.1);}',
  'body[data-ds-dark-theme] .rm2-md pre{background:rgba(255,255,255,.07);}',
  'body[data-ds-dark-theme] .rm2-pet-menu-sep{background:rgba(255,150,185,.25);}',
  // 堆叠会话卡（状态页）
  '.rm2-pet-bubbles{position:absolute;display:flex;flex-direction:column;align-items:center;pointer-events:none;cursor:default;}',
  // 空闲收起：气泡缩向宠物头部并淡出（transform-origin 在底边中点，即宠物头顶一侧），
  // 单击宠物再展开；展开/收起都走同一条 transition，收起后保持 DOM 以便就地展开。
  '.rm2-pet-bubbles,.rm2-bubble-balance{transition:transform .28s ease,opacity .28s ease;}',
  '.rm2-pet-bubbles.bubble-collapsed,.rm2-bubble-balance.bubble-collapsed{transform:scale(.12);opacity:0;pointer-events:none!important;}',
  '.rm2-pet-bubbles.bubble-collapsed .rm2-pet-bubble{pointer-events:none;}',
  '.rm2-pet-bubbles .rm2-pet-bubble{position:relative;overflow:hidden;transition:opacity .18s ease;}',
  '.rm2-pet-bubbles .rm2-pet-bubble.summary-backboard{position:absolute;left:0;bottom:0;padding:0;}',
  '.rm2-pet-bubbles .rm2-pet-bubble::after{display:none;}',
  '.rm2-pet-bubbles .rm2-pet-bubble{pointer-events:auto;cursor:pointer;}',
  '.rm2-pet-bubble-header{display:flex;align-items:center;min-width:0;min-height:29px;}',
  '.rm2-pet-bubble-title{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.35;}',
  '.rm2-pet-bubble-action{display:inline-flex;flex:none;order:2;align-items:center;justify-content:center;width:29px;height:29px;margin-left:11px;margin-right:0;border-radius:50%;corner-shape:round!important;background:#e8508a;color:#fff;font-size:20px;font-weight:700;line-height:1;}',
  '.rm2-pet-bubble-action img{width:20px;height:20px;display:block;filter:brightness(0) saturate(100%) invert(1);}',
  '.rm2-pet-bubble-completion{display:none;flex:none;width:16px;height:16px;margin-right:13px;border-radius:50%;corner-shape:round!important;background:#35c979;box-shadow:0 0 0 4px rgba(53,201,121,.18);}',
  '.rm2-pet-bubble.completed .rm2-pet-bubble-completion{display:inline-flex;}',
  // 背板右下角只露出底部 11px，且卡片 overflow:hidden + 29px 圆角：原来 right:16/bottom:0
  // 正好落在圆弧外，数字底边被裁。右移到圆角起点之外（right:32）并留 10px 行高，
  // 保证整块落在可见直边里。
  '.rm2-pet-bubble-stack-count{display:none;position:absolute;right:32px;bottom:0;height:10px;align-items:center;color:#f0a8c0;font-size:9px;font-weight:700;line-height:10px;}',
  '.rm2-pet-bubble.summary-backboard .rm2-pet-bubble-stack-count{display:flex;}',
  '.rm2-pet-bubbles .rm2-pet-bubble:not(.top) .rm2-pet-bubble-title,.rm2-pet-bubbles .rm2-pet-bubble:not(.top) .rm2-pet-bubble-detail,.rm2-pet-bubbles .rm2-pet-bubble:not(.top) .rm2-pet-bubble-action,.rm2-pet-bubbles .rm2-pet-bubble:not(.top) .rm2-pet-bubble-completion{visibility:hidden;}',
  '.rm2-pet-bubble.top{border-color:#b03a60;box-shadow:0 8px 24px rgba(190,70,110,.22);}',
  '.rm2-pet-bubble.attention{border-color:#e8508a;animation:rm2-pet-attention 1.6s ease-in-out infinite;}',
  '@keyframes rm2-pet-attention{0%,100%{box-shadow:0 0 0 0 rgba(232,80,138,.35);}50%{box-shadow:0 0 0 6px rgba(232,80,138,0);}}',
  'body[data-ds-dark-theme] .rm2-pet-bubble.top{border-color:#ffb3c9;}',
  'body[data-ds-dark-theme] .rm2-pet-bubble.attention{border-color:#ff6fa8;}',
  '.rm2-bubble-balance .rm2-pet-bubble-title{line-height:29px;font-variant-numeric:tabular-nums;}',
  '.rm2-bubble-balance .rm2-pet-bubble-detail:empty{display:none;}',
  '.rm2-bubble-balance::after{display:none;}',
].join('\n')

function mk(tag, style, text) {
  var n = document.createElement(tag)
  if (style) n.style.cssText = style
  if (text !== undefined) n.textContent = text
  return n
}

/** Sticker URL for one pet + mood, served by the host (gateway-prefix aware). */
function gifUrl(petId, mood) {
  return withPrefix(ASSETS_PREFIX) + '/' + encodeURIComponent(petId) + '/' + mood + '.gif'
}

/** Quick semver-ish compare (strips leading v, numeric dot segments). */
function semverGt(a, b) {
  const pa = (a || '').replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0)
  const pb = (b || '').replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0
    const y = pb[i] || 0
    if (x !== y) return x > y
  }
  return false
}

// ---- self-update UI (proactive bubble + release card) ----
// 模块可能随插件重载被重新求值：更新气泡/卡片与它们的 document 监听
// 用 window 级单例守卫，避免重复挂载时往 body 堆叠游离节点和监听器。
var latestInfo = null
if (!window.__rm2UpdateUi) {
  var updBubbleEl = mk('button', 'display:none;position:fixed;right:20px;bottom:42px;z-index:2147483300;align-items:center;gap:6px;padding:7px 14px;border-radius:999px;border:1px solid var(--dsw-alias-brand-primary,#526aa8);background:var(--dsw-alias-bg-layer-2,#fff);color:var(--dsw-alias-brand-primary,#526aa8);cursor:pointer;font-size:13px;font-family:system-ui,sans-serif;', '🆕 有新版本')
  updBubbleEl.title = '查看更新'
  updBubbleEl.addEventListener('click', function () { window.__rm2UpdateUi.open() })
  var updCardEl = mk('div', 'display:none;position:fixed;z-index:2147483301;top:50%;left:50%;transform:translate(-50%,-50%);width:min(460px,92vw);max-height:82vh;overflow:auto;background:var(--dsw-alias-bg-layer-2,#fff);border:1px solid var(--dsw-alias-border-l2,#d8d8d8);border-radius:12px;padding:18px;font-size:13px;color:var(--dsw-alias-label-primary,#172347);font-family:system-ui,sans-serif;box-shadow:var(--dsw-shadow-lv3,0 24px 64px rgba(15,30,72,.28));')
  var appendUpdateUi = function () {
    document.body.appendChild(updBubbleEl)
    document.body.appendChild(updCardEl)
  }
  if (document.body) appendUpdateUi()
  else window.addEventListener('DOMContentLoaded', appendUpdateUi)
  document.addEventListener('pointerdown', function (e) {
    // 更新进行中不允许点外部关闭（只能点 ✕），避免误关后丢失更新状态展示
    if (window.__rm2UpdateUi.running()) return
    if (updCardEl.style.display === 'block' && !updCardEl.contains(e.target)) updCardEl.style.display = 'none'
  }, true)
  window.__rm2UpdateUi = { bubble: updBubbleEl, card: updCardEl }
}
var updBubble = window.__rm2UpdateUi.bubble
var updCard = window.__rm2UpdateUi.card
window.__rm2UpdateUi.open = openUpdateCard
window.__rm2UpdateUi.running = function () { return updateState?.phase === 'running' }
// 更新流程状态：null=空闲；running=请求进行中（禁止点外关闭）；done=成功待重启
var updateState = null
var lastUpdateError = ''
var updatePollTimer = 0
var updateStepOff
function closeUpdateCard() { updCard.style.display = 'none' }
function setLatestUpdate(info, isNew) {
  if (updateState?.phase === 'running') return
  updateState = null
  lastUpdateError = ''
  latestInfo = info
  if (isNew) updBubble.style.display = 'inline-flex'
  else updBubble.style.display = 'none'
}
function officialUpdateBusy() {
  try { return clientService(pluginCtx, 'pluginChanges')?.bundle(RM_PLUGIN_PACKAGE)?.getSnapshot() === true }
  catch (e) { return false }
}
function openOfficialBundle() {
  var navigation = clientService(pluginCtx, 'pluginNavigation')
  if (navigation?.openBundle) {
    closeUpdateCard()
    navigation.openBundle(RM_PLUGIN_PACKAGE)
  }
}
// ---- markdown 渲染（release 说明）----
// 已抽到 src/markdown.cjs：纯函数，网页端由 build-client.mjs 拼在本文件之前，
// 单测直接 require 该模块（test/markdown.test.js），不再按标记切片求值。
var __md = window.__rm2Markdown
if (!__md) throw new Error('__rm2Markdown is missing: build-client.mjs markdown prepend was broken')
const renderMarkdown = __md.renderMarkdown

function baseUpdateNotes() {
  if (latestInfo.needsCleanReinstall) {
    return '版本低于 0.3.0，包名已变更，无法自动更新。\n请先彻底卸载旧版本，再重新安装 dsh-pet-remielle。'
  }
  return latestInfo.notes || '(无更新说明)'
}
function renderUpdateCard() {
  if (!latestInfo) return
  updCard.textContent = ''
  var phase = updateState && updateState.phase
  var titleText = phase === 'done' ? '更新成功' : phase === 'running' ? '正在更新' : '发现新版本'
  var heading = mk('div', 'display:flex;justify-content:space-between;align-items:center;gap:12px;')
  var title = mk('strong', 'font-size:15px;', titleText)
  // ✕ 始终可关；更新中仅它可关（点外部无效）
  var closeX = mk('button', 'border:none;background:transparent;cursor:pointer;font-size:16px;color:var(--dsw-alias-label-tertiary,#6f7c99);', '✕')
  closeX.addEventListener('click', closeUpdateCard)
  heading.appendChild(title)
  heading.appendChild(closeX)
  updCard.appendChild(heading)
  var versions = mk('div', 'display:flex;align-items:center;gap:10px;margin:14px 0 4px;font-weight:600;')
  versions.appendChild(mk('span', 'text-decoration:line-through;color:var(--dsw-alias-label-tertiary,#6f7c99);', latestInfo.from || (typeof RM_PLUGIN_VERSION !== 'undefined' ? RM_PLUGIN_VERSION : '?')))
  versions.appendChild(mk('span', 'color:var(--dsw-alias-label-tertiary,#6f7c99);', '→'))
  versions.appendChild(mk('span', 'color:var(--dsw-alias-brand-primary,#526aa8);', latestInfo.latest))
  updCard.appendChild(versions)
  // release 说明是 markdown（GitHub release body），渲染成排版而非纯文本；
  // 更新输出 / 失败原因是进程日志，保持等宽 <pre> 原样。
  var notesBox = mk('div', 'margin:8px 0 0;max-height:180px;overflow:auto;background:rgba(103,126,183,.07);border:1px solid var(--dsw-alias-border-l1,rgba(71,91,145,.18));border-radius:8px;padding:10px 12px;font-size:12px;line-height:1.55;')
  notesBox.className = 'rm2-md'
  notesBox.innerHTML = renderMarkdown(baseUpdateNotes())
  updCard.appendChild(notesBox)
  if (phase === 'done') {
    updCard.appendChild(mk('pre', 'white-space:pre-wrap;margin:8px 0 0;max-height:120px;overflow:auto;background:rgba(103,126,183,.07);border:1px solid var(--dsw-alias-border-l1,rgba(71,91,145,.18));border-radius:8px;padding:10px 12px;font-size:12px;line-height:1.55;', '──── 更新输出 ────\n' + (updateState.output || '(无输出)')))
  } else if (lastUpdateError) {
    // 失败输出可能是一整段 pnpm 日志，必须限高滚动，否则卡片被拉到离谱长
    updCard.appendChild(mk('pre', 'white-space:pre-wrap;margin:8px 0 0;max-height:120px;overflow:auto;background:rgba(103,126,183,.07);border:1px solid var(--dsw-alias-border-l1,rgba(71,91,145,.18));border-radius:8px;padding:10px 12px;font-size:12px;line-height:1.55;', '❌ 上次更新失败：' + friendlyUpdateError(lastUpdateError)))
  }
  // 更新进行中：实时展示宿主转发的子进程输出尾部（看门狗每 1s 轮询刷新）
  var prog = phase === 'running' ? (updateState.progress || null) : null
  if (prog && prog.outputTail) {
    var progPre = mk('pre', 'white-space:pre-wrap;margin:8px 0 0;max-height:120px;overflow:auto;background:rgba(103,126,183,.07);border:1px solid var(--dsw-alias-border-l1,rgba(71,91,145,.18));border-radius:8px;padding:10px 12px;font-size:12px;line-height:1.55;', '──── 实时输出（自动刷新） ────\n' + prog.outputTail)
    progPre.className = 'rm2-upd-progress'
    updCard.appendChild(progPre)
    progPre.scrollTop = progPre.scrollHeight
  }
  var actions = mk('div', 'display:flex;justify-content:flex-end;align-items:center;gap:8px;margin-top:14px;min-height:32px;')
  // 手动更新入口**常驻**（所有状态可见，放在左侧）：一键更新一旦失败/超时，
  // 不用等下一轮提示就能直接改走手动路径；原先独立的 GitHub 入口与本按钮
  // 同跳发布页，已合并。needsCleanReinstall 有专属的「查看升级说明」，不重复。
  if (!latestInfo.needsCleanReinstall) {
    var manualBtn = mk('button', 'padding:6px 14px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,#d8d8d8);background:transparent;cursor:pointer;font-size:13px;font-family:inherit;margin-right:auto;', '手动更新（GitHub）')
    manualBtn.addEventListener('click', function () { window.open('https://github.com/Gin-7/dsh-pet-remielle', '_blank') })
    actions.appendChild(manualBtn)
  }
  var navigation = clientService(pluginCtx, 'pluginNavigation')
  if (navigation && typeof navigation.openBundle === 'function') {
    var officialBtn = mk('button', 'padding:6px 14px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,#d8d8d8);background:transparent;cursor:pointer;font-size:13px;', 'DSH 插件页面')
    officialBtn.addEventListener('click', openOfficialBundle)
    actions.appendChild(officialBtn)
  }
  if (phase === 'running') {
    // 更新中：纯状态文案——不渲染任何不可点击的假按钮
    var elapsedS = prog && prog.elapsedMs ? Math.round(prog.elapsedMs / 1000) : 0
    actions.appendChild(mk('span', 'color:var(--dsw-alias-label-secondary,#42506b);font-size:13px;', '⏳ 正在更新，请勿关闭 DSH…' + (elapsedS ? '（已进行 ' + elapsedS + ' 秒）' : '')))
  } else if (phase === 'done') {
    actions.appendChild(mk('span', 'color:#2fa24c;font-weight:600;font-size:13px;', updateState.applied ? '✔ 更新已生效' : '✔ 请重启 DSH 后生效'))
  } else if (latestInfo.needsCleanReinstall) {
    var upgrade = mk('button', 'padding:6px 14px;border-radius:8px;border:none;background:var(--dsw-alias-brand-primary,#526aa8);color:#fff;cursor:pointer;font-size:13px;font-family:inherit;', '查看升级说明')
    upgrade.addEventListener('click', function () { window.open('https://github.com/Gin-7/dsh-pet-remielle#升级', '_blank') })
    actions.appendChild(upgrade)
  } else {
    var updBtn = mk('button', 'padding:6px 14px;border-radius:8px;border:none;background:var(--dsw-alias-brand-primary,#526aa8);color:#fff;cursor:pointer;font-size:13px;font-family:inherit;', '一键更新')
    updBtn.addEventListener('click', function () { runSelfUpdate() })
    actions.appendChild(updBtn)
  }
  updCard.appendChild(actions)
  updCard.style.display = 'block'
}
function openUpdateCard() {
  if (!latestInfo) return
  renderUpdateCard()
}
function stopUpdateWatchdog() {
  if (updatePollTimer) { window.clearInterval(updatePollTimer); updatePollTimer = 0 }
  if (typeof updateStepOff === 'function') {
    try { updateStepOff() } catch (e) { /* 宿主可能已卸载订阅 */ }
  }
  updateStepOff = null
}
function endPendingUpdate() {
  stopUpdateWatchdog()
  if (window.__rm2UpdateUi.pending === updateState) delete window.__rm2UpdateUi.pending
}
// 更新失败提示：只给一句结论（网络慢导致超时 / 建议手动更新），不展开
// pnpm/镜像细节；具体操作交给卡片下方「手动更新（GitHub）」按钮跳转发布页。
function friendlyUpdateError(msg) {
  var s = String(msg || '')
  if (/\[timeout/i.test(s)) {
    return s + '\n\n💡 网络较慢导致下载超时（安装包约 17MB），建议手动更新。'
  }
  return s
}
function finishUpdateSuccess(output, application) {
  endPendingUpdate()
  updateState = { phase: 'done', output: output || '', applied: application === 'applied' }
  updBubble.style.display = 'none'
  renderUpdateCard()
}
function failUpdate(message) {
  endPendingUpdate()
  lastUpdateError = message
  updateState = null
  renderUpdateCard()
}
// 只有响应丢失后才核对已结束的同一请求和安装版本。重载丢失记录时无法判定成功。
var updateSteps = { checking: '核对版本', removing: '移除旧版本', installing: '安装新版本', restoring: '恢复原版本' }
var updateUnconfirmed = '更新结果待核验，请先在 DSH 插件页面确认安装版本。'
function updateActive(state) {
  return state === updateState && state.phase === 'running' && !pluginGoneDone
    && window.__rm2UpdateUi.open === openUpdateCard
}
function startUpdateWatchdog() {
  stopUpdateWatchdog()
  var state = updateState
  var pending = false
  // 优先接收宿主事件。热卸载期间进度接口可能暂时不存在。
  try {
    updateStepOff = clientService(pluginCtx, 'remote')?.$on?.('plugin-manager/update-state', function (event) {
      if (!updateActive(state) || event?.requestId !== state.requestId || !Object.hasOwn(updateSteps, event.step)) return
      state.step = event.step
      state.progress = { elapsedMs: Date.now() - state.startedAt, outputTail: updateSteps[event.step] }
      if (updCard.style.display === 'block') renderUpdateCard()
    })
  } catch (e) { /* 无事件服务时继续轮询 */ }
  updatePollTimer = window.setInterval(function () {
    if (!updateActive(state)) return stopUpdateWatchdog()
    // 即使上一次查询仍未返回，计时也要推进。
    if (Date.now() - state.startedAt >= 180000) return failUpdate('等待更新响应超时。' + updateUnconfirmed)
    if (pending) return
    pending = true
    fetchJson(PROGRESS_ENDPOINT + '?t=' + Date.now())
      .then(async function (p) {
        if (!updateActive(state) || !p || p.requestId !== state.requestId) return
        if (p.running) {
          state.progress = { elapsedMs: p.elapsedMs || 0, outputTail: updateSteps[state.step || p.step] || p.outputTail || '' }
          if (updCard.style.display === 'block') renderUpdateCard()
          return
        }
        if (!state.replyLost || p.running !== false) return
        if (!p.result) return failUpdate(updateUnconfirmed)
        var result = p.result
        if (result.ok === false) return failUpdate('更新未完成。' + (result.restore ? '原版本恢复状态为 ' + result.restore : updateUnconfirmed))
        if (!result.ok || !['applied', 'restart-required'].includes(result.application)
          || result.restore || (result.target && result.target !== state.target)) return failUpdate(updateUnconfirmed)
        var info = await fetchJson(INFO_ENDPOINT + '?t=' + Date.now())
        if (!updateActive(state)) return
        if (info?.version !== state.target) return failUpdate(updateUnconfirmed)
        finishUpdateSuccess('更新响应丢失，已核对更新结果和安装版本 ' + state.target + '。', result.application)
      })
      .catch(function () { /* 单次查询失败忽略，下个周期再查 */ })
      .finally(function () { pending = false })
  }, 1000)
}
function runSelfUpdate() {
  if (!latestInfo || updateState?.phase === 'running') return
  if (officialUpdateBusy()) return failUpdate('DSH 正在操作此插件，完成后请重试。')
  lastUpdateError = ''
  var requestId = window.crypto?.randomUUID?.() || Date.now().toString(36) + '-' + Math.random().toString(36).slice(2)
  // DSH 更新会先卸载插件。只在同一网页暂存原请求，让重新挂载的实例接收结果。
  var state = {
    phase: 'running', requestId: requestId, target: latestInfo.latest.replace(/^v/, ''), startedAt: Date.now(),
    info: { ...latestInfo, from: typeof RM_PLUGIN_VERSION !== 'undefined' ? RM_PLUGIN_VERSION : '?' },
  }
  state.reply = fetch(UPDATE_ENDPOINT, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-remielle-update-id': requestId },
    body: JSON.stringify({ version: state.target }),
  })
    .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j } }) })
    .catch(function () { return null })
  window.__rm2UpdateUi.pending = state
  resumePendingUpdate()
}
function resumePendingUpdate() {
  var state = window.__rm2UpdateUi.pending
  if (!state || state === updateState || pluginGoneDone || window.__rm2UpdateUi.open !== openUpdateCard) return
  if (Date.now() - state.startedAt >= 180000) {
    delete window.__rm2UpdateUi.pending
    return
  }
  updateState = state
  latestInfo = state.info
  renderUpdateCard()
  startUpdateWatchdog()
  state.reply.then(function (res) {
    if (!updateActive(state)) return
    if (typeof res?.j?.ok !== 'boolean') { state.replyLost = true; return }
    if (!res.ok || !res.j.ok) return failUpdate(res.j.output || ('请求失败' + (res.ok ? '' : '（HTTP 错误）')))
    if (res.j.updateSource === 'plugin-manager' && !['applied', 'restart-required'].includes(res.j.application)) return failUpdate(updateUnconfirmed)
    if (res.j.restore || (res.j.target && res.j.target !== state.target)) return failUpdate(updateUnconfirmed)
    finishUpdateSuccess(res.j.output || '', res.j.application)
  })
}

/**
 * ---------- plugin-gone teardown ----------
 *
 * 网页可能在断连时错过停用通知，重新连接后仍留着上一代桌宠和订阅（issue #34）。
 * 除 ctx.effect 的正常清理外，收到告别帧、发现 bootId 变化或 /state 连续 404
 * 时也主动清理。单次 404 和网络错误留给短暂断连后的恢复流程。
 */
var pluginGoneHooks = []
var pluginGoneDone = false
function onPluginGone(hook) {
  if (pluginGoneDone) { try { hook() } catch (e) { /* teardown hooks must not throw */ } return }
  pluginGoneHooks.push(hook)
}
function runPluginGoneTeardown(reason) {
  if (pluginGoneDone) return
  pluginGoneDone = true
  for (var i = 0; i < pluginGoneHooks.length; i++) {
    try { pluginGoneHooks[i](reason) } catch (e) { /* teardown hooks must not throw */ }
  }
}

// 插件被宿主停用时一并拆掉更新 UI 子系统（轮询看门狗与悬浮入口/卡片）。
// updBubbleEl/updCardEl 是 window 级单例，只隐藏不移除——重新启用插件后
// 模块重新求值时会复用同一实例。
function teardownUpdateUi() {
  stopUpdateWatchdog()
  updateState = null
  latestInfo = null
  if (window.__rm2UpdateUi.open !== openUpdateCard) return
  closeUpdateCard()
  updBubble.style.display = 'none'
}
onPluginGone(teardownUpdateUi)

/** Poll the host state endpoint once; resolves to the snapshot or null. */
function fetchState(onStatus) {
  return fetch(STATE_ENDPOINT, { cache: 'no-store' })
    .then(function (response) {
      onStatus?.(response.status)
      if (!response.ok) throw new Error('state request failed: ' + response.status)
      return response.json()
    })
    .catch(function () { return null })
}


function fetchJson(url) {
  return fetch(url, { cache: 'no-store' }).then(function (response) {
    if (!response.ok) throw new Error('request failed: ' + response.status)
    return response.json()
  })
}

function clientService(ctx, name) {
  try { return typeof ctx?.get === 'function' ? ctx.get(name) : ctx?.[name] } catch (e) { return undefined }
}

// 配置命名空间对应 cordis.patch.yml 的条目 id，和包名（含 fork 的 scope）无关。
var syncedSettings
var settingsFields = [
  'enabled', 'scale', 'opacity', 'mirror', 'bubbleScaleSync', 'bubbleScaleRatio', 'bubbleFixedSize',
  'bubbleAutoWidth', 'bubbleMaxWidth', 'bubbleFixedWidth', 'bubbleAutoHeight', 'bubblePaddingY', 'bubbleFixedHeight',
  'locked', 'openRequestOnClick', 'paused', 'hidden', 'includeSubagents', 'desktopMode',
  'showBubble', 'bubbleIdleSec', 'showBubbleStatus', 'showBubbleUsage', 'usageMode',
]
function configForm() {
  // 已有表单服务时，命名空间不可见或拒绝访问都不能转到 HTTP 写入。
  try {
    var forms = typeof pluginCtx?.get === 'function' ? pluginCtx.get('configForms') : pluginCtx?.configForms
    if (!forms) return null
    return forms.get('dsh-pet-remielle') || false
  } catch (e) { return false }
}

function syncedValue(ref) {
  return typeof ref?.getSnapshot === 'function' ? ref.getSnapshot() : ref?.get?.()
}

// 首次加载的写入由 patchConfigFields 等待表单就绪。已知只读时，连本地预览也不应用。
function canEditPet() {
  var form = configForm()
  if (form === null) return true
  if (!form) return false
  var snapshot = form.getSnapshot()
  return snapshot.status === 'loading' || (snapshot.status === 'ready' && snapshot.writable)
}

function watchSettings(notify) {
  var form = configForm()
  var refs = syncedSettings
  var fallback
  var disposers = []
  var active = true
  var current = {}
  var previousForm = {}
  function publish(changedKey) {
    if (!active) return
    var snapshot = form && form.getSnapshot()
    var accepted = snapshot?.status === 'ready' ? snapshot.value : fallback
    var value = { ...current.value }
    // 只合并这个来源实际改动的字段，避免滞后的其它字段把另一来源的新值覆盖掉。
    for (var key of settingsFields) {
      if (changedKey && changedKey !== key) continue
      if (changedKey === null && accepted?.[key] === previousForm[key] && key in value) continue
      var synced = syncedValue(refs?.[key])
      var field = changedKey === null ? accepted?.[key] ?? synced : synced ?? accepted?.[key]
      if (field !== undefined) value[key] = field
      else delete value[key]
    }
    if (!changedKey) previousForm = Object.fromEntries(settingsFields.map(key => [key, accepted?.[key]]))
    var writable = form === null || (snapshot?.status === 'ready' && snapshot.writable === true)
    if (current.writable === writable && settingsFields.every(function (key) { return value[key] === current.value[key] })) return
    current = { value: value, writable: writable }
    if (form !== null || fallback || Object.keys(value).length) notify({ ...value }, writable)
  }
  if (form?.subscribe) disposers.push(form.subscribe(function () { publish(null) }))
  for (let key of settingsFields) {
    var ref = refs?.[key]
    if (ref?.subscribe) disposers.push(ref.subscribe(function () { publish(key) }))
  }
  publish()
  if (form === null && Object.keys(current.value).length < settingsFields.length) {
    fetchJson(CONFIG_ENDPOINT).then(function (value) {
      if (!active) return
      fallback = value
      current = {}
      publish()
    }).catch(function () {})
  }
  return function () {
    active = false
    for (var off of disposers) off?.()
  }
}

// 0.3 的 ensure() 只等待在途读取。同步字段早到时，等表单收到对应的宿主修订，
// 不绕过冲突检测写旧版本。0.4 可用 refresh 主动重读，共用同一超时与取消路径。
function waitForForm(form, mirror, signal) {
  var first = form.getSnapshot()
  var refs = syncedSettings
  function lagging(snapshot) {
    return settingsFields.some(function (key) {
      var value = syncedValue(refs?.[key])
      return value !== undefined && snapshot.value?.[key] !== undefined && value !== snapshot.value[key]
    })
  }
  var stale = lagging(first)
  if (!mirror?.ensure && first.status !== 'loading' && !stale) return true
  return new Promise(function (resolve) {
    var disposers = [], settled = false
    function done(ok) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      for (var off of disposers) off?.()
      signal?.removeEventListener('abort', cancel)
      resolve(ok)
    }
    function cancel() { done(false) }
    function check() {
      if (settled) return
      var current = form.getSnapshot()
      if (current.status === 'loading') return
      if (current.status !== 'ready' || !current.writable) return cancel()
      if (!stale || !lagging(current)) done(true)
    }
    function watch(source) {
      if (settled || !source?.subscribe) return
      var off = source.subscribe(check)
      if (settled) off?.()
      else disposers.push(off)
    }
    function observe() {
      if (settled) return
      check()
      if (settled) return
      watch(form)
      // 本地连续写入也可能先更新表单，只有同步字段随后发通知。
      if (stale) for (var key of settingsFields) watch(refs?.[key])
      if (!disposers.length) cancel()
    }
    var timer = setTimeout(cancel, 4000)
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      if (mirror?.ensure) Promise.resolve(mirror.ensure({ refresh: stale })).then(observe).catch(cancel)
      else observe()
    } catch (error) { cancel() }
  })
}

// 非外观配置沿用表单布尔值。跨端保存与 HTTP 写入均返回宿主实际外观和版本。
async function saveConfig(patch, requestSignal, visualEdit) {
  var fields = Object.keys(patch)
  if (!fields.length || fields.includes('platformToken')) return false
  var ctx = pluginCtx
  var owner = activePet
  function isCurrent() {
    return ctx && ctx === pluginCtx && !pluginGoneDone && !ctx.fiber?.signal?.aborted && !requestSignal?.aborted
      && owner === activePet && owner?.generation === window.__rm2PetGeneration
  }
  if (!isCurrent()) return false
  var form = configForm()
  if (form !== null) {
    if (!form) return false
    var signal = ctx.fiber?.signal ?? requestSignal
    var initial = form.getSnapshot()
    if (initial.status === 'unavailable' || (initial.status === 'ready' && !initial.writable)) return false
    var mirror = clientService(ctx, 'configForms')?.describe?.()
    if (!(await waitForForm(form, mirror, signal))) return false
    function writable() {
      const state = form.getSnapshot()
      return isCurrent() && state.status === 'ready' && state.writable ? state : null
    }
    if (!writable()) return false
    const operations = keys => keys.map(field => ({ op: 'set', path: [field], value: patch[field] }))
    if (!visualEdit) {
      if (fields.length === 1) return form.set(fields[0], patch[fields[0]])
      return form.mutate(operations(fields))
    }

    function coordinate(settle) {
      return fetch(VISUAL_ORDER_ENDPOINT, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...visualEdit, settle }),
        signal: settle ? undefined : requestSignal, keepalive: settle,
      })
    }

    const response = await coordinate(false)
    if (!response.ok) return false
    let receipt
    try {
      const { accepted } = await response.json()
      const keys = fields.filter(field => accepted.includes(field))
      // 另一字段也会推进 DSH 的整份配置修订。只用已放行的字段重试，
      // 且必须看到修订前进、表单仍可写。拒写不走 HTTP 兜底。
      if (keys.length) {
        const ops = operations(keys)
        let previous
        for (;;) {
          const current = writable()
          if (!current || (previous != null && !(current.revision > previous))) return false
          previous = current.revision
          if (await form.mutate(ops, previous)) break
          if (!Number.isSafeInteger(previous)) return false
        }
      }
    } finally {
      receipt = await coordinate(true)
    }
    return receipt.ok ? receipt : null
  }
  return fetch(CONFIG_ENDPOINT, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(visualEdit ? { ...patch, visualEdit } : patch),
    signal: requestSignal,
  })
}

async function patchConfigFields(patch) {
  try {
    var result = await saveConfig(patch)
    return result === true || result?.ok === true
  } catch (e) { return false }
}

function patchConfig(field, next) {
  return patchConfigFields({ [field]: next })
}

var desktopStates = {
  starting: { label: '桌面窗口启动中', busy: true },
  ready: { label: '桌面窗口已就绪', busy: true },
  retrying: { label: '正在重试桌面窗口', busy: true },
  downloading: { label: '正在下载运行时', busy: true },
  updating: { label: '插件更新中', busy: true },
  'restart-required': { label: '请重启 DSH 后使用桌面模式' },
  'update-failed': { label: '请先检查插件更新结果' },
  'missing-runtime': { label: '未找到运行时', retryable: true },
  'download-failed': { label: '运行时下载失败', retryable: true },
  'start-failed': { label: '桌面启动失败', retryable: true },
  'stop-failed': { label: '旧窗口未退出', busy: true },
  timeout: { label: '桌面启动超时', retryable: true },
  exited: { label: '桌面窗口已退出', retryable: true },
  inactive: { label: '桌面窗口未运行', retryable: true },
}
var desktopListeners = new Set()
var currentDesktopStatus = null
function desktopStatusOf(snapshot) {
  if (snapshot.desktopActive) return 'ready'
  if (!snapshot.desktopMode) return 'off'
  return Object.hasOwn(desktopStates, snapshot.desktopStatus) && snapshot.desktopStatus !== 'ready' ? snapshot.desktopStatus : 'inactive'
}
function retryDesktop() {
  return fetch(DESKTOP_ENDPOINT + '/start', { method: 'POST' })
    .then(function (response) { return response.ok })
    .catch(function () { return false })
}

function patchPet(id, patch) {
  return fetch(PETS_ENDPOINT + '/' + encodeURIComponent(id), {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  }).catch(function () { return null })
}

/** ---------- plugin configuration page (React) ---------- */

function Field(props) {
  var row = { className: 'rm2-pet-settings-field', style: props.fieldStyle || undefined }
  var label = React.createElement('label', props.action
    ? { style: { display: 'flex', flex: 1, alignItems: 'center', justifyContent: 'space-between', gap: 12 } }
    : row,
    React.createElement('span', null,
      React.createElement('span', { style: { display: 'block', fontWeight: 600 } }, props.label),
      React.createElement('small', { style: { display: 'block', opacity: 0.65, marginTop: 3 } }, props.hint),
    ),
    props.children,
  )
  // 多个按钮不能共用一个 label，否则点标题会触发第一个按钮。
  return props.action ? React.createElement('div', row, label, props.action) : label
}

function Switch(props) {
  if (primitives?.Switch) return React.createElement(primitives.Switch, props)
  var on = props.checked === true
  return React.createElement('button', {
    type: 'button',
    className: 'rm2-pet-switch' + (on ? ' on' : ''),
    role: 'switch',
    'aria-checked': on,
    'aria-label': props.label,
    disabled: props.disabled,
    onClick: function () { if (!props.disabled && props.onChange) props.onChange(!on) },
  })
}

/** ---------- pet management section (React) ---------- */

function petBadge(pet) {
  if (!pet.available) return '目录缺失'
  if (!pet.complete) return '缺图（需 01–06 齐全）'
  if (pet.enabled) return '已启用'
  return '未启用'
}

function RenameButton(props) {
  var editingState = React.useState(false)
  var editing = editingState[0]
  var setEditing = editingState[1]
  var nameState = React.useState(props.pet.name)
  var name = nameState[0]
  var setName = nameState[1]
  var save = function () {
    var next = name.trim() || props.pet.name
    void patchPet(props.pet.id, { name: next }).then(function (result) {
      if (result) { props.refresh(); setEditing(false) }
    })
  }
  // 非编辑态就是宠物名本身：双击进入编辑（不占一整颗按钮位，视觉与普通名字一致）
  if (!editing) {
    return React.createElement('strong', {
      style: { fontSize: 13, cursor: 'text' },
      title: '双击改名',
      onDoubleClick: function () { if (!props.busy) { setName(props.pet.name); setEditing(true) } },
    }, props.pet.name)
  }
  return React.createElement('span', { style: { display: 'inline-flex', gap: 6, alignItems: 'center' } },
    React.createElement(primitives?.Input || 'input', {
      type: 'text', value: name, 'aria-label': '宠物名称',
      className: primitives?.Input ? undefined : 'rm2-pet-input', style: { width: 120 },
      autoFocus: true,
      onChange: function (event) { setName(event.target.value) },
      onBlur: save,
      onKeyDown: function (event) {
        if (event.key === 'Enter') save()
        if (event.key === 'Escape') setEditing(false)
      },
    }),
    React.createElement('button', {
      type: 'button', className: 'rm2-pet-btn rm2-pet-btn-primary',
      onMouseDown: function (event) { event.preventDefault() }, // 保住 input 焦点，避免 onBlur 先触发保存打两次
      onClick: save,
    }, '保存'),
  )
}

function AddPetForm(props) {
  var prefix = React.useId()
  var idState = React.useState('')
  var id = idState[0]
  var setId = idState[1]
  var nameState = React.useState('')
  var name = nameState[0]
  var setName = nameState[1]
  var errorState = React.useState(null)
  var error = errorState[0]
  var setError = errorState[1]
  var okId = /^[A-Za-z0-9][A-Za-z0-9_-]*$/
  function textField(key, label, text, placeholder, onEdit) {
    if (primitives?.SettingsValueField) {
      return React.createElement(primitives.SettingsValueField, {
        id: prefix + key, label, text, placeholder, onEdit,
        disabled: false, overridden: false, overriddenLabel: '', resetLabel: '',
        invalid: key === 'id' && !!text && !okId.test(text.trim()),
        invalidLabel: '只能使用字母、数字、下划线和连字符，且不能以符号开头。',
        onReset: function () { onEdit('') },
      })
    }
    return React.createElement('label', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
      label, React.createElement('input', {
        type: 'text', placeholder, value: text, className: 'rm2-pet-input', style: { flex: 1 },
        onChange: function (e) { onEdit(e.target.value) },
      }))
  }
  var submit = function () {
    var clean = id.trim()
    if (!okId.test(clean)) {
      setError('id 只能包含字母、数字、下划线和连字符，且不能以符号开头。')
      return
    }
    setError(null)
    void patchPet(clean, { name: name.trim() || clean, enabled: true }).then(function (result) {
      if (result) {
        setId('')
        setName('')
        props.refresh()
      } else {
        setError('添加失败：请确认 DSH Host 正在运行。')
      }
    })
  }
  return React.createElement('div', {
    style: {
      marginTop: 14, padding: 14, border: '1px dashed var(--dsw-alias-border-l2, #d8d8d8)',
      borderRadius: 12, display: 'grid', gap: 10,
    },
  },
    React.createElement('strong', { style: { fontSize: 14 } }, '添加新宠物'),
    React.createElement('div', { style: { display: 'flex', gap: 6, alignItems: 'center', marginTop: '2px' } },
      React.createElement('span', { style: { padding: '1px 8px', borderRadius: 999, background: 'rgba(212,156,0,.18)', color: '#9a6a00', fontSize: 11, fontWeight: 600 } }, '开发中'),
      React.createElement('span', { style: { opacity: 0.8, fontSize: 12 } }, '上传新桌宠的功能还未完善，当前请按下方说明手动把贴纸放进目录后再登记。'),
    ),
    React.createElement('p', { style: { margin: 0, opacity: 0.7, fontSize: 12 } },
      '把 6 张状态贴纸（01.gif–06.gif）放进插件目录 assets/pets/<id>/，然后在这里登记即可。'),
    React.createElement('div', { style: { display: 'grid', gap: 8 } },
      textField('id', 'ID', id, '宠物目录名', setId),
      textField('name', '名称', name, '显示名（可选）', setName),
      React.createElement('button', {
        type: 'button', onClick: submit, className: 'rm2-pet-btn rm2-pet-btn-primary', style: { fontSize: 13, padding: '6px 14px', alignSelf: 'flex-start' },
      }, '添加并启用'),
    ),
    error ? React.createElement('small', { role: 'alert', style: { color: 'var(--dsw-alias-label-error, #c0392b)', fontSize: 12 } }, error) : null,
  )
}

/** 人类可读的字节数（运行时占用展示用）。 */
function formatBytes(bytes) {
  var n = Number(bytes)
  if (!isFinite(n) || n <= 0) return '0 B'
  if (n < 1024) return n + ' B'
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'
  if (n < 1024 * 1024 * 1024) return (n / 1048576).toFixed(1) + ' MB'
  return (n / 1073741824).toFixed(2) + ' GB'
}

/** Latest client plugin context; the credential UI needs services outside the section closure. */
var pluginCtx = null
var PLATFORM_TOKEN_REF = 'DEEPSEEK_PLATFORM_TOKEN'

// DSH 0.4 使用冒号关联服务，0.3 仍用点号。单个键不可用时继续尝试父服务属性。
function relatedService(ctx, parent, child) {
  if (!ctx) return undefined
  for (var key of [parent + ':' + child, parent + '.' + child, parent]) {
    try {
      var service = typeof ctx.get === 'function' ? ctx.get(key) : ctx[key]
      if (service) return key === parent ? service[child] : service
    } catch (e) { /* 可选服务可能没有注入 */ }
  }
}

function credentialsService() {
  return relatedService(pluginCtx, 'remote', 'credentials')
}

/**
 * 账号授权记录（登录 / 登出）或登录会话失效时，余额气泡不必等下一轮 60s 轮询。
 * 令牌徽标由设置页自己订阅 `credentials/reference-updated`，不经这里转发。
 */
function refreshBalanceWidget(accountChanged) {
  try {
    if (typeof window !== 'undefined' && window.__petBalance && typeof window.__petBalance.refresh === 'function') {
      return window.__petBalance.refresh({ accountChanged: accountChanged === true })
    }
  } catch (e) { /* 控件未挂载时忽略 */ }
}

/** 账号流的普通进度帧不代表换号。兼容未提供 accountUi 的宿主及独立凭据更新。 */
function subscribeAccountRefresh(ctx) {
  var disposers = []
  var remote = clientService(ctx, 'remote')
  function track(source, method, name, callback) {
    try {
      var off = source?.[method]?.(name, callback)
      if (typeof off === 'function') disposers.push(off)
    } catch (e) { /* 该事件通道不可用 */ }
  }
  function changed() { return refreshBalanceWidget(true) }
  track(ctx, 'on', 'account-ui/change', function (state, reset) {
    if (reset) return changed()
  })
  track(ctx, 'on', 'account-ui/refresh', async function () { await refreshBalanceWidget(false) })
  track(remote, '$on', 'credentials/record-updated', function (key) {
    if (!key || key === 'deepseek-account-platform/default') return changed()
  })
  track(remote, '$on', 'credentials/reference-updated', function (ref) {
    if (ref === PLATFORM_TOKEN_REF || ref === 'DEEPSEEK_API_KEY') return changed()
  })
  track(remote, '$on', 'deepseek-account/session-expired', changed)
  track(remote, '$on', 'deepseek-account/model-sign-in-required', changed)
  if (!disposers.length) return undefined
  return function () {
    while (disposers.length) {
      try { disposers.pop()() } catch (e) { /* 解绑失败不阻塞重载 */ }
    }
  }
}

function PetsSection(props) {
  if (!activePet) return null
  var embedded = props && props.embedded === true
  var sectionId = React.useId()
  var tabState = React.useState('appearance')
  var tab = tabState[0]
  var setTab = tabState[1]
  var dataState = React.useState(null)
  var data = dataState[0]
  var setData = dataState[1]
  var errorState = React.useState(null)
  var error = errorState[0]
  var setError = errorState[1]
  var busyState = React.useState(false)
  var busy = busyState[0]
  var setBusy = busyState[1]
  var configState = React.useState(null)
  var setConfig = configState[1]
  var writable = React.useState(false)
  var config = writable[0] && configState[0]
  var configError = React.useState('')
  var acceptedSettings = React.useRef({})
  var drafts = React.useRef(new Map())
  var sliderTimers = React.useRef(new Map())
  var visual = activePet.visual
  var visualEdited = React.useRef(false)
  var helpState = React.useState(false)
  var tokenHelpOpen = helpState[0]
  var setTokenHelpOpen = helpState[1]
  var updState = React.useState(null)       // { latest, notes } | null
  var updInfo = updState[0]
  var setUpdInfo = updState[1]
  var updCheckingState = React.useState(false)
  var updChecking = updCheckingState[0]
  var setUpdChecking = updCheckingState[1]
  var updMsgState = React.useState(null)    // 'checking' | 'latest' | 'error:...' | null
  var updMsg = updMsgState[0]
  var setUpdMsg = updMsgState[1]
  // 平台令牌存 DSH 凭据中心：describe 只回状态不回值，设置/清除都是一次显式提交。
  var credState = React.useState(null)          // { available, configured, source, writable }
  var credential = credState[0]
  var setCredential = credState[1]
  var credBusyState = React.useState(false)
  var credBusy = credBusyState[0]
  var setCredBusy = credBusyState[1]
  var credErrorState = React.useState(null)
  var credError = credErrorState[0]
  var setCredError = credErrorState[1]
  var credValueState = React.useState('')
  var credValue = credValueState[0]
  var setCredValue = credValueState[1]
  var refreshCredential = function () {
    var creds = credentialsService()
    if (!creds || typeof creds.describe !== 'function') { setCredential({ available: false }); return }
    creds.describe([PLATFORM_TOKEN_REF]).then(function (result) {
      var value = result && result.ok === true ? result.value : undefined
      if (!value) { setCredential({ available: false }); return }
      var view = value[PLATFORM_TOKEN_REF] || value
      setCredential({
        available: true,
        configured: view.configured === true,
        source: view.source,
        writable: view.writable !== false,
      })
    }).catch(function () { setCredential({ available: false }) })
  }
  // Remote 调用的失败是 {ok:false, error} 结果而不是 rejection，必须显式检查，
  // 否则写入被拒时也会清空输入并当作成功（transport 故障才会 reject）。
  var credentialFailure = function (result, fallback) {
    return (result && result.error && result.error.message) || fallback
  }
  var saveCredential = function () {
    var creds = credentialsService()
    var value = String(credValue || '').trim()
    if (!creds || typeof creds.set !== 'function' || !value || credBusy) return
    setCredBusy(true)
    setCredError(null)
    creds.set(PLATFORM_TOKEN_REF, value).then(function (result) {
      if (!result || result.ok !== true) {
        setCredBusy(false)
        setCredError(credentialFailure(result, '写入凭据中心失败'))
        return
      }
      setCredValue('')
      setCredBusy(false)
      refreshCredential()
    }).catch(function (error) {
      setCredBusy(false)
      setCredError((error && error.message) || '写入凭据中心失败')
    })
  }
  var clearCredential = function () {
    var creds = credentialsService()
    if (!creds || typeof creds.unset !== 'function' || credBusy) return
    setCredBusy(true)
    setCredError(null)
    creds.unset(PLATFORM_TOKEN_REF).then(function (result) {
      if (!result || result.ok !== true) {
        setCredBusy(false)
        setCredError(credentialFailure(result, '清除凭据失败'))
        return
      }
      setCredBusy(false)
      refreshCredential()
    }).catch(function (error) {
      setCredBusy(false)
      setCredError((error && error.message) || '清除凭据失败')
    })
  }
  // 桌面运行时：缓存目录与 userData 目录的路径/占用，及其清理。
  var runtimeState = React.useState(null)        // { cache:{path,bytes,files,exists}, userData:{...}, desktopRunning }
  var runtime = runtimeState[0]
  var setRuntime = runtimeState[1]
  var runtimeBusyState = React.useState('')      // '' | 'cache' | 'userData'
  var runtimeBusy = runtimeBusyState[0]
  var setRuntimeBusy = runtimeBusyState[1]
  var runtimeMsgState = React.useState(null)     // { tone:'ok'|'error', text }
  var runtimeMsg = runtimeMsgState[0]
  var setRuntimeMsg = runtimeMsgState[1]
  var desktopState = React.useState(currentDesktopStatus)
  var desktopStatus = desktopState[0]
  React.useEffect(function () {
    desktopListeners.add(desktopState[1])
    desktopState[1](currentDesktopStatus)
    return function () { desktopListeners.delete(desktopState[1]) }
  }, [])
  var refreshRuntime = function () {
    fetch(RUNTIME_ENDPOINT, { cache: 'no-store' })
      .then(function (response) { return response.ok ? response.json() : null })
      .then(function (payload) { if (payload && payload.ok !== false) setRuntime(payload) })
      .catch(function () { /* 运行时信息拿不到就不显示，不打扰用户 */ })
  }
  var clearRuntimeDir = function (target) {
    if (!runtime || runtimeBusy) return
    setRuntimeBusy(target)
    setRuntimeMsg(null)
    fetch(RUNTIME_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ target: target }),
    })
      .then(function (response) { return response.json() })
      .then(function (payload) {
        setRuntimeBusy('')
        if (!payload || payload.ok === false) {
          setRuntimeMsg({ tone: 'error', text: (payload && payload.error) || '清理失败' })
          return
        }
        if (payload.cache) setRuntime(payload)
        var freed = payload.result && payload.result.freedBytes ? payload.result.freedBytes : 0
        setRuntimeMsg({ tone: 'ok', text: '已清理 ' + formatBytes(freed) })
      })
      .catch(function () { setRuntimeBusy(''); setRuntimeMsg({ tone: 'error', text: '清理请求失败' }) })
  }
  React.useEffect(function () {
    if (tab === 'desktop') refreshRuntime()
  }, [tab])
  React.useEffect(function () { refreshCredential() }, [])
  React.useEffect(function () {
    var remote = pluginCtx && typeof pluginCtx.get === 'function' ? pluginCtx.get('remote') : undefined
    if (!remote || typeof remote.$on !== 'function') return undefined
    return remote.$on('credentials/reference-updated', function (ref) {
      if (ref === PLATFORM_TOKEN_REF) refreshCredential()
    })
  }, [])
  var currentVersion = (typeof RM_PLUGIN_VERSION !== 'undefined' ? RM_PLUGIN_VERSION : '?')
  var checkUpdate = function () {
    if (updChecking) return
    if (updateState?.phase === 'running' || officialUpdateBusy()) {
      setUpdMsg('error:DSH 正在操作此插件，完成后请重试。')
      return
    }
    setUpdChecking(true)
    setUpdMsg('checking')
    var owner = pluginCtx
    fetch(CHECK_ENDPOINT, { cache: 'no-store' })
      .then(function (r) { return r.json().catch(function () { return null }) })
      .then(function (j) {
        if (pluginGoneDone || pluginCtx !== owner) return
        setUpdChecking(false)
        if (!j || !j.ok || typeof j.latest !== 'string') {
          setUpdInfo(null)
          setUpdMsg(j && j.error === 'no version yet' ? 'no-release' : (j && j.error ? 'error:' + j.error : 'error'))
          return
        }
        var info = { latest: j.latest, notes: j.notes || '', needsCleanReinstall: j.needsCleanReinstall === true }
        // 管理器按已安装版本筛选，页面加载的脚本可能仍是旧版本。
        var isNew = j.status ? j.status === 'available' : semverGt(info.latest, currentVersion)
        setUpdInfo(info)
        setUpdMsg(isNew ? 'has-update' : 'latest')
        setLatestUpdate(info, isNew)
        updBubble.style.display = 'none' // 配置页已显示更新信息，不需要气泡
      })
      .catch(function () {
        if (pluginGoneDone || pluginCtx !== owner) return
        setUpdChecking(false)
        setUpdInfo(null)
        setUpdMsg('error')
      })
  }
  var refresh = function () {
    fetchJson(PETS_ENDPOINT)
      .then(function (result) { setData(result); setError(null) })
      .catch(function () { setError('无法连接 DSH Host，宠物注册表暂不可用。') })
  }
  React.useEffect(function () { refresh() }, [])
  // 宿主推送与滑块去抖可能交叠，保留本地尚未写完的字段，拒写后恢复最近一次确认值。
  function renderSettings() {
    var next = Object.assign({}, acceptedSettings.current)
    for (var draft of drafts.current.values()) Object.assign(next, draft)
    setConfig({ ...next, ...visual.getSnapshot(next) })
  }
  function cancelSlider(key) {
    clearTimeout(sliderTimers.current.get(key)?.timer)
    sliderTimers.current.delete(key)
    drafts.current.delete(key)
  }
  function finishSlider(key) {
    var pending = sliderTimers.current.get(key)
    if (!pending) return
    clearTimeout(pending.timer)
    void pending.save()
  }
  function sliderEvents(key) {
    function finish() { finishSlider(key) }
    return { onPointerUp: finish, onKeyUp: finish, onBlur: finish }
  }
  function visualSlider(key) {
    function finish() {
      if (visualEdited.current) visual.flush()
      visualEdited.current = false
    }
    function change(event) {
      if (!config || !canEditPet()) return
      visualEdited.current = true
      visual.edit(key, Number(event.target.value), 250)
    }
    return { onChange: change, onPointerUp: finish, onKeyUp: finish, onBlur: finish }
  }
  React.useEffect(function () {
    var owner = pluginCtx
    var stopVisual = visual.subscribe(function (status) {
      if (status === 'failed') configError[1]('设置未保存，请检查写入权限或连接。')
      if (status === 'unknown') configError[1]('保存结果暂时未知，外观以宿主同步结果为准。')
      if (status === 'preview') configError[1]('')
      renderSettings()
    })
    var stop = watchSettings(function (next, canWrite) {
      if (!canWrite) {
        for (var key of sliderTimers.current.keys()) cancelSlider(key)
        if (!canEditPet()) visual.cancelPending()
        visualEdited.current = false
      }
      acceptedSettings.current = next
      writable[1](canWrite)
      renderSettings()
    })
    return function () {
      stop()
      stopVisual()
      // Esc 关闭面板时控件可能收不到 blur。仅提交未发送的尾值，卸载插件时不补写。
      var tail = {}
      for (var key of sliderTimers.current.keys()) {
        Object.assign(tail, drafts.current.get(key))
        cancelSlider(key)
      }
      drafts.current.clear()
      var flushVisual = visualEdited.current
      if (flushVisual || Object.keys(tail).length) Promise.resolve().then(function () {
        if (owner !== pluginCtx || pluginGoneDone || owner?.fiber?.signal?.aborted) return
        if (flushVisual) visual.flush()
        if (Object.keys(tail).length) void patchConfigFields(tail)
      })
    }
  }, [visual])
  function writeSettings(key, fields, debounce) {
    if (!config) return
    // 拖动过程中可能先恢复一个内容开关，再修改秒数。合并尚未发出的变更。
    if (sliderTimers.current.has(key)) fields = Object.assign({}, drafts.current.get(key), fields)
    cancelSlider(key)
    drafts.current.set(key, fields)
    configError[1]('')
    renderSettings()
    async function save() {
      sliderTimers.current.delete(key)
      drafts.current.delete(key)
      drafts.current.set(fields, fields)
      var before = acceptedSettings.current
      var ok = await patchConfigFields(fields)
      if (!drafts.current.delete(fields)) return
      if (!ok) configError[1]('设置未保存，请检查写入权限或连接。')
      else if (before === acceptedSettings.current) Object.assign(before, fields)
      renderSettings()
    }
    if (debounce) sliderTimers.current.set(key, { timer: setTimeout(save, 250), save })
    else void save()
  }
  var write = function (key, val) {
    writeSettings(key, { [key]: val })
  }
  var writeSlider = function (key, val) {
    writeSettings(key, { [key]: val }, true)
  }
  var sectionStyle = { display: 'grid', gap: 10, padding: embedded ? '0 2px' : '4px 2px', fontSize: 13, color: 'var(--dsw-alias-label-primary, #172347)' }
  var tabs = [
    { id: 'appearance', label: '外观' },
    { id: 'pets', label: '宠物' },
    { id: 'behavior', label: '行为' },
    { id: 'desktop', label: '桌面悬浮' },
    { id: 'about', label: '关于' },
  ]
  var tabItems = tabs.map(function (t) {
    return { value: t.id, label: t.label, id: sectionId + '-tab-' + t.id, panelId: sectionId + '-panel-' + t.id }
  })
  var tabBar = primitives?.SegmentedTabs ? React.createElement(primitives.SegmentedTabs, {
    label: '宠物管理', items: tabItems, value: tab, onChange: setTab, size: 'sm', className: 'rm2-pet-tabs',
  }) : React.createElement('div', { style: { display: 'flex', gap: 2, borderBottom: '1px solid var(--dsw-alias-border-l2, #d8d8d8)', marginBottom: 12 } },
    tabs.map(function (t) {
      var active = tab === t.id
      return React.createElement('button', {
        key: t.id, type: 'button',
        onClick: function () { setTab(t.id) },
        style: {
          flex: 1, padding: '8px 0', border: 'none', borderBottom: active ? '2px solid var(--dsw-alias-brand-primary, #526aa8)' : '2px solid transparent',
          background: 'transparent', cursor: 'pointer', fontSize: 13, fontWeight: active ? 600 : 400,
          color: active ? 'var(--dsw-alias-brand-primary, #526aa8)' : 'var(--dsw-alias-label-secondary, #6f7c99)',
          fontFamily: 'inherit', transition: 'color .15s',
        },
      }, t.label)
    }),
  )
  var v = configState[0] || {}
  // 子设置项：随父开关缩进，表达从属关系（不用强调边框，纯留白缩进）
  var subFieldStyle = { marginLeft: 18, paddingLeft: 12 }
  var sizing = window.__rm2BubbleTitle.layoutConfig(v)
  function sizeMode(label, key, hint) {
    return React.createElement(Field, { label: label, hint: hint },
      React.createElement('select', {
        className: 'rm2-pet-btn', 'aria-label': label, disabled: !config, value: sizing[key] ? 'auto' : 'fixed',
        onChange: function (event) { write(key, event.target.value === 'auto') },
      },
        React.createElement('option', { value: 'auto' }, '自适应'),
        React.createElement('option', { value: 'fixed' }, '固定'),
      ),
    )
  }
  function sizeSlider(label, key, min, max, step) {
    return React.createElement(Field, { label: label, hint: sizing[key] + ' px', fieldStyle: subFieldStyle },
      React.createElement('input', {
        type: 'range', className: 'rm2-pet-settings-slider', 'aria-label': label, 'aria-valuetext': sizing[key] + ' px',
        min: min, max: max, step: step, value: sizing[key], disabled: !config,
        ...sliderEvents(key),
        onChange: function (event) { writeSlider(key, Number(event.target.value)) },
      }),
    )
  }
  function resetBubbleLayout() {
    var fields = window.__rm2BubbleTitle.layoutDefaults
    for (var key of Object.keys(fields)) cancelSlider(key)
    writeSettings('bubbleLayout', Object.assign({}, fields))
  }
  var appearanceTab = React.createElement('div', null,
    React.createElement(Field, { label: '角色大小', hint: Math.round((v.scale ?? 1) * 100) + '%' },
      React.createElement('input', { ...visualSlider('scale'), type: 'range', className: 'rm2-pet-settings-slider', min: 0.5, max: 2, step: 0.05, value: v.scale ?? 1, disabled: !config }),
    ),
    React.createElement(Field, { label: '气泡随桌宠同步缩放', hint: v.bubbleScaleSync !== false ? '气泡大小 = 角色大小 × 相对比例' : '气泡使用固定大小，不随角色缩放' },
      React.createElement(Switch, { label: '气泡随桌宠同步缩放', checked: v.bubbleScaleSync !== false, disabled: !config, onChange: function (val) { write('bubbleScaleSync', val) } }),
    ),
    v.bubbleScaleSync !== false
      ? React.createElement(Field, { label: '气泡相对桌宠的大小', hint: Math.round((v.bubbleScaleRatio ?? 1) * 100) + '%', fieldStyle: subFieldStyle },
          React.createElement('input', { ...sliderEvents('bubbleScaleRatio'), type: 'range', className: 'rm2-pet-settings-slider', min: 0.5, max: 2, step: 0.05, value: v.bubbleScaleRatio ?? 1, disabled: !config, onChange: function (e) { writeSlider('bubbleScaleRatio', Number(e.target.value)) } }),
        )
      : React.createElement(Field, { label: '气泡固定大小', hint: Math.round((v.bubbleFixedSize ?? 1) * 100) + '%', fieldStyle: subFieldStyle },
          React.createElement('input', { ...sliderEvents('bubbleFixedSize'), type: 'range', className: 'rm2-pet-settings-slider', min: 0.5, max: 2, step: 0.05, value: v.bubbleFixedSize ?? 1, disabled: !config, onChange: function (e) { writeSlider('bubbleFixedSize', Number(e.target.value)) } }),
        ),
    sizeMode('气泡宽度', 'bubbleAutoWidth', '按缩放前的尺寸设置，超出可见区域时自动收窄。'),
    sizing.bubbleAutoWidth
      ? sizeSlider('最大宽度', 'bubbleMaxWidth', 200, 600, 10)
      : sizeSlider('固定宽度', 'bubbleFixedWidth', 200, 600, 10),
    sizeMode('气泡高度', 'bubbleAutoHeight', '固定高度放不下内容时自动增高。'),
    sizing.bubbleAutoHeight
      ? sizeSlider('上下留白', 'bubblePaddingY', 4, 24, 1)
      : sizeSlider('固定高度', 'bubbleFixedHeight', 50, 150, 1),
    React.createElement('div', { style: { textAlign: 'right', padding: '8px 0' } },
      React.createElement('button', { type: 'button', className: 'rm2-pet-btn', disabled: !config, onClick: resetBubbleLayout }, '恢复气泡宽高默认值'),
    ),
    React.createElement(Field, { label: '透明度', hint: Math.round((v.opacity ?? 1) * 100) + '%' },
      React.createElement('input', { ...visualSlider('opacity'), type: 'range', className: 'rm2-pet-settings-slider', min: 0.3, max: 1, step: 0.05, value: v.opacity ?? 1, disabled: !config }),
    ),
    React.createElement(Field, { label: '角色左右镜像', hint: v.mirror === true ? '已镜像' : '正常方向' },
      React.createElement(Switch, { label: '角色左右镜像', checked: v.mirror === true, disabled: !config, onChange: function (val) { write('mirror', val) } }),
    ),
  )
  var petsTab = React.createElement('div', null,
    React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 } },
      React.createElement('span', { style: { fontWeight: 600 } }, '宠物列表'),
      React.createElement('span', { style: { fontSize: 12, opacity: 0.6 } }, '管理你的桌宠收藏'),
    ),
      error
        ? React.createElement('div', { role: 'alert' },
            React.createElement('span', null, error),
            React.createElement('button', { type: 'button', onClick: refresh, className: 'rm2-pet-btn', style: { marginLeft: 10 } }, '重试'),
          )
        : data === null
        ? React.createElement('p', { style: { opacity: 0.6, fontSize: 12 } }, '加载宠物列表中…')
        : React.createElement(React.Fragment, null,
            data.pets.map(function (pet) {
              var badge = petBadge(pet)
              return React.createElement('div', {
                key: pet.id,
                style: {
                  display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 8,
                  border: '1px solid ' + (pet.id === data.activePetId ? 'var(--dsw-alias-brand-primary, #526aa8)' : 'var(--dsw-alias-border-l2, #d8d8d8)'),
                  background: pet.id === data.activePetId ? 'rgba(82,106,168,.06)' : 'transparent',
                  marginBottom: 6,
                },
              },
                React.createElement('img', { src: gifUrl(pet.id, pet.previewMood || '06'), alt: pet.name, style: { width: 36, height: 36, borderRadius: 6, objectFit: 'cover' }, draggable: false }),
                React.createElement('div', { style: { flex: 1, minWidth: 0 } },
                  React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
                    // 名字本身就是改名入口：双击进入编辑。目录缺失的宠物不允许改名
                    // （PATCH /pets/:id 对不存在目录也会失败），保持纯文本展示。
                    pet.available
                      ? React.createElement(RenameButton, { pet: pet, refresh: refresh, busy: busy })
                      : React.createElement('strong', { style: { fontSize: 13 } }, pet.name),
                    React.createElement('span', {
                      style: {
                        fontSize: 11, padding: '1px 8px', borderRadius: 999,
                        border: '1px solid ' + (pet.available && pet.complete ? 'var(--dsw-alias-border-l2, #d8d8d8)' : 'var(--dsw-alias-label-error, #c0392b)'),
                        color: pet.available && pet.complete ? 'inherit' : 'var(--dsw-alias-label-error, #c0392b)',
                      },
                    }, badge),
                    React.createElement('span', { style: { fontSize: 11, opacity: 0.5, fontFamily: 'monospace' } }, pet.id),
                  ),
                  React.createElement('div', { style: { display: 'flex', gap: 6, marginTop: 4 } },
                    pet.id !== data.activePetId && pet.available && pet.complete
                      ? React.createElement('button', {
                          type: 'button', disabled: busy, className: 'rm2-pet-btn',
                          onClick: function () { void patchPet(pet.id, { active: true }).then(function (result) { if (result) refresh() }) },
                        }, '设为当前')
                      : null,
                  ),
                ),
                React.createElement(Switch, {
                  label: '启用' + pet.name, checked: pet.enabled === true,
                  disabled: !pet.available || busy,
                  onChange: function (val) {
                    void patchPet(pet.id, { enabled: val }).then(function (result) { if (result) refresh() })
                  },
                }),
              )
            }),
            data.pets.length === 0 ? React.createElement('p', { style: { opacity: 0.7, fontSize: 12 } }, '还没有任何宠物。先添加一只吧！') : null,
            React.createElement(AddPetForm, { refresh: refresh }),
          ),
  )
  // 消息气泡滑块：0 = 关闭（状态与用量都隐藏）；中间 = 空闲收起秒数；最右 = 常驻。
  // 用一个控件同时表达「显示/关闭 + 收起时间」，与页面内右键菜单的滑块语义一致。
  var BUBBLE_SLIDER_MAX = 120
  function bubbleMasterValue(current) {
    if (current.showBubble === false) return 0
    var sec = Number(current.bubbleIdleSec)
    // 0 与 120 都视为常驻：120 是旧 schema 允许的边界值，统一解释避免「显示 115
    // 秒但实际按 120 秒计时」的分叉。
    if (!isFinite(sec) || sec <= 0 || sec >= BUBBLE_SLIDER_MAX) return BUBBLE_SLIDER_MAX
    return Math.min(BUBBLE_SLIDER_MAX - 5, Math.max(5, sec))
  }
  function bubbleMasterLabel(current) {
    var value = bubbleMasterValue(current)
    if (value === 0) return '关闭'
    if (value === BUBBLE_SLIDER_MAX) return '常驻'
    return value + ' 秒'
  }
  function writeBubbleMaster(value) {
    // 本地先更新（滑块与右侧标签跟手），写回合并成一次请求，避免拖到 0 时排在
    // 几十个串行写入之后才生效。
    var fields
    if (value === 0) {
      fields = { showBubble: false }
    } else {
      fields = { showBubble: true, bubbleIdleSec: value === BUBBLE_SLIDER_MAX ? 0 : value }
      // 两个内容开关都关着时，从 0 拖回非 0 需要同时恢复「状态」——否则 showBubble
      // 虽然是 true，但没有可显示的内容，滑块显示秒数却看不到气泡。
      if (v.showBubbleStatus === false && v.showBubbleUsage !== true) fields.showBubbleStatus = true
    }
    writeSettings('bubbleMaster', fields, true)
  }
  function toggleBubble(key, value, otherOn) {
    var fields = { [key]: value }
    if (value || !otherOn) fields.showBubble = value
    writeSettings('bubbleMaster', fields)
  }

  var helpLabel = '如何获取 DEEPSEEK_PLATFORM_TOKEN'
  var helpButton = React.createElement('button', {
    type: 'button', 'aria-label': helpLabel, title: primitives?.Tooltip ? undefined : helpLabel,
    onClick: function (e) { e.stopPropagation(); setTokenHelpOpen(true) },
    style: { width: 18, height: 18, padding: 0, borderRadius: '50%', border: '1px solid var(--dsw-alias-border-l2, #b8b8b8)', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: 12 },
  }, '?')
  var credentialLabel = credential?.configured
    ? '凭据中心：已配置' + (credential.source ? '（' + credential.source + '）' : '')
    : '凭据中心：未配置'
  var credentialDisabled = !config || v.showBubbleUsage !== true || credBusy || credential?.writable === false
  var behaviorTab = React.createElement('div', null,
    React.createElement(Field, { label: '启用桌宠', hint: '关闭后宠物立即隐藏。' },
      React.createElement(Switch, { label: '启用桌宠', checked: v.enabled !== false, disabled: !config, onChange: function (val) { write('enabled', val) } }),
    ),
    React.createElement(Field, {
      label: '锁定位置', hint: '开启后宠物不可拖动。',
      action: React.createElement(primitives?.Button || 'button', {
        type: 'button', disabled: !config, className: primitives?.Button ? undefined : 'rm2-pet-btn',
        onClick: function () {
          writeSettings('position', {
            posX: null, posY: null, posRelX: null, posRelY: null,
            posAnchorX: null, posGapX: null, posAnchorY: null, posGapY: null,
            desktopX: null, desktopY: null,
          })
        },
      }, '重置位置'),
    },
      React.createElement(Switch, { label: '锁定位置', checked: v.locked === true, disabled: !config, onChange: function (val) { write('locked', val) } }),
    ),
    React.createElement(Field, { label: '单击桌宠跳转待处理会话', hint: '有审批、计划审核或提问时打开最上方的会话，仍需手动确认。' },
      React.createElement(Switch, { label: '单击桌宠跳转待处理会话', checked: v.openRequestOnClick !== false, disabled: !config, onChange: function (val) { write('openRequestOnClick', val) } }),
    ),
    React.createElement(Field, { label: '暂停动画', hint: '暂停 GIF 动画，宠物保持当前帧静止。' },
      React.createElement(Switch, { label: '暂停动画', checked: v.paused === true, disabled: !config, onChange: function (val) { write('paused', val) } }),
    ),
    React.createElement(Field, { label: '隐藏桌宠', hint: '隐藏宠物。右键菜单里没有这一项（关掉就没入口了），要恢复请回这里关闭开关。' },
      React.createElement(Switch, { label: '隐藏桌宠', checked: v.hidden === true, disabled: !config, onChange: function (val) { write('hidden', val) } }),
    ),
    React.createElement(Field, { label: '响应子 Agent', hint: '默认只跟随顶层任务，避免状态过度跳动。' },
      React.createElement(Switch, { label: '响应子 Agent', checked: v.includeSubagents === true, disabled: !config, onChange: function (val) { write('includeSubagents', val) } }),
    ),
    // ---- 消息气泡（显示开关 + 空闲收起时间合一）----
    React.createElement(Field, {
      label: '消息气泡',
      hint: React.createElement(React.Fragment, null,
        '0 = 关闭（状态与用量气泡都隐藏）；中间为空闲收起秒数；最右 = 常驻。',
        React.createElement('br'),
        '单击宠物可展开，有活动会话自动展开。',
      ),
    },
      React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
        React.createElement('span', { style: { minWidth: 42, textAlign: 'right', fontSize: 12, opacity: 0.75 } }, bubbleMasterLabel(v)),
        React.createElement('input', {
          type: 'range', className: 'rm2-pet-settings-slider', min: 0, max: 120, step: 5,
          ...sliderEvents('bubbleMaster'),
          value: bubbleMasterValue(v), disabled: !config, style: { flex: 1 },
          onChange: function (e) { writeBubbleMaster(Number(e.target.value)) },
        }),
      ),
    ),
    // 气泡子项（始终展开）
    React.createElement('div', { style: { marginLeft: 20, display: 'grid', gap: 8 } },
      React.createElement(Field, { label: '状态', hint: '在气泡中显示会话状态（阶段/待办/进度）。' },
        React.createElement(Switch, { label: '状态', checked: v.showBubbleStatus !== false, disabled: !config, onChange: function (val) {
          toggleBubble('showBubbleStatus', val, v.showBubbleUsage === true)
        } }),
      ),
      React.createElement(Field, { label: '用量', hint: '显示 DeepSeek 登录账号或 API 密钥的余额与今日消耗。', fieldStyle: { borderBottom: 'none' } },
        React.createElement(Switch, { label: '用量', checked: v.showBubbleUsage === true, disabled: !config, onChange: function (val) {
          toggleBubble('showBubbleUsage', val, v.showBubbleStatus !== false)
        } }),
      ),
      // 用量模式（用量子项下方，分割线上方）
      React.createElement('div', { style: { marginLeft: 16, paddingTop: 8, borderTop: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.06))', display: 'grid', gap: 6 } },
        React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } },
          React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
            React.createElement('span', { style: { fontSize: 12, opacity: v.showBubbleUsage === true ? 1 : 0.4 } }, '用量模式'),
            v.usageMode === 'token'
              ? primitives?.Tooltip
                ? React.createElement(primitives.Tooltip, { label: helpLabel, side: 'top', portal: true }, helpButton)
                : helpButton
              : null,
          ),
          React.createElement('select', {
            value: v.usageMode === 'token' ? 'token' : 'ledger',
            disabled: !config || v.showBubbleUsage !== true,
            onChange: function (e) { write('usageMode', e.target.value) },
            style: { padding: '4px 8px', width: 160, borderRadius: 6, border: '1px solid var(--dsw-alias-border-l2, #d8d8d8)', background: 'var(--dsw-alias-bg-layer-2, transparent)', cursor: config && v.showBubbleUsage === true ? 'pointer' : 'default', fontSize: 12, fontFamily: 'inherit', color: 'var(--dsw-alias-label-primary, inherit)', opacity: v.showBubbleUsage === true ? 1 : 0.4 },
          },
            React.createElement('option', { value: 'ledger' }, '小鲸鱼记账（免令牌）'),
            React.createElement('option', { value: 'token' }, '实时·令牌（精确）')
          ),
        ),
        React.createElement('p', { style: { margin: 0, opacity: v.showBubbleUsage === true ? 0.5 : 0.25, fontSize: 11 } },
          v.usageMode === 'token'
            ? '直连平台用量接口，精确。令牌存放在 DSH 凭据中心（DEEPSEEK_PLATFORM_TOKEN）。'
            : '记账靠余额差值累计，有误差，免令牌。'
        ),
        // 令牌配置（仅 token 模式且用量开启时显示）
        v.usageMode === 'token' && v.showBubbleUsage === true
          ? credential === null
            ? React.createElement('p', { style: { margin: 0, opacity: 0.5, fontSize: 11 } }, '读取凭据状态…')
            : credential.available
            ? React.createElement('div', { style: { display: 'grid', gap: 6 } },
                primitives?.SettingsSecretField
                  ? React.createElement(primitives.SettingsSecretField, {
                      id: sectionId + '-platform-token', label: '平台令牌', hint: '只在点击保存后写入凭据中心。',
                      text: credValue, configured: credential.configured, stateLabel: credentialLabel,
                      disabled: credentialDisabled, onEdit: setCredValue,
                    })
                  : React.createElement('label', { style: { display: 'grid', gap: 6 } }, credentialLabel,
                      React.createElement('input', {
                        type: 'password', autoComplete: 'new-password', value: credValue, disabled: credentialDisabled,
                        placeholder: credential.configured ? '重新输入以替换' : 'DEEPSEEK_PLATFORM_TOKEN',
                        onChange: function (e) { setCredValue(e.target.value) }, className: 'rm2-pet-input',
                      })),
                React.createElement('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 6 } },
                  credential.configured
                    ? React.createElement('button', {
                        type: 'button', className: 'rm2-pet-btn', style: { fontSize: 12, padding: '3px 10px' },
                        disabled: !config || credBusy || credential.writable === false,
                        onClick: clearCredential,
                      }, credBusy ? '处理中…' : '清除')
                    : null,
                  React.createElement('button', {
                    type: 'button', className: 'rm2-pet-btn rm2-pet-btn-primary', style: { fontSize: 12, padding: '3px 10px' },
                    disabled: credentialDisabled || !String(credValue || '').trim(),
                    onClick: saveCredential,
                  }, credBusy ? '保存中…' : '保存'),
                ),
                credError
                  ? React.createElement('small', { role: 'alert', style: { color: 'var(--dsw-alias-label-error, #c0392b)', fontSize: 12 } }, credError)
                  : null,
                React.createElement('p', { style: { margin: 0, opacity: 0.5, fontSize: 11 } },
                  '令牌写入 ~/.dsh/.credentials.yaml，不再进插件配置；旧配置里的值会在插件启动时自动迁移。'),
              )
            : React.createElement('p', { style: { margin: 0, opacity: 0.6, fontSize: 11, lineHeight: 1.6 } },
                '宿主未提供凭据中心接口，无法在这里配置平台令牌。请检查 DSH 版本，并确认 remotes 组件已启用。',
              )
          : null,
      ),
    ),
    // ---- 用量模式已移入气泡子项 ----
  )
  /** 一行运行时目录：标题 + 路径 + 占用 + 清理按钮。 */
  var runtimeRow = function (label, info, target) {
    var exists = info && info.exists === true
    return React.createElement('div', { style: { display: 'grid', gap: 3 } },
      React.createElement('div', { style: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 } },
        React.createElement('span', { style: { fontSize: 12 } }, label),
        React.createElement('span', { style: { fontSize: 11, opacity: 0.6 } },
          exists ? formatBytes(info.bytes) + ' · ' + info.files + ' 个文件' : '未安装'),
      ),
      React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
        React.createElement('code', {
          title: info && info.path,
          style: {
            flex: 1, minWidth: 0, fontSize: 11, opacity: 0.7, overflow: 'hidden',
            textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
          },
        }, (info && info.path) || ''),
        React.createElement('button', {
          type: 'button',
          className: 'rm2-pet-btn',
          style: { fontSize: 12, padding: '3px 10px', flexShrink: 0 },
          disabled: !exists || !!runtimeBusy || (desktopStatus === null ? runtime.desktopRunning : desktopStates[desktopStatus]?.busy === true),
          onClick: function () { clearRuntimeDir(target) },
        }, runtimeBusy === target ? '清理中…' : '清除'),
      ),
    )
  }
  var preferDesktop = desktopStatus === null ? v.desktopMode === true : desktopStatus !== 'off'
  var desktopTab = React.createElement('div', null,
    React.createElement(Field, { label: '桌面悬浮模式', hint: '开启后优先使用独立置顶窗口，窗口就绪前保留网页宠物。' },
      React.createElement(Switch, { label: '桌面悬浮模式', checked: preferDesktop, disabled: !config, onChange: function (val) { write('desktopMode', val) } }),
    ),
    preferDesktop
      ? React.createElement('div', { role: 'status', style: { marginTop: 8, fontSize: 12 } },
          desktopStates[desktopStatus]?.label || '正在读取窗口状态',
          desktopStates[desktopStatus]?.retryable ? React.createElement('button', {
            type: 'button', className: 'rm2-pet-btn', style: { marginLeft: 8 },
            onClick: function () {
              setRuntimeMsg(null)
              retryDesktop().then(function (ok) {
                if (!ok) setRuntimeMsg({ tone: 'error', text: '重试请求失败，请检查 DSH 连接。' })
              })
            },
          }, '重试') : null,
        )
      : null,
    // ---- 桌面运行时（缓存路径 / 占用 / 清理）----
    React.createElement('div', { style: { marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.06))', display: 'grid', gap: 8 } },
      React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
        React.createElement('span', { style: { fontSize: 13, fontWeight: 600 } }, '桌面运行时'),
        React.createElement('span', { style: { fontSize: 11, opacity: 0.55 } }, '（Electron 与窗口数据，只影响桌面悬浮）'),
      ),
      React.createElement('p', { style: { margin: 0, opacity: 0.6, fontSize: 11, lineHeight: 1.6 } },
        '运行时缓存在插件包外，插件更新不会删除它；清理后下次开启桌面悬浮会重新下载约 220 MB。'
      ),
      !runtime
        ? React.createElement('button', {
            type: 'button', className: 'rm2-pet-btn', style: { fontSize: 12, padding: '4px 12px', justifySelf: 'start' },
            onClick: refreshRuntime,
          }, '读取运行时信息')
        : React.createElement('div', { style: { display: 'grid', gap: 10 } },
            runtimeRow('Electron 运行时缓存', runtime.cache, 'cache'),
            runtimeRow('窗口数据（userData）', runtime.userData, 'userData'),
            desktopStatus === 'ready'
              ? React.createElement('p', { style: { margin: 0, opacity: 0.6, fontSize: 11 } },
                  '当前桌面悬浮窗正在运行，需先关闭桌面模式才能清理运行时或窗口数据。')
              : null,
            runtimeMsg
              ? React.createElement('small', {
                  role: 'alert',
                  style: { fontSize: 12, color: runtimeMsg.tone === 'error' ? 'var(--dsw-alias-label-error, #c0392b)' : 'var(--dsw-alias-state-success-primary, #2e8b57)' },
                }, runtimeMsg.text)
              : null,
          ),
    ),
  )
  var aboutTab = React.createElement('div', null,
    React.createElement('p', { style: { margin: '0 0 12px', opacity: 0.7 } }, '检查是否有新版本可用，或执行增量更新。'),
    React.createElement('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } },
      React.createElement('span', { style: { fontSize: 13 } }, '当前版本：'),
      React.createElement('span', { style: { fontWeight: 600 } }, currentVersion),
      updMsg === 'has-update'
        ? null
        : React.createElement('button', {
            type: 'button', disabled: updChecking, className: 'rm2-pet-btn', style: { fontSize: 13, padding: '6px 14px' },
            onClick: checkUpdate,
          }, updChecking ? '检查中…' : (updMsg === 'latest' ? '重新检查' : '检查更新')),
    ),
    updMsg === 'checking'
      ? React.createElement('p', { style: { margin: '10px 0 0', opacity: 0.6, fontSize: 12, color: 'var(--dsw-alias-label-tertiary, #6f7c99)' } }, '正在检查更新…')
      : updMsg === 'latest'
      ? React.createElement('p', { style: { margin: '10px 0 0', fontSize: 12, color: 'var(--dsw-alias-state-success-primary, #2e8b57)' } }, '当前已是最新版本。')
      : updMsg === 'no-release'
      ? React.createElement('p', { style: { margin: '10px 0 0', fontSize: 12, opacity: 0.7 } }, '仓库还没有发布过任何版本，无可检查的更新。')
      : updMsg === 'has-update'
      ? updInfo && updInfo.needsCleanReinstall
        ? React.createElement('div', { style: { margin: '10px 0 0' } },
            React.createElement('p', { style: { margin: '0 0 6px', fontSize: 13 } }, '发现新版本 ' + updInfo.latest + '。'),
            React.createElement('p', { style: { margin: '0 0 10px', fontSize: 13, lineHeight: 1.6 } },
              '你的版本低于 0.3.0，0.3.0 起包名已变更，无法自动增量更新。请先彻底卸载旧版本，再重新安装 dsh-pet-remielle。'),
            React.createElement('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
              React.createElement('button', {
                type: 'button', className: 'rm2-pet-btn', style: { fontSize: 13, padding: '6px 14px' },
                onClick: function () { window.open('https://github.com/Gin-7/dsh-pet-remielle#升级', '_blank') },
              }, '查看升级说明'),
            ),
          )
        : React.createElement('div', { style: { margin: '10px 0 0' } },
            React.createElement('p', { style: { margin: '0 0 6px', fontSize: 13 } }, '发现新版本 ' + (updInfo ? updInfo.latest : '') + '，可一键更新。'),
            updInfo && updInfo.notes
              ? React.createElement('div', { className: 'rm2-md', style: { margin: '0 0 10px', maxHeight: 200, overflow: 'auto', background: 'var(--dsw-alias-bg-layer-2, rgba(103,126,183,.07))', border: '1px solid var(--dsw-alias-border-l2,#d8d8d8)', borderRadius: 8, padding: '8px 10px', fontSize: 12, lineHeight: 1.55 }, dangerouslySetInnerHTML: { __html: renderMarkdown(updInfo.notes) } })
              : null,
            React.createElement('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
              React.createElement('button', {
                type: 'button', className: 'rm2-pet-btn rm2-pet-btn-primary', style: { fontSize: 13, padding: '6px 14px' },
                onClick: function () { openUpdateCard() },
              }, '一键更新'),
              React.createElement('button', {
                type: 'button', className: 'rm2-pet-btn', style: { fontSize: 13, padding: '6px 14px' },
                onClick: function () { window.open('https://github.com/Gin-7/dsh-pet-remielle', '_blank') },
              }, '去 GitHub 查看'),
            ),
          )
      : updMsg && updMsg.indexOf('error') === 0
      ? React.createElement('div', { style: { margin: '10px 0 0', fontSize: 12 } },
          React.createElement('p', { role: 'status' }, updMsg === 'error' ? '检查更新失败，请稍后重试。' : updMsg.slice(6)),
          clientService(pluginCtx, 'pluginNavigation')?.openBundle
            ? React.createElement('button', { type: 'button', className: 'rm2-pet-btn', onClick: openOfficialBundle }, 'DSH 插件页面')
            : null,
        )
      : null,
    React.createElement('p', { style: { margin: '14px 0 0', opacity: 0.5, fontSize: 12 } },
      '更新完成后请查看生效提示。只有提示需要重启时，才需重启 DSH。'),
    // 反馈区（原独立"反馈"标签页并入"关于"）；版本号已在上方展示，不再重复
    React.createElement('div', { style: { marginTop: 16, paddingTop: 12, borderTop: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.06))' } },
      React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 } },
        React.createElement('span', { style: { fontWeight: 600 } }, '反馈'),
        React.createElement('span', { style: { fontSize: 12, opacity: 0.6 } }, '遇到问题或有建议？'),
      ),
      React.createElement('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
        React.createElement('button', {
          type: 'button', className: 'rm2-pet-btn', style: { fontSize: 13, padding: '6px 14px' },
          onClick: function () { window.open('https://github.com/Gin-7/dsh-pet-remielle/issues/new?template=bug_report.yml', '_blank') },
        }, '提交 Bug'),
        React.createElement('button', {
          type: 'button', className: 'rm2-pet-btn', style: { fontSize: 13, padding: '6px 14px' },
          onClick: function () { window.open('https://github.com/Gin-7/dsh-pet-remielle/issues/new?template=feature_request.yml', '_blank') },
        }, '功能建议'),
      ),
    ),
  )
  var tabContent = tab === 'appearance' ? appearanceTab : tab === 'pets' ? petsTab : tab === 'behavior' ? behaviorTab : tab === 'desktop' ? desktopTab : aboutTab
  return React.createElement('section', { style: sectionStyle, 'data-testid': 'dsh-pet-remielle-pets-section' },
    embedded ? null : React.createElement('h3', { style: { margin: 0, fontSize: 15 } }, '宠物管理'),
    tabBar,
    configError[0] ? primitives?.Toast
      ? React.createElement(primitives.Toast, { text: configError[0], onDone: function () { configError[1]('') } })
      : React.createElement('small', { role: 'alert' }, configError[0]) : null,
    configState[0] && !writable[0] ? React.createElement('small', { role: 'status' }, '当前设置暂不可写。') : null,
    primitives?.SegmentedTabs ? tabItems.map(function (item) {
      return React.createElement('div', {
        key: item.value, role: 'tabpanel', id: item.panelId, 'aria-labelledby': item.id, hidden: tab !== item.value,
      }, tab === item.value ? tabContent : null)
    }) : tabContent,
    tokenHelpOpen ? React.createElement(TokenHelp, { close: function () { setTokenHelpOpen(false) } }) : null,
  )
}

function TokenHelp({ close }) {
  var title = '如何获取 DEEPSEEK_PLATFORM_TOKEN'
  var content = React.createElement('div', { style: { lineHeight: 1.7 } },
    React.createElement('ol', { style: { margin: '0 0 12px', paddingLeft: 20 } },
      React.createElement('li', null, '用浏览器登录 platform.deepseek.com。'),
      React.createElement('li', null, '按 F12 打开开发者工具 → Application（应用程序）→ Local Storage → https://platform.deepseek.com。'),
      React.createElement('li', null, '找到 userToken，复制它的值，粘贴到上面的输入框。'),
    ),
    React.createElement('p', { style: { margin: '0 0 12px', opacity: 0.6, fontSize: 12 } }, '提示：该令牌为平台登录会话凭证，可能有时效，失效后需重新获取；请勿外传，建议定期重新登录平台以轮换令牌。'),
  )
  if (primitives?.Modal) {
    return React.createElement(primitives.Modal, {
      open: true, onClose: close, title: title, closeLabel: '关闭',
      footer: React.createElement(primitives.Button || 'button', { type: 'button', onClick: close }, '关闭'),
    }, content)
  }
  return React.createElement('div', {
    style: { position: 'fixed', inset: 0, zIndex: 2147483400, background: 'rgba(15,20,35,.45)', display: 'grid', placeItems: 'center', padding: 20 },
    onClick: close,
  },
    React.createElement('div', {
      role: 'dialog', 'aria-label': title,
      style: { background: 'var(--dsw-alias-bg-layer-2,#fff)', borderRadius: 12, padding: 20, maxWidth: 440, maxHeight: '82vh', overflow: 'auto' },
      onClick: function (e) { e.stopPropagation() },
    },
      React.createElement('h4', null, title),
      content,
      React.createElement('button', { type: 'button', className: 'rm2-pet-btn', onClick: close }, '关闭'),
    ),
  )
}

/** ---------- floating pet (plain DOM) ---------- */

// 同一页面只允许一只宠物：DSH Desktop 实测会出现「同一渲染器里挂出两个客户端」
// （切换模式后同页两只网页宠物，各自 SSE/计时器都活着）。挂载前先调上一实例的
// 收尾钩子；跨 bundle 副本拿不到包内闭包，再由 sweepStaleInstances() 兜底清节点，
// 旧实例下次轮询发现世代号过期后自拆（断 SSE、清监听）。
var activePet = null

function mountPet(ctx) {
  function optionalService(name) { return clientService(ctx, name) }
  // 一个页面只允许一只宠物：热重载会重新求值本模块，旧实例可能没等到 teardown。
  // 新实例挂载时清掉旧节点；旧实例下次轮询发现世代过期后自拆（断 SSE、清监听）。
  var generation = (window.__rm2PetGeneration || 0) + 1
  window.__rm2PetGeneration = generation
  function sweepStaleInstances() {
    var selectors = ['[data-rm2-pet-root]', '[data-rm2-pet-css]', '.rm2-pet-menu', '.rm2-pet-pic', '.rm2-pet-tip', '.rm2-pet-confirm-overlay']
    for (var i = 0; i < selectors.length; i++) {
      var nodes = document.querySelectorAll ? document.querySelectorAll(selectors[i]) : []
      for (var j = 0; j < nodes.length; j++) {
        var node = nodes[j]
        if (node && node.parentNode && typeof node.remove === 'function') node.remove()
      }
    }
  }
  sweepStaleInstances()
  // 余额控制器：幂等加载共享客户端脚本（加载失败时移除失效标签，允许下次重试）
  if (!window.__petBalance && !document.querySelector('script[src*="balance-widget.js"]')) {
    var balanceScript = document.createElement('script')
    balanceScript.src = '/plugins/dsh-pet-remielle/balance-widget.js'
    balanceScript.async = true
    balanceScript.onerror = function () { if (balanceScript.parentNode) balanceScript.parentNode.removeChild(balanceScript) }
    document.head.appendChild(balanceScript)
  }
  var root = mk('div', 'position:fixed;right:20px;bottom:20px;z-index:2147483000;pointer-events:auto;user-select:none;display:none;')
  root.setAttribute('data-rm2-pet-root', '')
  var dock = mk('div', 'position:relative;display:inline-block;cursor:grab;touch-action:none;')
  dock.title = '拖动我 · 点击互动 · 右键菜单'
  dock.tabIndex = 0
  dock.setAttribute('aria-haspopup', 'menu')
  var img = mk('img', 'width:180px;height:auto;pointer-events:none;display:none;')
  img.alt = '桌宠'
  img.draggable = false
  var bubble = mk('div', 'display:none;')
  // 单气泡（余额页）：复用状态卡 top 的视觉（粗边框/阴影/字重），外观与对话卡一致
  bubble.className = 'rm2-pet-bubble top'
  // 空 title 截断祖先 dock 的原生提示，避免余额页圆点露出边框时冒出「拖动我…」
  bubble.title = ''
  var bubbleTitle = mk('div', '')
  bubbleTitle.className = 'rm2-pet-bubble-title'
  var bubbleDetail = mk('div', '')
  bubbleDetail.className = 'rm2-pet-bubble-detail'
  bubble.appendChild(bubbleTitle)
  bubble.appendChild(bubbleDetail)
  // 堆叠会话卡（状态页）：每会话一张可读卡 + 一张 +N 背板卡
  var bubbleStack = mk('div', 'display:none;')
  bubbleStack.className = 'rm2-pet-bubbles'
  bubbleStack.title = ''
  // 翻页圆点（单个：点击在状态↔余额间切换）
  var bubbleDots = mk('div', '', '')
  bubbleDots.className = 'rm2-bubble-dots'
  bubbleDots.title = ''
  var bubbleDot = mk('div', '', '')
  bubbleDot.className = 'rm2-bubble-dot'
  bubbleDot.title = ''
  bubbleDots.appendChild(bubbleDot)
  bubble.appendChild(bubbleDots)
  // 气泡区域吞掉所有会冒泡到 dock 的桌宠交互事件：
  // pointerdown/mousedown（拖拽）、click（随机表情）、dblclick（双击画画）。
  // 状态页与余额页一致；气泡自身交互（翻页圆点、会话卡点击、滚轮翻页）
  // 在各自处理器里先行处理，不受影响；contextmenu 不拦截，右键气泡仍打开菜单。
  function swallowPetInteraction(el) {
    var types = ['pointerdown', 'mousedown', 'click', 'dblclick']
    for (var i = 0; i < types.length; i++) {
      el.addEventListener(types[i], function (e) { e.stopPropagation() })
    }
  }
  swallowPetInteraction(bubble)
  swallowPetInteraction(bubbleStack)
  // 自绘悬停提示浮层：原生 title 由系统渲染、不随 setZoomFactor 缩放，
  // 高 DPI 屏（200%）上文字过小。文本存卡片 dataset.rm2Tip，悬停时显示浮层。
  var petTip = null
  var petTipAnchor = null
  var __tip = window.__rm2PetTip
  if (!__tip) throw new Error('__rm2PetTip is missing: build-client.mjs pet-tip prepend was broken')
  // 取动态 GIF 当前帧（暂停冻结用）：桌面端同一份实现，见 src/gif-frame.cjs
  var __gifFrame = window.__rm2GifFrame
  if (!__gifFrame) throw new Error('__rm2GifFrame is missing: build-client.mjs gif-frame prepend was broken')
  __gifFrame.watch(img)
  // 气泡会话卡的标题节流、宽度测量与状态文案（审批 / 计划待审 / 完成）：
  // 桌面端同一份实现 src/bubble-title.cjs
  var __bubbleTitle = window.__rm2BubbleTitle
  if (!__bubbleTitle) throw new Error('__rm2BubbleTitle is missing: build-client.mjs bubble-title prepend was broken')
  var bubbleLayout = __bubbleTitle.createBubbleLayout(window, fitBubble)
  var bubbleIdle = __bubbleTitle.createBubbleIdle(window, bubbleStack, bubble, function (collapsed) {
    if (collapsed) hidePetTip()
  })
  var frontCard = null
  var petTipTimer = 0
  function hidePetTip() {
    petTipAnchor = null
    if (petTipTimer) {
      clearTimeout(petTipTimer)
      petTipTimer = 0
    }
    if (petTip) petTip.style.display = 'none'
  }
  function layoutPetTip(anchor, L, T, R, B) {
    return __tip.layoutPetTip(petTip, anchor, L, T, R, B)
  }
  function showPetTip(anchor, isRefresh) {
    var text = anchor && anchor.dataset ? anchor.dataset.rm2Tip : ''
    if (!text || bubbleIdle.collapsed || !__tip.isAnchorVisible(anchor)) { hidePetTip(); return }
    // 轮询/SSE 刷新若发现鼠标已不在锚点上（mouseleave 丢失），直接收起而不续命。
    if (isRefresh && typeof anchor.matches === 'function') {
      try { if (!anchor.matches(':hover')) { hidePetTip(); return } } catch (e) { /* stub/unsupported */ }
    }
    if (!petTip) {
      petTip = mk('div', '')
      petTip.className = 'rm2-pet-tip'
      document.body.appendChild(petTip)
    }
    petTip.textContent = text
    petTip.style.left = '-9999px'
    petTip.style.top = '0px'
    petTip.style.display = 'block'
    petTipAnchor = anchor
    // 截屏/拖窗口/切标签时不会触发 mouseleave，浮层会一直钉在屏幕上；
    // 除了 blur/visibility 监听，这里再加一道兜底计时，保证它总会消失。
    // 仅在新悬停时重置计时器：3s 轮询刷新只更新文案/位置，不无限续命 20s 兜底。
    if (!isRefresh || !petTipTimer) {
      if (petTipTimer) clearTimeout(petTipTimer)
      petTipTimer = setTimeout(function () {
        petTipTimer = 0
        hidePetTip()
      }, 20000)
    }
    var W = window.innerWidth || 1280
    var H = window.innerHeight || 800
    if (!layoutPetTip(anchor, 0, 0, W, H)) hidePetTip()
  }
  function refreshPetTip(anchor) {
    showPetTip(anchor, true)
  }
  function syncDotTip() {
    __tip.applyDotTip(bubbleDot, currentBubblePage, petTipAnchor, refreshPetTip)
  }
  function onDotLeave(e) {
    __tip.onDotLeave(e, bubbleDot, bubbleDots, showPetTip, hidePetTip)
  }
  function commitBackboardTarget(target, tip) {
    var el = bubbleEls.get(BUBBLE_BACKBOARD_ID)
    if (el && el.node) {
      el.node.dataset.rm2Tip = tip
      if (petTipAnchor === el.node) refreshPetTip(el.node)
    }
  }
  var currentBubblePage = 0
  function switchBubblePage(p) {
    currentBubblePage = p
    syncDotTip()
    // 两页都同步重渲：余额页不再等 widget 异步首帧——__petBalance 未就绪时，
    // 旧牌叠会残留到下一个轮询周期才消失
    if (lastSnapshot) updateBubble(lastSnapshot)
    if (p === 0) {
      balanceFrame = null
      balanceRequested = false
      if (window.__petBalance && window.__petBalance.showStatus) window.__petBalance.showStatus()
    } else if (p === 1 && window.__petBalance && window.__petBalance.showBalance) {
      window.__petBalance.showBalance()
    }
  }
  bubbleDot.addEventListener('click', function (e) { e.stopPropagation(); switchBubblePage(currentBubblePage === 0 ? 1 : 0) })
  bubbleDot.addEventListener('mouseenter', function (e) { if (e && e.stopPropagation) e.stopPropagation(); showPetTip(bubbleDot) })
  bubbleDot.addEventListener('mouseleave', onDotLeave)
  // 窗口失焦/切标签/滚动/点别处都可能跳过 mouseleave（截屏工具就是典型），
  // 统一在这些时机收起浮层，避免它钉在屏幕上。
  function hidePetTipOnLeave() { hidePetTip() }
  function hidePetTipOnVisibility() {
    if (document.visibilityState === 'hidden') hidePetTip()
  }
  window.addEventListener('blur', hidePetTipOnLeave)
  document.addEventListener('visibilitychange', hidePetTipOnVisibility)
  document.addEventListener('mouseleave', hidePetTipOnLeave)
  window.addEventListener('scroll', hidePetTipOnLeave, true)
  document.addEventListener('pointerdown', hidePetTipOnLeave, true)
  syncDotTip()
  // 状态牌叠与单气泡（余额页）都要接住滚轮：翻页，而不是冒泡到 dock 缩放桌宠
  function onBubbleWheel(e) {
    e.preventDefault(); e.stopPropagation()
    // 仅双开时翻页（单开时气泡 pointer-events:none，通常不会触发，这里双重保险）
    if (lastSnapshot) {
      var so = lastSnapshot.showBubble !== false && lastSnapshot.showBubbleStatus !== false
      var uo = lastSnapshot.showBubble !== false && lastSnapshot.showBubbleUsage === true
      if (!(so && uo)) return
    }
    hidePetTip()
    switchBubblePage(currentBubblePage === 0 ? 1 : 0)
  }
  bubble.addEventListener('wheel', onBubbleWheel, { passive: false })
  bubbleStack.addEventListener('wheel', onBubbleWheel, { passive: false })
  // Confirmation dialog
  var confirmOverlay = mk('div')
  confirmOverlay.className = 'rm2-pet-confirm-overlay'
  var confirmBox = mk('div')
  confirmBox.className = 'rm2-pet-confirm'
  var confirmTitle = mk('div', '', '开启桌面悬浮窗')
  confirmTitle.className = 'rm2-pet-confirm-title'
  var confirmBody = mk('div')
  confirmBody.className = 'rm2-pet-confirm-body'
  var confirmHideTimer
  var awaitingDownloadConfirmation = false
  var confirmProgress = mk('div')
  confirmProgress.style.cssText = 'display:none;margin:14px 0 0;'
  var confirmPctText = mk('div', '', '0%')
  confirmPctText.className = 'rm2-pet-dl-text'
  confirmPctText.style.cssText = 'margin-bottom:6px;'
  var confirmBar = mk('div')
  confirmBar.className = 'rm2-pet-dl-bar'
  confirmBar.style.cssText = 'width:100%;'
  var confirmFill = mk('div')
  confirmFill.className = 'rm2-pet-dl-bar-fill'
  confirmBar.appendChild(confirmFill)
  confirmProgress.appendChild(confirmPctText)
  confirmProgress.appendChild(confirmBar)
  var confirmActions = mk('div')
  confirmActions.className = 'rm2-pet-confirm-actions'
  var confirmCancel = mk('button', '', '取消')
  confirmCancel.className = 'rm2-pet-confirm-btn'
  var confirmOk = mk('button', '', '开始下载')
  confirmOk.className = 'rm2-pet-confirm-btn primary'
  confirmActions.appendChild(confirmCancel)
  confirmActions.appendChild(confirmOk)
  confirmBox.appendChild(confirmTitle)
  confirmBox.appendChild(confirmBody)
  confirmBox.appendChild(confirmProgress)
  confirmBox.appendChild(confirmActions)
  confirmOverlay.appendChild(confirmBox)
  document.body.appendChild(confirmOverlay)
  confirmCancel.addEventListener('click', function () {
    confirmOverlay.style.display = 'none'
    if (!awaitingDownloadConfirmation) return
    awaitingDownloadConfirmation = false
    fetch(DESKTOP_ENDPOINT + '/cancel-download', { method: 'POST' }).catch(function () {})
    patchConfig('desktopMode', false) // 取消 = 不启用桌面模式，开关回到关闭
  })
  confirmOk.addEventListener('click', function () {
    confirmOk.disabled = true
    confirmOk.textContent = '下载中…'
    confirmCancel.style.display = 'none'
    confirmProgress.style.display = 'block'
    fetch(DESKTOP_ENDPOINT + '/confirm-download', { method: 'POST' }).then(function (response) {
      if (!response.ok) throw new Error('下载请求已失效')
    }).catch(function () {
      if (!awaitingDownloadConfirmation) return
      confirmOk.disabled = false
      confirmOk.textContent = '开始下载'
      confirmCancel.style.display = ''
      confirmProgress.style.display = 'block'
      confirmPctText.textContent = '下载请求失败，请重试或取消。'
    })
  })
  var menu = mk('div', '')
  menu.className = 'rm2-pet-menu'
  var picEl = mk('canvas', 'position:fixed;right:24px;top:24px;z-index:2147483200;width:220px;height:auto;border-radius:10px;display:none;cursor:pointer;')
  picEl.className = 'rm2-pet-pic'
  picEl.title = '点击关闭'
  picEl.addEventListener('click', function () { picStop(); picEl.style.display = 'none' })
  var styleEl = document.createElement('style')
  styleEl.textContent = CSS
  styleEl.setAttribute('data-rm2-pet-css', '')

  dock.appendChild(img)
  dock.appendChild(bubble)
  dock.appendChild(bubbleStack)
  root.appendChild(dock)
  document.head.appendChild(styleEl)
  // 外壳未就绪时先挂到 body。React 只拥有空容器，重挂时移动原节点，
  // 不重建图片或 SSE 连接。确认框、提示仍独立浮在页面上层。
  function attachPetOverlay(node) {
    if (disposed || generation !== window.__rm2PetGeneration) return
    var parent = node || document.body
    for (var el of [picEl, root, menu]) {
      if (el.parentNode !== parent) parent.appendChild(el)
    }
  }
  attachPetOverlay(null)

  // ---- pet-local state ----
  var currentMood = '06'
  var displayedMood = null
  var currentPetId = DEFAULT_PET_ID
  var lastSnapshot = null
  var balanceFrame = null
  var balanceRequested = false
  var manualOverride = null
  var paused = false
  var hidden = true
  var lockedNow = false
  var petDragging = false
  function syncPetCursor() {
    // 按住期间保持握拳：快照 applyVisuals 每次都会走到这里，不能无条件打回 grab。
    dock.style.cursor = lockedNow ? 'default' : petDragging ? 'grabbing' : 'grab'
  }
  // ---- 页面内桌宠的位置记忆 ----
  // 锚点 = 最近的边 + 到它的像素距离（见 src/pet-pos.cjs）。换屏/改窗口后边距不变。
  var __pos = window.__rm2PetPos
  if (!__pos) throw new Error('__rm2PetPos is missing: build-client.mjs pet-pos prepend was broken')
  var posAnchor = null // { sideX, gapX, sideY, gapY } | null（null = 用 CSS 默认落点）
  var lastPositionKey
  var positionWrite
  var POSITION_HOLD_MS = 1500
  function petBoxSize() {
    var fallback = Math.round(180 * visual.getSnapshot().scale)
    return { w: root.offsetWidth || fallback, h: root.offsetHeight || fallback }
  }
  function viewportSize() {
    return { w: window.innerWidth || 1280, h: window.innerHeight || 800 }
  }
  function placeByAnchor() {
    if (!posAnchor) return
    var px = __pos.pxFromAnchor(posAnchor, viewportSize(), petBoxSize())
    root.style.right = 'auto'
    root.style.bottom = 'auto'
    root.style.left = px.x + 'px'
    root.style.top = px.y + 'px'
  }
  function displayPosition(anchor) {
    posAnchor = anchor
    if (anchor) placeByAnchor()
    else {
      root.style.left = ''
      root.style.top = ''
      root.style.right = '20px'
      root.style.bottom = '20px'
    }
    fitBubble()
  }
  function positionKey(snapshot) {
    return JSON.stringify([snapshot.posAnchorX, snapshot.posGapX, snapshot.posAnchorY, snapshot.posGapY,
      snapshot.posX, snapshot.posY, snapshot.posRelX, snapshot.posRelY])
  }
  // 拖动和重置都先预览。旧写入的迟到结果不能回滚后一次拖动，冲突则跟随最新宿主快照。
  async function writePosition(anchor, patch) {
    var previous = positionWrite?.until === Infinity ? positionWrite.previous : posAnchor
    var write = positionWrite = {
      key: positionKey(patch), previous: previous, before: positionKey(lastSnapshot || {}), until: Infinity,
    }
    displayPosition(anchor)
    var saved = await patchConfigFields(patch)
    if (!disposed && positionWrite === write) {
      if (saved) write.until = Date.now() + POSITION_HOLD_MS
      else {
        positionWrite = null
        if (!petDragging) displayPosition(previous)
      }
      if (lastSnapshot) syncPosition(lastSnapshot)
    }
    return saved
  }
  /** 把实测落点折算成锚点并回写，迁移比例时一并清理旧字段。 */
  function saveAnchorAt(px, migration) {
    var anchor = __pos.anchorFromPx(px, viewportSize(), petBoxSize())
    var patch = {
      posX: Math.round(px.x),
      posY: Math.round(px.y),
      posAnchorX: anchor.sideX,
      posGapX: anchor.gapX,
      posAnchorY: anchor.sideY,
      posGapY: anchor.gapY,
    }
    if (migration === 'ratio') { patch.posRelX = null; patch.posRelY = null }
    if (migration) {
      // 自动迁移即使被只读表单拒绝，也继续展示原存档。
      displayPosition(anchor)
      void patchConfigFields(patch)
    } else void writePosition(anchor, patch)
  }
  function syncPosition(snapshot) {
    // 缺少位置字段的旧快照不表示重置。宿主显式下发 null 才恢复默认位置。
    if (petDragging || !('posAnchorX' in snapshot || 'posX' in snapshot || 'posRelX' in snapshot)) return
    var key = positionKey(snapshot)
    if (positionWrite) {
      if (positionWrite.until === Infinity) return
      if (positionWrite.key !== key && (lastPositionKey === key || positionWrite.before === key) && Date.now() < positionWrite.until) return
      positionWrite = null
    } else if (lastPositionKey === key) return
    lastPositionKey = key
    var saved = __pos.normalizeAnchor({
      sideX: snapshot.posAnchorX, gapX: snapshot.posGapX,
      sideY: snapshot.posAnchorY, gapY: snapshot.posGapY,
    })
    if (!saved && snapshot.posRelX != null && snapshot.posRelY != null) {
      var px = __pos.pxFromRatio(snapshot.posRelX, snapshot.posRelY, viewportSize(), petBoxSize())
      saveAnchorAt(px, 'ratio')
    } else if (!saved && snapshot.posX != null && snapshot.posY != null) {
      saveAnchorAt({ x: snapshot.posX, y: snapshot.posY }, 'absolute')
    } else {
      displayPosition(saved)
      if (saved && (snapshot.posRelX != null || snapshot.posRelY != null)) {
        void patchConfigFields({ posRelX: null, posRelY: null })
      }
    }
  }
  // 视口变化后按同一组边距重新落点。拖动中/隐藏中不插手（后者量不到尺寸，等显示时补）。
  function onViewportResize() {
    if (disposed) return
    if (petDragging || hidden || root.style.display === 'none') return
    placeByAnchor()
    fitBubble()
  }
  window.addEventListener('resize', onViewportResize)
  img.addEventListener('load', onViewportResize)
  var lastTurnEndShown = false
  var intervalId = 0
  var pulseFallbackTimer = 0
  var stream = null
  var disposed = false

  /** 镜像只作用于宠物图案本身（气泡、圆点不翻转）；applyVisuals 与 applyOffset 共用。 */
  function applyMirror(snapshot) {
    img.style.transform = snapshot && snapshot.mirror === true ? 'scaleX(-1)' : ''
  }

  // 每代只建一条队列，设置面板、菜单和滚轮共用。
  var visual = window.__rm2VisualSync.create({ save: saveConfig, refresh: poll })
  visual.subscribe(function (status) {
    if (disposed || !lastSnapshot || status === 'snapshot') return
    applyVisuals(lastSnapshot)
    fitBubble()
  })

  function fitBubble() {
    if (disposed || !lastSnapshot || hidden) return
    var container = currentBubblePage === 0 ? bubbleStack : bubble
    var card = container === bubble ? bubble : frontCard
    if (!card || container.style.display === 'none') return bubbleLayout.reset()
    var rect = dock.getBoundingClientRect()
    var zoom = __tip.bubbleZoomOf({ ...lastSnapshot, scale: visual.getSnapshot().scale })
    bubbleLayout.fit(container, card, lastSnapshot, zoom,
      { left: 0, top: 0, width: rect.width, bottom: rect.height },
      { left: -rect.left, top: -rect.top, right: window.innerWidth - rect.left, bottom: window.innerHeight - rect.top })
    if (petTipAnchor) refreshPetTip(petTipAnchor)
  }

  function applyVisuals(snapshot) {
    var { scale, opacity } = visual.getSnapshot()
    img.style.width = Math.round(180 * scale) + 'px'
    applyMirror(snapshot)
    img.style.opacity = String(opacity)
    menuSliders.scale?.(scale)
    menuSliders.opacity?.(opacity)
    lockedNow = snapshot.locked === true
    syncPetCursor()
    // 角色大小变了：按同一组边距重新落点，贴边放大也不会顶出去
    if (posAnchor && !petDragging && !hidden) placeByAnchor()
  }

  var prevBubbleVisible = false
  // 牌叠第二层假背板的固定 sessionId（不对应真实会话，仅承载 +N 与点击跳转）。
  var BUBBLE_BACKBOARD_ID = '__pet_backboard__'
  var BACKBOARD_TIP_DEBOUNCE_MS = 400
  var backboardStabilizer = __tip.createBackboardStabilizer(
    commitBackboardTarget,
    BACKBOARD_TIP_DEBOUNCE_MS,
    function (fn, ms) { return window.setTimeout(fn, ms) },
    function (timer) { window.clearTimeout(timer) },
  )
  var currentSessionId = undefined
  // 每个网页标签页独立的上报身份：隐藏页清除当前会话时不能抹掉另一页的选择。
  var currentSessionClientId = 'pet-tab-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2)
  var pageSuspended = false
  var bubbleEls = new Map() // sessionId -> { node, title, detail }
  // 排序逻辑与桌面悬浮窗共用 src/session-order.cjs（构建时由 scripts/build-client.mjs
  // 拼接到本文件之前）：审批 > 计划审核 > 等待回答 > 完成卡 > attention > 当前会话 > stateRank > updatedAt。
  var __order = window.__rm2SessionOrder
  // 构建脚本（build-client.mjs）必须把 session-order.cjs 拼接在本文件之前；
  // 拼接被破坏时这里早失败，错误信息可直接定位成因，而不是在首次排序时抛
  // TypeError 让整个宠物模块静默失效。
  if (!__order) throw new Error('__rm2SessionOrder is missing: build-client.mjs session-order prepend was broken')
  var attentionOf = __order.attentionOf
  var completionOf = __order.completionOf
  var targetSessionOf = __order.targetSessionOf
  var approvalOf = __order.approvalOf
  var planReviewOf = __order.planReviewOf
  var requestClick = __order.createRequestClick(window, openSession)
  // 当前会话上报：fire-and-forget，宿主按标签页存内存并随下次快照带出（空串=清除）。
  function isForegroundSurface() {
    if (pageSuspended) return false
    if (typeof document === 'undefined') return true
    if (document.visibilityState === 'hidden') return false
    return typeof document.hasFocus !== 'function' || document.hasFocus()
  }
  function activeGlobalPanel() {
    var layout = optionalService('layout')
    try {
      var info = layout && layout.panelInfo && typeof layout.panelInfo.getSnapshot === 'function'
        ? layout.panelInfo.getSnapshot()
        : undefined
      return !!info && info.activePanelId !== null && info.activePanelId !== undefined
    } catch (e) {
      return false
    }
  }
  function isViewingConversation() {
    return isForegroundSurface() && !activeGlobalPanel()
  }
  function reportCurrentSession(id) {
    if (disposed || !isViewingConversation()) return
    fetch(SESSION_CURRENT_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: id || '', clientId: currentSessionClientId }),
      keepalive: true,
    }).catch(function () {})
  }
  // 页面卸载、失焦或隐藏时清空**本标签页**的当前会话：否则直接关闭页面后桌面端
  // 残留陈旧的 currentSessionId，排序置顶与自动 ack 都会误判。sendBeacon（Blob
  // 指定 application/json）/fetch keepalive 保证卸载过程中请求仍能发出，两者都不可用
  // 时静默放弃；按 clientId 清除不会抹掉另一可见标签页的状态。
  function clearReportedCurrentSession() {
    if (disposed) return
    var body = JSON.stringify({ sessionId: '', clientId: currentSessionClientId })
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      if (navigator.sendBeacon(SESSION_CURRENT_ENDPOINT, new Blob([body], { type: 'application/json' }))) return
    }
    fetch(SESSION_CURRENT_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: body,
      keepalive: true,
    }).catch(function () {})
  }
  function onCurrentSessionFocus() {
    if (disposed) return
    if (currentSessionId) reportCurrentSession(currentSessionId)
    if (lastSnapshot) ackCurrentSessionCompletion(lastSnapshot)
  }
  function onCurrentSessionVisibilityChange() {
    if (disposed) return
    if (isViewingConversation()) {
      if (currentSessionId) reportCurrentSession(currentSessionId)
      if (lastSnapshot) ackCurrentSessionCompletion(lastSnapshot)
    } else {
      clearReportedCurrentSession()
    }
  }
  function suspendReports() {
    pageSuspended = true
    clearReportedCurrentSession()
    clearReportedHostTheme()
  }
  function restoreReports(event) {
    if (disposed || (!pageSuspended && !event.persisted)) return
    pageSuspended = false
    // 从浏览器往返缓存恢复时，主题和当前主视图可能已经变化，不能只等下一次心跳。
    try { hostColorScheme = colorScheme(optionalService('theme')?.getTheme?.()) } catch { hostColorScheme = '' }
    trackHostTheme()
    syncCurrentSession(true)
  }
  window.addEventListener('pagehide', suspendReports)
  window.addEventListener('pageshow', restoreReports)
  window.addEventListener('beforeunload', clearReportedCurrentSession)
  window.addEventListener('blur', clearReportedCurrentSession)
  window.addEventListener('focus', onCurrentSessionFocus)
  document.addEventListener('visibilitychange', onCurrentSessionVisibilityChange)
  // 宿主主题上报：桌面悬浮窗是独立 Electron 窗口，读不到这里的
  // body[data-ds-dark-theme]——它的菜单/气泡配色只能靠这条上报同步。不报的话它
  // 只能跟系统主题，宿主主题与系统不一致时两端菜单就是两种颜色（实测最常见的
  // 组合：系统深色 + DSH 浅色主题）。宿主只存内存并随快照带出，本地上报本身
  // fire-and-forget，不触发广播。
  var reportedHostTheme = ''
  var themeOff = null
  var hostColorScheme = ''
  function colorScheme(snapshot) {
    var value = snapshot?.active?.colorScheme
    return value === 'dark' || value === 'light' ? value : ''
  }
  function currentHostTheme() {
    if (hostColorScheme) return hostColorScheme
    var body = document.body
    if (!body || typeof body.hasAttribute !== 'function') return ''
    return body.hasAttribute('data-ds-dark-theme') ? 'dark' : 'light'
  }
  function hostThemeBody(theme) {
    return JSON.stringify({ theme: theme, clientId: currentSessionClientId })
  }
  function sendHostTheme(theme) {
    if (disposed) return
    fetch(THEME_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: hostThemeBody(theme),
      keepalive: true,
    }).catch(function () {})
  }
  function trackHostTheme() {
    if (disposed || pageSuspended) return
    var theme = currentHostTheme()
    if (!theme || theme === reportedHostTheme) return
    reportedHostTheme = theme
    sendHostTheme(theme)
  }
  // 卸载清空：网页关掉后桌面悬浮窗不该继续挂着宿主配色，应回落系统主题。
  // 同 currentSession：页面被杀时不会执行，宿主侧另有 TTL 兜底。
  function clearReportedHostTheme() {
    if (disposed) return
    reportedHostTheme = ''
    var body = hostThemeBody('')
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      if (navigator.sendBeacon(THEME_ENDPOINT, new Blob([body], { type: 'application/json' }))) return
    }
    fetch(THEME_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: body,
      keepalive: true,
    }).catch(function () {})
  }
  function watchHostTheme() {
    if (disposed || !document.body) return
    try {
      var theme = clientService(ctx, 'theme')
      if (theme?.getTheme && ctx.on) {
        hostColorScheme = colorScheme(theme.getTheme())
        themeOff = ctx.on('theme/change', function (snapshot) {
          hostColorScheme = colorScheme(snapshot)
          trackHostTheme()
        })
      }
    } catch (e) { hostColorScheme = '' }
    trackHostTheme()
    if (!hostColorScheme && typeof MutationObserver === 'function') {
      hostThemeMutationObserver = new MutationObserver(trackHostTheme)
      hostThemeMutationObserver.observe(document.body, {
        attributes: true,
        attributeFilter: ['data-ds-dark-theme'],
      })
    }
    // 心跳续期：宿主侧上报值带 TTL（页面被强杀时 pagehide 不执行，靠 TTL 兜底），
    // 只在变化时上报会让 TTL 到期后桌面窗静默回落系统主题，与网页端又不同色。
    hostThemeHeartbeatTimer = window.setInterval(function () {
      if (disposed || pageSuspended) return
      var theme = currentHostTheme()
      if (theme) sendHostTheme(theme)
      // 与主题共享心跳。reportCurrentSession 会排除失焦、隐藏和全局面板。
      if (currentSessionId) reportCurrentSession(currentSessionId)
    }, HOST_THEME_HEARTBEAT_MS)
    window.addEventListener('beforeunload', clearReportedHostTheme)
  }
  var hostThemeMutationObserver = null
  var hostThemeHeartbeatTimer = 0
  if (document.body) watchHostTheme()
  else document.addEventListener('DOMContentLoaded', watchHostTheme)
  var completionAckPending = new Set()
  function acknowledgeCompletion(sessionId, attempt) {
    if (disposed || !sessionId) return
    if (lastSnapshot?.sessions?.some(function (entry) { return entry.fromReading && targetSessionOf(entry) === sessionId })) {
      completionAckPending.delete(sessionId)
      return
    }
    var retry = attempt || 0
    if (retry === 0 && completionAckPending.has(sessionId)) return
    completionAckPending.add(sessionId)
    fetch(COMPLETION_ACK_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: sessionId }),
    }).then(function (response) {
      if (!response.ok) throw new Error('completion acknowledgement failed')
      completionAckPending.delete(sessionId)
    }).catch(function () {
      if (retry < 2) {
        window.setTimeout(function () { acknowledgeCompletion(sessionId, retry + 1) }, 250 * (retry + 1))
      } else {
        completionAckPending.delete(sessionId)
      }
    })
  }
  function acknowledgeCompletionAfterOpen(sessionId) {
    var attempts = 40
    var confirm = function () {
      if (disposed) return
      if (currentSessionIdOf() === sessionId) {
        acknowledgeCompletion(sessionId)
        return
      }
      if (attempts-- > 0) window.setTimeout(confirm, 50)
    }
    confirm()
  }
  /**
   * 「当前正在看的会话已完成」即已读。这是**副作用**，不能挂在渲染路径里：桌面模式下
   * applySnapshot 会因 `desktopActive` 提前 return（隐藏页面宠物），
   * 渲染连同 ack 一起被跳过，绿点就只剩手动点击才消。所以它在快照入口处独立执行。
   */
  function ackCurrentSessionCompletion(snapshot) {
    if (disposed || !isViewingConversation()) return
    var list = Array.isArray(snapshot && snapshot.sessions) ? snapshot.sessions : []
    var completions = list.filter(function (entry) { return entry && completionOf(entry) })
    if (!completions.length) return
    // 拿不到 currentSessionId 就不猜。「只有一张完成卡」并不等于「用户正在看它」：
    // 本函数在 apply() 里先于渲染跑，所以页面刚加载（或多标签互相覆盖）时
    // currentSessionId 还是上一帧的值，猜错等于静默吞掉一条用户没看过的提醒。
    //
    // 代价很短暂：currentSessionId 只有三处写入——挂载时同步赋值一次（早于第一条
    // SSE 快照），之后由 sessionList.subscribe → syncCurrentSession 维护；面板打开
    // 期间 currentSessionIdOf() 会让值悬空，面板关闭时 layout.panelInfo.subscribe
    // 的 reopened 分支强制重算补回。故此处不猜不会造成「提醒再也不自动消」。
    var target = currentSessionId
    if (!target) return
    for (var i = 0; i < completions.length; i++) {
      if (targetSessionOf(completions[i]) === target) {
        acknowledgeCompletion(target)
        return
      }
    }
  }

  var stopHandoff = null
  var stopPendingNavigation = null
  var clearWindowMarker = null
  var editEvents = ['input', 'change', 'drop']
  var pageEdited = false
  function cancelNavigation() {
    requestClick.cancel()
    stopPendingNavigation?.()
    stopHandoff?.()
    clearWindowMarker?.()
  }
  function noteEdit(event) {
    if (event.isTrusted) pageEdited = true
  }
  for (var editEvent of editEvents) document.addEventListener(editEvent, noteEdit, true)
  function hasPageWork() {
    if (pageEdited || activeGlobalPanel() || document.querySelector('[role="dialog"],dialog[open],iframe,[aria-busy="true"]')) return true
    for (var field of document.querySelectorAll('textarea,input:not([type]),input[type="text"],input[type="file"],[contenteditable="true"],[data-composer-input]')) {
      if (field.value || field.textContent?.trim() || field.querySelector('img,video,audio,[data-composer-chip]')) return true
    }
    return false
  }
  function pendingTarget(id) {
    return lastSnapshot?.openRequestOnClick !== false && lastSnapshot?.sessions?.some(function (entry) {
      return __order.requestSessionOf(entry) === id
    })
  }
  async function postWindow(data) {
    try {
      var reply = await fetch(SESSION_WINDOW_ENDPOINT, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(data),
      })
      return reply.ok && (await reply.json()).ok === true
    } catch { return false }
  }
  function handoffChannel(focusId, receive, onStop) {
    stopHandoff?.()
    var channel
    try { channel = new window.BroadcastChannel('rm2-window-' + focusId) } catch { return }
    var lifetime = 12000
    var expires = Date.now() + lifetime
    var timer = window.setTimeout(stop, lifetime)
    function stop() {
      if (stopHandoff !== stop) return
      window.clearTimeout(timer)
      window.removeEventListener('pagehide', stop)
      window.removeEventListener('pointerdown', stop, true)
      window.removeEventListener('keydown', stop, true)
      document.removeEventListener('visibilitychange', stop)
      channel.close()
      stopHandoff = null
      onStop?.()
    }
    stopHandoff = stop
    window.addEventListener('pagehide', stop)
    window.addEventListener('pointerdown', stop, true)
    window.addEventListener('keydown', stop, true)
    document.addEventListener('visibilitychange', stop)
    channel.onmessage = function (event) {
      if (disposed || Date.now() >= expires || stopHandoff !== stop) return stop()
      receive(event.data, channel, stop)
    }
    return channel
  }
  function offerWindow({ focusId, sessionId }) {
    if (document.visibilityState !== 'hidden' || !pendingTarget(sessionId)) return
    var agent = navigator.userAgent || ''
    var browser = /Edg\//.test(agent) ? 'edge' : /Firefox\//.test(agent) ? 'firefox'
      : /Chrome\//.test(agent) && !/OPR\/|Vivaldi\/|Electron\//.test(agent) && !navigator.brave ? 'chrome' : null
    if (!browser) return
    var preserve = hasPageWork()
    function canClose() {
      return window.history.length === 1 && !window.opener
    }
    var closeAllowed = !preserve && canClose()
    var sent = false
    var offer = handoffChannel(focusId, function (message, channel, stop) {
      if (document.visibilityState !== 'hidden' || !pendingTarget(sessionId)) return stop()
      if (message === 'ready' && !sent) {
        sent = true
        channel.postMessage({ sessionId, chrome: browser === 'chrome', closeAllowed })
        if (!closeAllowed) stop()
      } else if (message === 'shown' && sent) {
        stop()
        if (closeAllowed && canClose() && !hasPageWork()) window.close()
      }
    })
    if (!offer) return
    void postWindow({ browser, focusId })
    if (preserve) return function () {
      if (!sent && pendingTarget(sessionId)) openSession(sessionId)
    }
  }
  function receiveWindow() {
    var match = /^#rm2-window-([0-9a-f]{16})$/.exec(window.location?.hash)
    if (!match) return
    var focusId = match[1]
    try { window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search) } catch { return }
    handoffChannel(focusId, function (message, channel, stop) {
      var id = message?.sessionId
      if (typeof id !== 'string' || !id || !pendingTarget(id) || document.visibilityState === 'hidden') return stop()
      channel.onmessage = null
      var opened = false
      function targetVisible() {
        if (currentSessionIdOf() !== id || document.querySelector('[role="dialog"],dialog[open]')) return false
        for (var root of document.querySelectorAll('[data-conversation-session]')) {
          if (root.getAttribute('data-conversation-session') === id && !root.closest('[inert]') && root.getClientRects().length) return true
        }
        return false
      }
      async function confirm() {
        if (stopHandoff !== stop) return
        if (!isViewingConversation() || !pendingTarget(id)) return stop()
        if (!opened) {
          var sessions = ctx.sessions?.list?.getSnapshot()
          var workspaces = optionalService('workspaces')?.list?.getSnapshot()
          if ((sessions?.phase && sessions.phase !== 'ready') || (workspaces?.phase && workspaces.phase !== 'ready')
            || (document.readyState && document.readyState !== 'complete')) return window.setTimeout(confirm, 100)
          opened = true
          openSession(id)
          if (!message.closeAllowed) return stop()
        }
        if (!targetVisible()) return window.setTimeout(confirm, 100)
        if (message.chrome) {
          markBrowserWindow(focusId, null, true)
          if (!await postWindow({ focusId, verify: true })) return stop()
          if (stopHandoff !== stop || !isViewingConversation() || !pendingTarget(id) || !targetVisible()) return stop()
        }
        channel.postMessage('shown')
        stop()
      }
      if (message.chrome && !isForegroundSurface()) return markBrowserWindow(focusId, confirm, true)
      confirm()
    }, function () { clearWindowMarker?.() })?.postMessage('ready')
  }
  function markBrowserWindow(focusId, onRestore, newWindow) {
    var title = document.querySelector('title')
    if (!title) return
    clearWindowMarker?.()
    var marker = (newWindow ? ' [DSH-new-' : ' [DSH-') + focusId + ']'
    function mark() {
      if (!document.title.endsWith(marker)) document.title += marker
    }
    mark()
    var observer = new window.MutationObserver(mark)
    observer.observe(title, { childList: true, characterData: true, subtree: true })
    var checkRestore = !newWindow && onRestore && /Firefox\//.test(navigator.userAgent)
    var timer = window.setTimeout(clear, newWindow || checkRestore ? 3000 : 1800)
    async function onVisible() {
      if (document.visibilityState !== 'visible') return clear()
      if (!await postWindow({ focusId, verify: true })) return
      if (clearWindowMarker === clear && document.visibilityState === 'visible') restore()
    }
    function restore() {
      clear()
      onRestore?.()
    }
    if (!newWindow || onRestore) window.addEventListener('focus', restore)
    if (checkRestore) document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('pagehide', clear)
    function clear() {
      observer.disconnect()
      window.clearTimeout(timer)
      window.removeEventListener('focus', restore)
      if (checkRestore) document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('pagehide', clear)
      if (document.title.endsWith(marker)) document.title = document.title.slice(0, -marker.length)
      clearWindowMarker = null
    }
    clearWindowMarker = clear
  }
  function openSession(sessionId, completed, retryUnavailable) {
    var workspace = optionalService('uiWorkspace')
    if (!sessionId) return false
    if (typeof workspace?.openSession !== 'function') {
      retryUnavailable?.()
      return false
    }
    try {
      workspace.openSession(sessionId)
    } catch (e) {
      if (retryUnavailable && /^sessions\.retain: unknown session\b/.test(e?.message)) retryUnavailable()
      else console.warn('[dsh-pet-remielle] unable to open session', sessionId, e)
      return false
    }
    // 导航请求发出后仍要等目标被主视图持有，才能确认已读。
    if (completed) acknowledgeCompletionAfterOpen(sessionId)
    return true
  }
  // 新页的第一条 SSE 可能早于工作区服务或会话目录。只等待普通导航，
  // 不重放审批；下一次用户操作、页面离开或更晚的导航都终止等待。
  function openDeliveredSession(sessionId, completed) {
    var deadline = Date.now() + 5000
    var timer, unsubscribe, trying
    function stop() {
      if (stopPendingNavigation !== stop) return
      stopPendingNavigation = null
      window.clearTimeout(timer)
      unsubscribe?.()
      window.removeEventListener('pagehide', stop)
      window.removeEventListener('pointerdown', stop, true)
      window.removeEventListener('keydown', stop, true)
    }
    function attempt() {
      if (trying || stopPendingNavigation !== stop) return
      if (disposed || Date.now() >= deadline) return stop()
      window.clearTimeout(timer)
      trying = true
      var wait = false
      openSession(sessionId, completed, function () { wait = true })
      trying = false
      if (!wait || stopPendingNavigation !== stop) return stop()
      // 服务注入可能不触发 sessions.list 通知，定时器兼作兜底和超时清理。
      timer = window.setTimeout(attempt, 200)
    }
    stopPendingNavigation = stop
    attempt()
    if (stopPendingNavigation !== stop) return
    window.addEventListener('pagehide', stop)
    window.addEventListener('pointerdown', stop, true)
    window.addEventListener('keydown', stop, true)
    unsubscribe = ctx.sessions?.list?.subscribe?.(attempt)
    if (stopPendingNavigation !== stop) unsubscribe?.()
  }
  function pendingInteractionOf(sessionId) {
    try {
      return optionalService('uiSession')?.pendingInteractions?.getSnapshot().get(sessionId)
    } catch (e) { return undefined }
  }
  var answeredApprovals = new WeakSet()
  function approveSession(sessionId, approvalId) {
    if (!sessionId) return
    var request = pendingInteractionOf(sessionId)
    if (!openSession(sessionId) || !approvalId || request?.kind !== 'approval' || request.sessionId !== sessionId
      || !request.answerable || typeof request.answer !== 'function') return
    var deadline = Date.now() + 4000
    function matchesApproval(snapshot) {
      var entry = snapshot?.sessions?.find(function (item) { return item.sessionId === sessionId })
      return entry?.approval && entry.approvalId === approvalId && entry.approvalCallId === request.callId
    }
    // 导航期间可能切换请求。复核宿主状态和当前官方请求对象，回答失败也不重放。
    var tryAnswer = async function () {
      if (disposed || Date.now() > deadline || !matchesApproval(lastSnapshot)) return
      if (pendingInteractionOf(sessionId) !== request || !request.answerable || answeredApprovals.has(request)) return
      if (currentSessionIdOf() !== sessionId) return window.setTimeout(tryAnswer, 50)
      answeredApprovals.add(request)
      try {
        await request.answer('allowed-once')
      } catch {
        console.warn('[dsh-pet-remielle] 审批未确认，请在会话里检查当前请求')
      }
    }
    if (!matchesApproval(lastSnapshot)) return
    fetchState().then(function (snapshot) {
      if (!disposed && matchesApproval(snapshot)) window.setTimeout(tryAnswer, 50)
    })
  }
  function currentSessionIdOf() {
    if (activeGlobalPanel()) return undefined
    if (!ctx || !ctx.sessions || !ctx.sessions.list || typeof ctx.sessions.list.getSnapshot !== 'function') return undefined
    var snapshot = ctx.sessions.list.getSnapshot()
    var byId = snapshot.byId || {}
    var ids = Object.keys(byId)
    for (var i = 0; i < ids.length; i++) {
      if ((byId[ids[i]].retainedBy?.mainView ?? 0) > 0) return ids[i]
    }
    return undefined
  }
  function ensureBubbleEl(sessionId) {
    var existing = bubbleEls.get(sessionId)
    if (existing) return existing
    var node = mk('div', 'display:none;')
    node.className = 'rm2-pet-bubble'
    node.setAttribute('role', 'button')
    node.tabIndex = 0
    var header = mk('div', '')
    header.className = 'rm2-pet-bubble-header'
    var completion = mk('span', '')
    completion.className = 'rm2-pet-bubble-completion'
    header.appendChild(completion)
    var action = mk('span', '', '')
    action.className = 'rm2-pet-bubble-action'
    action.setAttribute('aria-label', '蕾米埃尔桌宠')
    var brandImg = document.createElement('img')
    brandImg.src = withPrefix('/favicon.svg')
    brandImg.alt = ''
    action.appendChild(brandImg)
    var title = mk('div', '')
    title.className = 'rm2-pet-bubble-title'
    header.appendChild(title)
    header.appendChild(action)
    var detail = mk('div', '')
    detail.className = 'rm2-pet-bubble-detail'
    var detailText = document.createElement('span')
    detail.appendChild(detailText)
    var stackCount = document.createElement('span')
    stackCount.className = 'rm2-pet-bubble-stack-count'
    node.appendChild(header)
    node.appendChild(detail)
    node.appendChild(stackCount)
    var el = { node: node, title: title, detail: detail, detailText: detailText, action: action, brandImg: brandImg, stackCount: stackCount, targetSessionId: sessionId, canApprove: false, lastText: '', lastDetail: '', titleMood: '', titleChangedAt: 0, titleTimer: 0, pendingTitle: '', pendingMood: '' }
    var activate = function (event) {
      event.preventDefault()
      event.stopPropagation()
      if (el.node.dataset.idlePlaceholder === 'true') return
      // 假背板：点击时按当帧排序动态解析第 2 名会话并跳转。
      if (el.targetSessionId === BUBBLE_BACKBOARD_ID) {
        var target = backboardStabilizer.target()
        if (target) openSession(target, false)
        return
      }
      openSession(el.targetSessionId, el.completed)
    }
    action.addEventListener('click', function (event) {
      event.preventDefault()
      event.stopPropagation()
      if (el.canApprove) approveSession(el.targetSessionId, el.approvalId)
      else openSession(el.targetSessionId, el.completed)
    })
    node.addEventListener('pointerdown', function (event) { event.stopPropagation() })
    node.addEventListener('click', activate)
    node.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' || event.key === ' ') activate(event)
    })
    node.addEventListener('mouseenter', function () { showPetTip(node) })
    node.addEventListener('mouseleave', hidePetTip)
    bubbleStack.appendChild(node)
    bubbleEls.set(sessionId, el)
    return el
  }
  var clearBubbleTitleTimer = __bubbleTitle.clearBubbleTitleTimer
  var commitBubbleTitle = __bubbleTitle.commitBubbleTitle
  var applyBubbleTitle = __bubbleTitle.applyBubbleTitle
  function reflowBubbleTitle() {
    if (!disposed && lastSnapshot && currentBubblePage === 0 && bubbleStack.style.display !== 'none') {
      fitBubble()
    }
  }
  function renderBubble(el, entry, index) {
    var text = entry.message || ''
    var detail = entry.detail || ''
    if (entry.backboard) {
      commitBubbleTitle(el, '', '')
      __bubbleTitle.applyBackboardChrome(el, entry, index)
      return
    }
    if (!text && !detail) {
      commitBubbleTitle(el, '', entry.mood || '')
      el.node.style.display = 'none'
      if (petTipAnchor === el.node) hidePetTip()
      return
    }
    applyBubbleTitle(el, entry, reflowBubbleTitle)
    // 详情行为单行文本，用 block 使 overflow/ellipsis 生效（display:flex 会让 text-overflow 失效）
    var shown = __bubbleTitle.detailShown(detail)
    el.detail.style.display = detail ? 'block' : 'none'
    if (detail !== el.lastDetail) {
      el.lastDetail = detail
      el.detailText.textContent = shown
    }
    var attention = attentionOf(entry)
    var approval = approvalOf(entry) && !!entry.approvalId
    var planReview = planReviewOf(entry)
    var completed = completionOf(entry)
    el.targetSessionId = targetSessionOf(entry)
    el.canApprove = approval
    el.approvalId = entry.approvalId
    el.completed = completed
    // 占位卡不可交互（activate 有守卫），提示不能落进「点击跳转」兜底文案。
    __bubbleTitle.applyCardChrome(el, entry, index, {
      detailShown: shown,
      planSummary: __bubbleTitle.planSummaryOf(shown),
      ask: entry.ask === true,
      askSummary: entry.askSummary || '',
      current: targetSessionOf(entry) === currentSessionIdOf(),
      approval: approval,
      planReview: planReview,
      completed: completed,
      attention: attention,
    })
  }
  var sessionStatus, workspaceList, unsubscribeStatus, unsubscribeWorkspaces
  function refreshUnreadBubbles() {
    if (!disposed && lastSnapshot && !lastSnapshot.desktopActive) updateBubble(lastSnapshot)
  }
  // 可选服务可能晚于桌宠挂载。刷新牌叠时只补取尚不可用的服务，避免重复订阅。
  function ensureUnreadSources() {
    if (!sessionStatus) {
      sessionStatus = relatedService(ctx, 'uiSession', 'sessionStatus')
      unsubscribeStatus = sessionStatus?.subscribe?.(refreshUnreadBubbles)
    }
    if (!workspaceList) {
      workspaceList = optionalService('workspaces')?.list
      unsubscribeWorkspaces = workspaceList?.subscribe?.(refreshUnreadBubbles)
    }
  }
  function workspaceTitlesBySession() {
    var titles = new Map()
    // 与官方侧栏一致，按会话归属取首个工作区的标题。多个工作区可以共用同一目录。
    try {
      for (var workspace of workspaceList?.getSnapshot?.()?.items || []) {
        for (var id of workspace.sessionIds) {
          if (!titles.has(id)) titles.set(id, workspace.title)
        }
      }
    } catch (e) { /* 工作区暂不可用时仍可用 cwd 补卡 */ }
    return titles
  }
  function updateBubbles(snapshot) {
    if (!snapshot) return
    // A present sessions[] is authoritative even when empty. Falling back to
    // the legacy singleton only when the field is absent prevents an IDLE
    // snapshot from resurrecting bubbles for turns that already stopped.
    var sessions = Array.isArray(snapshot.sessions)
      ? snapshot.sessions
      : [snapshot] // legacy single-session snapshot
    var currentVisible = isViewingConversation()
    // Be defensive against an older Host process that still includes settled
    // records. The browser deck never renders durable inactive sessions.
    sessions = sessions.filter(function (entry) {
      return entry && entry.state !== 'IDLE' && entry.state !== 'DISCONNECTED'
    })
    // 打开该会话即已读：当前对话的耐久 ERROR 不再当提醒卡（与完成绿点同语义）。
    // 宿主会把该会话收成 IDLE；这里先从牌叠拿掉，避免等下一帧 SSE。
    if (currentVisible && currentSessionId) {
      sessions = sessions.filter(function (entry) {
        return !(entry && !entry.manualUnread && entry.state === 'ERROR' && targetSessionOf(entry) === currentSessionId)
      })
    }
    sessions = sessions.map(function (entry) {
      if (!currentVisible || !entry || entry.manualUnread || !completionOf(entry) || targetSessionOf(entry) !== currentSessionId) return entry
      // 已读不在这里做（见 ackCurrentSessionCompletion：渲染会被桌面模式短路），
      // 这里只负责把已读的卡从牌叠里摘掉。
      if (entry.state === 'SUCCESS' && entry.pulseUntil > Date.now()) {
        return { ...entry, completionNotification: false }
      }
      return null
    }).filter(Boolean)
    try {
      if (ctx && ctx.sessions && ctx.sessions.list && typeof ctx.sessions.list.getSnapshot === 'function') {
        ensureUnreadSources()
        var listSnap = ctx.sessions.list.getSnapshot()
        // 服务尚未就绪及旧宿主才从侧栏补卡。已确认删除的会话可能仍留在侧栏旧快照中。
        var statuses = snapshot.readingReady ? null : sessionStatus?.getSnapshot?.()
        var byId = (listSnap && typeof listSnap.byId === 'object') ? listSnap.byId : null
        var existingIds = new Set()
        for (var ei = 0; ei < sessions.length; ei++) existingIds.add(sessions[ei].sessionId)
        if (byId) {
          var workspaceTitles
          if (statuses) for (var sid in byId) {
            if (!Object.prototype.hasOwnProperty.call(byId, sid)) continue
            var item = byId[sid]
            var status = statuses?.get(sid)
            if (!item || !status?.completionUnread || (status.running ?? item.running)) continue
            // 子会话（subagent）不进牌叠：开关打开时宿主会自己生成 completion:<sid>
            // 卡（reducer 只在 includeSubagents=false 时忽略子会话事件），网页端再兜底
            // 合成一张，会让关掉开关的用户照样看到子 Agent 的完成提醒。
            // 只认 origin，不能连 parentId 一起跳过：fork 出来的会话也带 parentId 但不是
            // 子 Agent，而它被中断/停止时宿主不会生成完成卡（只有正常结束才入队），网页
            // 兜底是那种情况下唯一的提醒来源。
            if (item.origin === 'subagent') continue
            if (existingIds.has(sid) || existingIds.has('completion:' + sid)) continue
            var failed = status.completionFailed === true
            if (!workspaceTitles) workspaceTitles = workspaceTitlesBySession()
            var project = workspaceTitles.get(sid) || (item.cwd && String(item.cwd).split(/[\\/]/).filter(Boolean).pop())
            sessions.push({
              sessionId: 'completion:' + sid,
              targetSessionId: sid,
              state: failed ? 'ERROR' : 'SUCCESS',
              completed: !failed,
              completionNotification: !failed,
              attention: failed,
              ...__bubbleTitle.unreadCopy(project, failed),
              title: item.title,
              project: project || undefined,
              updatedAt: item.updatedAt || Date.now(),
            })
            existingIds.add('completion:' + sid)
          }
          sessions = sessions.map(function (entry) {
            if (!entry || entry.title) return entry
            var tid = targetSessionOf(entry)
            var row = byId[tid] || byId[entry.sessionId]
            if (!row || !row.title) return entry
            return Object.assign({}, entry, { title: row.title })
          })
        }
      }
    } catch (e) { /* sessions.list 偶发异常不阻断堆叠渲染；缺标题时背板 tip 回落 project / 口吻 */ }
    var liveTargets = new Set()
    for (var li = 0; li < sessions.length; li++) {
      if (!completionOf(sessions[li])) liveTargets.add(targetSessionOf(sessions[li]))
    }
    if (liveTargets.size > 0) {
      sessions = sessions.filter(function (entry) {
        return !completionOf(entry) || !liveTargets.has(targetSessionOf(entry))
      })
    }
    if (sessions.length === 0 && snapshot.enabled !== false) {
      sessions = [{
        sessionId: '__pet_idle__',
        state: 'IDLE',
        mood: snapshot.mood || '06',
        message: snapshot.message || '蕾米埃尔待机中~',
        detail: '',
        phase: 'idle',
        updatedAt: snapshot.updatedAt || 0,
        idlePlaceholder: true,
      }]
    }
    var ordered = __order.orderSessions(sessions, currentSessionId)
    // Pet body follows the top bubble's mood.
    var topEntry = ordered[0]
    if (topEntry && topEntry.mood) snapshot.mood = topEntry.mood
    // 牌叠只渲染首层真卡；第二层是无内容的假背板（仅 +N），不渲染第 2 名的
    // 文字与图标——同级会话的 updatedAt 轮转因此不会造成背景卡闪换。
    // 点击背板时按当帧排序动态解析第 2 名并跳转，这里只需记住它是谁。
    var visibleEntries = ordered.slice(0, 1)
    if (ordered.length > 1) {
      backboardStabilizer.update(
        targetSessionOf(ordered[1]) || '',
        __tip.backboardTipText(ordered[1].project, ordered[1].title),
      )
      visibleEntries.push({
        sessionId: BUBBLE_BACKBOARD_ID,
        state: 'IDLE',
        message: '',
        detail: '',
        phase: '',
        updatedAt: 0,
        backboard: true,
        summaryCount: ordered.length - 1,
        backboardTip: backboardStabilizer.tip(),
      })
    } else {
      backboardStabilizer.update('', '')
    }
    var count = visibleEntries.length
    var seen = new Set()
    for (var i = 0; i < count; i++) {
      var entry = visibleEntries[i]
      seen.add(entry.sessionId)
      var bubbleEl = ensureBubbleEl(entry.sessionId)
      if (bubbleEl.node.parentNode !== bubbleStack) bubbleStack.appendChild(bubbleEl.node)
      renderBubble(bubbleEl, entry, i)
    }
    for (var key of bubbleEls.keys()) {
      if (!seen.has(key)) {
        var el = bubbleEls.get(key)
        clearBubbleTitleTimer(el)
        if (el && el.node && petTipAnchor === el.node) hidePetTip()
        if (el && el.node && el.node.remove) el.node.remove()
        bubbleEls.delete(key)
      }
    }
    // 切换圆点对齐顶卡（第一张可读卡）垂直居中，与余额一致（不随整个堆叠区居中）
    frontCard = topEntry && bubbleEls.get(topEntry.sessionId).node
    __bubbleTitle.setStackEdge(bubbleStack, bubbleEls.get(BUBBLE_BACKBOARD_ID)?.node)
    if (frontCard && bubbleDots.parentNode !== frontCard) frontCard.appendChild(bubbleDots)
    bubbleStack.style.display = snapshot.bubble !== false && count > 0 ? 'flex' : 'none'
    bubbleIdle.sync({ ...snapshot, sessions }, snapshot.bubble !== false && count > 0)
    return topEntry
  }
  // Follow the user's current conversation so its bubble ranks on top of
  // same-priority peers (the "which dialog is on top" rule).
  function syncCurrentSession(force) {
    if (disposed) return
    if (activeGlobalPanel()) {
      clearReportedCurrentSession()
      refreshUnreadBubbles()
      return
    }
    var next = currentSessionIdOf()
    if (!force && next === currentSessionId) return refreshUnreadBubbles()
    currentSessionId = next
    reportCurrentSession(next)
    if (next && lastSnapshot && Array.isArray(lastSnapshot.sessions)) {
      var openedCompletion = lastSnapshot.sessions.some(function (entry) {
        return entry && targetSessionOf(entry) === next && completionOf(entry)
      })
      if (openedCompletion && isViewingConversation()) acknowledgeCompletion(next)
    }
    // 统一走 updateBubble：它带余额页门控，直接调 updateBubbles 会在
    // 停留余额页时把牌叠强制显示出来，与单气泡短暂重叠
    if (lastSnapshot) updateBubble(lastSnapshot)
  }
  if (ctx && ctx.sessions && ctx.sessions.list && typeof ctx.effect === 'function') {
    var sessionList = ctx.sessions.list
    currentSessionId = currentSessionIdOf()
    reportCurrentSession(currentSessionId)
    ctx.effect(function () {
      return sessionList.subscribe(function () { syncCurrentSession(false) })
    })
    var layout = optionalService('layout')
    if (layout && layout.panelInfo && typeof layout.panelInfo.subscribe === 'function') {
      var panelWasActive = activeGlobalPanel()
      ctx.effect(function () {
        return layout.panelInfo.subscribe(function () {
          var panelActive = activeGlobalPanel()
          var reopened = panelWasActive && !panelActive
          panelWasActive = panelActive
          syncCurrentSession(reopened)
        })
      })
    }
  }
  function updateBubble(snapshot) {
    if (!snapshot) return
    // 气泡从无到有（总开关从关到开）时，回到状态页
    var statusOn = snapshot.showBubble !== false && snapshot.showBubbleStatus !== false
    var usageOn = snapshot.showBubble !== false && snapshot.showBubbleUsage === true
    var bubbleEnabled = statusOn || usageOn
    if (bubbleEnabled && !prevBubbleVisible && currentBubblePage !== 0) {
      currentBubblePage = 0
      balanceFrame = null
      balanceRequested = false
    }
    prevBubbleVisible = bubbleEnabled
    // 强制页面归属：只开用量→余额页；只开状态→状态页
    var pageBefore = currentBubblePage
    if (!statusOn && usageOn && currentBubblePage === 0) { currentBubblePage = 1 }
    if (statusOn && !usageOn) { currentBubblePage = 0 }
    if (statusOn && usageOn && currentBubblePage > 1) { currentBubblePage = 0 }
    if (currentBubblePage !== pageBefore) {
      if (currentBubblePage === 0) balanceFrame = null
    }
    // 进入余额页且尚无余额数据时，触发一次拉取（延迟执行，避免同步重入 updateBubble）
    if (currentBubblePage === 1 && !(balanceFrame && balanceFrame.kind === 'balance') && window.__petBalance && !balanceRequested) {
      balanceRequested = true
      window.setTimeout(function () { if (window.__petBalance) window.__petBalance.showBalance() }, 0)
    }
    if (currentBubblePage === 0) balanceRequested = false
    // 气泡始终捕获点击/滚轮：避免点击与滚轮穿透到桌宠触发交互/缩放（状态页与余额页一致）。
    // 牌叠容器也要可命中：否则卡片缝隙上的滚轮/点击会落到 dock（缩放/切表情）。
    var bubblePointer = snapshot.showBubble !== false ? 'auto' : 'none'
    bubble.style.pointerEvents = bubblePointer
    bubbleStack.style.pointerEvents = bubblePointer
    // 圆点：仅双开时显示（单圆点，点击切换）
    bubbleDots.style.display = statusOn && usageOn ? '' : 'none'
    syncDotTip()
    var topEntry
    if (currentBubblePage === 0) {
      // 状态页：显示堆叠会话卡（每会话一张 + +N 背板）
      bubbleStack.style.display = statusOn ? 'flex' : 'none'
      if (statusOn) topEntry = updateBubbles(snapshot)
      else if (petTipAnchor) hidePetTip()
      // 圆点由 updateBubbles 挂到顶卡（第一张可读卡）垂直居中；状态页不显示单气泡，避免与堆叠卡重叠成空气泡
      bubble.style.display = 'none'
      bubble.classList.remove('rm2-bubble-balance')
      bubbleTitle.textContent = ''
      bubbleDetail.textContent = ''
    } else if (currentBubblePage === 1) {
      // 余额页：隐藏堆叠卡，渲染 balanceFrame 数据
      bubbleStack.style.display = 'none'
      if (petTipAnchor && petTipAnchor !== bubbleDot) hidePetTip()
      if (bubbleDots.parentNode !== bubble) bubble.appendChild(bubbleDots)
      bubble.classList.add('rm2-bubble-balance')
      // 即使暂无余额数据也显示气泡容器（至少保留圆点，供切回状态页）
      // 单开用量且余额帧未就绪时也保留容器（显示“余额加载中…”），不再整泡消失
      bubble.style.display = usageOn ? 'flex' : 'none'
      // 用量页可见时同样参与空闲收起（与状态牌叠共用收起源）
      bubbleIdle.sync(snapshot, usageOn)
      if (usageOn && balanceFrame?.kind === 'balance') {
        bubbleTitle.textContent = (balanceFrame.label || 'DeepSeek 余额') + '  ' + (balanceFrame.amount || '--')
        bubbleTitle.style.color = ''
        // period 单独着色：textContent + span 组装，杜绝 currency 上游透传的 HTML 注入
        bubbleDetail.textContent = ''
        bubbleDetail.appendChild(document.createTextNode(balanceFrame.detail || ''))
        var periodSpan = document.createElement('span')
        periodSpan.style.color = balanceFrame.color || '#888'
        periodSpan.textContent = ' · ' + (balanceFrame.period || '')
        bubbleDetail.appendChild(periodSpan)
      } else {
        bubbleTitle.textContent = '余额加载中…'
        bubbleDetail.textContent = ''
      }
    }
    requestClick.update(snapshot, topEntry, currentSessionId)
    fitBubble()
  }

  /** After a pulse overlay expires the host falls back to the durable state; schedule one refresh. */
  function schedulePulseFallback(snapshot) {
    if (!snapshot.pulseUntil || snapshot.pulseUntil <= Date.now()) return
    window.clearTimeout(pulseFallbackTimer)
    pulseFallbackTimer = window.setTimeout(poll, snapshot.pulseUntil - Date.now() + 60)
  }

  /** Single entry point for both polling and the SSE stream. */
  function applySnapshot(snapshot, receiveVisual = visual.receive) {
    if (disposed || !snapshot) return
    // 服务端告别帧：插件 dispose 时在路由注销前经 SSE 推送（issue #34），
    // 收到即自拆——这是「关闭插件时网页桌宠立即消失」的主路径，毫秒级。
    if (snapshot.kind === 'plugin-gone') {
      runPluginGoneTeardown('sse-plugin-gone')
      return
    }
    // 重连后的 bootId 变化说明宿主已重新挂载插件，旧实例立即退出。
    if (snapshot.bootId) {
      if (seenBootId == null) seenBootId = snapshot.bootId
      else if (snapshot.bootId !== seenBootId) {
        runPluginGoneTeardown('boot-changed')
        return
      }
    }
    if (snapshot.kind === 'session-action') {
      cancelNavigation()
      if (snapshot.approve === true) approveSession(snapshot.sessionId, snapshot.approvalId)
      else if (snapshot.sessionId) {
        var focusId = snapshot.focusId
        var focus = typeof focusId === 'string' && /^[0-9a-f]{16}$/.test(focusId)
        var onRestore = focus ? offerWindow(snapshot) : null
        if (!onRestore) openDeliveredSession(snapshot.sessionId, snapshot.completed === true)
        if (focus) markBrowserWindow(focusId, onRestore)
      }
      return
    }
    if (snapshot.kind === 'download') {
      awaitingDownloadConfirmation = snapshot.phase === 'confirm'
      if (snapshot.phase === 'confirm') {
        window.clearTimeout(confirmHideTimer)
        confirmBody.innerHTML = snapshot.defaultCache
          ? '当前目录中的 Electron 无法启动。是否从 npmmirror 或 GitHub 下载运行时（约 221 MB）到 Windows 默认缓存？'
          : '需要下载 <b>Electron 运行时（约 221 MB）</b>才能开启桌面悬浮窗。<br>下载将从 npmmirror 镜像或 GitHub 获取。'
        // 弹窗必须整体复位：上一轮 done/error 会隐藏 OK 键、把取消键改成
        // 「关闭」。不复位的话再次弹出的确认框里「开始下载」根本不存在，
        // 用户只能关闭 → 循环弹窗、永远无法下载（DSH Desktop 实测）。
        confirmOk.disabled = false
        confirmOk.style.display = ''
        confirmOk.textContent = '开始下载'
        confirmCancel.disabled = false
        confirmCancel.textContent = '取消'
        confirmCancel.style.display = ''
        confirmProgress.style.display = 'none'
        confirmOverlay.style.display = 'flex'
      } else if (snapshot.phase === 'start') {
        confirmOk.textContent = '下载中…'
        confirmCancel.style.display = 'none'
        confirmProgress.style.display = 'block'
        confirmPctText.textContent = '正在下载 Electron…'
        confirmFill.style.width = '0%'
      } else if (snapshot.phase === 'progress') {
        if (snapshot.percent >= 0) {
          confirmFill.style.width = snapshot.percent + '%'
          confirmPctText.textContent = snapshot.text || ('下载中 ' + snapshot.percent + '%')
        } else {
          confirmPctText.textContent = snapshot.text || '下载中…'
        }
      } else if (snapshot.phase === 'done') {
        confirmFill.style.width = '100%'
        confirmPctText.textContent = 'Electron 已就绪 ✓'
        confirmOk.style.display = 'none'
        confirmCancel.textContent = '关闭'
        confirmCancel.style.display = ''
        confirmHideTimer = window.setTimeout(function () { confirmOverlay.style.display = 'none' }, 1500)
      } else if (snapshot.phase === 'error') {
        confirmPctText.textContent = snapshot.text || '下载失败，页面内宠物继续可用'
        confirmFill.style.width = '0%'
        confirmOk.style.display = 'none'
        confirmCancel.textContent = '关闭'
        confirmCancel.style.display = ''
      }
      return
    }
    if (snapshot.kind) return
    receiveVisual(snapshot)
    var firstSnapshot = !lastSnapshot
    lastSnapshot = snapshot
    if (firstSnapshot) receiveWindow()
    var status = desktopStatusOf(snapshot)
    if (status !== 'missing-runtime' && status !== 'downloading'
      && (awaitingDownloadConfirmation || confirmCancel.style.display === 'none')) {
      awaitingDownloadConfirmation = false
      confirmOverlay.style.display = 'none'
    }
    if (currentDesktopStatus !== status) {
      currentDesktopStatus = status
      desktopListeners.forEach(function (listener) { listener(status) })
      if (menuOpen && !snapshot.desktopActive) openMenuAt()
    }
    ackCurrentSessionCompletion(snapshot)
    syncBalanceWidget(snapshot)
    // The desktop pet window is showing; keep the page pet hidden to avoid
    // two pets on screen. Restores automatically when the window goes away.
    if (snapshot.desktopActive === true) {
      if (!hidden) setHidden(true)
      return
    }
    applyVisuals(snapshot)
    syncPosition(snapshot)
    if (snapshot.petId && snapshot.petId !== currentPetId) {
      currentPetId = snapshot.petId
      displayedMood = null
    }
    updateBubble(snapshot)
    // Agent 回复完成时短暂"得意中"（仅触发一次，避免重复）
    if (snapshot.state === 'IDLE' && snapshot.phase === 'turn-end' && !manualOverride && !lastTurnEndShown) {
      lastTurnEndShown = true
      manualOverride = { mood: '03', until: Date.now() + 2000 }
    }
    if (snapshot.state !== 'IDLE') lastTurnEndShown = false
    // 宿主已停用插件（快照没有 petId 可显示）：整体隐藏，不再画贴纸
    var wantHidden = snapshot.enabled === false || snapshot.hidden === true || snapshot.petId == null
    if (wantHidden && !hidden) setHidden(true)
    else if (!wantHidden && hidden) setHidden(false)
    if (wantHidden) return
    if (snapshot.paused === true && !paused) setPaused(true)
    else if (snapshot.paused !== true && paused) setPaused(false)
    sync()
    schedulePulseFallback(snapshot)
  }

  // /state 连续 404 的判定窗口：5 次 × STABLE_POLL_MS(3s) ≈ 15s。
  // 太短会被「停用→立刻启用」之间的路由重挂窗口误杀（探针实测该窗口约 6s）；
  // 太长则僵尸桌宠在停用后可见太久。404 = 路由被注销 = 插件已停用；
  // 网络错误/连接拒绝 = 宿主网关重启，不算。
  var stateGoneStreak = 0
  var nextStateRequest = 0
  var appliedStateRequest = 0
  var STATE_GONE_STREAK_LIMIT = 5
  var seenBootId = null

  /** Subscribe to the host SSE stream; slow the poll down to a fallback. */
  function startStream() {
    if (stream || typeof EventSource === 'undefined') return
    var source
    try {
      source = new EventSource(STREAM_ENDPOINT)
    } catch (e) {
      return
    }
    stream = source
    source.onmessage = function (e) {
      if (disposed) return
      var snapshot
      try {
        snapshot = JSON.parse(e.data)
      } catch (err) {
        return
      }
      if (!snapshot?.kind || snapshot.kind === 'download') appliedStateRequest = ++nextStateRequest
      if (snapshot && !snapshot.kind) stateGoneStreak = 0
      applySnapshot(snapshot)
    }
    // 连接一断就立刻补一次轮询（issue #34）：插件停用时 hub.close() 掐断 SSE，
    // onerror 即时触发，配合 404 藏匿把「关插件→桌宠消失」压到一个轮询周期内，
    // 不必干等下一次 3s 定时轮询。瞬时网络抖动也只是多一次无害的 /state 请求。
    source.onerror = function () {
      if (!disposed) poll()
    }
    // EventSource reconnects on its own; the slower poll keeps convergence
    // (registry changes, dead streams) without spamming the server.
    window.clearInterval(intervalId)
    intervalId = window.setInterval(poll, STABLE_POLL_MS)
  }

  async function resetPos() {
    // 全部位置存档一次清空：锚点、两套旧存档、桌面窗坐标
    var saved = await writePosition(null, {
      posX: null, posY: null, posRelX: null, posRelY: null,
      posAnchorX: null, posGapX: null, posAnchorY: null, posGapY: null,
      desktopX: null, desktopY: null,
    })
    if (!saved && !disposed) throw new Error('重置位置失败')
  }

  function setHidden(v) {
    hidden = v
    if (v) {
      requestClick.cancel()
      bubbleIdle.cancel()
      bubbleLayout.reset()
      root.style.display = 'none'
      hidePetTip()
    } else {
      root.style.display = ''
      // 显示时量得到真实尺寸，补落点校正隐藏期间用兜底尺寸算出的位置
      if (posAnchor) placeByAnchor()
      fitBubble()
    }
    closeMenu()
  }

  function setPaused(v) {
    paused = v
    if (paused) {
      freezeCurrentFrame()
      dock.title = '已暂停（右键菜单恢复）'
    } else {
      var animated = img.dataset.animated
      delete img.dataset.animated
      if (animated && animated !== img.src) img.src = animated
      else showMood(currentMood)
      dock.title = '拖动我 · 点击互动 · 右键菜单'
    }
  }

  // 暂停 = 冻在「点下去那一刻正在显示的那一帧」。
  // 不能直接 canvas.drawImage(img)：Chromium 对动态 GIF 永远只画首帧（实测 20 次
  // 采样签名完全一致，见 src/gif-frame.cjs），旧实现因此会弹回起始造型。
  // 这里先按已播放时长定位当前帧号，解出那一帧再换上去；解不出（非安全上下文
  // 没有 ImageDecoder / 不是 GIF）就退回首帧快照，暂停开关本身不会失效。
  function freezeCurrentFrame() {
    var url = img.src
    if (!__gifFrame.isGif(url)) { snapshotFirstFrame(); return }
    var elapsed = __gifFrame.livedMs(img) // 先取时刻：解码耗时不能算进动画进度
    void __gifFrame.freeze(url, elapsed).then(function (dataUrl) {
      // 期间已恢复播放或换了贴纸：丢掉这次结果，别把宠物按在旧帧上
      if (!paused || img.src !== url) return
      if (!dataUrl) { snapshotFirstFrame(); return }
      img.dataset.animated = url
      img.src = dataUrl
    })
  }

  // 首帧兜底（= 旧行为）：drawImage 拿到的就是首帧。
  function snapshotFirstFrame() {
    try {
      var canvas = document.createElement('canvas')
      canvas.width = img.naturalWidth || 180
      canvas.height = img.naturalHeight || 180
      var g = canvas.getContext('2d')
      if (g && img.src) {
        g.drawImage(img, 0, 0, canvas.width, canvas.height)
        img.dataset.animated = img.src
        img.src = canvas.toDataURL('image/png')
      }
    } catch (e) { /* keep animating */ }
  }

  // Per-mood alignment offset (legacy, kept for API compat). Since all GIFs
  // are now the same size, this just sets a consistent width.
  function applyOffset(mood) {
    // 与 applyVisuals 同一口径：写入被快照确认前，旧快照的 scale 不得把宽度打回去。
    var scale = visual.getSnapshot().scale
    img.style.width = Math.round(180 * scale) + 'px'
    applyMirror(lastSnapshot)
  }

  // Sticker URLs resolve per active pet; a missing artwork falls back to the
  // default pet once so a stale petId (deleted dir) still shows something.
  function showMood(mood) {
    var petId = currentPetId
    var src = gifUrl(petId, mood)
    if (img.dataset.mood === mood && img.src) {
      // Same sticker already displayed: update only the alignment offset,
      // keep the running GIF animation untouched.
      applyOffset(mood)
      displayedMood = mood
      return
    }
    img.onerror = function () {
      if (petId !== DEFAULT_PET_ID) {
        petId = DEFAULT_PET_ID
        currentPetId = petId
        img.onerror = null
        img.src = gifUrl(petId, mood)
      } else {
        img.onerror = null
        img.style.display = 'none'
      }
    }
    img.src = src
    img.dataset.mood = mood
    img.style.display = 'block'
    applyOffset(mood)
    displayedMood = mood
  }

  /** Pop a random pic artwork (双击画画): thick brush sweeps from the
   *  top-left corner down to the bottom-right, moving back and forth along the
   *  current diagonal edge and painting the picture only where it passes. */
  var PIC_DRAW_MS = 6000 // 笔刷绘制时长 == 显示“绘制中(01)”的时长
  var picTimer = 0
  var picFadeTimer = 0
  var picHideTimer = 0
  var picRevealRaf = 0
  var picLoads = []
  function picStop() {
    if (picTimer) { window.clearTimeout(picTimer); picTimer = 0 }
    if (picFadeTimer) { window.clearTimeout(picFadeTimer); picFadeTimer = 0 }
    if (picHideTimer) { window.clearTimeout(picHideTimer); picHideTimer = 0 }
    if (picRevealRaf) { window.cancelAnimationFrame(picRevealRaf); picRevealRaf = 0 }
  }
  var picSeq = 0
  function showPic() {
    var snap = lastSnapshot
    var count = snap && snap.pics ? snap.pics : 0
    if (!count) return
    var n = Math.floor(Math.random() * count) + 1
    var src = withPrefix(ASSETS_PREFIX) + '/' + encodeURIComponent(currentPetId) + '/pics/' + n + '.png'
    // 连续双击：picStop 清掉上一轮的动画与全部定时器，立即开始新一轮
    picStop()
    // 并立即清空画布内容：新图尚未加载完成前不得残留显示上一幅
    var pg = picEl.getContext('2d')
    if (pg && picEl.width > 0 && picEl.height > 0) pg.clearRect(0, 0, picEl.width, picEl.height)
    picEl.style.display = 'block'
    picEl.style.opacity = '1'
    picEl.style.transition = 'none'
    var seq = ++picSeq
    var img = new Image()
    img.src = src
    picLoads.push(img)
    if (picLoads.length > 3) picLoads.shift()
    img.onload = function () {
      if (seq !== picSeq) return // 迟到的旧图加载：新一轮已开始，丢弃
      brushReveal(img)
    }
  }

  function brushReveal(img) {
    var W = img.naturalWidth || 220
    var H = img.naturalHeight || 220
    picEl.width = W
    picEl.height = H
    var g = picEl.getContext('2d')
    g.clearRect(0, 0, W, H)
    var D = W + H                // diagonal travel distance
    var r = Math.max(W, H) * 0.15 // brush thickness (粗一点)
    var T = PIC_DRAW_MS           // reveal duration == 绘制中(01) 时长
    var t0 = null

    function lineAt(dd) {
      var ax = Math.max(0, dd - H), ay = dd - ax
      var by = Math.max(0, dd - W), bx = dd - by
      return { ax: ax, ay: ay, bx: bx, by: by }
    }

    function frame(ts) {
      if (t0 === null) t0 = ts
      var p = Math.min(1, (ts - t0) / T)
      if (p >= 1) {
        g.globalAlpha = 1
        g.globalCompositeOperation = 'source-over'
        g.drawImage(img, 0, 0, W, H)
        afterReveal()
        return
      }
      var d = D * p
      var L = lineAt(d)
      // brush travels back and forth along the edge line (ping-pong loop):
      // 右上 (top end) → 左下 (left end) → 右上 → 左下 ... The picture
      // appears along the path the brush has already passed.
      var half = 440                                   // ms per one-way trip
      var ph = (ts - t0) % (half * 2)
      var s = ph < half ? ph / half : 1 - (ph - half) / half
      for (var k = 0; k < 2; k++) {
        var sk = Math.min(1, Math.max(0, s + k * 0.04))
        // s=0 at the top (右上) end, s=1 at the left (左下) end
        var cx = L.bx + (L.ax - L.bx) * sk
        var cy = L.by + (L.ay - L.by) * sk
        // 笔刷路径加一点小小的随机，让刷痕不那么规律
        cx += (Math.random() - 0.5) * r * 0.6
        cy += (Math.random() - 0.5) * r * 0.6
        var rr = r * (0.85 + 0.3 * Math.random())
        // crisp opaque brush stamp: punch the sharp image through a hard clip
        g.save()
        g.beginPath()
        g.arc(cx, cy, rr, 0, Math.PI * 2)
        g.clip()
        g.globalAlpha = 1
        g.globalCompositeOperation = 'source-over'
        g.drawImage(img, 0, 0, W, H)
        g.restore()
      }
      picRevealRaf = window.requestAnimationFrame(frame)
    }
    picRevealRaf = window.requestAnimationFrame(frame)
  }

  function afterReveal() {
    // 绘制一完成立即切“得意中(03)”，避免中间闪现“待机中(06)”。
    manualOverride = { mood: '03', until: Date.now() + 2200 }
    sync()
    picTimer = window.setTimeout(function () {
      picFadeTimer = window.setTimeout(function () {
        picEl.style.transition = 'opacity 0.8s ease-out'
        picEl.style.opacity = '0'
        // 收尾计时也要可取消：新一轮开始后不得把新画布淡出掉
        picHideTimer = window.setTimeout(function () { picEl.style.display = 'none'; picEl.style.transition = '' }, 800)
      }, 2200)
    }, 0)
  }

  function sync() {
    var now = Date.now()
    var mood = currentMood
    if (manualOverride && now < manualOverride.until) {
      mood = manualOverride.mood
    } else {
      manualOverride = null
      if (lastSnapshot && lastSnapshot.mood) mood = lastSnapshot.mood
    }
    if (mood !== currentMood) currentMood = mood
    if (!paused && displayedMood !== currentMood) showMood(currentMood)
  }

  // 唯一的 poll（注意：此前文件里曾有两个同名 poll，后者覆盖前者，检测逻辑
  // 因此成了死代码——issue #34 排障的实修教训，勿再复制 poll 定义）。
  function poll() {
    if (disposed) return
    // 世代过期（插件已重新求值）：旧实例自拆，避免页面里残留第二只宠物
    if (window.__rm2PetGeneration !== generation) { teardownPetClient(); return }
    var request = ++nextStateRequest
    var receiveVisual = visual.beginRead()
    var httpStatus
    fetchState(function (status) { httpStatus = status }).then(function (snapshot) {
      if (disposed) return
      if (request < appliedStateRequest) return receiveVisual(snapshot, true)
      appliedStateRequest = request
      if (snapshot) {
        stateGoneStreak = 0
        applySnapshot(snapshot, receiveVisual)
        return
      }
      if (httpStatus === 404) {
        stateGoneStreak += 1
        // 首次 404 就先藏匿（不等自毁）：告别帧没送到的兜底，插件停用时
        // 桌宠秒隐。若是宿主路由重挂的瞬时 404，下一次 200 会按正常快照
        // 流程（wantHidden=false → setHidden(false)）把桌宠显示回来。
        if (!hidden) setHidden(true)
        if (stateGoneStreak >= STATE_GONE_STREAK_LIMIT) runPluginGoneTeardown('state-404')
        return
      }
      stateGoneStreak = 0
    })
  }

  intervalId = window.setInterval(poll, POLL_MS)
  poll()
  startStream()

  // ---- interactions ----
  var dragMoved = false
  dock.addEventListener('pointerdown', function (e) {
    if (e.button !== undefined && e.button !== 0) return
    dragMoved = false
    var canDrag = !lockedNow && canEditPet()
    e.preventDefault()
    var rect = dock.getBoundingClientRect()
    var startX = e.clientX - rect.left
    var startY = e.clientY - rect.top
    var ox = e.clientX
    var oy = e.clientY
    petDragging = canDrag
    syncPetCursor()
    function onMove(ev) {
      if (Math.abs(ev.clientX - ox) + Math.abs(ev.clientY - oy) > 6) dragMoved = true
      if (!canDrag || lockedNow) return
      if (!dragMoved) return
      root.style.right = 'auto'
      root.style.bottom = 'auto'
      var w = root.offsetWidth || 180
      var h = root.offsetHeight || 180
      var x = Math.max(0, Math.min(window.innerWidth - w, ev.clientX - startX))
      var y = Math.max(0, Math.min(window.innerHeight - h, ev.clientY - startY))
      root.style.left = x + 'px'
      root.style.top = y + 'px'
      fitBubble()
    }
    function onUp() {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      petDragging = false
      syncPetCursor()
      if (disposed) return
      if (dragMoved && canDrag && !lockedNow) {
        var r = root.getBoundingClientRect()
        // 拖动结束：落点折算成锚点存档，之后换屏/改尺寸都按这组边距还原
        saveAnchorAt({ x: r.left, y: r.top })
      } else if (lastSnapshot) syncPosition(lastSnapshot)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  })

  dock.addEventListener('click', function () {
    if (dragMoved) return
    // 气泡处于「空闲收起」态时，单击宠物只负责展开，不顺手换表情。
    if (bubbleIdle.expand() || requestClick.click()) return
    var candidates = MOOD_ORDER.filter(function (m) { return m !== currentMood })
    var pick = candidates[Math.floor(Math.random() * candidates.length)]
    manualOverride = { mood: pick, until: Date.now() + 1800 }
    sync()
  })

  // 余额控制器：把显示帧渲染进自带气泡（脚本异步加载，重试直到就绪）
  var unsubBalance = null
  var balanceWaitTimer = null
  function syncBalanceWidget(snapshot) {
    var widget = window.__petBalance
    if (!widget || !snapshot) return
    widget.setEnabled(snapshot.showBubble !== false && snapshot.showBubbleUsage === true, snapshot.balanceRevision)
    if (!window.__petBalanceInited) {
      window.__petBalanceInited = true
      widget.init(snapshot.usageMode || 'ledger')
    } else if (snapshot.usageMode) widget.setUsageMode(snapshot.usageMode)
  }
  function whenPetBalance(cb) {
    if (window.__petBalance) { cb(); return }
    var tries = 0
    balanceWaitTimer = window.setInterval(function () {
      tries++
      if (window.__petBalance) {
        window.clearInterval(balanceWaitTimer)
        balanceWaitTimer = null
        cb()
      } else if (tries > 60) {
        window.clearInterval(balanceWaitTimer)
        balanceWaitTimer = null
      }
    }, 100)
  }
  whenPetBalance(function () {
    syncBalanceWidget(lastSnapshot)
    // 保留退订函数：插件卸载时注销，否则旧闭包经 widget 的 listeners 被永久强引用
    unsubBalance = window.__petBalance.subscribe(function (frame) {
      // 只存数据，不直接渲染气泡；气泡渲染统一由 updateBubble 根据 currentBubblePage 决定
      balanceFrame = frame
      // 延迟渲染，避免与快照驱动的 updateBubble 重入竞争
      if (currentBubblePage === 1 && lastSnapshot) {
        window.setTimeout(function () { if (currentBubblePage === 1 && lastSnapshot) updateBubble(lastSnapshot) }, 0)
      }
    })
  })

  // Double-click: play a drawing sticker loop and pop a random artwork.
  // 无画画锁：连续双击时 showPic 内部先 picStop 清掉上一轮（动画帧 + 全部定时器），
  // 立即开始新一轮，不再等待上一轮播完的冷却期。右键菜单「画画」复用同一入口，
  // 两端菜单因此同构（桌面端 pet-view.html 也是菜单与双击共用 playDraw）。
  function playDraw() {
    requestClick.cancel()
    if (!lastSnapshot || lastSnapshot.pics === 0) return
    manualOverride = { mood: '01', until: Date.now() + PIC_DRAW_MS }
    sync()
    showPic()
  }
  dock.addEventListener('dblclick', playDraw)

  // Mouse wheel: resize the pet (persisted through config).
  dock.addEventListener('wheel', function (e) {
    if (!canEditPet()) return
    e.preventDefault()
    hidePetTip()
    if (!lastSnapshot) return
    visual.wheel(e.deltaY)
  }, { passive: false })

  // ---- context menu ----
  var menuOpen = false
  function makeRow(label, interactive) {
    var row = mk(interactive ? 'button' : 'div', '')
    if (interactive) row.type = 'button'
    row.className = 'rm2-pet-menu-item'
    row.appendChild(mk('span', '', label))
    return row
  }
  function makeToggleRow(label, on, act) {
    var row = makeRow(label, true)
    row.disabled = !canEditPet()
    var tick = mk('span', '')
    tick.className = 'mute tick'
    row.appendChild(tick)
    row.setAttribute('role', 'menuitemcheckbox')
    function setChecked(checked) {
      tick.textContent = checked ? '✓' : ''
      row.setAttribute('aria-checked', String(checked))
    }
    setChecked(on)
    // 原地更新，不替换获得焦点的按钮或正在拖动的滑块。
    row.addEventListener('click', function () { if (!disposed && canEditPet()) setChecked(act()) })
    return row
  }
  function makeSep() {
    var sep = mk('div', '')
    sep.className = 'rm2-pet-menu-sep'
    return sep
  }
  // 滑块行：与桌面端 pet-view.html menuSliderRow 同构（两端同一骨架，只差 DOM 写法）。
  // 宽度/间距/百分比位全走 CSS 类（.rm2-pet-menu-slider / -pct），与桌面端逐项对齐；
  // 名称列由 .rm2-pet-menu-item>span:first-child 的 flex:1 吃掉余量，滑块因此对齐。
  // 名称列**故意不设 min-width:0**：可交互行永不收缩，菜单变窄会变成可见溢出，
  // 而不是把「角色大小」静默截成「角色大…」（截断只留给状态行）。
  var menuSliders = {}
  function makeSliderRow(label, min, max, field) {
    var row = mk('div', '')
    row.className = 'rm2-pet-menu-item'
    var slider = mk('input', '')
    slider.className = 'rm2-pet-menu-slider'
    slider.type = 'range'
    slider.disabled = !canEditPet()
    slider.setAttribute('aria-label', label)
    slider.addEventListener('keydown', function (e) {
      if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) e.stopPropagation()
    })
    slider.min = String(min)
    slider.max = String(max)
    slider.step = '0.05'
    var pct = mk('span', '')
    pct.className = 'tick rm2-pet-menu-pct'
    menuSliders[field] = function (value) {
      slider.value = String(value)
      pct.textContent = Math.round(value * 100) + '%'
    }
    menuSliders[field](visual.getSnapshot()[field])
    slider.addEventListener('input', function () {
      if (disposed || !canEditPet()) return
      visual.edit(field, Number(slider.value))
    })
    row.appendChild(mk('span', '', label))
    row.appendChild(slider)
    row.appendChild(pct)
    return row
  }

  // 统一右键菜单 —— 网页端（这里）与桌面端（pet-view.html buildMenu）同一骨架、
  // 同一顺序、同名条目：
  //   状态信息 │ 角色大小 · 透明度 · 左右镜像 │ 锁定位置 · 暂停动画 · 显示气泡
  //   │ 画画 · 重置位置 │ 桌面悬浮模式
  // 收录标准三条：点完立刻在宠物身上看得见、不想为此跳配置页、关掉后还有出口。
  // 因此启用/隐藏桌宠、宠物管理、响应子 Agent、平台令牌、用量模式、气泡细项与
  // 缩放细项一律只留配置页——它们要么低频，要么会把入口一起关掉。
  function buildMenuControls(container) {
    if (!container || disposed) return
    container.textContent = ''
    var snap = lastSnapshot
    var running = snap && (snap.state === 'THINKING' || snap.state === 'WORKING' || snap.state === 'WAITING' || snap.state === 'ERROR')
    // 状态行是**单** span（整串「心情 · 消息 · 运行中」），与桌面端 menuRow 同构：
    // 定宽菜单里只有让整串落在 :first-child 上，才会走那条 min-width:0 + ellipsis
    // 的截断规则；拆成两个 span 时第二段不可收缩，长消息会直接溢出菜单圆角。
    var statusText = (MOODS[currentMood] || MOODS['06']) + ' · ' + (snap ? snap.message : '连接中') + (running ? ' · 运行中' : '')
    var status = makeRow(statusText)
    status.classList.add('rm2-pet-menu-status')
    container.appendChild(status)
    container.appendChild(makeSep())
    // ---- 外观：即时可见，全部就地调 ----
    container.appendChild(makeSliderRow('角色大小', 0.5, 2, 'scale'))
    container.appendChild(makeSliderRow('透明度', 0.3, 1, 'opacity'))
    container.appendChild(makeToggleRow('左右镜像', snap ? snap.mirror === true : false, function () {
      var next = !(lastSnapshot ? lastSnapshot.mirror === true : false)
      void patchConfig('mirror', next)
      if (lastSnapshot) {
        lastSnapshot = { ...lastSnapshot, mirror: next }
        applyVisuals(lastSnapshot)
      }
      return next
    }))
    container.appendChild(makeSep())
    // ---- 行为：开关即时生效，且一律写配置（否则快照会按配置把本地状态翻回去）----
    container.appendChild(makeToggleRow('锁定位置', lockedNow, function () {
      var next = !lockedNow
      lockedNow = next
      syncPetCursor()
      void patchConfig('locked', next)
      return next
    }))
    var pauseRow = makeToggleRow('暂停动画', paused, function () {
      var next = !paused
      setPaused(next)
      // 必须写配置：applySnapshot 每次都按 config.paused 校正本地 paused，
      // 只改本地会在下一次快照被翻回去（旧实现点了像没生效）。
      void patchConfig('paused', next)
      return next
    })
    // 悬停就先把帧表解出来（120–160 帧，约 0.1–0.4s），点下去即可立刻冻结
    pauseRow.addEventListener('mouseenter', function () { void __gifFrame.warm(img.src) })
    container.appendChild(pauseRow)
    container.appendChild(makeToggleRow('显示气泡', lastSnapshot ? lastSnapshot.bubble !== false : true, function () {
      var next = !(lastSnapshot ? lastSnapshot.bubble !== false : true)
      // 与设置中的总开关逻辑一致：关闭→全部子开关关闭；开启→全部子开关打开。
      // 三项一起写入，避免中间态被 SSE 快照读到。
      void patchConfigFields({
        showBubble: next,
        showBubbleStatus: next,
        showBubbleUsage: next,
      })
      if (lastSnapshot) lastSnapshot = { ...lastSnapshot, bubble: next }
      return next
    }))
  }

  // 动作共用一份定义。官方弹层将其放在控件之后，选中、收起和失败提示由宿主处理。
  function petMenuActions() {
    var snap = lastSnapshot
    var readOnly = !canEditPet()
    var actions = [
      { id: 'draw', label: '画画', afterContent: true, run: playDraw },
      { id: 'reset', label: '重置位置', afterContent: true, disabled: readOnly, failureLabel: '重置位置失败', run: resetPos },
    ]
    if (snap && snap.desktopMode) {
      var state = desktopStates[desktopStatusOf(snap)]
      if (state.retryable) {
        actions.push({
          id: 'retry', label: state.label + ' · 点击重试', afterContent: true,
          failureLabel: '桌面窗口启动请求失败，请重试',
          run: async function () { if (!await retryDesktop()) throw new Error('桌面窗口启动请求失败') },
        })
      } else {
        actions.push({ id: 'progress', label: state.label, disabled: true, afterContent: true })
      }
    }
    var nextMode = !(snap && snap.desktopMode)
    actions.push({
      id: 'desktop', label: nextMode ? '开启桌面悬浮模式' : '关闭桌面悬浮模式', afterContent: true,
      disabled: readOnly, failureLabel: '无法保存桌面模式设置',
      run: async function () { if (!await patchConfig('desktopMode', nextMode)) throw new Error('无法保存桌面模式设置') },
    })
    return actions
  }

  function buildMenuContent() {
    buildMenuControls(menu)
    menu.appendChild(makeSep())
    petMenuActions().forEach(function (action) {
      var row = makeRow(action.label, !action.disabled)
      if (action.disabled) row.classList.add('rm2-pet-menu-status')
      else row.addEventListener('click', function () {
        if (disposed) return
        var result = action.run()
        if (action.id === 'draw') closeMenu()
        else result.then(function () { if (action.id !== 'retry') closeMenu() })
          .catch(function () { row.firstChild.textContent = action.failureLabel || '请求失败 · 点击重试' })
      })
      menu.appendChild(row)
    })
  }

  // 平时锚角色顶右（紧凑，气泡在 absolute 里不撑 dock）；菜单矩形与气泡相交
  // 才改走包围盒避让。贴边仍是右→左→上。与桌面 pet-view.html 同一套。
  function menuBoxOf(el) {
    if (!el) return null
    var cr = el.getBoundingClientRect()
    if (cr.width < 1 || cr.height < 1) return null
    return { top: cr.top, left: cr.left, right: cr.left + cr.width, bottom: cr.top + cr.height }
  }
  function unionMenuBox(a, b) {
    if (!a) return b
    if (!b) return a
    return {
      top: Math.min(a.top, b.top),
      left: Math.min(a.left, b.left),
      right: Math.max(a.right, b.right),
      bottom: Math.max(a.bottom, b.bottom),
    }
  }
  function sideMenuPos(r, mw, mh, W, H) {
    // 角色盒子拿不到时（贴纸还没解码完 → img 高 0，menuBoxOf 判空）按视口右下角锚定：
    // 网页宠物本来就停在右下角。不加这一层会拿 null 去读 r.right 抛错，菜单停在旧坐标上。
    if (!r) r = { top: H - 48, left: W - 48, right: W - 48, bottom: H - 48 }
    var left, top
    if (r.right + 8 + mw <= W - 4) {
      left = r.right + 8
      top = Math.max(4, Math.min(r.top, H - mh - 4))
    } else if (r.left - 8 - mw >= 4) {
      left = r.left - mw - 8
      top = Math.max(4, Math.min(r.top, H - mh - 4))
    } else {
      left = Math.max(4, Math.min(r.right - mw, W - mw - 4))
      top = Math.max(4, r.top - mh - 8)
    }
    return { left: left, top: top }
  }
  function menuPosition(mw, mh) {
    var W = window.innerWidth || 1280
    var H = window.innerHeight || 800
    var pet = menuBoxOf(img) || menuBoxOf(dock)
    var bubbleBox = unionMenuBox(menuBoxOf(bubbleStack), menuBoxOf(bubble))
    var cluster = unionMenuBox(pet, bubbleBox) || pet
    var pos = sideMenuPos(pet, mw, mh, W, H)
    if (bubbleBox && pos.left < bubbleBox.right && pos.left + mw > bubbleBox.left && pos.top < bubbleBox.bottom && pos.top + mh > bubbleBox.top) {
      pos = sideMenuPos(cluster, mw, mh, W, H)
    }
    return pos
  }
  function openMenuAt() {
    buildMenuContent()
    menu.style.display = 'block'
    var pos = menuPosition(menu.offsetWidth, menu.offsetHeight)
    menu.style.left = pos.left + 'px'
    menu.style.top = pos.top + 'px'
    menuOpen = true
  }
  function closeMenu() {
    menu.style.display = 'none'
    menuOpen = false
    var active = hostMenus?.active.getSnapshot()
    if (active?.kind === menuKind && active.value?.generation === generation) hostMenus.close()
  }

  // 右键菜单服务与内容插槽必须同时可用，否则保留完整的页面菜单。
  // 用声明的生命周期管理动作注册，卸载和重载时只关闭本实例打开的菜单。
  var menuKind = 'dsh-pet-remielle'
  var hostMenus
  var menuTrigger
  var stopOverlay, stopMenu
  // 根插槽负责提供 Hook。只在 React 组件内调用它，原有桌宠节点仍由本插件持有。
  function PetMenuBinding({ useContextMenu }) {
    var bindings = useContextMenu()
    React.useLayoutEffect(function () {
      if (!bindings?.getTriggerProps) return
      var trigger = bindings.getTriggerProps({ kind: menuKind, value: { generation } })
      menuTrigger = trigger
      return function () { if (menuTrigger === trigger) menuTrigger = null }
    }, [bindings])
    return null
  }
  function registerPetSurfaces(scope) {
    if (disposed) return
    var slots = scope.get?.('slots') || scope.slots
    if (!slots?.inject || !slots.register) return
    // 插槽既可能立即可用，也可能稍后才声明。旧实例尚未撤销同名入口时，
    // 不能让注册冲突沿着延迟回调抛回宿主，保留原来的 body 和本地菜单。
    function watchSlot(name, install) {
      return slots.inject(name, function () {
        if (!disposed && generation === window.__rm2PetGeneration) {
          try { return install() } catch (error) { /* 入口被占用 */ }
        }
        return function () {}
      })
    }
    stopOverlay = watchSlot('shell.overlay', function () {
      return slots.register({ name: 'shell.overlay', id: menuKind }, function PetOverlay(props) {
        return React.createElement('div', {
          ref: attachPetOverlay, style: { display: 'contents', pointerEvents: 'auto' },
        }, props?.useContextMenu ? React.createElement(PetMenuBinding, { useContextMenu: props.useContextMenu }) : null)
      })
    })
    stopMenu = watchSlot('contextMenu.content', function () {
      var menus = optionalService('contextMenus')
      if (!menus?.register || !menus.open || !menus.close || !menus.active?.getSnapshot) return function () {}
      var unregister = slots.register({ name: 'contextMenu.content', key: menuKind }, function PetMenu(props) {
        if (props.target.value?.generation !== generation) return null
        return React.createElement('div', { className: 'rm2-pet-menu-controls', ref: buildMenuControls })
      })
      var withdraw
      try {
        withdraw = menus.register({
          id: menuKind, target: menuKind, order: 0,
          observe: function () {
            return [{
              getSnapshot: function () { return currentDesktopStatus },
              subscribe: function (notify) {
                desktopListeners.add(notify)
                return function () { desktopListeners.delete(notify) }
              },
            }]
          },
          resolve: function (value) { return !disposed && value?.generation === generation ? petMenuActions() : [] },
        })
      } catch (e) {
        unregister()
        return function () {}
      }
      hostMenus = menus
      return function () {
        closeMenu()
        hostMenus = null
        withdraw()
        unregister()
      }
    })
  }
  if (typeof ctx.inject === 'function') ctx.inject(['slots'], registerPetSurfaces)
  else registerPetSurfaces(ctx)

  function outsideDown(e) {
    if (menuOpen && !menu.contains(e.target)) closeMenu()
  }
  document.addEventListener('pointerdown', outsideDown, true)

  function showPetMenu(e) {
    if (disposed || e.defaultPrevented) return
    var keyboard = e.type === 'keydown'
    if (hostMenus) {
      var trigger = keyboard ? menuTrigger?.onKeyDown : menuTrigger?.onContextMenu
      if (trigger) {
        // 原生 DOM 到官方手势的桥接。鼠标保留气泡避让，键盘由宿主按触发元素定位。
        var point = keyboard ? null : petMenuPoint()
        try {
          trigger({
            nativeEvent: e, currentTarget: dock, target: e.target,
            clientX: point?.x, clientY: point?.y, key: e.key, repeat: e.repeat,
            shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey,
            get defaultPrevented() { return e.defaultPrevented },
            preventDefault: function () { e.preventDefault() },
            stopPropagation: function () { e.stopPropagation() },
          })
          if (e.defaultPrevented) { menu.style.display = 'none'; menuOpen = false }
          return
        } catch (error) { /* 宿主菜单切换中，使用下方显式打开路径 */ }
      }
    }
    // 精简宿主没有触发器时仍遵循官方的事件消费与焦点规则。
    e.preventDefault()
    e.stopPropagation()
    dock.focus({ preventScroll: true })
    if (hostMenus) {
      try {
        hostMenus.open({ kind: menuKind, value: { generation: generation } }, petMenuPoint())
        menu.style.display = 'none'
        menuOpen = false
        return
      } catch (error) { /* 宿主服务切换期间回退 */ }
    }
    openMenuAt()
  }
  function petMenuPoint() {
    var rows = lastSnapshot?.desktopMode ? 11 : 10
    var pos = menuPosition(240, rows * 34 + 50)
    return { x: pos.left, y: pos.top }
  }
  dock.addEventListener('contextmenu', showPetMenu)
  dock.addEventListener('keydown', function (e) {
    if (e.defaultPrevented || e.repeat || e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) showPetMenu(e)
    else if (e.key === 'Escape' && menuOpen) closeMenu()
  })

  sync()
  var releaseAccountRefresh = subscribeAccountRefresh(ctx)

  // ctx.effect 和 onPluginGone 都可能触发清理，确保只执行一次。
  var tornDown = false
  function teardownPetClient() {
    if (tornDown) return
    tornDown = true
    cancelNavigation()
    for (var event of editEvents) document.removeEventListener(event, noteEdit, true)
    if (activePet?.teardown === teardownPetClient) activePet = null
    visual.dispose()
    if (pluginCtx === ctx) {
      pluginCtx = null
      syncedSettings = undefined
    }
    clearReportedCurrentSession()
    clearReportedHostTheme()
    disposed = true
    unsubscribeStatus?.()
    unsubscribeWorkspaces?.()
    window.removeEventListener('pagehide', suspendReports)
    window.removeEventListener('pageshow', restoreReports)
    window.removeEventListener('beforeunload', clearReportedCurrentSession)
    window.removeEventListener('blur', clearReportedCurrentSession)
    window.removeEventListener('focus', onCurrentSessionFocus)
    window.removeEventListener('resize', onViewportResize)
    img.removeEventListener('load', onViewportResize)
    bubbleLayout.reset()
    window.removeEventListener('blur', hidePetTipOnLeave)
    document.removeEventListener('visibilitychange', hidePetTipOnVisibility)
    document.removeEventListener('mouseleave', hidePetTipOnLeave)
    window.removeEventListener('scroll', hidePetTipOnLeave, true)
    document.removeEventListener('pointerdown', hidePetTipOnLeave, true)
    document.removeEventListener('visibilitychange', onCurrentSessionVisibilityChange)
    document.removeEventListener('DOMContentLoaded', watchHostTheme)
    window.removeEventListener('beforeunload', clearReportedHostTheme)
    themeOff?.()
    if (hostThemeMutationObserver) {
      try { hostThemeMutationObserver.disconnect() } catch (e) { /* already disconnected */ }
      hostThemeMutationObserver = null
    }
    if (hostThemeHeartbeatTimer) {
      window.clearInterval(hostThemeHeartbeatTimer)
      hostThemeHeartbeatTimer = 0
    }
    if (intervalId) window.clearInterval(intervalId)
    stopMenu?.()
    stopOverlay?.()
    document.removeEventListener('pointerdown', outsideDown, true)
    // 断开 SSE、注销余额订阅、清掉全部遗留定时器与游离节点，
    // 否则插件禁用再启用（或 HMR）会累积连接、监听器与 detached DOM
    if (stream) { try { stream.close() } catch (e) { /* already closed */ } stream = null }
    if (unsubBalance) { try { unsubBalance() } catch (e) { /* ignore */ } unsubBalance = null }
    if (generation === window.__rm2PetGeneration) window.__petBalance?.setEnabled?.(false)
    releaseAccountRefresh?.()
    // 悬停浮层：清掉兜底计时器并移除节点，避免禁用后浮层还挂到 20s。
    try { hidePetTip() } catch (e) { /* ignore */ }
    if (petTip && petTip.parentNode) petTip.remove()
    if (balanceWaitTimer) window.clearInterval(balanceWaitTimer)
    if (pulseFallbackTimer) window.clearTimeout(pulseFallbackTimer)
    if (confirmHideTimer) window.clearTimeout(confirmHideTimer)
    teardownUpdateUi()
    bubbleIdle.cancel()
    for (const el of bubbleEls.values()) clearBubbleTitleTimer(el)
    bubbleEls.clear()
    try { picStop() } catch (e) { /* ignore */ }
    confirmOverlay.remove()
    picEl.remove()
    styleEl.remove()
    root.remove()
    menu.remove()
  }
  activePet = { generation: generation, visual: visual, teardown: teardownPetClient }
  ctx.effect(function () { return teardownPetClient })
  onPluginGone(teardownPetClient)
  // 诊断入口：控制台 __rm2Pet.roots() 正常应为 1；出现两只时先看它。
  try {
    window.__rm2Pet = {
      roots: function () { return document.querySelectorAll('[data-rm2-pet-root]').length },
      bootId: function () { return seenBootId },
    }
  } catch (e) { /* 非浏览器环境 */ }
}

/** ---------- plugin settings slots ---------- */

/** The modern Plugins page asks for a summary and a full configuration page. */
function RemielleBundleConfig(props) {
  if (props && props.view === 'summary') return null
  return React.createElement(PetsSection, { embedded: true })
}

function registerSettingsSlots(ctx) {
  // 页面主动清理时一并撤下设置入口。
  var slotDisposers = []
  var trackSlot = function (dispose) {
    if (typeof dispose === 'function') slotDisposers.push(dispose)
    return dispose
  }
  var register = function (slots, scope) {
    if (!slots || typeof slots.inject !== 'function') return
    var effect = function (fn, label) {
      if (scope && typeof scope.effect === 'function') return scope.effect(fn, label)
      return fn()
    }

    // DSH 0.1.7+: a bundle owns its configuration on the Plugins page.
    effect(function () { return slots.inject('plugins.bundle.config', function () {
      return trackSlot(slots.register({
        name: 'plugins.bundle.config',
        key: RM_PLUGIN_PACKAGE,
        label: function () { return '蕾米埃尔桌宠' },
        inject: function () { return {} },
      }, RemielleBundleConfig))
    }) }, 'dsh-pet-remielle: plugin page')

    // 设置页与插件详情页共用同一组件和配置，两个入口同时保留。
    effect(function () { return slots.inject('settings.section', function () {
      return trackSlot(slots.register({
        name: 'settings.section', id: 'pets', order: 25,
        label: function () { return '宠物管理' },
        inject: function () { return {} },
      }, PetsSection))
    }) }, 'dsh-pet-remielle: settings section')
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['slots'], function (scope) {
      var slots = scope && typeof scope.get === 'function' ? scope.get('slots') : null
      register(slots, scope)
    })
  } else {
    register(ctx.slots)
  }
  onPluginGone(function () {
    while (slotDisposers.length) {
      try { slotDisposers.pop()() } catch (e) { /* slot unregister must not block teardown */ }
    }
  })
}

/** ---------- plugin entry ---------- */

function apply(ctx, config) {
  if (typeof document === 'undefined' || !document.body) return
  try { activePet?.teardown() } catch (e) { /* 旧实例收尾失败不阻断新实例 */ }
  pluginCtx = ctx
  syncedSettings = config

  mountPet(ctx)
  registerSettingsSlots(ctx)
  resumePendingUpdate()
}

module.exports = {
  name: 'dsh-pet-remielle-client',
  inject: ['sessions'],
  apply: apply,
}

return module.exports
} })
