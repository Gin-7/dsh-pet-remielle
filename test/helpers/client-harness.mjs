import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

export const CLIENT = new URL('../../lib/client.js', import.meta.url)
export const CLIENT_CORE = new URL('../../src/client.core.js', import.meta.url)
const loadClient = new Function('window', 'document', 'EventSource', 'fetch', 'navigator', 'Blob', readFileSync(CLIENT, 'utf8'))

export function createHarness(initialCurrent = 'other', autoSelect = true, snapshotItems = [], modernNavigation = false, withLayout = true, services = {}) {
  const elements = []
  const fetches = []
  const opened = []
  const timers = []
  const cleanups = []
  let nextTimer = 0
  const styleWrites = []
  let current = initialCurrent
  let sessionListener
  let stream
  let visibilityState = 'visible'
  let focused = true
  let activePanelId = null
  const documentListeners = new Map()

  function element(tag = 'div') {
    let node
    const state = {
      tag,
      children: [],
      listeners: new Map(),
      style: new Proxy({}, {
        set(target, key, value) {
          styleWrites.push({ element: node, key, value })
          target[key] = value
          return true
        },
      }),
      dataset: {},
      attrs: {},
      // 显式初始化：proxy 对未知键会返回函数，!node.removed 会恒为 false。
      removed: false,
      className: '',
      textContent: '',
      parentNode: null,
    }
    node = new Proxy(state, {
      get(target, key) {
        if (key in target) return target[key]
        if (key === 'appendChild') return (child) => {
          child.parentNode = node
          target.children.push(child)
          return child
        }
        if (key === 'remove') return () => {
          if (!target.parentNode) return
          target.parentNode.children = target.parentNode.children.filter((child) => child !== node)
          // 不清 parentNode：既有用例会在移除后回溯 parentNode 断言兄弟节点；
          // 用 removed 标记表示已摘除，供 roots/querySelectorAll 过滤。
          target.removed = true
        }
        if (key === 'addEventListener') return (name, listener) => {
          const listeners = target.listeners.get(name) ?? []
          listeners.push(listener)
          target.listeners.set(name, listeners)
        }
        if (key === 'setAttribute') return (name, value) => { target.attrs[name] = value === undefined ? '' : value }
        if (key === 'contains') return () => true
        if (key === 'getBoundingClientRect') return () => ({ left: 0, top: 0, width: 180, height: 180 })
        if (key === 'scrollWidth' || key === 'offsetWidth') {
          const own = String(target.textContent || '').length * 12
          const children = target.children.reduce((total, child) => total + Number(child.scrollWidth || 0), 0)
          return Math.max(own, children, 16)
        }
        if (key === 'offsetHeight' || key === 'clientHeight') return 68
        if (key === 'classList') return {
          add(name) { if (!target.className.includes(name)) target.className += ` ${name}` },
          remove(name) { target.className = target.className.split(/\s+/).filter((value) => value && value !== name).join(' ') },
          toggle(name, force) {
            if (force) this.add(name)
            else this.remove(name)
          },
        }
        return () => node
      },
      set(target, key, value) {
        target[key] = value
        return true
      },
    })
    elements.push(node)
    return node
  }

  const body = element('body')
  const head = element('head')
  const allowClicks = []
  const allowBtn = {
    textContent: ' 允许一次 ',
    innerText: ' 允许一次 ',
    getAttribute() { return '' },
    click() { allowClicks.push('allow') },
  }
  const rejectBtn = {
    textContent: '拒绝',
    innerText: '拒绝',
    getAttribute() { return '' },
    click() { allowClicks.push('reject') },
  }
  const approvalPanel = {
    querySelectorAll(sel) {
      if (String(sel).includes('button')) return [rejectBtn, allowBtn]
      return []
    },
  }
  // 第二个审批面板：挂在**另一个**会话根（otherConversationFrame）下。
  //
  // 它必须带一个可点按钮。此前这里 querySelectorAll 恒返回 []，理由写的是
  // 「多面板时一个都不点，所以不需要按钮」——那个理由只对 document 级闸门成立，
  // 对会话作用域分支是致命的：根里没有可点按钮时，approvalPanels() 哪怕把别的
  // 会话根也收了进来，结果与只收当前根**完全一样**，于是
  // `if (sessionId && rootSession !== sessionId) continue` 这句删掉也测不出来
  // （变异验证：改成 if (false) continue，287 用例全绿）。按钮文案与正确那个
  // 区分开，点错根就会记成别的，断言随之报红。
  const otherAllowBtn = {
    textContent: '允许一次（other 会话）',
    innerText: '允许一次（other 会话）',
    getAttribute() { return '' },
    click() { allowClicks.push('allow-other') },
  }
  const otherApprovalPanel = {
    querySelectorAll(sel) {
      if (String(sel).includes('button')) return [otherAllowBtn]
      return []
    },
  }
  const conversationFrame = {
    getAttribute(name) { return name === 'data-conversation-session' ? current : '' },
    querySelectorAll(sel) {
      if (sel === '[data-approval-key]') return [approvalPanel]
      return []
    },
  }
  const otherConversationFrame = {
    getAttribute(name) { return name === 'data-conversation-session' ? 'other-session' : '' },
    querySelectorAll(sel) {
      if (sel === '[data-approval-key]') return [otherApprovalPanel]
      return []
    },
  }
  // 默认模拟「页面带 [data-conversation-session] 作用域」的新宿主，approvalPanels
  // 走 scoped 分支。测试可用 setApprovalDom 切成「无作用域 + document 级面板」，
  // 以覆盖那条从未被走到的 panels.length === 1 闸门。
  let scopedRoots = [otherConversationFrame, conversationFrame]
  let loosePanels = [otherApprovalPanel, approvalPanel]
  const document = {
    body,
    head,
    title: 'DSH',
    documentElement: element('html'),
    get visibilityState() { return visibilityState },
    hasFocus: () => focused,
    createElement: (tag) => element(tag),
    addEventListener(name, listener) {
      const listeners = documentListeners.get(name) ?? []
      listeners.push(listener)
      documentListeners.set(name, listeners)
    },
    removeEventListener(name, listener) {
      documentListeners.set(name, (documentListeners.get(name) ?? []).filter((entry) => entry !== listener))
    },
    querySelector(sel) {
      if (sel === 'title') return titleNode
      return sel === '[data-conversation-session]' ? conversationFrame : sel === '[data-approval-key]' ? approvalPanel : null
    },
    querySelectorAll(sel) {
      if (sel === '[data-conversation-session]') return scopedRoots
      if (sel === '[data-rm2-pet-root]') {
        return elements.filter((node) => node.attrs && 'data-rm2-pet-root' in node.attrs && !node.removed)
      }
      return sel === '[data-approval-key]' ? loosePanels : []
    },
  }
  const titleNode = {}
  class EventSourceStub {
    constructor() { stream = this }
    close() {}
  }
  const windowListeners = new Map()
  const beacons = []
  class BlobStub {
    constructor(parts) { this.parts = parts }
  }
  const navigatorStub = {
    // sendBeacon 记录请求体；测试可通过置空 sendBeacon 验证 keepalive fetch 兜底
    sendBeacon: (url, blob) => { beacons.push({ url, body: String(blob?.parts?.[0] ?? '') }); return true },
  }
  const window = {
    document,
    MutationObserver: class {
      constructor(listener) { this.listener = listener }
      observe(node) { this.node = node; node.update = this.listener }
      disconnect() { if (this.node) this.node.update = null }
    },
    __ModuleLoader__: { load(entry) { window.factory = entry.factory } },
    innerWidth: 1280,
    innerHeight: 800,
    localStorage: { setItem() {} },
    addEventListener(name, listener) {
      const listeners = windowListeners.get(name) ?? []
      listeners.push(listener)
      windowListeners.set(name, listeners)
    },
    removeEventListener(name, listener) {
      windowListeners.set(name, (windowListeners.get(name) ?? []).filter((entry) => entry !== listener))
    },
    setInterval() { return 1 },
    clearInterval() {},
    setTimeout(listener) {
      const id = ++nextTimer
      timers.push({ id, listener, cancelled: false })
      return id
    },
    clearTimeout(id) {
      const timer = timers.find((entry) => entry.id === id)
      if (timer) timer.cancelled = true
    },
    requestAnimationFrame() { return 1 },
    cancelAnimationFrame() {},
    dispatchEvent() {},
  }
  let stateResponse = { ok: true, status: 200, json: async () => null }
  const fetch = async (url, options = {}) => {
    fetches.push({ url, options })
    if (String(url).endsWith('/state')) return stateResponse
    return { ok: true, json: async () => ({ ok: true }) }
  }

  async function pollState(status, snapshot) {
    stateResponse = { ok: status === 200, status, json: async () => snapshot }
    stream.onerror()
    await new Promise(resolve => setImmediate(resolve))
  }

  loadClient(window, document, EventSourceStub, fetch, navigatorStub, BlobStub)
  const moduleExports = window.factory((id) => {
    if (id === 'react') return { createElement: () => ({}), Fragment: Symbol('Fragment') }
    throw new Error(`unexpected require: ${id}`)
  })
  const slots = {
    inject(name, callback) { callback(); return () => {} },
    register() { return () => {} },
  }
  const openSession = (sessionId) => {
    opened.push(sessionId)
    if (autoSelect) {
      current = sessionId
      sessionListener?.()
    }
  }
  const sessions = {
    list: {
      getSnapshot: () => modernNavigation
        ? { byId: { ...snapshotItems, ...(current ? { [current]: { id: current, retainedBy: { mainView: 1 } } } : {}) } }
        : { current, byId: snapshotItems },
      subscribe(listener) {
        sessionListener = listener
        return () => { if (sessionListener === listener) sessionListener = undefined }
      },
    },
    ...(modernNavigation ? {} : { open: openSession }),
  }
  const uiWorkspace = { openSession }
  const panelListeners = new Set()
  const layout = {
    panelInfo: {
      getSnapshot: () => ({ activePanelId }),
      subscribe(listener) { panelListeners.add(listener); return () => panelListeners.delete(listener) },
    },
  }
  // 官方 remote 事件的最小桩：记录订阅名，emitting 时按名回调，供插件刷新逻辑断言。
  const remoteSubs = []
  const remote = {
    $on(name, cb) {
      const entry = { name, cb }
      remoteSubs.push(entry)
      return () => {
        const i = remoteSubs.indexOf(entry)
        if (i !== -1) remoteSubs.splice(i, 1)
      }
    },
  }
  const makeCtx = () => ({
    slots,
    sessions,
    remote,
    get(name) {
      if (Object.hasOwn(services, name)) return services[name]
      if (modernNavigation && name === 'uiWorkspace') return uiWorkspace
      if (name === 'layout') return withLayout ? layout : undefined
      if (name === 'remote') return remote
      return undefined
    },
    effect: (callback) => {
      const cleanup = callback()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
      return cleanup
    },
  })
  moduleExports.apply(makeCtx())

  function send(snapshot) {
    stream.onmessage({ data: JSON.stringify(snapshot) })
  }
  function card(title) {
    const titleNode = elements.find((node) => node.className === 'rm2-pet-bubble-title' && node.textContent === title)
    assert.ok(titleNode, `missing card title ${title}`)
    return titleNode.parentNode.parentNode
  }
  function click(node) {
    const listener = node.listeners.get('click')?.[0]
    assert.ok(listener, 'missing click listener')
    listener({ preventDefault() {}, stopPropagation() {} })
  }
  function select(sessionId) {
    current = sessionId
    sessionListener?.()
  }
  function flushTitleTimers() {
    const queued = timers.splice(0)
    for (const timer of queued) {
      if (!timer.cancelled) timer.listener()
    }
  }
  function dispatchWindowEvent(name) {
    for (const listener of windowListeners.get(name) ?? []) listener({})
  }
  function dispatchDocumentEvent(name) {
    for (const listener of documentListeners.get(name) ?? []) listener({})
  }
  function setVisibility(next) {
    visibilityState = next
    dispatchDocumentEvent('visibilitychange')
  }
  function setPanelActive(next) {
    activePanelId = next ? 'plugins' : null
    for (const listener of panelListeners) listener()
  }
  function setFocus(next) {
    focused = next
    dispatchWindowEvent(next ? 'focus' : 'blur')
  }
  return {
    allowClicks, applyAgain: () => moduleExports.apply(makeCtx()),
    emitRemote: (name, ...args) => { for (const sub of [...remoteSubs]) if (sub.name === name) sub.cb(...args) },
    remoteSubs, roots: () => body.children.filter((child) => child.attrs && 'data-rm2-pet-root' in child.attrs && !child.removed).length,
    beacons, card, click, dispatchDocumentEvent, dispatchWindowEvent,
    dispose: () => { for (const cleanup of cleanups.splice(0).reverse()) cleanup() },
    elements, fetches, navigator: navigatorStub, opened, panel: approvalPanel, otherPanel: otherApprovalPanel, pollState, select, send,
    setApprovalDom(next) {
      if (Array.isArray(next.scopedRoots)) scopedRoots = next.scopedRoots
      if (Array.isArray(next.loosePanels)) loosePanels = next.loosePanels
    },
    setFocus, setPanelActive, setVisibility, styleWrites, flushTitleTimers, timerCount: () => timers.length, window,
  }
}

export const base = {
  ok: true,
  enabled: true,
  bubble: true,
  petId: 'remielle',
  mood: '06',
  opacity: 1,
  scale: 1,
  sessions: [],
}
