import assert from 'node:assert/strict'
import { test } from 'node:test'
import gif from '../src/gif-frame.cjs'

test('pausing a looping GIF skips invalid delays and restarts timing after a source change', (context) => {
  const delays = [30, -5, NaN, 70]
  const clock = context.mock.method(performance, 'now', () => 1000)
  const image = new EventTarget()
  gif.watch(image)
  assert.equal(gif.livedMs(image), 0)
  image.dispatchEvent(new Event('load'))
  clock.mock.mockImplementation(() => 1030)
  assert.equal(gif.indexAt(delays, gif.livedMs(image)), 3)
  image.dispatchEvent(new Event('load'))
  assert.equal(gif.indexAt(delays, gif.livedMs(image)), 0)
  assert.equal(gif.totalDuration(delays), 100)
  assert.equal(gif.indexAt(delays, 29), 0)
  assert.equal(gif.indexAt(delays, 100), 0)
  assert.equal(gif.indexAt(delays, 230), 3)
  assert.equal(gif.indexAt(delays, -1), 3)
  assert.equal(gif.indexAt([0, 0], 5), 0)
  assert.equal(gif.indexAt([], 5), 0)
})

test('pause falls back without WebCodecs and reuses warmed frames when decoding is available', async (context) => {
  const sticker = '/plugins/dsh-pet-remielle/assets/remielle/06.GIF?v=1'
  assert.equal(await gif.freeze(sticker, 1234), null)
  const fetch = context.mock.method(globalThis, 'fetch', async () => new Response('gif'))
  const close = context.mock.fn()
  const drawImage = context.mock.fn()
  const canvas = { getContext: () => ({ drawImage }), toDataURL: () => 'data:image/png;base64,AA==' }
  const previousDocument = globalThis.document
  const previousDecoder = globalThis.ImageDecoder
  context.after(() => {
    globalThis.document = previousDocument
    globalThis.ImageDecoder = previousDecoder
  })
  globalThis.document = { createElement: () => canvas }
  globalThis.ImageDecoder = class {
    completed = Promise.resolve()
    tracks = { selectedTrack: { frameCount: 2, codedWidth: 30, codedHeight: 40 } }
    async decode({ frameIndex }) { return { image: { frameIndex, duration: 30_000, close } } }
    close() {}
  }
  assert.equal(await gif.freeze('pics/1.png', 30), null)
  const timeline = await gif.warm(sticker)
  assert.deepEqual(timeline.durations, [30, 30])
  assert.equal(await gif.freeze(sticker, 90), canvas.toDataURL())
  assert.equal(drawImage.mock.calls[0].arguments[0].frameIndex, 1)
  assert.deepEqual([canvas.width, canvas.height], [30, 40])
  assert.equal(close.mock.callCount(), 3)
  assert.equal(fetch.mock.callCount(), 1)
})
