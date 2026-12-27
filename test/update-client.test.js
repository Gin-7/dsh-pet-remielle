import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Script } from 'node:vm'
import markdown from '../src/markdown.cjs'
import bubbleTitle from '../src/bubble-title.cjs'

const client = new Script(readFileSync(new URL('../src/client.core.js', import.meta.url), 'utf8'))
const packageName = '@example/dsh-pet-remielle'
const target = '0.5.0'
const applied = { target, ok: true, application: 'applied' }

// 运行原始客户端逻辑，替换定时器和 HTTP 请求。可独立控制主响应、进度事件和磁盘版本。
function harness(ui) {
  let now = 0, timer, sequence = 0
  const requests = []
  const services = {}
  const h = {
    services, requests, progress: { running: true, step: 'installing' }, version: target, lookups: 0,
    async tick(ms = 1000) { now += ms; timer?.(); await flush() },
    get active() { return !!timer },
  }
  const sandbox = {
    module: {}, require: () => ({}), RM_PLUGIN_PACKAGE: packageName, RM_PLUGIN_VERSION: '0.4.11',
    Date: { now: () => now },
    document: { addEventListener() {}, createElement: () => ({ style: {}, addEventListener() {} }) },
    window: {
      __rm2UpdateUi: ui,
      __rm2Markdown: markdown, __rm2BubbleTitle: bubbleTitle,
      addEventListener() {}, crypto: { randomUUID: () => 'test-update-' + (++sequence) },
      setInterval(fn) { timer = fn; return 1 }, clearInterval() { timer = undefined },
    },
    async fetch(url, options) {
      if (url.endsWith('/update')) {
        const reply = Promise.withResolvers()
        const requestId = options.headers['x-remielle-update-id']
        requests.push({ requestId, version: JSON.parse(options.body).version, ...reply })
        return reply.promise
      }
      if (url.includes('/update-progress?')) {
        const progress = h.progress
        if (h.hang) return new Promise(() => {})
        return { ok: true, json: async () => ({ requestId: requests.at(-1).requestId, ...progress }) }
      }
      assert.match(url, /\/info\?/)
      h.lookups++
      if (!h.version) throw new Error('接口离线')
      return { ok: true, json: async () => ({ version: h.version }) }
    },
  }
  client.runInNewContext(sandbox)
  sandbox.pluginCtx = { get: name => services[name] }
  sandbox.renderUpdateCard = () => {}
  if (ui) sandbox.resumePendingUpdate()
  else sandbox.setLatestUpdate({ latest: target }, true)
  h.page = sandbox
  return h
}

test('官方正在更改同一包时阻止重复更新，可直接打开包详情', () => {
  const h = harness()
  let opened, busy = true
  h.services.pluginChanges = { bundle(name) { assert.equal(name, packageName); return { getSnapshot: () => busy } } }
  h.services.pluginNavigation = { openBundle(name) { opened = name } }
  h.page.runSelfUpdate()
  assert.equal(h.requests.length, 0)
  assert.match(h.page.lastUpdateError, /DSH 正在操作/)
  h.page.openOfficialBundle()
  assert.equal(opened, packageName)
  busy = false
  h.page.runSelfUpdate()
  h.page.runSelfUpdate()
  assert.equal(h.requests.length, 1)
  assert.equal(h.requests[0].version, target)
})

test('主请求未返回时只显示关联步骤，不用磁盘版本或其他操作判断成功', async () => {
  const h = harness()
  h.page.runSelfUpdate()
  await h.tick()
  assert.equal(h.page.updateState.progress.outputTail, '安装新版本')
  h.progress = { requestId: 'other', running: true, step: 'restoring' }
  await h.tick()
  assert.equal(h.page.updateState.progress.outputTail, '安装新版本')
  h.progress = { running: false, result: applied }
  await h.tick()
  assert.equal(h.lookups, 0)
  assert.equal(h.page.updateState.phase, 'running')
  h.requests[0].resolve({ ok: false, json: async () => ({ ok: false, output: '已回滚' }) })
  await flush()
  assert.match(h.page.lastUpdateError, /回滚/)
  assert.equal(h.active, false)
})

test('插件停用时释放计时器，未结束的主请求返回后也不再打开卡片', async () => {
  const h = harness()
  h.page.runSelfUpdate()
  h.page.runPluginGoneTeardown()
  h.requests[0].resolve({ ok: true, json: async () => applied })
  await flush()
  assert.equal(h.active, false)
  assert.equal(h.page.updateState, null)
  assert.equal(h.page.updCard.style.display, 'none')
})

