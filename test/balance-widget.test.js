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
