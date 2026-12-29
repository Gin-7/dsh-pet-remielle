import assert from 'node:assert/strict'
import { test } from 'node:test'
import { base, createHarness } from './helpers/client-harness.mjs'

function shell(occupied = false, configForms) {
  const entries = new Map()
  const declarations = new Map()
  const slots = {
    inject(name, install) {
      assert.ok(!declarations.has(name))
      const entry = { install }
      declarations.set(name, entry)
      return () => { entry.release?.(); declarations.delete(name) }
    },
    register(options, render) {
      if (occupied) throw new Error('插槽仍被占用')
      assert.ok(!entries.has(options.name))
      entries.set(options.name, { ...options, render })
      return () => entries.delete(options.name)
    },
  }
  function declare(name) {
    const declaration = declarations.get(name)
    declaration.release = declaration.install()
    return entries.get(name)
  }
  let provider, target, position
  const contextMenus = {
    active: { getSnapshot: () => target },
    register(value) {
      assert.equal(provider, undefined)
      provider = value
      return () => { provider = undefined }
    },
    open(value, point) { target = value; position = point },
    close() { target = null },
  }
  const harness = createHarness('other', true, {}, true, { slots, contextMenus, configForms })
  const root = () => harness.elements.findLast(node => 'data-rm2-pet-root' in node.attrs)
  const open = (type = 'contextmenu') => root().children[0].listeners.get(type)[0]({
    type, preventDefault() { this.defaultPrevented = true }, stopPropagation() {}, key: 'F10', shiftKey: true,
  })
  return {
    ...harness, root, open, entries, declarations, declare, contextMenus,
    get provider() { return provider }, get target() { return target }, get position() { return position },
  }
}

test('宿主悬浮层延迟挂载、卸载与重新声明时复用节点，失效 ref 不会复活旧实例', () => {
  const h = shell()
  const root = h.root()
  assert.equal(root.parentNode, h.window.document.body)
  const entry = h.declare('shell.overlay')
  assert.equal(entry.id, 'dsh-pet-remielle')
  const { ref, style } = entry.render().props
  assert.equal(style.pointerEvents, 'auto')
  const container = h.window.document.createElement('div')
  ref(container)
  assert.equal(root.parentNode, container)
  assert.ok(container.children.some(node => node.className === 'rm2-pet-pic'))
  ref(null)
  assert.equal(root.parentNode, h.window.document.body)
  h.applyAgain()
  ref(container)
  assert.equal(root.removed, true)
  assert.notEqual(root, h.root())
  h.declare('shell.overlay').render().props.ref(container)
  assert.equal(h.root().parentNode, container)
  h.dispose()
  assert.equal(h.entries.size, 0)
  assert.equal(h.declarations.size, 0)
})

test('只读菜单保留画画并禁用配置控件，重置位置被拒时恢复旧锚点', async () => {
  const snapshot = { status: 'ready', writable: false }
  const form = { getSnapshot: () => snapshot, mutate: async () => false }
  const h = shell(false, { get: () => form })
  h.send({ ...base, posAnchorX: 'left', posGapX: 35, posAnchorY: 'top', posGapY: 20 })
  const entry = h.declare('contextMenu.content')
  h.open()
  const controls = h.window.document.createElement('div')
  entry.render({ target: h.target }).props.ref(controls)
  const toggles = controls.children.filter(node => node.attrs.role === 'menuitemcheckbox')
  const sliders = controls.children.flatMap(row => row.children).filter(node => node.type === 'range')
  assert.equal([...toggles, ...sliders].filter(node => node.disabled).length, 6)
  const actions = () => h.provider.resolve(h.target.value)
  assert.deepEqual(actions().filter(action => !action.disabled).map(action => action.id), ['draw'])
  snapshot.writable = true
  const reset = actions().find(action => action.id === 'reset')
  assert.equal(reset.disabled, false)
  await assert.rejects(reset.run(), /重置位置失败/)
  assert.deepEqual([h.root().style.left, h.root().style.top], ['35px', '20px'])
  assert.ok(!h.fetches.some(request => request.options?.method === 'PATCH'))
  h.dispose()
})

