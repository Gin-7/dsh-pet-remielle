import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { statusCopyLibrary } from '../src/status-copy.js'
import { CLIENT_CORE, base, createHarness } from './helpers/client-harness.mjs'

const completed = {
  sessionId: 'completion:done', targetSessionId: 'done', state: 'SUCCESS',
  message: '任务已完成', completed: true, completionNotification: true,
}

function acknowledgements(harness) {
  return harness.fetches.filter(({ url }) => url.endsWith('/completion/ack'))
    .map(({ options }) => JSON.parse(options.body).sessionId)
}

function visibleDeck(harness) {
  const stack = harness.elements.find((node) => node.className.split(' ').includes('rm2-pet-bubbles'))
  const card = stack.children.find((node) => /\btop\b/.test(node.className))
  const title = card.children[0].children.find((node) => node.className === 'rm2-pet-bubble-title')
  const board = stack.children.find((node) => node.className.includes('backboard'))
  const count = board?.children.find((node) => node.className === 'rm2-pet-bubble-stack-count')
  return { card, title: title.textContent, count: count?.textContent }
}

test('完成卡等工作区选中目标才确认，已读后只保留未过期的成功提示', () => {
  const harness = createHarness(null, false, [], true)
  const notification = { ...base, sessions: [completed] }
  harness.send(notification)
  const card = harness.card(completed.message)
  assert.match(card.className, /\bcompleted\b/)
  assert.deepEqual(acknowledgements(harness), [], '当前会话未知时不能猜测')
  harness.click(card)
  assert.deepEqual(harness.opened, ['done'])
  harness.select('elsewhere')
  harness.flushTitleTimers()
  assert.deepEqual(acknowledgements(harness), [], '导航发起不等于已选中')
  harness.select('done')
  assert.equal(card.removed, true)
  harness.send({ ...base, sessions: [{ ...completed, pulseUntil: Date.now() + 5000 }] })
  const pulse = visibleDeck(harness)
  assert.equal(pulse.title, completed.message)
  assert.doesNotMatch(pulse.card.className, /\bcompleted\b/)
  harness.send(notification)
  assert.equal(pulse.card.removed, true)
  assert.deepEqual(acknowledgements(harness), ['done'], '重复快照不得重复发送未完成的确认')
})

test('自动已读和换窗关页要求前台对话可见，兼容全局面板、桌面模式和无 layout 的旧宿主', async () => {
  const harness = createHarness('done', true, [], true)
  harness.setPanelActive(true)
  harness.send({ ...base, sessions: [completed] })
  const reminder = harness.card(completed.message)
  assert.deepEqual(acknowledgements(harness), [], '全局面板遮住了保留的对话')
  harness.setPanelActive(false)
  assert.equal(reminder.removed, true)
  assert.deepEqual(acknowledgements(harness), ['done'])

  const legacy = createHarness('done', true, [], false, false)
  legacy.setVisibility('hidden')
  legacy.send({ ...base, sessions: [completed] })
  legacy.card(completed.message)
  legacy.send({ ...base, desktopActive: true, sessions: [completed] })
  assert.deepEqual(acknowledgements(legacy), [], '桌面宠物在场不能代替隐藏标签页确认')
  legacy.setFocus(false)
  legacy.setVisibility('visible')
  legacy.send({ ...base, desktopActive: true, sessions: [completed] })
  assert.deepEqual(acknowledgements(legacy), [], '可见但失焦仍未读')
  legacy.setFocus(true)
  assert.deepEqual(acknowledgements(legacy), ['done'])
  legacy.send({ kind: 'session-action', sessionId: 'next', completed: true, approve: false })
  assert.deepEqual(legacy.opened, ['next'])
  assert.deepEqual(acknowledgements(legacy), ['done', 'next'])
  assert.deepEqual(legacy.allowClicks, [])
  await checkWindowHandoff()
})

