import assert from 'node:assert/strict'
import { test } from 'node:test'
import tip from '../src/pet-tip.cjs'

test('背板候选连续变化时，跳转目标和提示只在最后一次稳定后一起切换', context => {
  const { timers } = context.mock
  timers.enable({ apis: ['setTimeout'] })
  const commits = []
  const board = tip.createBackboardStabilizer((target, text) => commits.push([target, text]), 400)
  board.update('first', '当前会话')
  board.update('second', '过时提示')
  board.update('first', '当前会话')
  timers.tick(400)
  board.update('second', '过时提示')
  timers.tick(300)
  const next = tip.backboardTipText('工作区', '新会话')
  board.update('third', next)
  timers.tick(399)
  assert.deepEqual([board.target(), board.tip()], ['first', '当前会话'])
  timers.tick(1)
  assert.deepEqual(commits, [['first', '当前会话'], ['third', '去看看 工作区 · 新会话 吧，共犯~']])
  board.update('second', '过时提示')
  board.update('', '')
  timers.tick(400)
  assert.deepEqual([board.target(), board.tip()], ['', ''])
})

test('鼠标从翻页圆点移回卡片时恢复长审批提示，贴边换行且离开后收起', () => {
  const box = { left: 1150, top: 8, right: 1270, bottom: 70 }
  const card = {
    dataset: { rm2Tip: '审批请求'.repeat(20) }, contains: node => node === card,
    getBoundingClientRect: () => box,
  }
  const dots = { parentNode: card }
  const dot = { dataset: {}, title: '翻页', getBoundingClientRect: () => box }
  const overlay = {
    style: {}, offsetHeight: 80,
    get offsetWidth() { return Math.min(this.textContent.length * 12, parseFloat(this.style.maxWidth) || Infinity) },
  }
  const show = anchor => {
    overlay.textContent = anchor.dataset.rm2Tip
    overlay.hidden = !tip.layoutPetTip(overlay, anchor, 0, 0, 1280, 800)
  }
  const leave = relatedTarget => tip.onDotLeave({ relatedTarget }, dot, dots, show, () => { overlay.hidden = true })
  tip.applyDotTip(dot, 0, dot, show)
  leave(dots)
  assert.equal(dot.title, '')
  assert.equal(overlay.hidden, false)
  assert.equal(overlay.textContent, '点一下看看余额？')
  assert.equal(overlay.style.whiteSpace, 'nowrap')
  leave(card)
  assert.equal(overlay.textContent, card.dataset.rm2Tip)
  assert.equal(overlay.style.whiteSpace, 'pre-wrap')
  assert.equal(overlay.style.wordBreak, 'break-all')
  assert.equal(parseFloat(overlay.style.left) + overlay.offsetWidth, 1280 - 24)
  assert.ok(parseFloat(overlay.style.top) >= box.bottom)
  leave(null)
  assert.equal(overlay.hidden, true)
  card.isConnected = false
  show(card)
  assert.equal(overlay.hidden, true)
})

test('气泡从跟随切到固定大小后独立缩放，无效设置回到基准大小', () => {
  const config = { scale: 1.5, bubbleScaleRatio: 0.8, bubbleFixedSize: 0.9 }
  assert.equal(tip.bubbleZoomOf(config), 1.2)
  config.bubbleScaleSync = false
  assert.equal(tip.bubbleZoomOf(config), 0.9)
  assert.equal(tip.bubbleZoomOf({ ...config, bubbleFixedSize: 99 }), 3)
  assert.equal(tip.bubbleZoomOf({ ...config, bubbleFixedSize: NaN }), 1)
})
