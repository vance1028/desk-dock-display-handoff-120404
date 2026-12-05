// 合成 EDID：128 字节基础块的解析与构造，仅使用 Node 标准库。
// 台架里屏幕通过合成 EDID 表达可用模式；同型设备序列号允许为 0。

const HEADER = Buffer.from([0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x00])
const DESCRIPTOR_BASE = 0x36
const DESCRIPTOR_SIZE = 18

function decodeText(block) {
  return block.toString('latin1').replace(/[\x00\x0a\s]+$/g, '').trim()
}

// 解析一个 18 字节详细时序描述符（DTD）。
export function parseDtd(b) {
  const clockMHz = (b[0] | (b[1] << 8)) * 10000 / 1_000_000
  const hActive = b[2] | ((b[4] & 0xf0) << 4)
  const hBlanking = b[3] | ((b[4] & 0x0f) << 8)
  const vActive = b[5] | ((b[7] & 0xf0) << 4)
  const vBlanking = b[6] | ((b[7] & 0x0f) << 8)
  const hFrontPorch = b[8] | ((b[11] & 0xc0) << 2)
  const hSyncWidth = b[9] | ((b[11] & 0x30) << 4)
  const vFrontPorch = (b[10] & 0x1f) | ((b[11] & 0x0c) << 3)
  const vSyncWidth = (b[10] >> 5) | ((b[11] & 0x03) << 3)
  const widthMM = b[12] | ((b[14] & 0xf0) << 4)
  const heightMM = b[13] | ((b[14] & 0x0f) << 8)
  const hTotal = hActive + hBlanking
  const vTotal = vActive + vBlanking
  const refreshHz = hTotal > 0 && vTotal > 0 ? clockMHz * 1_000_000 / (hTotal * vTotal) : 0
  // 来件 EDID 的部分字段是故意合成的，时序不可信时只保留像素时钟用于辨认。
  const plausible = hActive >= 256 && hActive <= 8192 && vActive >= 200 && vActive <= 4320 &&
    refreshHz >= 20 && refreshHz <= 240
  return {
    clockMHz, hActive, vActive, hTotal, vTotal,
    hFrontPorch, hSyncWidth, vFrontPorch, vSyncWidth,
    widthMM, heightMM,
    refreshHz: plausible ? refreshHz : 0,
    plausible,
  }
}

// 按模式构造一个合法 DTD（空白期取常见 CVT/CEA 参数）。
const BLANKING = {
  '1080p60': { hTotal: 2200, vTotal: 1125, hfp: 88, hsync: 44, vfp: 4, vsync: 5, widthMM: 477, heightMM: 268 },
  '1440p60': { hTotal: 2720, vTotal: 1481, hfp: 48, hsync: 32, vfp: 3, vsync: 5, widthMM: 597, heightMM: 336 },
  '1440p30': { hTotal: 2720, vTotal: 1481, hfp: 48, hsync: 32, vfp: 3, vsync: 5, widthMM: 597, heightMM: 336 },
}

export function encodeDtd(mode) {
  const cfg = BLANKING[mode.id]
  if (!cfg) throw new Error(`模式 ${mode.id} 缺少 DTD 空白期参数`)
  const hBlank = cfg.hTotal - mode.w
  const vBlank = cfg.vTotal - mode.h
  const clockMHz = Math.round(cfg.hTotal * cfg.vTotal * mode.refresh / 1_000_000 * 100) / 100
  const clockWord = Math.round(clockMHz * 100)
  const b = Buffer.alloc(18)
  b[0] = clockWord & 0xff
  b[1] = (clockWord >> 8) & 0xff
  b[2] = mode.w & 0xff
  b[3] = hBlank & 0xff
  b[4] = ((mode.w >> 8) << 4) | (hBlank >> 8)
  b[5] = mode.h & 0xff
  b[6] = vBlank & 0xff
  b[7] = ((mode.h >> 8) << 4) | (vBlank >> 8)
  b[8] = cfg.hfp & 0xff
  b[9] = cfg.hsync & 0xff
  b[10] = ((cfg.vsync & 0x07) << 5) | (cfg.vfp & 0x1f)
  b[11] = ((cfg.hfp >> 10) & 0x03) << 6 | ((cfg.hsync >> 8) & 0x03) << 4 |
          ((cfg.vfp >> 5) & 0x03) << 2 | (cfg.vsync >> 3)
  b[12] = cfg.widthMM & 0xff
  b[13] = cfg.heightMM & 0xff
  b[14] = ((cfg.widthMM >> 8) << 4) | (cfg.heightMM >> 8)
  b[15] = 0
  b[16] = 0
  b[17] = 0
  return b
}

