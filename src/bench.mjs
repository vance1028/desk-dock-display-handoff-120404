// 扩展坞台架核心：主机、坞、显示设备、画板的本地仿真。
// 关键事实都来自显示端 shown 的真实反馈与测试图 cue，而不是端口顺序或旧缓存。

import { readFile } from 'node:fs/promises'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SimClock } from './clock.mjs'
import { buildModeCatalog, matchTiming } from './catalog.mjs'
import { parseEdid, buildEdid, identityKey, distinguishable } from './edid.mjs'
import {
  makeRect, hitRect, logicalPanelSize,
  mapTablet, localPoint,
} from './geometry.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(here, '..')
const EDID_DELAY_MS = 30   // connected -> 旧坞可能先报缓存 EDID
const SHOWN_DELAY_MS = 90  // 显示端实际确认当前模式的时刻

function surfaceKey(physical) {
  return `surface:${physical}`
}

export class Bench {
  constructor(data, assetsDir = resolve(ROOT, 'assets'), options = {}) {
    this.data = data
    this.assetsDir = assetsDir
    this.clock = new SimClock()
    this.catalog = buildModeCatalog(data.modeCost)
    this.options = { edidDelay: EDID_DELAY_MS, shownDelay: SHOWN_DELAY_MS, ...options }
    this.host = { id: data.host ?? 'HOST-1' }
    this.docks = new Map()
    this.displays = new Map()
    this.surfaces = new Map()
    this.tablet = {
      range: data.tablet?.range ?? [0, 32767],
      readyAt: data.tablet?.readyAt ?? 0,
      usableRect: null,
      usablePhysical: null,
      ready: false,
      activeStroke: null,
      contacts: [],
      seq: 0,
    }
    this.shares = new Map()
    this.attachments = new Map() // `${dockId}:${port}` -> { displayId, boot }
    this.cues = new Map((data.cues ?? []).map((c) => [c.code, c.physical]))
    this.events = []
    this.staleEvents = []
    this.dockBoot = new Map()
    this.bootCounter = 0
    this.lastLayout = null
    this.history = [] // 每次动作的裁决记录，供复查

    for (const d of data.docks) this.docks.set(d.id, { ...d, connectedHost: null, boot: null })
  }

  static async fromFile(inputPath, options = {}) {
    const data = JSON.parse(await readFile(inputPath, 'utf8'))
    return new Bench(data, resolve(dirname(inputPath), '..', 'assets'), options)
  }

  static async default(options = {}) {
    return Bench.fromFile(resolve(ROOT, 'data', 'inputs.json'), options)
  }

  get t() {
    return this.clock.now()
  }

  // ---------- 显示设备与 EDID ----------

  // 从资料中的 assets EDID 建立显示设备。
  async addAssetDisplay(spec) {
    const buf = await readFile(resolve(this.assetsDir, spec.edid))
    const parsed = parseEdid(buf)
    const preferredModes = parsed.preferredTimings
      .map((timing) => matchTiming(timing, this.catalog))
      .filter(Boolean)
    const display = {
      id: spec.id,
      physical: spec.physical ?? null,
      physicalConfirmed: false,
      edidBytes: buf,
      edid: parsed,
      identity: identityKey(parsed),
      unique: distinguishable(parsed),
      preferredModes: [...new Set(preferredModes)],
      supportedModes: Object.keys(this.catalog),
    }
    this.displays.set(display.id, display)
    return display
  }

  // 构造一块合成屏；serial 为 0 时与同型屏重复标识。
  addSyntheticDisplay({ id, name = 'SYNTH-DISP', manufacturer, productCode, serial = 0,
    modes = ['1080p60'], physical = null }) {
    const modeObjs = modes.map((m) => this.catalog[m])
    const buf = buildEdid({ manufacturer, productCode, serial, name, timings: modeObjs })
    const parsed = parseEdid(buf)
    const display = {
      id,
      physical: physical ?? null,
      physicalConfirmed: Boolean(physical),
      edidBytes: buf,
      edid: parsed,
      identity: identityKey(parsed),
      unique: distinguishable(parsed),
      preferredModes: [...modes],
      supportedModes: [...modes],
    }
    this.displays.set(display.id, display)
    return display
  }

  // ---------- 坞与热插拔 ----------

