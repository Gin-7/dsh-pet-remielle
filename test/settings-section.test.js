import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { Script } from 'node:vm'
import markdown from '../src/markdown.cjs'
import bubbleTitle from '../src/bubble-title.cjs'
import visualSync from '../src/visual-sync.cjs'
import { CONFIG_ENDPOINT, STATE_ENDPOINT, VISUAL_ORDER_ENDPOINT } from '../src/index.js'
import { invoke, startHost } from './helpers/host.mjs'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const client = new Script(readFileSync(new URL('../src/client.core.js', import.meta.url), 'utf8'), { filename: 'client.core.js' })
const root = '/plugins/dsh-pet-remielle/'

function nodes(element) {
  if (!element || typeof element !== 'object') return []
  return [element, ...element.children.flatMap(nodes)]
}

function button(tree, label) {
  const found = tree.find(({ type, children }) => type === 'button' && children[0] === label)
  assert.ok(found, `缺少按钮「${label}」`)
  return found.props
}

function createElement(type) {
  return {
    type, children: [], style: {},
    appendChild(child) { this.children.push(child) },
    addEventListener(event, listener) { this[event] = listener },
    set textContent(value) { this.children = [value] },
  }
}

function load({ bundle = manifest.name, services = {}, primitives, ...responses } = {}) {
  const data = { pets: { pets: [] }, config: {}, ...responses }
  const writes = []
  const effects = []
  const cleanups = []
  let cursor = 0
  let state = []
  const React = {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) {
      return { type, props: props || {}, children: children.flat(Infinity) }
    },
    useState(initial) {
      const slots = state
      const index = cursor++
      if (!(index in slots)) slots[index] = initial
      return [slots[index], (next) => {
        slots[index] = typeof next === 'function' ? next(slots[index]) : next
      }]
    },
    useRef(current) { return React.useState({ current })[0] },
    useId() { return React.useState('test-' + cursor)[0] },
    useEffect(effect) { effects.push(effect) },
  }
  const sandbox = {
    module: {}, require(name) {
      if (name === '@deepseek-ai/dsh-client-ui-primitives/client' && primitives) return primitives
      assert.equal(name, 'react')
      return React
    },
    RM_PLUGIN_PACKAGE: bundle, RM_PLUGIN_VERSION: '0.0.0',
    window: { addEventListener() {}, __rm2Markdown: markdown, __rm2BubbleTitle: bubbleTitle },
    document: { createElement, addEventListener() {} },
    setTimeout, clearTimeout,
    async fetch(url, options = {}) {
      if (options.method) writes.push([options.method, url, JSON.parse(options.body)])
      return { ok: true, json: async () => data[url.slice(root.length)] }
    },
  }
  client.runInNewContext(sandbox)
  sandbox.pluginCtx = { get: (name) => services[name] }
  sandbox.activePet = { visual: visualSync.create({ save: sandbox.saveConfig, refresh() {} }) }
  function component(type, props) {
    const slots = []
    return () => {
      state = slots
      cursor = 0
      effects.length = 0
      return nodes(type(props))
    }
  }
  const render = component(sandbox.PetsSection)
  async function open(label) {
    const tree = render()
    const tabs = primitives?.SegmentedTabs && tree.find(n => n.type === primitives.SegmentedTabs)
    if (tabs) tabs.props.onChange(tabs.props.items.find(item => item.label === label).value)
    else button(tree, label).onClick()
    render()
    for (const effect of effects) {
      const cleanup = effect()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
    }
    await setImmediate()
    return render()
  }
  return { sandbox, component, render, open, writes, close() { for (const run of cleanups.splice(0)) run() } }
}

test('新旧宿主保留宠物管理入口，插件详情按完整包名复用同一设置页', () => {
  for (const [modern, bundle] of [[false, 'dsh-pet-remielle'], [true, 'dsh-pet-remielle'], [true, '@example/dsh-pet-remielle']]) {
    const { sandbox, component } = load({ bundle })
    const entries = new Map()
    const slots = {
      inject(name, register) { if (modern || name === 'settings.section') return register() },
      register(options, render) {
        assert.ok(!entries.has(options.name))
        entries.set(options.name, { ...options, render })
      },
    }
    sandbox.registerSettingsSlots(modern
      ? { inject(names, callback) { callback({ get: (name) => name === 'slots' ? slots : undefined, effect: (run) => run() }) } }
      : { slots })
    const section = entries.get('settings.section')
    assert.equal(section.label(), '宠物管理')
    assert.equal(section.render, sandbox.PetsSection)
    assert.equal(entries.size, modern ? 2 : 1)
    if (!modern) continue
    const detail = entries.get('plugins.bundle.config')
    assert.equal(detail.key, bundle)
    assert.equal(detail.render({ view: 'summary' }), null)
    const page = detail.render({ view: 'page' })
    assert.equal(page.type, section.render)
    const tree = component(page.type, page.props)()
    assert.ok(!tree.some(({ type }) => type === 'h3'))
    assert.deepEqual(tree.filter(({ type, props }) => type === 'button' && props.key).map(({ children }) => children[0]),
      ['外观', '宠物', '行为', '桌面悬浮', '关于'])
  }
})