function encodeMonitorName(name) {
  const b = Buffer.alloc(18)
  b[3] = 0xfc // 监视器名称描述符标签
  b.write(name.slice(0, 13).padEnd(13, ' '), 5, 'latin1')
  return b
}

export function parseEdid(buf) {
  const bytes = Buffer.from(buf)
  if (bytes.length !== 128) throw new Error('EDID 必须是 128 字节基础块')
  if (!bytes.subarray(0, 8).equals(HEADER)) throw new Error('EDID 头不合法')
  const checksumOk = bytes.reduce((n, x) => n + x, 0) % 256 === 0

  const vendorWord = bytes.readUInt16BE(8)
  const letters = [(vendorWord >> 10) & 31, (vendorWord >> 5) & 31, vendorWord & 31]
    .map((n) => String.fromCharCode(n + 64))
  const manufacturer = letters.join('')
  const productCode = bytes.readUInt16LE(10)
  const serial = bytes.readUInt32LE(12)

  const names = []
  const preferredTimings = []
  for (let i = 0; i < 4; i++) {
    const block = bytes.subarray(DESCRIPTOR_BASE + i * DESCRIPTOR_SIZE,
      DESCRIPTOR_BASE + (i + 1) * DESCRIPTOR_SIZE)
    if (block[0] === 0x00 && block[1] === 0x00) {
      if (block[3] === 0xfc) names.push(decodeText(block.subarray(5, 18)))
      continue
    }
    preferredTimings.push(parseDtd(block))
  }

  return {
    manufacturer,
    productCode,
    serial,
    week: bytes[16],
    year: 1990 + bytes[17],
    edidVersion: `${bytes[18]}.${bytes[19]}`,
    descriptorCount: bytes[0x35],
    names,
    preferredTimings,
    checksumOk,
  }
}

// 合成一块 128 字节 EDID；serial 非 0 即带唯一序列，serial=0 表示同型无序列设备。
export function buildEdid({
  manufacturer = 'SYN',
  productCode = 0x2001,
  serial = 0,
  week = 1,
  year = 2024,
  name = 'SYNTH-DISP',
  timings = [],
} = {}) {
  if (timings.length > 3) throw new Error('基础块最多放 3 个详细时序描述符')
  const b = Buffer.alloc(128, 0)
  HEADER.copy(b, 0)

  const codes = manufacturer.toUpperCase().padEnd(3, '?').slice(0, 3)
    .split('').map((c) => c.charCodeAt(0) - 64)
  b.writeUInt16BE((codes[0] << 10) | (codes[1] << 5) | codes[2], 8)
  b.writeUInt16LE(productCode, 10)
  b.writeUInt32LE(serial >>> 0, 12)
  b[16] = week
  b[17] = year - 1990
  b[18] = 1
  b[19] = 4
  b[20] = 0x80 // 数字视频输入
  b[24] = 0x0a // 基本显示参数

  let slot = 0
  for (const mode of timings) {
    encodeDtd(mode).copy(b, DESCRIPTOR_BASE + slot * DESCRIPTOR_SIZE)
    slot += 1
  }
  encodeMonitorName(name).copy(b, DESCRIPTOR_BASE + slot * DESCRIPTOR_SIZE)
  slot += 1
  b[0x35] = slot // EDID 1.4：18 字节描述符数量
  while (slot < 4) {
    b[DESCRIPTOR_BASE + slot * DESCRIPTOR_SIZE] = 0x10 // 剩余描述符槽填充
    slot += 1
  }

  const sum = b.subarray(0, 127).reduce((n, x) => n + x, 0)
  b[127] = (256 - (sum % 256)) % 256
  return b
}

// 身份元组：同厂商同产品且 serial=0 的屏幕无法仅凭 EDID 区分。
export function identityKey(parsed) {
  return `${parsed.manufacturer}:${parsed.productCode}:${parsed.serial}`
}

export function distinguishable(parsed) {
  return parsed.serial !== 0
}
