# P1-26 · Gemini · 地形事实、适宜性热图与规则评分

从最新 origin/main 读 [当前轮次](../ACTIVE.md)、[协作约定](../WORKFLOW.md)、[交付约定](../contracts/P1-21-28.md) 和[本轮样本](../contracts/P1-26.md)。分支 `feature/p1-26-suitability`，报告 `.agents/reports/gemini/P1-26.md`。基线用检查器返回的主线 SHA，已有分支从最新提交续做。

## 第 2 版 · 非法空间事实参与评分

从原分支继续，确认包含 `77ceb75`，先看 [Windows 补测及验收边界](../../docs/qa/P1-18-28-WINDOWS-REVIEW.md)。保留前版测试和交付记录，报告头只写一次 `Revision: 2` 和当前状态。先复现，再补测试与修复。沿用原文件范围，不接管 Rust、调度和其他人的入口。

复制手算候选 A，令 distanceToRoad=−5，其余输入不变。仓库预设返回成功且 A 得 −15 分，反而优先于正常候选。

验证距离、挖填格数、坐标和代价均在契约范围内。负数、非有限数、未知值或越界输入应给出可定位的拒绝原因，不可参与推荐。保留平分稳定性、未知列保护和原有 A/B/C 手算样本。

**目标**　选中河谷，查看哪里适合建仓库，能说清哪个条件改变了推荐。 对照 [PRD 009](../../docs/prd/009-world-planning.md) D01–D02、D04。

**负责范围**　`packages/client/src/suitability/`、`apps/desktop/src/suitability/`、`tools/suitability/` 及目录内测试。提供独立导出入口、显式 props 和回调、演示样本及调用文档。复用 packages/ui，世界写入只交给会话。 可写本角色报告和 `docs/qa/P1-26-GEMINI.md`。Codex 拥有 Rust、共享入口与正式 IPC。

**实施与复用**　完成地表属性图层、图例、热力图和单格来源检查器。制作仓库、住宅两种带单位的偏好预设，交付权重编辑、候选对比、拒绝坐标定位以及规则样本校验工具。复用 terrain.ts 和现有 UI，面板展示输入事实和引擎给出的分项代价，严禁另建生产评分器。

**必须验证**　种子 1898 小河湾与单独的手算候选 A=(4,0)、B=(2,6)、C=(1,0 且覆盖保护石阶)。3D+2F 得 12/18，8D+2F 得 32/28，6D+2F 同为 24 时取 A。三次均排除 C。乱序、缺列、刷高权重、负页和移山门廊均复核。

**交付**　`pnpm exec vitest run packages/client/src/suitability`、`node --test tools/suitability/suitability.test.mjs`。补可复现的交互或快照检查，不能只检查组件源码字符串。 按约定跑 `pnpm check` 和适用的平台回归，列出调用点、已测输入、失败、未测部分及下一步。未接线的部分注明仍用固定输入。仅正常推送自己的分支。
