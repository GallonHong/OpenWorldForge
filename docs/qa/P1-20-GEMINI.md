# P1-20 · Gemini 街区联动、跨分区更新与交付验收说明

- 基线 `origin/main`：`15994399f827709bed02bb39617f8b3516c66056`
- 分支：`feature/p1-20-district-scenarios`
- 契约：[P1-20](../../.agents/contracts/P1-20.md)、[SMART-BRIDGE](../../.agents/contracts/SMART-BRIDGE.md)、[smart-bridge.example.json](../../contracts/smart-bridge.example.json)

## 1. 模块与调用入口（供 Codex 统一接线）

| 层级 | 入口路径 | 职责与公开接口 |
| --- | --- | --- |
| 客户端核心 | [packages/client/src/district-scenarios/index.ts](../../packages/client/src/district-scenarios/index.ts) | `reconcileDistrictUpdates`、`DistrictScenarioSession`、`evaluateRiverbendSwitch`、`exportRiverbendDualReplicas` |
| 桌面独立组件 | [apps/desktop/src/district-scenarios/index.ts](../../apps/desktop/src/district-scenarios/index.ts) | `DistrictScenarioWorkbench`、`PartitionDiffPanel`、`ProvenanceManifestPanel` |
| 离线校验工具 | [tools/district-scenarios/cli.mjs](../../tools/district-scenarios/cli.mjs) | 复用 `tools/arnis/diff.mjs`、`upstream.mjs` 与 `tools/building/planner.mjs` |

## 2. S07–S08 验收记录

- **S07**：正序、逆序与整区一次性求值，以及手工、节点与固定 MCP 请求（通过 P1-15 `validateBuildingCandidate` 校验）均生成完全一致的规范摘要与 `227` 格差异；跨 `Z=0` 接缝同值重复写入去重 `11` 格，异值/归属冲突/超预算/过期修订整笔拒绝（零写入）；手工树 `[18,65,-18]`、商铺箱子库存、修改橱窗与锁定煤气灯保持原状。
- **S08**：使用 Archivox 导出独立的两版 `.schem` 副本（`riverbend-harbor-before.schem` / `riverbend-modern-after.schem`）并往返回读一致，原世界未被改动，拒绝覆盖已有导出目录；来源清单与真实客户端验收清单明确标为 `unverified_requires_client`。

## 3. 尚未验证项

- Rust `crates/world/src/district.rs` 与桌面主入口接线、Windows WebView2 测试、以及真实 Minecraft Java / 基岩客户端内实走验收。
