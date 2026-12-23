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

## 5. 第 2 版返工 · 统一引道断面（逐格对齐 Rust `Transition::fit / at`）

- 基线：`feature/p1-18-road-styles` @ `00716b4a1cd8f62e29fe9ae581c6c6e9f5fae2d7`
- 依据：`origin/main:.agents/tasks/P1-18-gemini.md`（Revision 2）与 `docs/qa/P1-17-20-PREINTEGRATION.md`
- 关键改动：
  1. `packages/client/src/road-styles/cross-section.ts` & `types.ts`：
     - 新增 `carriagewayAtDistance` 与 `CrossSectionErrorCode`（`invalid_profile` / `insufficient_width` / `half_block_shift` / `short_approach`）和 `effectiveRun`、`suggestedFix`。
     - 严格按 `crates/world/src/roads.rs`（`Transition::fit / at`）实现左右逐格对称收放：奇偶差无法整格居中时明确拒绝（`half_block_shift`、`centerlineShift = 0.5`、`zeroWrite = true`、`slices = []`）并给出修正宽度建议；无收窄时 `effectiveRun = 0` 直通放行；过渡段使用 `floor((steps * dist + floor(run / 2)) / run)`。
  2. `packages/client/src/road-styles/fixtures.ts`、`ui-viewmodel.ts`、`apps/desktop/src/road-styles/CrossSectionPreview.tsx`：
     - 新增 `opening_12_half_block_shift`、`opening_13_passthrough`、`long_approach_12` 固定样本；
     - 界面通过 `formatApproachSequence` 展示批准的离散过渡序列，拒绝时明确标示冲突端、错误码与修正建议；保持既有锁定与显式 `none` 逻辑不变。
  3. 逐格核对表（对比 `79143ee:crates/world/src/roads.rs`）：

| 测试输入 | 旧版界面草稿 | 第 2 版（现已与 Rust 一致） | Rust 核心 |
| --- | --- | --- | --- |
| 桥洞宽 11（`2+9+2`），北/南由近到远第 1–8 格 | `7,7,8,8,8,8,9,9` | `7,7,7,9,9,9,9,9` | `7,7,7,9,9,9,9,9` |
| 其余不变，桥洞宽 12 | 通过，偏移报 0 | 拒绝，`half_block_shift`，提示改为 11 或 13 | 拒绝，`HalfBlockShift` |
| 桥洞宽 13（短引道 2 格） | — | 通过，`effectiveRun=0`，全宽 9 直通 | 通过，`run=0` |
| 长引道 12 格（需要 8 格） | — | `7,7,7,9,9,9,9,9,9,9,9,9` | 同上 |
| 镜像非对称（`1+9+3`, 引道 10/8） | — | `3+9+1`，北 8 / 南 10 全段逐格一致 | 同上 |
| 多级收窄（`2+11+2` → 11，差 4） | — | `7,9,9,9,9,11,11,11` | 同上 |

- 尚未验证项：由 Codex 在集成主线后统一接线 `apps/desktop/src/main.tsx` 并执行 Windows WebView2 桌面端联验及真实 Minecraft 客户端验证。
