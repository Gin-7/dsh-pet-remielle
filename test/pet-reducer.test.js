import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PetMessageKind, PetState } from '../src/protocol.js'
import { PetReducer, moodFor } from '../src/pet-reducer.js'
import { statusCopyLibrary } from '../src/status-copy.js'

function session(id = 's1', extra = {}) {
  return { header: { id, ...extra.header }, ...extra }
}

function event(type, data = {}, seq = 1) {
  return { type, seq, data }
}

function collect(reducer, sess, events) {
  const messages = []
  for (const ev of events) {
    for (const message of reducer.handle(sess, ev)) messages.push(message)
  }
  return messages
}

function latestState(reducer, sess, events) {
  const messages = collect(reducer, sess, events)
  return messages.filter((m) => m.kind === PetMessageKind.STATE).at(-1)
}

test('turn/start -> THINKING with sticker 04', () => {
  const reducer = new PetReducer()
  const state = latestState(reducer, session(), [event('turn/start')])
  assert.equal(state.state, PetState.THINKING)
  assert.equal(state.mood, '04')
})

test('assistant streaming -> sticker 01 (绘制中)', () => {
  const reducer = new PetReducer()
  const state = latestState(reducer, session(), [
    event('turn/start'),
    event('assistant/message', {}, 2),
  ])
  assert.equal(state.state, PetState.THINKING)
  assert.equal(state.phase, 'streaming')
  assert.equal(state.mood, '01')
})

test('assistant/chunk text-delta -> 绘制中 01, reasoning-delta -> 思考中 04', () => {
  const reducer = new PetReducer()
  const messages = collect(reducer, session(), [
    event('turn/start'),
    event('assistant/chunk', { chunk: { type: 'reasoning-delta', text: '让me想…' } }, 2),
    event('assistant/chunk', { chunk: { type: 'text-delta', text: '好的' } }, 3),
    event('assistant/chunk', { chunk: { type: 'tool-call-delta', name: 'read' } }, 4),
  ])
  const states = messages.filter((m) => m.kind === PetMessageKind.STATE)
  const reasoning = states[1]
  const output = states[2]
  const tool = states[3]
  assert.equal(reasoning.phase, 'think')
  assert.equal(reasoning.mood, '04')          // 思考块 → 04
  assert.equal(output.phase, 'streaming')
  assert.equal(output.mood, '01')             // 输出 → 01
  assert.equal(tool.state, PetState.WORKING)
  assert.equal(tool.mood, '02')               // 工具 → 02
})

test('tool/call -> WORKING with sticker 02 and activity', () => {
  const reducer = new PetReducer()
  const state = latestState(reducer, session(), [
    event('turn/start'),
    event('tool/call', { callId: 'c1', name: 'grep' }, 2),
  ])
  assert.equal(state.state, PetState.WORKING)
  assert.equal(state.mood, '02')
  assert.equal(state.activity, 'searching')
})

test('exit_plan_mode keeps a plan-review card until the tool resolves', () => {
  const reducer = new PetReducer()
  const sess = session()
  collect(reducer, sess, [
    event('turn/start'),
    event('tool/call', {
      callId: 'plan-1',
      name: 'exit_plan_mode',
      arguments: { plan: '# 推理面板改材质\n\n让面板和官方菜单一致。' },
    }, 2),
  ])
  const pending = reducer.states()[0]
  assert.equal(pending.state, PetState.WAITING)
  assert.equal(pending.planReview, true)
  assert.equal(pending.ask, false)
  assert.equal(pending.approval, false)
  assert.equal(pending.phase, 'plan-review')
  assert.match(pending.detail, /计划待审 · 推理面板改材质/)

  collect(reducer, sess, [event('tool/result', { callId: 'plan-1' }, 3)])
  assert.equal(reducer.states()[0].state, PetState.THINKING)
})

test('tool/result returns to THINKING, then streaming sticker (01) returns', () => {
  const reducer = new PetReducer()
  const messages = collect(reducer, session(), [
    event('turn/start'),
    event('tool/call', { callId: 'c1', name: 'read' }, 2),
    event('tool/result', { callId: 'c1' }, 3),
    event('assistant/message', {}, 4),
  ])
  const states = messages.filter((m) => m.kind === PetMessageKind.STATE)
  assert.equal(states.at(-1).state, PetState.THINKING)
  assert.equal(states.at(-1).mood, '01')
})

test('tool/result with error emits an ERROR pulse with TTL', () => {
  const reducer = new PetReducer()
  const messages = collect(reducer, session(), [
    event('turn/start'),
    event('tool/call', { callId: 'c1', name: 'bash' }, 2),
    event('tool/result', { callId: 'c1', error: { code: 'EXIT_1' } }, 3),
  ])
  const pulse = messages.find((m) => m.kind === PetMessageKind.PULSE)
  assert.ok(pulse)
  assert.equal(pulse.state, PetState.ERROR)
  assert.equal(pulse.ttlMs, 3000)
})

