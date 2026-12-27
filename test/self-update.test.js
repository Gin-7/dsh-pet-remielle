import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import {
  PKG, UPDATE_ENDPOINT, checkHandler, getUpdateProgress, infoHandler, progressHandler, resolveInstall, run, setSelfUpdateHooks,
  updateHandler, verifyInstallIntegrity,
} from '../src/self-update.js'
import { invoke, startHost } from './helpers/host.mjs'

const registry = { mode: 'registry', profileDir: import.meta.dirname, version: '0.4.4' }
const update = () => invoke(updateHandler, 'POST', undefined, { origin: 'http://127.0.0.1:3080' })

function installHooks(context, overrides) {
  const reset = { manager: null, stopDesktopWindow: null, onUpdateSuccess: null, onUpdateFinished: null, run: null, resolveInstall: null }
  context.after(() => setSelfUpdateHooks(reset))
  setSelfUpdateHooks({ ...reset, resolveInstall: () => registry, ...overrides })
}

test('only same-origin local callers can read update details or start an update by POST', async (context) => {
  const runCommand = context.mock.fn()
  installHooks(context, { run: runCommand })
  for (const [handler, method] of [[infoHandler, 'GET'], [checkHandler, 'GET'], [progressHandler, 'GET'], [updateHandler, 'POST']]) {
    for (const peer of [{ host: 'other.example' }, { origin: 'https://other.example' }, { remoteAddress: '192.168.1.20' }]) {
      const result = await invoke(handler, method, undefined, peer)
      assert.equal(result.status, 403, `${handler.name} ${JSON.stringify(peer)}`)
      assert.doesNotMatch(JSON.stringify(result.body), /profileDir|repoDir|outputTail/)
    }
    assert.equal((await invoke(handler, method === 'GET' ? 'POST' : 'GET')).status, 405, handler.name)
  }
  assert.equal((await invoke(updateHandler, 'HEAD')).status, 405)
  assert.equal(runCommand.mock.callCount(), 0)
  assert.equal((await invoke(infoHandler)).body.pkg, PKG)
})

test('注册表安装只通过 DSH 选择兼容版本，管理器就绪前不执行更新也不停窗', async (context) => {
  let manager = { listVersions: () => assert.fail('管理器不完整') }
  installHooks(context, {
    manager: () => manager,
    stopDesktopWindow: () => assert.fail('不应停窗'),
    run: () => assert.fail('不应调用外部更新命令'),
  })
  assert.equal((await invoke(infoHandler)).body.updateSource, 'unavailable')
  assert.equal((await invoke(checkHandler)).status, 503)
  const denied = await update()
  assert.equal(denied.status, 503)
  assert.match(denied.body.output, /插件管理器不可用/)
  assert.equal(getUpdateProgress().running, false)
  manager = {
    listVersions: () => ({ status: 'listed', versions: [{ version: '1.0.0', bundle: true }] }),
    updateBundle() {},
  }
  assert.equal((await invoke(infoHandler)).body.updateSource, 'plugin-manager')
  assert.equal((await invoke(checkHandler)).body.latest, '1.0.0')
})

test('只有完整空列表才是最新版，截断、无适用正式版和不兼容均不给出可用更新', async context => {
  const list = { status: 'listed', installed: registry.version, versions: [], omitted: 0 }
  const release = { bundle: true, version: '1.0.0' }
  installHooks(context, {
    manager: { listVersions: () => list, updateBundle() { assert.fail('没有可用更新') } },
    stopDesktopWindow() { assert.fail('没有候选时不应停窗') },
  })
  const check = async () => (await invoke(checkHandler)).body
  assert.equal((await check()).status, 'latest')
  for (const [versions, omitted, status] of [
    [[], 2, 'no-stable'],
    [[{ ...release, incompatible: {} }], 2, 'incompatible'],
    [[{ ...release, prerelease: true }], 0, 'no-stable'],
    [[{ ...release, deprecated: '已撤回' }], 0, 'no-stable'],
    [[{ ...release, bundle: false }], 0, 'no-stable'],
  ]) {
    Object.assign(list, { versions, omitted })
    const result = await check()
    assert.equal(result.status, status)
    assert.equal(result.latest, undefined)
    if (omitted) assert.match(result.error, /2 个版本未列出/)
    assert.equal((await invoke(updateHandler, 'POST', { version: release.version })).status, 500)
  }
})

test('普通目录不当作源码仓库，清单不可读时不伪造磁盘版本', () => {
  const info = resolveInstall(import.meta.dirname)
  assert.notEqual(info.mode, 'link')
  assert.equal(info.repoDir, undefined)
  assert.equal(info.version, undefined)
})

