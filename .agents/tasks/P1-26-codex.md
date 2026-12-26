# P1-26 · Codex · 地形事实、适宜性热图与规则评分

从最新 origin/main 读 [当前轮次](../ACTIVE.md)、[协作约定](../WORKFLOW.md)、[交付约定](../contracts/P1-21-28.md) 和[本轮样本](../contracts/P1-26.md)。分支 `feature/p1-26-site-analysis`，报告 `.agents/reports/codex/P1-26.md`。基线用检查器返回的主线 SHA，已有分支从最新提交续做。

**目标**　选中河谷，查看哪里适合建仓库，能说清哪个条件改变了推荐。 对照 [PRD 009](../../docs/prd/009-world-planning.md) D01–D02、D04。

**负责范围**　`crates/world/src/site_analysis.rs` 及其子模块、`crates/world/tests/site_analysis.rs` 与必要的模块导出。先查现有实现，有适配入口则直接调用。正式接线由 Codex 在本轮成为当前轮并核实双方增量后统一处理。 可写本角色报告和 `docs/qa/P1-26-CODEX.md`。Gemini 拥有独立面板、适配及工具目录。

**实施与复用**　复用 HeightTile、Surface、terrain/layers.rs、地形会话和现有保护层。计算坡度、相对高差、距水和有效范围，明确未知数据与只读外圈。实现硬排除、整数代价、稳定平分及依赖版本。对照地形原有回归，避免以外包框为写集。

**必须验证**　种子 1898 小河湾与单独的手算候选 A=(4,0)、B=(2,6)、C=(1,0 且覆盖保护石阶)。3D+2F 得 12/18，8D+2F 得 32/28，6D+2F 同为 24 时取 A。三次均排除 C。乱序、缺列、刷高权重、负页和移山门廊均复核。

**交付**　`cargo test --locked -p owf-world --test site_analysis`。另验预算、取消、错误输入及旧路径兼容性。 按约定跑 `pnpm check` 和适用的平台回归，列出调用点、已测输入、失败、未测部分及下一步。未接线的部分注明仍用固定输入。仅正常推送自己的分支。