test('tool/result with real DSH shape (message.source.callId) clears the open tool', () => {
  const reducer = new PetReducer()
  // DSH emits tool/result with the callId at message.source.callId, not at the
  // top level. If the reducer fails to clear the open tool, later streaming
  // output would stay stuck on 摸鱼中 (02) instead of 绘制中 (01).
  const messages = collect(reducer, session(), [
    event('turn/start'),
    event('tool/call', { callId: 'c1', name: 'grep' }, 2),
    event('tool/result', { message: { source: { callId: 'c1' } } }, 3),
    event('assistant/message', {}, 4),
  ])
  const states = messages.filter((m) => m.kind === PetMessageKind.STATE)
  assert.equal(states.at(-1).state, PetState.THINKING)
  assert.equal(states.at(-1).mood, '01')
  assert.equal(states.at(-1).phase, 'streaming')
})

test('todo/write emits a TASK message with progress', () => {
  const reducer = new PetReducer()
  const messages = collect(reducer, session(), [
    event('turn/start'),
    event('todo/write', {
      todos: [
        { status: 'completed', content: '第一件事' },
        { status: 'in_progress', content: '正在做第二件事' },
        { status: 'pending', content: '第三件事' },
      ],
    }, 2),
  ])
  const task = messages.find((m) => m.kind === PetMessageKind.TASK)
  assert.ok(task)
  assert.match(task.task, /正在做第二件事/)
  assert.deepEqual(task.progress, { completed: 1, total: 3, current: 2 })
})

test('turn/end blocked -> WAITING with sticker 05', () => {
  const reducer = new PetReducer()
  const state = latestState(reducer, session(), [
    event('turn/start'),
    event('turn/end', { reason: { kind: 'blocked' } }, 2),
  ])
  assert.equal(state.state, PetState.WAITING)
  assert.equal(state.mood, '05')
})

test('turn/end completed -> SUCCESS pulse with IDLE resume', () => {
  const reducer = new PetReducer()
  const messages = collect(reducer, session(), [
    event('turn/start'),
    event('turn/end', { reason: { kind: 'completed' } }, 2),
  ])
  const pulse = messages.find((m) => m.kind === PetMessageKind.PULSE)
  assert.ok(pulse)
  assert.equal(pulse.state, PetState.SUCCESS)
  assert.equal(pulse.mood, '03')
  assert.equal(pulse.ttlMs, 5000)
  // The host falls back to these after the overlay expires.
  assert.equal(pulse.resumeState, PetState.IDLE)
  assert.equal(pulse.resumeMood, '06')
  // Completed turns are not retained in the persistent card deck. The host
  // adds the SUCCESS card back only until the pulse TTL expires.
  assert.deepEqual(reducer.states(), [])
})

test('turn/end aborted -> IDLE (已停止)', () => {
  const reducer = new PetReducer()
  const state = latestState(reducer, session(), [
    event('turn/start'),
    event('turn/end', { reason: { kind: 'aborted' } }, 2),
  ])
  assert.equal(state.state, PetState.IDLE)
  assert.equal(state.phase, 'turn-end')
  assert.deepEqual(reducer.states(), [])
})

// states() 的对外形状：一条活动会话 = 一条 entry，标题/项目/贴纸/提示都在这里；
// 已结束的 turn 不再占位。空态、同形状断言、settled 省略合并在此。
test('states() exposes one entry per live session and drops settled turns', () => {
  assert.deepEqual(new PetReducer().states(), [], '没有会话时应为空')

  const reducer = new PetReducer()
  collect(reducer, session('completed'), [
    event('turn/start'),
    event('turn/end', { reason: { kind: 'completed' } }, 2),
  ])
  collect(reducer, session('stopped'), [
    event('turn/start', {}, 3),
    event('turn/end', { reason: { kind: 'aborted' } }, 4),
  ])
  collect(reducer, session('s1', { header: { id: 's1', cwd: 'D:\\workspace\\company\\A07' } }), [
    event('turn/start', {}, 5),
    event('assistant/message', {}, 6),
    // session/title 只写标题，不得改动贴纸
    event('session/title', { title: '审查提示框颜色与溢出问题' }, 7),
  ])

  const states = reducer.states()
  assert.deepEqual(states.map((entry) => entry.sessionId), ['s1'], '已结束的 turn 不应占位')
  const [entry] = states
  assert.equal(entry.state, PetState.THINKING)
  assert.equal(entry.mood, '01')
  assert.ok(entry.detail)
  assert.equal(entry.attention, false)
  assert.equal(entry.title, '审查提示框颜色与溢出问题')
  assert.equal(entry.project, 'A07')
})

