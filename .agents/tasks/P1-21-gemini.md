# P1-21 · Gemini · 多选、补选与带孔编辑

从最新 origin/main 读 [当前轮次](../ACTIVE.md)、[协作约定](../WORKFLOW.md)、[交付约定](../contracts/P1-21-28.md) 和[本轮样本](../contracts/P1-21.md)。分支 `feature/p1-21-multi-selection`，报告 `.agents/reports/gemini/P1-21.md`。基线用检查器返回的主线 SHA，已有分支从最新提交续做。

## 第 2 版 · 换轴后孔洞丢失

从原分支继续，确认包含 `8babc49`，先看 [Windows 补测及验收边界](../../docs/qa/P1-18-28-WINDOWS-REVIEW.md)。保留前版测试和交付记录，报告头只写一次 `Revision: 2` 和当前状态。先复现，再补测试与修复。沿用原文件范围，不接管 Rust、调度和其他人的入口。

在 XY、XZ、YZ 各建一个 3×3 平面，扣掉中心格。都剩 8 格，但仅 XY 返回 hasHoles=true，另两个平面仍允许单框镜像。

在实际选中集合上判定工具适用性，三个平面与反向角点结果一致。补边缘缺格、L 形、跨负页及稀疏远距样本。未填满外包盒时不得把单框变换标为可用，不遍历无界空隙。

**目标**　框完石门门头后再补两格，支持不连续选区和扣除孔洞。 对照 [PRD 007](../../docs/prd/007-projects-and-building.md) F01–F02。

**负责范围**　`packages/client/src/multi-selection/`、`apps/desktop/src/multi-selection/`、`tools/multi-selection/` 及目录内测试。提供独立导出入口、显式 props 和回调、演示样本及调用文档。复用 packages/ui，世界写入只交给会话。 可写本角色报告和 `docs/qa/P1-21-GEMINI.md`。Codex 拥有 Rust、共享入口与正式 IPC。

**实施与复用**　复用 packages/viewport/src/index.ts 的拾取及 apps/desktop/src/EditPanel.tsx 的角点语义，交付添加、减去、替换、仅非空气四种可见操作及键鼠映射。实现按页绘制的选区轮廓、活动框坐标、去重计数和变更前提示。把一次拖动归为一个手势，Esc、失焦、重叠补选与飞行互斥。提供多选可用工具表和预览交互，禁用不支持的操作并解释原因。

**必须验证**　内置石门 Z=0，先选 X=−4…2、Y=70…71 仅非空气得 12 格。追加 X=3、4 的 Y=70 两格，重复加一次仍为 14 格，扣掉中心金块剩 13 格。孔内保护不报错，选中一格被保护则整笔拒绝。逆序、跨负页、超限和撤销都要测。

**交付**　`pnpm exec vitest run packages/client/src/multi-selection`、`node --test tools/multi-selection/multi-selection.test.mjs`。补可复现的交互或快照检查，不能只检查组件源码字符串。 按约定跑 `pnpm check` 和适用的平台回归，列出调用点、已测输入、失败、未测部分及下一步。未接线的部分注明仍用固定输入。仅正常推送自己的分支。
