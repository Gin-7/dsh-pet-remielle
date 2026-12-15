import assert from 'node:assert/strict'
import { test } from 'node:test'
import { base, createHarness } from './helpers/client-harness.mjs'

function reports(harness) {
  return harness.fetches.filter(({ url }) => url.endsWith('/session/current'))
    .map(({ options }) => JSON.parse(options.body))
}

test('前台才上报选中会话，隐藏时忽略焦点事件，卸载只清空本标签页', () => {
  const harness = createHarness('first', true, [], true)
  const [initial] = reports(harness)
  assert.equal(initial.sessionId, 'first')
  assert.ok(initial.clientId)
  harness.send({ ...base, desktopActive: true })
  harness.send({ kind: 'session-action', sessionId: 'second', approve: false })
  assert.deepEqual(harness.opened, ['second'])
  assert.deepEqual(harness.allowClicks, [])
  assert.deepEqual(reports(harness).map((body) => body.sessionId), ['first', 'second'])

  harness.setVisibility('hidden')
  harness.setFocus(false)
  harness.select('background')
  harness.setFocus(true)
  assert.equal(reports(harness).length, 2)
  harness.setVisibility('visible')
  assert.deepEqual(reports(harness).at(-1), { sessionId: 'background', clientId: initial.clientId })
  const cleared = { sessionId: '', clientId: initial.clientId }
  const beacons = () => harness.beacons.filter(({ url }) => url.endsWith('/session/current'))
  for (const event of ['pagehide', 'beforeunload']) {
    const before = beacons().length
    harness.dispatchWindowEvent(event)
    assert.equal(beacons().length, before + 1, event)
    assert.deepEqual(JSON.parse(beacons().at(-1).body), cleared)
  }
  harness.navigator.sendBeacon = undefined
  harness.dispatchWindowEvent('pagehide')
  assert.deepEqual(reports(harness).at(-1), cleared)
  assert.equal(harness.fetches.findLast(({ url }) => url.endsWith('/session/current')).options.keepalive, true)
})

test('无 layout 的旧宿主重挂载只留一个实例，卸载后不再上报或确认旧会话', async () => {
  const harness = createHarness('old', true, [], false, false)
  assert.equal(harness.roots(), 1)
  harness.window.__rm2PetGeneration++
  await harness.pollState(200, base)
  assert.equal(harness.roots(), 0, '上一代实例应在轮询时自行拆除')
  harness.applyAgain()
  harness.applyAgain()
  assert.equal(harness.roots(), 1)
  const before = reports(harness).length
  harness.send({ kind: 'session-action', sessionId: 'next', approve: false })
  assert.deepEqual(harness.opened, ['next'])
  assert.equal(reports(harness).length, before + 1)
  assert.equal(reports(harness).at(-1).sessionId, 'next')
  harness.send({ kind: 'download', phase: 'confirm' })
  const cancel = harness.elements.findLast(node => node.className === 'rm2-pet-confirm-btn' && node.textContent === '取消')
  const cancellations = () => harness.fetches.filter(({ url }) => url.endsWith('/cancel-download'))
  harness.send({ kind: 'download', phase: 'done' })
  harness.click(cancel)
  assert.equal(cancellations().length, 0, '下载完成后关闭弹窗应保留桌面模式')
  harness.send({ kind: 'download', phase: 'confirm' })
  harness.click(cancel)
  assert.equal(cancellations().length, 1)
  harness.setFocus(false)
  harness.send({
    ...base,
    sessions: [{ sessionId: 'next', state: 'SUCCESS', message: '已完成', completed: true, completionNotification: true }],
  })
  assert.equal(harness.fetches.some(({ url }) => url.endsWith('/completion/ack')), false)
  harness.dispose()
  assert.equal(harness.roots(), 0)
  const disposed = harness.fetches.length
  harness.select('later')
  harness.setFocus(true)
  harness.setVisibility('visible')
  harness.flushTitleTimers()
  assert.deepEqual(harness.fetches.slice(disposed).filter(({ url }) => /session\/current|completion\/ack/.test(url)), [])
})

test('桌面窗就绪才隐藏网页，失败后菜单显示原因并直接重试', async () => {
  const harness = createHarness()
  const send = desktopStatus => harness.send({ ...base, desktopMode: true, desktopActive: desktopStatus === 'ready', desktopStatus })
  const root = harness.elements.find(node => node.attrs && 'data-rm2-pet-root' in node.attrs)
  const dock = harness.elements.find(node => node.title === '拖动我 · 点击互动 · 右键菜单')
  const open = () => dock.listeners.get('contextmenu')[0]({ preventDefault() {}, stopPropagation() {} })
  send('missing-runtime')
  const overlay = harness.elements.find(node => node.className === 'rm2-pet-confirm-overlay')
  harness.send({ kind: 'download', phase: 'confirm' })
  harness.send({ kind: 'download', phase: 'start' })
  assert.equal(overlay.style.display, 'flex')
  send('download-failed')
  assert.equal(overlay.style.display, 'none')
  send('starting')
  assert.notEqual(root.style.display, 'none')
  send('ready')
  assert.equal(root.style.display, 'none')
  const stale = harness.pollState(200, { ...base, desktopMode: true, desktopActive: true })
  send('retrying')
  await stale
  assert.notEqual(root.style.display, 'none')
  open()
  send('timeout')
  const retry = harness.elements.findLast(node => node.textContent === '桌面启动超时 · 点击重试')
  assert.ok(retry)
  harness.click(retry.parentNode)
  assert.equal(harness.fetches.at(-1).url, '/plugins/dsh-pet-remielle/desktop/start')
  assert.equal(harness.fetches.at(-1).options.method, 'POST')
  assert.notEqual(root.style.display, 'none')
  send('exited')
  open()
  harness.click(harness.elements.findLast(node => node.textContent === '关闭桌面悬浮模式').parentNode)
  assert.deepEqual(JSON.parse(harness.fetches.at(-1).options.body), { desktopMode: false })
  harness.dispose()
})