test('同步配置字段按订阅更新并释放，缺值用表单补全，不读取或写入密钥', async () => {
  const listeners = new Set()
  const subscribe = fn => { listeners.add(fn); return () => listeners.delete(fn) }
  let scale = 1.25
  const form = { subscribe, getSnapshot: () => ({ status: 'ready', writable: true, value: { mirror: true, scale: 1, platformToken: 'private' } }) }
  const { sandbox, writes } = load({ services: { configForms: { get: () => form } } })
  sandbox.syncedSettings = {
    scale: { get: () => scale, subscribe }, mirror: { getSnapshot: () => undefined, subscribe },
    get platformToken() { throw new Error('不应访问密钥字段') },
  }
  const seen = []
  const off = sandbox.watchSettings((value, writable) => seen.push([{ ...value }, writable]))
  assert.equal(listeners.size, 3)
  scale = 1.75
  for (const fn of [...listeners].slice(1)) fn()
  assert.deepEqual(seen, [[{ scale: 1.25, mirror: true }, true], [{ scale: 1.75, mirror: true }, true]])
  off()
  assert.equal(listeners.size, 0)
  assert.equal(await sandbox.patchConfigFields({ platformToken: 'test' }), false)
  assert.deepEqual(writes, [])
})

test('表单服务拒绝访问时不回退到 HTTP 写入，卸载后也不再写入', async () => {
  const { sandbox, writes } = load({ services: { get configForms() { throw new Error('拒绝访问') } } })
  const seen = []
  const off = sandbox.watchSettings((_, writable) => seen.push(writable))
  assert.deepEqual(seen, [false])
  assert.equal(await sandbox.patchConfigFields({ mirror: true }), false)
  off()
  sandbox.pluginCtx = null
  assert.equal(await sandbox.patchConfigFields({ mirror: true }), false)
  assert.deepEqual(writes, [])
})

test('无表单时仅用 HTTP 补充缺失的普通字段，后续同步仍以订阅为准', async () => {
  const { sandbox } = load({ config: { mirror: false, scale: 1.5, platformToken: 'private' } })
  let update
  let mirror = true
  sandbox.syncedSettings = { mirror: { get: () => mirror, subscribe(fn) { update = fn } } }
  const seen = []
  const off = sandbox.watchSettings(value => {
    seen.push({ ...value })
    value.mirror = false
  })
  await setImmediate()
  assert.deepEqual(seen.at(-1), { mirror: true, scale: 1.5 })
  mirror = false
  update()
  assert.deepEqual(seen.at(-1), { mirror: false, scale: 1.5 })
  off()
})

test('设置页走固定命名空间，拒写回滚，关联开关原子写入，权限撤回后禁止 HTTP 兜底', async () => {
  const calls = []
  const state = { status: 'ready', writable: true, value: { enabled: true, showBubbleUsage: false, showBubbleStatus: true } }
  let update
  const form = {
    getSnapshot: () => state,
    subscribe(listener) { update = listener },
    async set(...args) { calls.push(args); return false },
    async mutate(ops) { calls.push(structuredClone(ops)); return true },
  }
  const namespaces = []
  const configForms = { get: ns => { namespaces.push(ns); return form } }
  const { sandbox, render, open, writes } = load({ bundle: '@fork/dsh-pet-remielle', services: { configForms } })
  await open('行为')
  const control = label => render().find(n => n.type?.name === 'Switch' && n.props.label === label).props
  control('启用桌宠').onChange(false)
  assert.equal(control('启用桌宠').checked, false)
  await setImmediate()
  assert.equal(control('启用桌宠').checked, true)
  assert.ok(render().some(n => n.props.role === 'alert'))
  control('状态').onChange(false)
  await setImmediate()
  assert.deepEqual(calls, [['enabled', false], [
    { op: 'set', path: ['showBubbleStatus'], value: false },
    { op: 'set', path: ['showBubble'], value: false },
  ]])
  for (const status of ['ready', 'unavailable']) {
    Object.assign(state, { status, writable: status === 'unavailable' })
    update()
    assert.equal(control('启用桌宠').disabled, true)
    assert.equal(await sandbox.patchConfig('enabled', false), false)
  }
  Object.assign(state, { status: 'ready', writable: true })
  form.set = async () => { throw new Error('offline') }
  assert.equal(await sandbox.patchConfig('enabled', false), false)
  assert.equal(calls.length, 2)
  assert.deepEqual([...new Set(namespaces)], ['dsh-pet-remielle'])
  assert.deepEqual(writes, [])
})

