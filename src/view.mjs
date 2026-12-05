// 台架状态的中文文本渲染：屏幕、输入映射、共享范围与失败原因。

function line(ch = '-', n = 72) {
  return ch.repeat(n)
}

function rectText(rect) {
  if (!rect) return '未声明'
  const [x, y, w, h] = rect
  return `(${x},${y}) ${w}x${h}`
}

export function renderStatus(s) {
  const out = []
  out.push(line('='))
  out.push(`台架时刻 t=${s.at}  主机=${s.host}`)
  if (s.activeDock) {
    out.push(`当前坞=${s.activeDock.id}（启动标识 ${s.activeDock.boot}，链路上限 ${s.activeDock.limit}）`)
  } else {
    out.push('当前坞=未接主机')
  }
  out.push(line())

  out.push('【显示设备与身份】')
  for (const d of s.displays) {
    const flag = d.unique ? '有唯一序列' : '无唯一序列（同型重复）'
    const confirm = d.physicalConfirmed ? `物理区域已由测试图确认=${d.physical}` : '物理区域未确认'
    out.push(`  ${d.id}  身份=${d.identity}  ${flag}  ${confirm}`)
    out.push(`    EDID 首选模式=${d.preferredModes.join(', ') || '无'}  支持=${d.supportedModes.join(', ')}`)
  }
  if (s.duplicateIdentities.length) {
    out.push('  重复标识组：')
    for (const g of s.duplicateIdentities) {
      out.push(`    ${g.identity} -> [${g.displays.join(', ')}]；${g.note}`)
    }
  }

  out.push(line())
  out.push('【端口链路（connected/reported/shown 三时刻）】')
  if (!s.attachments.length) out.push('  （无连接）')
  for (const a of s.attachments) {
    out.push(`  ${a.port}（启动 ${a.boot}） 设备=${a.display ?? '尚未读到 EDID'}`)
    out.push(`    connected=${a.connectedAt ?? '-'}  reported=${a.reportedAt ?? '-'}  shown=${a.shownAt ?? '-'}  cue=${a.cue ?? '-'}`)
  }
  if (s.staleEvents.length) {
    out.push('  被拒收的旧/冲突上报：')
    for (const e of s.staleEvents) {
      out.push(`    t=${e.at} ${e.kind} 坞=${e.dock} 端口=${e.port} 原因=${e.reason}`)
    }
  }

  out.push(line())
  out.push('【桌面区域与实际模式】')
  for (const surface of s.surfaces) {
    const head = `  ${surface.physical}（${surface.display ?? '无设备'}）`
    const state = surface.confirmed ? '已确认' : '待确认'
    out.push(`${head} [${state}] 角色=${surface.role}${surface.mirrorGroup ? ` 镜像组=${surface.mirrorGroup}` : ''}`)
    out.push(`    矩形=${rectText(surface.rect)} 旋转=${surface.rotation}° 缩放=${surface.scale}x`)
    out.push(`    请求模式=${surface.requestedMode ?? '-'}  显示端实际回报=${surface.actualMode ?? '未激活'}`)
    if (surface.logical) out.push(`    逻辑尺寸=${surface.logical.w}x${surface.logical.h}`)
    if (surface.reasons.length) out.push(`    限制原因=${surface.reasons.join('；')}`)
    if (surface.cue) out.push(`    定位依据=测试图 ${surface.cue}`)
  }

  const bw = s.bandwidth
  out.push(line())
  out.push(`【带宽】坞=${bw.dock ?? '-'} 已用=${bw.used} 上限=${bw.limit ?? '-'} 余量=${bw.remaining ?? '-'}`)
  out.push(`  ${bw.mirrorRule}`)

  out.push(line())
  out.push('【画板输入映射】')
  const tb = s.tablet
  out.push(`  原始量程=${tb.range[0]}..${tb.range[1]}  readyAt=${tb.readyAt} 就绪=${tb.ready}`)
  out.push(`  可用物理区域=${tb.usablePhysical ?? '-'} 映射矩形=${rectText(tb.usableRect)} 映射已确认=${tb.mappingConfirmed}`)
  if (tb.activeStroke) {
    out.push(`  活动笔=${tb.activeStroke.stroke} 落点区域=${tb.activeStroke.physical} 冻结=${tb.activeStroke.frozen}`)
  } else {
    out.push('  活动笔=无')
  }

  out.push(line())
  out.push('【持续共享】')
  if (!s.shares.length) out.push('  （无）')
  for (const share of s.shares) {
    const health = share.interrupted
      ? `中断@${share.interruptedAt}（${share.interruptionReason}）`
      : (s.at < share.until ? '持续中' : '已结束')
    const recovered = share.recoveredAt != null ? ` 恢复@${share.recoveredAt}` : ''
    out.push(`  ${share.share} 区域=${share.physical} 窗口=[${share.from}, ${share.until}) 状态=${health}${recovered}`)
  }

  if (s.pendingTimers.length) {
    out.push(line())
    out.push('【待触发链路事件】')
    for (const p of s.pendingTimers) out.push(`  t=${p.at} ${p.label}`)
  }
  out.push(line('='))
  return out.join('\n')
}

export function renderContact(contact) {
  if (!contact) return '没有可复查的触点'
  const out = []
  out.push(line())
  out.push(`触点复查 stroke=${contact.stroke} seq=${contact.seq} 相位=${contact.phase} touchedAt=${contact.touchedAt}`)
  out.push(`  原始坐标=[${contact.raw.join(', ')}] 接收=${contact.accepted}${contact.reason ? ` 原因=${contact.reason}` : ''}`)
  if (contact.physical) {
    out.push(`  命中物理区域=${contact.physical} 测试图=${contact.cue ?? '-'} 实际模式=${contact.mode ?? '-'}`)
    if (contact.point) out.push(`  桌面坐标=(${contact.point.x},${contact.point.y}) 区域内坐标=(${contact.local.x},${contact.local.y})`)
    if (contact.rect) out.push(`  当时区域矩形=${rectText([contact.rect.x, contact.rect.y, contact.rect.w, contact.rect.h])}`)
  }
  if (contact.layoutSnapshot) {
    out.push('  触点沿用的布局快照：')
    for (const row of contact.layoutSnapshot) {
      out.push(`    ${row.physical} rect=[${row.rect.join(',')}] 旋转=${row.rotation ?? 0} 缩放=${row.scale ?? 1}`)
    }
  }
  out.push(line())
  return out.join('\n')
}