test('管理器的 Git 安装与不可替换来源只引导到官方详情，不查注册表、不拉取源码', async context => {
  const bundle = { name: PKG, update: 'git' }
  const command = context.mock.fn()
  installHooks(context, {
    manager: {
      listBundles(options) { assert.deepEqual(options, { names: [PKG] }); return [bundle] },
      listVersions: command, updateBundle: command,
    },
    stopDesktopWindow: command, run: command,
  })
  for (const status of ['git', 'unsupported']) {
    const check = (await invoke(checkHandler)).body
    assert.equal(check.status, status)
    assert.match(check.error, /DSH 插件页面/)
    assert.match((await update()).body.output, /DSH 插件页面/)
    delete bundle.update
  }
  assert.equal(command.mock.callCount(), 0)
})

test('官方更新步骤按请求隔离，只有管理器结算后才返回最终结果，卸载时取消监听', async context => {
  const requestId = 'remielle-update-test'
  const host = startHost(context, {
    pluginManager: {
      listBundles: () => [{ name: PKG, update: 'registry' }],
      listVersions: () => ({ status: 'listed', versions: [{ version: '1.0.0', bundle: true }], registry: null }),
      async updateBundle(name, version, options) {
        assert.deepEqual([name, version, options], [PKG, '1.0.0', { requestId, registry: null }])
        const emit = host.listeners.get('plugin-manager/update-state')
        for (const step of ['checking', 'removing', 'installing', 'restoring']) {
          emit({ requestId, step })
          emit({ requestId: 'other', step: 'ignored' })
          const { body } = await invoke(progressHandler)
          assert.equal(body.running, true)
          assert.equal(body.requestId, requestId)
          assert.equal(body.step, step)
          assert.equal(body.result, undefined)
        }
        return {
          from: registry.version, to: version, result: { application: 'failed', changed: false },
          restore: { application: 'applied' },
        }
      },
    },
  })
  setSelfUpdateHooks({ resolveInstall: () => registry })
  context.after(() => setSelfUpdateHooks({ resolveInstall: null, manager: null, onUpdateFinished: null }))
  const result = await invoke((req, res) => {
    req.headers['x-remielle-update-id'] = requestId
    return host.routes.get(UPDATE_ENDPOINT)(req, res)
  }, 'POST', { version: '1.0.0' })
  assert.equal(result.body.restore, 'applied', result.body.output)
  assert.match(result.body.output, /^已恢复原版本。/)
  const progress = (await invoke(progressHandler)).body
  assert.equal(progress.running, false)
  assert.deepEqual(progress.result, { ok: false, target: '1.0.0', application: 'failed', restore: 'applied' })
  host.close()
  assert.equal(host.listeners.has('plugin-manager/update-state'), false)
})

test('失败后只在安装未变化或恢复成功时允许桌面窗重新启动', async context => {
  let answer, outcome
  installHooks(context, {
    manager: {
      listVersions: () => ({ status: 'listed', versions: [{ version: '1.0.0', bundle: true }] }),
      updateBundle: () => answer,
    },
    onUpdateFinished(value) { outcome = value },
  })
  for (const [step, changed, restore, expected] of [
    ['check', false, null, 'unchanged'], ['remove', false, null, 'unchanged'], ['install', false, null, 'unchanged'],
    ['remove', true, null, 'update-failed'], ['install', undefined, null, 'update-failed'],
    ['install', false, 'failed', 'update-failed'], ['install', false, 'cancelled', 'update-failed'],
    ['install', true, 'applied', 'applied'], ['install', true, 'restart-required', 'restart-required'],
  ]) {
    answer = { step, result: { application: 'failed', changed }, restore: restore && { application: restore } }
    outcome = undefined
    const response = await update()
    assert.equal(response.status, 500)
    if (restore === 'restart-required') assert.match(response.body.output, /已恢复原版本，重启 DSH 后生效/)
    if (restore === 'failed' || restore === 'cancelled') assert.match(response.body.output, /原版本未能恢复/)
    assert.equal(outcome, expected)
  }
})

