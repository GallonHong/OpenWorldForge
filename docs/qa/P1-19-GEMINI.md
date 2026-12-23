# P1-19 · Gemini 自适应桥梁、接点与净空验收说明

- 基线 `origin/main`：`15994399f827709bed02bb39617f8b3516c66056`
- 分支：`feature/p1-19-bridge-inspector`
- 契约：[P1-19](../../.agents/contracts/P1-19.md)、[SMART-BRIDGE](../../.agents/contracts/SMART-BRIDGE.md)、[smart-bridge.example.json](../../contracts/smart-bridge.example.json)

## 1. 模块与调用入口（供 Codex 统一接线）

| 层级 | 入口路径 | 职责与公开接口 |
| --- | --- | --- |
| 客户端核心 | [packages/client/src/bridge-inspector/index.ts](../../packages/client/src/bridge-inspector/index.ts) | `mirrorBridgeSockets`、`evaluateBridgeSnap`、`inspectBridgeProfile`、`BridgeInspectorSession` |
| 桌面独立组件 | [apps/desktop/src/bridge-inspector/index.ts](../../apps/desktop/src/bridge-inspector/index.ts) | `BridgeInspectorWorkbench`、`SocketSnapPanel`、`CrossProfileInspector`、`CableRepairPreview` |
| Arnis 对比工具 | [tools/bridge-inspector/cli.mjs](../../tools/bridge-inspector/cli.mjs) | 直接复用 `tools/arnis/bridge-audit.mjs` 与 `upstream.mjs`，独立核验 Java 建筑条目与基岩 3DMR 122 |

## 2. S04–S06 验收要点

- **S04 / S05**：验证无候选、多个等价候选（禁止自动挑选）、高差超限、未知落脚面/水底、短引道、锁定塔座、净空不足（`< 7`）与严禁桥下填土；非对称镜像后左右人行道正确交换。
- **断索与廊顶区分**：定位主悬索断点、悬空吊杆及可取消修复预览，跳过保留/塔座体积；缺乏廊道内部证据时显式报告 `unknown`，不将廊顶误判为可通行。
- **S06**：预览绑定 `(projectRevision, assetVersion, roadRevision, terrainRevision)`；道路变更后旧预览返回 `stale_preview`；手工修改逐格报冲突；移位仅清理原实例归属格；撤销原子恢复方块与归属。

## 3. 尚未验证项

- Rust `crates/world/src/bridges.rs` 与桌面主入口接线、Windows WebView2 测试、以及真实 Minecraft Java / 基岩客户端内步行实测。
