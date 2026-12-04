# 双屏工位的扩展坞接管与输入定位

本地合成工作台涉及EDID 与扩展坞链路能力、显示实际模式及布局、活动设计会话的坐标接续。[设备资料](protocol.md) 说明设备来件、时标和实测范围，合成记录见 `data/inputs.json`。 二进制、矢量或文本样本按资料中的文件名放在 assets。

使用 Node.js 22.14.0。运行依赖来自标准库。

- `npm ci --offline --ignore-scripts --no-audit` 核对锁文件。
- `npm run build` 检查资料浏览脚本的语法。
- `npm run inspect` 查看本地来件类型与条数，可传入另一份同格式的 JSON 文件。
- `npm test` 核查资料中的设备差异、关联与本地通信。

容器可用 `docker build -t desk-dock-display-handoff .` 构建，再执行 `docker run --rm --network none desk-dock-display-handoff`。
