# P1-22 · Gemini · 离线方块库、状态与选材

从最新 origin/main 读 [当前轮次](../ACTIVE.md)、[协作约定](../WORKFLOW.md)、[交付约定](../contracts/P1-21-28.md) 和[本轮样本](../contracts/P1-22.md)。分支 `feature/p1-22-block-catalog`，报告 `.agents/reports/gemini/P1-22.md`。基线用检查器返回的主线 SHA，已有分支从最新提交续做。

**目标**　替换固定材质列表，在同一面板完成搜索、取样、调状态和九槽收藏。 对照 [PRD 007](../../docs/prd/007-projects-and-building.md) F03。

**负责范围**　`packages/client/src/block-catalog/`、`apps/desktop/src/block-catalog/`、`tools/block-catalog/` 及目录内测试。提供独立导出入口、显式 props 和回调、演示样本及调用文档。复用 packages/ui，世界写入只交给会话。 可写本角色报告和 `docs/qa/P1-22-GEMINI.md`。Codex 拥有 Rust、共享入口与正式 IPC。

**实施与复用**　复用 tools/platform-bridge/generate-mapping.mjs 的既有结果、packages/client/src/resources 与素材库抽屉交互。构建离线中英文和 ID 索引、分类图标网格、按需缩略图、缺图回退、状态选择、最近使用、收藏及按工程记忆的九槽配置。给出按平台统计的唯一 ID、状态和受限原因清单。禁止分发游戏贴图与语言文件。

**必须验证**　现有映射快照 Java 1,003 个 ID，基岩 696 个不同标识、8,169 条状态，区分目录数量和可写数量。离线搜索云杉木板、深板岩砖和蓝色羊毛。楼梯朝向只占一张卡。重开、缺图、换资源包和错误状态均验证。

**交付**　`pnpm exec vitest run packages/client/src/block-catalog`、`node --test tools/block-catalog/block-catalog.test.mjs`。补可复现的交互或快照检查，不能只检查组件源码字符串。 按约定跑 `pnpm check` 和适用的平台回归，列出调用点、已测输入、失败、未测部分及下一步。未接线的部分注明仍用固定输入。仅正常推送自己的分支。
