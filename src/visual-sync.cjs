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
    let desktopMode
    let stamps = {}         // 与 pending 一一对应的输入时间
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
      // 两端共用系统时钟，记录输入时刻，避免把防抖和排队时间计入顺序。
      stamps[field] = Date.now()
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
      desktopMode = undefined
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

    function ready() {
      return hasVisual(host) && (!desktopMode || !!host.bootId)
    }

    function receive(snapshot, batch, superseded = false) {
      if (disposed || !hasVisual(snapshot) || snapshot.kind) return
      // 旧请求只合并同代带版本的外观。已经见过版本的客户端也不能被无版本的响应覆盖。
      const sameHost = snapshot.bootId === host.bootId
      if (!sameHost && (superseded || !snapshot.bootId)) return
      if ((superseded || (sameHost && host.visualRevision != null)) && !Number.isSafeInteger(snapshot.visualRevision)) return
      const wasReady = ready()
      const previous = host
      const restarted = !sameHost && host.bootId
      if (restarted) reset()
      updateHost(snapshot)
      // 切换桌面模式不一定改变外观版本。
      if (!superseded && snapshot.desktopMode != null) desktopMode = snapshot.desktopMode
      const confirmed = batch && awaitingRead === batch && !snapshot.visualPending
      if (confirmed) awaitingRead = undefined
      if (confirmed || restarted || host.scale !== previous.scale || host.opacity !== previous.opacity) {
        notify(superseded ? 'refresh' : 'snapshot')
      }
      if (!wasReady && ready() && debounce === undefined) void flush()
    }

    async function flush() {
      clock.clearTimeout(debounce)
      debounce = undefined
      // 表单可能先于首份宿主状态可用。保留预览，等确定模式和宿主实例再保存。
      if (disposed || active || !Object.keys(pending).length || !ready()) return
      const controller = typeof AbortController === 'function' ? new AbortController() : null
      const job = active = { patch: pending, controller }
      const visualEdit = desktopMode ? { bootId: host.bootId, stamps } : undefined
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
      get desktopMode() { return desktopMode },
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
