# P1-25 · Codex · 整图只读导入、地图总览与分区预算

从最新 origin/main 读 [当前轮次](../ACTIVE.md)、[协作约定](../WORKFLOW.md)、[交付约定](../contracts/P1-21-28.md) 和[本轮样本](../contracts/P1-25.md)。分支 `feature/p1-25-world-index`，报告 `.agents/reports/codex/P1-25.md`。基线用检查器返回的主线 SHA，已有分支从最新提交续做。

**目标**　从 Java 目录、基岩目录或 .mcworld 定位一栋建筑，按需查看真实区块。 对照 [PRD 008](../../docs/prd/008-world-import-and-editing.md) W01–W04。

**负责范围**　`crates/formats/src/world_index.rs` 及其子模块、`crates/formats/tests/world_index.rs` 与必要的模块导出。先查现有实现，有适配入口则直接调用。正式接线由 Codex 在本轮成为当前轮并核实双方增量后统一处理。 可写本角色报告和 `docs/qa/P1-25-CODEX.md`。Gemini 拥有独立面板、适配及工具目录。

**实施与复用**　复用 packages/client/src/voxels.ts 的区域语义、crates/formats/src/lib.rs、稀疏页与 Arnis 只读验证器。处理受限解包、源快照一致性、Java 多区域及基岩分区索引、负坐标、未知区、读取消与资源上限。先核实可用库和许可，解释不支持的版本，不能写回存档。

**必须验证**　按 W01–W04 构造自制主世界样本。X/Z=−1、0、511、512 定位准确。损坏记录与未生成区必须区分。切换后旧请求不得覆盖。以相同视野比较 1024² 和 4096² 格，记录首个可拾取画面、10 次往返延迟和缓存峰值。

**交付**　`cargo test --locked -p owf-formats --test world_index`。另验预算、取消、错误输入及旧路径兼容性。 按约定跑 `pnpm check` 和适用的平台回归，列出调用点、已测输入、失败、未测部分及下一步。未接线的部分注明仍用固定输入。仅正常推送自己的分支。