test('外部更改先到同步字段时，立即重置布局也要等表单修订号跟上', async () => {
  const state = { status: 'ready', writable: true, value: { bubbleMaxWidth: 440 }, revision: 4 }
  const read = Promise.withResolvers()
  const revisions = []
  const form = {
    getSnapshot: () => state,
    async mutate() { revisions.push(state.revision); return true },
  }
  const configForms = {
    get: () => form,
    describe: () => ({ ensure({ refresh }) { assert.equal(refresh, true); return read.promise } }),
  }
  const { sandbox, writes } = load({ services: { configForms } })
  sandbox.syncedSettings = { bubbleMaxWidth: { get: () => 370 } }
  const saving = sandbox.patchConfigFields(bubbleTitle.layoutDefaults)
  assert.deepEqual(revisions, [])
  state.revision = 5
  state.value.bubbleMaxWidth = 370
  read.resolve()
  assert.equal(await saving, true)
  assert.deepEqual(revisions, [5])
  assert.deepEqual(writes, [])
})

test('0.3 先收到同步字段时等修订号；通知缺失、超时、撤权或取消后不补写', async context => {
  const clock = context.mock.timers
  clock.enable({ apis: ['setTimeout'] })
  for (const mode of ['ready', 'timeout', 'denied', 'aborted']) {
    const state = { status: 'ready', writable: true, value: { mirror: false }, revision: 4 }
    const changes = new Set()
    const sent = []
    const form = {
      getSnapshot: () => state,
      subscribe(fn) { changes.add(fn); return () => changes.delete(fn) },
      async set() { sent.push(state.revision); return true },
    }
    const configForms = { get: () => form, describe: () => ({ async ensure() {} }) }
    const { sandbox, writes } = load({ services: { configForms } })
    const controller = new AbortController()
    sandbox.pluginCtx.fiber = { signal: controller.signal }
    sandbox.syncedSettings = { mirror: { get: () => true } }
    const result = sandbox.patchConfig('mirror', false)
    await setImmediate()
    assert.equal(changes.size, 1)
    assert.deepEqual(sent, [])
    if (mode === 'aborted') controller.abort()
    if (mode === 'timeout') clock.tick(4001)
    Object.assign(state, { revision: 5, writable: mode !== 'denied', value: { mirror: true } })
    for (const notify of changes) notify()
    assert.equal(await result, mode === 'ready')
    assert.deepEqual(sent, mode === 'ready' ? [5] : [])
    assert.equal(changes.size, 0)
    assert.deepEqual(writes, [])
  }
})

test('表单先接受上次写入时，同步字段单独追上也能继续写入并释放订阅', async () => {
  const formChanges = new Set(), fieldChanges = new Set()
  const subscribe = listeners => fn => { listeners.add(fn); return () => listeners.delete(fn) }
  const sent = []
  const form = {
    getSnapshot: () => ({ status: 'ready', writable: true, value: { scale: 1.5 } }),
    subscribe: subscribe(formChanges),
    async set(...args) { sent.push(args); return true },
  }
  const { sandbox } = load({ services: { configForms: { get: () => form } } })
  let scale = 1
  sandbox.syncedSettings = { scale: { get: () => scale, subscribe: subscribe(fieldChanges) } }
  const saving = sandbox.patchConfig('mirror', true)
  await setImmediate()
  assert.deepEqual(sent, [])
  assert.equal(formChanges.size, 1)
  scale = 1.5
  for (const notify of fieldChanges) notify()
  assert.equal(await saving, true)
  assert.deepEqual(sent, [['mirror', true]])
  assert.equal(formChanges.size + fieldChanges.size, 0)
})