test('热更新前后复用唯一请求，接收卸载期间的成功或重新挂载后的回滚结果', async () => {
  for (const rollback of [false, true]) {
    const old = harness()
    const ui = old.page.window.__rm2UpdateUi
    old.page.runSelfUpdate()
    const request = old.requests[0]
    old.page.runPluginGoneTeardown()
    if (!rollback) request.resolve({ ok: true, json: async () => applied })
    await flush()
    const next = harness(ui)
    next.page.runSelfUpdate()
    assert.equal(next.requests.length, 0)
    assert.equal(next.page.latestInfo.from, '0.4.11')
    assert.equal(next.page.updateState.requestId, request.requestId)
    if (rollback) request.resolve({ ok: false, json: async () => ({ ok: false, restore: 'applied', output: '原版本已恢复' }) })
    await flush()
    assert.equal(old.page.updateState, null)
    if (rollback) assert.match(next.page.lastUpdateError, /原版本已恢复/)
    else assert.equal(next.page.updateState.applied, true)
    assert.equal(next.active, false)
    assert.equal(ui.pending, undefined)
    assert.equal(harness(ui).page.updateState, null)
  }
})

test('官方更新事件按请求关联，忽略滞后轮询，重挂时沿用原始超时', async () => {
  const old = harness()
  let event, disposed = 0
  old.services.remote = { $on(name, cb) {
    assert.equal(name, 'plugin-manager/update-state')
    event = cb
    return () => { disposed++ }
  } }
  old.page.runSelfUpdate()
  const ui = old.page.window.__rm2UpdateUi
  event({ requestId: 'another', step: 'installing' })
  assert.equal(old.page.updateState.progress, undefined)
  event({ requestId: old.requests[0].requestId, step: 'restoring' })
  await old.tick()
  assert.equal(old.page.updateState.progress.outputTail, '恢复原版本')
  old.page.runPluginGoneTeardown()
  assert.equal(disposed, 1)
  ui.pending.startedAt -= 179000
  const next = harness(ui)
  await next.tick()
  assert.match(next.page.lastUpdateError, /超时.*待核验/)
  assert.equal(ui.pending, undefined)
})

test('响应丢失后要求本次更新已成功结束并且磁盘版本等于目标', async () => {
  for (const version of ['0.0.1', '0.4.8', '0.4.12', target]) {
    const h = harness()
    h.version = version
    h.page.runSelfUpdate()
    h.requests[0].reject(new Error('连接中断'))
    await flush()
    await h.tick()
    h.progress = { running: false, requestId: 'other', result: applied }
    await h.tick()
    assert.equal(h.lookups, 0)
    assert.equal(h.page.updateState.phase, 'running')
    h.progress = { running: false, result: applied }
    await h.tick()
    assert.equal(h.lookups, 1)
    assert.equal(h.active, false)
    if (version === target) assert.equal(h.page.updateState.applied, true)
    else assert.match(h.page.lastUpdateError, /待核验/)
  }
  const h = harness()
  h.page.runSelfUpdate()
  h.requests[0].reject(new Error('连接中断'))
  await flush()
  h.progress = { running: false, result: { ok: false, application: 'failed', restore: 'applied' } }
  await h.tick()
  assert.equal(h.lookups, 0)
  assert.match(h.page.lastUpdateError, /恢复状态/)
})

test('进度查询挂起或安装信息不可读时独立超时，旧主响应不得覆盖重试结果', async () => {
  for (const hang of [false, true]) {
    const h = harness()
    h.hang = hang
    h.version = null
    h.page.runSelfUpdate()
    if (!hang) h.requests[0].reject(new Error('断开'))
    h.progress = { running: false, result: applied }
    await flush()
    await h.tick()
    assert.equal(h.lookups, hang ? 0 : 1)
    await h.tick(179000)
    assert.equal(h.active, false)
    assert.match(h.page.lastUpdateError, /超时.*待核验/)
    h.page.runSelfUpdate()
    h.requests[0].resolve({ ok: true, json: async () => applied })
    await flush()
    assert.equal(h.page.updateState.phase, 'running')
    h.requests[1].resolve({ ok: true, json: async () => ({ ...applied, application: 'restart-required' }) })
    await flush()
    assert.equal(h.page.updateState.phase, 'done')
    assert.equal(h.page.updateState.applied, false)
  }
})
