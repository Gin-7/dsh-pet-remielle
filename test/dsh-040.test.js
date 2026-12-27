import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate as nextTick } from 'node:timers/promises'
import { SESSION_CURRENT_ENDPOINT, SESSION_OPEN_ENDPOINT, STATE_ENDPOINT } from '../src/index.js'
import { invoke, startHost } from './helpers/host.mjs'

const session = id => ({ header: { id, cwd: 'D:/work/shared' } })
const unread = sessionId => ({ sessionId, completedTurn: 1, readTurn: 0, manualUnread: false, failed: false })
const start = (host, id) => host.listeners.get('session/event')(session(id), { seq: 1, type: 'turn/start', data: { turn: 1 } })
const read = async host => (await invoke(host.routes.get(STATE_ENDPOINT))).body
const changeWorkspace = async host => {
  host.listeners.get('domain/changed')({ domain: 'workspace', table: 'workspaces' })
  await nextTick()
}

test('0.4 只按工作区归属显示项目，同目录、移出和改名不会串卡', async context => {
  const owners = new Map([['a', { title: '甲' }], ['b', { title: '乙' }]])
  const list = context.mock.fn(() => [{ path: 'D:/work/shared', sessionIds: ['c'], title: '错误归属' }])
  const host = startHost(context, {
    sessions: { get: session },
    workspaceRegistry: { resolveBySession: id => owners.get(id), list },
  })
  const stream = await host.subscribe()
  for (const id of ['a', 'b', 'c']) start(host, id)
  const latest = () => stream.frames.at(-1)
  const card = id => latest().sessions.find(item => item.sessionId === id)
  assert.deepEqual(['a', 'b', 'c'].map(id => card(id).project), ['甲', '乙', 'shared'])
  owners.get('b').title = '新名称'
  owners.delete('a')
  owners.set('c', owners.get('b'))
  await changeWorkspace(host)
  assert.deepEqual(['a', 'b', 'c'].map(id => card(id).project), ['shared', '新名称', '新名称'])
  assert.match(card('b').detail, /^新名称 · /)
  assert.equal(latest().project, '新名称')
  assert.equal(list.mock.callCount(), 0)
  host.close()
  assert.equal(host.listeners.has('domain/changed'), false)
})

for (const version of ['0.3', '0.4']) {
  test(version + ' 未加载的会话也能显示工作区名，冷读提醒随工作区变更刷新', async context => {
    const workspace = { title: '工作区', sessionIds: ['cold'] }
    const registry = version === '0.3'
      ? { list: () => [workspace] }
      : { resolveBySession: id => workspace.sessionIds.includes(id) ? workspace : undefined }
    const host = startHost(context, {
      workspaceRegistry: registry,
      sessionStatus: { async *follow() { yield { type: 'baseline', items: [unread('cold'), unread('other')] } } },
      sessionPersistence: { stat: async id => session(id) },
    })
    await nextTick()
    const stream = await host.subscribe('?client=pet')
    const card = id => stream.frames.at(-1).sessions.find(item => item.targetSessionId === id)
    assert.equal(card('cold').detail, '工作区 · 未读消息')
    assert.equal(card('other').project, 'shared')
    workspace.title = '新工作区'
    await changeWorkspace(host)
    assert.equal(card('cold').detail, '新工作区 · 未读消息')
    workspace.sessionIds = []
    await changeWorkspace(host)
    assert.equal(card('cold').detail, 'shared · 未读消息')
  })
}

test('0.4 只清除确认删除的会话，批量清理冷读、活动卡和完成脉冲后只广播一次', async context => {
  const host = startHost(context, {
    workspaceRegistry: { resolveBySession: () => ({ title: '新项目' }) },
    sessionStatus: { async *follow() { yield { type: 'baseline', items: [unread('cold'), unread('survivor')] } } },
    sessionPersistence: { stat: async id => session(id) },
  })
  await nextTick()
  const stream = await host.subscribe('?client=pet')
  const ids = () => stream.frames.at(-1).sessions.map(card => card.targetSessionId || card.sessionId).sort()
  assert.equal(host.listeners.has('workspace/session-stop'), false)
  const deleted = host.listeners.get('workspace/session-deleted')
  deleted({ sessionIds: ['cold'] })
  assert.deepEqual(ids(), ['survivor'])
  start(host, 'active')
  start(host, 'done')
  host.listeners.get('session/event')(session('done'), {
    seq: 2, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } },
  })
  assert.deepEqual(ids(), ['active', 'done', 'survivor'])
  assert.equal(stream.frames.at(-1).sessions.find(card => card.sessionId === 'done').project, '新项目')
  await invoke(host.routes.get(SESSION_CURRENT_ENDPOINT), 'POST', { clientId: 'tab', sessionId: 'active' })
  await invoke(host.routes.get(SESSION_OPEN_ENDPOINT), 'POST', { sessionId: 'done' })
  const before = stream.frames.length
  deleted({ sessionIds: ['active', 'done'] })
  assert.equal(stream.frames.length, before + 1)
  assert.deepEqual(ids(), ['survivor'])
  assert.equal((await read(host)).pulseUntil, 0)
  assert.ok(!(await read(host)).currentSessionId)
  assert.deepEqual((await host.subscribe()).actions(), [])
  host.close()
  assert.equal(host.listeners.has('workspace/session-deleted'), false)
})