test('background completion emits SUCCESS while another session needs attention', () => {
  const reducer = new PetReducer()
  const waiting = session('waiting')
  const background = session('background')
  collect(reducer, waiting, [
    event('turn/start'),
    event('tool/call', { callId: 'q', name: 'ask_user_question' }, 2),
  ])
  collect(reducer, background, [event('turn/start', {}, 3)])
  const messages = collect(reducer, background, [
    event('turn/end', { reason: { kind: 'completed' } }, 4),
  ])
  assert.equal(reducer.states().find((entry) => entry.sessionId === 'waiting').state, PetState.WAITING)
  assert.ok(messages.some((message) => message.kind === PetMessageKind.PULSE && message.sessionId === 'background' && message.state === PetState.SUCCESS))
})

test('multi-session priority: WAITING beats WORKING beats THINKING', () => {
  const reducer = new PetReducer()
  const a = session('a')
  const b = session('b')
  const c = session('c')
  collect(reducer, a, [event('turn/start'), event('assistant/message', {}, 2)])
  collect(reducer, b, [event('turn/start'), event('tool/call', { callId: 'x', name: 'bash' }, 2)])
  const messages = collect(reducer, c, [event('turn/start'), event('turn/end', { reason: { kind: 'blocked' } }, 2)])
  const state = messages.filter((m) => m.kind === PetMessageKind.STATE).at(-1)
  assert.equal(state.sessionId, 'c')
  assert.equal(state.state, PetState.WAITING)
})

test('subagents are ignored unless included', () => {
  const sub = session('sub', { header: { origin: 'subagent', delegationDepth: 1 } })
  const reducer = new PetReducer()
  assert.equal(collect(reducer, sub, [event('turn/start')]).length, 0)

  const withSub = new PetReducer({ includeSubagents: true })
  const state = latestState(withSub, sub, [event('turn/start')])
  assert.equal(state.state, PetState.THINKING)
})

test('identical consecutive events are deduplicated by signature', () => {
  const reducer = new PetReducer()
  const first = collect(reducer, session(), [event('turn/start')])
  assert.equal(first.filter((m) => m.kind === PetMessageKind.STATE).length, 1)
  const second = collect(reducer, session(), [event('turn/start')])
  assert.equal(second.length, 0)
})

test('disposeSession drops the record and re-renders', () => {
  const reducer = new PetReducer()
  const sess = session('x')
  collect(reducer, sess, [event('turn/start')])
  const messages = reducer.disposeSession(sess)
  assert.ok(messages.some((m) => m.kind === PetMessageKind.STATE))

  // 只摘掉这一个会话，其余照常留在牌叠里
  collect(reducer, session('s1'), [event('turn/start', {}, 2)])
  collect(reducer, session('s2'), [event('turn/start', {}, 3)])
  reducer.disposeSession(session('s1'))
  const states = reducer.states()
  assert.equal(states.length, 1)
  assert.equal(states[0].sessionId, 's2')
})

test('moodFor maps phases to stickers', () => {
  assert.equal(moodFor(PetState.THINKING, 'streaming'), '01')
  assert.equal(moodFor(PetState.THINKING, 'step-start'), '04')
  assert.equal(moodFor(PetState.WORKING, 'tool-call'), '02')
  assert.equal(moodFor(PetState.WAITING, 'turn-end'), '05')
  assert.equal(moodFor(PetState.IDLE, 'turn-end'), '06')
  assert.equal(moodFor(PetState.ERROR, 'tool-error'), '02')
})

// ── chat-mode scenarios ─────────────────────────────────────────────────────
// A chat session is a read-only research front: it streams, searches/browses/
// reads, then goes IDLE while the target agent executes in the background.
// The pet needs no mode awareness — the event flow already distinguishes the
// phases — but these tests pin the chat-shaped flows so a future change to
// either side cannot silently mis-stage the pet.

