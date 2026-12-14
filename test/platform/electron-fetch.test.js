import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import {
  ELECTRON_VERSION, downloadMirrors, ensureElectronRuntime, isUsableElectronRoot,
  requiredRuntimeFiles, runtimeCacheDir,
} from '../../src/electron-fetch.mjs'

const archive = 'verified archive'

function installation(context, platform = 'win32', arch = 'x64') {
  const root = mkdtempSync(join(tmpdir(), 'pet-install-'))
  context.after(() => rmSync(root, { recursive: true, force: true }))
  const options = {
    platform, arch, env: { DSH_PET_ELECTRON_CACHE: root },
    legacyVendorDir: join(root, 'vendor'),
    mirrors: downloadMirrors(undefined, platform, arch),
    artifactSha256: createHash('sha256').update(archive).digest('hex'),
    fetchImpl: () => assert.fail('不应下载'),
    spawnImpl: () => assert.fail('不应解压'),
  }
  return { options, cache: runtimeCacheDir(options) }
}

function writeRuntime(root, platform, version = ELECTRON_VERSION) {
  for (const file of requiredRuntimeFiles(platform)) {
    const target = join(root, file)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, 'runtime')
  }
  writeFileSync(join(root, 'version'), version)
}

function extractor(extract) {
  return (_command, _args, { cwd }) => {
    const child = new EventEmitter()
    extract(cwd)
    queueMicrotask(() => child.emit('exit', 0))
    return child
  }
}

test('同版本的 macOS 旧安装可离线迁移，后续启动直接复用包外缓存', async context => {
  const { options, cache } = installation(context, 'darwin', 'arm64')
  writeRuntime(options.legacyVendorDir, 'darwin')
  const binary = join(cache, 'Electron.app', 'Contents', 'MacOS', 'Electron')
  assert.equal(await ensureElectronRuntime(options), binary)
  assert.equal(existsSync(options.legacyVendorDir), false)
  assert.ok(existsSync(binary))
  assert.equal(await ensureElectronRuntime(options), binary)
})

test('修复只有 exe 的缓存时，首个镜像传输中断后从备用镜像完整重装', async context => {
  const { options, cache } = installation(context)
  mkdirSync(cache, { recursive: true })
  writeFileSync(join(cache, 'electron.exe'), '残留')
  const tried = []
  const progress = []
  let attempts = 0
  const download = {
    ...options,
    onProgress: message => progress.push(message),
    fetchImpl: async url => {
      tried.push(url)
      if (tried.length > 1) return new Response(archive, { headers: { 'content-length': String(archive.length) } })
      return new Response(new ReadableStream({
        start(controller) { controller.enqueue(Buffer.from('partial')) },
        pull(controller) { controller.error(new Error('connection reset')) },
      }))
    },
    spawnImpl: extractor(dir => {
      const partial = join(dir, 'partial')
      if (++attempts === 1) {
        writeFileSync(partial, 'incomplete')
        throw new Error('extractor failed')
      }
      assert.equal(existsSync(partial), false)
      writeRuntime(join(dir, 'dist'), 'win32')
    }),
  }
  const [binary, concurrent] = await Promise.all([ensureElectronRuntime(download), ensureElectronRuntime(download)])
  assert.equal(concurrent, binary)
  assert.equal(attempts, 2)
  const name = `electron-v${ELECTRON_VERSION}-win32-x64.zip`
  assert.deepEqual(tried, [
    `https://registry.npmmirror.com/-/binary/electron/v${ELECTRON_VERSION}/${name}`,
    `https://github.com/electron/electron/releases/download/v${ELECTRON_VERSION}/${name}`,
  ])
  assert.equal(binary, join(cache, 'electron.exe'))
  assert.match(progress.join('\n'), /connection reset[\s\S]*100%[\s\S]*已就绪/)
  assert.ok(existsSync(join(cache, 'resources', 'default_app.asar')))
  assert.ok(isUsableElectronRoot(cache, 'win32'))
})

test('旧版本不能冒充当前版本，升级解压缺文件时保留原安装且不发布残缺缓存', async context => {
  const { options, cache } = installation(context)
  writeRuntime(options.legacyVendorDir, 'win32', '0.9.0')
  await assert.rejects(ensureElectronRuntime({
    ...options,
    fetchImpl: async () => new Response(archive),
    spawnImpl: extractor(dir => writeFileSync(join(dir, 'electron.exe'), '残缺')),
  }), /运行时不完整/)
  assert.ok(existsSync(join(options.legacyVendorDir, 'electron.exe')))
  assert.equal(existsSync(cache), false)
})

test('镜像重定向不能降级到 HTTP 或离开可信主机', async context => {
  const { options, cache } = installation(context)
  const requested = []
  await assert.rejects(ensureElectronRuntime({
    ...options,
    fetchImpl: async (url, { redirect }) => {
      requested.push({ url, redirect })
      return Response.redirect(url === options.mirrors[0] ? 'http://github.com/file.zip' : 'https://other.test/file.zip')
    },
  }), /allowlist/)
  assert.deepEqual(requested, options.mirrors.map(url => ({ url, redirect: 'manual' })))
  await assert.rejects(ensureElectronRuntime({
    ...options, mirrors: options.mirrors.slice(0, 1),
    fetchImpl: async url => Response.redirect(url),
  }), /重定向次数过多/)
  assert.equal(existsSync(cache), false)
})

test('各下载源都必须通过声明长度、实际体积和摘要校验才可解压', async context => {
  const { options, cache } = installation(context)
  const extract = context.mock.fn(options.spawnImpl)
  const progress = []
  const responses = [
    new Response(archive, { headers: { 'content-length': String(archive.length) } }),
    new Response(archive),
    new Response('short', { headers: { 'content-length': '10' } }),
    new Response('tampered'),
  ]
  await assert.rejects(ensureElectronRuntime({
    ...options,
    onProgress: message => progress.push(message),
    mirrors: responses.map((_, index) => `${options.mirrors[0]}?mirror=${index}`),
    limits: { maxCompressedBytes: archive.length - 1 },
    fetchImpl: async () => responses.shift(),
    spawnImpl: extract,
  }), /SHA-256/)
  assert.equal(progress.filter(message => /超过.*字节限制/.test(message)).length, 2)
  assert.match(progress.join('\n'), /Content-Length 不符/)
  assert.equal(extract.mock.callCount(), 0)
  assert.equal(existsSync(cache), false)
})