  #newBoot(dockId) {
    this.bootCounter += 1
    const boot = `b${this.bootCounter.toString(16)}`
    this.dockBoot.set(dockId, boot)
    const dock = this.docks.get(dockId)
    if (dock) dock.boot = boot
    return boot
  }

  #portOf(dockId, port) {
    const dock = this.docks.get(dockId)
    if (!dock) throw new Error(`坞 ${dockId} 不存在`)
    return { dock, key: `${dockId}:${port}` }
  }

  #record(event, verdict, detail) {
    this.events.push({ ...event, at: event.at ?? this.t })
    this.history.push({ at: this.t, kind: event.kind, verdict, ...detail })
  }

  // 处理一个外部事件（connected / reported / shown），返回是否被当前链路接受。
  // 旧坞残留上报会被识别为 stale 而不是恢复依据。
  ingest(event) {
    const ev = { ...event, at: event.at ?? this.t }
    const dock = this.docks.get(ev.dock)
    if (!dock) {
      this.staleEvents.push({ ...ev, reason: 'dock-unknown' })
      return false
    }
    if (ev.boot && this.dockBoot.get(ev.dock) && ev.boot !== this.dockBoot.get(ev.dock)) {
      this.staleEvents.push({ ...ev, reason: 'stale-boot' })
      return false
    }
    const key = `${ev.dock}:${ev.port}`

    if (ev.kind === 'connected') {
      const existing = this.attachments.get(key)
      if (existing) {
        this.staleEvents.push({ ...ev, reason: 'port-occupied' })
        return false
      }
      this.attachments.set(key, { displayId: null, boot: ev.boot ?? this.dockBoot.get(ev.dock), connectedAt: ev.at })
      this.#record(ev, 'connected', { port: ev.port })
      return true
    }

    if (ev.kind === 'reported') {
      const attach = this.attachments.get(key)
      if (!attach || attach.displayId) {
        this.staleEvents.push({ ...ev, reason: 'no-pending-port' })
        return false
      }
      // EDID 资料定位：先查资料文件名，再查已知显示的原始字节。
      const candidate = [...this.displays.values()].find(
        (d) => (ev.edid && d.edidBytes && this.#sameAssetName(d, ev.edid)) ||
          (ev.bytes && d.edidBytes && Buffer.from(ev.bytes).equals(d.edidBytes)),
      )
      if (!candidate) {
        this.staleEvents.push({ ...ev, reason: 'edid-unknown' })
        return false
      }
      attach.displayId = candidate.id
      attach.reportedAt = ev.at
      const parsed = candidate.edid
      this.#record(ev, 'reported', {
        port: ev.port,
        display: candidate.id,
        identity: identityKey(parsed),
        unique: distinguishable(parsed),
      })
      return true
    }

    if (ev.kind === 'shown') {
      const attach = this.attachments.get(key)
      if (!attach || !attach.displayId) {
        this.staleEvents.push({ ...ev, reason: 'no-reported-display' })
        return false
      }
      const display = this.displays.get(attach.displayId)
      let physical = display.physical
      if (ev.cue) {
        const cuePhysical = this.cues.get(ev.cue)
        if (!cuePhysical) {
          this.staleEvents.push({ ...ev, reason: 'cue-unknown' })
          return false
        }
        physical = cuePhysical
      }
      if (!physical) {
        this.staleEvents.push({ ...ev, reason: 'no-physical-name' })
        return false
      }
      const mode = ev.mode ? this.catalog[ev.mode] : null
      if (ev.mode && !mode) {
        this.staleEvents.push({ ...ev, reason: 'mode-unknown' })
        return false
      }
      attach.shownAt = ev.at
      attach.cue = ev.cue ?? null
      display.physical = physical
      display.physicalConfirmed = true
      display.lastShownAt = ev.at
      const surface = this.#ensureSurface(physical, { cue: ev.cue ?? null })
      if (mode) surface.shownMode = mode.id
      if (mode) this.#applyShownMode(physical, mode, ev)
      this.#record(ev, 'shown', { port: ev.port, display: display.id, physical, mode: ev.mode ?? null })
      this.replan()
      return true
    }

    this.staleEvents.push({ ...ev, reason: 'kind-unknown' })
    return false
  }

  #sameAssetName(display, edidName) {
    const spec = this.data.displays?.find((d) => d.id === display.id)
    return spec?.edid === edidName
  }

  #ensureSurface(physical, extra = {}) {
    if (!this.surfaces.has(physical)) {
      this.surfaces.set(physical, {
        physical,
        displayId: null,
        rect: null,
        scale: 1,
        rotation: 0,
        role: 'extend',
        mirrorGroup: null,
        confirmed: false,
        requestedMode: null,
        actualMode: null,
        shownMode: null,
        cue: null,
        reasons: [],
        lastVerifiedAt: null,
        ...extra,
      })
    }
    const surface = this.surfaces.get(physical)
    surface.confirmed = true
    surface.cue = extra.cue ?? surface.cue
    surface.lastVerifiedAt = this.t
    if (!surface.displayId) {
      // 显示资料已声明物理名的屏幕直接关联；重复标识屏只能由 cue 流程改名关联。
      const display = [...this.displays.values()].find((d) => d.physical === physical)
      if (display) surface.displayId = display.id
    }
    return surface
  }

  #applyShownMode(physical, mode, ev) {
    const surface = this.surfaces.get(physical)
    surface.actualMode = mode.id
    surface.confirmed = true
    surface.lastShownAt = ev.at
  }

  // 工程师主动热插拔：connected 之后按链路延迟安排 EDID 上报与 shown。
  connectDisplay(dockId, port, displayId, { edidDelay, shownDelay, mode } = {}) {
    const { dock, key } = this.#portOf(dockId, port)
    if (!dock.connectedHost) throw new Error(`坞 ${dockId} 尚未接主机`)
    if (this.attachments.has(key)) throw new Error(`坞 ${dockId} 端口 ${port} 已占用`)
    const display = this.displays.get(displayId)
    if (!display) throw new Error(`显示设备 ${displayId} 不存在`)
    const boot = this.dockBoot.get(dockId)
    this.ingest({ kind: 'connected', dock: dockId, port, boot })

    const edidAt = this.t + (edidDelay ?? this.options.edidDelay)
    this.clock.schedule(edidAt - this.t, () => {
      const assetName = this.data.displays?.find((d) => d.id === displayId)?.edid
      const payload = { kind: 'reported', dock: dockId, port, boot }
      if (assetName) payload.edid = assetName
      else payload.bytes = display.edidBytes
      this.ingest(payload)
    }, 'reported')

    const shownAt = this.t + (shownDelay ?? this.options.shownDelay)
    this.clock.schedule(shownAt - this.t, () => {
      const cue = this.#cueForPhysical(display.physical)
      const payload = { kind: 'shown', dock: dockId, port, boot, cue }
      if (mode) payload.mode = mode
      this.ingest(payload)
    }, 'shown')
    return { connectedAt: this.t, edidAt, shownAt }
  }

  #cueForPhysical(physical) {
    const entry = [...this.cues.entries()].find(([, p]) => p === physical)
    return entry?.[0] ?? null
  }

  disconnectDisplay(dockId, port) {
    const { key } = this.#portOf(dockId, port)
    const attach = this.attachments.get(key)
    if (!attach) throw new Error(`坞 ${dockId} 端口 ${port} 没有连接`)
    const displayId = attach.displayId
    this.attachments.delete(key)
    if (displayId) {
      const display = this.displays.get(displayId)
      if (display) display.physicalConfirmed = false
      for (const surface of this.surfaces.values()) {
        if (surface.displayId === displayId) {
          surface.confirmed = false
          surface.actualMode = null
          surface.reasons = ['display-disconnected']
        }
      }
    }
    this.history.push({ at: this.t, kind: 'disconnected', dock: dockId, port, displayId })
    this.replan()
  }

  // 把坞接到主机；同一台主机换坞就是切换工位。
  attachDock(dockId) {
    const dock = this.docks.get(dockId)
    if (!dock) throw new Error(`坞 ${dockId} 不存在`)
    const previous = [...this.docks.values()].find((d) => d.connectedHost === this.host.id && d.id !== dockId)
    if (previous) this.#detachDock(previous)
    const boot = this.#newBoot(dockId)
    dock.connectedHost = this.host.id
    this.history.push({ at: this.t, kind: 'dock-attach', dock: dockId, boot })
    return { dock: dockId, boot, limit: dock.limit }
  }

  #detachDock(dock) {
    for (const [key, attach] of this.attachments) {
      if (!key.startsWith(`${dock.id}:`)) continue
      const display = attach.displayId ? this.displays.get(attach.displayId) : null
      if (display) display.physicalConfirmed = false
      for (const surface of this.surfaces.values()) {
        if (surface.displayId === attach.displayId) {
          surface.confirmed = false
          surface.actualMode = null
          surface.reasons = ['dock-detached']
        }
      }
      this.attachments.delete(key)
    }
    dock.connectedHost = null
    this.history.push({ at: this.t, kind: 'dock-detach', dock: dock.id })
  }

  // 旧坞到新坞：一次切换请求，返回旧坞状态与待确认区域。
  switchDock(newDockId) {
    const old = this.activeDock()
    const result = this.attachDock(newDockId)
    // 活动笔的映射在目标区域未确认前保持冻结，避免提交到错误画布。
    if (this.tablet.activeStroke) {
      this.tablet.activeStroke.frozen = true
      this.history.push({
        at: this.t, kind: 'stroke-frozen',
        stroke: this.tablet.activeStroke.stroke,
        reason: 'dock-switch-unconfirmed',
      })
    }
    for (const share of this.shares.values()) {
      if (this.t < share.until && !share.interrupted) {
        const surface = this.surfaces.get(share.physical)
        if (!surface?.confirmed) {
          share.interrupted = true
          share.interruptedAt = this.t
          share.interruptionReason = 'physical-unconfirmed-after-switch'
        }
      }
    }
    this.replan()
    return { oldDock: old?.id ?? null, ...result }
  }

  activeDock() {
    return [...this.docks.values()].find((d) => d.connectedHost === this.host.id) ?? null
  }

  // ---------- 布局 ----------

  // 操作者发一次新布局：每个物理区域声明矩形、旋转、缩放与角色。
  installLayout(rows) {
    const seen = new Set()
    for (const row of rows) {
      if (seen.has(row.physical)) throw new Error(`布局中 ${row.physical} 重复声明`)
      seen.add(row.physical)
      const rect = makeRect(...row.rect)
      let surface = this.surfaces.get(row.physical)
      if (!surface) surface = this.#ensureSurface(row.physical)
      surface.rect = rect
      surface.rotation = row.rotation ?? 0
      surface.scale = row.scale ?? 1
      surface.role = row.role ?? 'extend'
      surface.mirrorGroup = row.mirrorGroup ?? null
      surface.requestedMode = row.requestedMode ?? surface.requestedMode
      surface.reasons = []
    }
    this.lastLayout = rows.map((r) => ({ ...r }))
    this.history.push({ at: this.t, kind: 'layout', rows: structuredClone(rows) })
    this.replan()
    return this.layoutStatus()
  }

  setModeRequest(physical, modeId) {
    const surface = this.surfaces.get(physical)
    if (!surface) throw new Error(`物理区域 ${physical} 还未声明`)
    if (!this.catalog[modeId]) throw new Error(`模式 ${modeId} 不在目录内`)
    surface.requestedMode = modeId
    this.history.push({ at: this.t, kind: 'mode-request', physical, mode: modeId })
    this.replan()
  }

  // 显示端实际确认当前模式（shown 的手工入口，支持带测试图）。
  confirmCue(cueCode, { mode } = {}) {
    const physical = this.cues.get(cueCode)
    if (!physical) throw new Error(`测试图 ${cueCode} 未登记`)
    const surface = this.#ensureSurface(physical, { cue: cueCode })
    // 优先按资料里的物理名找屏幕；重复标识下端口顺序不可信，不能拿端口猜。
    let display = [...this.displays.values()].find((d) => d.physical === physical)
    if (!display) {
      const dock = this.activeDock()
      const attach = dock && [...this.attachments.entries()]
        .find(([key, a]) => key.startsWith(`${dock.id}:`) && a.shownAt != null)?.[1]
      display = attach ? this.displays.get(attach.displayId) : null
    }
    if (display) {
      display.physical = physical
      display.physicalConfirmed = true
      display.lastShownAt = this.t
      surface.lastShownAt = this.t
      surface.displayId = display.id
      const dock = this.activeDock()
      if (dock) {
        for (const [key, attach] of this.attachments) {
          if (key.startsWith(`${dock.id}:`) && attach.displayId === display.id) {
            attach.shownAt = this.t
            attach.cue = cueCode
          }
        }
      }
    }
    if (mode) {
      if (!this.catalog[mode]) throw new Error(`模式 ${mode} 不在目录内`)
      surface.actualMode = mode
      surface.shownMode = mode
    }
    this.history.push({ at: this.t, kind: 'cue-confirmed', physical, cue: cueCode, mode: mode ?? null })
    this.#recoverShare(physical)
    this.replan()
    return surface
  }

  #recoverShare(physical) {
    for (const share of this.shares.values()) {
      if (share.physical === physical && share.interrupted && this.t < share.until) {
        share.interrupted = false
        share.recoveredAt = this.t
      }
    }
  }

  // ---------- 带宽仲裁 ----------

  // 镜像组必须取组内屏幕都支持的模式；扩展各用各的。
  #enumerateModes(surfaces) {
    const list = Array.isArray(surfaces) ? surfaces : [surfaces]
    let options = null
    for (const surface of list) {
      const display = surface.displayId ? this.displays.get(surface.displayId) : null
      let supported = display ? [...display.supportedModes] : Object.keys(this.catalog)
      // shown 确认过的实际模式是显示端硬约束：只能保持或往更低成本降，不能反悔升高。
      if (surface.shownMode) supported = supported.filter((id) => id === surface.shownMode ||
        this.catalog[id].cost <= this.catalog[surface.shownMode].cost)
      options = options ? options.filter((id) => supported.includes(id)) : supported
    }
    options = options.filter((id) => this.catalog[id])
    const requested = list.map((s) => s.requestedMode).find(Boolean)
    if (requested && options.includes(requested)) {
      options = [requested, ...options.filter((id) => id !== requested)]
    }
    // 高成本（高带宽/高刷新率）优先，仲裁时才知道能不能撑住。
    return [...new Set(options)].sort((a, b) => this.catalog[b].cost - this.catalog[a].cost)
  }

  // 镜像组按一个共享输出计成本；扩展各算各的。只给已确认区域计实际带宽。
  replan() {
    const dock = this.activeDock()
    const confirmed = [...this.surfaces.values()].filter((s) => s.confirmed && s.rect)
    const groups = new Map()
    for (const surface of confirmed) {
      const groupKey = surface.role === 'mirror' && surface.mirrorGroup
        ? `mirror:${surface.mirrorGroup}`
        : `solo:${surface.physical}`
      if (!groups.has(groupKey)) groups.set(groupKey, [])
      groups.get(groupKey).push(surface)
    }

    const groupList = [...groups.entries()].map(([key, list]) => ({
      key,
      list,
      options: this.#enumerateModes(list),
    }))

    let best = null
    const walk = (idx, picked, cost) => {
      if (idx === groupList.length) {
        const score = this.#planScore(picked)
        if (!best || score > best.score) best = { picked: new Map(picked), cost, score }
        return
      }
      const group = groupList[idx]
      for (const modeId of group.options) {
        const next = cost + this.catalog[modeId].cost
        if (dock && next > dock.limit) continue
        walk(idx + 1, [...picked, [group.key, modeId]], next)
      }
      // 该组无法激活（带宽或模式不足），记为未处理限制而不是强行映射。
      walk(idx + 1, [...picked, [group.key, null]], cost)
    }
    walk(0, [], 0)

    const chosen = best?.picked ?? new Map()
    for (const [key, list] of groups) {
      const modeId = chosen.get(key) ?? null
      for (const surface of list) {
        if (!modeId) {
          surface.actualMode = null
          surface.reasons = this.#blockReasons(surface, dock)
        } else {
          const mode = this.catalog[modeId]
          const requested = surface.requestedMode
          surface.actualMode = modeId
          surface.reasons = requested && requested !== modeId
            ? [`downgraded:${requested}->${modeId}`, 'bandwidth-limit']
            : []
          surface.logical = logicalPanelSize(mode, surface.rotation, surface.scale)
        }
      }
    }

    for (const surface of this.surfaces.values()) {
      if (!surface.confirmed) {
        surface.actualMode = null
        surface.reasons = surface.reasons.length ? surface.reasons : ['unconfirmed-physical']
      }
      if (surface.confirmed && (!surface.rect || !surface.actualMode)) {
        if (!surface.reasons.length) surface.reasons = ['no-bandwidth-or-mode']
      }
    }

    this.#updateShareHealth()
    this.#installTabletMapping()
  }

  #planScore(picked) {
    let score = 0
    const sharePhysical = new Set(
      [...this.shares.values()].filter((s) => this.t < s.until).map((s) => s.physical))
    for (const [key, modeId] of picked) {
      if (!modeId) continue
      const mode = this.catalog[modeId]
      score += mode.cost * 10 // 激活越多、刷新率越高越好
      if ([...sharePhysical].some((p) => key === `solo:${p}` || key.startsWith('mirror:'))) {
        score += 100 // 持续共享的独立画面优先保住
      }
    }
    return score
  }

  #blockReasons(surface, dock) {
    const reasons = []
    if (!surface.confirmed) reasons.push('unconfirmed-physical')
    if (!surface.rect) reasons.push('no-layout-rect')
    if (dock) {
      const cheapest = Math.min(...this.#enumerateModes([surface]).map((id) => this.catalog[id].cost))
      const used = this.#currentUsedBandwidth(surface.physical)
      if (used + cheapest > dock.limit) reasons.push('bandwidth-limit')
    }
    const display = surface.displayId ? this.displays.get(surface.displayId) : null
    if (display && display.supportedModes.length === 0) reasons.push('no-supported-mode')
    return [...new Set(reasons)]
  }

  #currentUsedBandwidth(excludePhysical = null) {
    let used = 0
    const counted = new Set()
    for (const surface of this.surfaces.values()) {
      if (!surface.confirmed || !surface.actualMode || surface.physical === excludePhysical) continue
      const key = surface.role === 'mirror' && surface.mirrorGroup
        ? `mirror:${surface.mirrorGroup}`
        : `solo:${surface.physical}`
      if (counted.has(key)) continue
      counted.add(key)
      used += this.catalog[surface.actualMode].cost
    }
    return used
  }

  #updateShareHealth() {
    for (const share of this.shares.values()) {
      if (this.t >= share.until) continue
      const surface = this.surfaces.get(share.physical)
      if (share.interrupted) continue
      if (!surface?.confirmed || !surface.actualMode) {
        share.interrupted = true
        share.interruptedAt = this.t
        share.interruptionReason = !surface?.confirmed
          ? 'physical-unconfirmed'
          : 'no-active-mode'
      }
    }
  }

  // ---------- 画板 ----------

  #installTabletMapping() {
    const target = this.tablet.usablePhysical
    const surface = target ? this.surfaces.get(target) : null
    const ready = surface?.confirmed && surface.rect && surface.actualMode
    if (ready) {
      this.tablet.usableRect = surface.rect
      this.tablet.mappingPhysical = target
      this.tablet.mappingConfirmed = true
      // 目标区域重新确认并激活后，冻结的活动笔恢复，仍然落在同一物理区域。
      if (this.tablet.activeStroke?.frozen && this.tablet.activeStroke.physical === target) {
        this.tablet.activeStroke.frozen = false
        this.history.push({
          at: this.t, kind: 'stroke-resumed',
          stroke: this.tablet.activeStroke.stroke, physical: target,
        })
      }
    } else {
      // 未确认区域不能接整个桌面，只保留旧映射或保持未映射。
      this.tablet.mappingConfirmed = false
    }
  }

  setTabletArea(physical) {
    this.tablet.usablePhysical = physical
    this.#installTabletMapping()
  }

  tabletReady() {
    this.tablet.ready = this.t >= this.tablet.readyAt
    return this.tablet.ready
  }

  // 一笔的生命周期：down -> move* -> up。进行中的笔在切换未确认时冻结。
  tap({ stroke, phase = 'down', raw, boot = null } = {}) {
    if (!this.tablet.ready && this.t < this.tablet.readyAt) {
      return { accepted: false, reason: 'tablet-not-ready', readyAt: this.tablet.readyAt }
    }
    this.tablet.ready = true
    if (!stroke) throw new Error('触点必须带 stroke 标识')
    if (!Array.isArray(raw) || raw.length !== 2) throw new Error('触点必须带两个原始分量 raw')

    const existing = this.tablet.contacts.find((c) => c.stroke === stroke && c.phase !== 'up')
    if (phase === 'down' && existing) {
      return { accepted: false, reason: 'stroke-already-down', stroke }
    }
    if (phase !== 'down' && !existing) {
      return { accepted: false, reason: 'stroke-not-started', stroke }
    }

    const frozen = this.tablet.activeStroke?.frozen && phase !== 'up'
    if (frozen) {
      const contact = this.#storeContact({ stroke, phase, raw, boot, accepted: false,
        reason: 'mapping-frozen-unconfirmed' })
      return { accepted: false, reason: 'mapping-frozen-unconfirmed', contact }
    }
    if (!this.tablet.mappingConfirmed || !this.tablet.usableRect) {
      const contact = this.#storeContact({ stroke, phase, raw, boot, accepted: false,
        reason: 'no-confirmed-tablet-area' })
      return { accepted: false, reason: 'no-confirmed-tablet-area', contact }
    }

    const point = mapTablet(raw, this.tablet.range, this.tablet.usableRect)
    const surface = [...this.surfaces.values()]
      .find((s) => s.confirmed && s.rect && hitRect(s.rect, point.x, point.y))
    if (!surface) {
      const contact = this.#storeContact({ stroke, phase, raw, boot, accepted: false,
        reason: 'point-outside-confirmed-surfaces', point })
      return { accepted: false, reason: 'point-outside-confirmed-surfaces', point }
    }
    const local = localPoint(surface.rect, point.x, point.y)
    const contact = this.#storeContact({
      stroke, phase, raw, boot, accepted: true,
      physical: surface.physical, point, local,
      mode: surface.actualMode, rect: { ...surface.rect },
      rotation: surface.rotation, scale: surface.scale,
      cue: surface.cue,
    })
    if (phase === 'down') {
      this.tablet.activeStroke = { stroke, downAt: this.t, physical: surface.physical, frozen: false }
    }
    if (phase === 'up' && this.tablet.activeStroke?.stroke === stroke) {
      this.tablet.activeStroke = null
    }
    return {
      accepted: true, stroke, phase,
      physical: surface.physical, cue: surface.cue,
      point, local, mode: surface.actualMode, contactSeq: contact.seq,
    }
  }

  #storeContact(partial) {
    this.tablet.seq += 1
    const contact = {
      seq: this.tablet.seq,
      stroke: partial.stroke,
      boot: partial.boot,
      touchedAt: this.t,
      phase: partial.phase,
      raw: partial.raw,
      accepted: partial.accepted,
      reason: partial.reason ?? null,
      physical: partial.physical ?? null,
      point: partial.point ?? null,
      local: partial.local ?? null,
      rect: partial.rect ?? null,
      mode: partial.mode ?? null,
      cue: partial.cue ?? null,
      layoutSnapshot: this.lastLayout ? structuredClone(this.lastLayout) : null,
    }
    this.tablet.contacts.push(contact)
    return contact
  }

  lastContact(strokeId = null) {
    const list = strokeId
      ? this.tablet.contacts.filter((c) => c.stroke === strokeId)
      : this.tablet.contacts
    return list.at(-1) ?? null
  }

  // ---------- 共享 ----------

  addShare({ share, physical, from, until }) {
    const entity = {
      share, physical, from, until,
      interrupted: false, interruptedAt: null, interruptionReason: null,
      recoveredAt: null,
    }
    this.shares.set(share, entity)
    this.history.push({ at: this.t, kind: 'share-start', share, physical, from, until })
    return entity
  }

  // ---------- 状态与可观察依据 ----------

  layoutStatus() {
    return [...this.surfaces.values()].map((s) => ({
      physical: s.physical,
      display: s.displayId,
      confirmed: s.confirmed,
      cue: s.cue,
      rect: s.rect ? [s.rect.x, s.rect.y, s.rect.w, s.rect.h] : null,
      rotation: s.rotation,
      scale: s.scale,
      role: s.role,
      mirrorGroup: s.mirrorGroup,
      requestedMode: s.requestedMode,
      actualMode: s.actualMode,
      logical: s.logical ?? null,
      reasons: [...s.reasons],
    }))
  }

  status() {
    const dock = this.activeDock()
    const duplicateGroups = this.#duplicateIdentities()
    return {
      at: this.t,
      host: this.host.id,
      activeDock: dock ? { id: dock.id, boot: dock.boot, limit: dock.limit } : null,
      docks: [...this.docks.values()].map((d) => ({
        id: d.id, limit: d.limit, boot: d.boot, connectedHost: d.connectedHost,
      })),
      attachments: [...this.attachments.entries()].map(([key, a]) => ({
        port: key, display: a.displayId, boot: a.boot,
        connectedAt: a.connectedAt ?? null,
        reportedAt: a.reportedAt ?? null,
        shownAt: a.shownAt ?? null,
        cue: a.cue ?? null,
      })),
      displays: [...this.displays.values()].map((d) => ({
        id: d.id,
        physical: d.physical,
        physicalConfirmed: d.physicalConfirmed,
        identity: d.identity,
        unique: d.unique,
        preferredModes: d.preferredModes,
        supportedModes: d.supportedModes,
        lastShownAt: d.lastShownAt ?? null,
      })),
      duplicateIdentities: duplicateGroups,
      surfaces: this.layoutStatus(),
      bandwidth: this.#bandwidthStatus(),
      tablet: {
        range: this.tablet.range,
        readyAt: this.tablet.readyAt,
        ready: this.tablet.ready,
        usablePhysical: this.tablet.usablePhysical,
        usableRect: this.tablet.usableRect ? [
          this.tablet.usableRect.x, this.tablet.usableRect.y,
          this.tablet.usableRect.w, this.tablet.usableRect.h] : null,
        mappingPhysical: this.tablet.mappingPhysical ?? null,
        mappingConfirmed: this.tablet.mappingConfirmed,
        activeStroke: this.tablet.activeStroke ? { ...this.tablet.activeStroke } : null,
        contactCount: this.tablet.contacts.length,
      },
      shares: [...this.shares.values()].map((s) => ({ ...s })),
      staleEvents: this.staleEvents.map((e) => ({ ...e })),
      pendingTimers: this.clock.pending(),
    }
  }

  #duplicateIdentities() {
    const groups = new Map()
    for (const display of this.displays.values()) {
      if (display.unique) continue
      if (!groups.has(display.identity)) groups.set(display.identity, [])
      groups.get(display.identity).push(display.id)
    }
    return [...groups.entries()]
      .filter(([, ids]) => ids.length > 1)
      .map(([identity, displays]) => ({
        identity,
        displays,
        resolvableBy: 'cue-only',
        note: 'EDID 身份重复，端口顺序不可信，只能由 shown 测试图确认物理区域',
      }))
  }

  #bandwidthStatus() {
    const dock = this.activeDock()
    if (!dock) return { dock: null, used: 0, limit: null, remaining: null }
    const used = this.#currentUsedBandwidth()
    return {
      dock: dock.id,
      used,
      limit: dock.limit,
      remaining: dock.limit - used,
      mirrorRule: '镜像组按一个输出计费，扩展各输出独立计费',
    }
  }

  // ---------- 场景装载 ----------

  // 资料场景：重放 inputs.json 的事件，并装布局、画板与活动（笔 A4、共享 W5）。
  async seedScenario() {
    for (const spec of this.data.displays ?? []) {
      await this.addAssetDisplay(spec)
    }
    const events = [...(this.data.events ?? [])].sort((a, b) => a.at - b.at)
    const maxAt = events.reduce((m, e) => Math.max(m, e.at), 0)
    const firstDock = events[0]?.dock ?? this.data.docks[0]?.id
    this.attachDock(firstDock)
    // 资料只给了部分时刻；seed 为活动坞补全 connected/reported/shown 三时刻，
    // 其余坞的来件留作背景，切换时由工程师重新热插拔。
    for (const event of events) {
      if (event.dock !== firstDock) this.staleEvents.push({ ...event, reason: 'other-dock-background' })
    }
    const dock = this.activeDock()
    const assetOf = (displayId) => this.data.displays?.find((d) => d.id === displayId)?.edid
    let seedPort = 1
    for (const display of this.displays.values()) {
      const port = seedPort++
      const at = maxAt
      this.ingest({ kind: 'connected', dock: dock.id, port, boot: dock.boot, at })
      this.ingest({ kind: 'reported', dock: dock.id, port, boot: dock.boot, edid: assetOf(display.id), at })
      this.ingest({
        kind: 'shown', dock: dock.id, port, boot: dock.boot, at,
        cue: this.#cueForPhysical(display.physical), mode: '1440p60',
      })
    }
    this.clock.runTo(maxAt)

    if (this.data.layout?.length) this.installLayout(this.data.layout)
    if (this.data.tablet?.readyAt != null) this.tablet.readyAt = this.data.tablet.readyAt
    this.tablet.ready = true

    for (const item of this.data.activity ?? []) {
      if (item.share) {
        // 资料里的共享窗口早于台架 seed 结束；把进行中的共享沿时间线平移，
        // 让工程师能演练“切换时共享仍在持续”的取舍。
        const shifted = { ...item }
        // 保留资料中的持续时长；若原窗口在台架起点已结束或剩余不足，整体右移。
        const span = shifted.until - shifted.from
        if (shifted.until < this.t + 200) {
          shifted.from = this.t
          shifted.until = this.t + Math.max(span, 200)
        }
        this.addShare(shifted)
        continue
      }
      this.tablet.seq += 1
      const contact = {
        seq: this.tablet.seq,
        stroke: item.stroke,
        boot: item.boot,
        touchedAt: item.touchedAt,
        phase: item.phase,
        raw: item.raw,
        accepted: true,
        reason: null,
        physical: null,
        point: null,
        local: null,
        rect: null,
        mode: null,
        cue: null,
        layoutSnapshot: this.data.layout ? structuredClone(this.data.layout) : null,
      }
      const rightSurface = this.surfaces.get('folio-right')
      if (rightSurface?.rect) {
        const point = mapTablet(item.raw, this.tablet.range, rightSurface.rect)
        contact.point = point
        contact.local = localPoint(rightSurface.rect, point.x, point.y)
        contact.physical = 'folio-right'
        contact.rect = { ...rightSurface.rect }
        contact.mode = rightSurface.actualMode
        contact.cue = rightSurface.cue
      }
      this.tablet.contacts.push(contact)
      if (item.phase !== 'up') {
        this.tablet.activeStroke = {
          stroke: item.stroke, downAt: item.touchedAt,
          physical: contact.physical, frozen: false,
        }
      }
    }
    if (this.surfaces.get('folio-right')?.rect) this.setTabletArea('folio-right')
    this.replan()
    return this.status()
  }

  // 场景脚本：每步带显式时刻，便于反复演练同一切换。
  async runScenario(stepFile) {
    const script = JSON.parse(await readFile(stepFile, 'utf8'))
    const trace = []
    for (const step of script.steps ?? []) {
      if (step.at != null) {
        if (step.at < this.clock.now()) {
          throw new Error(`场景时刻必须单调递增：步骤 ${step.do} 要求 t=${step.at}，当前 t=${this.clock.now()}`)
        }
        this.clock.runTo(step.at)
      }
      const result = await this.runStep(step)
      trace.push({ at: this.t, step: step.do, ...result })
    }
    return trace
  }

  async runStep(step) {
    switch (step.do) {
      case 'attach-dock':
        return this.attachDock(step.dock)
      case 'switch-dock':
      case 'switch':
        return this.switchDock(step.dock)
      case 'connect':
        return this.connectDisplay(step.dock, step.port, step.display, step)
      case 'disconnect':
        this.disconnectDisplay(step.dock, step.port)
        return { ok: true }
      case 'layout':
        return this.installLayout(step.rows)
      case 'cue':
        return this.confirmCue(step.cue, { mode: step.mode })
      case 'mode':
        this.setModeRequest(step.physical, step.mode)
        return { ok: true }
      case 'tablet-area':
        this.setTabletArea(step.physical)
        return { ok: true }
      case 'tap':
        return this.tap(step)
      case 'share':
        return this.addShare(step)
      case 'tick':
        this.clock.advance(step.ms)
        return { at: this.t }
      case 'add-synthetic-display':
        return this.addSyntheticDisplay(step)
      default:
        throw new Error(`未知场景步骤 ${step.do}`)
    }
  }
}
