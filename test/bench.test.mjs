import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import test from 'node:test'
import { Bench } from '../src/bench.mjs'

const input = resolve(import.meta.dirname, '..', 'data', 'inputs.json')

const LAYOUT = [
  { physical: 'folio-left', rect: [0, 0, 1920, 1080], scale: 1, rotation: 0, requestedMode: '1440p60' },
  { physical: 'folio-right', rect: [1920, 0, 1080, 1920], scale: 1.25, rotation: 90, requestedMode: '1440p60' },
]

async function seeded() {
  const bench = await Bench.fromFile(input)
  await bench.seedScenario()
  return bench
}

test('seed 后 D1 双屏 shown 确认、双 1440p60 恰好打满 76', async () => {
  const bench = await seeded()
  const status = bench.status()
  assert.equal(status.activeDock.id, 'D1')
  assert.deepEqual(status.bandwidth, {
    dock: 'D1', used: 76, limit: 76, remaining: 0,
    mirrorRule: '镜像组按一个输出计费，扩展各输出独立计费',
  })
  for (const surface of status.surfaces) {
    assert.equal(surface.confirmed, true)
    assert.equal(surface.actualMode, '1440p60')
    assert.ok(surface.cue)
  }
})

test('同型屏 EDID 身份重复，状态里标明只能靠 cue 辨认', async () => {
  const bench = await seeded()
  const dup = bench.status().duplicateIdentities
  assert.equal(dup.length, 1)
  assert.deepEqual(dup[0].displays.sort(), ['L', 'R'])
  assert.equal(dup[0].resolvableBy, 'cue-only')
})

test('旧坞启动标识之外的 reported 被拒收，不能作为恢复依据', async () => {
  const bench = await seeded()
  bench.attachDock('D2')
  const accepted = bench.ingest({
    kind: 'reported', dock: 'D2', port: 9, boot: 'stale-old', edid: 'left.edid',
  })
  assert.equal(accepted, false)
  assert.equal(bench.staleEvents.at(-1).reason, 'stale-boot')
})

test('旧坞缓存上报：无 pending 端口的 reported 一律拒收并记录原因', async () => {
  const bench = await seeded()
  const accepted = bench.ingest({
    kind: 'reported', dock: 'D1', port: 7, boot: bench.dockBoot.get('D1'), edid: 'left.edid',
  })
  assert.equal(accepted, false)
  assert.equal(bench.staleEvents.at(-1).reason, 'no-pending-port')
  // 已有的两块屏状态不受缓存上报影响
  assert.equal(bench.surfaces.get('folio-left').confirmed, true)
})

test('切换后活动笔在区域确认前冻结，拒绝提交到未确认画布', async () => {
  const bench = await seeded()
  bench.installLayout(LAYOUT)
  bench.setTabletArea('folio-right')
  const before = bench.tap({ stroke: 'A4', phase: 'move', raw: [12180, 7110], boot: 'tb4' })
  assert.equal(before.accepted, true)
  assert.equal(before.physical, 'folio-right')

  bench.switchDock('D2')
  bench.connectDisplay('D2', 1, 'L')
  bench.connectDisplay('D2', 2, 'R')
  bench.clock.advance(35) // connected/reported 已发生，shown 尚未确认
  const frozen = bench.tap({ stroke: 'A4', phase: 'move', raw: [13000, 7000], boot: 'tb4' })
  assert.equal(frozen.accepted, false)
  assert.equal(frozen.reason, 'mapping-frozen-unconfirmed')
  assert.equal(bench.status().tablet.activeStroke.frozen, true)
})

test('只确认共享左屏即可恢复共享，不必等右屏全稳', async () => {
  const bench = await seeded()
  bench.switchDock('D2')
  bench.connectDisplay('D2', 1, 'L')
  bench.connectDisplay('D2', 2, 'R')
  const share = bench.shares.get('W5')
  assert.equal(share.interrupted, true)

  bench.clock.advance(200)
  bench.confirmCue('left-grid', { mode: '1080p60' })
  const after = bench.shares.get('W5')
  assert.equal(after.interrupted, false)
  assert.equal(after.recoveredAt, bench.t)
  const left = bench.surfaces.get('folio-left')
  assert.equal(left.actualMode, '1080p60')
})

test('D2 带宽 58 撑不住双 1440p60：实际回报降级且原因可查', async () => {
  const bench = await seeded()
  bench.switchDock('D2')
  bench.connectDisplay('D2', 1, 'L')
  bench.connectDisplay('D2', 2, 'R')
  bench.clock.advance(200)
  bench.confirmCue('left-grid', { mode: '1080p60' })
  bench.confirmCue('right-grid', { mode: '1440p30' })
  bench.installLayout(LAYOUT)

  const status = bench.status()
  assert.ok(status.bandwidth.used <= 58)
  for (const surface of status.surfaces) {
    assert.notEqual(surface.actualMode, '1440p60')
    assert.ok(surface.reasons.some((r) => r.startsWith('downgraded')))
  }
})

