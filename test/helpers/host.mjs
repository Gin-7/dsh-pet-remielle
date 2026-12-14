import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { apply, STREAM_ENDPOINT } from '../../src/index.js'

export function request(method, body, { url, host = '127.0.0.1:3080', origin, remoteAddress = '127.0.0.1', localAddress } = {}) {
  return Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), {
    method, url, headers: { host, origin }, socket: { remoteAddress, localAddress },
  })
}

export async function invoke(handler, method = 'GET', body, peer) {
  const response = {
    writeHead(status) { this.status = status },
    end(payload) { this.body = JSON.parse(payload) },
  }
  await handler(request(method, body, peer), response)
  return response
}

export function startHost(context, services = {}) {
  const listeners = new Map()
  const routes = new Map()
  const cleanups = []
  function close() {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup()
  }
  context.after(close)
  const host = {
    logger: { error(message) { throw new Error(message) }, warn() {} },
    get(name) { return services[name] },
    effect(callback) {
      const cleanup = callback()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
      return cleanup
    },
    inject(names, callback) { callback(host) },
    on(name, callback) { listeners.set(name, callback); return () => listeners.delete(name) },
    webServer: {
      port: 3080,
      register(route) { routes.set(route.path, route.handler); return () => routes.delete(route.path) },
    },
  }
  apply(host)
  async function subscribe(query = '') {
    const frames = []
    const stream = Object.assign(new EventEmitter(), {
      writeHead(status) { this.status = status },
      write(chunk) {
        if (chunk.startsWith('data: ')) frames.push(JSON.parse(chunk.slice(6)))
        return true
      },
      end() { this.closed = true },
      frames,
      actions: () => frames.filter(frame => frame.kind === 'session-action'),
    })
    await routes.get(STREAM_ENDPOINT)(request('GET', undefined, { url: STREAM_ENDPOINT + query }), stream)
    return stream
  }
  return { listeners, routes, subscribe, close }
}
