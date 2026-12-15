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

test('气泡增长即时、收窄延迟，固定尺寸和贴边缩放服从可见区域', context => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const deck = { style: {}, offsetHeight: 87, offsetWidth: 157 }
  const front = { style: {} }
  const area = { left: 0, top: 0, right: 800, bottom: 520 }
  const pet = { left: 600, top: 340, width: 180, bottom: 520 }
  const fit = (config = {}, zoom = 1) => layout.fit(deck, front, config, zoom, pet, area)
  const layout = card.createBubbleLayout(globalThis, fit)
  fit()
  assert.equal(deck.style.width, 'max-content')
  assert.equal(deck.style.minWidth, '150px')
  assert.equal(deck.style.left, '611.5px')
  deck.offsetWidth = 440
  fit()
  assert.equal(deck.style.maxWidth, '440px')
  assert.equal(deck.style.left, '348px')
  deck.offsetWidth = 240
  fit()
  context.mock.timers.tick(249)
  assert.equal(deck.style.minWidth, '440px')
  context.mock.timers.tick(1)
  assert.equal(deck.style.minWidth, '150px')
  assert.equal(deck.style.left, '548px')
  fit({ bubbleAutoHeight: false, bubbleFixedHeight: 110, bubbleAutoWidth: false, bubbleFixedWidth: 390 })
  assert.equal(front.style.minHeight, '110px')
  assert.equal(deck.style.width, '390px')
  assert.equal(deck.style.maxWidth, '')
  deck.offsetWidth = 157
  fit()
  assert.equal(deck.style.minWidth, '150px')
  assert.equal(deck.style.left, '611.5px')
  area.right = 400
  pet.left = 110
  deck.offsetWidth = 176
  fit({ bubblePaddingY: 12 }, 2)
  assert.equal(front.style.paddingBlock, '12px')
  assert.equal(front.style.minHeight, '0px')
  assert.equal(deck.style.maxWidth, '176px')
  assert.equal(deck.style.left, '12px')
  pet.top = 0
  pet.bottom = 180
  fit()
  assert.equal(deck.style.top, '196px')
  assert.deepEqual(card.layoutConfig({ bubblePaddingY: NaN, bubbleFixedWidth: null }), card.layoutDefaults)
})
