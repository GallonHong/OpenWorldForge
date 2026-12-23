# P1-21 · Gemini 多选、补选与带孔编辑验收说明

- 基线 `origin/main`：`f2671fce92a8ab85b2dd706e842580733202639d`
- 分支：`feature/p1-21-multi-selection`
- 契约：[P1-21](../../.agents/contracts/P1-21.md) · [P1-21-28](../../.agents/contracts/P1-21-28.md)

## 1. 模块与调用入口（供 Codex 接线）

| 层级 | 入口路径 | 公开接口 |
| --- | --- | --- |
| 客户端核心 | [packages/client/src/multi-selection/index.ts](../../packages/client/src/multi-selection/index.ts) | `createStoneGateVoxels`、`MultiSelectionSession`、`MULTI_SELECTION_KEYMAP`、`listToolsForSelection`、`normalizeBox`、`splitPage` |
| 桌面独立组件 | [apps/desktop/src/multi-selection/index.ts](../../apps/desktop/src/multi-selection/index.ts) | `MultiSelectionPanel`、`SelectionOutlineLegend` |
| 离线校验工具 | [tools/multi-selection/cli.mjs](../../tools/multi-selection/cli.mjs) | `verify` / `demo` |

## 2. 石门 S01 必验记录

- 内置石门样本逐格对齐 `crates/session/src/voxels.rs::demo()`。
- `Z=0` 先选 `X=-4..2, Y=70..71` 仅非空气：精确得 **12** 格（跨越负页 `(-1,4,0)` 与零页 `(0,4,0)`）。
- 追加 `X=3..4, Y=70`：得 **14** 格；重复追加仍为 **14** 格（去重）。
- 扣除 `[0,70,0]` 金块：剩 **13** 格，`hasHoles = true`，单框工具（线性阵列/镜像）自动禁用并解释原因。
- 孔内保护 `[0,70,0]` 校验通过；选中格保护 `[1,70,0]` 整笔拒绝（`zeroWrite: true`，返回冲突坐标 `[[1,70,0]]`）。
- 逆序角点规范化、跨负页 4 页掩码、超 65,536 格预算拒绝、Esc/失焦取消临时拖动、飞行模式互斥、撤销 `14 → 14 → 12 → 0` 与重做均通过。

## 3. 尚未验证项

- 仍使用固定石门体素样本；Rust 按页集合运算核心、主入口 `apps/desktop/src/main.tsx` 接线、Windows WebView2 E2E 与真实视口轮廓渲染交由 Codex。

## 4. 第 2 版返工 · 三平面轴对称孔洞与非满外包盒工具禁用

- 复现前现象（`8babc49`）：XY/XZ/YZ 三个 3×3 平面扣去中心格（8 格），仅 XY 返回 `hasHoles=true`，XZ 与 YZ 返回 `hasHoles=false` 且误允许单框 `mirror`/`array`。
- 修复内容：
  - `SelectionSnapshot` 新增 `isFullBox`（O(1) `BigInt` 体积判断）。
  - 重写 `checkConnectedAndHoles`：先按 6-邻域拆分连通分量，再在每个有界分量内（`volume <= 262,144`）沿所有非退化活动轴执行对称夹层缺口检测与 padded 外部空隙 BFS，XY/XZ/YZ 行为完全一致；稀疏远距选区绝不遍历无界空隙。
  - `listToolsForSelection` 在 `!isFullBox || isDiscontinuous || hasHoles || totalCells === 0` 时一律禁用 `array`/`mirror`。
- 新增回归：XY/XZ/YZ 三平面（含反向角点）、缺角、L 形、跨负页环与 `[0,64,0]`/`[1000000,64,1000000]` 稀疏远距样本。
