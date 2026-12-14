import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { cardHeightOf } from './helpers/card-height.mjs'
import { CLIENT_CORE, base, createHarness } from './helpers/client-harness.mjs'

const approval = { sessionId: 'approve', state: 'WAITING', phase: 'approval', message: '等待确认', approval: true }

function working(sessionId, updatedAt) {
  return { sessionId, updatedAt, state: 'WORKING', phase: 'tool-call', message: `${sessionId} 处理中` }
}

function top(harness) {
  const stack = harness.elements.find((node) => node.className.split(' ').includes('rm2-pet-bubbles'))
  return stack.children.find((node) => /\btop\b/.test(node.className))
}

test('审批、计划、提问、完成和错误依次置顶，非审批操作只跳转到对应会话', () => {
  const harness = createHarness('plan')
  const error = { sessionId: 'error', state: 'ERROR', message: '需要处理', attention: true }
  const done = { sessionId: 'done', state: 'SUCCESS', message: '任务完成', completionNotification: true }
  const ask = { sessionId: 'ask', state: 'WAITING', phase: 'ask', ask: true, message: '等待回答' }
  const plan = {
    sessionId: 'plan', state: 'WAITING', phase: 'plan-review', planReview: true,
    message: '计划待审', detail: 'demo · 计划待审 · 修改面板',
  }
  const show = (...sessions) => harness.send({ ...base, sessions })
  const action = (card) => card.children[0].children.find((node) => node.className === 'rm2-pet-bubble-action')
  show(error, done, ask, plan, approval)
  assert.equal(top(harness), harness.card('等待确认'))
  show(error, done, ask, plan)
  const review = harness.card('计划待审')
  assert.match(review.className, /\battention\b/)
  assert.match(review.dataset.rm2Tip, /计划待审：修改面板（就在这儿呢~）/)
  assert.equal(action(review).textContent, '?')
  harness.click(review)
  show(error, done, ask)
  const question = harness.card('等待回答')
  assert.match(question.className, /\battention\b/)
  harness.click(action(question))
  show(error, done)
  harness.click(harness.card('任务完成'))
  const failure = harness.card('需要处理')
  assert.match(failure.className, /\battention\b/)
  assert.equal(action(failure).textContent, '!')
  harness.click(action(failure))
  assert.equal(failure.removed, true, '已查看的错误应立即撤下')
  harness.flushTitleTimers()
  assert.deepEqual(harness.opened, ['plan', 'ask', 'done', 'error'])
  assert.deepEqual(harness.allowClicks, [])
})

test('同级前两名交替刷新时复用顶卡，第三个会话或审批仍可接管', () => {
  const harness = createHarness()
  const refresh = (first, second, third) => {
    harness.send({ ...base, sessions: [working('first', first), working('second', second), working('third', third)] })
    return top(harness)
  }
  const original = refresh(100, 50, 10)
  assert.equal(original, harness.card('first 处理中'))
  assert.equal(refresh(100, 150, 10), original)
  assert.equal(refresh(200, 150, 10), original)
  assert.equal(refresh(200, 300, 10), original)
  const next = refresh(200, 300, 400)
  assert.equal(original.removed, true)
  assert.equal(next, harness.card('third 处理中'))
  assert.equal(refresh(200, 500, 400), next)
  harness.send({ ...base, sessions: [working('third', 600), { ...approval, sessionId: 'second' }] })
  assert.equal(top(harness), harness.card('等待确认'))
  assert.equal(next.removed, true)
})

test('背板只显示数量，提示和跳转目标同步切换，工作区选中后提升对应卡片', () => {
  const harness = createHarness('first', true, { second: { id: 'second', title: '第二个对话' } }, true)
  const first = working('first', 30)
  const second = { ...working('second', 20), project: 'demo' }
  const third = { ...working('third', 10), title: '第三个对话' }
  harness.send({ ...base, sessions: [first, second, third] })
  const stack = top(harness).parentNode
  const board = stack.children.find((node) => node.className.includes('backboard'))
  assert.equal(stack.children.length, 2)
  assert.equal(board.children.find((node) => node.className === 'rm2-pet-bubble-stack-count').textContent, '+2')
  const titles = harness.elements.filter((node) => node.className === 'rm2-pet-bubble-title' && node.textContent)
  assert.deepEqual(titles.map((node) => node.textContent), [first.message])
  const height = cardHeightOf(readFileSync(CLIENT_CORE, 'utf8'))
  const exposed = (height + Number.parseInt(board.style.marginTop, 10)) * 0.75
  assert.ok(Math.abs(exposed - 8) <= 0.5, `75% 缩放下背板露出 ${exposed}px`)
  assert.match(board.dataset.rm2Tip, /demo · 第二个对话/)

  harness.send({ ...base, sessions: [first, third] })
  assert.match(board.dataset.rm2Tip, /demo · 第二个对话/)
  harness.click(board)
  assert.deepEqual(harness.opened, ['second'])
  harness.flushTitleTimers()
  assert.match(board.dataset.rm2Tip, /第三个对话/)
  assert.equal(top(harness), harness.card(first.message))
  harness.click(board)
  assert.deepEqual(harness.opened, ['second', 'third'])
  assert.equal(top(harness), harness.card(third.message))
  harness.send({ ...base, sessions: [third] })
  assert.equal(board.removed, true)
  assert.equal(stack.children.length, 1)
})
