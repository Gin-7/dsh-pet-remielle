import assert from 'node:assert/strict'
import { test } from 'node:test'
import { base, createHarness } from './helpers/client-harness.mjs'

function positionHarness() {
  const harness = createHarness()
  const root = harness.elements.find((node) => 'data-rm2-pet-root' in node.attrs)
  root.offsetWidth = 180
  root.offsetHeight = 180
  const patches = () => harness.fetches
    .filter(({ url, options }) => url.endsWith('/config') && options.method === 'PATCH')
    .map(({ options }) => JSON.parse(options.body))
  const position = () => [root.style.left, root.style.top]
  return { harness, root, patches, position }
}

test('拖动保存最近边距，小屏钳位后重新显示能还原，重置清空全部位置存档', () => {
  const { harness, root, patches, position } = positionHarness()
  harness.send(base)
  const dock = harness.elements.find((node) => node.title === '拖动我 · 点击互动 · 右键菜单')
  root.getBoundingClientRect = () => ({ left: Number.parseFloat(root.style.left), top: Number.parseFloat(root.style.top) })
  const listen = harness.window.addEventListener
  let move
  harness.window.addEventListener = (name, handler) => {
    if (name === 'pointermove') move = handler
    listen(name, handler)
  }
  dock.listeners.get('pointerdown')[0]({ button: 0, clientX: 20, clientY: 20, preventDefault() {} })
  move({ clientX: 820, clientY: 400 })
  harness.send({ ...base, mood: '01' })
  assert.equal(dock.style.cursor, 'grabbing')
  assert.deepEqual(position(), ['800px', '380px'])
  assert.deepEqual(patches(), [])
  harness.dispatchWindowEvent('pointerup')
  assert.equal(dock.style.cursor, 'grab')
  assert.deepEqual(patches(), [{
    posX: 800, posY: 380, posAnchorX: 'right', posGapX: 300, posAnchorY: 'bottom', posGapY: 240,
  }])

  const resize = (width, height) => {
    harness.window.innerWidth = width
    harness.window.innerHeight = height
    harness.dispatchWindowEvent('resize')
  }
  resize(900, 520)
  assert.deepEqual(position(), ['420px', '100px'])
  resize(400, 300)
  assert.deepEqual(position(), ['0px', '0px'])
  harness.send({ ...base, hidden: true })
  resize(1600, 1000)
  assert.deepEqual(position(), ['0px', '0px'])
  harness.send(base)
  assert.deepEqual(position(), ['1120px', '580px'])
  assert.equal(patches().length, 1)

  dock.listeners.get('contextmenu')[0]({ preventDefault() {}, stopPropagation() {} })
  harness.click(harness.elements.find((node) => node.textContent === '重置位置').parentNode)
  assert.deepEqual(patches()[1], {
    posX: null, posY: null, posRelX: null, posRelY: null,
    posAnchorX: null, posGapX: null, posAnchorY: null, posGapY: null,
    desktopX: null, desktopY: null,
  })
  resize(1280, 800)
  assert.deepEqual(position(), ['', ''])
  assert.deepEqual([root.style.right, root.style.bottom], ['20px', '20px'])
})

test('旧比例和绝对坐标只迁移一次，已有锚点优先且卸载后停止跟随视口', () => {
  const corner = { posAnchorX: 'right', posGapX: 0, posAnchorY: 'bottom', posGapY: 0 }
  const clearRatio = { posRelX: null, posRelY: null }
  const saved = { posAnchorX: 'left', posGapX: 40, posAnchorY: 'bottom', posGapY: 25 }
  for (const [archive, expected, patch] of [
    [{ posRelX: 3, posRelY: 4 }, ['1100px', '620px'], { ...corner, ...clearRatio }],
    [{ posX: 4000, posY: 3000 }, ['1100px', '620px'], corner],
    [{ ...saved, posRelX: 0.9, posRelY: 0.1 }, ['40px', '595px'], clearRatio],
  ]) {
    const { harness, patches, position } = positionHarness()
    harness.send({ ...base, ...archive })
    harness.send({ ...base, ...archive })
    assert.deepEqual(position(), expected, JSON.stringify(archive))
    assert.equal(patches().length, 1)
    assert.partialDeepStrictEqual(patches()[0], patch)
    harness.dispose()
    harness.window.innerHeight = 400
    harness.dispatchWindowEvent('resize')
    assert.deepEqual(position(), expected)
  }
})
