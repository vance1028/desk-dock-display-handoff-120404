import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { parseEdid, buildEdid, identityKey, distinguishable, parseDtd } from '../src/edid.mjs'
import { BASE_MODES, buildModeCatalog, matchTiming } from '../src/catalog.mjs'

test('来件 EDID：同厂商同型号、序列均为 0，仅时序像素时钟不同', async () => {
  const left = parseEdid(await readFile(new URL('../assets/left.edid', import.meta.url)))
  const right = parseEdid(await readFile(new URL('../assets/right.edid', import.meta.url)))
  assert.equal(left.checksumOk, true)
  assert.equal(right.checksumOk, true)
  assert.equal(left.serial, 0)
  assert.equal(right.serial, 0)
  assert.equal(identityKey(left), identityKey(right))
  assert.equal(distinguishable(left), false)
  assert.notEqual(
    left.preferredTimings[0].clockMHz,
    right.preferredTimings[0].clockMHz,
  )
})

test('合成 EDID 构造后可被解析回模式，且校验和为 0', () => {
  const buf = buildEdid({
    manufacturer: 'SYN', productCode: 0x2001, serial: 77,
    timings: [BASE_MODES['1080p60'], BASE_MODES['1440p60'], BASE_MODES['1440p30']],
  })
  assert.equal(buf.length, 128)
  assert.equal(buf.reduce((n, x) => n + x, 0) % 256, 0)
  const parsed = parseEdid(buf)
  assert.equal(parsed.serial, 77)
  assert.equal(distinguishable(parsed), true)
  assert.equal(parsed.names[0], 'SYNTH-DISP')
  const catalog = buildModeCatalog()
  const ids = parsed.preferredTimings.map((t) => matchTiming(t, catalog))
  assert.deepEqual(ids, ['1080p60', '1440p60', '1440p30'])
})

test('同型无序列屏幕身份不可区分；带序列屏幕可区分', () => {
  const a = parseEdid(buildEdid({ serial: 0 }))
  const b = parseEdid(buildEdid({ serial: 0 }))
  const c = parseEdid(buildEdid({ serial: 9 }))
  assert.equal(identityKey(a), identityKey(b))
  assert.notEqual(identityKey(a), identityKey(c))
  assert.equal(distinguishable(a), false)
  assert.equal(distinguishable(c), true)
})

test('DTD 往返保留分辨率与刷新率', () => {
  const catalog = buildModeCatalog()
  for (const id of ['1080p60', '1440p60', '1440p30']) {
    const timing = parseDtd(buildEdid({ timings: [catalog[id]] }).subarray(0x36, 0x48))
    assert.equal(timing.hActive, catalog[id].w)
    assert.equal(timing.vActive, catalog[id].h)
    assert.ok(Math.abs(timing.refreshHz - catalog[id].refresh) < 0.5)
  }
})

test('像素时钟优先匹配来件 EDID 的首选模式', async () => {
  const catalog = buildModeCatalog([
    { mode: '1080p60', cost: 26 },
    { mode: '1440p60', cost: 38 },
    { mode: '1440p30', cost: 28 },
  ])
  const left = parseEdid(await readFile(new URL('../assets/left.edid', import.meta.url)))
  const right = parseEdid(await readFile(new URL('../assets/right.edid', import.meta.url)))
  assert.equal(matchTiming(left.preferredTimings[0], catalog), '1080p60')
  assert.equal(matchTiming(right.preferredTimings[0], catalog), '1440p60')
})
