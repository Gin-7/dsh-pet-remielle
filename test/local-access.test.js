import assert from 'node:assert/strict'
import { test } from 'node:test'
import { localHostOk } from '../src/local-access.js'
import { request } from './helpers/host.mjs'

test('loopback access checks the socket, host and origin including the port', () => {
  for (const peer of [
    { host: 'localhost:3080' }, { remoteAddress: '::1', host: '[::1]:3080' },
    { remoteAddress: '::ffff:127.0.0.1', origin: 'http://127.0.0.1:3080' },
  ]) assert.equal(localHostOk(request('GET', undefined, peer)), true, JSON.stringify(peer))
  for (const peer of [
    { remoteAddress: '192.168.1.20' }, { host: 'evil.example:3080' }, { host: '127.0.0.1:bad' },
    { origin: 'https://evil.example' }, { origin: 'http://127.0.0.1:3081' }, { origin: 'null' }, { host: '' },
  ]) assert.equal(localHostOk(request('GET', undefined, peer)), false, JSON.stringify(peer))
})

test('only opted-in routes accept the same machine on its LAN bind address', () => {
  const peer = { remoteAddress: '::ffff:192.168.1.5', localAddress: '192.168.1.5', host: '192.168.1.5:3080' }
  const options = { allowLocalAddress: true }
  const local = request('GET', undefined, peer)
  assert.equal(localHostOk(local), false)
  assert.equal(localHostOk(local, options), true)
  const ipv6 = { localAddress: 'fe80::1%3', remoteAddress: 'fe80::1%3', host: '[fe80::1]:3080' }
  assert.equal(localHostOk(request('GET', undefined, ipv6), options), true)
  local.headers.host = 'evil.example:3080'
  assert.equal(localHostOk(local, options), false)
})
