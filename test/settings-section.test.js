import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { Script } from 'node:vm'
import markdown from '../src/markdown.cjs'
import bubbleTitle from '../src/bubble-title.cjs'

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

function load({ bundle = manifest.name, services = {}, ...responses } = {}) {
  const data = { pets: { pets: [] }, config: {}, ...responses }
  const writes = []
  const effects = []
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
    useEffect(effect) { effects.push(effect) },
  }
  const sandbox = {
    module: {}, require(name) { assert.equal(name, 'react'); return React },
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
    button(render(), label).onClick()
    render()
    for (const effect of effects) effect()
    await setImmediate()
    return render()
  }
  return { sandbox, component, render, open, writes }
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
