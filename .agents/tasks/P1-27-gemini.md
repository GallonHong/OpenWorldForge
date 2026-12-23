# P1-27 · Gemini · 仓库智能放置、地基与入口接路

从最新 origin/main 读 [当前轮次](../ACTIVE.md)、[协作约定](../WORKFLOW.md)、[交付约定](../contracts/P1-21-28.md) 和[本轮样本](../contracts/P1-27.md)。分支 `feature/p1-27-placement-review`，报告 `.agents/reports/gemini/P1-27.md`。基线用检查器返回的主线 SHA，已有分支从最新提交续做。

**目标**　拖入仓库后比较落点、朝向、挖填和接路，拒绝不可行方案并允许一次撤销。 对照 [PRD 009](../../docs/prd/009-world-planning.md) D03–D04。

**负责范围**　`packages/client/src/placement-review/`、`apps/desktop/src/placement-review/`、`tools/placement-review/` 及目录内测试。提供独立导出入口、显式 props 和回调、演示样本及调用文档。复用 packages/ui，世界写入只交给会话。 可写本角色报告和 `docs/qa/P1-27-GEMINI.md`。Codex 拥有 Rust、共享入口与正式 IPC。

**实施与复用**　用自制仓库完成占地与入口标注、旋转镜像后的锚点检查、候选轮廓叠加、接路折线、挖填对比和「为什么」面板。展示最多三个不同方案和路径受阻坐标，支持切换、手动放置、取消、局部返工。给出已标注、缺入口、双入口和手工门廊四类回放样本。

**必须验证**　在有坡度的河谷用同一仓库和固定道路，首选路径受阻时切换可行方案。再堵全部入口、删除入口标记、制造过期请求和限制搜索预算，分别检查失败原因。地基下保留深层、桥下水面和手工格。成功后一次撤销并重开。

**交付**　`pnpm exec vitest run packages/client/src/placement-review`、`node --test tools/placement-review/placement-review.test.mjs`。补可复现的交互或快照检查，不能只检查组件源码字符串。 按约定跑 `pnpm check` 和适用的平台回归，列出调用点、已测输入、失败、未测部分及下一步。未接线的部分注明仍用固定输入。仅正常推送自己的分支。
