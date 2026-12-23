# P1-22 · Gemini 离线方块库、状态与选材验收说明

- 基线 `origin/main`：`f2671fce92a8ab85b2dd706e842580733202639d`
- 分支：`feature/p1-22-block-catalog`
- 数据来源：运行时读取 `crates/session/src/editing/bridge_data.json`（未分发游戏贴图或语言文件，未静态打进前端 bundle）

## 1. 模块与调用入口

- 核心：[packages/client/src/block-catalog/index.ts](../../packages/client/src/block-catalog/index.ts)
- 桌面组件：[apps/desktop/src/block-catalog/index.ts](../../apps/desktop/src/block-catalog/index.ts)
- 离线校验：[tools/block-catalog/cli.mjs](../../tools/block-catalog/cli.mjs)

## 2. 必验结果

- Java 唯一 ID：**1,003**，总状态：**24,135**（区分目录数与可写数及 `lossy_group` / `unmapped_target` / `entity_restricted` 原因）。
- 基岩不同标识：**696**，总状态：**8,169**。
- 离线搜索命中：云杉木板（`spruce_planks`）、深板岩砖（`deepslate_bricks`）、蓝色羊毛（`blue_wool`）。
- `oak_stairs` 朝向聚合为 **1** 张卡；非法属性 `facing=up` 被明确拒绝。
- 缺图回退与切换资源包不改变 `id + sorted properties` 身份；九槽与收藏支持按工程序列化重开还原。

## 3. 尚未验证项

- 主入口 `apps/desktop/src/main.tsx` 接线、Rust 状态资格校验联调、真实资源包缩略图渲染与 Windows WebView2 E2E 交由 Codex。

## 4. 第 2 版返工 · 版本、目标格式、跨平台能力与属性类型校验

- 复现前现象（`3a5bd10`）：对 Java `minecraft:stone`、`properties: {}`、`version: 'unknown'`、`targetFormat: 'mcstructure'` 仍返回 `ok: true` 且含 `'export'`。
- 修复内容：
  - 区分 `'sample'` / `'place'` / `'fill'` / `'replace'` / `'export'` 操作权限；新增 `'unsupported_version'`、`'unsupported_target_format'`、`'cross_platform_unverified'`、`'state_type_mismatch'` 原因码。
  - 校验源平台支持版本集合（从 `bridge_data.json` 读取 `bedrockVersion`）、属性期望值类型（Java 字符串 vs 基岩布尔/整型）与目标格式。
  - 跨平台导出默认拒绝并标记 `'cross_platform_unverified'`，仅在可靠映射且显式传入 `allowCrossPlatformExport: true` 时提示可用并注明最终校验归 Rust。
- 新增回归：未知版本、同版导出、跨平台默认拒绝与显式授权、同名异平台属性差异及状态值类型不匹配。
