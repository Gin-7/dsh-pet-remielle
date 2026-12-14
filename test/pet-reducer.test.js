import assert, { partialDeepStrictEqual as matches } from 'node:assert/strict'
import { test } from 'node:test'
import { PetReducer } from '../src/pet-reducer.js'
import { statusCopyLibrary } from '../src/status-copy.js'

function sender(reducer, id = 'main', header = {}) {
  const session = { header: { id, ...header } }
  let seq = 0
  return (type, data = {}) => reducer.handle(session, { type, data, seq: ++seq }).at(-1)
}

test('流式回合从推理切到工具，DSH 返回结果后继续输出并短暂提示完成', () => {
  const reducer = new PetReducer()
  const send = sender(reducer)
  const chunk = (type) => send('assistant/chunk', { chunk: { type } })
  matches(send('turn/start'), { kind: 'state', state: 'THINKING', mood: '04' })
  matches(chunk('reasoning-delta'), { phase: 'think', mood: '04' })
  matches(chunk('text-delta'), { phase: 'streaming', mood: '01' })

  const todos = [
    { status: 'completed', content: '准备' },
    { status: 'in_progress', content: '检索' },
    { status: 'pending', content: '总结' },
  ]
  matches(send('todo/write', { todos }), {
    kind: 'task', task: '检索', progress: { completed: 1, total: 3, current: 2 },
  })
  assert.equal(send('todo/write', { todos }), undefined)
  matches(chunk('tool-call-delta'), { state: 'WORKING', mood: '02' })
  matches(send('tool/call', { callId: 'search', name: 'grep' }), { state: 'WORKING', activity: 'searching' })
  assert.equal(chunk('text-delta'), undefined, '工具未结束时不能抢回输出状态')
  matches(send('tool/result', { message: { source: { callId: 'search' } } }), { state: 'THINKING' })
  matches(send('assistant/message'), { state: 'THINKING', phase: 'streaming', mood: '01' })
  matches(send('turn/end', { reason: { kind: 'completed' } }), {
    kind: 'pulse', state: 'SUCCESS', mood: '03', ttlMs: 5000, resumeState: 'IDLE', resumeMood: '06',
  })
  assert.deepEqual(reducer.states(), [])
  assert.equal(chunk('text-delta'), undefined)
})

test('工具报错后可继续工作，回合失败则保留错误卡直到已读', () => {
  const reducer = new PetReducer()
  const send = sender(reducer)
  send('turn/start')
  send('tool/call', { callId: 'build', name: 'bash' })
  matches(send('tool/result', { callId: 'build', error: { code: 'EXIT_1' } }), {
    kind: 'pulse', state: 'ERROR', mood: '02', ttlMs: 3000, errorCode: 'EXIT_1', resumeState: 'THINKING',
  })
  matches(reducer.states()[0], { state: 'THINKING', attention: false })
  assert.deepEqual(reducer.dismissError('main'), [])
  matches(send('turn/end', { reason: { kind: 'error' } }), { state: 'ERROR', phase: 'turn-end', stage: '需要处理' })
  matches(reducer.states()[0], { state: 'ERROR', attention: true })
  assert.equal(reducer.dismissError('main').at(-1).state, 'IDLE')
  assert.deepEqual(reducer.states(), [])

  send('turn/start')
  const refused = send('turn/end', { reason: { kind: 'error', error: { code: 'CONTENT_REFUSED' } } })
  matches(refused, { state: 'ERROR', stage: '内容被拒' })
  assert.ok(statusCopyLibrary.refused.includes(refused.message))
  assert.equal(reducer.states()[0].attention, true)
})

test('审批只暴露唯一待决 ID，撤回并发请求后恢复原审批及底层工具', () => {
  const reducer = new PetReducer()
  const send = sender(reducer, 'main', { cwd: 'C:\\work\\demo' })
  const request = { id: 'a1', callId: 'build', toolName: 'ops_bash' }
  send('turn/start')
  send('tool/call', { callId: 'build', name: 'ops_bash', arguments: JSON.stringify({ command: 'pnpm test' }) })
  for (const [reason, preview] of [
    ['Auto review denied tool "ops_bash"', 'pnpm test'],
    ['Auto review denied tool "ops_bash": 读取资源: 文件', '读取资源: 文件'],
    ['Auto review 拒绝了此调用：需要确认', '需要确认'],
    ['escalate sandbox to danger-full-access: 同步插件', '同步插件'],
  ]) {
    matches(send('approval/asked', { ...request, reason }), {
      state: 'WAITING', phase: 'approval', mood: '05', detail: `demo · ${preview}`,
    }, reason)
    matches(reducer.states()[0], { approval: true, approvalId: 'a1', detail: `demo · ${preview}` })
  }

  send('approval/asked', { id: 'a2', toolName: 'read' })
  matches(reducer.states()[0], { approval: true, approvalId: undefined })
  send('approval/decided', { id: 'stale', outcome: 'allow' })
  assert.equal(reducer.states()[0].approvalId, undefined)
  send('approval/decided', { id: 'a2', outcome: 'cancelled' })
  matches(reducer.states()[0], { approvalId: 'a1', detail: 'demo · 同步插件' })
  assert.equal(send('approval/decided', { id: 'a1', outcome: 'allow' }).state, 'WORKING')
  matches(reducer.states()[0], { approval: false, approvalId: undefined })
  assert.equal(send('tool/result', { callId: 'build' }).state, 'THINKING')
})