async function checkWindowHandoff() {
  const navigation = { kind: 'session-action', sessionId: 'work', focusId: '1234567890abcdef' }
  const snapshot = { ...base, sessions: [{ sessionId: 'work', state: 'WAITING', approval: true }] }
  const source = createHarness()
  const page = source.window.document
  source.send(snapshot)
  source.send(navigation)
  assert.equal(page.title, 'DSH [DSH-1234567890abcdef]')
  page.title = '新的会话'
  page.querySelector('title').update()
  source.setFocus(true)
  assert.equal(page.title, '新的会话')
  source.send(navigation)
  source.flushTitleTimers()
  assert.equal(page.title, '新的会话')
  assert.equal(page.querySelector('title').update, null)

  const peers = new Set()
  class Channel {
    constructor(name) { this.name = name; peers.add(this) }
    postMessage(data) {
      for (const peer of peers) if (peer !== this && peer.name === this.name) peer.onmessage?.({ data })
    }
    close() { peers.delete(this) }
  }
  let closed = 0
  function hidePage(client, agent) {
    client.navigator.userAgent = agent
    client.window.BroadcastChannel = Channel
    client.window.history = { length: 1 }
    client.window.close = () => { closed++ }
    client.setFocus(false)
    client.setVisibility('hidden')
    client.send(snapshot)
    client.send(navigation)
  }
  function openWindow(focused) {
    const target = createHarness()
    target.window.BroadcastChannel = Channel
    target.window.location = { hash: '#rm2-window-' + navigation.focusId, pathname: '/', search: '' }
    target.window.history = { replaceState() {} }
    const frame = target.window.document.querySelector('[data-conversation-session]')
    frame.getClientRects = () => [{}]
    frame.closest = () => null
    target.setFocus(focused)
    target.send(snapshot)
    return target
  }
  hidePage(source, 'Chrome/151')
  const target = openWindow(false)
  assert.equal(target.window.document.title, 'DSH [DSH-new-1234567890abcdef]')
  assert.deepEqual(target.opened, [])
  assert.equal(closed, 0)
  target.setFocus(true)
  assert.equal(closed, 0, '网页报告焦点后仍需等待 Windows 前台确认')
  assert.deepEqual(JSON.parse(target.fetches.find(entry => entry.url.endsWith('/session/window')).options.body),
    { focusId: navigation.focusId, verify: true })
  await setImmediate()
  assert.equal(target.window.document.title, 'DSH')
  assert.deepEqual(target.opened, ['work'])
  assert.equal(closed, 1)
  assert.equal(peers.size, 0)
  source.send(navigation)
  const interrupted = openWindow(true)
  interrupted.setFocus(false)
  await setImmediate()
  assert.equal(closed, 1, '前台复核期间切走要保留旧页')
  assert.equal(interrupted.window.document.title, 'DSH')
  source.setVisibility('visible')
  assert.equal(peers.size, 0)
  assert.deepEqual(target.allowClicks, [])

  const firefox = createHarness()
  const query = firefox.window.document.querySelectorAll
  firefox.window.document.querySelectorAll = selector => selector.includes('textarea') ? [{ value: '草稿' }] : query(selector)
  hidePage(firefox, 'Firefox/162')
  firefox.setVisibility('visible')
  firefox.setVisibility('hidden')
  await setImmediate()
  firefox.setVisibility('visible')
  firefox.setFocus(true)
  assert.deepEqual(firefox.opened, [], '核验期间再次隐藏后手动返回不能补跳')
  hidePage(firefox, 'Firefox/162')
  firefox.setVisibility('visible')
  assert.deepEqual(firefox.opened, [], '仅恢复可见不能切走草稿')
  await setImmediate()
  assert.deepEqual(firefox.opened, ['work'], 'Firefox 恢复原窗口时可能没有网页 focus 事件')
  firefox.setFocus(true)
  assert.deepEqual(firefox.opened, ['work'], '迟到的 focus 不重复跳转')
  assert.deepEqual(firefox.allowClicks, [])
  hidePage(firefox, 'Firefox/162')
  assert.deepEqual(openWindow(true).opened, ['work'])
  assert.equal(closed, 1, '新窗口打开后有草稿的旧页仍需保留')
  assert.equal(peers.size, 0)
}

