import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { base, createHarness } from './helpers/client-harness.mjs'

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
  const detail = card.children.find((node) => node.className === 'rm2-pet-bubble-detail')
  const board = stack.children.find((node) => node.className.includes('backboard'))
  const count = board?.children.find((node) => node.className === 'rm2-pet-bubble-stack-count')
  return { card, title: title.textContent, detail: detail.children[0].textContent, count: count?.textContent }
}

test('完成卡等工作区选中目标才确认，已读后只保留未过期的成功提示', () => {
  const harness = createHarness(null, false)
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

test('自动已读和换窗关页要求前台对话可见，支持全局面板、桌面模式和无 layout 环境', async () => {
  const harness = createHarness('done')
  harness.setPanelActive(true)
  harness.send({ ...base, sessions: [completed] })
  const reminder = harness.card(completed.message)
  assert.deepEqual(acknowledgements(harness), [], '全局面板遮住了保留的对话')
  harness.setPanelActive(false)
  assert.equal(reminder.removed, true)
  assert.deepEqual(acknowledgements(harness), ['done'])

  const withoutLayout = createHarness('done', true, {}, false)
  withoutLayout.setVisibility('hidden')
  withoutLayout.send({ ...base, sessions: [completed] })
  withoutLayout.card(completed.message)
  withoutLayout.send({ ...base, desktopActive: true, sessions: [completed] })
  assert.deepEqual(acknowledgements(withoutLayout), [], '桌面宠物在场不能代替隐藏标签页确认')
  withoutLayout.setFocus(false)
  withoutLayout.setVisibility('visible')
  withoutLayout.send({ ...base, desktopActive: true, sessions: [completed] })
  assert.deepEqual(acknowledgements(withoutLayout), [], '可见但失焦仍未读')
  withoutLayout.setFocus(true)
  assert.deepEqual(acknowledgements(withoutLayout), ['done'])
  withoutLayout.send({ kind: 'session-action', sessionId: 'next', completed: true, approve: false })
  assert.deepEqual(withoutLayout.opened, ['next'])
  assert.deepEqual(acknowledgements(withoutLayout), ['done', 'next'])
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
  const harness = createHarness('current', true, rows, true, {
    'uiSession.sessionStatus': {
      getSnapshot: () => statuses,
      subscribe(listener) { refresh = listener; return () => { refresh = undefined } },
      mark() { assert.fail('不得替用户清除手动未读') },
    },
  })
  harness.send(base)
  const fork = visibleDeck(harness)
  assert.equal(fork.count, '+1')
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
})

test('已读基线就绪后不再用侧栏旧状态补卡，旧宿主列表删行也立即撤卡', () => {
  const rows = { done: { id: 'done' } }
  const harness = createHarness('current', false, rows, true, {
    'uiSession:sessionStatus': { getSnapshot: () => new Map([['done', { completionUnread: true }]]) },
  })
  harness.send({ ...base, sessions: [completed], readingReady: true })
  harness.send({ ...base, sessions: [], readingReady: true })
  harness.click(visibleDeck(harness).card)
  assert.deepEqual(harness.opened, [])
  harness.send(base)
  assert.match(visibleDeck(harness).title, /未读/)
  delete rows.done
  harness.select('current')
  harness.click(visibleDeck(harness).card)
  assert.deepEqual(harness.opened, [])
  harness.dispose()
})

test('侧栏补卡优先使用冒号服务，按会话首个工作区显示标题，改名与解除归属立即生效', () => {
  const cwd = 'D:\\work\\shared\\'
  const rows = { a: { id: 'a', cwd, updatedAt: 1 }, b: { id: 'b', cwd, updatedAt: 2 } }
  const statuses = new Map([['a', { completionUnread: true }], ['b', { completionUnread: true }]])
  let items = [
    { path: cwd, title: '甲', sessionIds: ['a'] },
    { path: cwd, title: '乙', sessionIds: ['b'] },
    { path: cwd, title: '丙', sessionIds: ['b'] },
  ]
  let refresh
  const harness = createHarness('current', true, rows, true, {
    'uiSession:sessionStatus': { getSnapshot: () => statuses },
    'uiSession.sessionStatus': { getSnapshot: () => new Map() },
    workspaces: { list: {
      getSnapshot: () => ({ items }),
      subscribe(listener) { refresh = listener; return () => { refresh = undefined } },
    } },
  })
  harness.send(base)
  const first = visibleDeck(harness)
  assert.equal(first.detail, '乙 · 未读消息')
  assert.equal(first.count, '+1')
  items = [items[0], { ...items[1], title: '新标题' }]
  refresh()
  assert.equal(visibleDeck(harness).detail, '新标题 · 未读消息')
  assert.equal(visibleDeck(harness).card, first.card)
  items = [items[0]]
  refresh()
  assert.equal(visibleDeck(harness).detail, 'shared · 未读消息')
  harness.click(first.card)
  assert.deepEqual(harness.opened, ['b'])
  harness.dispose()
  assert.equal(refresh, undefined)
})

test('服务晚于首帧就绪时补订阅，未读只认官方状态，工作区快照异常时保留目录名', () => {
  const rows = { a: { id: 'a', cwd: '/work/project' } }
  const statuses = new Map([['a', { completionUnread: true, completionFailed: true }]])
  const services = {}
  const harness = createHarness('current', true, rows, true, services)
  harness.send(base)
  assert.doesNotMatch(visibleDeck(harness).card.className, /\battention\b/)
  let refresh
  services.uiSession = { sessionStatus: {
    getSnapshot: () => statuses,
    subscribe(listener) { refresh = listener; return () => { refresh = undefined } },
  } }
  harness.send(base)
  assert.equal(visibleDeck(harness).detail, 'project · 需要处理')
  services.workspaces = { list: { getSnapshot() { throw new Error('工作区加载中') } } }
  refresh()
  assert.equal(visibleDeck(harness).detail, 'project · 需要处理')
  services.workspaces.list.getSnapshot = () => ({ items: [{ title: '工作区', sessionIds: ['a'] }] })
  refresh()
  assert.equal(visibleDeck(harness).detail, '工作区 · 需要处理')
  harness.dispose()
  assert.equal(refresh, undefined)
})

const pending = {
  sessionId: 'desk', state: 'WAITING', phase: 'approval', message: '等待确认',
  attention: true, approval: true, approvalId: 'one', approvalCallId: 'tool-A',
}
const approve = { kind: 'session-action', sessionId: pending.sessionId, approve: true, approvalId: pending.approvalId }

function approvalHarness(autoSelect = true) {
  const answers = []
  const request = {
    kind: 'approval', sessionId: 'desk', key: 'panel-one', answerable: true, callId: 'tool-A',
    answer(outcome) { answers.push(outcome) },
  }
  const requests = new Map([['desk', request]])
  const services = { uiSession: { pendingInteractions: { getSnapshot: () => requests } } }
  const harness = createHarness('other', autoSelect, {}, true, services)
  async function settle() {
    await setImmediate()
    harness.flushTitleTimers()
  }
  return { harness, answers, request, requests, services, settle }
}

function checkmark(harness) {
  const action = harness.elements.findLast((node) => node.className === 'rm2-pet-bubble-action' && node.textContent === '✓')
  assert.ok(action, '缺少允许一次按钮')
  return action
}

test('单击桌宠和审批正文只跳转，勾选后等切换成功再允许一次', async () => {
  const { harness, answers, settle } = approvalHarness(false)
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
  await harness.pollState(200, { ...base, sessions: [pending] })
  harness.click(pet)
  pet.listeners.get('dblclick')[0]()
  harness.flushTitleTimers()
  harness.click(harness.card(pending.message))
  harness.select('desk')
  await settle()
  assert.deepEqual(harness.opened, ['desk', 'ask', 'desk'])
  assert.deepEqual(answers, [])
  harness.select('other')
  harness.click(checkmark(harness))
  await settle()
  assert.deepEqual(answers, [], '切换成功前不能回答审批')
  harness.select('desk')
  harness.flushTitleTimers()
  assert.deepEqual(answers, ['allowed-once'])
})

test('网页和桌面审批缺 ID、已撤销或被替换时只能导航，其他会话的相同 ID 无效', async () => {
  for (const desktopActive of [false, true]) {
    const { harness, answers, settle } = approvalHarness()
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
    await settle()
    assert.deepEqual(answers, [], '审批 ID 缺失')
    await harness.pollState(200, { ...base, desktopActive, sessions: [pending] })
    request('one')
    update()
    await settle()
    assert.deepEqual(answers, [], '审批已撤销')
    request('one')
    update({ ...pending, sessionId: 'other' }, { ...pending, approvalId: 'two' })
    await settle()
    assert.deepEqual(harness.opened, ['desk', 'desk', 'desk'])
    assert.deepEqual(answers, [], desktopActive ? '桌面审批串单' : '网页审批串单')
    harness.dispose()
  }
})

test('没有官方可答请求时只导航，不查找页面按钮、不发送审批', async () => {
  const { harness, services, request, requests, answers, settle } = approvalHarness()
  await harness.pollState(200, { ...base, desktopActive: true, sessions: [pending] })
  const page = harness.window.document
  const query = page.querySelectorAll
  page.querySelectorAll = selector => {
    assert.doesNotMatch(selector, /data-approval-key/)
    return query(selector)
  }
  for (const patch of [{ sessionId: 'other' }, { kind: 'question' }, { answerable: false }, { answer: undefined }]) {
    requests.set('desk', { ...request, ...patch })
    harness.send(approve)
    await settle()
  }
  requests.clear()
  harness.send(approve)
  delete services.uiSession
  harness.send(approve)
  await settle()
  assert.deepEqual(harness.opened, Array(6).fill('desk'))
  assert.deepEqual(answers, [])
})

test('官方审批只回答当前可答请求一次，失败不重放', async () => {
  const { harness, answers, request, requests, services, settle } = approvalHarness()
  const snapshot = { ...base, desktopActive: true, sessions: [pending] }
  await harness.pollState(200, { ...snapshot, sessions: [{ ...pending, approvalId: 'two' }] })
  harness.send(snapshot)
  harness.send(approve)
  await settle()
  assert.deepEqual(answers, [], '旧气泡不得确认宿主刚替换的审批')
  await harness.pollState(200, snapshot)
  requests.set('desk', { ...request, callId: 'tool-B' })
  harness.send(approve)
  await settle()
  assert.deepEqual(answers, [], '工具调用不匹配')
  requests.set('desk', request)
  harness.send(approve)
  requests.set('desk', { ...request })
  await settle()
  assert.deepEqual(answers, [], '请求被替换后即便 key 相同也不可继续')
  requests.set('desk', { ...request })
  harness.send(approve)
  requests.get('desk').answerable = false
  await settle()
  assert.deepEqual(answers, [], '切换后失去可答资格')
  requests.set('desk', request)
  services.uiWorkspace = undefined
  harness.send(approve)
  await settle()
  assert.deepEqual(answers, [], '没有可用的导航服务时不应确认')
  delete services.uiWorkspace
  harness.send(approve)
  harness.send(approve)
  await settle()
  assert.deepEqual(answers, ['allowed-once'])
  let attempts = 0
  requests.set('desk', { ...request, async answer() { attempts++; throw new Error('expired') } })
  harness.send(approve)
  await settle()
  harness.send(approve)
  await settle()
  assert.equal(attempts, 1, '同一请求失败后不得重放')
})