test('同步字段和表单交错更新不会回退其它字段', () => {
  const state = { status: 'ready', writable: true, value: { scale: 1, mirror: false } }
  let scale = 1, onScale, onForm, last
  const form = { getSnapshot: () => state, subscribe(fn) { onForm = fn } }
  const { sandbox } = load({ services: { configForms: { get: () => form } } })
  sandbox.syncedSettings = { scale: { get: () => scale, subscribe(fn) { onScale = fn } }, mirror: { get: () => false } }
  sandbox.watchSettings(next => { last = { ...next } })
  scale = 1.5
  onScale()
  state.value = { scale: 1, mirror: true }
  onForm()
  assert.deepEqual(last, { scale: 1.5, mirror: true })
  scale = 2
  onScale()
  assert.deepEqual(last, { scale: 2, mirror: true })
})

test('首次读取表单期间等待就绪，Fiber 取消后不会补写旧位置', async () => {
  const state = { status: 'loading', writable: false }
  const listeners = new Set()
  const calls = []
  const form = {
    getSnapshot: () => state,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    async mutate(ops) { calls.push(structuredClone(ops)); return true },
  }
  const { sandbox, writes } = load({ services: { configForms: { get: () => form } } })
  const controller = new AbortController()
  sandbox.pluginCtx.fiber = { signal: controller.signal }
  const before = sandbox.patchConfigFields({ posX: 1, posY: 2 })
  assert.equal(listeners.size, 1)
  controller.abort()
  assert.equal(await before, false)
  assert.equal(listeners.size, 0)
  sandbox.pluginCtx.fiber = {}
  const after = sandbox.patchConfigFields({ posX: null, posY: null })
  Object.assign(state, { status: 'ready', writable: true })
  for (const fn of listeners) fn()
  assert.equal(await after, true)
  assert.equal(listeners.size, 0)
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0].value, null)
  assert.deepEqual(writes, [])
})

test('官方 Switch 和 Modal 支持可访问名称，精简宿主仍可打开与关闭说明', () => {
  const primitives = { Switch: () => {}, Button: () => {}, Modal: () => {} }
  const modern = load({ primitives }).sandbox
  assert.equal(modern.Switch({ checked: true, label: '镜像' }).type, primitives.Switch)
  const close = () => {}
  const dialog = modern.TokenHelp({ close })
  assert.equal(dialog.type, primitives.Modal)
  assert.equal(dialog.props.footer.type, primitives.Button)
  assert.equal(dialog.props.onClose, close)
  const legacy = load().sandbox
  assert.equal(legacy.Switch({ label: '镜像' }).props['aria-label'], '镜像')
  assert.equal(legacy.TokenHelp({ close }).props.onClick, close)
})

test('宠物卡片可以双击改名，缺图宠物有提示且不能切为当前', async () => {
  const pets = [
    { id: 'remielle', name: '当前', enabled: true, available: true, complete: true },
    { id: 'broken', name: '缺图', enabled: false, available: true, complete: false },
  ]
  const { open, component, writes } = load({ pets: { activePetId: 'remielle', pets } })
  const tree = await open('宠物')
  const labels = tree.flatMap(({ children }) => children)
  assert.ok(labels.includes('已启用') && labels.includes('缺图（需 01–06 齐全）'))
  assert.ok(!labels.includes('设为当前'))
  const rename = tree.find(({ type, props }) => type.name === 'RenameButton' && props.pet.id === 'remielle')
  const render = component(rename.type, rename.props)
  render()[0].props.onDoubleClick()
  render().find(({ type }) => type === 'input').props.onChange({ target: { value: ' 新名字 ' } })
  button(render(), '保存').onClick()
  assert.deepEqual(writes, [['PATCH', root + 'pets/remielle', { name: '新名字' }]])
})

test('官方分段标签关联五个面板，新增和改名复用官方输入框', async () => {
  const primitives = { SegmentedTabs() {}, SettingsValueField() {}, Input() {} }
  const pet = { id: 'remielle', name: '当前', enabled: true, available: true, complete: true }
  const { open, component } = load({ primitives, pets: { activePetId: pet.id, pets: [pet] } })
  const tree = await open('宠物')
  const tabs = tree.find(n => n.type === primitives.SegmentedTabs).props
  assert.equal(tabs.items.length, 5)
  assert.equal(tabs.value, 'pets')
  for (const item of tabs.items) {
    const panel = tree.find(n => n.props.role === 'tabpanel' && n.props.id === item.panelId)
    assert.equal(panel.props['aria-labelledby'], item.id)
    assert.equal(panel.props.hidden, item.value !== tabs.value)
  }
  const add = tree.find(n => n.type.name === 'AddPetForm')
  const render = component(add.type, add.props)
  const fields = () => render().filter(n => n.type === primitives.SettingsValueField)
  assert.deepEqual(fields().map(n => n.props.label), ['ID', '名称'])
  fields()[0].props.onEdit('-bad')
  assert.equal(fields()[0].props.invalid, true)
  const rename = tree.find(n => n.type.name === 'RenameButton')
  const edit = component(rename.type, rename.props)
  edit()[0].props.onDoubleClick()
  assert.equal(edit().find(n => n.type === primitives.Input).props.value, pet.name)
})

