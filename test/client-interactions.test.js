import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { base, createHarness } from './helpers/client-harness.mjs'

function reports(harness) {
  return harness.fetches.filter(({ url }) => url.endsWith('/session/current'))
    .map(({ options }) => JSON.parse(options.body))
}

test('前台才上报选中会话，隐藏时忽略焦点事件，卸载只清空本标签页', () => {
  const harness = createHarness('first')
  const [initial] = reports(harness)
  assert.equal(initial.sessionId, 'first')
  assert.ok(initial.clientId)
  harness.send({ ...base, desktopActive: true })
  harness.send({ kind: 'session-action', sessionId: 'second', approve: false })
  assert.deepEqual(harness.opened, ['second'])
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

test('无 layout 时重挂载只留一个实例，卸载后不再上报或确认旧会话', async () => {
  const harness = createHarness('old', true, {}, false)
  assert.equal(harness.roots(), 1)
  harness.send(base)
  const dock = harness.elements.find(node => node.title === '拖动我 · 点击互动 · 右键菜单')
  dock.listeners.get('wheel')[0]({ deltaY: -1, preventDefault() {} })
  harness.window.__rm2PetGeneration++
  harness.flushTitleTimers(200)
  await setImmediate()
  assert.ok(!harness.fetches.some(r => r.options.method === 'PATCH'), '旧实例不能在轮询自拆前补写外观')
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

test('缩放滑块和滚轮连续预览只写尾值，旧快照不能反弹，镜像仅作用于贴纸', async () => {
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
  harness.flushTitleTimers(199)
  await setImmediate()
  assert.deepEqual(writes(), [])
  harness.flushTitleTimers(200)
  await setImmediate()
  assert.deepEqual(writes(), [{ scale: 1.5 }])
  harness.send({ ...base, scale: 0.75, mirror: false })
  assert.equal(image.style.width, '270px')
  assert.equal(stack.style.zoom, '1.5')
  assert.equal(image.style.transform, '')

  for (let step = 0; step < 3; step++) dock.listeners.get('wheel')[0]({ deltaY: -1, preventDefault() {} })
  assert.equal(image.style.width, '297px')
  assert.equal(writes().length, 1)
  harness.flushTitleTimers(200)
  await setImmediate()
  assert.deepEqual(writes(), [{ scale: 1.5 }, { scale: 1.65 }])
  await harness.pollState(200, { ...base, scale: 1.65 })
  harness.send({ ...base, scale: 1.2 })
  assert.equal(image.style.width, '216px')
  harness.dispose()
})

// 每次表单写入由测试决定何时完成，允许在请求未返回时继续操作、推送和轮询。
function visualHarness({ writable = true, initial = base } = {}) {
  const writes = []
  function save(patch) {
    const { promise, resolve } = Promise.withResolvers()
    writes.push({ patch, resolve })
    return promise
  }
  const form = {
    getSnapshot: () => ({ status: 'ready', writable, value: initial }),
    set: (key, value) => save({ [key]: value }),
    mutate: ops => save(Object.fromEntries(ops.map(({ path, value }) => [path[0], value]))),
  }
  const h = createHarness('other', true, {}, true, { configForms: { get: () => form } })
  h.send(initial)
  const image = h.elements.find(node => node.tag === 'img')
  const stack = h.elements.find(node => node.className === 'rm2-pet-bubbles')
  const dock = h.elements.find(node => node.title === '拖动我 · 点击互动 · 右键菜单')
  dock.listeners.get('contextmenu')[0]({ preventDefault() {}, stopPropagation() {} })
  const [scale, opacity] = h.elements.filter(node => node.className === 'rm2-pet-menu-slider')
  function slide(slider, value) {
    slider.value = String(value)
    slider.listeners.get('input')[0]()
  }
  function wheel(steps) {
    for (let i = 0; i < Math.abs(steps); i++) {
      dock.listeners.get('wheel')[0]({ deltaY: -Math.sign(steps), preventDefault() {} })
    }
  }
  async function flush() {
    h.flushTitleTimers(200)
    await setImmediate()
  }
  return { h, image, stack, scale, opacity, slide, wheel, flush, writes }
}

test('连续三次保存后，较早的同值推送不能提前确认，轮询被推送抢先仍能同步外观', async context => {
  const state = (visualRevision, scale) => ({ ...base, visualRevision, scale })
  const { h, image, slide, scale, flush, writes } = visualHarness({ initial: state(1, 1) })
  context.after(h.dispose)
  for (const value of [1.25, 0.55, 1.25]) {
    slide(scale, value)
    await flush()
    writes.at(-1).resolve(true)
    await setImmediate()
  }
  h.send(state(2, 1.25))
  h.send(state(3, 0.55))
  assert.equal(image.style.width, '225px')
  // 外部调整为 80%，旧 SSE 抢先到达，轮询只能更新外观，不能覆盖新的会话状态。
  const read = h.pollState(200, { ...state(5, 0.8), mirror: true })
  h.send(state(4, 1.25))
  await read
  assert.equal(image.style.width, '144px')
  assert.equal(image.style.transform, '')
})

test('网页表单拒写时恢复上次保存的缩放和宿主最新透明度，不绕过权限写 HTTP', async context => {
  const { h, image, stack, slide, scale, opacity, flush, writes } = visualHarness()
  context.after(h.dispose)
  const reads = () => h.fetches.filter(({ url }) => url.endsWith('/state')).length
  const before = reads()
  slide(scale, 1.25)
  await flush()
  slide(scale, 1.5)
  slide(opacity, 0.7)
  await flush()
  h.send({ ...base, opacity: 0.9 })
  writes[0].resolve(true)
  await setImmediate()
  assert.equal(image.style.width, '270px')
  assert.equal(image.style.opacity, '0.7')
  writes[1].resolve(false)
  await setImmediate()
  assert.equal(image.style.width, '225px')
  assert.equal(scale.value, '1.25')
  assert.equal(reads(), before + 1, '连续两批结束后只主动查询一次')
  assert.equal(stack.style.zoom, '1.25')
  assert.equal(image.style.opacity, '0.9')
  assert.ok(!h.fetches.some(({ options }) => options.method === 'PATCH'))
})

test('网页分段滚轮 55% → 90% → 125% 穿插透明度，慢保存和滞后快照都不回放中间值', async context => {
  const { h, image, stack, opacity, slide, wheel, flush, writes } = visualHarness()
  context.after(h.dispose)
  wheel(-9)
  await flush()
  assert.deepEqual(writes.map(write => write.patch), [{ scale: 0.55 }])
  wheel(7)
  slide(opacity, 0.8)
  assert.equal(image.style.width, '162px')
  await flush()
  slide(opacity, 0.65)
  wheel(7)
  assert.equal(image.style.width, '225px')
  assert.equal(stack.style.zoom, '1.25')
  assert.equal(image.style.opacity, '0.65')
  const preview = h.styleWrites.length
  await flush()
  h.send({ ...base, visualRevision: 2, scale: 0.55 })
  assert.equal(image.style.width, '225px')
  await h.pollState(200, { ...base, visualRevision: 3, scale: 0.9, opacity: 0.8 })
  assert.equal(image.style.opacity, '0.65')
  assert.equal(writes.length, 1, '首笔尚未完成，缩放和透明度都不能并发写入')
  writes[0].resolve(true)
  await flush()
  assert.deepEqual(writes.map(write => write.patch), [{ scale: 0.55 }, { scale: 1.25, opacity: 0.65 }])
  const final = { ...base, visualRevision: 4, scale: 1.25, opacity: 0.65 }
  await h.pollState(200, final)
  writes[1].resolve(true)
  await setImmediate()
  h.send({ ...base, visualRevision: 3, scale: 0.9, opacity: 0.8 })
  h.send(final)
  // 最终尺寸正确也可能经历过中间的闪动，因此检查每一次样式写入。
  for (const { element, key, value } of h.styleWrites.slice(preview)) {
    if (element === image && key === 'width') assert.equal(value, '225px')
    if (element === image && key === 'opacity') assert.equal(value, '0.65')
    if (element === stack && key === 'zoom') assert.equal(value, '1.25')
  }
  h.send({ ...base, visualRevision: 5, scale: 1.1, opacity: 0.5 })
  assert.equal(image.style.width, '198px')
  assert.equal(image.style.opacity, '0.5')
  assert.equal(stack.style.zoom, '1.1')
})

test('网页缩放和透明度恢复 100% 时，下载事件不能代替服务端确认', async context => {
  const old = { ...base, scale: 0.75, opacity: 0.8 }
  const { h, image, scale, opacity, slide, flush, writes } = visualHarness({ initial: old })
  context.after(h.dispose)
  slide(scale, 1)
  slide(opacity, 1)
  await flush()
  assert.deepEqual(writes.map(w => w.patch), [{ scale: 1, opacity: 1 }])
  writes[0].resolve(true)
  await setImmediate()
  h.send({ kind: 'download', phase: 'progress', percent: 30 })
  h.send(old)
  assert.equal(image.style.width, '180px')
  assert.equal(image.style.opacity, '1')
})

test('网页卸载后已发出的外观写入返回，不再发送后续值或重绘已移除的贴纸', async () => {
  const { h, image, wheel, flush, writes } = visualHarness()
  wheel(1)
  await flush()
  wheel(2)
  await flush()
  h.dispose()
  const disposed = h.styleWrites.length
  writes[0].resolve(false)
  await setImmediate()
  assert.equal(writes.length, 1)
  assert.ok(!h.styleWrites.slice(disposed).some(write => write.element === image))
})

test('网页只读表单下滚轮和滑块都不能预览或保存外观', async context => {
  const { h, image, scale, opacity, slide, wheel, flush, writes } = visualHarness({ writable: false })
  context.after(h.dispose)
  wheel(2)
  slide(scale, 1.3)
  slide(opacity, 0.6)
  await flush()
  assert.equal(image.style.width, '180px')
  assert.equal(image.style.opacity, '1')
  assert.equal(writes.length, 0)
  assert.ok(!h.fetches.some(({ options }) => options.method === 'PATCH'))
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
