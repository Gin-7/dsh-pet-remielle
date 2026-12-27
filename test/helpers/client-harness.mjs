import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

export const CLIENT = new URL('../../lib/client.js', import.meta.url)
export const CLIENT_CORE = new URL('../../src/client.core.js', import.meta.url)
const loadClient = new Function('window', 'document', 'EventSource', 'fetch', 'navigator', 'Blob', readFileSync(CLIENT, 'utf8'))

export function createHarness(initialCurrent = 'other', autoSelect = true, snapshotItems = {}, withLayout = true, services = {}) {
  const elements = []
  const fetches = []
  const opened = []
  const timers = []
  const cleanups = []
  let nextTimer = 0
  const styleWrites = []
  let current = initialCurrent
  const sessionListeners = new Set()
  const intervals = new Map()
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
  const conversationFrame = {
    getAttribute(name) { return name === 'data-conversation-session' ? current : '' },
  }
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
      return sel === '[data-conversation-session]' ? conversationFrame : null
    },
    querySelectorAll(sel) {
      if (sel === '[data-conversation-session]') return [conversationFrame]
      if (sel === '[data-rm2-pet-root]') {
        return elements.filter((node) => node.attrs && 'data-rm2-pet-root' in node.attrs && !node.removed)
      }
      return []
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
    addEventListener(name, listener) {
      const listeners = windowListeners.get(name) ?? []
      listeners.push(listener)
      windowListeners.set(name, listeners)
    },
    removeEventListener(name, listener) {
      windowListeners.set(name, (windowListeners.get(name) ?? []).filter((entry) => entry !== listener))
    },
    setInterval(listener, ms) {
      const id = ++nextTimer
      intervals.set(id, { listener, ms })
      return id
    },
    clearInterval(id) { intervals.delete(id) },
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
  const react = { createElement: (type, props, ...children) => ({ type, props, children }), Fragment: Symbol('Fragment') }
  const moduleExports = window.factory((id) => {
    if (id === 'react') return react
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
      for (const listener of [...sessionListeners]) listener()
    }
  }
  const sessions = {
    list: {
      getSnapshot() {
        const byId = { ...snapshotItems }
        if (current) byId[current] = { ...byId[current], id: current, retainedBy: { mainView: 1 } }
        return { byId }
      },
      subscribe(listener) {
        sessionListeners.add(listener)
        return () => sessionListeners.delete(listener)
      },
    },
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
    on: services.on,
    get(name) {
      if (Object.hasOwn(services, name)) return services[name]
      if (name === 'uiWorkspace') return uiWorkspace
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
    for (const listener of [...sessionListeners]) listener()
  }
  function flushTitleTimers() {
    const queued = timers.splice(0)
    for (const timer of queued) {
      if (!timer.cancelled) timer.listener()
    }
  }
  function dispatchWindowEvent(name, event = {}) {
    for (const listener of windowListeners.get(name) ?? []) listener(event)
  }
  function tickInterval(ms) {
    for (const entry of [...intervals.values()]) if (entry.ms === ms) entry.listener()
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
    applyAgain: () => moduleExports.apply(makeCtx()),
    emitRemote: (name, ...args) => { for (const sub of [...remoteSubs]) if (sub.name === name) sub.cb(...args) },
    remoteSubs, roots: () => body.children.filter((child) => child.attrs && 'data-rm2-pet-root' in child.attrs && !child.removed).length,
    beacons, card, click, dispatchDocumentEvent, dispatchWindowEvent, tickInterval,
    dispose: () => { for (const cleanup of cleanups.splice(0).reverse()) cleanup() },
    elements, fetches, navigator: navigatorStub, opened, pollState, react, select, send,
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