test('官方菜单复用滑块与开关，动作跟随桌面状态更新，隐藏后只关闭本实例菜单', async () => {
  const h = shell()
  h.send(base)
  const legacy = h.elements.find(node => node.className === 'rm2-pet-menu')
  h.open()
  assert.equal(legacy.style.display, 'block')
  const entry = h.declare('contextMenu.content')
  h.open('keydown')
  assert.equal(legacy.style.display, 'none')
  assert.equal(h.target.kind, entry.key)
  assert.equal(h.target.kind, h.provider.target)
  assert.ok(Number.isFinite(h.position.x) && Number.isFinite(h.position.y))
  const controls = h.window.document.createElement('div')
  entry.render({ target: h.target }).props.ref(controls)
  const rows = controls.children.filter(node => node.attrs.role === 'menuitemcheckbox')
  assert.deepEqual(rows.map(row => row.children[0].textContent), ['左右镜像', '锁定位置', '暂停动画', '显示气泡'])
  h.click(rows[0])
  assert.equal(rows[0].attrs['aria-checked'], 'true')
  assert.equal(h.elements.find(node => node.tag === 'img').style.transform, 'scaleX(-1)')
  const sliders = controls.children.flatMap(row => row.children).filter(node => node.type === 'range')
  assert.deepEqual(sliders.map(slider => slider.attrs['aria-label']), ['角色大小', '透明度'])
  sliders[1].value = '0.65'
  sliders[1].listeners.get('input')[0]()
  h.flushTitleTimers()
  assert.deepEqual(JSON.parse(h.fetches.at(-1).options.body), { opacity: 0.65 })
  const actions = () => h.provider.resolve(h.target.value)
  assert.deepEqual(actions().map(action => action.label), ['画画', '重置位置', '开启桌面悬浮模式'])
  assert.ok(actions().every(action => action.afterContent))
  let changes = 0
  const off = h.provider.observe()[0].subscribe(() => { changes++ })
  h.send({ ...base, desktopMode: true, desktopStatus: 'starting' })
  assert.equal(actions()[2].disabled, true)
  h.send({ ...base, desktopMode: true, desktopStatus: 'timeout' })
  assert.equal(changes, 2)
  assert.equal(actions()[2].label, '桌面启动超时 · 点击重试')
  const beforeRetry = h.fetches.length
  await actions()[2].run()
  // 透明度保存后还可能并行查询 /state，只核对这次重试触发的写请求。
  const posts = h.fetches.slice(beforeRetry).filter(request => request.options.method === 'POST')
  assert.equal(posts.length, 1)
  assert.ok(posts[0].url.endsWith('/desktop/start'))
  off()
  h.send({ ...base, desktopMode: true, desktopActive: true })
  assert.equal(h.target, null)
  assert.equal(changes, 2)
  h.contextMenus.open({ kind: 'session', value: {} })
  h.dispose()
  assert.equal(h.target.kind, 'session')
  assert.equal(h.provider, undefined)
  assert.equal(h.entries.size, 0)
})

test('菜单插槽撤销时关闭旧菜单，恢复后不再使用过期实例，宿主打开失败回退本地菜单', () => {
  const h = shell()
  h.send(base)
  h.declare('contextMenu.content')
  h.open()
  const original = h.target
  h.applyAgain()
  assert.equal(h.target, null)
  const current = h.declare('contextMenu.content')
  assert.equal(current.render({ target: original }), null)
  assert.deepEqual(h.provider.resolve(original.value), [])
  h.contextMenus.open = () => { throw new Error('暂不可用') }
  h.send(base)
  h.open()
  const legacy = h.elements.findLast(node => node.className === 'rm2-pet-menu')
  assert.equal(legacy.style.display, 'block')
  assert.ok(legacy.children.some(row => row.children[0]?.textContent === '重置位置'))
  h.dispose()
})

test('热重载期间同名插槽尚未释放，挂载和菜单仍可在页面内工作', () => {
  const h = shell(true)
  h.declare('shell.overlay')
  h.declare('contextMenu.content')
  h.send(base)
  h.open()
  assert.equal(h.root().parentNode, h.window.document.body)
  assert.equal(h.provider, undefined)
  assert.equal(h.elements.find(node => node.className === 'rm2-pet-menu').style.display, 'block')
  h.dispose()
})

test('根插槽提供的官方触发器接管鼠标与键盘，卸载后回到菜单服务', () => {
  const h = shell()
  const overlay = h.declare('shell.overlay')
  h.declare('contextMenu.content')
  h.send(base)
  let unmount
  h.react.useLayoutEffect = fn => { unmount = fn() }
  const events = []
  const binding = overlay.render({ useContextMenu: () => ({
    getTriggerProps(target) {
      assert.equal(target.kind, h.provider.target)
      return {
        onKeyDown(e) { events.push([e.nativeEvent.type, e.key, e.shiftKey]); e.preventDefault() },
        onContextMenu(e) { events.push([e.nativeEvent.type, e.clientX, e.clientY]); e.preventDefault() },
      }
    },
  }) }).children[0]
  binding.type(binding.props)
  h.open()
  h.open('keydown')
  assert.deepEqual(events[1], ['keydown', 'F10', true])
  assert.equal(events[0][0], 'contextmenu')
  assert.ok(events[0].slice(1).every(Number.isFinite))
  assert.equal(h.target, undefined)
  unmount()
  h.open()
  assert.equal(h.target.kind, h.provider.target)
  assert.equal(events.length, 2)
  h.dispose()
})

