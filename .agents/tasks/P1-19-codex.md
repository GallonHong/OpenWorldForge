# P1-19 · Codex · 自适应桥梁、接点与净空

分支 `feature/p1-19-bridge-sockets`，报告 `.agents/reports/codex/P1-19.md`。先读 [协作约定](../WORKFLOW.md)、AGENTS、[复用表](../../docs/REUSE.md)、建筑与地形专题、[本轮契约](../contracts/P1-19.md)及[共同验收](../contracts/SMART-BRIDGE.md)。并行领取用 `node tools/agent-check.mjs codex --parallel P1-19 --claim`，提升为当前轮后使用普通领取。记下远端主线基线和已有提交，续做时不得丢弃已交付代码。

## 第 3 版 · 复测真实存档和日志

按 [Windows 补测](../../docs/qa/P1-18-28-WINDOWS-REVIEW.md) 验收原始 runner JSON 与纯文本。保持核验只读，复查两版对应关系、摘要类型和未知状态。保留原分支及前版记录，接单报告使用 Revision 3。Gemini 负责诊断工具修复。

## 第 2 版 · 核实塔桥证据（历史）

见 [Windows 分支复核](../../docs/qa/P1-17-20-PREINTEGRATION.md)。使用本轮原分支，确认包含 `e5fc71c`，按主线清单从最新尖端继续。报告保留第 1 版证据，返工时以上方最新修订为准。不要重建分支或修改另一端的实现。

按更新的桥梁契约补齐接驳与净空测试，复核 Gemini 的实际来源判定。正式接线时把已知、未知和拒绝原因传给界面。用本地授权 Java / 基岩塔桥样本分别验证只读 CLI 与通行判定边界。

**目标**　桥头吸附道路。尝试过短引道、镜像、未知水面和锁定塔座。

复用 Transform、Box3i、Surface 与会话校验。按接点位置、方向、净宽和标高匹配。只在授权体积生成桥面，禁止填实水下。检测桥下净空、人行道连通性、引道约束和旧候选。不能满足时返回位置与可改参数。

**改动范围**　`crates/world/src/bridges.rs` 及其子模块、对应 Rust 测试、必要的模块导出与本轮集成测试。后续接入会话、共享界面和契约时先核对其他分支增量，避免重复编辑。Gemini 负责独立的 bridge-inspector 模块。 另可写本角色报告与 `docs/qa/P1-19-CODEX.md`。

**交付**　按 S04–S06 给出可复现命令、实际调用点、通过与未测范围。先用固定输入独立验证，再用真实上游数据对照。每阶段运行专项和 pnpm check，视口与桌面改动补对应回归。保留原件、版权说明和失败证据，禁止上传私人路径、外部模型和真实世界文件。主线集成与 Windows 验收归 Codex。
