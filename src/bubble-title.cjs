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
