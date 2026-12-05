import assert from 'node:assert/strict'
import test from 'node:test'
import {
  makeRect, hitRect, unionRect, logicalPanelSize, mapTablet, localPoint,
} from '../src/geometry.mjs'
import { buildModeCatalog } from '../src/catalog.mjs'

test('矩形命中与并集', () => {
  const a = makeRect(0, 0, 1920, 1080)
  const b = makeRect(1920, 0, 1080, 1920)
  assert.equal(hitRect(a, 1919, 1079), true)
  assert.equal(hitRect(a, 1920, 0), false)
  assert.equal(hitRect(b, 2000, 500), true)
  assert.deepEqual(unionRect([a, b]), makeRect(0, 0, 3000, 1920))
})

test('旋转与缩放共同决定逻辑尺寸', () => {
  const catalog = buildModeCatalog()
  const rotated = logicalPanelSize(catalog['1440p60'], 90, 1.25)
  assert.deepEqual(rotated, { w: 1152, h: 2048 })
  const plain = logicalPanelSize(catalog['1080p60'], 0, 1)
  assert.deepEqual(plain, { w: 1920, h: 1080 })
})

test('画板原始量程线性映射到声明可用矩形', () => {
  const usable = makeRect(1920, 0, 1080, 1920)
  const p = mapTablet([12180, 7110], [0, 32767], usable)
  assert.equal(hitRect(usable, p.x, p.y), true)
  const local = localPoint(usable, p.x, p.y)
  assert.equal(local.x, p.x - 1920)
  // 四角映射到矩形四角附近
  const origin = mapTablet([0, 0], [0, 32767], usable)
  assert.deepEqual([origin.x, origin.y], [1920, 0])
  const far = mapTablet([32767, 32767], [0, 32767], usable)
  assert.deepEqual([far.x, far.y], [3000, 1920])
})
