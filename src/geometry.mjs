// 桌面几何：矩形、旋转/缩放后的逻辑尺寸、画板原始坐标到桌面的映射。

export function makeRect(x, y, w, h) {
  return { x, y, w, h }
}

export function hitRect(r, x, y) {
  return x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h
}

export function rectCenter(r) {
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 }
}

export function unionRect(rects) {
  if (rects.length === 0) return null
  const x1 = Math.min(...rects.map((r) => r.x))
  const y1 = Math.min(...rects.map((r) => r.y))
  const x2 = Math.max(...rects.map((r) => r.x + r.w))
  const y2 = Math.max(...rects.map((r) => r.y + r.h))
  return makeRect(x1, y1, x2 - x1, y2 - y1)
}

// 面板物理像素经旋转与缩放后的逻辑桌面尺寸。
export function logicalPanelSize(mode, rotation, scale) {
  const rotated = rotation === 90 || rotation === 270
  const panelW = rotated ? mode.h : mode.w
  const panelH = rotated ? mode.w : mode.h
  return {
    w: Math.round(panelW / scale),
    h: Math.round(panelH / scale),
  }
}

// 画板原始无量纲坐标（0..range）线性映射到声明的可用矩形。
export function mapTablet(raw, range, usable) {
  const fx = (raw[0] - range[0]) / (range[1] - range[0])
  const fy = (raw[1] - range[0]) / (range[1] - range[0])
  return {
    x: Math.round(usable.x + fx * usable.w),
    y: Math.round(usable.y + fy * usable.h),
    fx,
    fy,
  }
}

export function localPoint(surfaceRect, x, y) {
  return { x: x - surfaceRect.x, y: y - surfaceRect.y }
}
