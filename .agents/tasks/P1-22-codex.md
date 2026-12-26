# P1-22 · Codex · 离线方块库、状态与选材

从最新 origin/main 读 [当前轮次](../ACTIVE.md)、[协作约定](../WORKFLOW.md)、[交付约定](../contracts/P1-21-28.md) 和[本轮样本](../contracts/P1-22.md)。分支 `feature/p1-22-block-eligibility`，报告 `.agents/reports/codex/P1-22.md`。基线用检查器返回的主线 SHA，已有分支从最新提交续做。

**目标**　替换固定材质列表，在同一面板完成搜索、取样、调状态和九槽收藏。 对照 [PRD 007](../../docs/prd/007-projects-and-building.md) F03。

**负责范围**　`crates/session/src/block_eligibility.rs` 及其子模块、`crates/session/tests/block_eligibility.rs` 与必要的模块导出。先查现有实现，有适配入口则直接调用。正式接线由 Codex 在本轮成为当前轮并核实双方增量后统一处理。 可写本角色报告和 `docs/qa/P1-22-CODEX.md`。Gemini 拥有独立面板、适配及工具目录。

**实施与复用**　复用 crates/session/src/editing/bridge.rs、bridge_data.json、BlockState 和导出预检。按目标平台、版本、状态、附加层、方块实体与来源能力区分能否浏览、取样、放置、同格式写出。统一吸管和快捷栏校验，保留未知状态。

**必须验证**　现有映射快照 Java 1,003 个 ID，基岩 696 个不同标识、8,169 条状态，区分目录数量和可写数量。离线搜索云杉木板、深板岩砖和蓝色羊毛。楼梯朝向只占一张卡。重开、缺图、换资源包和错误状态均验证。

**交付**　`cargo test --locked -p owf-session --test block_eligibility`。另验预算、取消、错误输入及旧路径兼容性。 按约定跑 `pnpm check` 和适用的平台回归，列出调用点、已测输入、失败、未测部分及下一步。未接线的部分注明仍用固定输入。仅正常推送自己的分支。