test('官方密钥字段只编辑草稿，保存走凭据中心，设置拒写用官方提示', async () => {
  const primitives = { SegmentedTabs() {}, SettingsSecretField() {}, Tooltip() {}, Toast() {} }
  const value = { usageMode: 'token', showBubbleUsage: true, enabled: true }
  const form = { getSnapshot: () => ({ value, writable: true, status: 'ready' }), set: async () => false }
  const saved = []
  const credentials = {
    describe: async () => ({ ok: true, value: { configured: true, writable: true } }),
    async set(...args) { saved.push(args); return { ok: true } },
  }
  const services = { configForms: { get: () => form }, 'remote:credentials': credentials }
  const { open, render, writes } = load({ primitives, services })
  const tree = await open('行为')
  assert.ok(tree.find(n => n.type === primitives.Tooltip).props.label.includes('如何获取'))
  const secret = () => render().find(n => n.type === primitives.SettingsSecretField).props
  assert.equal(secret().text, '')
  assert.equal(secret().configured, true)
  secret().onEdit('draft')
  assert.deepEqual(saved, [])
  button(render(), '保存').onClick()
  await setImmediate()
  assert.deepEqual(saved, [['DEEPSEEK_PLATFORM_TOKEN', 'draft']])
  assert.equal(secret().text, '')
  render().find(n => n.props.label === '启用桌宠' && n.type.name === 'Switch').props.onChange(false)
  await setImmediate()
  const notice = render().find(n => n.type === primitives.Toast)
  assert.match(notice.props.text, /未保存/)
  notice.props.onDone()
  assert.ok(!render().some(n => n.type === primitives.Toast))
  assert.deepEqual(writes, [])
})

test('凭据中心优先使用冒号服务，保留点号服务和父服务属性回退', () => {
  const services = { 'remote:credentials': {}, 'remote.credentials': {}, remote: { credentials: {} } }
  const { sandbox } = load({ services })
  assert.equal(sandbox.credentialsService(), services['remote:credentials'])
  Object.defineProperty(services, 'remote:credentials', { get() { throw new Error('未知服务') } })
  assert.equal(sandbox.credentialsService(), services['remote.credentials'])
  delete services['remote.credentials']
  assert.equal(sandbox.credentialsService(), services.remote.credentials)
})

test('平台令牌仅显式写入凭据中心，拒绝时保留输入，缺少服务时隐藏输入', async () => {
  const config = { usageMode: 'token', showBubbleUsage: true }
  const password = (tree) => tree.find(({ props }) => props.type === 'password')
  const missing = await load({ config }).open('行为')
  assert.equal(password(missing), undefined)
  assert.ok(missing.some(({ children }) => String(children[0]).includes('无法在这里配置平台令牌')))
  const saved = []
  const credentials = {
    describe: async () => ({ ok: true, value: { configured: true, writable: true } }),
    async set(...args) {
      saved.push(args)
      return { ok: false, error: { message: '凭据中心只读' } }
    },
  }
  const { open, render, writes } = load({ config, services: { 'remote:credentials': credentials } })
  const tree = await open('行为')
  assert.equal(button(tree, '清除').disabled, false)
  assert.equal(button(tree, '保存').disabled, true)
  password(tree).props.onChange({ target: { value: 'draft' } })
  assert.deepEqual(saved, [])
  const save = button(render(), '保存')
  assert.equal(save.disabled, false)
  save.onClick()
  await setImmediate()
  const failed = render()
  assert.deepEqual(saved, [['DEEPSEEK_PLATFORM_TOKEN', 'draft']])
  assert.equal(password(failed).props.value, 'draft')
  assert.ok(failed.some(({ props, children }) => props.role === 'alert' && children.includes('凭据中心只读')))
  assert.deepEqual(writes, [])
})

