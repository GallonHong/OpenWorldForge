# P1-24 · Gemini · 自由建造、连续笔划与结构副本

从最新 origin/main 读 [当前轮次](../ACTIVE.md)、[协作约定](../WORKFLOW.md)、[交付约定](../contracts/P1-21-28.md) 和[本轮样本](../contracts/P1-24.md)。分支 `feature/p1-24-free-build`，报告 `.agents/reports/gemini/P1-24.md`。基线用检查器返回的主线 SHA，已有分支从最新提交续做。

## 第 2 版 · 稀疏拖动与基岩副本

从原分支继续，确认包含 `a429893`，先看 [Windows 补测及验收边界](../../docs/qa/P1-18-28-WINDOWS-REVIEW.md)。保留前版测试和交付记录，报告头只写一次 `Revision: 2` 和当前状态。先复现，再补测试与修复。沿用原文件范围，不接管 Rust、调度和其他人的入口。

仅向 FreeBuildSession 输入 [−2,64,0] 和 [2,64,0]，返回 2 格。现有测试预先输入了中间格。5×4×5 小屋的基岩主层索引 45 为 −1。调色板有两个不属于当前基岩快照的 Java 名称，楼梯的 upside_down_bit 还被编码为 Int32。

补只有首尾命中的连续笔划样本与中间格保护拒绝。界面须明确预览与宿主确认的差别。复用现有平台映射核对基岩名称、类型、方向和显式空气。用独立读取断言核对原始 NBT，不能只靠同一套写入、反解函数自证正确。详细数值见复核报告。

**目标**　从首块搭到小屋，保存重开，再把小屋独立放入第二个工程。 对照 [PRD 007](../../docs/prd/007-projects-and-building.md) F05–F06。

**负责范围**　`packages/client/src/free-build/`、`apps/desktop/src/free-build/`、`tools/free-build/` 及目录内测试。提供独立导出入口、显式 props 和回调、演示样本及调用文档。复用 packages/ui，世界写入只交给会话。 可写本角色报告和 `docs/qa/P1-24-GEMINI.md`。Codex 拥有 Rust、共享入口与正式 IPC。

**实施与复用**　实现视口手势状态机、半透明候选网格、九槽快捷栏、吸管、绕 Y 轴旋转和结构输出预检界面。用固定选材和命中事件演示按住拖动、Shift 擦除、中键取样与平移、右键飞行、相机机位冲突、取消与中文输入法。补小屋样本、输出差异查看器和 Java / 基岩分项检查清单。

**必须验证**　从 X=−2 快拖至 2，重复采样只改 5 格，一次撤销。中间保护、失焦与取消均零改动。带楼梯、玻璃窗和中空门洞的小屋分别以 .schem 与 .mcstructure 导出、回读、异工程再放置。两份 .schem 不算两平台。

**交付**　`pnpm exec vitest run packages/client/src/free-build`、`node --test tools/free-build/free-build.test.mjs`。补可复现的交互或快照检查，不能只检查组件源码字符串。 按约定跑 `pnpm check` 和适用的平台回归，列出调用点、已测输入、失败、未测部分及下一步。未接线的部分注明仍用固定输入。仅正常推送自己的分支。