test('计划、提问与审批独立结算，超时问题仍可稍后回答', () => {
  const reducer = new PetReducer()
  const session = { header: { id: 'main' } }
  const send = sender(reducer)
  send('turn/start')
  send('tool/call', { name: 'exit_plan_mode', callId: 'plan', arguments: { plan: '# 修改面板\n\n正文' } })
  matches(reducer.states()[0], {
    state: 'WAITING', phase: 'plan-review', planReview: true, approval: false, ask: false, detail: '计划待审 · 修改面板',
  })
  assert.equal(send('tool/result', { callId: 'plan' }).state, 'THINKING')

  const question = { callId: 'q1', questions: [{ id: 'question', question: '继续吗？' }] }
  matches(send('tool/call', { name: 'ask_user_question', callId: 'q1', arguments: question }), {
    state: 'WAITING', phase: 'ask', mood: '05', askSummary: '继续吗？',
  })
  send('approval/asked', { id: 'a1', toolName: 'bash' })
  matches(reducer.states()[0], { phase: 'approval', approvalId: 'a1', ask: true, planReview: false })
  send('approval/decided', { id: 'a1', outcome: 'allowed-once' })
  matches(reducer.states()[0], { phase: 'ask', state: 'WAITING', approval: false, approvalId: undefined })
  assert.equal(send('tool/result', { callId: 'q1' }).state, 'THINKING')

  const continued = reducer.syncAnswerable(session, [{ ...question, state: 'continued' }])
  matches(continued.at(-1), { state: 'WAITING', stage: '等待回答 · 可稍后回复', askSummary: '继续吗？' })
  assert.equal(reducer.states()[0].ask, true)
  assert.equal(reducer.syncAnswerable(session, []).at(-1).state, 'THINKING')
  assert.equal(reducer.states()[0].ask, false)
  assert.deepEqual(reducer.syncAnswerable({ id: 'unknown' }, []), [])
})

test('PTC 子调用结束恢复 run_code，回合结束后迟到的交互结果不能复活等待卡', () => {
  const reducer = new PetReducer()
  const send = sender(reducer)
  const dispatch = (call, args) => send('tool/ptc-dispatch-start', { ...call, arguments: args })
  const shell = { subCallId: 'run:ptc:1', parentCallId: 'run', name: 'ops_bash' }
  const plan = { subCallId: 'run:ptc:2', parentCallId: 'run', name: 'exit_plan_mode' }
  const ask = { subCallId: 'run:ptc:3', parentCallId: 'run', name: 'ask_user_question' }
  send('turn/start')
  send('tool/call', { callId: 'run', name: 'run_code' })
  matches(dispatch(shell, {}), { toolName: 'ops_bash', stage: '执行阶段' })
  matches(send('tool/ptc-dispatch', shell), { toolName: 'run_code', stage: '处理阶段' })
  matches(dispatch(plan, { plan: '# 修复标题' }), { state: 'WAITING', phase: 'plan-review', preview: '修复标题' })
  assert.equal(reducer.states()[0].planReview, true)
  matches(send('tool/ptc-dispatch', plan), { state: 'WORKING', toolName: 'run_code' })
  matches(dispatch(ask, { questions: [{ question: '继续吗？' }] }), { phase: 'ask', mood: '05', askSummary: '继续吗？' })
  matches(reducer.states()[0], { ask: true, planReview: false, approval: false })
  matches(send('tool/ptc-dispatch', ask), { state: 'WORKING', toolName: 'run_code' })
  assert.equal(reducer.states()[0].ask, false)

  const pending = { ...ask, subCallId: 'run:ptc:4' }
  dispatch(pending, { questions: [{ question: '确认吗？' }] })
  send('approval/asked', { id: 'pending', toolName: 'bash' })
  send('turn/end', { reason: { kind: 'completed' } })
  assert.deepEqual(reducer.states(), [])
  assert.equal(send('tool/ptc-dispatch', pending), undefined)
  assert.equal(send('tool/result', { callId: 'run' }), undefined)
  assert.equal(send('approval/decided', { id: 'pending', outcome: 'allowed-once' }), undefined)
  assert.deepEqual(reducer.states(), [])
})

