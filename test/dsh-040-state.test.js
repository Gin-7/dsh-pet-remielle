import assert, { partialDeepStrictEqual as matches } from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { PetReducer, SESSION_OPEN_ENDPOINT, STATE_ENDPOINT } from '../src/index.js'
import { createTurnWatchdog } from '../src/turn-watchdog.js'
import { invoke, startHost } from './helpers/host.mjs'

const session = id => ({ header: { id } })
const turn = (host, id, type = 'turn/start', data = { turn: 1 }) =>
  host.listeners.get('session/event')(session(id), { type, data })
const read = async host => (await invoke(host.routes.get(STATE_ENDPOINT))).body
const running = content => ({ status: 'in_progress', content })
const idle = { active: true, running: false, pendingInput: [], queue: [] }

test('按 Agent 和暂停 ID 配对，最后一个等待结束才重新计算静默时间', async context => {
  const { timers } = context.mock
  timers.enable({ apis: ['Date', 'setInterval'] })
  const host = startHost(context)
  const stream = await host.subscribe()
  const card = id => stream.frames.at(-1).sessions.find(entry => entry.sessionId === id)
  const pause = host.listeners.get('agent/paused')
  const resume = host.listeners.get('agent/resumed')
  const a = { agent: { id: 'a' }, id: 'same' }
  const b = { agent: { session: session('b') }, id: 'same' }
  turn(host, 'a')
  turn(host, 'b')
  pause(a)
  pause(a)
  pause({ ...a, id: 'second' })
  pause(b)
  matches(card('a'), { state: 'WAITING', phase: 'paused', approval: false, ask: false, planReview: false })
  const approve = () => invoke(host.routes.get(SESSION_OPEN_ENDPOINT), 'POST', {
    sessionId: 'a', approve: true, approvalId: 'same',
  })
  assert.equal((await approve()).status, 409)
  resume(b)
  resume({ ...a, cancelled: true })
  resume({ ...a, id: 'stale' })
  timers.tick(360_000)
  assert.equal(card('a').phase, 'paused')
  assert.equal(card('b'), undefined)
  turn(host, 'a', 'approval/asked', { id: 'approve' })
  turn(host, 'a', 'tool/call', { callId: 'other', name: 'read' })
  matches(card('a'), { phase: 'approval', approvalId: 'approve', state: 'WAITING' })
  turn(host, 'a', 'approval/decided', { id: 'approve' })
  assert.equal(card('a').phase, 'paused')
  for (const [name, phase] of [['exit_plan_mode', 'plan-review'], ['ask_user_question', 'ask']]) {
    turn(host, 'a', 'tool/call', { callId: name, name })
    assert.equal(card('a').phase, phase)
    turn(host, 'a', 'tool/result', { callId: name })
    assert.equal(card('a').phase, 'paused')
  }
  await host.listeners.get('user-questions/request')({
    agent: { session: session('a') }, questions: [{ id: 'cua-system-input', intent: { kind: 'approval' } }],
  }, () => assert.equal(card('a').phase, 'computer-use'))
  assert.equal(card('a').phase, 'paused')
  resume({ ...a, id: 'second' })
  timers.tick(179_999)
  assert.equal(card('a').state, 'WORKING')
  timers.tick(1)
  assert.equal(card('a'), undefined)
  turn(host, 'a')
  pause(a)
  turn(host, 'a', 'turn/end', { reason: { kind: 'aborted' } })
  turn(host, 'a')
  assert.equal(card('a').state, 'THINKING')
  pause(a)
  host.listeners.get('session/disposed')(session('a'))
  resume(a)
  assert.equal(card('a'), undefined)
  turn(host, 'a')
  pause(a)
  host.listeners.get('agent/disposed')({ agent: a.agent })
  timers.tick(180_000)
  assert.equal(card('a'), undefined, 'Agent 消失且没有 turn/end 时仍能清理残留卡片')
  host.close()
  for (const name of ['agent/paused', 'agent/resumed', 'agent/disposed']) assert.ok(!host.listeners.has(name))
})