test('侧栏补卡保留普通和 fork 会话，过滤子代理、运行中和重复提醒，标题不泄露原文', () => {
  const rows = {
    child: { id: 'child', origin: 'subagent', parentId: 'parent', updatedAt: 5 },
    running: { id: 'running', updatedAt: 4 },
    fork: { id: 'fork', parentId: 'parent', displayTitle: '用户消息原文', updatedAt: 3 },
    plain: { id: 'plain', updatedAt: 2 },
  }
  let refresh
  const statuses = new Map(Object.keys(rows).map(id => [id, { completionUnread: true, running: id === 'running' }]))
  const harness = createHarness('current', true, rows, true, true, {
    'uiSession.sessionStatus': {
      getSnapshot: () => statuses,
      subscribe(listener) { refresh = listener; return () => { refresh = undefined } },
      mark() { assert.fail('不得替用户清除手动未读') },
    },
  })
  harness.send(base)
  const fork = visibleDeck(harness)
  assert.equal(fork.count, '+1')
  const pool = readFileSync(CLIENT_CORE, 'utf8').match(/SUCCESS_COPY_POOL\s*=\s*\[([^\]]+)\]/)[1]
  assert.deepEqual([...pool.matchAll(/'([^']+)'/g)].map((match) => match[1]), statusCopyLibrary.success)
  assert.match(fork.title, /未读/)
  harness.click(fork.card)
  assert.deepEqual(harness.opened, ['fork'])

  statuses.set('fork', { completionUnread: false })
  refresh()
  harness.send({ ...base, sessions: [completed, { sessionId: 'done', state: 'WORKING', message: '新回合' }] })
  const plain = visibleDeck(harness)
  assert.equal(plain.count, '+1', '同一目标的旧完成卡应被新回合取代')
  harness.click(plain.card)
  assert.deepEqual(harness.opened, ['fork', 'plain'])
  assert.equal(visibleDeck(harness).count, '+1', '选中后仍尊重宿主保留的未读标记')
  statuses.set('plain', { completionUnread: false })
  refresh()
  assert.equal(visibleDeck(harness).count, undefined)
  assert.equal(visibleDeck(harness).title, '新回合')
  statuses.set('fork', { completionUnread: true, completionFailed: true })
  refresh()
  assert.match(visibleDeck(harness).card.className, /\battention\b/)
  statuses.set('fork', { completionUnread: false })
  refresh()
  assert.equal(visibleDeck(harness).title, '新回合')
  harness.dispose()
  assert.equal(refresh, undefined)
  const legacy = createHarness('other', true, { done: { completed: true } })
  legacy.send(base)
  assert.match(visibleDeck(legacy).card.className, /\bcompleted\b/)
  assert.ok(statusCopyLibrary.success.includes(visibleDeck(legacy).title))
})

const pending = {
  sessionId: 'desk', state: 'WAITING', phase: 'approval', message: '等待确认',
  attention: true, approval: true, approvalId: 'one',
}
const approve = { kind: 'session-action', sessionId: pending.sessionId, approve: true, approvalId: pending.approvalId }

function checkmark(harness) {
  const action = harness.elements.findLast((node) => node.className === 'rm2-pet-bubble-action' && node.textContent === '✓')
  assert.ok(action, '缺少允许一次按钮')
  return action
}

test('单击桌宠和审批正文只跳转，勾选后等切换成功再允许一次', () => {
  const harness = createHarness('other', false, [], true)
  const pet = harness.elements.find(node => node.alt === '桌宠').parentNode
  const question = { sessionId: 'ask', state: 'WAITING', ask: true, phase: 'computer-use' }
  harness.send({ ...base, sessions: [question, pending] })
  harness.click(pet)
  harness.setFocus(false)
  harness.flushTitleTimers()
  assert.deepEqual(harness.opened, [], '单击等待期间切走不能再跳转')
  harness.setFocus(true)
  harness.click(pet)
  harness.flushTitleTimers()
  assert.deepEqual(harness.opened, ['desk'])
  harness.click(pet)
  harness.send({ ...base, showBubble: false, sessions: [question] })
  harness.flushTitleTimers()
  assert.deepEqual(harness.opened, ['desk'], '顶卡变化时取消原点击')
  harness.click(pet)
  harness.flushTitleTimers()
  for (const snapshot of [
    { sessions: [pending], openRequestOnClick: false },
    { sessions: [{ state: 'WAITING', sessionId: 'blocked', mood: '05' }] },
    { sessions: [], mood: '05' },
  ]) {
    harness.send({ ...base, ...snapshot })
    harness.click(pet)
    harness.flushTitleTimers()
  }
  assert.deepEqual(harness.opened, ['desk', 'ask'])
  harness.send({ ...base, sessions: [pending] })
  harness.click(pet)
  pet.listeners.get('dblclick')[0]()
  harness.flushTitleTimers()
  harness.click(harness.card(pending.message))
  harness.select('desk')
  harness.flushTitleTimers()
  assert.deepEqual(harness.opened, ['desk', 'ask', 'desk'])
  assert.deepEqual(harness.allowClicks, [])
  harness.select('other')
  harness.click(checkmark(harness))
  harness.flushTitleTimers()
  assert.deepEqual(harness.allowClicks, [], '切换前不能点其他对话的允许按钮')
  harness.select('desk')
  harness.flushTitleTimers()
  assert.deepEqual(harness.allowClicks, ['allow'])
})

test('网页和桌面审批缺 ID、已撤销或被替换时只能导航，其他会话的相同 ID 无效', () => {
  for (const desktopActive of [false, true]) {
    const harness = createHarness('other', true, [], true)
    const update = (...sessions) => harness.send({ ...base, desktopActive, sessions })
    const request = (approvalId) => {
      update({ ...pending, approvalId })
      if (desktopActive) harness.send({ ...approve, approvalId })
      else if (!approvalId) {
        assert.equal(harness.elements.some(node => node.textContent === '✓'), false)
        harness.click(harness.card(pending.message))
      }
      else harness.click(checkmark(harness))
    }
    request(undefined)
    harness.flushTitleTimers()
    assert.deepEqual(harness.allowClicks, [], '审批 ID 缺失')
    request('one')
    update()
    harness.flushTitleTimers()
    assert.deepEqual(harness.allowClicks, [], '审批已撤销')
    request('one')
    update({ ...pending, sessionId: 'other' }, { ...pending, approvalId: 'two' })
    harness.flushTitleTimers()
    assert.deepEqual(harness.opened, ['desk', 'desk', 'desk'])
    assert.deepEqual(harness.allowClicks, [], desktopActive ? '桌面审批串单' : '网页审批串单')
    harness.dispose()
  }
})

