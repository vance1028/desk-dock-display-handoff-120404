// 模式目录与链路成本。modeCost 由台架资料 inputs.json 覆盖。

export const BASE_MODES = {
  '1080p60': { id: '1080p60', w: 1920, h: 1080, refresh: 60, clockMHz: 148.5, cost: 26 },
  '1440p60': { id: '1440p60', w: 2560, h: 1440, refresh: 60, clockMHz: 241.5, cost: 38 },
  '1440p30': { id: '1440p30', w: 2560, h: 1440, refresh: 30, clockMHz: 120.85, cost: 28 },
}

export function buildModeCatalog(modeCostRows = []) {
  const catalog = Object.fromEntries(
    Object.values(BASE_MODES).map((m) => [m.id, { ...m }]),
  )
  for (const row of modeCostRows) {
    if (!catalog[row.mode]) throw new Error(`资料中的模式 ${row.mode} 不在目录内`)
    catalog[row.mode].cost = row.cost
  }
  return catalog
}

// 用 DTD 时序匹配目录模式：先比像素时钟（来件 EDID 只有时钟可信），
// 再比分辨率与刷新率（本台架构造的 EDID 走这条路）。
export function matchTiming(timing, catalog) {
  const byClock = Object.values(catalog).find(
    (m) => Math.abs(m.clockMHz - timing.clockMHz) <= 0.02,
  )
  if (byClock) return byClock.id
  if (timing.plausible) {
    const byShape = Object.values(catalog).find(
      (m) => m.w === timing.hActive && m.h === timing.vActive &&
        Math.abs(m.refresh - timing.refreshHz) <= 0.5,
    )
    if (byShape) return byShape.id
  }
  return null
}
