import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  PetMessageKind,
  PetState,
  createMessage,
  encodeMessage,
  stateMood,
} from '../src/protocol.js'

test('a state update and its completion pulse round-trip as separate protocol v1 lines', () => {
  const message = '第一行\n第二行'
  const state = createMessage(PetMessageKind.STATE, {
    sessionId: 'chat', state: PetState.WORKING, mood: stateMood[PetState.WORKING], message,
  })
  const pulse = createMessage(PetMessageKind.PULSE, {
    sessionId: 'chat', state: PetState.SUCCESS, mood: stateMood[PetState.SUCCESS], ttlMs: 5000,
  })
  const wire = encodeMessage(state) + encodeMessage(pulse)
  const [stateLine, pulseLine, ...tail] = wire.split('\n')
  assert.deepEqual(tail, [''])
  const update = JSON.parse(stateLine)
  assert.ok(Number.isFinite(update.timestamp))
  assert.partialDeepStrictEqual(update, {
    protocolVersion: 1, kind: 'state', sessionId: 'chat', state: 'WORKING', mood: '02', message,
  })
  assert.partialDeepStrictEqual(JSON.parse(pulseLine), {
    protocolVersion: 1, kind: 'pulse', sessionId: 'chat', state: 'SUCCESS', mood: '03', ttlMs: 5000,
  })
})

test('invalid kinds, versions and states cannot enter the message stream', () => {
  const valid = { protocolVersion: 1, kind: 'state', state: 'IDLE' }
  assert.throws(() => createMessage('unknown'), /Unknown pet message kind/)
  assert.throws(() => encodeMessage({ ...valid, kind: 'unknown' }), /Unknown pet message kind/)
  assert.throws(() => encodeMessage({ ...valid, protocolVersion: 999 }), /Unsupported protocol version/)
  assert.throws(() => encodeMessage({ ...valid, state: 'unknown' }), /Unknown pet state/)
  assert.throws(() => encodeMessage({ protocolVersion: 1, kind: 'pulse' }), /Unknown pet state/)
})