test('chat research: streaming search/read flow ends IDLE with a SUCCESS pulse', () => {
  const reducer = new PetReducer()
  const chat = session('chat-1')
  const messages = collect(reducer, chat, [
    event('turn/start'),
    event('assistant/message', {}, 2),
    event('tool/call', { callId: 'c1', name: 'web_search' }, 3),
    event('tool/result', { callId: 'c1' }, 4),
    event('tool/call', { callId: 'c2', name: 'read' }, 5),
    event('tool/result', { callId: 'c2' }, 6),
    event('assistant/message', {}, 7),
    event('turn/end', { reason: { kind: 'completed' } }, 8),
  ])
  const states = messages.filter((m) => m.kind === PetMessageKind.STATE)
  assert.equal(states[0].state, PetState.THINKING)
  assert.equal(states.find((m) => m.phase === 'streaming').mood, '01')
  assert.equal(states.find((m) => m.activity === 'searching').state, PetState.WORKING)
  // `turn/end completed` emits only a SUCCESS pulse; the durable state it
  // resumes to is IDLE (the pet falls back to it after the overlay TTL).
  assert.equal(states.at(-1).state, PetState.THINKING)
  const pulse = messages.find((m) => m.kind === PetMessageKind.PULSE)
  assert.equal(pulse.state, PetState.SUCCESS)
  assert.equal(pulse.resumeState, PetState.IDLE)
})

test('after delegation: the working agent outranks the idle chat session', () => {
  const reducer = new PetReducer()
  const chat = session('chat-2')
  const agent = session('agent-2')
  // Chat finishes researching and hands off (IDLE).
  collect(reducer, chat, [
    event('turn/start'),
    event('assistant/message', {}, 2),
    event('turn/end', { reason: { kind: 'completed' } }, 3),
  ])
  // The target agent starts executing in the background.
  const messages = collect(reducer, agent, [
    event('turn/start'),
    event('tool/call', { callId: 'x', name: 'bash' }, 2),
  ])
  const state = messages.filter((m) => m.kind === PetMessageKind.STATE).at(-1)
  assert.equal(state.sessionId, 'agent-2')
  assert.equal(state.state, PetState.WORKING)
})

test('agent completes, then the review wake returns the pet to the chat session', () => {
  const reducer = new PetReducer()
  const chat = session('chat-3')
  const agent = session('agent-3')
  collect(reducer, chat, [
    event('turn/start'),
    event('turn/end', { reason: { kind: 'completed' } }, 2),
  ])
  collect(reducer, agent, [
    event('turn/start'),
    event('tool/call', { callId: 'x', name: 'bash' }, 2),
    event('tool/result', { callId: 'x' }, 3),
    event('turn/end', { reason: { kind: 'completed' } }, 4),
  ])
  // The host injects the review request into the chat session's inbox; the
  // chat turn starts and the pet switches back to it (THINKING > IDLE).
  const messages = collect(reducer, chat, [
    event('turn/start', {}, 5),
    event('assistant/message', {}, 6),
  ])
  const state = messages.filter((m) => m.kind === PetMessageKind.STATE).at(-1)
  assert.equal(state.sessionId, 'chat-3')
  assert.equal(state.state, PetState.THINKING)
  assert.equal(state.mood, '01')
})

test('ask_user_question tool/call -> WAITING sticker 05, result restores', () => {
  const reducer = new PetReducer()
  const sess = session()
  const messages = collect(reducer, sess, [
    event('turn/start'),
    event('tool/call', { callId: 'q1', name: 'ask_user_question' }, 2),
  ])
  const waiting = messages.filter((m) => m.kind === PetMessageKind.STATE)[1]
  assert.equal(waiting.state, PetState.WAITING)
  assert.equal(waiting.mood, '05')
  assert.equal(waiting.phase, 'ask')
  assert.equal(reducer.states()[0].approval, false)
  const tail = collect(reducer, sess, [event('tool/result', { callId: 'q1' }, 3)])
  // After the answer returns, the pet goes back to THINKING.
  assert.equal(tail.filter((m) => m.kind === PetMessageKind.STATE).at(-1).state, PetState.THINKING)
})

test('approval/asked -> WAITING, approval/decided restores WORKING', () => {
  const reducer = new PetReducer()
  const sess = session('s1', { header: { cwd: 'C:\\work\\dsh-pet-remielle' } })
  const messages = collect(reducer, sess, [
    event('turn/start'),
    event('tool/call', { callId: 'c', name: 'bash', arguments: JSON.stringify({ command: 'pnpm test' }) }, 2),
    event('approval/asked', {
      id: 'a1',
      toolName: 'bash',
      callId: 'c',
      reason: 'escalate sandbox to danger-full-access: 同步插件',
    }, 3),
  ])
  const states = messages.filter((m) => m.kind === PetMessageKind.STATE)
  const waiting = states.find((m) => m.phase === 'approval')
  assert.equal(waiting.state, PetState.WAITING)
  assert.equal(waiting.mood, '05')
  assert.equal(waiting.detail, 'dsh-pet-remielle · 同步插件')
  assert.equal(reducer.states()[0].approval, true)
  assert.equal(reducer.states()[0].detail, 'dsh-pet-remielle · 同步插件')
  const tail = collect(reducer, sess, [
    event('approval/decided', { id: 'a1', outcome: 'allow' }, 4),
    event('tool/result', { callId: 'c' }, 5),
  ])
  // approval/decided restores WORKING (the tool is still running)…
  const tailStates = tail.filter((m) => m.kind === PetMessageKind.STATE)
  assert.equal(tailStates[0].state, PetState.WORKING)
  // …then tool/result returns to THINKING.
  assert.equal(tailStates.at(-1).state, PetState.THINKING)
})

