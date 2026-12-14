import assert from 'node:assert/strict'
import { test } from 'node:test'
import card from '../src/bubble-title.cjs'

test('tips describe the pending action without duplicating the project or implying approval', () => {
  const planSummary = card.planSummaryOf('· 工作区 · 计划待审 · 调整面板')
  assert.equal(planSummary, '调整面板')
  assert.match(card.tipTextOf({ planReview: true, planSummary }), /^计划待审：调整面板，/)
  assert.equal(card.tipTextOf({ approval: true, ask: true, detailShown: '执行检查' }), '执行检查')
  assert.match(card.tipTextOf({ current: true, ask: true, askSummary: '继续吗？' }), /继续吗？.*就在这/)
  assert.equal(card.tipTextOf({ idlePlaceholder: true, attention: true }), '')
  assert.doesNotMatch(card.tipTextOf({ current: true }), /跳转|跳过去/)
  assert.match(card.tipTextOf({ attention: true }), /处理/)
  assert.match(card.tipTextOf({}), /跳过去/)
})

test('rapid title changes trigger one layout with the latest text at the throttle boundary', (context) => {
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10_000 })
  const previous = globalThis.window
  context.after(() => { globalThis.window = previous })
  globalThis.window = { setTimeout, clearTimeout }
  const bubble = { title: { textContent: '' } }
  const layouts = []
  function update(message) {
    card.applyBubbleTitle(bubble, { state: 'WORKING', mood: '02', message }, () => layouts.push(bubble.title.textContent))
  }
  update('开始')
  context.mock.timers.tick(100)
  update('处理中')
  update('最新进度')
  assert.equal(bubble.title.textContent, '开始')
  assert.deepEqual(layouts, [])
  context.mock.timers.tick(card.BUBBLE_TITLE_MS - 100)
  assert.deepEqual(layouts, ['最新进度'])
  update('已撤回的进度')
  update('最新进度')
  context.mock.timers.tick(card.BUBBLE_TITLE_MS)
  assert.equal(bubble.title.textContent, '最新进度')
  assert.deepEqual(layouts, ['最新进度'])
})

test('measurement recovers after a late document body and respects zoomed viewport limits', (context) => {
  const previous = globalThis.document
  context.after(() => { globalThis.document = previous })
  globalThis.document = { createElement: () => ({ style: {}, parentNode: null }) }
  const node = card.ensureMeasureEl()
  assert.equal(node.parentNode, null)
  const body = { appendChild: context.mock.fn(element => { element.parentNode = body }) }
  document.body = body
  assert.equal(card.ensureMeasureEl(), node)
  assert.equal(card.ensureMeasureEl().parentNode, body)
  assert.equal(body.appendChild.mock.callCount(), 1)
  assert.equal(card.bubbleRowWidth(10), 277)
  assert.equal(card.bubbleRowWidth(3000), 440)
  assert.equal(card.bubbleRowWidth(3000, card.availableWidthFor(400, 2)), 176)
})
