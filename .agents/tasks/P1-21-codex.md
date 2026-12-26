# P1-21 · Codex · 多选、补选与带孔编辑

从最新 origin/main 读 [当前轮次](../ACTIVE.md)、[协作约定](../WORKFLOW.md)、[交付约定](../contracts/P1-21-28.md) 和[本轮样本](../contracts/P1-21.md)。分支 `feature/p1-21-selection-set`，报告 `.agents/reports/codex/P1-21.md`。基线用检查器返回的主线 SHA，已有分支从最新提交续做。

**目标**　框完石门门头后再补两格，支持不连续选区和扣除孔洞。 对照 [PRD 007](../../docs/prd/007-projects-and-building.md) F01–F02。

**负责范围**　`crates/world/src/selection_set.rs` 及其子模块、`crates/world/tests/selection_set.rs` 与必要的模块导出。先查现有实现，有适配入口则直接调用。正式接线由 Codex 在本轮成为当前轮并核实双方增量后统一处理。 可写本角色报告和 `docs/qa/P1-21-CODEX.md`。Gemini 拥有独立面板、适配及工具目录。

**实施与复用**　复用 crates/world/src/tools/selection.rs、clipboard、Region 及会话工具。实现按页稀疏选中集合的并、差、去重、扫描预算与稳定顺序。复制粘贴、移动重叠区、填充、删除和匹配替换只改选中格，保留显式空气及孔洞差异，整笔冲突与撤销。保持旧单框请求兼容。

**必须验证**　内置石门 Z=0，先选 X=−4…2、Y=70…71 仅非空气得 12 格。追加 X=3、4 的 Y=70 两格，重复加一次仍为 14 格，扣掉中心金块剩 13 格。孔内保护不报错，选中一格被保护则整笔拒绝。逆序、跨负页、超限和撤销都要测。

**交付**　`cargo test --locked -p owf-world --test selection_set`。另验预算、取消、错误输入及旧路径兼容性。 按约定跑 `pnpm check` 和适用的平台回归，列出调用点、已测输入、失败、未测部分及下一步。未接线的部分注明仍用固定输入。仅正常推送自己的分支。