test('桌面运行期间锁住两个清理入口，停止后只允许清理存在的目录', async () => {
  const cache = { exists: true, path: '/cache', bytes: 1024, files: 1 }
  const userData = { ...cache, path: '/profile' }
  for (const [desktopRunning, exists, disabled] of [
    [true, true, [true, true]], [false, false, [false, true]], [false, true, [false, false]],
  ]) {
    const { open } = load({ runtime: { desktopRunning, cache, userData: { ...userData, exists } } })
    const tree = await open('桌面悬浮')
    const actions = tree.filter(({ type, children }) => type === 'button' && children[0] === '清除')
    assert.deepEqual(actions.map(({ props }) => props.disabled), disabled)
  }
})

test('锁定位置的标签只包含开关，重置按钮独立于标签', async () => {
  const { open, sandbox } = load()
  const tree = await open('行为')
  const field = tree.find(n => n.type === sandbox.Field && n.props.label === '锁定位置')
  const row = sandbox.Field({ ...field.props, children: field.children[0] })
  assert.equal(row.type, 'div')
  assert.equal(row.children[0].type, 'label')
  assert.equal(row.children[0].children[1].type, sandbox.Switch)
  assert.equal(row.children[1].children[0], '重置位置')
})

function appearanceSlider(render, label) {
  const field = render().find(node => node.type.name === 'Field' && node.props.label === label)
  return field.children[0].props
}

async function openAppearance(context) {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const requests = []
  let notify
  const state = { status: 'ready', writable: true, value: { scale: 1, opacity: 1 } }
  const form = {
    subscribe(listener) { notify = listener },
    getSnapshot: () => state,
    set(key, value) { return this.mutate([{ path: [key], value }]) },
    mutate(ops) {
      const request = Promise.withResolvers()
      requests.push({ patch: Object.fromEntries(ops.map(op => [op.path[0], op.value])), ...request })
      return request.promise
    },
  }
  const { sandbox, open, render, close, writes } = load({ services: { configForms: { get: () => form } } })
  await open('外观')
  context.after(close)
  return {
    render, state, notify, requests, writes, visual: sandbox.activePet.visual,
    scale: () => appearanceSlider(render, '角色大小'), opacity: () => appearanceSlider(render, '透明度'),
  }
}

test('面板和滚轮合并排队，双项拒写后回退并提示，滞后表单不能覆盖宿主状态', async context => {
  const { visual, scale, opacity, state, notify, requests, render, writes } = await openAppearance(context)
  visual.edit('scale', 0.55)
  assert.equal(scale().value, 0.55)
  context.mock.timers.tick(200)
  await setImmediate()
  scale().onChange({ target: { value: 0.9 } })
  context.mock.timers.tick(250)
  scale().onChange({ target: { value: 1.25 } })
  opacity().onChange({ target: { value: 0.65 } })
  opacity().onPointerUp()
  opacity().onBlur()
  state.value = { scale: 0.55, opacity: 0.8 }
  notify()
  assert.equal(scale().value, 1.25)
  assert.equal(opacity().value, 0.65)
  assert.equal(requests.length, 1)
  requests[0].resolve(true)
  await setImmediate()
  assert.deepEqual(requests.map(r => r.patch), [{ scale: 0.55 }, { scale: 1.25, opacity: 0.65 }])
  requests[1].resolve(false)
  await setImmediate()
  assert.equal(scale().value, 0.55)
  assert.equal(opacity().value, 0.8)
  assert.ok(render().some(n => n.props.role === 'alert'))
  assert.deepEqual(writes, [])
  const afterSave = visual.beginRead()
  afterSave({ visualRevision: 2, scale: 0.55, opacity: 0.8 })
  visual.receive({ visualRevision: 3, scale: 0.8, opacity: 0.9 })
  state.value.mirror = true
  notify()
  assert.equal(scale().value, 0.8)
  assert.equal(opacity().value, 0.9)
})