test('cue 确认后同一原始笔点仍落在同一物理设计区域', async () => {
  const bench = await seeded()
  bench.installLayout(LAYOUT)
  bench.setTabletArea('folio-right')
  const first = bench.tap({ stroke: 'A4', phase: 'move', raw: [12180, 7110], boot: 'tb4' })

  bench.switchDock('D2')
  bench.connectDisplay('D2', 1, 'L')
  bench.connectDisplay('D2', 2, 'R')
  bench.clock.advance(200)
  bench.confirmCue('left-grid', { mode: '1080p60' })
  bench.confirmCue('right-grid', { mode: '1440p30' })
  bench.installLayout(LAYOUT)
  const second = bench.tap({ stroke: 'A4', phase: 'move', raw: [12180, 7110], boot: 'tb4' })

  assert.equal(second.accepted, true)
  assert.equal(second.physical, first.physical)
  assert.equal(second.point.x, first.point.x)
  assert.equal(second.point.y, first.point.y)
  assert.equal(second.mode, '1440p30')
})

test('last 可复查上一笔触点的真实布局快照与落点', async () => {
  const bench = await seeded()
  bench.installLayout(LAYOUT)
  bench.setTabletArea('folio-right')
  bench.tap({ stroke: 'A4', phase: 'move', raw: [12180, 7110], boot: 'tb4' })
  const contact = bench.lastContact('A4')
  assert.equal(contact.physical, 'folio-right')
  assert.equal(contact.layoutSnapshot.length, 2)
  assert.deepEqual(contact.rect, { x: 1920, y: 0, w: 1080, h: 1920 })
})

test('镜像组只按一个输出计带宽，与扩展成本不同', async () => {
  const bench = await seeded()
  bench.confirmCue('left-grid', { mode: '1080p60' })
  bench.confirmCue('right-grid', { mode: '1080p60' })
  bench.installLayout([
    { physical: 'folio-left', rect: [0, 0, 1920, 1080], scale: 1, rotation: 0,
      role: 'mirror', mirrorGroup: 'm1', requestedMode: '1080p60' },
    { physical: 'folio-right', rect: [0, 0, 1920, 1080], scale: 1, rotation: 0,
      role: 'mirror', mirrorGroup: 'm1', requestedMode: '1080p60' },
  ])
  assert.equal(bench.status().bandwidth.used, 26)
  bench.installLayout([
    { physical: 'folio-left', rect: [0, 0, 1920, 1080], scale: 1, rotation: 0, requestedMode: '1080p60' },
    { physical: 'folio-right', rect: [1920, 0, 1080, 1920], scale: 1.25, rotation: 90, requestedMode: '1080p60' },
  ])
  assert.equal(bench.status().bandwidth.used, 52)
})

test('带唯一序列的合成屏身份可独立区分，热插拔三时刻完整且无需 cue', async () => {
  const bench = await seeded()
  bench.addSyntheticDisplay({
    id: 'U1', serial: 101, manufacturer: 'SYN', productCode: 0x3001,
    modes: ['1080p60'], physical: 'folio-extra',
  })
  const d = bench.displays.get('U1')
  assert.equal(d.unique, true)
  assert.equal(bench.status().duplicateIdentities.length, 1) // L/R 仍重复

  bench.attachDock('D2')
  bench.connectDisplay('D2', 3, 'U1', { mode: '1080p60' })
  bench.clock.advance(120)
  const attach = bench.status().attachments.find((a) => a.port === 'D2:3')
  assert.equal(attach.display, 'U1')
  assert.ok(attach.connectedAt < attach.reportedAt)
  assert.ok(attach.reportedAt < attach.shownAt)
  assert.equal(bench.surfaces.get('folio-extra').confirmed, true)
  assert.equal(bench.surfaces.get('folio-extra').actualMode, '1080p60')
})

test('拔线后区域标记未确认且拒绝笔输入', async () => {
  const bench = await seeded()
  bench.installLayout(LAYOUT)
  bench.setTabletArea('folio-right')
  bench.disconnectDisplay('D1', 2)
  const result = bench.tap({ stroke: 'A4', phase: 'move', raw: [12180, 7110], boot: 'tb4' })
  assert.equal(result.accepted, false)
  assert.equal(result.reason, 'no-confirmed-tablet-area')
  const right = bench.surfaces.get('folio-right')
  assert.equal(right.confirmed, false)
  assert.deepEqual(right.reasons, ['display-disconnected'])
})
