import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createBalanceService } from '../src/balance.js'
import { BALANCE_ENDPOINT, STATE_ENDPOINT } from '../src/index.js'
import { invoke, startHost } from './helpers/host.mjs'

const json = (body) => ({ ok: true, status: 200, json: async () => body })
const balanceOf = (amount, currency = 'CNY') => json({
  balance_infos: [{ total_balance: String(amount), currency }],
})

function costs(...amounts) {
  const data = amounts.map((cost) => ({ series: [{ buckets: [{ cost }] }] }))
  return json({ data: { biz_data: { data } } })
}

function tempHome(context, withHoliday = false) {
  const dshHome = mkdtempSync(join(tmpdir(), 'pet-balance-'))
  const ledger = join(dshHome, '.dshp-usage.json')
  const holiday = join(dshHome, '.dshp-holidays-2026.json')
  if (withHoliday) writeFileSync(holiday, JSON.stringify({ fetchedAt: Date.now(), dates: [] }))
  context.after(() => {
    if (withHoliday) rmSync(holiday, { force: true })
    rmSync(ledger, { force: true })
    rmdirSync(dshHome)
  })
  return { dshHome, ledger }
}

function fixture(context, { balance, usage, ...options }) {
  const { dshHome, ledger } = tempHome(context)
  const restart = () => createBalanceService({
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
  const service = restart()
  function refresh(mode = 'ledger') {
    service.invalidate()
    return service.getBalance(mode)
  }
  return { ...service, ledger, refresh, restart }
}

test('账号切换时拒绝迟到余额，不重复查询新账号，也不把余额差记成消费', async (context) => {
  const old = Promise.withResolvers()
  const next = Promise.withResolvers()
  const replies = [100, old.promise, next.promise, 19]
  const service = fixture(context, {
    async getAccountBalance() { return { totalBalance: await replies.shift() } },
  })
  const read = () => service.getBalance('ledger', { fresh: true })
  assert.equal((await read()).totalBalance, 100)
  const previous = read()
  service.invalidate({ accountChanged: true })
  const current = read()
  old.resolve(72)
  assert.equal((await previous).code, 'SUPERSEDED')
  assert.equal(JSON.parse(readFileSync(service.ledger)).lastBalance, null, '迟到请求不能复活已清除的基线')
  const concurrent = read()
  next.resolve(20)
  assert.equal((await current).todayUsage, 0)
  assert.equal((await concurrent).totalBalance, 20)
  assert.equal((await service.getBalance('ledger')).totalBalance, 20)
  assert.equal((await read()).todayUsage, 1)
})

test('同币种保留当日累计，来源切换、换号后立即重启和旧账本迁移都先建立基线', async context => {
  let amount = 100
  let api = 5
  const service = fixture(context, {
    getAccountBalance: async () => amount == null ? { status: 'failed' } : { totalBalance: amount },
    balance: () => balanceOf(api),
  })
  await service.refresh()
  const old = JSON.parse(readFileSync(service.ledger))
  writeFileSync(service.ledger, JSON.stringify({ date: old.date, todayUsage: 2, lastBalance: 200 }))
  for (const [account, key, expected] of [[100, 5, 2], [98, 5, 4], [null, 5, 4], [null, 4, 5], [98, 4, 5], [97, 4, 6]]) {
    amount = account
    api = key
    assert.equal((await service.refresh()).todayUsage, expected)
  }
  service.invalidate({ accountChanged: true })
  const cleared = JSON.parse(readFileSync(service.ledger))
  assert.equal(cleared.lastBalance, null)
  assert.equal(cleared.lastBalances, undefined)
  amount = 20
  const restarted = service.restart()
  assert.equal((await restarted.getBalance('ledger')).todayUsage, 6)
  amount = 18
  assert.equal((await restarted.getBalance('ledger', { fresh: true })).todayUsage, 8)
})

test('DSH 钱包只在同币种合并充值和赠金，追踪各自的用量，实时费用使用人民币', async context => {
  const wallet = (currency, amount) => ({ currency, balance: String(amount) })
  let value = [wallet('USD', 20), wallet('CNY', 100)]
  let bonusWallets = [wallet('CNY', 1), wallet('USD', 2)]
  const service = fixture(context, {
    getAccountBalance: () => ({ status: 'ready', value, bonusWallets }),
    getAccountPlatformToken: () => 'fixture', usage: () => costs('3.75'),
  })
  const first = await service.refresh()
  assert.equal(first.currency, 'CNY')
  assert.equal(first.totalBalance, 101)
  assert.deepEqual(first.balances, { CNY: 101, USD: 22 })
  value = [wallet('CNY', 98), wallet('USD', 15)]
  assert.deepEqual((await service.refresh()).usageByCurrency, { CNY: 2, USD: 5 })
  value = [wallet('USD', 14)]
  bonusWallets = [wallet('USD', 2)]
  const usd = await service.refresh()
  assert.equal(usd.currency, 'USD')
  assert.equal(usd.todayUsage, 6)
  assert.deepEqual(usd.usageByCurrency, { USD: 6 })
  assert.deepEqual((await service.refresh('token')).usageByCurrency, { CNY: 3.75 })
  value = [wallet('CNY', 1)]
  bonusWallets = []
  assert.deepEqual((await service.refresh()).usageByCurrency, { CNY: 2 })
})

test('账户服务临时失效与 API 限流沿用最近值，不把无效数值写到账本', async context => {
  let account = { status: 'ready', value: [{ currency: 'CNY', balance: '73' }] }
  let response
  const service = fixture(context, {
    getAccountBalance: async () => account, balance: () => response,
    resolveCredential: () => response ? { value: 'fixture' } : null,
  })
  const read = () => service.getBalance('ledger', { fresh: true })
  await read()
  account = { status: 'failed' }
  assert.partialDeepStrictEqual(await read(), { stale: true, totalBalance: 73 })
  account = null
  response = json({ balance_infos: [{ currency: 'USD', total_balance: '9' }, { currency: 'CNY', total_balance: '16' }] })
  assert.deepEqual((await read()).balances, { CNY: 16, USD: 9 })
  response = { ok: false, status: 429 }
  assert.partialDeepStrictEqual(await read(), { stale: true, totalBalance: 16 })
  for (const invalid of [null, '', 'NaN', 'Infinity']) {
    response = json({ balance_infos: [{ total_balance: invalid }] })
    assert.equal((await read()).code, 'SHAPE')
  }
  assert.equal(JSON.parse(readFileSync(service.ledger)).lastBalance, 16)
})

test('强刷与普通读共享结果，凭据拒绝和移除会清除缓存，后续错误不能复活旧余额', async context => {
  let available = true
  let response = balanceOf(81)
  const service = fixture(context, {
    resolveCredential: () => available ? { value: 'fixture' } : null, balance: () => response,
  })
  const read = (fresh = false) => service.getBalance('ledger', { fresh })
  await read()
  const delayed = Promise.withResolvers()
  response = delayed.promise
  const fresh = read(true)
  const normal = read()
  delayed.resolve({ ok: false, status: 401 })
  assert.equal((await fresh).transient, false)
  assert.equal((await normal).ok, false)
  response = { ok: true, json: async () => { throw new Error('响应中断') } }
  const transient = await read()
  assert.equal(transient.transient, true)
  assert.equal(transient.ok, false)
  response = balanceOf(12)
  assert.equal((await read()).todayUsage, 0)
  available = false
  assert.equal((await read(true)).code, 'NO_KEY')
  assert.equal((await read()).code, 'NO_KEY')
  available = true
  response = balanceOf(1)
  assert.equal((await read()).todayUsage, 0)
})

test('独立窗和 Web 在换号后收到同一失效次数，重连与轮询仍可读到，且不广播金额', async context => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 5, 1) })
  const { dshHome } = tempHome(context, true)
  const oldHome = process.env.DSH_HOME
  let amount = 81
  let host
  const network = context.mock.method(globalThis, 'fetch', async () => ({ ok: false, status: 404 }))
  try {
    process.env.DSH_HOME = dshHome
    host = startHost(context, {
      deepseekAccount: { getBalance: () => ({ status: 'ready', value: [{ currency: 'CNY', balance: String(amount) }], bonusWallets: [] }) },
    })
  } finally {
    if (oldHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
  }
  const desktop = await host.subscribe('?client=pet')
  const web = await host.subscribe()
  const read = async () => (await invoke(host.routes.get(BALANCE_ENDPOINT))).body
  const state = async () => (await invoke(host.routes.get(STATE_ENDPOINT))).body
  const record = host.listeners.get('credentials/record-updated')
  const reference = host.listeners.get('credentials/reference-updated')
  assert.equal((await read()).totalBalance, 81)
  amount = 12
  record('other/default')
  reference('other')
  assert.equal((await state()).balanceRevision, 0)
  assert.equal((await read()).totalBalance, 81)
  record('deepseek-account-platform/default')
  for (const stream of [desktop, web, await host.subscribe('?client=pet')]) {
    const frame = stream.frames.at(-1)
    assert.equal(frame.balanceRevision, 1)
    assert.equal(frame.balances, undefined)
    assert.equal(frame.totalBalance, undefined)
  }
  assert.equal((await state()).balanceRevision, 1)
  assert.equal((await read()).totalBalance, 12)
  amount = 9
  reference('DEEPSEEK_PLATFORM_TOKEN')
  assert.equal((await read()).todayUsage, 3)
  amount = 4
  reference('DEEPSEEK_API_KEY')
  assert.equal((await read()).todayUsage, 3)
  host.listeners.get('deepseek-account/session-expired')()
  assert.equal(desktop.frames.at(-1).balanceRevision, 4)
  host.close()
  assert.equal(network.mock.callCount(), 0)
  assert.equal(host.listeners.has('credentials/record-updated'), false)
})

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
