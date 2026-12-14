import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  Config, CONFIG_PATCH_FIELDS, clientConfig, createSettingsScope, defaults,
  dropSubagentCompletions, migratePlatformToken, publicConfig, readSessionTitle,
} from '../src/index.js'
import { PET_ID_RE } from '../src/pets.js'

test('会话标题优先走宿主服务，服务隔离或失活时不读取会话日志', () => {
  let logReads = 0
  const session = { snapshotEvents() { logReads++; return [] } }
  const sessions = { get: () => session }
  const sessionTitle = { get: (target) => target === session ? { title: '  任务标题  ' } : undefined }
  const host = {
    sessions,
    get: (name) => name === 'sessionTitle' ? sessionTitle : undefined,
    get sessionTitle() { throw new Error('未注入') },
  }
  assert.equal(readSessionTitle(host, 'main'), '任务标题')
  assert.equal(readSessionTitle({ sessions, sessionTitle }, 'main'), '任务标题')
  host.get = () => { throw new Error('已失活') }
  assert.equal(readSessionTitle(host, 'main'), undefined)
  assert.equal(readSessionTitle({ sessions }, 'main'), undefined)
  assert.equal(logReads, 0)
})

test('配置默认值和可写字段与 schema 同步，宠物注册表隔离且客户端读不到令牌', () => {
  const fields = Object.keys(Config.dict)
  assert.deepEqual(Object.keys(defaults).sort(), [...fields].sort())
  for (const [name, field] of Object.entries(Config.dict)) {
    assert.equal(field.meta.volatile, true, name)
    assert.deepEqual(field.meta.default, defaults[name], name)
  }
  assert.equal(Config.dict.platformToken.meta.role, 'secret')
  assert.equal(Config.dict.activePetId.meta.pattern.source, PET_ID_RE.source)
  assert.equal(Config.dict.pets.inner.dict.id.meta.pattern.source, PET_ID_RE.source)
  const writable = fields.filter((name) => !['activePetId', 'pets'].includes(name)).sort()
  assert.deepEqual([...CONFIG_PATCH_FIELDS].sort(), writable)
  assert.deepEqual(Object.keys(publicConfig()).sort(), writable)
  const visible = clientConfig({ platformToken: 'private' })
  assert.deepEqual(Object.keys(visible).sort(), writable.filter((name) => name !== 'platformToken'))
})

test('注册式配置解包当前与前次值，兼容旧版更新和作用域释放', async () => {
  const current = Config({ usageMode: 'token', pets: [{ id: 'pet', name: '测试宠物', enabled: true }] })
  const previous = Config({})
  let notify
  const forms = {
    register(name, schema) {
      assert.equal(name, 'dsh-pet-remielle')
      assert.equal(schema, Config)
      return { get: () => current, watch(listener) { notify = listener } }
    },
  }
  const registered = createSettingsScope({ settings: forms })
  assert.equal(registered.get().pets[0].name, '测试宠物')
  let change
  registered.watch((next, prev) => { change = [next.usageMode, prev.usageMode, next.desktopMode] })
  notify(current, previous)
  assert.deepEqual(change, ['token', 'ledger', false])

  const owner = {}
  const updates = []
  let dispose
  let active
  const settings = {
    describe() {},
    configure(options, fiber) {
      assert.deepEqual(options, { auto: false })
      active = fiber
      return () => { active = null }
    },
    update(...args) { updates.push(args) },
  }
  const legacy = createSettingsScope({
    get: (name) => name === 'settings' ? settings : undefined,
    effect(run) { dispose = run() },
  }, current, { fiber: owner })
  assert.equal(legacy.get().usageMode, 'token')
  assert.equal(active, owner)
  await legacy.update({ desktopMode: true })
  assert.deepEqual(updates, [['dsh-pet-remielle', { desktopMode: true }]])
  dispose()
  assert.equal(active, null)
})

test('迁移只在凭据已存在或成功保存后清空旧配置，绝不覆盖已有值', async () => {
  const save = ['保存', 'DEEPSEEK_PLATFORM_TOKEN', 'legacy']
  const clear = ['清空', { platformToken: '' }]
  for (const [state, expected] of [
    ['可写', [save, clear]], ['已有', [clear]], ['失败', [save]], ['只读', []], ['缺失', []], ['空值', []],
  ]) {
    const actions = []
    const settings = {
      get: () => ({ platformToken: state === '空值' ? '  ' : ' legacy ' }),
      update(patch) { actions.push(['清空', patch]) },
    }
    const credentials = state === '缺失' ? undefined : {
      describe: () => ({ configured: state === '已有', writable: state !== '只读' }),
      async set(name, value) {
        actions.push(['保存', name, value])
        if (state === '失败') throw new Error('写入被拒')
      },
    }
    const migrated = await migratePlatformToken({ settings, credentials, logger: {} })
    assert.equal(migrated, state === '可写', state)
    assert.deepEqual(actions, expected, state)
  }
})

test('关闭子会话提醒只移除确认的子会话，分类异常不影响其他卡片', () => {
  const queue = new Map(['unknown', 'child', 'main'].map((sessionId) => [sessionId, { sessionId }]))
  const classify = (sessionId) => {
    if (sessionId === 'unknown') throw new Error('分类服务不可用')
    return sessionId === 'child'
  }
  assert.equal(dropSubagentCompletions(queue, classify), true)
  assert.deepEqual([...queue.keys()], ['unknown', 'main'])
  assert.equal(dropSubagentCompletions(queue, classify), false)
})
