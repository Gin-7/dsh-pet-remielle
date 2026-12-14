import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { clearRuntime, runtimeInfo, userDataDirOf } from '../src/runtime-info.js'

test('desktop user data follows each platform’s config root and honors XDG overrides', () => {
  const env = { HOME: '/home/test', APPDATA: 'C:/Roaming', XDG_CONFIG_HOME: '/xdg' }
  const dataDir = (platform, vars = env) => userDataDirOf({ platform, env: vars })
  assert.equal(dataDir('win32'), join(env.APPDATA, 'dsh-pet-remielle'))
  assert.equal(dataDir('win32', { USERPROFILE: 'C:/User' }), join('C:/User', 'AppData', 'Roaming', 'dsh-pet-remielle'))
  assert.equal(dataDir('darwin'), join(env.HOME, 'Library', 'Application Support', 'dsh-pet-remielle'))
  assert.equal(dataDir('linux'), join(env.XDG_CONFIG_HOME, 'dsh-pet-remielle'))
  assert.equal(dataDir('linux', { HOME: env.HOME }), join(env.HOME, '.config', 'dsh-pet-remielle'))
})

test('runtime cleanup frees only the selected files and reports zero on a repeat', async (context) => {
  const root = mkdtempSync(join(tmpdir(), 'pet-runtime-test-'))
  context.after(() => rmSync(root, { recursive: true, force: true }))
  const cacheDir = join(root, 'cache')
  const userDataDir = join(root, 'profile')
  const clear = (target) => clearRuntime({ target, cacheDir, userDataDir })
  mkdirSync(join(cacheDir, 'resources'), { recursive: true })
  writeFileSync(join(cacheDir, 'electron.exe'), Buffer.alloc(10))
  writeFileSync(join(cacheDir, 'resources', 'app.bin'), Buffer.alloc(20))
  mkdirSync(userDataDir)
  writeFileSync(join(userDataDir, 'Local State'), 'keep')

  assert.partialDeepStrictEqual(await clear('everything'), { ok: false, error: 'unknown target' })
  assert.deepEqual(await runtimeInfo({ cacheDir, userDataDir }), {
    cache: { path: cacheDir, exists: true, bytes: 30, files: 2 },
    userData: { path: userDataDir, exists: true, bytes: 4, files: 1 },
  })
  assert.partialDeepStrictEqual(await clear('cache'), { ok: true, freedBytes: 30, files: 2 })
  assert.equal(existsSync(cacheDir), false)
  assert.partialDeepStrictEqual(await clear('cache'), { ok: true, freedBytes: 0, files: 0 })
  assert.equal(readFileSync(join(userDataDir, 'Local State'), 'utf8'), 'keep')
  assert.partialDeepStrictEqual(await clear('userData'), { ok: true, freedBytes: 4, files: 1 })
  assert.equal(existsSync(userDataDir), false)
})
