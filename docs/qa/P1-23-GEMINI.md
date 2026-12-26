# P1-23 · Gemini 新建工程、空场景与工作平面验收说明

- 基线 `origin/main`：`f2671fce92a8ab85b2dd706e842580733202639d`
- 分支：`feature/p1-23-project-templates`

## 1. 模块与调用入口

- 核心：[packages/client/src/project-templates/index.ts](../../packages/client/src/project-templates/index.ts)
- 桌面组件：[apps/desktop/src/project-templates/index.ts](../../apps/desktop/src/project-templates/index.ts)
- 离线校验：[tools/project-templates/cli.mjs](../../tools/project-templates/cli.mjs)

## 2. 必验结果

- 预设 3 套模板：`blank_world`、`superflat`、`building_workbench`。
- `32×16×32`，最小角 `[-16,60,-16]`，最大角 `[15,75,15]`，工作平面 `Y=64`。
- 空工程保存重开（辅助网格标记 `ephemeral: true` 不入档）→ 放置首格 `[15,75,15]` → 删除最后一格再重开仍保留可写边界。
- 界外一格（`[16,64,0]`、`[-17,64,0]`、`[0,76,0]`）、平行射线（`parallel_ray`）与同名工程均拒绝；已有表面优先于工作平面；旧工程（缺 `templateId`）重开兼容。

## 3. 尚未验证项

- 主入口接线、Rust 全空工程持久化、Windows WebView2 E2E 与真实视口网格渲染交由 Codex。

## 4. 第 2 版返工 · `i32` 边界与安全整数校验

- 复现前现象（`86b0405`）：`origin=[2147483647,60,-16]`、`size=[32,16,32]`、`planeY=64` 时 `validateProjectCreate` 返回 `ok: true` 且 `max.X=2147483678` 超出 `i32`。
- 修复内容：使用 `BigInt` 与 `Number.isSafeInteger` 在创建网格或返回 bounds 前校验 `origin`、`size`、含端点 `max`、`planeY`、体积与页数；越界时返回具体字段原因且 `writableBounds: null`。
- 新增回归：原复现越界、恰好命中 `I32_MAX`/`I32_MIN`、越界 1 格、负页、不安全整数与创建失败保留旧工程。