test('桌面和面板交替保存只写有效字段，修订冲突和同值写入都不回跳', async context => {
  const config = { scale: 1, opacity: 1 }
  const { routes, settings } = startHost(context, {}, config)
  let now = performance.now()
  context.mock.method(performance, 'now', () => ++now)
  const submit = async (url, method, body) => {
    const res = await invoke(routes.get(url), method, body)
    return { ok: res.status === 200, json: async () => res.body }
  }
  const desktop = visualSync.create({
    save: (patch, _, visualEdit) => submit(CONFIG_ENDPOINT, 'PATCH', { ...patch, visualEdit }),
  })
  const state = { status: 'ready', writable: true, revision: 1, value: config }
  const calls = []
  let hold = Promise.withResolvers()
  const form = {
    getSnapshot: () => state,
    async mutate(ops, revision) {
      const patch = Object.fromEntries(ops.map(op => [op.path[0], op.value]))
      calls.push([revision, patch])
      await hold.promise
      if (revision !== state.revision) return false
      settings.update('dsh-pet-remielle', patch)
      state.revision++
      return true
    },
  }
  const { sandbox } = load({ services: { configForms: { get: () => form } } })
  const requests = []
  sandbox.fetch = (url, { method, body }) => {
    requests.push(url)
    return submit(url, method, JSON.parse(body))
  }
  const panel = sandbox.activePet.visual
  const initial = (await invoke(routes.get(STATE_ENDPOINT))).body
  // 只启动两端的同步逻辑，不在测试中拉起本机悬浮窗。
  for (const client of [panel, desktop]) client.receive({ ...initial, desktopMode: true })
  desktop.wheel(-120)
  panel.edit('scale', 1.25)
  const saving = panel.flush()
  await setImmediate()
  desktop.edit('opacity', 0.6)
  const pending = desktop.flush()
  await setImmediate()
  // 旧缩放被剔除，但透明度已生效。面板落盘前不能闪回原始大小。
  assert.deepEqual(config, { scale: 1, opacity: 0.6 })
  assert.equal(desktop.getSnapshot().scale, 1.05)
  state.revision++
  hold.resolve()
  await Promise.all([saving, pending])
  assert.deepEqual(calls, [[1, { scale: 1.25 }], [2, { scale: 1.25 }]])
  assert.deepEqual(desktop.getSnapshot(), { scale: 1.25, opacity: 0.6 })

  // 面板已获准写入时，桌面滚轮往返到原值。这次同值写入本身不会推进 DSH 修订。
  hold = Promise.withResolvers()
  panel.edit('scale', 0.95)
  const earlier = panel.flush()
  await setImmediate()
  desktop.wheel(-120)
  desktop.wheel(120)
  const later = desktop.flush()
  await setImmediate()
  hold.resolve()
  await Promise.all([earlier, later])
  assert.deepEqual(config, { scale: 1.25, opacity: 0.6 })
  panel.receive({ ...(await invoke(routes.get(STATE_ENDPOINT))).body, desktopMode: true })
  assert.deepEqual(panel.getSnapshot(), config)
  assert.deepEqual(desktop.getSnapshot(), config)

  // 表单拒写但修订未变化，不能重试或转走配置接口。
  let denied = 0
  form.mutate = () => { denied++; return false }
  panel.edit('opacity', 0.9)
  await panel.flush()
  assert.equal(denied, 1)
  assert.ok(requests.every(url => url === VISUAL_ORDER_ENDPOINT))
  assert.equal(panel.getSnapshot().opacity, 0.6)
})

test('外观排序拒绝旧宿主、其他字段和异常时间，断线的表单不会永久阻塞桌面', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const config = { scale: 1 }
  const { routes } = startHost(context, {}, config)
  const { bootId } = (await invoke(routes.get(STATE_ENDPOINT))).body
  const order = routes.get(VISUAL_ORDER_ENDPOINT)
  const edit = { bootId, stamps: { scale: 1 } }
  for (const bad of [
    { ...edit, bootId: 'old' },
    { bootId, stamps: { mirror: 1 } },
    { bootId, stamps: { scale: Number.MAX_SAFE_INTEGER } },
  ]) {
    assert.equal((await invoke(order, 'POST', bad)).status, 400)
  }
  assert.equal((await invoke(order, 'POST', edit)).status, 200)
  const pending = invoke(routes.get(CONFIG_ENDPOINT), 'PATCH', { scale: 1.5, visualEdit: { bootId, stamps: { scale: 2 } } })
  await setImmediate()
  assert.equal(config.scale, 1)
  context.mock.timers.tick(30000)
  assert.equal((await pending).status, 200)
  assert.deepEqual(config, { scale: 1.5 })
})

test('设置面板撤销写入权限后不补写尚未发出的外观值', async context => {
  const { scale, state, notify, requests, writes } = await openAppearance(context)
  scale().onChange({ target: { value: 1.65 } })
  state.writable = false
  notify()
  assert.equal(scale().disabled, true)
  state.writable = true
  notify()
  context.mock.timers.tick(250)
  await setImmediate()
  assert.equal(scale().value, 1)
  assert.equal(requests.length, 0)
  assert.deepEqual(writes, [])
})