test('菜单键沿用宿主的修饰键、输入法及焦点规则，不重复消费已处理事件', () => {
  const h = shell()
  h.declare('contextMenu.content')
  h.send(base)
  const dock = h.root().children[0]
  const effects = []
  dock.focus = options => effects.push(['focus', options])
  const trigger = (options, name = 'keydown') => dock.listeners.get(name)[0]({
    key: 'F10', shiftKey: true, ...options,
    preventDefault() { effects.push('preventDefault') },
    stopPropagation() { effects.push('stopPropagation') },
  })
  for (const key of ['ctrlKey', 'altKey', 'metaKey', 'defaultPrevented', 'isComposing', 'repeat']) trigger({ [key]: true })
  trigger({ shiftKey: false })
  trigger({ defaultPrevented: true }, 'contextmenu')
  assert.deepEqual(effects, [])
  assert.equal(h.target, undefined)
  for (const [name, key] of [['keydown', 'F10'], ['keydown', 'ContextMenu'], ['contextmenu', undefined]]) {
    trigger({ key }, name)
    assert.deepEqual(effects.splice(0), ['preventDefault', 'stopPropagation', ['focus', { preventScroll: true }]])
    assert.equal(h.target.kind, h.provider.target)
    h.contextMenus.close()
  }
  h.dispose()
})

test('跨入口锚点更新和清空即时生效，拖动与写入期间不回弹，拒写后显示最新宿主位置', async () => {
  const writes = []
  const h = shell(false, { get: () => ({
    getSnapshot: () => ({ status: 'ready', writable: true }),
    mutate: () => new Promise(resolve => writes.push(resolve)),
  }) })
  h.declare('contextMenu.content')
  const root = h.root()
  const dock = root.children[0]
  root.getBoundingClientRect = () => ({ left: parseFloat(root.style.left), top: parseFloat(root.style.top) })
  const position = () => [root.style.left, root.style.top, root.style.right, root.style.bottom]
  const saved = { ...base, posAnchorX: 'left', posGapX: 36, posAnchorY: 'top', posGapY: 27 }
  const moved = { ...saved, posGapX: 72, posGapY: 54 }
  const reset = { ...base, posAnchorX: null, posGapX: null, posAnchorY: null, posGapY: null, posX: null, posY: null }
  const initial = ['', '', '20px', '20px']
  h.send(saved)
  h.send(base)
  assert.deepEqual(position(), ['36px', '27px', 'auto', 'auto'])
  h.send(moved)
  assert.deepEqual(position(), ['72px', '54px', 'auto', 'auto'])
  h.send(reset)
  assert.deepEqual(position(), initial)
  h.send(saved)
  h.send({ ...reset, desktopActive: true })
  h.send(reset)
  assert.deepEqual(position(), initial)
  assert.equal(writes.length, 0)
  h.send(saved)
  dock.listeners.get('pointerdown')[0]({ button: 0, clientX: 0, clientY: 0, preventDefault() {} })
  h.dispatchWindowEvent('pointermove', { clientX: 80, clientY: 40 })
  h.send(moved)
  assert.deepEqual(position().slice(0, 2), ['80px', '40px'])
  h.dispatchWindowEvent('pointerup')
  h.send(moved)
  assert.deepEqual(position().slice(0, 2), ['80px', '40px'])
  await new Promise(resolve => setImmediate(resolve))
  writes.shift()(false)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(position().slice(0, 2), ['72px', '54px'])
  h.open()
  const resetAction = h.provider.resolve(h.target.value).find(action => action.id === 'reset')
  const saving = resetAction.run()
  h.send(moved)
  assert.deepEqual(position(), initial)
  await new Promise(resolve => setImmediate(resolve))
  writes.shift()(true)
  await saving
  h.send(moved)
  assert.deepEqual(position(), initial)
  h.send(reset)
  h.send(saved)
  assert.deepEqual(position().slice(0, 2), ['36px', '27px'])
  h.dispose()
})