test('静默时复核宿主，不收起运行、排队、等待输入或暂时无法读取的会话', async context => {
  const { timers } = context.mock
  timers.enable({ apis: ['Date', 'setInterval'] })
  const states = {
    idle, stopped: { ...idle, active: false, queue: null },
    running: { ...idle, running: true }, queued: { ...idle, queue: [{ placement: 'queued' }] },
    waiting: { ...idle, pendingInput: ['question'] }, unavailable: null,
  }
  const host = startHost(context, {
    sessionController: { async state({ sessionId }) {
      if (!states[sessionId]) throw new Error('宿主暂时不可用')
      return states[sessionId]
    } },
  })
  for (const id of Object.keys(states)) turn(host, id)
  timers.tick(180_000)
  await flush()
  assert.deepEqual((await read(host)).sessions.map(s => s.sessionId).sort(), ['queued', 'running', 'unavailable', 'waiting'])
  for (const id of Object.keys(states)) states[id] = idle
  timers.tick(30_000)
  await flush()
  assert.deepEqual((await read(host)).sessions, [])
})

test('复核期间的新事件、换回合、暂停、删除和卸载作废旧结果', async context => {
  const { timers } = context.mock
  timers.enable({ apis: ['Date', 'setInterval'] })
  const late = Promise.withResolvers()
  const signals = new Map()
  const host = startHost(context, {
    sessionController: { state({ sessionId }, signal) {
      signals.set(sessionId, signal)
      return late.promise
    } },
  })
  for (const id of ['stream', 'new', 'pause', 'deleted', 'closed']) turn(host, id)
  timers.tick(180_000)
  host.listeners.get('agent/assistant-stream')({ agent: { session: session('stream') }, frame: { type: 'chunk' } })
  turn(host, 'new', 'turn/start', { turn: 2 })
  host.listeners.get('agent/paused')({ agent: { id: 'pause' }, id: '1' })
  host.listeners.get('workspace/session-deleted')({ sessionIds: ['deleted'] })
  for (const id of ['stream', 'new', 'pause', 'deleted']) assert.equal(signals.get(id).aborted, true)
  assert.equal(signals.get('closed').aborted, false)
  late.resolve(idle)
  await flush()
  assert.deepEqual((await read(host)).sessions.map(s => s.sessionId).sort(), ['new', 'pause', 'stream'])
  timers.tick(180_000)
  host.close()
  assert.equal(signals.get('new').aborted, true)
})

test('复核去重，宿主忽略取消时仍然在 5 秒内释放，Fiber 退出后不再触发收尾', async context => {
  const { timers } = context.mock
  timers.enable({ apis: ['setTimeout'] })
  const fiber = new AbortController()
  const watchdog = createTurnWatchdog({ signal: fiber.signal })
  const state = context.mock.fn(() => new Promise(() => {}))
  const retire = context.mock.fn()
  const verify = () => watchdog.verify('s', { state }, retire)
  watchdog.feed('s')
  const pending = verify()
  await verify()
  assert.equal(state.mock.callCount(), 1)
  timers.tick(5000)
  await pending
  assert.equal(state.mock.calls[0].arguments[1].aborted, true)
  const again = verify()
  fiber.abort()
  await again
  assert.equal(state.mock.calls[1].arguments[1].aborted, true)
  assert.equal(retire.mock.callCount(), 0)
})