test('one link update holds the lock from window shutdown through the success hook', async (context) => {
  const stopped = Promise.withResolvers()
  const running = Promise.withResolvers()
  const finished = Promise.withResolvers()
  const calls = []
  installHooks(context, {
    resolveInstall: () => ({ mode: 'link', repoDir: import.meta.dirname, version: '0.4.4' }),
    stopDesktopWindow() { calls.push('stop'); return stopped.promise },
    run(...args) { calls.push(args); running.resolve(); return finished.promise },
    onUpdateSuccess() { calls.push(['success', getUpdateProgress().running]); return '已关闭' },
  })
  assert.equal((await invoke(infoHandler)).body.updateSource, 'git')
  const active = update()
  try {
    assert.equal((await update()).status, 409)
    assert.deepEqual(calls, ['stop'])
    stopped.resolve()
    await running.promise
    assert.equal((await update()).status, 409)
    assert.equal((await invoke(progressHandler)).body.running, true)
  } finally {
    stopped.resolve()
    finished.resolve({ ok: true, output: 'done' })
  }
  const result = await active
  assert.equal(result.status, 200)
  assert.equal(result.body.output, 'done\n已关闭')
  assert.deepEqual(calls, ['stop', ['git', ['-C', import.meta.dirname, 'pull'], import.meta.dirname], ['success', true]])
  assert.equal(getUpdateProgress().running, false)
})

test('a failed link update diagnoses the install and releases the lock for a retry', async (context) => {
  const repoDir = import.meta.dirname
  let succeeded = false
  const commands = []
  installHooks(context, {
    resolveInstall: () => ({ mode: 'link', repoDir, version: '0.4.4' }),
    stopDesktopWindow() { return false },
    run(...args) { commands.push(args); return { ok: false, output: 'EPERM' } },
    onUpdateSuccess() { succeeded = true },
  })
  const blocked = await update()
  assert.equal(blocked.status, 500)
  assert.match(blocked.body.output, /桌宠窗口未退出/)
  assert.deepEqual(commands, [])
  setSelfUpdateHooks({ stopDesktopWindow: null })
  const failure = await update()
  assert.equal(failure.status, 500)
  assert.match(failure.body.output, /EPERM[\s\S]*自检[\s\S]*package\.json/)
  assert.deepEqual(commands, [['git', ['-C', repoDir, 'pull'], repoDir]])
  assert.equal(succeeded, false)
  assert.equal(verifyInstallIntegrity().ok, true)
  setSelfUpdateHooks({ run: () => ({ ok: true, output: 'done' }) })
  assert.equal((await update()).status, 200)
  assert.equal(succeeded, true)
})

test('unsupported installations and unexpected updater errors fail without leaving a lock', async (context) => {
  const command = context.mock.fn(() => { throw new Error('command unavailable') })
  installHooks(context, { run: command })
  for (const [resolveInstall, reason] of [
    [() => ({ version: '0.2.0' }), /无法自动增量更新/],
    [() => ({ mode: 'link', version: '0.4.4' }), /unknown install/],
    [() => { throw new Error('install unavailable') }, /install unavailable/],
    [() => ({ mode: 'link', repoDir: import.meta.dirname, version: '0.4.4' }), /command unavailable/],
  ]) {
    setSelfUpdateHooks({ resolveInstall })
    const failure = await update()
    assert.equal(failure.status, 500, String(reason))
    assert.match(failure.body.output, reason)
    assert.equal(getUpdateProgress().running, false)
  }
  assert.equal(command.mock.callCount(), 1)
})

function startDownload(context) {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const child = Object.assign(new EventEmitter(), {
    pid: 4321, stdout: new EventEmitter(), stderr: new EventEmitter(), kill: context.mock.fn(),
  })
  const kills = []
  const result = run('download', [], '.', {
    idleTimeoutMs: 1000, totalTimeoutMs: 3000,
    spawnImpl(command, args) {
      if (command === 'taskkill') kills.push(args)
      return child
    },
  })
  function checkKills(count) {
    if (process.platform === 'win32') assert.deepEqual(kills, count ? [['/PID', '4321', '/T', '/F']] : [])
    else assert.equal(child.kill.mock.callCount(), count)
  }
  return { child, result, checkKills, tick: ms => context.mock.timers.tick(ms) }
}

test('progress on either stream extends the idle deadline until output actually stops', async (context) => {
  const { child, result, checkKills, tick } = startDownload(context)
  tick(900)
  child.stdout.emit('data', 'start\n')
  tick(900)
  child.stderr.emit('data', 'progress\n')
  tick(999)
  checkKills(0)
  tick(1)
  checkKills(1)
  const failure = await result
  assert.equal(failure.ok, false)
  assert.match(failure.output, /start\nprogress\n\n\[timeout: no output for 1s/)
  tick(3000)
  checkKills(1)
})

test('continuous progress cannot postpone the total deadline', async (context) => {
  const { child, result, checkKills, tick } = startDownload(context)
  for (let elapsed = 900; elapsed < 3000; elapsed += 900) {
    tick(900)
    child.stdout.emit('data', 'progress\n')
  }
  tick(300)
  checkKills(1)
  assert.match((await result).output, /timeout: exceeded total 3s/)
})
