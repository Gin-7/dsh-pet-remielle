import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSettingsScope, STATE_ENDPOINT } from '../src/index.js'
import { PKG, checkHandler, getUpdateProgress, setSelfUpdateHooks, updateHandler } from '../src/self-update.js'
import { invoke, startHost } from './helpers/host.mjs'

test('settings changes listen to the global loader notification on 0.3.0', () => {
  let watched = false
  const ctx = {
    get: () => ({ describe() {} }),
    on(name, callback, options) {
      assert.equal(name, 'loader/volatile-update')
      assert.equal(options.global, true)
      callback()
      return () => {}
    },
  }
  createSettingsScope(ctx, { desktopMode: true }).watch((value) => { watched = value.desktopMode })
  assert.equal(watched, true)
})

test('0.3.0 assistant stream and reading records follow the current turn until disposal', async (context) => {
  const sessionId = 'streaming-030'
  const session = { header: { id: sessionId } }
  let stream, signal
  const { listeners, routes, close } = startHost(context, {
    sessionStatus: { follow(abort) {
      signal = abort
      return new ReadableStream({ start(controller) {
        stream = controller
        signal.addEventListener('abort', () => controller.close())
      } })
    } },
    sessionPersistence: { stat: async id => id === sessionId ? session : undefined },
  })
  const cards = async frame => {
    stream.enqueue(frame)
    await new Promise(resolve => setImmediate(resolve))
    return (await invoke(routes.get(STATE_ENDPOINT))).body.sessions
  }
  const checkPhase = async (type, phase) => {
    listeners.get('agent/assistant-stream')({ agent: { session }, frame: { type: 'chunk', revision: 2, chunk: { type, text: '内容' } } })
    const { body } = await invoke(routes.get(STATE_ENDPOINT))
    assert.equal(body.sessions[0].phase, phase, type)
  }
  const emit = listeners.get('session/event')
  emit(session, { seq: 1, type: 'turn/start', data: { turn: 1 } })
  await checkPhase('reasoning-delta', 'think')
  await checkPhase('text-delta', 'streaming')
  await checkPhase('tool-call-delta', 'tool-call')
  emit(session, { seq: 2, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await checkPhase('text-delta', 'turn-end')
  emit(session, { seq: 3, type: 'turn/start', data: { turn: 2 } })
  emit(session, { seq: 4, type: 'turn/end', data: { turn: 2, reason: { kind: 'aborted' } } })
  const state = { sessionId, completedTurn: 2, readTurn: 1, manualUnread: false, failed: false }
  const reminders = await cards({ type: 'baseline', items: [state, { ...state, sessionId: 'missing' }] })
  assert.deepEqual(reminders.map(card => card.phase), ['unread'])
  const change = patch => cards({ type: 'changed', state: { ...state, ...patch } })
  assert.deepEqual(await change({ completedTurn: 1 }), reminders)
  assert.deepEqual(await change({ readTurn: 2 }), [])
  assert.equal((await change({ readTurn: 2, manualUnread: true, failed: true }))[0].state, 'ERROR')
  assert.deepEqual(await cards({ type: 'baseline', items: [] }), [])
  close()
  assert.equal(signal.aborted, true)
  assert.equal(listeners.has('agent/assistant-stream'), false)
})

test('official updates select a compatible version, stop the pet and report rollback on failure', async (context) => {
  context.after(() => setSelfUpdateHooks({ manager: null, resolveInstall: null, run: null, stopDesktopWindow: null, onUpdateFinished: null }))
  const calls = []
  const outcomes = []
  const list = {
    status: 'listed', installed: '0.4.8', registry: 'https://registry.npmjs.org',
    versions: [
      { version: '0.8.0', bundle: false }, { version: '0.7.0', bundle: true, deprecated: true },
      { version: '0.6.0', bundle: true, incompatible: {} }, { version: '0.5.0', bundle: true, prerelease: false },
    ],
  }
  let answer = { from: '0.4.8', to: '0.5.0', result: { application: 'restart-required' } }
  setSelfUpdateHooks({
    resolveInstall: () => ({ mode: 'registry', version: '0.4.8' }),
    run: () => assert.fail('official updates must not execute the legacy updater'),
    stopDesktopWindow: () => { calls.push('stop') },
    onUpdateFinished(outcome) { outcomes.push([outcome, getUpdateProgress().running]) },
    manager: {
      listVersions(name, options) { assert.equal(name, PKG); assert.deepEqual(options, {}); return list },
      updateBundle(...args) { calls.push(args); return answer },
    },
  })
  const check = await invoke(checkHandler)
  assert.equal(check.body.latest, '0.5.0')
  const result = await invoke(updateHandler, 'POST', { version: '0.5.0' })
  const requestId = getUpdateProgress().requestId
  assert.ok(requestId)
  assert.deepEqual(calls, ['stop', [PKG, '0.5.0', { registry: list.registry, requestId }]])
  assert.equal(result.body.application, 'restart-required')
  assert.equal(result.status, 200)
  calls.length = 0
  assert.equal((await invoke(updateHandler, 'POST', { version: '0.6.0' })).status, 500)
  assert.deepEqual(calls, [])

  answer = { result: { application: 'failed', error: { code: 'unexpected-package' } }, restore: { application: 'applied' } }
  const failed = await invoke(updateHandler, 'POST')
  assert.equal(failed.status, 500)
  assert.equal(failed.body.restore, 'applied')
  assert.match(failed.body.output, /^已恢复原版本。\nunexpected-package/)
  calls.length = 0
  list.status = 'unavailable'
  list.reason = 'registry unavailable'
  assert.equal((await invoke(checkHandler)).body.error, list.reason)
  assert.equal((await invoke(updateHandler, 'POST')).status, 500)
  assert.deepEqual(calls, [])
  assert.deepEqual(outcomes, [['restart-required', false], ['unchanged', false], ['applied', false], ['unchanged', false]])
})