test('普通释放保留宿主未读，撤销、永久删除和关闭子代理时分别清理', async context => {
  let stream
  const child = { header: { id: 'child', origin: 'subagent' } }
  const host = startHost(context, {
    sessions: { get: id => id === 'child' ? child : session(id) },
    sessionStatus: { follow(signal) {
      return new ReadableStream({ start(controller) {
        stream = controller
        signal.addEventListener('abort', () => controller.close())
      } })
    } },
  }, { includeSubagents: true })
  assert.equal((await read(host)).readingReady, false)
  stream.enqueue({ type: 'baseline', items: [
    unread('read'), unread('child'), { ...unread('manual'), manualUnread: true, readTurn: 1 },
  ] })
  await nextTick()
  const ids = async () => (await read(host)).sessions.map(card => card.targetSessionId).sort()
  for (const id of ['read', 'manual', 'child']) host.listeners.get('session/disposed')(session(id))
  assert.equal((await read(host)).readingReady, true)
  assert.deepEqual(await ids(), ['child', 'manual', 'read'])
  host.settings.update('', { includeSubagents: false })
  assert.deepEqual(await ids(), ['manual', 'read'])
  host.listeners.get('workspace/session-deleted')({ sessionIds: ['manual'] })
  assert.deepEqual(await ids(), ['read'])
  stream.enqueue({ type: 'changed', state: { ...unread('read'), readTurn: 1 } })
  await nextTick()
  assert.deepEqual(await ids(), [])
})

test('远端已读按回合清除耐久错误，保留手动未读和新回合', async context => {
  let stream
  const host = startHost(context, {
    sessions: { get: session },
    sessionStatus: { follow(signal) {
      return new ReadableStream({ start(controller) {
        stream = controller
        signal.addEventListener('abort', () => controller.close())
      } })
    } },
  })
  stream.enqueue({ type: 'baseline', items: [] })
  for (const id of ['error', 'max-tokens', 'interrupted']) {
    const emit = host.listeners.get('session/event')
    const change = async patch => {
      stream.enqueue({ type: 'changed', state: { ...unread(id), failed: id === 'error', ...patch } })
      await nextTick()
      return (await read(host)).sessions.find(card => card.sessionId === id)?.state
    }
    start(host, id)
    emit(session(id), { type: 'turn/end', data: { turn: 1, reason: { kind: id } } })
    assert.equal(await change({ manualUnread: true, readTurn: 1 }), 'ERROR')
    assert.equal(await change({ readTurn: 1 }), undefined)
    emit(session(id), { type: 'turn/start', data: { turn: 2 } })
    emit(session(id), { type: 'turn/end', data: { turn: 2, reason: { kind: id } } })
    assert.equal(await change({ readTurn: 1 }), 'ERROR')
    assert.equal(await change({ readTurn: 2, completedTurn: 2 }), undefined)
  }
})

test('0.4 永久删除时丢弃尚未返回的冷读结果', async context => {
  const pending = Promise.withResolvers()
  const host = startHost(context, {
    sessionStatus: { async *follow() { yield { type: 'baseline', items: [unread('gone'), unread('kept')] } } },
    sessionPersistence: { stat: id => id === 'gone' ? pending.promise : session(id) },
  })
  await nextTick()
  host.listeners.get('workspace/session-deleted')({ sessionIds: ['gone'] })
  pending.resolve(session('gone'))
  await nextTick()
  assert.deepEqual((await read(host)).sessions.map(card => card.targetSessionId), ['kept'])
})
