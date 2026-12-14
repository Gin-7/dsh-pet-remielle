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

test('拒绝探测时忽略上次开机的旧锁，本次开机的锁仍等待并退避', context => {
  const appDataDir = appData(context)
  const lockPath = paths.lockPathOf(appDataDir)
  const options = { appDataDir, lockPath, pid: 101, timeoutMs: 200, intervalMs: 50 }
  context.mock.method(os, 'uptime', () => 300)
  const probe = context.mock.method(process, 'kill', () => { throw Object.assign(new Error('denied'), { code: 'EPERM' }) })
  assert.equal(paths.isProcessAlive(0), false)
  mkdirSync(paths.baseDirOf(appDataDir))
  writeFileSync(lockPath, JSON.stringify({ pid: 202, startedAt: Date.now() - 3_600_000 }))
  const stale = paths.waitForLockRelease({ ...options, sleep: () => assert.fail('重启前的锁不应等待') })
  assert.equal(paths.resolveUserDataDir({ ...options, occupantPid: stale }).fallback, false)
  assert.equal(probe.mock.callCount(), 0)
  assert.equal(paths.writeLock(lockPath, 202), true)
  let waited = 0
  const occupantPid = paths.waitForLockRelease({ ...options, sleep: ms => { waited += ms } })
  assert.equal(waited, 200)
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
  const choice = paths.resolveUserDataDir({ ...options, appDataDir, occupantPid })
  assert.equal(choice.dir, join(appDataDir, 'dsh-pet-remielle'))
  assert.equal(choice.ownsLock, true)
  assert.equal(paths.writeLock(choice.lockPath, options.pid), true)
  assert.equal(paths.releaseLock(lockPath, 202), false)
  assert.equal(paths.readOccupantPid(lockPath), options.pid)
  assert.equal(paths.releaseLock(lockPath, options.pid), true)
  assert.equal(paths.readOccupantPid(lockPath), null)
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
