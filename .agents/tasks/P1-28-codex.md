# P1-28 · Codex · 街区生成、道路改线与局部重算

从最新 origin/main 读 [当前轮次](../ACTIVE.md)、[协作约定](../WORKFLOW.md)、[交付约定](../contracts/P1-21-28.md) 和[本轮样本](../contracts/P1-28.md)。分支 `feature/p1-28-district-evaluation`，报告 `.agents/reports/codex/P1-28.md`。基线用检查器返回的主线 SHA，已有分支从最新提交续做。

**目标**　河湾镇生成一条可编辑街道，改一段道路时只更新有关建筑、桥头和植被。 对照 [PRD 009](../../docs/prd/009-world-planning.md) D05–D08、G01–G04、S07。

**负责范围**　`crates/world/src/district_evaluation.rs` 及其子模块、`crates/world/tests/district_evaluation.rs` 与必要的模块导出。先查现有实现，有适配入口则直接调用。正式接线由 Codex 在本轮成为当前轮并核实双方增量后统一处理。 可写本角色报告和 `docs/qa/P1-28-CODEX.md`。Gemini 拥有独立面板、适配及工具目录。

**实施与复用**　复用实例归属、道路断面、桥梁净空、分区去重和仓库候选。实现固定生成图的有界求值、稳定种子、联合回退、旧位置恢复、三方合并与局部缓存失效。先规划后施工再复核，禁止无限回连，过期、无解、超限均不写入。

**必须验证**　共用小桥 13→11→13，保留步道与锁定灯。道路东移 12 格、山脊西移 32 格，重算不碰门廊与远处手工树。只改铺装不重新选址。双地块共享通道要能回退。比较整区、乱序分区、清缓存和旧请求迟到的方块、归属及冲突。

**交付**　`cargo test --locked -p owf-world --test district_evaluation`。另验预算、取消、错误输入及旧路径兼容性。 按约定跑 `pnpm check` 和适用的平台回归，列出调用点、已测输入、失败、未测部分及下一步。未接线的部分注明仍用固定输入。仅正常推送自己的分支。
