import assert from 'node:assert/strict'
import { test } from 'node:test'
import { STATE_ENDPOINT } from '../src/index.js'
import order from '../src/session-order.cjs'
import { invoke, startHost } from './helpers/host.mjs'

test('the host retires stalled turns but spares active streams, approvals and Computer Use notices', async (context) => {
  const { timers } = context.mock
  timers.enable({ apis: ['Date', 'setInterval'], now: 1_000_000 })
  const { listeners, routes } = startHost(context)
  const session = id => ({ header: { id } })
  const emit = (id, type, data) => listeners.get('session/event')(session(id), { seq: 2, type, data })
  const cards = async () => (await invoke(routes.get(STATE_ENDPOINT))).body.sessions
  const states = async () => Object.fromEntries((await cards()).map(card => [card.sessionId, card.state]))
  for (const id of ['hung', 'busy', 'approval', 'stream']) {
    listeners.get('session/event')(session(id), { seq: 1, type: 'turn/start', data: { turn: 1 } })
  }
  emit('busy', 'tool/call', { callId: 'tool', name: 'cua' })
  emit('approval', 'approval/asked', { id: 'confirm', toolName: 'bash' })
  timers.tick(179_999)
  assert.deepEqual(await states(), { hung: 'THINKING', busy: 'WORKING', approval: 'WAITING', stream: 'THINKING' })
  listeners.get('agent/assistant-stream')({
    agent: { session: session('stream') }, frame: { type: 'chunk', chunk: { type: 'text-delta', text: '继续' } },
  })
  const ask = listeners.get('user-questions/request')
  const agent = { session: session('busy') }
  const notice = {
    id: 'cua-first-use', question: 'New feature: computer use', options: [{ label: 'Got it' }],
    detail: 'DeepSeek Harness can now operate desktop apps for you. '
      + 'You will be asked to approve any app before the agent accesses it, actions run in the background whenever possible without taking over your mouse or keyboard unless you allow it, and pressing Stop in the conversation stops all operations. '
      + 'In Plugins → Computer use, you can turn this feature on or off and configure app permissions and preferences.',
  }
  const busy = async () => (await cards()).find(card => card.sessionId === 'busy')
  for (const detail of [undefined, notice.detail + ' extra']) {
    await ask({ agent, questions: [{ ...notice, detail }] }, async () => {
      assert.equal((await busy()).state, 'WORKING', '同名普通提问不能冒充首次引导')
    })
  }
  const timeout = new AbortController()
  await ask({ agent, questions: [notice], signal: timeout.signal }, async () => {
    const card = await busy()
    assert.match(card.message, /首次/)
    assert.equal(order.requestSessionOf(card), 'busy')
    assert.equal(card.approvalId, undefined)
    assert.ok(!card.approval)
    timers.tick(1)
    assert.deepEqual(await states(), { approval: 'WAITING', busy: 'WAITING', stream: 'THINKING' })
    timers.tick(180_000)
    assert.equal((await busy()).state, 'WAITING')
    timeout.abort(new Error('ASK_TIMED_OUT'))
    assert.equal((await busy()).state, 'WORKING')
  })
  await ask({ agent, questions: [{ id: 'cua-system-input', intent: { kind: 'approval' } }] }, async () => {
    timers.tick(180_000)
    assert.equal((await busy()).state, 'WAITING')
  })
  timers.tick(30_000)
  assert.deepEqual(await states(), { approval: 'WAITING', busy: 'WORKING' })
  timers.tick(150_000)
  assert.deepEqual(await states(), { approval: 'WAITING' })
})
