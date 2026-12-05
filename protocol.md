# 设备及台架资料

EDID 用标准 VESA 的 128 字节基础块，assets EDID 具有相同 model 与 serial=0，二者详细时序不同。modeCost 定义本台架虚拟链路量，dock.limit 同时约束伸展输出。events 时序包含 connected、reported、shown，shown 是显示端实际确认见到指定图。physical 输出端目标为桌面标签，只有 cue 的真实画面确认可以更名；临时 port 可能改动。tablet frame 表示原始无量纲输入范围，布局像素须注明 rotation 与 scale；指针行带 stroke、boot、seq 与 touchedAt。动作进行中应可回查沿用的布局与实际结果。

## 台架实现的事实模型（src/）

- EDID 身份元组 = 厂商 + 产品码 + 序列号。两块来件屏 serial=0，元组完全相同；带非 0 序列的合成屏可独立区分。重复标识组在状态里标 `resolvableBy: cue-only`，端口顺序、缓存上报都不能用于物理命名。
- 链路三时刻分开建模：`connected` 只占端口；`reported` 才读到 EDID 并绑定显示设备；`shown` 是显示端实际确认，带 cue 与实际模式。启动标识（boot）不符的上报、无 pending 端口的上报都进 `staleEvents`，不参与恢复。
- 带宽以 modeCost 计：镜像组按一个输出计费，扩展按输出独立计费；枚举所有可行组合，超出 dock.limit 的组合丢弃，得分优先保住持续共享区域与高刷新率。请求模式只表达意图，`actualMode` 必须由 shown 或带宽仲裁给；降级会留下 `downgraded:*` 与 `bandwidth-limit` 原因。
- shown 确认过的模式是显示端硬约束（`shownMode`）：之后只能保持或往更低成本降，不能被新布局请求反悔升高。
- 画板可用矩形单独声明（`tablet-area`），原始量程线性映射到该矩形。切换坞后目标区域未确认前，活动笔映射冻结，触点被拒收并记原因；cue 确认且模式激活后才解冻，同一原始坐标落回同一物理区域。
- 每个触点保存命中物理区域、桌面/区域内坐标、实际模式与当时的布局快照，`last [stroke]` 可复查上一笔所处的真实布局。
- 共享窗口在目标区域未确认或无激活模式时标记中断并给原因；只确认该区域即可恢复，无需等待其余屏幕全部稳定。

