/**
 * dsh-pet-remielle balance controller (client side).
 *
 * This controller owns NO DOM. It fetches the balance, keeps the
 * rolling-number animation, then emits "display frames" that the pet's
 * OWN status bubble renders.
 *
 * Emitted frames (via subscribe):
 *   { kind: 'status' }                         -> show the pet's session status
 *   { kind: 'balance', label, amount, detail, period, color } -> balance + time period
 *
 * Interactions:
 *   - 60s auto-refresh (silent; the balance number rolls if it changes while
 *     the balance view is open)
 *   - showBalance / showStatus: page-based navigation (dot / wheel); stays
 *     on the current page until the user switches
 */

;(function () {
  'use strict'
  if (window.__petBalance) return

  var BALANCE_URL = '/plugins/dsh-pet-remielle/balance'
  var REFRESH_MS = 60000
  var ANIM_MS = 700
  var FETCH_TIMEOUT_MS = 25000

  var usageMode = 'ledger'
  var state = { balance: null, currency: 'CNY', todayUsage: null, isPeak: false, status: 'loading', message: '', usageError: '' }
  var shown = null
  var pending = null
  var animId = null
  var mode = 'status' // 'status' | 'balance' | 'random'
  var pollTimer = null
  var polling = null
  var revision
  var listeners = []

  // ---- helpers ----
  function pickOne(arr) { return arr[Math.floor(Math.random() * arr.length)] }
  function fmt(balance, currency) {
    // 未知余额显示 “--”，绝不把 null/未取到 显示成 ¥0.00（金额敏感，避免误导“余额耗尽”）
    if (balance === null || balance === undefined || !isFinite(Number(balance))) return '--'
    var num = Number(balance)
    var fixed = num.toFixed(2)
    currency = /^[A-Z]{3}$/.test(String(currency || '')) ? String(currency) : 'CNY'
    return currency === 'CNY' ? '¥ ' + fixed : fixed + ' ' + currency
  }

  function emit(frame) {
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i](frame) } catch (e) { /* ignore */ }
    }
  }

  function periodText() {
    return state.isPeak ? '高峰时段' : '空闲时段'
  }
  function periodColor() {
    return state.isPeak ? '#e0433f' : '#2fa24c'
  }

  function currencyOrder(values) {
    var codes = Object.keys(values).sort()
    var primary = codes.indexOf(state.currency)
    if (primary > 0) codes.unshift(codes.splice(primary, 1)[0])
    return codes
  }

  function emitBalance(amount) {
    var used = state.todayUsage !== null && state.todayUsage !== undefined ? fmt(state.todayUsage, state.currency) : '--'
    if (state.usageByCurrency) {
      used = currencyOrder(state.usageByCurrency).map(function (code) {
        return fmt(state.usageByCurrency[code], code)
      }).join(' / ')
    }
    var detail = '今日已用 ' + used
    var period = periodText()
    var color = periodColor()
    // 失败时可观测：把时段替换为"获取失败"，不要把错误信息再拼进 detail（客户端会再拼一次 · period，会重复）
    if (state.status === 'error' && state.message) {
      period = '获取失败'
      color = '#c0392b'
    } else if (state.status === 'stale') {
      period = '上次余额'
      color = '#b26a00'
    } else if (state.usageError) {
      // 余额正常、但实时用量令牌被拒时，usageMode 已回落记账；把这件事说出来，
      // 否则用户只看到一个「今日已用」数字，不知道它不是实时的。
      period = '实时用量不可用'
      color = '#b26a00'
    }
    emit({
      kind: 'balance',
      label: 'DeepSeek 余额',
      amount: fmt(amount !== undefined ? amount : shown, state.currency) + (state.otherBalances || ''),
      detail: detail,
      period: period,
      color: color,
    })
  }

  // ---- rolling number animation: emits one frame per animation step ----
  function animateAmount(from, to, currency) {
    if (animId) cancelAnimationFrame(animId)
    if (from === null || !isFinite(from)) from = to
    if (from === to) {
      shown = to
      emitBalance(to)
      return
    }
    var startTime = null
    function step(ts) {
      if (startTime === null) startTime = ts
      var t = Math.min(1, (ts - startTime) / ANIM_MS)
      var eased = 1 - Math.pow(1 - t, 3)
      var val = from + (to - from) * eased
      emitBalance(val)
      if (t < 1) {
        animId = requestAnimationFrame(step)
      } else {
        animId = null
        shown = to
        emitBalance(to)
      }
    }
    animId = requestAnimationFrame(step)
  }

  // ---- refresh ----
  function clearAmounts() {
    if (animId) cancelAnimationFrame(animId)
    animId = null
    shown = state.balance = state.todayUsage = null
    state.usageByCurrency = null
    state.otherBalances = ''
    state.usageError = ''
  }

  function resetBalance() {
    if (pending) pending.controller?.abort()
    pending = null
    clearAmounts()
    state.status = 'loading'
    state.message = ''
    if (mode === 'balance') emitBalance(null)
  }

  function refresh(manual) {
    if (!polling) return
    if (pending) return pending.promise
    if (manual || state.balance === null) state.status = 'loading'
    var ctrl = null
    var timer = null
    try {
      ctrl = new AbortController()
      timer = setTimeout(function () { try { ctrl.abort() } catch (e) {} }, FETCH_TIMEOUT_MS)
    } catch (e) {}
    var request = pending = { controller: ctrl }
    request.promise = fetch(BALANCE_URL, { method: manual ? 'POST' : 'GET', cache: 'no-store', signal: ctrl ? ctrl.signal : undefined })
      .then(function (r) {
        // 宿主鉴权层可在请求到达插件前直接拒绝，此时响应不一定是 JSON。
        if (r.status === 401 || r.status === 403) return { ok: false, code: 'HTTP', transient: false }
        return r.json()
      })
      .then(function (data) {
        if (pending !== request) return
        if (data && data.ok) {
          var nb = Number(data.totalBalance)
          var nc = String(data.currency || 'CNY')
          // 不在来源或币种之间插值，避免把上一个账户的数字短暂标成新币种。
          if (state.source !== data.balanceSource || nc !== state.currency) clearAmounts()
          var changed = state.balance !== null && nb !== state.balance
          state.source = data.balanceSource
          state.balance = nb
          state.currency = /^[A-Z]{3}$/.test(nc) ? nc : 'CNY'
          state.otherBalances = currencyOrder(data.balances || {}).filter(function (code) {
            return code !== state.currency
          }).map(function (code) { return ' / ' + fmt(data.balances[code], code) }).join('')
          state.message = ''
          state.usageError = data.usageError ? String(data.usageError) : ''
          state.todayUsage = data.todayUsage !== undefined ? data.todayUsage : null
          state.usageByCurrency = data.usageByCurrency || null
          state.isPeak = !!data.isPeak
          // 宿主可能在临时故障时返回上次成功的完整快照，金额可用但时段可能已过。
          state.status = data.stale ? 'stale' : 'ok'
          if (changed && mode === 'balance') {
            animateAmount(shown, nb, nc)
          } else if (changed) {
            shown = nb
          } else if (shown === null || !isFinite(shown)) {
            shown = nb
          }
          if (mode === 'balance') emitBalance(shown)
        } else {
          // 明确拒绝或凭据消失时不能沿用旧金额，瞬时网络故障仍允许使用最近一次值。
          if (data && (data.code === 'NO_KEY' || data.code === 'SUPERSEDED' || data.transient === false)) clearAmounts()
          state.status = 'error'
          state.usageError = ''
          state.message = (data && data.error) ? String(data.error) : '获取失败'
          if (mode === 'balance') emitBalance(shown)
        }
      })
      .catch(function () {
        if (pending !== request) return
        state.status = 'error'
        state.message = '获取失败'
        if (mode === 'balance') emitBalance(shown)
      })
      .finally(function () {
        if (pending === request) pending = null
        if (timer) clearTimeout(timer)
      })
    return request.promise
  }

  function setEnabled(on, nextRevision) {
    // Web 与独立桌面窗共用快照；首次快照建立基准，重复帧和迟到帧不重复查询。
    if (!on && nextRevision === undefined) revision = undefined // 同一页重挂载时恢复新宿主的计数
    var changed = false
    if (Number.isSafeInteger(nextRevision)) {
      if (revision !== undefined && nextRevision < revision) return
      changed = revision !== undefined && nextRevision !== revision
      revision = nextRevision
    }
    var next = on === true
    if (next === polling && !changed) return
    if (!next || changed) resetBalance()
    polling = next
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null }
    if (polling) {
      refresh(false)
      pollTimer = setInterval(function () { refresh(false) }, REFRESH_MS)
    }
  }

  // ---- public API ----
  window.__petBalance = {
    init: function (modeArg) {
      usageMode = modeArg === 'token' ? 'token' : 'ledger'
      if (polling === null) setEnabled(true)
      else refresh(false)
    },
    setUsageMode: function (m) {
      var next = m === 'token' ? 'token' : 'ledger'
      if (next === usageMode) return
      usageMode = next
      resetBalance()
      refresh(false)
    },
    /** 用量子开关关闭时停掉 60s 轮询，开启时恢复（立即拉一次）。 */
    setEnabled: setEnabled,
    /** Switch to balance mode for page-based navigation. */
    showBalance: function () {
      mode = 'balance'
      emitBalance(shown)
      if (polling === null) setEnabled(true)
      else refresh(false)
    },
    /** Switch back to status mode. */
    showStatus: function () {
      mode = 'status'
      if (animId) cancelAnimationFrame(animId)
      animId = null
      shown = state.balance
      emit({ kind: 'status' })
    },
    /** 外部事件（账号过期等）触发时立即拉一次，不必等下一轮 60s 轮询。 */
    refresh: function (options) {
      if (options?.accountChanged) resetBalance()
      return refresh(true)
    },
    subscribe: function (cb) {
      listeners.push(cb)
      return function () {
        var i = listeners.indexOf(cb)
        if (i !== -1) listeners.splice(i, 1)
      }
    },
    fmt: fmt,
  }
})()