test('拖动结束、按键释放、失焦或关闭时只写一次，外观两项合并，卸载不补写', async context => {
  const clock = context.mock.timers
  clock.enable({ apis: ['setTimeout'] })
  for (const event of ['onPointerUp', 'onKeyUp', 'onBlur', 'close', 'unload']) {
    const { open, render, sandbox, close, writes } = load()
    const tree = await open('外观')
    const width = tree.find(n => n.props['aria-label'] === '最大宽度').props
    width.onChange({ target: { value: '370' } })
    appearanceSlider(render, '角色大小').onChange({ target: { value: 1.35 } })
    const opacity = appearanceSlider(render, '透明度')
    opacity.onChange({ target: { value: 0.35 } })
    if (event === 'unload') sandbox.pluginGoneDone = true
    width[event]?.()
    opacity[event]?.()
    close()
    await setImmediate()
    clock.tick(300)
    await setImmediate()
    const patches = writes.map(entry => entry[2])
    assert.deepEqual(patches.filter(p => 'bubbleMaxWidth' in p), event === 'unload' ? [] : [{ bubbleMaxWidth: 370 }])
    assert.deepEqual(patches.filter(p => !('bubbleMaxWidth' in p)), event === 'unload' ? [] : [{ scale: 1.35, opacity: 0.35 }])
  }
})

test('气泡设置合并滑块写入，支持关闭、常驻、独立宽高和重置', async (context) => {
  const clock = context.mock.timers
  clock.enable({ apis: ['setTimeout'] })
  const { open, render, writes } = load({ config: { showBubble: false, showBubbleStatus: false, showBubbleUsage: false } })
  await open('行为')
  const drag = (value) => {
    const slider = render().find(({ props }) => props.type === 'range' && props.max === 120)
    slider.props.onChange({ target: { value: String(value) } })
  }
  drag(30)
  clock.tick(250)
  drag(45)
  clock.tick(200)
  drag(120)
  clock.tick(249)
  assert.equal(writes.length, 1)
  clock.tick(1)
  drag(0)
  clock.tick(250)
  assert.deepEqual(writes, [
    ['PATCH', root + 'config', { showBubble: true, bubbleIdleSec: 30, showBubbleStatus: true }],
    ['PATCH', root + 'config', { showBubble: true, bubbleIdleSec: 0 }],
    ['PATCH', root + 'config', { showBubble: false }],
  ])
  await open('外观')
  const control = label => render().find(({ props }) => props['aria-label'] === label).props
  const change = (label, value) => control(label).onChange({ target: { value } })
  assert.equal(control('最大宽度').value, 440)
  change('气泡宽度', 'fixed')
  change('固定宽度', 320)
  change('上下留白', 12)
  clock.tick(250)
  assert.deepEqual(writes.slice(3).map(write => write[2]), [
    { bubbleAutoWidth: false }, { bubbleFixedWidth: 320 }, { bubblePaddingY: 12 },
  ])
  change('气泡高度', 'fixed')
  change('固定高度', 110)
  button(render(), '恢复气泡宽高默认值').onClick()
  clock.tick(250)
  assert.equal(control('上下留白').value, 10)
  assert.equal(control('气泡宽度').value, 'auto')
  assert.deepEqual(writes.at(-1)[2], bubbleTitle.layoutDefaults)
})

test('更新说明安全渲染，超时日志保持纯文本且手动更新打开本包仓库', async () => {
  const notes = '**修复** <img src=x>'
  const { open, render, sandbox } = load({ check: { ok: true, latest: '1.0.0', notes } })
  button(await open('关于'), '检查更新').onClick()
  await setImmediate()
  const about = render()
  const description = about.find(({ props }) => props.dangerouslySetInnerHTML)
  assert.equal(description.props.dangerouslySetInnerHTML.__html, markdown.renderMarkdown(notes))
  button(about, '一键更新').onClick()
  sandbox.failUpdate('[timeout] <img src=x>')
  const card = nodes(sandbox.updCard)
  const log = card.find(({ type }) => type === 'pre')
  assert.match(log.children[0], /<img src=x>[\s\S]*下载超时.*手动更新/)
  assert.equal(log.innerHTML, undefined)
  const opened = []
  sandbox.window.open = (...args) => opened.push(args)
  card.find(({ children }) => children[0] === '手动更新（GitHub）').click()
  assert.deepEqual(opened, [[manifest.repository.url.replace(/\.git$/, ''), '_blank']])
})
