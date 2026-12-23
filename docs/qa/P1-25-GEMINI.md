# P1-25 · Gemini 整图只读导入、地图总览与分区预算验收说明

- 基线 `origin/main`：`f2671fce92a8ab85b2dd706e842580733202639d`
- 分支：`feature/p1-25-world-browser`

## 1. 模块与调用入口

- 核心：[packages/client/src/world-browser/index.ts](../../packages/client/src/world-browser/index.ts)
- 桌面组件：[apps/desktop/src/world-browser/index.ts](../../apps/desktop/src/world-browser/index.ts)
- 只读验证与基准工具：[tools/world-browser/cli.mjs](../../tools/world-browser/cli.mjs)

## 2. 必验结果

- 精确验证 `X/Z = -1`（`r.-1.-1.mca`）、`0`（`r.0.0.mca`）、`511`（`r.0.0.mca`）、`512`（`r.1.1.mca`）定位及二/三维坐标往返。
- 明确区分 `loaded`、`ungenerated`、`corrupted`（附诊断码）。
- `switchSource` / `cancelPending` 递增代次并丢弃过期响应（`stale_generation`）。
- 自制 Java `.mca` 世界只读回读前后 SHA-256 零变化；相同缓存预算（48 页）下完成 **1024²** 与 **4096²** 基准对比。

## 3. 尚未验证项

- 真实超大型世界目录、Rust 分区索引与桌面主入口接线、Windows WebView2 E2E 交由 Codex。
