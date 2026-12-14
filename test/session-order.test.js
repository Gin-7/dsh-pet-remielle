import assert from 'node:assert/strict'
import { test } from 'node:test'
import sessionOrder from '../src/session-order.cjs'

const { orderSessions, compareSessions } = sessionOrder

test('DSH snapshots rank pending actions before attention, current session, state and recency', () => {
  const sessions = [
    { sessionId: 'idle', state: 'IDLE', updatedAt: 900 },
    { sessionId: 'old', state: 'WORKING', updatedAt: 10, approval: 1, completionNotification: 'yes' },
    { sessionId: 'recent', state: 'WORKING', updatedAt: 20 },
    { sessionId: 'current', state: 'IDLE' },
    { sessionId: 'attention', state: 'THINKING', attention: true },
    { sessionId: 'error', state: 'ERROR' },
    { sessionId: 'waiting', state: 'WAITING' },
    { sessionId: 'done', state: 'SUCCESS', completionNotification: true },
    { sessionId: 'ask', state: 'WAITING', ask: true },
    { sessionId: 'plan', state: 'WAITING', planReview: true },
    { sessionId: 'approval', state: 'WAITING', approval: true },
  ]
  const ranked = sessions.toSorted((left, right) => compareSessions(left, right, 'current'))
  assert.deepEqual(ranked.map((entry) => entry.sessionId), [
    'approval', 'plan', 'ask', 'done', 'waiting', 'error', 'attention', 'current', 'recent', 'old', 'idle',
  ])
})

test('the deck stabilizes the same two targets across pulse expiry but yields to a new leader or approval', (context) => {
  orderSessions([], null)
  context.after(() => orderSessions([], null))
  const deck = (...cards) => orderSessions(cards, null).map((card) => card.sessionId)
  const completed = (sessionId, updatedAt) => ({ sessionId, updatedAt, state: 'SUCCESS', completionNotification: true })
  const pulse = completed('chat', 2)
  const leader = completed('build', 3)
  const third = completed('docs', 1)
  assert.deepEqual(deck(pulse, leader, third), ['build', 'chat', 'docs'])

  const reminder = { ...completed('completion:chat', 4), targetSessionId: 'chat' }
  assert.ok(compareSessions(reminder, leader, null) < 0)
  assert.deepEqual(deck(reminder, leader, third), ['build', 'completion:chat', 'docs'])

  const newest = completed('docs', 5)
  assert.deepEqual(deck(reminder, leader, newest), ['docs', 'completion:chat', 'build'])
  const approval = { sessionId: 'chat', state: 'WAITING', approval: true }
  assert.deepEqual(deck(approval, leader, newest), ['chat', 'docs', 'build'])
})
