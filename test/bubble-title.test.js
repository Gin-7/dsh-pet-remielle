/**
 * 共享气泡卡呈现层（网页端与桌面端同一份实现，见 src/bubble-title.cjs）。
 *
 * 这层文案以前在 client.core.js 与 pet-view.html 各写一份，审查时发现的
 * 「计划待审」提示重复项目名就是两份实现漂移的结果。这里直接对纯函数断言，
 * 不用整套 DOM stub 也能钉住文案与类名。
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(import.meta.url)
const card = require('../src/bubble-title.cjs')

test('plan summary is taken after the marker, never the project prefix', () => {
  assert.equal(card.planSummaryOf('· dsh-pet-remielle · 计划待审 · 推理面板改材质'), '推理面板改材质')
  assert.equal(card.planSummaryOf('· 计划待审 · 推理面板改材质'), '推理面板改材质')
  assert.equal(card.planSummaryOf('· dsh-pet-remielle · 执行阶段'), '')
  assert.equal(card.planSummaryOf(''), '')
})

test('card tip copy picks one branch per state', () => {
  assert.equal(card.tipTextOf({ planReview: true, planSummary: '推理面板改材质' }), '计划待审：推理面板改材质，点一下跳过去瞧瞧吧~')
  assert.equal(card.tipTextOf({ planReview: true }), '计划待审，点一下跳过去瞧瞧吧~')
  assert.equal(card.tipTextOf({ approval: true, detailShown: '· workspace · rm -rf /' }), '· workspace · rm -rf /')
  assert.equal(card.tipTextOf({ ask: true, askSummary: '要继续吗？' }), '问答游戏：「要继续吗？」，点一下跳过去瞧瞧吧~')
  assert.equal(card.tipTextOf({ ask: true }), '有场问答游戏等你呢，点一下跳过去瞧瞧吧~')
  assert.equal(card.tipTextOf({ current: true }), '就在这儿呢，不用乱找啦~')
  assert.equal(card.tipTextOf({ current: true, ask: true, askSummary: '还要继续吗？' }), '问答游戏：「还要继续吗？」（就在这儿呢~）')
  assert.equal(card.tipTextOf({ completed: true }), '这一幕落幕啦~ 点一下验收成果吧，共犯')
  assert.equal(card.tipTextOf({ attention: true }), '轮到你出场啦，共犯~ 点一下跳过去处理')
  assert.equal(card.tipTextOf({}), '点一下跳过去看热闹吧~')
  // 待机占位卡不落到「点击跳转」兜底文案里
  assert.equal(card.tipTextOf({ idlePlaceholder: true, attention: true }), '')
})

test('card class list and row width stay inside the deck limits', () => {
  assert.equal(card.classNameOf({ completed: true }, 0), 'rm2-pet-bubble top completed')
  assert.equal(card.classNameOf({ planReview: true, summaryCount: 2 }, 1), 'rm2-pet-bubble summary-backboard')
  assert.equal(card.bubbleRowWidth(10), 277, '窄文案回落到最小宽度')
  assert.equal(card.bubbleRowWidth(3000), 440, '超宽文案收敛到上限')
})

// 测量节点在 body 还不存在时被创建过之后，body 出现时必须补挂载。
// 否则元素被缓存住、offsetWidth 恒为 0，所有卡片宽度静默塌到 BUBBLE_MIN_W。
test('the measure node attaches once the body exists, and only once', () => {
  const appended = []
  const body = {
    appendChild(node) {
      appended.push(node)
      node.parentNode = body
      return node
    },
  }
  const withBody = globalThis.document
  let current = null
  globalThis.document = {
    get body() { return current },
    createElement: () => ({ style: {}, parentNode: null }),
  }
  try {
    current = null
    assert.equal(card.ensureMeasureEl().parentNode, null, 'body 缺失时不挂载，也不抛错')

    current = body
    const el = card.ensureMeasureEl()
    assert.equal(el.parentNode, body, 'body 出现后必须补挂载，否则 offsetWidth 恒为 0')

    card.ensureMeasureEl()
    card.ensureMeasureEl()
    assert.equal(appended.length, 1, `重复挂载会累积游离节点（实际 ${appended.length} 次）`)
  } finally {
    globalThis.document = withBody
  }
})

// 空闲收起与气泡宽度：两端共用的纯口径（此前是 client.core.js / pet-view.html
// 各写一份，魔法数重复且已出现过用量页宽度分叉）。
test('idle seconds normalize to permanent (0 or 120) with a 5–115 range', () => {
  assert.equal(card.normalizeIdleSec(0), 0, '0 = 常驻')
  assert.equal(card.normalizeIdleSec(120), 0, '120 = 常驻（旧 schema 边界值）')
  assert.equal(card.normalizeIdleSec(30), 30)
  assert.equal(card.normalizeIdleSec(3), 5, '低于下限归 5')
  assert.equal(card.normalizeIdleSec(999), 60, '越界回落默认 60')
  assert.equal(card.normalizeIdleSec(undefined), 60)
  assert.equal(card.idleMsOf(0), 0)
  assert.equal(card.idleMsOf(30), 30000)
})

test('available width folds the viewport by bubble zoom with a floor', () => {
  assert.equal(card.availableWidthFor(1280, 1), 1256)
  assert.equal(card.availableWidthFor(400, 2), 176)
  assert.equal(card.availableWidthFor(400, 100), 150)
  assert.equal(card.availableWidthFor(0, 0), 1256)
})

test('bubbleNeedsEye covers working and attention states', () => {
  assert.equal(card.bubbleNeedsEye(null), false)
  assert.equal(card.bubbleNeedsEye({ state: 'IDLE', sessions: [] }), false)
  assert.equal(card.bubbleNeedsEye({ state: 'WORKING' }), true)
  assert.equal(card.bubbleNeedsEye({ state: 'IDLE', sessions: [{ approval: true }] }), true)
  assert.equal(card.bubbleNeedsEye({ state: 'IDLE', sessions: [{ completed: true }] }), true)
  assert.equal(card.bubbleNeedsEye({ state: 'IDLE', sessions: [{}] }), false)
})
