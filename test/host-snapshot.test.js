import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyCompletionAck, createCompletionAckHandler, createConfigHandler, createStateSnapshot } from '../src/index.js'
import { PetState } from '../src/protocol.js'
import { invoke } from './helpers/host.mjs'

function snapshot(overrides) {
  return createStateSnapshot({
    getLatest: () => ({ state: PetState.IDLE }), getPulse: () => null, getConfig: () => ({}), ...overrides,
  })
}

test('缩放或透明度变化才推进外观版本，调回原值仍能区分迟到的快照', () => {
  const config = { scale: 1, opacity: 1 }
  const read = snapshot({ getConfig: () => config })
  const first = read().visualRevision
  config.mirror = true
  assert.equal(read().visualRevision, first)
  config.scale = 1.25
  assert.equal(read().visualRevision, first + 1)
  config.scale = 1
  assert.equal(read().visualRevision, first + 2)
  config.opacity = 0.75
  assert.equal(read().visualRevision, first + 3)
})

test('配置回执按宿主写后的有效值标记外观版本，每次只读一次配置', async () => {
  let reads = 0
  const handler = createConfigHandler({
    get() { reads++; return { opacity: 0.75 } },
    update() {},
  })
  const first = await invoke(handler, 'PATCH', { opacity: 0.75 })
  const second = await invoke(handler, 'PATCH', { opacity: 0.9 })
  assert.equal(reads, 2)
  assert.equal(second.body.opacity, 0.75)
  assert.equal(first.body.visualRevision, 1)
  assert.equal(second.body.visualRevision, first.body.visualRevision)
})

test('local config accepts a credential change but neither responses nor snapshots echo it', async () => {
  const config = { platformToken: 'previous-value', showBubble: false }
  const handler = createConfigHandler({ get: () => config, update: patch => Object.assign(config, patch) }, { bootId: 'test' })
  const read = await invoke(handler)
  const sizing = { bubbleAutoWidth: false, bubbleMaxWidth: 510, bubbleFixedWidth: 220, bubbleAutoHeight: false, bubblePaddingY: 12, bubbleFixedHeight: 120 }
  const write = await invoke(handler, 'PATCH', { platformToken: 'replacement-value', openRequestOnClick: false, ...sizing })
  assert.equal(read.status, 200)
  assert.equal(write.status, 200)
  for (const response of [read.body, write.body]) {
    assert.equal(Object.hasOwn(response, 'bootId'), false)
    assert.equal(Object.hasOwn(response, 'visualRevision'), false)
  }
  assert.equal(config.platformToken, 'replacement-value')
  const state = snapshot({ getConfig: () => config, getPetId: () => null })()
  for (const response of [read.body, write.body, state]) {
    assert.doesNotMatch(JSON.stringify(response), /platformToken|previous-value|replacement-value/)
  }
  assert.equal(state.petId, undefined)
  assert.equal(state.bubble, false)
  assert.equal(state.showBubble, false)
  assert.equal(read.body.openRequestOnClick, true)
  assert.equal(write.body.openRequestOnClick, false)
  assert.equal(state.openRequestOnClick, false)
  for (const [key, value] of Object.entries(sizing)) {
    assert.equal(write.body[key], value)
    assert.equal(state[key], value)
  }
  assert.equal((await invoke(handler, 'POST', {})).status, 405)
  for (const invalid of [null, [], { pets: [] }, { platformToken: 'x'.repeat(8192) }]) {
    assert.equal((await invoke(handler, 'PATCH', invalid)).status, 400)
  }
  assert.equal(config.platformToken, 'replacement-value')
  const local = { localAddress: '192.168.1.5', remoteAddress: '192.168.1.5', host: '192.168.1.5:3080' }
  assert.equal((await invoke(handler, 'GET', undefined, local)).status, 200)
  const remote = { ...local, remoteAddress: '192.168.1.20' }
  assert.equal((await invoke(handler, 'PATCH', { showBubble: true }, remote)).status, 403)
  assert.equal(config.showBubble, false)
})

test('sorted cards use workspace titles and replace stale reminders when a session resumes', () => {
  const sessions = [
    { sessionId: 'current', state: PetState.WORKING, project: 'dir', detail: 'dir · 执行' },
    { sessionId: 'review', state: PetState.WAITING, approval: true, attention: true },
  ]
  const read = snapshot({
    getStates: () => sessions,
    getCurrent: () => 'current',
    getCompletions: () => [{ sessionId: 'done', updatedAt: 12 }],
    getSessionTitle: id => `任务 ${id}`,
    getProject: id => id === 'current' ? '工作区' : undefined,
  })
  const cards = read().sessions
  assert.deepEqual(cards.map(card => card.sessionId), ['review', 'completion:done', 'current'])
  assert.equal(cards[1].targetSessionId, 'done')
  assert.equal(cards[1].title, '任务 done')
  assert.equal(cards[2].project, '工作区')
  assert.equal(cards[2].detail, '工作区 · 执行')
  assert.equal(sessions[0].project, 'dir')
  sessions.push({ sessionId: 'done', state: PetState.THINKING })
  assert.deepEqual(read().sessions.map(card => card.sessionId), ['review', 'current', 'done'])
})

test('a success pulse overlays only its session then yields to one persistent reminder', (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const other = { sessionId: 'other', state: PetState.WAITING, ask: true, attention: true }
  const sessions = [other, { sessionId: 'done', state: PetState.WORKING }]
  const read = snapshot({
    getStates: () => sessions,
    getPulse: () => ({ sessionId: 'done', state: PetState.SUCCESS, until: 2000 }),
    getCompletions: () => [{ sessionId: 'done' }],
  })
  const live = read()
  assert.equal(live.state, PetState.SUCCESS)
  assert.deepEqual(live.sessions.map(card => card.sessionId), ['other', 'done'])
  assert.deepEqual(live.sessions[0], other)
  assert.equal(live.sessions[1].completionNotification, true)
  sessions.pop()
  assert.deepEqual(read().sessions.map(card => card.sessionId), ['other', 'done'])
  context.mock.timers.tick(1000)
  const expired = read()
  assert.equal(expired.state, PetState.IDLE)
  assert.equal(expired.pulseUntil, 0)
  assert.deepEqual(expired.sessions.map(card => card.sessionId), ['other', 'completion:done'])
})

test('acknowledgement broadcasts and clears only the selected reminder and requested success pulse', async () => {
  const queue = new Map([['first', {}], ['second', {}]])
  let pulse = { sessionId: 'second', state: PetState.SUCCESS }
  const broadcasts = []
  const handler = createCompletionAckHandler({
    acknowledge(id, options) { pulse = applyCompletionAck(queue, pulse, id, options) },
    broadcast() { broadcasts.push([queue.size, pulse?.state]) },
  })
  const ack = (sessionId, clearPulse) => invoke(handler, 'POST', { sessionId, clearPulse })
  await ack('first', true)
  assert.equal(queue.has('second'), true)
  await ack('second')
  await ack('second', true)
  pulse = { sessionId: 'second', state: PetState.ERROR }
  await ack('second', true)
  assert.deepEqual(broadcasts, [[1, PetState.SUCCESS], [0, PetState.SUCCESS], [0, undefined], [0, PetState.ERROR]])
})
