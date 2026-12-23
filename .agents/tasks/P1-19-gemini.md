# P1-19 · Gemini · 自适应桥梁、接点与净空

分支 `feature/p1-19-bridge-inspector`，报告 `.agents/reports/gemini/P1-19.md`。先读 [协作约定](../WORKFLOW.md)、AGENTS、[复用表](../../docs/REUSE.md)、建筑与地形专题、[本轮契约](../contracts/P1-19.md)及[共同验收](../contracts/SMART-BRIDGE.md)。并行领取用 `node tools/agent-check.mjs gemini --parallel P1-19 --claim`，提升为当前轮后使用普通领取。记下远端主线基线和已有提交，续做时不得丢弃已交付代码。

## 第 2 版 · 核实塔桥证据

见 [Windows 分支复核](../../docs/qa/P1-17-20-PREINTEGRATION.md)。使用本轮原分支，确认包含 `926e406`，按主线清单从最新尖端继续。报告保留第 1 版证据，开始返工时更新为 `Revision: 2` 与 `Status: IN_PROGRESS`。不要重建分支或修改另一端的实现。

修复 arnis-compare.mjs 调用 assessTowerBridge 的证据字段，核对 upstream.mjs 实际签名。复用现有只读验证器，给 CLI 增加可选的真实 Java 目录和基岩归档输入，区分合成与实测。覆盖缺日志、两种真实来源记录格式、错误归属、未知走廊与缺少验证的构件。不得用固定 true 或固体数量宣布通行。使用自制夹具即可，真实存档仍由 Windows 侧复测。

**目标**　桥头吸附道路。尝试过短引道、镜像、未知水面和锁定塔座。

实现双端接点标注与吸附候选、剖面检查、断索及悬空吊杆定位、局部修复预览。沿用 Arnis 核验工具，分别验证 Java 建筑条目与基岩 3DMR 122。记录桥面、廊顶与实际通道的差别，缺证据时报告未知，禁止自动改原档。

**改动范围**　`packages/client/src/bridge-inspector/`、`apps/desktop/src/bridge-inspector/`、`tools/bridge-inspector/` 与独立测试。复用 packages/ui，遵循界面规范，提供组件入口、演示数据与调用说明。共享入口、Rust、仓库依赖与另一方文件由 Codex 统一接线。 另可写本角色报告与 `docs/qa/P1-19-GEMINI.md`。

**交付**　按 S04–S06 给出可复现命令、实际调用点、通过与未测范围。先用固定输入独立验证，再用真实上游数据对照。每阶段运行专项和 pnpm check，视口与桌面改动补对应回归。保留原件、版权说明和失败证据，禁止上传私人路径、外部模型和真实世界文件。主线集成与 Windows 验收归 Codex。
