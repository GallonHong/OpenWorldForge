# P1-23 · Gemini · 新建工程、空场景与工作平面

从最新 origin/main 读 [当前轮次](../ACTIVE.md)、[协作约定](../WORKFLOW.md)、[交付约定](../contracts/P1-21-28.md) 和[本轮样本](../contracts/P1-23.md)。分支 `feature/p1-23-project-templates`，报告 `.agents/reports/gemini/P1-23.md`。基线用检查器返回的主线 SHA，已有分支从最新提交续做。

## 第 2 版 · 工程边界整数溢出

从原分支继续，确认包含 `86b0405`，先看 [Windows 补测及验收边界](../../docs/qa/P1-18-28-WINDOWS-REVIEW.md)。保留前版测试和交付记录，报告头只写一次 `Revision: 2` 和当前状态。先复现，再补测试与修复。沿用原文件范围，不接管 Rust、调度和其他人的入口。

blank_world，Java 1.20.1，原点 [2147483647,60,−16]、尺寸 [32,16,32]、平面 Y=64。validateProjectCreate 返回 ok=true，最大 X 为 2147483678，超出会话 i32 坐标。

在生成网格或创建场景前验证原点、含端点最大角、平面高度、体积和页数。拒绝超出 i32 的坐标和不安全整数，返回字段原因。补最大值恰好合法、最小值、负页、超出一格与取消保留旧工程。

**目标**　不用石门示例和外部存档即可创建工程，空场景也能准确定位第一格。 对照 [PRD 007](../../docs/prd/007-projects-and-building.md) F04。

**负责范围**　`packages/client/src/project-templates/`、`apps/desktop/src/project-templates/`、`tools/project-templates/` 及目录内测试。提供独立导出入口、显式 props 和回调、演示样本及调用文档。复用 packages/ui，世界写入只交给会话。 可写本角色报告和 `docs/qa/P1-23-GEMINI.md`。Codex 拥有 Rust、共享入口与正式 IPC。

**实施与复用**　交付启动页、新建工程窗口、最近工程列表、尺寸与原点校验、预算反馈、空白世界/超平坦/建筑工作台预设、工作平面网格和高度手柄。复用 packages/viewport/src/index.ts 的相机与射线约定，给出命中计算和边界预览的独立组件，中文路径、取消、重名与未保存提示可独立演示。

**必须验证**　32×16×32，最小角 [−16,60,−16]，平面 Y=64。先空工程保存重开，再放置及删除最后一格。测试边界最大角 [15,75,15]、界外一格、平行射线、已有表面优先、同名文件和旧工程重开。

**交付**　`pnpm exec vitest run packages/client/src/project-templates`、`node --test tools/project-templates/project-templates.test.mjs`。补可复现的交互或快照检查，不能只检查组件源码字符串。 按约定跑 `pnpm check` 和适用的平台回归，列出调用点、已测输入、失败、未测部分及下一步。未接线的部分注明仍用固定输入。仅正常推送自己的分支。
