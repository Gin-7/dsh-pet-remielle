import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { Script } from 'node:vm'

const widget = new Script(readFileSync(new URL('../src/balance-widget.js', import.meta.url), 'utf8'))

function load(context, fetch) {
  const clock = context.mock.timers
  clock.enable({ apis: ['setTimeout', 'setInterval'] })
  const window = {}
  let elapsed = 0
  widget.runInNewContext({
    window, fetch, AbortController, setTimeout, clearTimeout, setInterval, clearInterval,
    requestAnimationFrame(callback) { elapsed += 1000; callback(elapsed) },
    cancelAnimationFrame() {},
  })
  const frames = []
  const api = window.__petBalance
  const unsubscribe = api.subscribe((frame) => frames.push(frame))
  return { api, clock, frames, unsubscribe }
}

test('余额气泡区分未知、真实零值和用量降级，恢复后清除错误提示', async (context) => {
  const replies = [
    { ok: false, error: 'HTTP 500' },
    { ok: true, totalBalance: 0, currency: '<img>', todayUsage: 1.5, usageError: 'platform 40003' },
    { ok: true, totalBalance: 12.5, currency: 'USD', todayUsage: 0, isPeak: true },
  ]
  const { api, frames, unsubscribe } = load(context, async () => ({ json: async () => replies.shift() }))
  for (const amount of [null, undefined, NaN, Infinity]) assert.equal(api.fmt(amount), '--')
  api.init('token')
  api.showBalance()
  await setImmediate()
  const failed = frames.at(-1)
  assert.equal(failed.amount, '--')
  assert.equal(failed.period, '获取失败')
  assert.doesNotMatch(failed.detail, /HTTP/)
  api.refresh()
  await setImmediate()
  const fallback = frames.at(-1)
  assert.equal(fallback.amount, '¥ 0.00')
  assert.equal(fallback.detail, '今日已用 ¥ 1.50')
  assert.equal(fallback.period, '实时用量不可用')
  api.setUsageMode('ledger')
  await setImmediate()
  assert.equal(frames.at(-1).amount, '12.50 USD')
  assert.equal(frames.at(-1).period, '高峰时段')
  unsubscribe()
  api.showStatus()
  assert.equal(frames.at(-1).kind, 'balance')
})

test('宿主临时沿用余额缓存时标明旧值，正常响应恢复时段显示', async context => {
  let stale = true
  const { api, frames } = load(context, async () => ({
    json: async () => ({ ok: true, totalBalance: 6, stale, isPeak: true }),
  }))
  api.showBalance()
  await setImmediate()
  assert.equal(frames.at(-1).amount, '¥ 6.00')
  assert.equal(frames.at(-1).period, '上次余额')
  stale = false
  await api.refresh()
  assert.equal(frames.at(-1).period, '高峰时段')
})

test('账号变化立即撤下旧金额、取消在途请求，禁用时不再触发查询', async context => {
  const calls = []
  const { api, frames } = load(context, async (_, options) => {
    const reply = Promise.withResolvers()
    calls.push({ ...options, reply })
    return { json: () => reply.promise }
  })
  api.showBalance()
  calls[0].reply.resolve({ ok: true, totalBalance: 90 })
  await setImmediate()
  assert.equal(frames.at(-1).amount, '¥ 90.00')
  const previous = api.refresh()
  const current = api.refresh({ accountChanged: true })
  assert.equal(calls[1].signal.aborted, true)
  assert.equal(frames.at(-1).amount, '--')
  assert.equal(calls[2].method, 'POST')
  calls[2].reply.resolve({ ok: true, totalBalance: 42 })
  await current
  calls[1].reply.resolve({ ok: true, totalBalance: 88 })
  await previous
  assert.equal(frames.at(-1).amount, '¥ 42.00')
  api.setEnabled(false)
  api.refresh({ accountChanged: true })
  api.init('ledger')
  assert.equal(calls.length, 3)
})