test('缩放滑块和滚轮连续预览只写尾值，旧快照不能反弹，镜像仅作用于贴纸', () => {
  const harness = createHarness()
  harness.send({ ...base, scale: 0.75, mirror: true })
  const image = harness.elements.find((node) => node.tag === 'img')
  const stack = harness.elements.find((node) => node.className === 'rm2-pet-bubbles')
  const bubble = harness.elements.find((node) => node.className === 'rm2-pet-bubble top')
  assert.equal(image.style.transform, 'scaleX(-1)')
  assert.equal(stack.style.transform, undefined)
  assert.equal(stack.style.zoom, '0.75')
  harness.send({ ...base, scale: 0.75, showBubbleStatus: false, showBubbleUsage: true })
  assert.equal(bubble.style.zoom, '0.75')
  harness.send({ ...base, scale: 0.75, mirror: true })

  const dock = harness.elements.find((node) => node.title === '拖动我 · 点击互动 · 右键菜单')
  dock.listeners.get('contextmenu')[0]({ preventDefault() {}, stopPropagation() {} })
  const [scale, opacity] = harness.elements.filter((node) => node.className === 'rm2-pet-menu-slider')
  assert.ok(opacity)
  const writes = () => harness.fetches.filter(({ url }) => url.endsWith('/config')).map(({ options }) => JSON.parse(options.body))
  for (const value of ['1.2', '1.5']) {
    scale.value = value
    scale.listeners.get('input')[0]()
  }
  assert.equal(image.style.width, '270px')
  assert.equal(stack.style.zoom, '1.5')
  assert.deepEqual(writes(), [])
  harness.flushTitleTimers()
  assert.deepEqual(writes(), [{ scale: 1.5 }])
  harness.send({ ...base, scale: 0.75, mirror: false })
  assert.equal(image.style.width, '270px')
  assert.equal(stack.style.zoom, '1.5')
  assert.equal(image.style.transform, '')

  for (let step = 0; step < 3; step++) dock.listeners.get('wheel')[0]({ deltaY: -1, preventDefault() {} })
  assert.equal(image.style.width, '297px')
  assert.equal(writes().length, 1)
  harness.flushTitleTimers()
  assert.deepEqual(writes(), [{ scale: 1.5 }, { scale: 1.65 }])
  harness.send({ ...base, scale: 1.65 })
  harness.send({ ...base, scale: 1.2 })
  assert.equal(image.style.width, '216px')
})

test('状态和用量页按空闲设置收起，点击或任务恢复时重新展开', () => {
  const harness = createHarness()
  const idle = { ...base, state: 'IDLE' }
  harness.send(idle)
  const dock = harness.elements.find((node) => node.title === '拖动我 · 点击互动 · 右键菜单')
  const stack = harness.elements.find((node) => node.className === 'rm2-pet-bubbles')
  const balance = harness.elements.find((node) => node.className === 'rm2-pet-bubble top')
  assert.doesNotMatch(stack.className, /bubble-collapsed/)
  harness.flushTitleTimers()
  assert.match(stack.className, /bubble-collapsed/)
  harness.click(dock)
  assert.doesNotMatch(stack.className, /bubble-collapsed/)
  harness.flushTitleTimers()
  assert.match(stack.className, /bubble-collapsed/)
  harness.send({ ...base, state: 'WORKING', sessions: [{ sessionId: 'task', state: 'WORKING', message: '执行中' }] })
  assert.doesNotMatch(stack.className, /bubble-collapsed/)
  for (const bubbleIdleSec of [0, 120]) {
    harness.send({ ...idle, bubbleIdleSec })
    harness.flushTitleTimers()
    assert.doesNotMatch(stack.className, /bubble-collapsed/, `常驻配置 ${bubbleIdleSec}`)
  }
  harness.send({ ...idle, showBubbleStatus: false, showBubbleUsage: true, bubbleIdleSec: 30 })
  assert.equal(stack.style.display, 'none')
  assert.notEqual(balance.style.display, 'none')
  harness.flushTitleTimers()
  assert.match(balance.className, /bubble-collapsed/)
})
