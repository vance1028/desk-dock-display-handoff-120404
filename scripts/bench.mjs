#!/usr/bin/env node
// 本地可多次操作的台架入口。
//   node scripts/bench.mjs                      交互 REPL
//   node scripts/bench.mjs --exec "switch D2"   一次性命令
//   node scripts/bench.mjs --scenario 文件      跑场景脚本
//   echo "status" | node scripts/bench.mjs      管道批量

import readline from 'node:readline'
import { resolve, isAbsolute } from 'node:path'
import { Bench } from '../src/bench.mjs'
import { renderStatus, renderContact } from '../src/view.mjs'

const args = process.argv.slice(2)
const scenarioIndex = args.indexOf('--scenario')
const execIndex = args.indexOf('--exec')
const inputArg = args.find((a) => !a.startsWith('--') && scenarioIndex === -1 && execIndex === -1)

function fail(message) {
  console.error(`错误：${message}`)
  process.exitCode = 1
}

function parseJsonArg(text, label) {
  try {
    return JSON.parse(text)
  } catch {
    fail(`${label} 必须是 JSON：${text}`)
    return null
  }
}

const bench = inputArg
  ? await Bench.fromFile(resolve(inputArg))
  : await Bench.default()
await bench.seedScenario()

async function runCommand(rawLine) {
  const line = rawLine.trim()
  if (!line || line.startsWith('#')) return
  const [cmd, ...rest] = line.split(/\s+/)
  switch (cmd) {
    case 'status':
    case 's':
      console.log(renderStatus(bench.status()))
      break
    case 'json':
      console.log(JSON.stringify(bench.status(), null, 2))
      break
    case 'tick': {
      bench.clock.advance(Number(rest[0]))
      console.log(`推进到 t=${bench.t}`)
      break
    }
    case 'switch':
      console.log(JSON.stringify(bench.switchDock(rest[0]), null, 2))
      break
    case 'attach':
      console.log(JSON.stringify(bench.attachDock(rest[0]), null, 2))
      break
    case 'connect': {
      // connect <dock> <port> <display> [mode]
      const [dock, portText, display, mode] = rest
      const r = bench.connectDisplay(dock, Number(portText), display, mode ? { mode } : {})
      console.log(`connected@${r.connectedAt} EDID@${r.edidAt} shown@${r.shownAt}，用 tick 推进链路事件`)
      break
    }
    case 'disconnect':
      bench.disconnectDisplay(rest[0], Number(rest[1]))
      console.log(`已断开 ${rest[0]}:${rest[1]}`)
      break
    case 'layout': {
      const rows = parseJsonArg(rest.join(' '), '布局')
      if (rows) bench.installLayout(rows)
      break
    }
    case 'mode':
      bench.setModeRequest(rest[0], rest[1])
      console.log(`已请求 ${rest[0]} 使用 ${rest[1]}`)
      break
    case 'cue': {
      // cue <code> [mode]
      const surface = bench.confirmCue(rest[0], rest[1] ? { mode: rest[1] } : {})
      console.log(`测试图 ${rest[0]} 确认物理区域 ${surface.physical}，实际模式=${surface.actualMode ?? '未激活'}`)
      break
    }
    case 'tablet-area':
      bench.setTabletArea(rest[0])
      console.log(`画板可用区域指向 ${rest[0]}`)
      break
    case 'tap': {
      // tap <stroke> <phase> <rawX> <rawY> [boot]
      const [stroke, phase, x, y, boot] = rest
      const result = bench.tap({
        stroke, phase, raw: [Number(x), Number(y)], boot: boot ?? null,
      })
      console.log(JSON.stringify(result, null, 2))
      break
    }
    case 'last':
      console.log(renderContact(bench.lastContact(rest[0] ?? null)))
      break
    case 'events':
      console.log(JSON.stringify(bench.events, null, 2))
      break
    case 'stale':
      console.log(JSON.stringify(bench.staleEvents, null, 2))
      break
    case 'history':
      console.log(JSON.stringify(bench.history, null, 2))
      break
    case 'help':
      printHelp()
      break
    default:
      fail(`未知命令 ${cmd}，输入 help 查看用法`)
  }
}

function printHelp() {
  console.log(`可用命令：
  status                       查看当前屏幕、输入映射、共享与失败原因
  json                         同上，输出 JSON
  tick <毫秒>                  推进虚拟时间，触发排队的 reported/shown
  switch <dock>                切换到另一台坞（活动笔映射冻结直到 cue 确认）
  attach <dock>                把坞接到主机
  connect <dock> <port> <display> [mode]
                               热插拔一块屏，链路按延迟安排 EDID 与 shown
  disconnect <dock> <port>     拔下屏幕
  layout '<JSON 数组>'          发新布局：rect/rotation/scale/role/mirrorGroup/requestedMode
  mode <physical> <modeId>     对某区域请求模式，由仲裁决定实际模式
  cue <code> [mode]            用测试图确认物理区域及显示端实际模式
  tablet-area <physical>       声明画板可用矩形指向的区域
  tap <stroke> <phase> <x> <y> [boot]
                               笔触点取（phase: down/move/up，x/y 为原始无量纲值）
  last [stroke]                复查上一笔触点所处的真实布局与落点
  events / stale / history     已接受事件 / 被拒收旧上报 / 动作裁决记录
  help                         本帮助`)
}

if (scenarioIndex !== -1) {
  const file = args[scenarioIndex + 1]
  const trace = await bench.runScenario(isAbsolute(file) ? file : resolve(process.cwd(), file))
  console.log(renderStatus(bench.status()))
  console.log('场景执行轨迹：')
  for (const row of trace) console.log(JSON.stringify(row))
} else if (execIndex !== -1) {
  await runCommand(args[execIndex + 1])
  if (process.exitCode !== 1) console.log(renderStatus(bench.status()))
} else if (process.stdin.isTTY) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: '台架> ' })
  console.log('扩展坞台架已装载资料场景，输入 help 查看命令。')
  console.log(renderStatus(bench.status()))
  rl.prompt()
  rl.on('line', async (line) => {
    await runCommand(line)
    rl.prompt()
  })
  rl.on('close', () => console.log('\n再见'))
} else {
  const rl = readline.createInterface({ input: process.stdin })
  for await (const line of rl) await runCommand(line)
  console.log(renderStatus(bench.status()))
}
