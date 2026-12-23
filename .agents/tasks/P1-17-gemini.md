# P1-17 · Gemini · 智能资产、母版与实例

分支 `feature/p1-17-asset-editor`，报告 `.agents/reports/gemini/P1-17.md`。先读 [协作约定](../WORKFLOW.md)、AGENTS、[复用表](../../docs/REUSE.md)、建筑与地形专题、[本轮契约](../contracts/P1-17.md)及[共同验收](../contracts/SMART-BRIDGE.md)。并行领取用 `node tools/agent-check.mjs gemini --parallel P1-17 --claim`，提升为当前轮后使用普通领取。记下远端主线基线和已有提交，续做时不得丢弃已交付代码。

**目标**　在同一母版上放置 A、B。锁定 A 的塔顶和灯，仅升级 B 到 v2。

在素材库增加独立的构件树、框选标注和实例详情组件，提供道路、屋顶、路灯及保留体积的手工标注。能看见母版版本、覆盖来源和升级差异。普通放置维持原行为。覆盖同名资产、删除旧版、取消、重置和中文输入。

**改动范围**　`packages/client/src/asset-editor/`、`apps/desktop/src/asset-editor/`、`tools/asset-editor/` 与独立测试。复用 packages/ui，遵循界面规范，提供组件入口、演示数据与调用说明。共享入口、Rust、仓库依赖与另一方文件由 Codex 统一接线。 另可写本角色报告与 `docs/qa/P1-17-GEMINI.md`。

**交付**　按 S01–S02 给出可复现命令、实际调用点、通过与未测范围。先用固定输入独立验证，再用真实上游数据对照。每阶段运行专项和 pnpm check，视口与桌面改动补对应回归。保留原件、版权说明和失败证据，禁止上传私人路径、外部模型和真实世界文件。主线集成与 Windows 验收归 Codex。
