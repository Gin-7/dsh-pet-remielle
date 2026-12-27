/**
 * Turn-hang watchdog (host half) — 兜底「强行终止会话后永久卡在分析阶段」。
 *
 * 用户在 GUI 强杀会话时，DSH agent-loop 补写的 turn/end 既可能没有落盘、
 * 也不向 live 事件总线广播（仅冷读日志时 repair 补 turn/end{kind:'interrupted'}），
 * 插件侧只见事件流戛然而止，reducer 永远停在 THINKING（如 step/start 的
 * 「分析阶段」）。本模块记录每个会话最近一次事件的
 * 时刻，配合 reducer.states() 扫描仍在 THINKING/WORKING 且超过阈值无任何
 * 事件的会话；WAITING/ERROR/IDLE 不判悬挂——审批与等待用户回答可以合法
 * 等待很久。命中后先向宿主复核，确认空闲才由 index.js 合成 aborted。
 */

/** 正常流式期间 chunk 事件频繁，3 分钟无任何事件即复核任务是否仍在运行。 */
export const TURN_STALL_THRESHOLD_MS = 180_000

/** 看门狗扫描周期（index.js 里 setInterval 的间隔）。 */
export const TURN_WATCHDOG_INTERVAL_MS = 30_000

function isStallProne(state) {
  return state === 'THINKING' || state === 'WORKING'
}

/**
 * 复核按会话去重。新事件、换回合、销毁都会撤销旧读，即使时间戳相同也不会误收尾。
 */
export function createTurnWatchdog({ thresholdMs = TURN_STALL_THRESHOLD_MS, now = Date.now, signal } = {}) {
  const lastSeenMs = new Map()
  const checks = new Map()
  function cancel(id) {
    const check = checks.get(id)
    if (!check) return
    checks.delete(id)
    check.abort()
  }
  function dispose() {
    signal?.removeEventListener('abort', dispose)
    lastSeenMs.clear()
    for (const id of checks.keys()) cancel(id)
  }
  signal?.addEventListener('abort', dispose, { once: true })
  return {
    dispose,
    /** 任一 session/event 到达时刷新该会话的活跃时间戳。 */
    feed(sessionId) {
      if (!sessionId) return
      cancel(String(sessionId))
      lastSeenMs.set(String(sessionId), now())
    },
    /** turn/end 或 session/disposed 后回合已收尾，条目随之移除。 */
    end(sessionId) {
      if (!sessionId) return
      cancel(String(sessionId))
      lastSeenMs.delete(String(sessionId))
    },
    /** 缺少 state 接口时沿用静默阈值。读取失败或超时只跳过这次，下轮再查。 */
    async verify(sessionId, service, onStalled) {
      if (signal?.aborted || checks.has(sessionId) || !lastSeenMs.has(sessionId)) return
      if (typeof service?.state === 'function') {
        const check = new AbortController()
        checks.set(sessionId, check)
        const timeout = setTimeout(() => check.abort(), 5000)
        timeout.unref?.()
        try {
          // 即使宿主没有响应取消，也要释放本轮复核。
          const cancelled = new Promise(resolve => check.signal.addEventListener('abort', () => resolve(null), { once: true }))
          const state = await Promise.race([service.state({ sessionId }, check.signal), cancelled])
          if (check.signal.aborted || state?.running !== false || state.pendingInput?.length || state.queue?.length) return
          // active 只表示 Agent 尚在注册表里，空闲的 Agent 也可以是 active。
        } catch {
          return
        } finally {
          clearTimeout(timeout)
          if (checks.get(sessionId) === check) checks.delete(sessionId)
        }
      }
      lastSeenMs.delete(sessionId)
      onStalled(sessionId)
    },
    /**
     * 扫描 reducer.states() 快照，返回超阈值且仍处 THINKING/WORKING 的
     * 会话 id 列表；未 feed 过或已 end 的会话天然不会命中。
     */
    tick(states, at = now()) {
      const stalled = []
      for (const entry of Array.isArray(states) ? states : []) {
        const sessionId = String(entry?.sessionId ?? '')
        const seen = lastSeenMs.get(sessionId)
        if (seen === undefined) continue
        if (!isStallProne(entry.state)) continue
        if (at - seen < thresholdMs) continue
        stalled.push(sessionId)
      }
      return stalled
    },
  }
}