test('并发会话优先呈现待决事项，后台完成和错误已读均保留前台等待', () => {
  const reducer = new PetReducer()
  const work = sender(reducer, 'work')
  const chat = sender(reducer, 'chat')
  const error = sender(reducer, 'error')
  const ask = sender(reducer, 'ask')
  const approve = sender(reducer, 'approve')
  work('turn/start')
  work('tool/call', { callId: 'check', name: 'bash' })
  chat('turn/start')
  chat('assistant/message')
  error('turn/start')
  error('turn/end', { reason: { kind: 'error' } })
  ask('turn/start')
  ask('tool/call', { callId: 'q1', name: 'ask_user_question' })
  approve('turn/start')
  approve('approval/asked', { id: 'a1', toolName: 'read' })
  assert.deepEqual(reducer.states().map(({ sessionId, state, attention }) => [sessionId, state, attention]), [
    ['approve', 'WAITING', true], ['ask', 'WAITING', true], ['error', 'ERROR', true],
    ['work', 'WORKING', false], ['chat', 'THINKING', false],
  ])
  for (const id of ['ask', 'work', 'missing']) assert.deepEqual(reducer.dismissError(id), [], id)
  reducer.dismissError('error')
  work('tool/result', { callId: 'check' })
  matches(work('turn/end', { reason: { kind: 'completed' } }), {
    kind: 'pulse', sessionId: 'work', state: 'SUCCESS', resumeState: 'WAITING', resumeMood: '05',
  })
  assert.deepEqual(reducer.states().map(({ sessionId }) => sessionId), ['approve', 'ask', 'chat'])
  matches(reducer.disposeSession({ id: 'approve' }).at(-1), { kind: 'state', sessionId: 'ask', state: 'WAITING' })
  assert.deepEqual(reducer.states().map(({ sessionId }) => sessionId), ['ask', 'chat'])
})

test('委派时按开关跟踪阻塞的子代理，代理完成后回到主会话', () => {
  const reducer = new PetReducer()
  const chat = sender(reducer, 'chat')
  const agent = sender(reducer, 'agent')
  const child = sender(reducer, 'child', { origin: 'subagent', delegationDepth: 1 })
  chat('turn/start')
  chat('turn/end', { reason: { kind: 'completed' } })
  agent('turn/start')
  matches(agent('tool/call', { callId: 'c1', name: 'bash' }), { sessionId: 'agent', state: 'WORKING' })
  assert.equal(child('turn/start'), undefined)
  assert.deepEqual(reducer.states().map((entry) => entry.sessionId), ['agent'])
  reducer.setIncludeSubagents(true)
  child('turn/start')
  matches(child('turn/end', { reason: { kind: 'blocked' } }), { sessionId: 'child', state: 'WAITING', mood: '05' })
  matches(reducer.setIncludeSubagents(false).at(-1), { sessionId: 'agent', state: 'WORKING' })
  agent('tool/result', { callId: 'c1' })
  agent('turn/end', { reason: { kind: 'completed' } })
  chat('turn/start')
  matches(chat('assistant/message'), { sessionId: 'chat', state: 'THINKING', mood: '01' })
  matches(chat('turn/end', { reason: { kind: 'aborted' } }), { kind: 'state', state: 'IDLE', phase: 'turn-end' })
  assert.deepEqual(reducer.states(), [])
})

test('DSH 标题服务恢复后补全项目卡，缓存无标题结果并接受实时改名', () => {
  const title = '标题'.repeat(60)
  let calls = 0
  const reducer = new PetReducer({
    resolveTitle(session) {
      calls++
      if (session.header.id === 'untitled') return undefined
      if (calls === 1) throw new Error('服务尚未挂载')
      return calls === 2 ? null : title
    },
  })
  const send = sender(reducer, 'chat', { cwd: 'C:\\work\\demo' })
  assert.equal(send('turn/start').title, undefined)
  matches(send('step/start'), { title: undefined, mood: '04' })
  assert.equal(send('assistant/message').title, title)
  send('session/title', { title: '新标题' })
  matches(reducer.states()[0], { project: 'demo', title: '新标题', phase: 'streaming', mood: '01' })
  assert.equal(calls, 3)

  const untitled = {
    header: { id: 'untitled' },
    snapshotEvents: () => [{ type: 'session/title', data: { title: '旧日志' } }],
  }
  const start = { type: 'turn/start', seq: 1 }
  reducer.handle(untitled, start)
  assert.deepEqual(reducer.handle(untitled, start), [], '重放相同事件不应重复推送状态')
  reducer.handle(untitled, { type: 'step/start', seq: 2 })
  assert.equal(calls, 4, '服务已有响应时不应逐帧查询')
  assert.equal(reducer.states().find((entry) => entry.sessionId === 'untitled').title, undefined)
})
