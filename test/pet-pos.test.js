import assert from 'node:assert/strict'
import { test } from 'node:test'
import pos from '../src/pet-pos.cjs'

const pet = { w: 144, h: 144 }

test('主屏切到竖屏保留左 118、下 33 的边距，空间不足时逐轴收回', () => {
  const main = { w: 2560, h: 1396 }
  const anchor = pos.anchorFromPx({ x: 118, y: main.h - pet.h - 33 }, main, pet)
  assert.deepEqual(anchor, { sideX: 'left', gapX: 118, sideY: 'bottom', gapY: 33 })
  assert.deepEqual(pos.pxFromAnchor(anchor, { w: 1152, h: 2000 }, pet), { x: 118, y: 2000 - pet.h - 33 })
  assert.deepEqual(pos.pxFromAnchor(anchor, { w: 200, h: 120 }, pet), { x: 56, y: 0 })
  assert.deepEqual(pos.ratioFromPx(118, 33, { w: 100, h: 100 }, pet), { rx: 0, ry: 0 })
})

test('损坏的锚点可回退到旧比例，越界坐标迁移为可见的贴边位置', () => {
  const view = { w: 1144, h: 744 }
  const stored = { sideX: 'right', gapX: '坏值', sideY: 'top', gapY: 12 }
  assert.equal(pos.normalizeAnchor(stored), null)
  assert.equal(pos.normalizeAnchor({ ...stored, sideX: 'outside' }), null)
  assert.equal(pos.normalizeAnchor({ ...stored, sideY: 'outside' }), null)
  const restored = pos.pxFromRatio(1.2, 0.25, view, pet)
  assert.deepEqual(restored, { x: 1000, y: 150 })
  assert.deepEqual(pos.ratioFromPx(restored.x, restored.y, view, pet), { rx: 1, ry: 0.25 })
  const migrated = pos.normalizeAnchor(pos.anchorFromPx(restored, view, pet))
  assert.deepEqual(migrated, { sideX: 'right', gapX: 0, sideY: 'top', gapY: 150 })
  assert.deepEqual(pos.pxFromAnchor(migrated, view, pet), restored)
})
