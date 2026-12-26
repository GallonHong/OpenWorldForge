# P1-23 · Codex · 新建工程、空场景与工作平面

从最新 origin/main 读 [当前轮次](../ACTIVE.md)、[协作约定](../WORKFLOW.md)、[交付约定](../contracts/P1-21-28.md) 和[本轮样本](../contracts/P1-23.md)。分支 `feature/p1-23-project-origin`，报告 `.agents/reports/codex/P1-23.md`。基线用检查器返回的主线 SHA，已有分支从最新提交续做。

**目标**　不用石门示例和外部存档即可创建工程，空场景也能准确定位第一格。 对照 [PRD 007](../../docs/prd/007-projects-and-building.md) F04。

**负责范围**　`crates/session/src/project_origin.rs` 及其子模块、`crates/session/tests/project_origin.rs` 与必要的模块导出。先查现有实现，有适配入口则直接调用。正式接线由 Codex 在本轮成为当前轮并核实双方增量后统一处理。 可写本角色报告和 `docs/qa/P1-23-CODEX.md`。Gemini 拥有独立面板、适配及工具目录。

**实施与复用**　复用 crates/session/src/editing.rs 的 Editor、OWE1 重开和稀疏分页。建立平台、版本、原点、初始内容与显式可写边界，支持全空与可配置地表，删最后一格仍可保存。核实旧工程与失败切换原子性、尺寸溢出、工程命名与独立保存。

**必须验证**　32×16×32，最小角 [−16,60,−16]，平面 Y=64。先空工程保存重开，再放置及删除最后一格。测试边界最大角 [15,75,15]、界外一格、平行射线、已有表面优先、同名文件和旧工程重开。

**交付**　`cargo test --locked -p owf-session --test project_origin`。另验预算、取消、错误输入及旧路径兼容性。 按约定跑 `pnpm check` 和适用的平台回归，列出调用点、已测输入、失败、未测部分及下一步。未接线的部分注明仍用固定输入。仅正常推送自己的分支。
