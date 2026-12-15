import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { CLIENT_CORE, base, createHarness } from './helpers/client-harness.mjs'

const working = { sessionId: 'task', state: 'WORKING', phase: 'tool-call', mood: '02', message: '正在检索' }

test('同贴纸的流式标题延迟更新，切换状态立即显示，审批标题按自身宽度截断', () => {
  const harness = createHarness()
  const show = (entry) => harness.send({ ...base, sessions: [entry] })
  const thinking = { sessionId: 'task', state: 'THINKING', phase: 'think', mood: '04' }
  show({ ...thinking, message: '整理思路' })
  const card = harness.card('整理思路')
  const title = card.children[0].children.find((node) => node.className === 'rm2-pet-bubble-title')
  show({ ...thinking, message: '分析问题' })
  assert.equal(title.textContent, '整理思路')
  harness.flushTitleTimers()
  assert.equal(title.textContent, '分析问题')
  show({ ...thinking, message: '准备检索' })
  show(working)
  assert.equal(title.textContent, working.message)
  harness.flushTitleTimers()
  assert.equal(title.textContent, working.message, '已过期的标题不能覆盖工具状态')

  const detail = '读取工作区文件并执行安装'.repeat(4)
  const approval = { sessionId: 'task', state: 'WAITING', phase: 'approval', approval: true, approvalId: 'one', mood: '05' }
  show({ ...approval, message: '等待确认', detail: `  • ${detail}` })
  assert.equal(title.textContent, '等待确认')
  assert.equal(card.parentNode.style.width, 'max-content')
  assert.equal(card.parentNode.style.maxWidth, '440px')
  assert.equal(card.dataset.rm2Tip, `· ${detail}`)
  assert.equal(card.title, '')
  show({ ...approval, message: detail, detail: '审批阶段' })
  assert.equal(card.parentNode.style.maxWidth, '440px')
  assert.equal(title.textContent, detail)
  assert.equal(card.children[0].children.at(-1).textContent, '✓')
})

test('悬停提示刷新时不续期，失焦、外部点击、漏发移出事件或卡片撤下都能收起', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const harness = createHarness()
  context.after(harness.dispose)
  const snapshot = { ...base, sessions: [working] }
  harness.send(snapshot)
  const card = harness.card(working.message)
  card.getBoundingClientRect = () => ({ left: 1100, top: 8, width: 180, height: 68, right: 1280, bottom: 76 })
  card.matches = () => true
  const hover = () => {
    card.listeners.get('mouseenter')[0]()
    const tip = harness.elements.find((node) => node.className === 'rm2-pet-tip')
    assert.equal(tip.style.display, 'block')
    return tip
  }
  const tip = hover()
  assert.match(readFileSync(CLIENT_CORE, 'utf8'), /body\[data-ds-dark-theme\] \.rm2-pet-tip/)
  assert.equal(tip.textContent, '点一下跳过去看热闹吧~')
  assert.equal(tip.style.whiteSpace, 'nowrap')
  const left = Number.parseFloat(tip.style.left)
  assert.ok(left >= 0 && left + tip.offsetWidth <= harness.window.innerWidth)
  context.mock.timers.tick(19000)
  harness.send(snapshot)
  assert.equal(tip.style.display, 'block')
  context.mock.timers.tick(1000)
  assert.equal(tip.style.display, 'none', '快照刷新不应延长 20 秒超时')

  hover()
  card.matches = () => false
  harness.send(snapshot)
  assert.equal(tip.style.display, 'none')

  card.matches = () => true
  hover()
  harness.dispatchWindowEvent('blur')
  assert.equal(tip.style.display, 'none')
  hover()
  harness.dispatchDocumentEvent('pointerdown')
  assert.equal(tip.style.display, 'none')
  hover()
  harness.send(base)
  assert.equal(card.removed, true)
  assert.equal(tip.style.display, 'none')
})

test('状态和余额气泡拦截桌宠手势，滚轮和圆点翻页时提示跟随当前页', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const harness = createHarness()
  context.after(harness.dispose)
  harness.send({ ...base, showBubble: true, showBubbleStatus: true, showBubbleUsage: true, sessions: [working] })
  const card = harness.card(working.message)
  const balance = harness.elements.find((node) => node.className === 'rm2-pet-bubble top')
  const dot = harness.elements.find((node) => node.className === 'rm2-bubble-dot')
  assert.equal(balance.title, '')
  assert.equal(dot.title, '')
  dot.listeners.get('mouseenter')[0]({ stopPropagation() {} })
  const tip = harness.elements.find((node) => node.className === 'rm2-pet-tip')
  assert.equal(tip.textContent, '点一下看看余额？')
  dot.listeners.get('mouseleave')[0]({ relatedTarget: card })
  assert.equal(tip.textContent, card.dataset.rm2Tip)
  dot.listeners.get('mouseleave')[0]({})
  assert.equal(tip.style.display, 'none')

  for (const area of [card.parentNode, balance]) {
    assert.equal(area.style.pointerEvents, 'auto')
    for (const type of ['pointerdown', 'mousedown', 'click', 'dblclick', 'wheel']) {
      let stopped = false
      let prevented = false
      area.listeners.get(type).at(-1)({
        stopPropagation() { stopped = true },
        preventDefault() { prevented = true },
      })
      assert.ok(stopped, `${area.className} 未拦截 ${type}`)
      if (type === 'wheel') assert.ok(prevented)
    }
    assert.equal(dot.dataset.rm2Tip, area === balance ? '点一下看看余额？' : '点一下切回状态哦~')
  }
  harness.click(dot)
  assert.equal(dot.dataset.rm2Tip, '点一下切回状态哦~')
  assert.equal(harness.fetches.some(({ url }) => url.endsWith('/config')), false)
})
