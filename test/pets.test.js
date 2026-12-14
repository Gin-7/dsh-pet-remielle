import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildRegistry, isValidMood, parseAssetPath, parsePetManifest, upsertPet } from '../src/pets.js'
import { PETS_ENDPOINT, STATE_ENDPOINT } from '../src/index.js'
import { invoke, startHost } from './helpers/host.mjs'

const gifs = ['01.gif', '02.gif', '03.gif', '04.gif', '05.gif', '06.gif']

test('a newly discovered pet becomes selectable only after it is enabled', () => {
  const directories = [
    { id: 'remielle', gifs, manifest: parsePetManifest('bad json') },
    { id: 'pet-2', gifs, manifest: parsePetManifest('{"pics":15}') },
    { id: '../outside', gifs },
    { id: 'incomplete', gifs: [...gifs.slice(0, 5), '07.gif'] },
  ]
  const config = [{ id: 'remielle', enabled: true }]
  const initial = buildRegistry(directories, config, 'pet-2')
  assert.deepEqual(initial.pets.map((pet) => pet.id), ['remielle', 'pet-2', 'incomplete'])
  assert.equal(initial.pets[2].complete, false)
  assert.equal(initial.pets[0].pics, 0)
  assert.equal(initial.pets[1].enabled, false)
  assert.equal(initial.activePetId, 'remielle')

  const enabled = upsertPet(config, { id: 'pet-2', name: '小蕾米', enabled: true })
  const selected = buildRegistry(directories, enabled, 'pet-2')
  assert.equal(selected.activePetId, 'pet-2')
  assert.partialDeepStrictEqual(selected.pets[1], { name: '小蕾米', pics: 15, complete: true })
})

test('disabling the last installed pet hides it in state until it is enabled again', async (context) => {
  const config = { activePetId: 'missing', pets: ['missing', 'remielle'].map(id => ({ id, enabled: true })) }
  const scope = { get: () => config, update: patch => Object.assign(config, patch), watch: () => () => {} }
  const { routes } = startHost(context, { settings: { register: () => scope } })
  const registry = routes.get(PETS_ENDPOINT)
  const list = await invoke(registry, 'GET', undefined, { url: PETS_ENDPOINT })
  assert.equal(list.body.activePetId, 'remielle')
  assert.equal(list.body.pets.find(pet => pet.id === 'missing').available, false)
  assert.equal((await invoke(registry, 'GET', undefined, { url: PETS_ENDPOINT + '/missing' })).status, 404)
  assert.equal((await invoke(registry, 'POST', {})).status, 405)
  const edit = (id, patch) => invoke(registry, 'PATCH', patch, { url: `${PETS_ENDPOINT}/${id}` })
  assert.equal((await invoke(registry, 'PATCH', { enabled: false }, { url: PETS_ENDPOINT })).status, 404)
  assert.equal((await edit('bad%2Fid', { enabled: true })).status, 404)
  assert.equal((await edit('remielle', { unknown: true })).status, 400)
  assert.equal((await edit('remielle', { enabled: false })).body.activePetId, null)
  assert.equal((await invoke(routes.get(STATE_ENDPOINT))).body.petId, undefined)
  const restored = await edit('remielle', { enabled: true, active: true })
  assert.equal(restored.body.activePetId, 'remielle')
  assert.equal((await invoke(routes.get(STATE_ENDPOINT))).body.petId, 'remielle')
})

test('asset routes accept stickers and numbered artwork only under a safe pet directory', () => {
  const prefix = '/plugins/dsh-pet-remielle/assets'
  const asset = (path) => parseAssetPath(`${prefix}/${path}`, prefix)
  assert.deepEqual(asset('pet-2/07.gif'), { petId: 'pet-2', kind: 'gif', mood: '07' })
  assert.equal(isValidMood('07'), false)
  assert.deepEqual(asset('pet_2/pics/3.png'), { petId: 'pet_2', kind: 'pic', index: 3 })
  assert.throws(() => upsertPet([], { id: '../outside' }), /invalid pet id/)
  assert.equal(parseAssetPath(`${prefix}-other/pet/01.gif`, prefix), null)
  for (const path of [
    '../01.gif', '..%2Foutside/01.gif', '..\\outside/01.gif', '.hidden/01.gif', 'pet/../01.gif',
    'pet/01.png', 'pet/1.gif', 'pet/01.gif/extra', 'pet/pics/0.png', 'pet/pics/1.png/extra',
  ]) {
    assert.equal(asset(path), null, path)
  }
})
