# P1-27 · Gemini 仓库智能放置、地基与入口接路验收说明

- 基线 `origin/main`：`f2671fce92a8ab85b2dd706e842580733202639d`
- 分支：`feature/p1-27-placement-review`

## 1. 模块与调用入口

- 核心：[packages/client/src/placement-review/index.ts](../../packages/client/src/placement-review/index.ts)
- 桌面组件：[apps/desktop/src/placement-review/index.ts](../../apps/desktop/src/placement-review/index.ts)
- 离线校验：[tools/placement-review/cli.mjs](../../tools/placement-review/cli.mjs)

## 2. 必验结果

- 四类回放样本：单入口、缺入口、双入口、手工门廊与水面/深层基岩冲突。
- 首选路径受阻时自动切换可行次选方案（最多 3 方案），不修改母版、深层（`y < 61`）、水面或手工门廊格。
- 四类失败码精确返回：`missing_entrance_marker`、`all_entrances_blocked`、`stale_request`、`search_budget_exceeded`。
- 确认后支持保存重开与一次撤销还原。

## 3. 尚未验证项

- Rust 寻路/地基事务核心、主入口接线与 Windows WebView2 E2E 交由 Codex。
