import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createBalanceService } from '../src/balance.js'

const json = (body) => ({ ok: true, status: 200, json: async () => body })
const balanceOf = (amount, currency = 'CNY') => json({
  balance_infos: [{ total_balance: String(amount), currency }],
})

function costs(...amounts) {
  const data = amounts.map((cost) => ({ series: [{ buckets: [{ cost }] }] }))
  return json({ data: { biz_data: { data } } })
}

function fixture(context, { balance, usage, ...options }) {
  const dshHome = mkdtempSync(join(tmpdir(), 'pet-balance-'))
  const ledger = join(dshHome, '.dshp-usage.json')
  context.after(() => {
    rmSync(ledger, { force: true })
    rmdirSync(dshHome)
  })
  const service = createBalanceService({
    dshHome,
    resolveCredential: async (name) => name === 'DEEPSEEK_API_KEY' ? { value: 'test-key' } : null,
    async fetchImpl(url, init) {
      const endpoint = new URL(url)
      if (endpoint.pathname === '/user/balance') return balance()
      if (endpoint.pathname === '/api/v0/usage/by_api_key/cost') return usage(init.headers.Authorization, endpoint.searchParams)
      return { ok: false, status: 404 }
    },
    ...options,
  })
  function refresh(mode = 'ledger') {
    service.invalidate()
    return service.getBalance(mode)
  }
  return { ...service, ledger, refresh }
}

test('账户余额优先，回退到 API 时拒绝缺失凭据和异常数据并过滤币种', async (context) => {
  let account = { totalBalance: 92, currency: 'CNY' }
  let key = { value: 'test-key' }
  const responses = [json({ balance_infos: [] }), balanceOf(11, '<img src=x onerror=alert(1)>'), balanceOf(12, 'USD')]
  const service = fixture(context, {
    async getAccountBalance() {
      if (account instanceof Error) throw account
      return account
    },
    resolveCredential: async () => key,
    balance: () => responses.shift(),
  })
  const signedIn = await service.refresh()
  assert.equal(signedIn.balanceSource, 'account')
  assert.equal(signedIn.totalBalance, 92)
  account = null
  key = null
  assert.equal((await service.refresh()).code, 'NO_KEY')
  assert.equal(responses.length, 3)
  key = { value: 'test-key' }
  assert.equal((await service.refresh()).code, 'SHAPE')
  assert.equal((await service.refresh()).currency, 'CNY')
  account = new Error('账户服务离线')
  const valid = await service.refresh()
  assert.equal(valid.balanceSource, 'apikey')
  assert.equal(valid.currency, 'USD')
})

test('账本只累计余额降幅，跨日换基线并只保留最近 30 天', async (context) => {
  let now = new Date(2026, 0, 31, 23, 59).getTime()
  const amounts = [100, 90, 95, 80, 70]
  const service = fixture(context, { balance: () => balanceOf(amounts.shift()), now: () => now })
  const history = Object.fromEntries(Array.from({ length: 30 }, (_, index) => [
    `2026-01-${String(index + 1).padStart(2, '0')}`, index + 1,
  ]))
  writeFileSync(service.ledger, JSON.stringify({ date: '2026-01-31', history, todayUsage: 0 }))
  for (const expected of [0, 10, 10, 25]) {
    assert.equal((await service.refresh()).todayUsage, expected)
  }
  now = new Date(2026, 1, 1).getTime()
  assert.equal((await service.getBalance('ledger')).todayUsage, 0)
  const saved = JSON.parse(readFileSync(service.ledger, 'utf8'))
  assert.equal(saved.date, '2026-02-01')
  assert.equal(saved.lastBalance, 70)
  assert.equal(Object.keys(saved.history).length, 30)
  assert.equal(saved.history['2026-01-01'], undefined)
  assert.equal(saved.history['2026-01-31'], 25)
})

test('并发共享缓存，过期后仅暂态错误重试并回退，主动失效清除旧值', async (context) => {
  const clock = context.mock.timers
  clock.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2026, 1, 1) })
  let calls = 0
  let status = 200
  const service = fixture(context, {
    balance() {
      calls++
      return status === 200 ? balanceOf(64) : { ok: false, status }
    },
  })
  const read = () => service.getBalance('ledger')
  const [first, concurrent] = await Promise.all([read(), read()])
  assert.deepEqual(concurrent, first)
  status = 503
  clock.tick(24_999)
  assert.equal((await read()).totalBalance, 64)
  assert.equal(calls, 1)
  clock.tick(1)
  const retry = async () => {
    const before = calls
    const pending = read()
    await setImmediate()
    clock.tick(499)
    assert.equal(calls - before, 1, '退避结束前不能重试')
    clock.tick(1)
    return pending
  }
  const stale = await retry()
  assert.equal(calls, 3)
  assert.equal(stale.totalBalance, 64)
  assert.equal(stale.stale, true)
  assert.match(stale.error, /503/)
  service.invalidate()
  const failed = await retry()
  assert.equal(failed.ok, false)
  assert.equal(failed.transient, true)
  assert.equal(calls, 5)
  status = 200
  assert.equal((await read()).ok, true)
  status = 401
  clock.tick(25_000)
  const rejected = await read()
  assert.equal(rejected.ok, false, '鉴权失败不能沿用旧账户余额')
  assert.equal(rejected.transient, false)
  assert.equal(calls, 7)
})

test('实时用量按会话、凭据中心、旧配置依次鉴权，区分零消费和鉴权失败', async (context) => {
  const now = new Date(2026, 1, 3, 12)
  const denied = json({ code: 40003, data: {} })
  const attempts = []
  const replies = [denied, { ok: false, status: 403 }, costs('1.25', '2')]
  let amount = 20
  const service = fixture(context, {
    now: () => now.getTime(),
    balance: () => balanceOf(amount),
    getAccountPlatformToken: () => 'session',
    resolveCredential: (name) => ({ value: name === 'DEEPSEEK_PLATFORM_TOKEN' ? 'stored' : 'test-key' }),
    getPlatformToken: () => 'Bearer legacy',
    usage(auth, query) {
      attempts.push({ auth, query })
      return replies.shift()
    },
  })
  const result = await service.refresh('token')
  assert.equal(result.usageMode, 'token')
  assert.equal(result.todayUsage, 3.25)
  assert.deepEqual(attempts.map(({ auth }) => auth), ['Bearer session', 'Bearer stored', 'Bearer legacy'])
  assert.equal(Number(attempts[0].query.get('start')), new Date(2026, 1, 3).getTime() / 1000)
  amount = 15
  replies.push(denied, denied, denied)
  const fallback = await service.refresh('token')
  assert.equal(fallback.usageMode, 'ledger')
  assert.equal(fallback.todayUsage, 5)
  assert.match(fallback.usageError, /40003/)
  replies.push(costs())
  const empty = await service.refresh('token')
  assert.equal(empty.usageMode, 'token')
  assert.equal(empty.todayUsage, 0)
  assert.equal(empty.usageError, undefined)
  assert.equal(attempts.at(-1).auth, 'Bearer session')
})
