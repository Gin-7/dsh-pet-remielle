const { randomBytes, timingSafeEqual } = require('node:crypto')
const { once } = require('node:events')
const { mkdtempSync, rmdirSync } = require('node:fs')
const { createServer, request } = require('node:http')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { Readable } = require('node:stream')

const DESKTOP_ORIGIN = 'remielle-pet://app'
const PREFIX = '/plugins/dsh-pet-remielle'
const READY_PATH = `${PREFIX}/desktop/ready`
const OPEN_WEB_PATH = `${PREFIX}/desktop/open-web`
const SESSION_OPEN_PATH = `${PREFIX}/session/open`
const SESSION_WINDOW_PATH = `${PREFIX}/session/window`
const CHANNEL_HEADER = 'x-remielle-window'
const localRequests = new WeakSet()
const readPaths = new Set([
  '/state', '/pet-view', '/balance', '/balance-widget.js',
  '/session-order.js', '/pet-tip.js', '/gif-frame.js', '/bubble-title.js', '/visual-sync.js',
])

function desktopRequestAllowed(method, path, renderer = false) {
  if (typeof path !== 'string' || !path.startsWith(`${PREFIX}/`)) return false
  const endpoint = path.slice(PREFIX.length).split('?')[0]
  if (method === 'GET') {
    return readPaths.has(endpoint) || endpoint.startsWith('/assets/')
      || path === `${PREFIX}/stream?client=pet`
  }
  if (method === 'PATCH') return endpoint === '/config'
  return method === 'POST' && (endpoint === '/session/open' || endpoint === '/completion/ack'
    || (!renderer && (path === READY_PATH || path === OPEN_WEB_PATH || path === SESSION_WINDOW_PATH)))
}

function openDesktopChannel(handle, logger) {
  const key = randomBytes(32).toString('hex')
  const secret = Buffer.from(key)
  const dir = process.platform === 'win32' ? null : mkdtempSync(join(tmpdir(), 'rm-pet-'))
  const socketPath = dir ? join(dir, 'app.sock') : `\\\\.\\pipe\\remielle-${key.slice(0, 24)}`
  const server = createServer((incoming, outgoing) => {
    const value = incoming.headers[CHANNEL_HEADER]
    if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)
      || !timingSafeEqual(secret, Buffer.from(value))) {
      outgoing.writeHead(403).end()
      return
    }
    if (!desktopRequestAllowed(incoming.method, incoming.url)) {
      outgoing.writeHead(404).end()
      return
    }
    localRequests.add(incoming)
    Promise.resolve().then(() => handle(incoming, outgoing)).catch((error) => {
      logger.error?.(`dsh-pet-remielle: 桌面通道请求失败：${String(error)}`)
      if (outgoing.headersSent) outgoing.destroy()
      else outgoing.writeHead(500).end()
    })
  })
  const ready = once(server, 'listening')
  server.listen(socketPath)
  let closed = false
  return {
    socketPath, key, ready,
    close() {
      if (closed) return
      closed = true
      server.close(() => {
        if (dir) {
          try { rmdirSync(dir) } catch (error) {
            logger.warn?.(`dsh-pet-remielle: 无法清理桌面通道目录：${error.code}`)
          }
        }
      })
      server.closeAllConnections()
    },
  }
}

function requestDesktopChannel(channel, incoming, { renderer = false } = {}) {
  const target = new URL(incoming.url)
  const path = target.pathname + target.search
  const method = incoming.method
  if (target.protocol !== 'remielle-pet:' || target.host !== 'app' || !desktopRequestAllowed(method, path, renderer)) {
    return Promise.resolve(new Response(null, { status: 404 }))
  }
  return new Promise((resolve, reject) => {
    const headers = { [CHANNEL_HEADER]: channel.key }
    if (incoming.body) headers['content-type'] = 'application/json'
    const outgoing = request({ socketPath: channel.socketPath, method, path, headers, signal: incoming.signal }, (response) => {
      const body = [204, 304].includes(response.statusCode) ? null : Readable.toWeb(response)
      if (!body) response.resume()
      resolve(new Response(body, { status: response.statusCode, headers: response.headers }))
    })
    outgoing.on('error', reject)
    if (incoming.body) {
      const body = Readable.fromWeb(incoming.body)
      body.once('error', (error) => outgoing.destroy(error))
      body.pipe(outgoing)
    } else {
      outgoing.end()
    }
  })
}

module.exports = {
  DESKTOP_ORIGIN, READY_PATH, OPEN_WEB_PATH, SESSION_OPEN_PATH, SESSION_WINDOW_PATH, openDesktopChannel, requestDesktopChannel,
  isDesktopRequest: (incoming) => localRequests.has(incoming),
}
