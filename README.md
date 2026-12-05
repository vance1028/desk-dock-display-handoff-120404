# 双屏工位的扩展坞接管与输入定位

本地合成工作台涉及 EDID 与扩展坞链路能力、显示实际模式及布局、活动设计会话的坐标接续。[设备资料](protocol.md) 说明设备来件、时标和实测范围，合成记录见 `data/inputs.json`。二进制、矢量或文本样本按资料中的文件名放在 assets。

使用 Node.js 22.14.0，运行依赖仅来自标准库。

## 台架模块（src/）

- `edid.mjs`：128 字节 EDID 解析与合成，身份元组（厂商/产品码/序列号）、DTD 时序、校验和。
- `catalog.mjs`：模式目录（1080p60 / 1440p60 / 1440p30）与链路成本，时序像素时钟匹配。
- `clock.mjs`：确定性虚拟时钟，热插拔、EDID 上报、shown 确认挂同一时间线，可重复演练。
- `geometry.mjs`：桌面矩形、旋转/缩放后的逻辑尺寸、画板原始坐标到可用矩形的映射。
- `bench.mjs`：台架核心——坞/屏/画板状态机、三时刻热插拔、带宽仲裁、重复标识辨认、活动笔冻结与共享连续性。
- `view.mjs`：中文状态渲染（屏幕、输入映射、共享范围、失败原因、触点复查）。

## 本地入口

```bash
npm ci --offline --ignore-scripts --no-audit   # 核对锁文件
npm run build                                  # 语法检查
npm test                                       # 22 项单元/端到端测试
npm run inspect                                # 查看本地来件类型与条数
npm run bench                                  # 交互 REPL（也支持管道与 --exec 一次性命令）
npm run scenario                               # 跑旧坞→新坞完整切换脚本
```

REPL 常用命令（`help` 查看全部）：

```text
status                                   当前可用屏幕、输入映射、演示范围与失败原因
switch D2                                发起坞切换；活动笔映射先冻结
connect D2 1 L                           热插拔（自动安排 reported/shown 时刻）
tick 40                                  推进虚拟时间，触发链路上报
cue left-grid 1080p60                    用测试图确认物理区域与显示端实际模式
layout '[{"physical":"folio-left",...}]' 发一次新布局（rect/rotation/scale/role）
tap A4 move 12180 7110 tb4               笔触点取，返回真实落点或拒收原因
last A4                                  复查上一笔触点的布局快照与落点
events / stale / history                 已接受事件 / 被拒收旧上报 / 裁决记录
```

也可以把命令序列通过管道批量执行，或用 `node scripts/bench.mjs --exec "status"` 单次执行；
`--scenario <文件>` 运行带显式时刻的场景脚本（示例 `data/switch-scenario.json`，
布局 JSON 示例 `data/layout-request.example.json`）。

## 切换演练的裁决顺序

1. D1 双屏 shown 稳定，双 1440p60 成本 76 恰好打满 D1 上限，共享 W5 持续、活动笔 A4 落在右屏。
2. 切到 D2（上限 58）：两块屏 EDID 身份重复且都未 shown，活动笔冻结、共享标记中断并记录原因。
3. 热插拔后 `tick` 推进：connected/reported 先到，shown 未确认前笔输入一律拒收，避免提交到错误画布。
4. `cue left-grid` 先确认左屏：左屏按 shown 模式激活，W5 立即恢复，不必等右屏。
5. `cue right-grid` 确认右屏：双 1440p60（76）超 D2 上限，仲裁降级为 1080p60 + 1440p30（54），
   实际回报与降级原因可见；活动笔解冻，同一原始坐标回到同一物理设计区域，未处理限制保留在状态里。

容器可用 `docker build -t desk-dock-display-handoff .` 构建，再执行 `docker run --rm --network none desk-dock-display-handoff`。