test('独立窗只用 GET 跟随账号代次，重连可跳过漏帧，停用时不主动请求', async context => {
  const calls = []
  const { api, clock, frames } = load(context, async (_, options) => {
    const reply = Promise.withResolvers()
    calls.push({ ...options, reply })
    return { json: () => reply.promise }
  })
  clock.tick(60_000)
  assert.equal(calls.length, 0, '尚未收到配置时不轮询')
  api.setEnabled(true, 0)
  api.init('ledger')
  api.showBalance()
  calls[0].reply.resolve({ ok: true, totalBalance: 81, todayUsage: 5 })
  await setImmediate()
  assert.equal(frames.at(-1).amount, '¥ 81.00')
  clock.tick(60_000)
  api.setEnabled(true, 2)
  assert.equal(calls[1].signal.aborted, true)
  assert.equal(frames.at(-1).amount, '--')
  assert.equal(frames.at(-1).detail, '今日已用 --')
  api.setEnabled(true, 1)
  api.setEnabled(false, 1)
  api.setEnabled(true, 2)
  assert.equal(calls.length, 3)
  calls[2].reply.resolve({ ok: true, totalBalance: 9 })
  calls[1].reply.resolve({ ok: true, totalBalance: 80 })
  await setImmediate()
  assert.equal(frames.at(-1).amount, '¥ 9.00')
  api.setEnabled(false, 2)
  api.setEnabled(false, 3)
  api.setEnabled(true, 2)
  clock.tick(60_000)
  assert.equal(calls.length, 3)
  api.setEnabled(true, 3)
  assert.equal(calls.length, 4)
  api.setEnabled(false)
  api.setEnabled(true, 0)
  api.setEnabled(true, 1)
  assert.equal(calls.length, 6, '同一页重挂载后新宿主从零计数')
  assert.ok(calls.every(call => call.method === 'GET'))
})

test('切换来源不滚动旧金额，独立窗遇到无凭据或鉴权拒绝清空余额和当日用量', async context => {
  const ok = {
    ok: true, currency: 'CNY', totalBalance: 81, balanceSource: 'account',
    balances: { USD: 52, CNY: 81, AUD: 32 }, usageByCurrency: { USD: 4, CNY: 2, AUD: 9 },
  }
  const replies = [
    ok, { ok: false, transient: true },
    { ok: true, currency: 'USD', totalBalance: 7, balanceSource: 'apikey', usageByCurrency: { CNY: 1.25 } },
    { ok: false, code: 'NO_KEY' }, ok, { ok: false, code: 'HTTP', transient: false, error: 'HTTP 401' },
    ok, { status: 401 },
  ]
  const { api, frames } = load(context, async () => {
    const next = replies.shift()
    return next.status ? next : { json: async () => next }
  })
  api.showBalance()
  await setImmediate()
  assert.equal(frames.at(-1).amount, '¥ 81.00 / 32.00 AUD / 52.00 USD')
  assert.equal(frames.at(-1).detail, '今日已用 ¥ 2.00 / 9.00 AUD / 4.00 USD')
  await api.refresh()
  assert.equal(frames.at(-1).amount, '¥ 81.00 / 32.00 AUD / 52.00 USD')
  const before = frames.length
  await api.refresh()
  assert.deepEqual(frames.slice(before).map(f => f.amount), ['7.00 USD'])
  assert.equal(frames.at(-1).detail, '今日已用 ¥ 1.25')
  for (let i = 0; i < 3; i++) {
    if (i) await api.refresh()
    await api.refresh()
    assert.equal(frames.at(-1).amount, '--')
    assert.equal(frames.at(-1).detail, '今日已用 --')
    assert.equal(frames.at(-1).period, '获取失败')
  }
})

test('轮询与手动刷新共用在途请求，超时后可停止并重新开启轮询', async (context) => {
  const requests = []
  const { api, clock, frames } = load(context, async (url, options) => {
    requests.push({ url, ...options })
    if (requests.length === 1) {
      return new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('timeout'))))
    }
    return { json: async () => ({ ok: true, totalBalance: 8 }) }
  })
  api.showBalance()
  api.refresh()
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, '/plugins/dsh-pet-remielle/balance')
  assert.equal(requests[0].cache, 'no-store')
  clock.tick(25_000)
  await setImmediate()
  assert.equal(requests[0].signal.aborted, true)
  assert.equal(frames.at(-1).period, '获取失败')
  api.setEnabled(false)
  clock.tick(60_000)
  assert.equal(requests.length, 1)
  api.setEnabled(true)
  await setImmediate()
  assert.equal(frames.at(-1).amount, '¥ 8.00')
  api.setUsageMode('ledger')
  assert.equal(requests.length, 2)
  clock.tick(60_000)
  assert.equal(requests.length, 3)
  api.showStatus()
  await setImmediate()
  assert.equal(frames.at(-1).kind, 'status')
})
