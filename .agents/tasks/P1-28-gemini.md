# P1-28 · Gemini · 街区生成、道路改线与局部重算

从最新 origin/main 读 [当前轮次](../ACTIVE.md)、[协作约定](../WORKFLOW.md)、[交付约定](../contracts/P1-21-28.md) 和[本轮样本](../contracts/P1-28.md)。分支 `feature/p1-28-district-graph`，报告 `.agents/reports/gemini/P1-28.md`。基线用检查器返回的主线 SHA，已有分支从最新提交续做。

## 第 2 版 · 非标准道路过渡重复实现

从原分支继续，确认包含 `bb500c1`，先看 [Windows 补测及验收边界](../../docs/qa/P1-18-28-WINDOWS-REVIEW.md)。保留前版测试和交付记录，报告头只写一次 `Revision: 2` 和当前状态。先复现，再补测试与修复。沿用原文件范围，不接管 Rust、调度和其他人的入口。

fitBridgeTransitionWidths(11,7,8) 从桥头向外返回 7,7,9,9,9,11,11,11。P1-18 的 Rust 与已修复界面均为 7,9,9,9,9,11,11,11。标准 9→7 样本则有专门硬编码。

让街区消费已批准的引道切片，独立开发时从固定契约注入，保留独立预期并去掉生产样本特判。补 9→7、11→7、奇偶冲突、短引道与延长引道。不得复制未合入分支的实现。更新后再验整区、乱序和局部重算等价。

**目标**　河湾镇生成一条可编辑街道，改一段道路时只更新有关建筑、桥头和植被。 对照 [PRD 009](../../docs/prd/009-world-planning.md) D05–D08、G01–G04、S07。

**负责范围**　`packages/client/src/district-graph/`、`apps/desktop/src/district-graph/`、`tools/district-graph/` 及目录内测试。提供独立导出入口、显式 props 和回调、演示样本及调用文档。复用 packages/ui，世界写入只交给会话。 可写本角色报告和 `docs/qa/P1-28-GEMINI.md`。Codex 拥有 Rust、共享入口与正式 IPC。

**实施与复用**　制作河湾街道内置生成图、参数面板、只读节点追溯与依赖高亮。显示采样、实际变化、依赖和可写范围，配备手工树、商铺、桥梁和两栋争用同一入口的回放样本。交付正序、逆序、整区及调色前后差异查看器和独立 CLI。复用 PRD 003 数据语义，不另造节点执行引擎。

**必须验证**　共用小桥 13→11→13，保留步道与锁定灯。道路东移 12 格、山脊西移 32 格，重算不碰门廊与远处手工树。只改铺装不重新选址。双地块共享通道要能回退。比较整区、乱序分区、清缓存和旧请求迟到的方块、归属及冲突。

**交付**　`pnpm exec vitest run packages/client/src/district-graph`、`node --test tools/district-graph/district-graph.test.mjs`。补可复现的交互或快照检查，不能只检查组件源码字符串。 按约定跑 `pnpm check` 和适用的平台回归，列出调用点、已测输入、失败、未测部分及下一步。未接线的部分注明仍用固定输入。仅正常推送自己的分支。