test('桌面审批限定会话根，旧宿主没有作用域时必须恰好有一个可用面板', () => {
  const harness = createHarness('other', true, [], true)
  harness.send({ ...base, desktopActive: true, sessions: [pending] })
  harness.send(approve)
  harness.flushTitleTimers()
  assert.deepEqual(harness.opened, ['desk'])
  assert.deepEqual(harness.allowClicks, ['allow'])

  harness.setApprovalDom({ scopedRoots: [], loosePanels: [harness.panel, harness.otherPanel] })
  harness.send(approve)
  harness.flushTitleTimers()
  assert.deepEqual(harness.allowClicks, ['allow'], '多面板不得猜测')
  harness.setApprovalDom({ loosePanels: [harness.panel] })
  harness.panel.getAttribute = (name) => name === 'aria-busy' ? 'true' : null
  harness.flushTitleTimers()
  assert.deepEqual(harness.allowClicks, ['allow'], '面板忙时不得重复确认')
  harness.panel.getAttribute = () => null
  const allow = harness.panel.querySelectorAll('button').find((button) => button.innerText.trim() === '允许一次')
  allow.disabled = true
  harness.flushTitleTimers()
  assert.deepEqual(harness.allowClicks, ['allow'], '不得点击禁用的允许按钮')
  allow.disabled = false
  harness.flushTitleTimers()
  assert.deepEqual(harness.allowClicks, ['allow', 'allow'])
})

test('官方审批只回答当前可答请求一次，失败不重放，无接口时校验面板 key', async () => {
  const answers = []
  const request = { kind: 'approval', sessionId: 'desk', key: 'panel-one', answerable: true, callId: 'tool-A',
    answer(outcome) { answers.push(outcome) } }
  const requests = new Map([['desk', request]])
  const harness = createHarness('desk', true, [], true, true, {
    uiSession: { pendingInteractions: { getSnapshot: () => requests } },
  })
  harness.panel.getAttribute = (name) => name === 'data-approval-key' ? 'panel-one' : null
  const snapshot = { ...base, desktopActive: true, sessions: [{ ...pending, approvalCallId: 'tool-A' }] }
  async function settle() {
    await setImmediate()
    harness.flushTitleTimers()
  }
  await harness.pollState(200, { ...snapshot, sessions: [{ ...pending, approvalId: 'two' }] })
  harness.send(snapshot)
  harness.send(approve)
  await settle()
  assert.deepEqual(harness.allowClicks, [], '旧气泡不得确认宿主刚替换的审批')
  await harness.pollState(200, snapshot)
  requests.set('desk', { ...request, callId: 'tool-B' })
  harness.send(approve)
  await settle()
  assert.deepEqual(harness.allowClicks, [], '工具调用不匹配')
  requests.set('desk', request)
  harness.send(approve)
  requests.set('desk', { ...request })
  await settle()
  assert.deepEqual(harness.allowClicks, [], '请求被替换后即便 key 相同也不可继续')
  requests.set('desk', { ...request, kind: 'question' })
  harness.send(approve)
  await settle()
  assert.deepEqual(harness.allowClicks, [], '提问不允许代批')
  requests.set('desk', { ...request })
  harness.send(approve)
  requests.get('desk').answerable = false
  await settle()
  assert.deepEqual(harness.allowClicks, [], '重试前失去可答资格')
  assert.deepEqual(answers, [])
  requests.set('desk', { ...request, key: 'native' })
  harness.send(approve)
  harness.send(approve)
  await settle()
  assert.deepEqual(answers, ['allowed-once'])
  requests.set('desk', { ...request, answer: async () => { throw new Error('expired') } })
  harness.send(approve)
  await settle()
  await settle()
  assert.deepEqual(harness.allowClicks, [])
  requests.set('desk', { ...request, answer: undefined, key: 'panel-two' })
  harness.send(approve)
  harness.send(approve)
  await settle()
  assert.deepEqual(harness.allowClicks, [], '面板尚未切换')
  harness.panel.getAttribute = (name) => name === 'data-approval-key' ? 'panel-two' : null
  harness.flushTitleTimers()
  assert.deepEqual(harness.allowClicks, ['allow'])
})
