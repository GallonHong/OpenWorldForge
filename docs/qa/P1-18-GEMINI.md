# P1-18 · Gemini 世界风格、道路样条与横断面验收说明

- 基线 `origin/main`：`15994399f827709bed02bb39617f8b3516c66056`
- 分支：`feature/p1-18-road-styles`
- 契约：[P1-18](../../.agents/contracts/P1-18.md)、[SMART-BRIDGE](../../.agents/contracts/SMART-BRIDGE.md)、[smart-bridge.example.json](../../contracts/smart-bridge.example.json)

## 1. 模块与调用入口（供 Codex 统一接线）

| 层级 | 入口路径 | 职责与公开接口 |
| --- | --- | --- |
| 客户端核心 | [packages/client/src/road-styles/index.ts](../../packages/client/src/road-styles/index.ts) | `STYLE_PRESETS`（维多利亚港区 / 现代 / 蒸汽朋克）、`resolveRoadStyleFields`、`RoadStyleSession`、`planBridgeCrossSection`、`ROAD_SCENARIOS`、`buildInheritanceRows`、`buildCrossSectionSegments` |
| 桌面独立组件 | [apps/desktop/src/road-styles/index.ts](../../apps/desktop/src/road-styles/index.ts) | `RoadStyleWorkbench`、`CrossSectionPreview`、`StyleInheritancePanel`、`createRoadStyleDemo` |
| 离线校验工具 | [tools/road-styles/cli.mjs](../../tools/road-styles/cli.mjs) | `verify` / `demo`（复用 `contracts/smart-bridge.example.json` 与 `tools/arnis/upstream.mjs`） |

## 2. S03 / S04 道路部分验收记录

- **S03**：将港区石砖路预览切换到现代预设后，路面从 `road` 层继承 `minecraft:gray_concrete`；煤气灯维持 `locked`（`minecraft:lantern[hanging=false]`）；实例标线维持显式 `none`（阻断下层继承）；取消预览修订号保持 `0` 且源预设未被污染；支持恢复默认继承与撤销/重做。
- **S04（道路横断面）**：标准 `2+9+2` 进入净宽 `11` 格桥洞收敛为 `2+7+2`，中心线偏移 `0`，桥面覆盖 `187` 格 / `4` 个 16 格页；北端引道缩短至 `4` 格时整笔拒绝（`zeroWrite: true`）并定位受阻端 `north`（差额 `4`）。
- **扩展边界**：覆盖非对称人行道（`1+9+3`）、镜像互换（`3+9+1`）、两端风格冲突（`transition` / `follow_north` / `follow_south`）及材料缺失诊断（`sidewalk`、`parapet`）。

## 3. 复核命令与结果

```sh
./node_modules/.bin/vitest run packages/client/src/road-styles/road-styles.test.ts
node --test tools/road-styles/road-styles.test.mjs
node tools/road-styles/cli.mjs verify
pnpm check
```

## 4. 尚未验证项

- 与 Codex Rust 道路核心（`crates/world/src/roads.rs`）、桌面主入口（`apps/desktop/src/main.tsx`）与 IPC 的统一接线。
- Windows WebView2 构建/桌面 E2E 与真实 Minecraft 客户端实机加载。