// auto-review 前缀不依赖工具名/动词：任何 `Auto review …` 前缀都只保留第一个冒号
// （半角或全角）之后的原因；没有冒号就整段丢弃，回落到命令。一条表驱动用例覆盖
// 全部变体，不再为每种名字各写一条。
test('approval detail drops the auto-review prefix and keeps the reason', () => {
  const cases = [
    ['ops_bash', 'Auto review denied tool "ops_bash": 该命令会在 C:\\ 根目录写文件', '该命令会在'],
    ['ops_bash', 'Auto review denied tool "ops_bash"', 'pnpm test'],
    ['mcp__openviking__read', 'Auto review denied tool "mcp__openviking__read": 需要读取资源: /path', '需要读取资源: /path'],
    ['read', 'Auto review 拒绝了此调用：需要确认', '需要确认'],
    ['bash', 'Auto review rejected tool "bash"; its body was not executed', 'pnpm test'],
  ]
  for (const [toolName, reason, expected] of cases) {
    const reducer = new PetReducer()
    const sess = session('s1', { header: { cwd: 'C:\\work\\dsh-pet-remielle' } })
    const messages = collect(reducer, sess, [
      event('turn/start'),
      event('tool/call', { callId: 'c', name: toolName, arguments: JSON.stringify({ command: 'pnpm test' }) }, 2),
      event('approval/asked', { id: 'a1', toolName, callId: 'c', reason }, 3),
    ])
    const waiting = messages.filter((m) => m.kind === PetMessageKind.STATE).find((m) => m.phase === 'approval')
    assert.ok(waiting, toolName + ' approval wait missing')
    assert.ok(!waiting.detail.includes('Auto review'), toolName + ' leaked the prefix: ' + waiting.detail)
    assert.ok(waiting.detail.includes(expected), toolName + ' expected "' + expected + '" in ' + waiting.detail)
  }
})

test('concurrent question and approval waits retain their independent actions', () => {
  const reducer = new PetReducer()
  const sess = session()
  collect(reducer, sess, [
    event('turn/start'),
    event('tool/call', { callId: 'q1', name: 'ask_user_question' }, 2),
    event('approval/asked', { id: 'a1', toolName: 'bash' }, 3),
  ])
  let state = reducer.states()[0]
  assert.equal(state.phase, 'approval')
  assert.equal(state.approval, true)

  collect(reducer, sess, [event('approval/decided', { id: 'a1', outcome: 'allowed-once' }, 4)])
  state = reducer.states()[0]
  assert.equal(state.state, PetState.WAITING)
  assert.equal(state.phase, 'ask')
  assert.equal(state.approval, false)

  collect(reducer, sess, [event('tool/result', { callId: 'q1' }, 5)])
  state = reducer.states()[0]
  assert.equal(state.state, PetState.THINKING)
})

test('late interaction results do not resurrect a completed turn', () => {
  const reducer = new PetReducer()
  const sess = session()
  collect(reducer, sess, [
    event('turn/start'),
    event('tool/call', { callId: 'q1', name: 'ask_user_question' }, 2),
    event('approval/asked', { id: 'a1', toolName: 'bash' }, 3),
    event('turn/end', { reason: { kind: 'completed' } }, 4),
  ])
  assert.deepEqual(reducer.states(), [])
  collect(reducer, sess, [
    event('tool/result', { callId: 'q1' }, 5),
    event('approval/decided', { id: 'a1', outcome: 'allowed-once' }, 6),
  ])
  assert.deepEqual(reducer.states(), [])
})

