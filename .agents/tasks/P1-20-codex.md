# P1-20 · Codex · 街区联动、跨分区更新与交付

分支 `feature/p1-20-district-updates`，报告 `.agents/reports/codex/P1-20.md`。先读 [协作约定](../WORKFLOW.md)、AGENTS、[复用表](../../docs/REUSE.md)、建筑与地形专题、[本轮契约](../contracts/P1-20.md)及[共同验收](../contracts/SMART-BRIDGE.md)。并行领取用 `node tools/agent-check.mjs codex --parallel P1-20 --claim`，提升为当前轮后使用普通领取。记下远端主线基线和已有提交，续做时不得丢弃已交付代码。

**目标**　河湾镇换路面，跨区桥梁与灯具不重复，保留远处手工树和已修改橱窗。

复用 IntentBatch、规范页序、历史和保护区。按实例与坐标去重，强制修订、预算、取消和跨区冲突检查。预览涉及实例与差异，保证一笔应用、撤销和重开。比较手工、节点与固定 MCP 请求，验证远处零写入。

**改动范围**　`crates/world/src/district.rs` 及其子模块、对应 Rust 测试、必要的模块导出与本轮集成测试。后续接入会话、共享界面和契约时先核对其他分支增量，避免重复编辑。Gemini 负责独立的 district-scenarios 模块。 另可写本角色报告与 `docs/qa/P1-20-CODEX.md`。

**交付**　按 S07–S08 给出可复现命令、实际调用点、通过与未测范围。先用固定输入独立验证，再用真实上游数据对照。每阶段运行专项和 pnpm check，视口与桌面改动补对应回归。保留原件、版权说明和失败证据，禁止上传私人路径、外部模型和真实世界文件。主线集成与 Windows 验收归 Codex。
