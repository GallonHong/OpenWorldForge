# P1-20 · Gemini · 街区联动、跨分区更新与交付

分支 `feature/p1-20-district-scenarios`，报告 `.agents/reports/gemini/P1-20.md`。先读 [协作约定](../WORKFLOW.md)、AGENTS、[复用表](../../docs/REUSE.md)、建筑与地形专题、[本轮契约](../contracts/P1-20.md)及[共同验收](../contracts/SMART-BRIDGE.md)。并行领取用 `node tools/agent-check.mjs gemini --parallel P1-20 --claim`，提升为当前轮后使用普通领取。记下远端主线基线和已有提交，续做时不得丢弃已交付代码。

**目标**　河湾镇换路面，跨区桥梁与灯具不重复，保留远处手工树和已修改橱窗。

用自制桥、店铺和手工树准备可重放街区模板、入口适配和跨区验收工具。对比正序、逆序和整体结果。提供分区差异面板、来源清单、两版副本回读与真实客户端测试记录。实机不可用时交接明确缺口，不把模拟或截图当通行证明。

**改动范围**　`packages/client/src/district-scenarios/`、`apps/desktop/src/district-scenarios/`、`tools/district-scenarios/` 与独立测试。复用 packages/ui，遵循界面规范，提供组件入口、演示数据与调用说明。共享入口、Rust、仓库依赖与另一方文件由 Codex 统一接线。 另可写本角色报告与 `docs/qa/P1-20-GEMINI.md`。

**交付**　按 S07–S08 给出可复现命令、实际调用点、通过与未测范围。先用固定输入独立验证，再用真实上游数据对照。每阶段运行专项和 pnpm check，视口与桌面改动补对应回归。保留原件、版权说明和失败证据，禁止上传私人路径、外部模型和真实世界文件。主线集成与 Windows 验收归 Codex。