// 标题来源：实时 session/title 事件，或注入的 resolveTitle（宿主 sessionTitle 服务）。
// reducer 不再直接读会话日志——DSH 已弃用同步事件读，恢复会话的标题由服务覆盖。
test('states() takes session titles from events and the injected resolver', () => {
  const fold = (sess, events, resolveTitle) => {
    const reducer = new PetReducer({ resolveTitle })
    collect(reducer, sess, events)
    return reducer.states()[0]?.title
  }
  assert.equal(
    fold(session('s1'), [event('turn/start')], () => '审查提示框颜色与溢出问题'),
    '审查提示框颜色与溢出问题',
    '宿主服务给出的标题应被采用',
  )
  // 无标题（尚未生成）不产出
  assert.equal(fold(session('s1'), [event('turn/start')], () => undefined), undefined)
  // DSH 写入时已按 maxTitleBytes 规范化，插件不再二次截断
  const long = '标'.repeat(120)
  assert.equal(fold(session('s1'), [event('turn/start')], () => long), long, '标题应原样保留')
  // 服务被隔离时访问会抛错，不能让整条消息链断掉
  const reducer = new PetReducer({ resolveTitle: () => { throw new Error('boom') } })
  const messages = collect(reducer, session('s1'), [event('turn/start')])
  assert.ok(messages.length > 0)
  assert.equal(reducer.states()[0].title, undefined, '解析器抛错时应降级为无标题')
  // 不得回落到会话日志：snapshotEvents 里即使有标题也不读
  assert.equal(
    fold(session('s1', {
      snapshotEvents: () => [{ type: 'session/title', data: { title: '日志里的标题' } }],
    }), [event('turn/start')]),
    undefined,
    '弃用的日志读取不得回归',
  )
})

test('states() asks the title resolver once per session and keeps taking later titles', () => {
  let calls = 0
  const reducer = new PetReducer({ resolveTitle: () => { calls++; return undefined } })
  const sess = session('s1')
  collect(reducer, sess, [
    event('turn/start'),
    event('step/start', {}, 2),
    event('tool/call', { callId: 'c1', name: 'read' }, 3),
  ])
  assert.equal(calls, 1, '同一会话只问一次')

  // 解析过一次之后，实时 session/title 事件仍要能覆盖
  const live = new PetReducer({ resolveTitle: () => '旧标题' })
  const liveSess = session('s1')
  collect(live, liveSess, [event('turn/start')])
  assert.equal(live.states()[0].title, '旧标题')
  collect(live, liveSess, [event('session/title', { title: '改过的标题' }, 2)])
  assert.equal(live.states()[0].title, '改过的标题')
})

// 标题服务不可用（返回 null）时保留重试：不能置 titleFolded，否则服务晚挂载/恢复后
// 标题会永久为空。服务在但没有标题（undefined）则只问一次，避免每条事件折日志。
test('states() retries the title resolver while the service is unavailable', () => {
  let calls = 0
  const reducer = new PetReducer({ resolveTitle: () => { calls++; return null } })
  collect(reducer, session('s1'), [
    event('turn/start'),
    event('step/start', {}, 2),
    event('tool/call', { callId: 'c1', name: 'read' }, 3),
  ])
  assert.equal(calls, 3, '服务不可用时每条事件都应重试')
  assert.equal(reducer.states()[0].title, undefined)

  let n = 0
  const late = new PetReducer({ resolveTitle: () => (++n < 3 ? null : '晚到的标题') })
  collect(late, session('s2'), [
    event('turn/start'),
    event('step/start', {}, 2),
    event('tool/call', { callId: 'c2', name: 'read' }, 3),
  ])
  assert.equal(late.states()[0].title, '晚到的标题', '服务恢复后应补上标题')
})

// 牌叠顺序：需要人处理的会话（审批 > 提问 > ERROR）压过后台工作流，
// 同一批会话一次性排序，避免分散在多个用例里互相漂移。
//
// 分工：优先级表本身只由 test/session-order.test.js 定义一处（它直接测
// compareSessions）。这里是**接线护栏**——事件按 work/stream/err/ask/appr 的乱序
// 喂进去，断言 states() 真的按比较器排过（完全不排序就会挂），而不是把规则再
// 表述一遍。后半段的 state/attention 标注与排序无关，是本用例自己的价值。
test('states() ranks approval above ask above ERROR above background work', () => {
  const reducer = new PetReducer()
  collect(reducer, session('work'), [
    event('turn/start'),
    event('tool/call', { callId: 'c0', name: 'bash' }, 2),
  ])
  collect(reducer, session('stream'), [
    event('turn/start', {}, 3),
    event('assistant/message', {}, 4),
  ])
  collect(reducer, session('err'), [
    event('turn/start', {}, 5),
    event('turn/end', { reason: { kind: 'error' } }, 6),
  ])
  collect(reducer, session('ask'), [
    event('turn/start', {}, 7),
    event('tool/call', { callId: 'q1', name: 'ask_user_question' }, 8),
  ])
  collect(reducer, session('appr'), [
    event('turn/start', {}, 9),
    event('tool/call', { callId: 'c1', name: 'bash' }, 10),
    event('approval/asked', { id: 'a1', toolName: 'bash', callId: 'c1' }, 11),
  ])
  const states = reducer.states()
  assert.deepEqual(states.map((entry) => entry.sessionId), [
    'appr',
    'ask',
    'err',
    'work',
    'stream',
  ])
  const byId = Object.fromEntries(states.map((entry) => [entry.sessionId, entry]))
  assert.equal(byId.ask.state, PetState.WAITING)
  assert.equal(byId.ask.attention, true)
  assert.equal(byId.err.state, PetState.ERROR)
  assert.equal(byId.err.attention, true)
  assert.equal(byId.stream.state, PetState.THINKING)
  assert.equal(byId.stream.attention, false)
})

