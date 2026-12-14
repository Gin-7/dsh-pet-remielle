import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createHolidayStore, isPeakMoment, isWeekend } from '../src/holidays.js'

function beijing(date, time = '10:00') {
  return Date.parse(`${date}T${time}:00+08:00`) / 1000
}

function tempHome(context) {
  const root = mkdtempSync(join(tmpdir(), 'pet-holidays-test-'))
  context.after(() => rmSync(root, { recursive: true, force: true }))
  return join(root, 'dsh')
}

test('Beijing peak windows exclude lunch and weekends, including make-up workdays', () => {
  assert.equal(isPeakMoment(beijing('2026-09-19')), false)
  assert.equal(isPeakMoment(beijing('2026-09-20')), false)
  assert.equal(isWeekend(beijing('2026-09-21', '00:30')), false)
  const edges = ['08:59', '09:00', '11:59', '12:00', '13:59', '14:00', '17:59', '18:00']
  const peak = edges.filter((time) => isPeakMoment(beijing('2026-09-21', time)))
  assert.deepEqual(peak, ['09:00', '11:59', '14:00', '17:59'])
})

test('concurrent refreshes share one calendar and a restart reuses it until expiry', async (context) => {
  const requests = []
  let clock = beijing('2026-09-21') * 1000
  const holiday = {
    '09-20': { holiday: false },
    '09-21': { holiday: true, date: '2026-09-21' },
    '09-22': { holiday: true },
  }
  const options = {
    dshHome: tempHome(context),
    now: () => clock,
    fetchImpl: async (url) => {
      requests.push(new URL(url).pathname)
      return { ok: true, json: async () => ({ holiday }) }
    },
  }
  const store = createHolidayStore(options)
  assert.equal(store.isPeak(clock / 1000), true)
  await Promise.all([store.refresh(), store.refresh()])
  assert.equal(store.isPeak(clock / 1000), false)

  clock = beijing('2026-10-20') * 1000
  const restored = createHolidayStore(options)
  assert.deepEqual(restored.datesFor(2026), ['09-21', '09-22'])
  await restored.refresh()
  assert.deepEqual(requests, ['/api/holiday/year/2026'])
  clock = beijing('2026-10-22') * 1000
  await restored.refresh()
  assert.equal(requests.length, 2)
})

test('offline polling backs off and keeps local holidays when the retry returns no dates', async (context) => {
  let clock = beijing('2026-09-21') * 1000
  let calls = 0
  const store = createHolidayStore({
    dshHome: tempHome(context),
    now: () => clock,
    fetchImpl: async () => {
      calls += 1
      if (calls === 1) throw new Error('offline')
      return { ok: true, json: async () => ({ holiday: {} }) }
    },
  })
  await store.refresh()
  clock += 25_000
  await store.refresh()
  assert.equal(calls, 1)
  assert.equal(store.isPeak(beijing('2026-09-25')), false)
  clock += 10 * 60_000
  await store.refresh()
  assert.equal(calls, 2)
  assert.equal(store.isPeak(beijing('2026-09-25')), false)
  assert.equal(store.isPeak(beijing('2026-09-28')), true)
  assert.equal(store.isPeak(beijing('2099-10-01')), false)
})
