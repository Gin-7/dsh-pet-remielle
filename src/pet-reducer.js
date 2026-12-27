/**
 * Pure, testable state machine that turns DSH session events into pet
 * messages (state / pulse / task). The shape is:
 *
 *  - every rendered message carries a `mood` (remielle sticker id), derived
 *    from state + phase (THINKING -> '04', tools -> '02', ...);
 *  - assistant output streaming is tracked as a THINKING phase 'streaming'
 *    so the "绘制中" sticker shows while text is being written;
 *  - SUCCESS / ERROR are transient PULSE overlays with a TTL (the browser
 *    client shows them until the deadline, then falls back to durable state).
 */

import { createRequire } from 'node:module'
import {
  PetMessageKind,
  PetState,
  createMessage,
} from './protocol.js'
import {
  activityCopy,
  activityStage,
  statusCopy,
  taskCopy,
} from './status-copy.js'

const { compareSessions } = createRequire(import.meta.url)('./session-order.cjs')

const statePriority = Object.freeze({
  [PetState.WAITING]: 60,
  [PetState.ERROR]: 50,
  [PetState.WORKING]: 30,
  [PetState.THINKING]: 20,
  [PetState.IDLE]: 0,
  [PetState.DISCONNECTED]: -1,
})

const ASK_USER_TOOL = 'ask_user_question'
const PLAN_REVIEW_TOOL = 'exit_plan_mode'

function toolActivity(name) {
  const value = String(name || '').toLowerCase()
  if (/search|grep|find|glob|web|read|fetch|open/.test(value)) return 'searching'
  if (/write|edit|patch|replace|create|move|delete/.test(value)) return 'editing'
  if (/test|check|lint|build|verify/.test(value)) return 'testing'
  if (/shell|bash|exec|command|terminal|powershell/.test(value)) return 'commanding'
  return 'using-tool'
}

function sessionIdOf(session) {
  return String(session?.header?.id ?? session?.id ?? 'unknown-session')
}

export function isSubagent(session) {
  return session?.header?.origin === 'subagent'
    || Number(session?.header?.delegationDepth ?? 0) > 0
}

function cleanProjectName(value) {
  const text = String(value ?? '').trim()
  if (!text) return undefined
  const pathParts = text.split(/[\\/]/u).filter(Boolean)
  const candidate = pathParts.length > 1 ? pathParts.at(-1) : text
  return candidate.replace(/\s+/gu, ' ').slice(0, 40) || undefined
}

/** 标题规范化：DSH 写入 `session/title` 时已按 `maxTitleBytes` 规范化，这里只做
 *  trim 与空值判定，不再额外截断（与 DSH 的 `foldSessionTitle` 口径一致）。 */
function normalizeTitle(value) {
  return String(value ?? '').trim()
}

/**
 * 现有会话的标题：先认实时 `session/title` 事件，再问注入的 `resolveTitle`。
 *
 * 恢复运行的老会话（DSH 重启后）不会重放标题事件，唯一正确的读法是宿主的
 * `sessionTitle` 服务——它自己按会话日志折出最新标题。reducer 因此不再直接翻
 * 会话日志：2026-09-09 起 DSH 把同步读事件（`snapshotEvents`/`eventAt`/
 * `ownEvents`）标为弃用并禁止新增调用，而 `sessionTitle.get()` 是官方替代。
 * `resolveTitle` 由宿主侧注入；返回 null 表示「标题服务当前不可用」（未安装、
 * 停用或被隔离），与 undefined「服务在、但该会话还没有标题」区分：前者不置
 * titleFolded，后续事件再试一次；后者折过一次就够，避免每条事件都让服务折日志。
 */
function conversationTitleOf(session, event, resolveTitle) {
  if (event?.type === 'session/title') {
    const text = normalizeTitle(event?.data?.title)
    if (text) return text
  }
  if (typeof resolveTitle !== 'function') return null
  try {
    const resolved = resolveTitle(session)
    if (resolved === null) return null
    return normalizeTitle(resolved) || undefined
  } catch {
    return null // 服务被隔离时访问会抛错，不能冒到事件热路径
  }
}