test('turn/end error -> durable ERROR attention', () => {
  const reducer = new PetReducer()
  const state = latestState(reducer, session(), [
    event('turn/start'),
    event('turn/end', { reason: { kind: 'error' } }, 2),
  ])
  assert.equal(state.state, PetState.ERROR)
  assert.equal(state.phase, 'turn-end')
  assert.equal(state.stage, '需要处理')
  const states = reducer.states()
  assert.equal(states.length, 1)
  assert.equal(states[0].attention, true)
})

test('turn/end CONTENT_REFUSED -> dedicated refusal copy', () => {
  const reducer = new PetReducer()
  const state = latestState(reducer, session(), [
    event('turn/start'),
    event('turn/end', { reason: { kind: 'error', error: { code: 'CONTENT_REFUSED', message: 'refused' } } }, 2),
  ])
  assert.equal(state.state, PetState.ERROR)
  assert.equal(state.stage, '内容被拒')
  assert.equal(reducer.states()[0].attention, true)
  assert.ok(statusCopyLibrary.refused.includes(state.message), 'must use the dedicated refusal copy')
})

// dismissError 只处理"要人处理"的 ERROR 卡：其余状态与未知 id 必须是无操作，
// 否则一次误点会把正在进行的会话从牌叠里抹掉。
test('dismissError clears only durable ERROR sessions', () => {
  const failed = (seq) => [
    event('turn/start', {}, seq),
    event('turn/end', { reason: { kind: 'error' } }, seq + 1),
  ]

  const solo = new PetReducer()
  collect(solo, session('s1'), failed(1))
  assert.equal(solo.states()[0].state, PetState.ERROR)
  assert.equal(solo.dismissError('s1').at(-1).state, PetState.IDLE)
  assert.deepEqual(solo.states(), [])

  // 后台 ERROR + 前台 WAITING：只摘掉后台那条
  const mixed = new PetReducer()
  collect(mixed, session('ask'), [
    event('turn/start'),
    event('tool/call', { callId: 'q1', name: 'ask_user_question' }, 2),
  ])
  collect(mixed, session('err'), failed(3))
  assert.equal(mixed.states().some((entry) => entry.sessionId === 'err' && entry.state === PetState.ERROR), true)
  mixed.dismissError('err')
  assert.equal(mixed.states().some((entry) => entry.sessionId === 'err'), false)
  assert.equal(mixed.states()[0].sessionId, 'ask')
  assert.equal(mixed.states()[0].state, PetState.WAITING)

  // WAITING / WORKING / 未知 id：一律无操作
  const live = new PetReducer()
  collect(live, session('ask'), [
    event('turn/start'),
    event('tool/call', { callId: 'q1', name: 'ask_user_question' }, 2),
  ])
  collect(live, session('work'), [
    event('turn/start', {}, 3),
    event('tool/call', { callId: 'c1', name: 'bash' }, 4),
  ])
  assert.deepEqual(live.dismissError('ask'), [])
  assert.deepEqual(live.dismissError('work'), [])
  assert.deepEqual(live.dismissError('missing'), [])
  assert.equal(live.states().find((entry) => entry.sessionId === 'ask').state, PetState.WAITING)
  assert.equal(live.states().find((entry) => entry.sessionId === 'work').state, PetState.WORKING)
})

test('PTC ask_user_question -> WAITING with question summary, settle restores the parent tool', () => {
  const reducer = new PetReducer()
  const sess = session()
  const messages = collect(reducer, sess, [
    event('turn/start'),
    event('tool/call', { callId: 'r1', name: 'run_code' }, 2),
    event('tool/ptc-dispatch-start', {
      subCallId: 'r1:ptc:1',
      parentCallId: 'r1',
      name: 'ask_user_question',
      arguments: { questions: [{ id: 'q', question: '要继续吗？' }] },
    }, 3),
  ])
  const waiting = messages.filter((m) => m.kind === PetMessageKind.STATE).at(-1)
  assert.equal(waiting.state, PetState.WAITING)
  assert.equal(waiting.mood, '05')
  assert.equal(waiting.phase, 'ask')
  assert.equal(waiting.askSummary, '要继续吗？')
  assert.equal(reducer.states()[0].ask, true)
  assert.equal(reducer.states()[0].approval, false)

  const tail = collect(reducer, sess, [
    event('tool/ptc-dispatch', { subCallId: 'r1:ptc:1', parentCallId: 'r1', name: 'ask_user_question' }, 4),
  ])
  const after = tail.filter((m) => m.kind === PetMessageKind.STATE).at(-1)
  assert.equal(after.state, PetState.WORKING, '回答后回到 run_code 的下层状态')
  assert.equal(after.toolName, 'run_code')
  assert.equal(reducer.states()[0].ask, false)
})

