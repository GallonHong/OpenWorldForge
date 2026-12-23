# P1-25 · Gemini · 整图只读导入、地图总览与分区预算

从最新 origin/main 读 [当前轮次](../ACTIVE.md)、[协作约定](../WORKFLOW.md)、[交付约定](../contracts/P1-21-28.md) 和[本轮样本](../contracts/P1-25.md)。分支 `feature/p1-25-world-browser`，报告 `.agents/reports/gemini/P1-25.md`。基线用检查器返回的主线 SHA，已有分支从最新提交续做。

**目标**　从 Java 目录、基岩目录或 .mcworld 定位一栋建筑，按需查看真实区块。 对照 [PRD 008](../../docs/prd/008-world-import-and-editing.md) W01–W04。

**负责范围**　`packages/client/src/world-browser/`、`apps/desktop/src/world-browser/`、`tools/world-browser/` 及目录内测试。提供独立导出入口、显式 props 和回调、演示样本及调用文档。复用 packages/ui，世界写入只交给会话。 可写本角色报告和 `docs/qa/P1-25-GEMINI.md`。Codex 拥有 Rust、共享入口与正式 IPC。

**实施与复用**　交付授权目录选择、平台与版本诊断、二维瓦片总览、地图图例、坐标跳转、书签、加载队列、取消与缓存统计面板。实现只读瓦片请求协调与过期响应丢弃，支持二维和三维位置往返。复用 tools/arnis/verify.mjs、bedrock-db.mjs 建立小样本对照工具与大图基准报告，不在视口整包读取世界。

**必须验证**　按 W01–W04 构造自制主世界样本。X/Z=−1、0、511、512 定位准确。损坏记录与未生成区必须区分。切换后旧请求不得覆盖。以相同视野比较 1024² 和 4096² 格，记录首个可拾取画面、10 次往返延迟和缓存峰值。

**交付**　`pnpm exec vitest run packages/client/src/world-browser`、`node --test tools/world-browser/world-browser.test.mjs`。补可复现的交互或快照检查，不能只检查组件源码字符串。 按约定跑 `pnpm check` 和适用的平台回归，列出调用点、已测输入、失败、未测部分及下一步。未接线的部分注明仍用固定输入。仅正常推送自己的分支。