/**
 * 气泡第二行的项目名：宿主把 cwd 只挂在 `SessionHeader` 上——`Session` 类本身没有
 * `cwd`/`title`/`name`/`context`，header 也只有 version/id/createdAt/cwd/... 且是
 * 冻结的创建元数据；会话事件 payload 里没有 cwd（`EpochHeader` / `RequestContext`
 * 都不含），所以这是唯一来源。
 */
function projectNameOf(session) {
  return cleanProjectName(session?.header?.cwd)
}

function progressOf(todos) {
  if (!Array.isArray(todos) || todos.length === 0) return undefined
  const completed = todos.filter((todo) => ['completed', 'complete', 'done'].includes(todo?.status)).length
  const currentIndex = todos.findIndex((todo) => todo?.status === 'in_progress')
  return {
    completed,
    total: todos.length,
    current: currentIndex >= 0 ? currentIndex + 1 : undefined,
  }
}

function clipLine(text, max = 80) {
  const value = String(text ?? '').replace(/\s+/gu, ' ').trim()
  if (!value) return ''
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

function parseToolArgs(raw) {
  if (raw && typeof raw === 'object') return raw
  try { return JSON.parse(String(raw ?? '')) } catch { return null }
}

function approvalReason(reason) {
  let value = String(reason ?? '').replace(/\s+/gu, ' ').trim()
  if (!value) return ''
  // 去掉 auto-review 的固定前缀：`Auto review denied tool "ops_bash": 真正原因`。
  // 这段前缀在气泡里只挤占空间，工具名也不提供判断信息（冒号之后才是原因）；
  // 只有前缀、没有原因时返回空串，交给 approvalContent 回落到命令/描述。
  // 不依赖具体工具名与动词：任何以 Auto review 开头的机器前缀，只保留第一个冒号
  // （半角或全角）之后的内容；没有冒号（如「Auto review denied tool "x"」或中文
  // 「Auto review 拒绝了此调用。」）就整段丢弃，交给下面的命令/描述回落。
  const autoReview = value.match(/^auto review\b[^:：]*[:：]\s*(.*)$/iu)
  if (autoReview) value = autoReview[1].trim()
  else if (/^auto review\b/iu.test(value)) value = ''
  if (!value) return ''
  const match = value.match(/^escalate sandbox to \S+:\s*(.+)$/iu)
  return match ? match[1].trim() : value
}

function approvalContent(toolName, reason, argsRaw) {
  const why = clipLine(approvalReason(reason))
  if (why) return why
  const args = parseToolArgs(argsRaw)
  if (args && typeof args.justification === 'string' && args.justification.trim()) return clipLine(args.justification)
  if (args && typeof args.command === 'string' && args.command.trim()) return clipLine(args.command)
  if (args && typeof args.description === 'string' && args.description.trim()) return clipLine(args.description)
  return clipLine(toolName) || '等待确认'
}

function planReviewContent(argsRaw) {
  const args = parseToolArgs(argsRaw)
  const markdown = String(args?.plan ?? '').replace(/\r\n?/g, '\n').trim()
  if (!markdown) return '计划待审'
  const heading = markdown.match(/^#\s+(.+)$/mu)
  if (heading) return clipLine(heading[1]) || '计划待审'
  const paragraph = markdown.split(/\n\s*\n/u).map((part) => part.trim()).find(Boolean)
  return clipLine(paragraph || markdown) || '计划待审'
}

/** 取第一个问题（或标题）的短摘要，气泡悬停层与 timed 投影共用。 */
function questionSummaryOf(questions) {
  const first = Array.isArray(questions) ? questions[0] : undefined
  return clipLine(String(first?.question ?? first?.header ?? ''), 60)
}

function askSummaryOf(argsRaw) {
  return questionSummaryOf(parseToolArgs(argsRaw)?.questions)
}

/** Wait id for a timed question that stays answerable from the host projection. */
function answerableWaitId(callId) {
  return `answerable:${callId}`
}

function detailFor(record, stage = record.payload.stage) {
  const approval = record.waits?.find((wait) => wait.kind === 'approval')
  if (approval) {
    const parts = []
    if (record.project) parts.push(record.project)
    parts.push(approval.payload.preview || approval.payload.toolName || '等待确认')
    return parts.join(' · ')
  }
  const planReview = record.waits?.find((wait) => wait.kind === 'plan-review')
  if (planReview) {
    const parts = []
    if (record.project) parts.push(record.project)
    parts.push('计划待审')
    if (planReview.payload.preview && planReview.payload.preview !== '计划待审') parts.push(planReview.payload.preview)
    return parts.join(' · ')
  }
  const parts = []
  if (record.project) parts.push(record.project)
  if (record.progress?.total) parts.push(`已完成 ${record.progress.completed}/${record.progress.total} 步`)
  if (record.task) parts.push(record.task)
  else if (stage) parts.push(stage)
  return parts.join(' · ') || stage || 'DSH 任务'
}

/** Remielle sticker for the current durable state + phase. */
export function moodFor(state, phase) {
  // 流式输出（正在写回复）→ 绘制中；其它思考 → 思考中
  if (state === PetState.THINKING && phase === 'streaming') return '01'
  if (state === PetState.THINKING) return '04'
  if (state === PetState.WAITING) return '05'
  if (state === PetState.IDLE) return '06'
  if (state === PetState.DISCONNECTED) return '06'
  // WORKING (tool busy) and ERROR both show as "摸鱼中".
  return '02'
}

export class PetReducer {
  constructor({ includeSubagents = false, resolveTitle } = {}) {
    this.includeSubagents = includeSubagents
    this.resolveTitle = typeof resolveTitle === 'function' ? resolveTitle : undefined
    this.sessions = new Map()
    this.clock = 0
    this.selectedSessionId = undefined
    this.outputSignature = undefined
  }

  setIncludeSubagents(value) {
    const includeSubagents = value === true
    if (includeSubagents === this.includeSubagents) return []
    this.includeSubagents = includeSubagents
    if (!includeSubagents) {
      for (const [sessionId, record] of this.sessions) {
        if (record.subagent) this.sessions.delete(sessionId)
      }
    }
    return this.#render()
  }

  handle(session, event) {
    if (!event || typeof event.type !== 'string') return []
    const subagent = isSubagent(session)
    if (!this.includeSubagents && subagent) return []

    const sessionId = sessionIdOf(session)
    const record = this.#record(sessionId)
    record.subagent = subagent
    record.lastSeq = Number(event.seq ?? record.lastSeq)
    record.project = projectNameOf(session) ?? record.project
    // 标题来源有两个：实时 session/title 事件，或宿主 sessionTitle 服务（覆盖
    // 恢复会话）。后者每个会话只问一次（titleFolded 置位）——它是每条事件都会
    // 走的热路径，反复问没有意义；改名会派发新的 session/title 事件，仍走第一支。
    // 宿主侧 readSessionTitle 则每帧重试，两条口径刻意不同。
    if (event.type === 'session/title' || !record.titleFolded) {
      const nextTitle = conversationTitleOf(session, event, this.resolveTitle)
      // null = 标题服务当前不可用：保持 titleFolded=false，下一条事件再试；
      // 服务晚挂载/恢复后，标题仍能补上，而不是永久为空。
      if (nextTitle !== null) {
        record.title = nextTitle ?? record.title
        record.titleFolded = true
      }
    }

    switch (event.type) {
      case 'turn/start':
        record.turn = event.data?.turn
        record.turnActive = true
        record.openTools.clear()
        record.ptcTools.clear()
        record.askTools.clear()
        record.planTools.clear()
        record.answerable.clear()
        record.waits.length = 0
        record.savedState = undefined
        record.savedPayload = undefined
        record.task = undefined
        record.progress = undefined
        this.#update(record, PetState.THINKING, {
          phase: 'turn-start',
          stage: '准备阶段',
          message: statusCopy('preparing', event.seq),
        })
        return this.#render()

      case 'step/start':
        if (!record.turnActive || record.openTools.size > 0) return []
        this.#update(record, PetState.THINKING, {
          phase: 'step-start',
          stage: '分析阶段',
          message: statusCopy('thinking', event.seq),
        })
        return this.#render()

      case 'assistant/chunk': {
        if (!record.turnActive || record.openTools.size > 0) return []
        const chunkType = String(event.data?.chunk?.type ?? 'text-delta')
        if (chunkType === 'reasoning-delta') {
          // 思考块（推理中）→ 思考中 04
          this.#update(record, PetState.THINKING, {
            phase: 'think',
            stage: '推理阶段',
            message: statusCopy('thinking', event.seq),
          })
        } else if (chunkType === 'tool-call-delta') {
          // 工具调用流式帧 → 摸鱼中 02（随后的 tool/call 事件继续/确认）
          this.#update(record, PetState.WORKING, {
            phase: 'tool-call',
            stage: '调用工具',
            message: statusCopy('working', event.seq),
          })
        } else {
          // text-delta（默认）：真正输出 → 绘制中 01
          this.#update(record, PetState.THINKING, {
            phase: 'streaming',
            stage: '输出阶段',
            message: statusCopy('streaming', event.seq),
          })
        }
        return this.#render()
      }

      case 'assistant/message':
        if (!record.turnActive || record.openTools.size > 0) return []
        this.#update(record, PetState.THINKING, {
          phase: 'streaming',
          stage: '输出阶段',
          message: statusCopy('streaming', event.seq),
        })
        return this.#render()

      case 'tool/call': {
        const callId = String(event.data?.callId ?? `seq-${String(event.seq ?? 'unknown')}`)
        const name = String(event.data?.name ?? 'tool')
        record.openTools.set(callId, { name, args: event.data?.arguments })
        // 计划审核通过 user-questions waterfall 呈现，不会发 approval/asked；
        // 但 exit_plan_mode 的 tool/call 是它进入等待期的稳定宿主信号。
        if (this.#humanWaitForTool(record, name, callId, event.data?.arguments, event.seq)) return this.#render()
        this.#showToolActivity(record, name, event.seq)
        return this.#render()
      }

      // PTC（run_code 代码模式）里的子调用不走 tool/call：宿主记
      // tool/ptc-dispatch-start（开始）与 tool/ptc-dispatch（结算），子调用名在
      // data.name、id 是 subCallId。提问与计划待审必须在这里补一次，否则代码
      // 模式会话永远看不到等待态（原生调用仍走上面的 tool/call）。
      case 'tool/ptc-dispatch-start': {
        const subCallId = String(event.data?.subCallId ?? '')
        if (!subCallId) return []
        const name = String(event.data?.name ?? 'tool')
        record.ptcTools.set(subCallId, { name, parentCallId: String(event.data?.parentCallId ?? '') })
        if (this.#humanWaitForTool(record, name, subCallId, event.data?.arguments, event.seq)) return this.#render()
        this.#showToolActivity(record, name, event.seq)
        return this.#render()
      }

      case 'tool/ptc-dispatch': {
        const subCallId = String(event.data?.subCallId ?? '')
        if (!subCallId) return []
        record.ptcTools.delete(subCallId)
        if (record.askTools.delete(subCallId)) {
          this.#exitWait(record, 'ask', subCallId)
          return this.#render()
        }
        if (record.planTools.delete(subCallId)) {
          this.#exitWait(record, 'plan-review', subCallId)
          return this.#render()
        }
        return this.#restoreActivity(record, event.seq)
      }

      case 'tool/result':
        return this.#toolResult(record, event)

      case 'todo/write':
        return this.#todo(record, event)

      case 'approval/asked': {
        // Waiting for the human to confirm/deny a tool approval.
        const toolName = String(event.data?.toolName ?? 'tool')
        const approvalId = String(event.data?.id ?? `seq-${String(event.seq ?? 'unknown')}`)
        const callId = event.data?.callId ? String(event.data.callId) : ''
        let argsRaw
        if (callId && record.openTools.has(callId)) argsRaw = record.openTools.get(callId).args
        else {
          for (const entry of record.openTools.values()) {
            if (entry.name === toolName) { argsRaw = entry.args; break }
          }
        }
        this.#enterWait(record, {
          kind: 'approval',
          id: approvalId,
          callId,
          payload: {
            phase: 'approval',
            stage: '等待确认',
            toolName,
            preview: approvalContent(toolName, event.data?.reason, argsRaw),
            message: statusCopy('waiting', event.seq),
          },
        })
        return this.#render()
      }

      case 'approval/decided':
        // Approval resolved: restore whatever the pet was doing underneath.
        this.#exitWait(record, 'approval', String(event.data?.id ?? ''))
        return this.#render()

      case 'turn/end':
        if (event.data?.turn > 0) record.turn = event.data.turn
        return this.#turnEnd(record, event)

      default:
        return []
    }
  }

  disposeSession(session) {
    const sessionId = sessionIdOf(session)
    const existed = this.sessions.delete(sessionId)
    if (!existed) return []
    return this.#render()
  }

  /**
   * 打开该会话即已读：只收口耐久 ERROR（turn/end 失败），回 IDLE，牌叠不再渲染。
   * WAITING（审批/提问）和工具报错脉冲不走这里。
   */
  dismissError(sessionId) {
    const record = this.sessions.get(String(sessionId ?? ''))
    if (!record || record.state !== PetState.ERROR) return []
    this.#update(record, PetState.IDLE, {
      phase: 'turn-end',
      stage: '已停止',
      message: statusCopy('stopped'),
    })
    return this.#render()
  }

  /**
   * One renderable state per active or attention-needing session. IDLE and
   * DISCONNECTED records remain internally tracked for primary-state fallback,
   * but are omitted from the card deck so completed/stopped turns disappear.
   * A SUCCESS pulse is emitted for every completed turn; the Host persists
   * its reminder independently until the conversation is opened.
   */
  states() {
    const out = []
    for (const record of this.sessions.values()) {
      if ([PetState.IDLE, PetState.DISCONNECTED].includes(record.state)) continue
      const approvals = record.waits.filter((wait) => wait.kind === 'approval')
      out.push({
        sessionId: record.id,
        state: record.state,
        mood: moodFor(record.state, record.payload.phase),
        phase: record.payload.phase ?? '',
        message: record.payload.message ?? '',
        detail: detailFor(record),
        project: record.project,
        title: record.title,
        task: record.task,
        progress: record.progress,
        // Only an unresolved approval wait may render the actionable ✓.
        // Generic WAITING (ask_user_question) and ERROR must not inherit it.
        approval: approvals.length > 0,
        approvalId: approvals.length === 1 ? approvals[0].id : undefined,
        approvalCallId: approvals.length === 1 ? approvals[0].callId || undefined : undefined,
        // 计划审核是独立的用户决策门，不复用普通审批或普通提问字段。
        planReview: record.waits.some((wait) => wait.kind === 'plan-review'),
        // 等待用户回答（ask_user_question）单独暴露，供气泡排序置于审批之下、完成之上。
        ask: record.waits.some((wait) => wait.kind === 'ask'),
        // 提问首句只进悬停浮层，气泡正文保持一行短文案。
        askSummary: record.waits.find((wait) => wait.kind === 'ask')?.payload?.askSummary,
        attention: record.state === PetState.WAITING || record.state === PetState.ERROR,
        updatedAt: record.updatedAt,
      })
    }
    out.sort((left, right) => compareSessions(left, right))
    return out
  }

  #toolResult(record, event) {
    const callId = String(event.data?.message?.source?.callId
      ?? event.data?.message?.toolCallId
      ?? event.data?.message?.callId
      ?? event.data?.callId
      ?? '')
    const knownTool = callId ? record.openTools.has(callId) || record.askTools.has(callId) || record.planTools.has(callId) : false
    if (!record.turnActive && !knownTool) return []
    const wasAsk = callId ? record.askTools.has(callId) : false
    const wasPlanReview = callId ? record.planTools.has(callId) : false
    if (wasAsk) record.askTools.delete(callId)
    if (wasPlanReview) record.planTools.delete(callId)
    if (callId) record.openTools.delete(callId)
    // An answered question or plan review ends the waiting state; restore what
    // the pet was doing underneath (e.g. THINKING while streaming the answer).
    if (wasAsk || wasPlanReview) {
      this.#exitWait(record, wasPlanReview ? 'plan-review' : 'ask', callId)
      return this.#render()
    }
    const next = record.openTools.size > 0 ? PetState.WORKING : PetState.THINKING
    const nextPayload = {
      phase: 'tool-result',
      activity: next === PetState.WORKING
        ? toolActivity(record.openTools.values().next().value?.name)
        : undefined,
      stage: next === PetState.WORKING
        ? activityStage(toolActivity(record.openTools.values().next().value?.name))
        : '整理阶段',
      message: next === PetState.WORKING
        ? activityCopy(toolActivity(record.openTools.values().next().value?.name), event.seq)
        : statusCopy('result', event.seq),
    }
    this.#update(record, next, nextPayload)
    if (!event.data?.error) return this.#render()

    // 与成功路径对称：后台工具报错也发脉冲提示，不再被全局的
    // WAITING/ERROR 锚点整体吞掉（锚点状态由脉冲的 resume* 字段恢复）
    const selection = this.#select()
    const pulse = createMessage(PetMessageKind.PULSE, {
      sessionId: record.id,
      sourceSeq: event.seq,
      state: PetState.ERROR,
      mood: moodFor(PetState.ERROR, 'tool-error'),
      ttlMs: 3000,
      resumeState: selection.record.state,
      resumeMood: moodFor(selection.record.state, selection.record.payload.phase),
      resumeMessage: selection.record.payload.message,
      resumeDetail: detailFor(selection.record),
      message: statusCopy('toolError', event.seq),
      detail: detailFor(record),
      errorCode: event.data.error.code,
    })
    if ([PetState.WAITING, PetState.ERROR].includes(selection.record.state)) {
      return [...this.#render(selection), pulse]
    }
    this.#remember(selection)
    return [pulse]
  }

  #todo(record, event) {
    // todo/write 是整表替换。空表清除任务与进度，全部完成只保留计数。
    const todos = event.data?.todos
    if (!Array.isArray(todos)) return []
    const current = todos.find((todo) => todo?.status === 'in_progress')
      ?? todos.find((todo) => todo?.status === 'pending')
    const progress = progressOf(todos)
    const nextTask = current?.content ? String(current.content) : undefined
    const unchanged = nextTask === record.task
      && progress?.completed === record.progress?.completed
      && progress?.total === record.progress?.total
      && progress?.current === record.progress?.current
    if (unchanged) return []
    record.task = nextTask
    record.progress = progress
    record.updatedAt = ++this.clock
    const selection = this.#select()
    if (selection.record.id !== record.id || this.selectedSessionId !== record.id) return this.#render(selection)
    this.#remember(selection)
    return [createMessage(PetMessageKind.TASK, {
      sessionId: record.id,
      sourceSeq: event.seq,
      task: record.task,
      progress: record.progress,
      project: record.project,
      message: taskCopy(record.task),
      detail: detailFor(record),
    })]
  }

  #turnEnd(record, event) {
    record.turnActive = false
    record.openTools.clear()
    record.ptcTools.clear()
    record.askTools.clear()
    record.planTools.clear()
    record.answerable.clear()
    record.waits.length = 0
    record.savedState = undefined
    record.savedPayload = undefined
    const kind = String(event.data?.reason?.kind ?? 'completed')

    if (kind === 'blocked') {
      this.#update(record, PetState.WAITING, {
        phase: 'turn-end',
        stage: '等待确认',
        message: statusCopy('waiting', event.seq),
      })
      return this.#render()
    }

    if (kind === 'aborted') {
      this.#update(record, PetState.IDLE, {
        phase: 'turn-end',
        stage: '已停止',
        message: statusCopy('stopped', event.seq),
      })
      return this.#render()
    }

    if (kind === 'disposed') {
      // 会话被销毁/回收（dsh-agent-loop 以 cancel({kind:'disposed'}) 终止轮次）：
      // 静默回待机，不产出误导性“需要处理”错误卡；紧随其后的 session/disposed
      // 会移除记录，这里只负责事件窗口内的过渡状态。
      this.#update(record, PetState.IDLE, {
        phase: 'turn-end',
        stage: '已停止',
        message: statusCopy('stopped', event.seq),
      })
      return this.#render()
    }

    if (kind !== 'completed') {
      const refused = kind === 'error' && event.data?.reason?.error?.code === 'CONTENT_REFUSED'
      this.#update(record, PetState.ERROR, {
        phase: 'turn-end',
        stage: refused ? '内容被拒' : '需要处理',
        reasonKind: kind,
        message: refused
          ? statusCopy('refused', event.seq)
          : kind === 'max-tokens'
            ? statusCopy('limit', event.seq)
            : statusCopy('error', event.seq),
      })
      return this.#render()
    }

    this.#update(record, PetState.IDLE, {
      phase: 'turn-end',
      stage: '已完成',
      message: statusCopy('idle', event.seq),
    })
    const selection = this.#select()
    const pulse = createMessage(PetMessageKind.PULSE, {
      sessionId: record.id,
      sourceSeq: event.seq,
      state: PetState.SUCCESS,
      mood: '03',
      ttlMs: 5000,
      resumeState: selection.record.state,
      resumeMood: moodFor(selection.record.state, selection.record.payload.phase),
      resumeMessage: selection.record.payload.message,
      resumeDetail: detailFor(selection.record),
      phase: 'turn-end',
      message: statusCopy('success', event.seq),
      detail: detailFor(record, '本轮已完成'),
      project: record.project,
      title: record.title,
    })
    if ([PetState.WAITING, PetState.ERROR].includes(selection.record.state)) {
      return [...this.#render(selection), pulse]
    }
    this.#remember(selection)
    return [pulse]
  }

  #record(sessionId) {
    let record = this.sessions.get(sessionId)
    if (record) return record
    record = {
      id: sessionId,
      state: PetState.IDLE,
      payload: { phase: 'session-created', message: '蕾米埃尔待机中~' },
      turnActive: false,
      openTools: new Map(),
      ptcTools: new Map(),
      askTools: new Set(),
      planTools: new Set(),
      answerable: new Map(),
      waits: [],
      savedState: undefined,
      savedPayload: undefined,
      task: undefined,
      progress: undefined,
      project: undefined,
      title: undefined,
      titleFolded: false,
      subagent: false,
      lastSeq: -1,
      updatedAt: ++this.clock,
    }
    this.sessions.set(sessionId, record)
    return record
  }

  #update(record, state, payload) {
    // 并发工具和流式帧只更新等待结束后要恢复的状态，不能盖过真实审批或提问。
    if (record.waits.length && (state === PetState.THINKING || state === PetState.WORKING)) {
      record.savedState = state
      record.savedPayload = payload
      return
    }
    record.state = state
    record.payload = payload
    record.updatedAt = ++this.clock
  }

  /** Enter the human wait a tool asks for; false when it is an ordinary tool. */
  #humanWaitForTool(record, name, id, argsRaw, seq) {
    if (name === PLAN_REVIEW_TOOL) {
      this.#humanWait(record, 'plan-review', id, name, argsRaw)
      return true
    }
    if (name === ASK_USER_TOOL) {
      this.#humanWait(record, 'ask', id, name, argsRaw, seq)
      return true
    }
    return false
  }

  /** Show the named tool as the current working activity. */
  #showToolActivity(record, name, seq) {
    const activity = toolActivity(name)
    this.#update(record, PetState.WORKING, {
      phase: 'tool-call',
      activity,
      stage: activityStage(activity),
      toolName: name,
      message: activityCopy(activity, seq),
    })
  }

  /** Enter a human-decision wait for a native tool call or a PTC sub-call. */
  #humanWait(record, kind, id, name, argsRaw, seq) {
    if (kind === 'plan-review') {
      record.planTools.add(id)
      this.#enterWait(record, {
        kind: 'plan-review',
        id,
        payload: {
          phase: 'plan-review',
          stage: '计划待审',
          toolName: name,
          preview: planReviewContent(argsRaw),
          message: '计划待审',
        },
      })
      return
    }
    record.askTools.add(id)
    this.#enterWait(record, {
      kind: 'ask',
      id,
      payload: {
        phase: 'ask',
        stage: '等待回答',
        toolName: name,
        askSummary: askSummaryOf(argsRaw),
        message: statusCopy('ask', seq),
      },
    })
  }

  /** After a PTC sub-call settles, show what is still running underneath it. */
  #restoreActivity(record, seq) {
    if (record.waits.length > 0) return this.#render()
    const pending = [...record.ptcTools.values()].at(-1)
    const parent = record.openTools.size > 0 ? [...record.openTools.values()].at(-1) : undefined
    if (!pending && !parent) return []
    this.#showToolActivity(record, pending?.name ?? parent?.name ?? 'tool', seq)
    return this.#render()
  }

  /**
   * Timed `ask_user_question` calls stay answerable after the foreground wait
   * releases. The host's `userQuestions` projection lists those continued
   * calls; mirror them as waits so the reminder does not disappear.
   */
  syncAnswerable(session, entries) {
    const record = this.sessions.get(sessionIdOf(session))
    if (!record) return []
    const next = new Map()
    for (const entry of Array.isArray(entries) ? entries : []) {
      const callId = String(entry?.callId ?? '')
      if (!callId) continue
      next.set(callId, questionSummaryOf(entry?.questions))
    }
    let changed = false
    for (const callId of [...record.answerable.keys()]) {
      if (next.has(callId)) continue
      record.answerable.delete(callId)
      this.#exitWait(record, 'ask', answerableWaitId(callId))
      changed = true
    }
    for (const [callId, summary] of next) {
      if (record.answerable.has(callId)) continue
      record.answerable.set(callId, true)
      this.#enterWait(record, {
        kind: 'ask',
        id: answerableWaitId(callId),
        payload: {
          phase: 'ask',
          stage: '等待回答 · 可稍后回复',
          toolName: ASK_USER_TOOL,
          askSummary: summary,
          message: '这个问题还可以再回答哦',
        },
      })
      changed = true
    }
    return changed ? this.#render() : []
  }

  /** Enter an identified human wait, remembering what to restore later. */
  #enterWait(record, wait) {
    if (record.waits.length === 0) {
      record.savedState = record.state
      record.savedPayload = record.payload
    }
    const existing = record.waits.findIndex((entry) => entry.kind === wait.kind && entry.id === wait.id)
    if (existing >= 0) record.waits.splice(existing, 1)
    record.waits.push(wait)
    record.state = PetState.WAITING
    record.payload = this.#waitPayload(record)
    record.updatedAt = ++this.clock
  }

  /** Resolve one identified wait and restore work only after all waits settle. */
  #exitWait(record, kind, id) {
    const index = record.waits.findIndex((wait) => wait.kind === kind && wait.id === id)
    if (index < 0) return
    record.waits.splice(index, 1)
    record.updatedAt = ++this.clock
    if (record.waits.length > 0) {
      record.state = PetState.WAITING
      record.payload = this.#waitPayload(record)
      return
    }
    record.state = record.savedState ?? PetState.THINKING
    record.payload = record.savedPayload ?? { phase: 'wait-end', message: '蕾米埃尔待机中~' }
    record.savedState = undefined
    record.savedPayload = undefined
  }

  #waitPayload(record) {
    return record.waits.find((wait) => wait.kind === 'approval')?.payload
      ?? record.waits.at(-1)?.payload
      ?? { phase: 'wait-end', message: '蕾米埃尔待机中~' }
  }

  #select() {
    const records = [...this.sessions.values()]
    if (records.length === 0) {
      return {
        record: {
          id: 'dsh-host',
          state: PetState.IDLE,
          payload: { phase: 'no-session', message: '蕾米埃尔待机中~' },
          updatedAt: ++this.clock,
        },
      }
    }
    records.sort((left, right) => {
      const priority = (statePriority[right.state] ?? 0) - (statePriority[left.state] ?? 0)
      return priority || right.updatedAt - left.updatedAt || left.id.localeCompare(right.id)
    })
    return { record: records[0] }
  }

  #render(selection = this.#select()) {
    const signature = this.#signature(selection.record)
    if (signature === this.outputSignature) return []
    this.#remember(selection)
    return [createMessage(PetMessageKind.STATE, {
      sessionId: selection.record.id,
      state: selection.record.state,
      mood: moodFor(selection.record.state, selection.record.payload.phase),
      ...selection.record.payload,
      task: selection.record.task,
      progress: selection.record.progress,
      project: selection.record.project,
      title: selection.record.title,
      detail: detailFor(selection.record),
    })]
  }

  #remember(selection) {
    this.selectedSessionId = selection.record.id
    this.outputSignature = this.#signature(selection.record)
  }

  #signature(record) {
    return [
      record.id,
      record.state,
      record.payload.phase ?? '',
      record.payload.activity ?? '',
      record.payload.toolName ?? '',
      record.payload.preview ?? '',
      record.payload.message ?? '',
      record.project ?? '',
      record.task ?? '',
      record.progress?.completed ?? '',
      record.progress?.total ?? '',
      record.progress?.current ?? '',
    ].join('|')
  }
}

export { statePriority, toolActivity }