test('PTC exit_plan_mode -> plan review wait, settle restores', () => {
  const reducer = new PetReducer()
  const sess = session()
  const messages = collect(reducer, sess, [
    event('turn/start'),
    event('tool/call', { callId: 'r2', name: 'run_code' }, 2),
    event('tool/ptc-dispatch-start', {
      subCallId: 'r2:ptc:1',
      parentCallId: 'r2',
      name: 'exit_plan_mode',
      arguments: { plan: '# 修复标题折叠' },
    }, 3),
  ])
  const waiting = messages.filter((m) => m.kind === PetMessageKind.STATE).at(-1)
  assert.equal(waiting.state, PetState.WAITING)
  assert.equal(waiting.phase, 'plan-review')
  assert.equal(waiting.preview, '修复标题折叠')
  assert.equal(reducer.states()[0].planReview, true)

  const recovered = collect(reducer, sess, [
    event('tool/ptc-dispatch', { subCallId: 'r2:ptc:1', parentCallId: 'r2', name: 'exit_plan_mode' }, 4),
  ])
  const after = recovered.filter((m) => m.kind === PetMessageKind.STATE).at(-1)
  assert.equal(after.state, PetState.WORKING)
  assert.equal(reducer.states()[0].planReview, false)
})

test('PTC sub-call activity follows the running sub-tool and falls back to run_code', () => {
  const reducer = new PetReducer()
  const sess = session()
  const started = collect(reducer, sess, [
    event('turn/start'),
    event('tool/call', { callId: 'r3', name: 'run_code' }, 2),
    event('tool/ptc-dispatch-start', { subCallId: 'r3:ptc:1', parentCallId: 'r3', name: 'ops_bash', arguments: {} }, 3),
  ])
  const running = started.filter((m) => m.kind === PetMessageKind.STATE).at(-1)
  assert.equal(running.toolName, 'ops_bash')
  assert.equal(running.stage, '执行阶段')

  const settled = collect(reducer, sess, [
    event('tool/ptc-dispatch', { subCallId: 'r3:ptc:1', parentCallId: 'r3', name: 'ops_bash' }, 4),
  ])
  const idle = settled.filter((m) => m.kind === PetMessageKind.STATE).at(-1)
  assert.equal(idle.toolName, 'run_code', '子调用结束后回落父级 run_code')
  assert.equal(idle.stage, '处理阶段')
})

test('syncAnswerable mirrors continued timed questions and clears them', () => {
  const reducer = new PetReducer()
  const sess = session()
  collect(reducer, sess, [event('turn/start'), event('assistant/message', {}, 2)])
  const messages = reducer.syncAnswerable(sess, [
    { callId: 'c9', state: 'continued', questions: [{ id: 'q', question: '还要继续吗？' }] },
  ])
  const waiting = messages.filter((m) => m.kind === PetMessageKind.STATE).at(-1)
  assert.equal(waiting.state, PetState.WAITING)
  assert.equal(waiting.stage, '等待回答 · 可稍后回复')
  assert.equal(waiting.askSummary, '还要继续吗？')
  assert.equal(reducer.states()[0].ask, true)

  const cleared = reducer.syncAnswerable(sess, [])
  assert.equal(cleared.filter((m) => m.kind === PetMessageKind.STATE).at(-1).state, PetState.THINKING)
  assert.equal(reducer.states()[0].ask, false)
  assert.deepEqual(reducer.syncAnswerable(session('unknown'), []), [])
})

test('turn/end clears open PTC sub-calls and waits', () => {
  const reducer = new PetReducer()
  const sess = session()
  collect(reducer, sess, [
    event('turn/start'),
    event('tool/call', { callId: 'r4', name: 'run_code' }, 2),
    event('tool/ptc-dispatch-start', { subCallId: 'r4:ptc:1', parentCallId: 'r4', name: 'ask_user_question', arguments: { questions: [{ question: '？' }] } }, 3),
  ])
  assert.equal(reducer.states()[0].ask, true)
  collect(reducer, sess, [event('turn/end', {}, 4)])
  assert.equal(reducer.states().some((entry) => entry.ask === true), false, '回合结束后不再等待')
  assert.equal(reducer.states().some((entry) => entry.state === PetState.WAITING), false)
})
