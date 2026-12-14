import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import os, { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import paths from '../src/pet-window-paths.cjs'

function appData(context) {
  const root = mkdtempSync(join(tmpdir(), 'pet-profiles-'))
  context.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test('忽略重启前和 PID 已复用的旧锁，真实占用或无法核实进程时仍退避', context => {
  const appDataDir = appData(context)
  const lockPath = paths.lockPathOf(appDataDir)
  const now = Date.now()
  const processStartedAt = context.mock.fn(() => null)
  const options = { appDataDir, lockPath, pid: 101, timeoutMs: 200, intervalMs: 50, processStartedAt }
  context.mock.method(os, 'uptime', () => 300)
  const probe = context.mock.method(process, 'kill', () => { throw Object.assign(new Error('denied'), { code: 'EPERM' }) })
  assert.equal(paths.isProcessAlive(0), false)
  mkdirSync(paths.baseDirOf(appDataDir))
  writeFileSync(lockPath, JSON.stringify({ pid: 202, startedAt: Date.now() - 3_600_000 }))
  const stale = paths.waitForLockRelease({ ...options, sleep: () => assert.fail('重启前的锁不应等待') })
  assert.equal(paths.resolveUserDataDir({ ...options, occupantPid: stale }).fallback, false)
  assert.equal(probe.mock.callCount(), 0)
  assert.equal(processStartedAt.mock.callCount(), 0)
  writeFileSync(lockPath, JSON.stringify({ pid: 202, startedAt: now - 120_000 }))
  const reused = paths.waitForLockRelease({
    ...options, processStartedAt: pid => pid === 202 ? now - 30_000 : null,
    sleep: () => assert.fail('无关进程复用 PID 不应等待'),
  })
  assert.equal(paths.resolveUserDataDir({ ...options, occupantPid: reused }).fallback, false)
  for (const lookup of [now - 30_000, null]) {
    paths.writeLock(lockPath, 202)
    const replacement = paths.waitForLockRelease({
      ...options, timeoutMs: 0,
      processStartedAt() {
        paths.writeLock(lockPath, 303)
        return lookup
      },
    })
    assert.equal(replacement, 303, '查询成功或超时都要识别已接管的新窗口')
  }
  assert.equal(paths.writeLock(lockPath, 202), true)
  assert.equal(paths.waitForLockRelease({ ...options, timeoutMs: 0, processStartedAt: () => now - 1000 }), 202)
  let waited = 0
  const occupantPid = paths.waitForLockRelease({ ...options, sleep: ms => { waited += ms } })
  assert.equal(waited, 200)
  assert.equal(processStartedAt.mock.callCount(), 1)
  const choice = paths.resolveUserDataDir({ ...options, occupantPid })
  assert.equal(choice.dir, join(appDataDir, 'dsh-pet-remielle-101'))
  assert.equal(choice.fallback, true)
  assert.equal(choice.ownsLock, false)
})

test('旧进程已退出时直接接管稳定目录，迟到的解锁不能删除新锁', context => {
  const appDataDir = appData(context)
  const lockPath = paths.lockPathOf(appDataDir)
  paths.writeLock(lockPath, 202)
  const options = { pid: 101, isAlive: () => false }
  const occupantPid = paths.waitForLockRelease({ ...options, lockPath, sleep: () => assert.fail('不应等待已退出的进程') })
  assert.equal(occupantPid, 202)
  mkdirSync(`${lockPath}.guard`)
  writeFileSync(join(`${lockPath}.guard`, '202-1-aBC123'), '')
  const choice = paths.acquireUserDataDir({ ...options, appDataDir, ownerId: 'first' })
  assert.equal(choice.dir, join(appDataDir, 'dsh-pet-remielle'))
  assert.equal(choice.ownsLock, true)
  const contender = paths.acquireUserDataDir({ appDataDir, pid: 303, ownerId: 'second', isAlive: () => true, processStartedAt: () => null, timeoutMs: 0 })
  assert.equal(contender.fallback, true)
  assert.equal(paths.releaseLock(lockPath, 202), false)
  assert.equal(paths.readOccupantPid(lockPath), options.pid)
  assert.equal(paths.releaseLock(lockPath, options.pid, 'first'), true)
  assert.equal(paths.readOccupantPid(lockPath), null)
  const raced = paths.acquireUserDataDir({
    appDataDir, pid: 101, ownerId: 'late',
    readPid() {
      paths.writeLock(lockPath, 303, 'winner')
      return null
    },
  })
  assert.equal(raced.fallback, true)
  assert.equal(paths.readOccupantPid(lockPath), 303)
})

test('清理只选已退出进程的规范退避目录，跳过自己、活进程和相似名称', context => {
  const appDataDir = appData(context)
  const base = join(appDataDir, 'dsh-pet-remielle')
  for (const suffix of ['', '-101', '-202', '-303', '-007', '-12x', '-99999999999999999999']) {
    mkdirSync(base + suffix)
  }
  utimesSync(`${base}-202`, 1, 1)
  writeFileSync(`${base}-404`, '普通文件')
  const stale = paths.staleFallbackDirs({ appDataDir, currentPid: 101, isAlive: pid => pid === 202 })
  assert.deepEqual(stale, [{ dir: `${base}-303`, pid: 303, reason: 'dead' }])
})
