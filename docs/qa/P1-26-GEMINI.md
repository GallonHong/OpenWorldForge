# P1-26 · Gemini 地形事实、适宜性热图与规则评分验收说明

- 基线 `origin/main`：`f2671fce92a8ab85b2dd706e842580733202639d`
- 分支：`feature/p1-26-suitability`

## 1. 模块与调用入口

- 核心：[packages/client/src/suitability/index.ts](../../packages/client/src/suitability/index.ts)
- 桌面组件：[apps/desktop/src/suitability/index.ts](../../apps/desktop/src/suitability/index.ts)
- 离线校验：[tools/suitability/cli.mjs](../../tools/suitability/cli.mjs)

## 2. 必验结果

- 种子 `1898` 小河湾事实切片（负页、缺列 `null` 不造假 0 高度、移山门廊 `[-17,64,-1]` 保护标记、只读无写权限）。
- 候选 `A=(4,0)`、`B=(2,6)`、`C=(1,0, protected)`：
  - `3D+2F`：`A=12`, `B=18` → 首选 **A**，排除 C；
  - `8D+2F`：`A=32`, `B=28` → 首选 **B**，排除 C；
  - `6D+2F`：`A=24`, `B=24` → 平分取 **A**，排除 C。
- 乱序输入顺序不变，负值/NaN/Infinity/刷高权重均被拒绝。

## 3. 尚未验证项

- 正式生产评分器由 Rust 维护单一实现；主入口接线与 Windows WebView2 热图渲染交由 Codex。

## 4. 第 2 版返工 · 非法空间事实拒绝参与评分

- 复现前现象（`77ceb75`）：将候选 A 的 `distanceToRoad` 改为 `-5`，仓库预设仍返回 `ok: true` 且 A 得 `-15` 分优先入选。
- 修复内容：`evaluateSuitability` 在评分前校验每个候选的 `anchor`（`i32` 安全整数）、`distanceToRoad`（`0..65,536` 有限数）、`earthworkCells`（`0..1,048,576` 有限数）与代价结果；非法候选移入 `excluded`（`excludeCode: 'invalid_spatial_fact'`，`totalScore: null`，带字段/值/坐标原因），绝不进入推荐榜。
- 新增回归：负 `distanceToRoad`、负 `earthworkCells`、`NaN`/`Infinity`/`null` 与越界 `anchor` 坐标。
