# P1-18 · Codex · 世界风格、道路样条与横断面

分支 `feature/p1-18-road-profiles`，报告 `.agents/reports/codex/P1-18.md`。先读 [协作约定](../WORKFLOW.md)、AGENTS、[复用表](../../docs/REUSE.md)、建筑与地形专题、[本轮契约](../contracts/P1-18.md)及[共同验收](../contracts/SMART-BRIDGE.md)。并行领取用 `node tools/agent-check.mjs codex --parallel P1-18 --claim`，提升为当前轮后使用普通领取。记下远端主线基线和已有提交，续做时不得丢弃已交付代码。

## 第 2 版 · 统一引道断面

见 [Windows 分支复核](../../docs/qa/P1-17-20-PREINTEGRATION.md)。使用本轮原分支，确认包含 `79143ee`，按主线清单从最新尖端继续。报告保留第 1 版证据，开始返工时更新为 `Revision: 2` 与 `Status: IN_PROGRESS`。不要重建分支或修改另一端的实现。

保留 Transition::fit / at，将当前对照样本固定为 Rust 测试。补长引道、短引道、镜像与逐格边界，正式接线让界面消费 Rust 批准的切片。对照原 Gemini 结果记录差异，不能静默放宽中心线约束。

**目标**　把港区石砖路切到现代预设，灯仍锁定，桥面明确无标线。

按字段解析参数来源，区分继承与显式无。横断面独立计算车行道、人行道和收窄段。以既有地形采样、变换和方块状态生成增量候选，样条拐点及跨页边界避免重复铺装。不得让实例覆盖反向污染源道路。

**改动范围**　`crates/world/src/roads.rs` 及其子模块、对应 Rust 测试、必要的模块导出与本轮集成测试。后续接入会话、共享界面和契约时先核对其他分支增量，避免重复编辑。Gemini 负责独立的 road-styles 模块。 另可写本角色报告与 `docs/qa/P1-18-CODEX.md`。

**交付**　按 S03、S04 道路部分 给出可复现命令、实际调用点、通过与未测范围。先用固定输入独立验证，再用真实上游数据对照。每阶段运行专项和 pnpm check，视口与桌面改动补对应回归。保留原件、版权说明和失败证据，禁止上传私人路径、外部模型和真实世界文件。主线集成与 Windows 验收归 Codex。
