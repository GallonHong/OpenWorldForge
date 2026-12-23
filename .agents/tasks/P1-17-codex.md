# P1-17 · Codex · 智能资产、母版与实例

分支 `feature/p1-17-asset-instances`，报告 `.agents/reports/codex/P1-17.md`。先读 [协作约定](../WORKFLOW.md)、AGENTS、[复用表](../../docs/REUSE.md)、建筑与地形专题、[本轮契约](../contracts/P1-17.md)及[共同验收](../contracts/SMART-BRIDGE.md)。并行领取用 `node tools/agent-check.mjs codex --parallel P1-17 --claim`，提升为当前轮后使用普通领取。记下远端主线基线和已有提交，续做时不得丢弃已交付代码。

**目标**　在同一母版上放置 A、B。锁定 A 的塔顶和灯，仅升级 B 到 v2。

复用素材库的精确版本、会话变换和 Patch。建立实例身份、构件稳定 ID、快照与单实例升级。比较基线、玩家现状和母版新值，保留手改，冲突和过期整笔拒绝。验证解除关联、删除库记录后重开、撤销与重做。

**改动范围**　`crates/world/src/instances.rs` 及其子模块、对应 Rust 测试、必要的模块导出与本轮集成测试。后续接入会话、共享界面和契约时先核对其他分支增量，避免重复编辑。Gemini 负责独立的 asset-editor 模块。 另可写本角色报告与 `docs/qa/P1-17-CODEX.md`。

**交付**　按 S01–S02 给出可复现命令、实际调用点、通过与未测范围。先用固定输入独立验证，再用真实上游数据对照。每阶段运行专项和 pnpm check，视口与桌面改动补对应回归。保留原件、版权说明和失败证据，禁止上传私人路径、外部模型和真实世界文件。主线集成与 Windows 验收归 Codex。