test('待办整表替换清掉旧任务，完成保留计数，空表同步清理消息和快照', async context => {
  const reducer = new PetReducer()
  const send = todos => reducer.handle(session('s'), { type: 'todo/write', data: { todos } }).at(-1)
  reducer.handle(session('s'), { type: 'turn/start' })
  send([running('检索')])
  matches(send([{ status: 'completed', content: '检索' }]), { task: undefined, progress: { completed: 1, total: 1 } })
  matches(send([]), { kind: 'task', task: undefined, progress: undefined })
  assert.equal(send([]), undefined)
  const host = startHost(context)
  const stream = await host.subscribe()
  turn(host, 's')
  turn(host, 's', 'todo/write', { todos: [running('检索')] })
  turn(host, 's', 'step/start')
  assert.match(stream.frames.at(-1).detail, /检索/)
  turn(host, 's', 'todo/write', { todos: [] })
  assert.doesNotMatch(JSON.stringify(stream.frames.at(-1)), /检索|0\/1|"task"|"progress"/)
  turn(host, 'other')
  turn(host, 'other', 'approval/asked', { id: 'gate' })
  turn(host, 's', 'todo/write', { todos: [running('后台')] })
  assert.equal(stream.frames.at(-1).sessions.find(s => s.sessionId === 's').task, '后台')
  turn(host, 's', 'todo/write', { todos: [] })
  assert.doesNotMatch(JSON.stringify(stream.frames.at(-1)), /后台|0\/1/)
})

test('重挂开放回合与待办解耦，空清单或投影失败时仍恢复可继续回答的问题', async context => {
  const sessions = ['null', 'empty', 'error', 'absent', 'none'].map(session)
  const host = startHost(context, {
    sessions: { list: () => sessions },
    agents: { get: () => ({ status: 'running' }), turnBoundaryOf: () => ({ lastTurn: 3, openTurnStartSeq: 2 }) },
    sessionProjections: {
      getProjections({ header: { id } }, [key]) {
        if (key === 'userQuestions') return { values: { userQuestions: { active: id === 'none' ? [] : [
          { callId: 'question', state: 'continued', questions: [{ question: '确认？' }] },
        ] } } }
        if (id === 'error') throw new Error('投影不可用')
        if (id === 'absent') return {}
        return { values: { todos: id === 'empty' ? [] : null } }
      },
    },
  })
  const snapshot = (await host.subscribe()).frames[0]
  assert.deepEqual(snapshot.sessions.filter(s => s.ask).map(s => s.sessionId).sort(), ['absent', 'empty', 'error', 'null'])
  assert.equal(snapshot.sessions.find(s => s.sessionId === 'none').state, 'THINKING')
})

test('挂载、重连、重新启用恢复当前待办，跳过关闭的回合、历史数据和失效投影', async context => {
  const sessions = ['live', 'done', 'idle', 'sub'].map(session)
  sessions.at(-1).header.origin = 'subagent'
  let todos = [running('检查')]
  let error = false
  const host = startHost(context, {
    sessions: { list: () => sessions },
    agents: {
      get: id => ({ status: id === 'idle' ? 'idle' : 'running' }),
      turnBoundaryOf: session => ({ lastTurn: 3, openTurnStartSeq: session.header.id === 'done' ? null : 0 }),
    },
    sessionProjections: {
      getProjections(session, keys) {
        if (keys.includes('todos')) return { values: { todos }, meta: { todos: { error } } }
        return { values: {} }
      },
    },
  }, {})
  const initial = await read(host)
  assert.deepEqual(initial.sessions.map(card => card.sessionId), ['live'])
  matches(initial, { task: '检查', progress: { current: 1, total: 1 } })
  todos = [running('重连')]
  assert.equal((await host.subscribe()).frames[0].task, '重连')
  todos = [running('失效')]
  error = true
  assert.equal((await host.subscribe()).frames[0].task, '重连')
  error = false
  host.settings.update('', { enabled: false })
  todos = [running('重启')]
  host.settings.update('', { enabled: true, includeSubagents: true })
  assert.deepEqual((await read(host)).sessions.map(s => s.task), ['重启', '重启'])
  host.settings.update('', { includeSubagents: false })
  todos = null
  const fresh = (await host.subscribe()).frames[0]
  assert.equal(fresh.task, undefined)
  assert.equal(fresh.sessions[0].progress, undefined)
  turn(host, 'live', 'turn/end', { reason: { kind: 'aborted' } })
  todos = [running('旧任务')]
  assert.deepEqual((await host.subscribe()).frames[0].sessions, [])
})
