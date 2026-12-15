import assert from 'node:assert/strict'
import { test } from 'node:test'
import { STATE_ENDPOINT } from '../src/index.js'
import { invoke, startHost } from './helpers/host.mjs'

test('the host retires stalled turns after three minutes but spares active streams and approvals', async (context) => {
  const { timers } = context.mock
  timers.enable({ apis: ['Date', 'setInterval'], now: 1_000_000 })
  const { listeners, routes } = startHost(context)
  const session = id => ({ header: { id } })
  const emit = (id, type, data) => listeners.get('session/event')(session(id), { seq: 2, type, data })
  const states = async () => {
    const { body } = await invoke(routes.get(STATE_ENDPOINT))
    return Object.fromEntries(body.sessions.map(card => [card.sessionId, card.state]))
  }
  for (const id of ['hung', 'busy', 'approval', 'stream']) {
    listeners.get('session/event')(session(id), { seq: 1, type: 'turn/start', data: { turn: 1 } })
  }
  emit('busy', 'tool/call', { callId: 'tool', name: 'bash' })
  emit('approval', 'approval/asked', { id: 'confirm', toolName: 'bash' })
  timers.tick(179_999)
  assert.deepEqual(await states(), { hung: 'THINKING', busy: 'WORKING', approval: 'WAITING', stream: 'THINKING' })
  listeners.get('agent/assistant-stream')({
    agent: { session: session('stream') }, frame: { type: 'chunk', chunk: { type: 'text-delta', text: '继续' } },
  })
  const answer = Promise.withResolvers()
  const waiting = listeners.get('user-questions/request')({
    agent: { session: session('busy') }, questions: [{ id: 'cua-system-input', intent: { kind: 'approval' } }],
  }, () => answer.promise)
  timers.tick(1)
  assert.deepEqual(await states(), { approval: 'WAITING', busy: 'WAITING', stream: 'THINKING' })
  timers.tick(180_000)
  answer.resolve()
  await waiting
  timers.tick(30_000)
  assert.deepEqual(await states(), { approval: 'WAITING', busy: 'WORKING' })
  timers.tick(150_000)
  assert.deepEqual(await states(), { approval: 'WAITING' })
})
