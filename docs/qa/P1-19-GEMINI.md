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

## 4. 第 2 版返工 · 核实塔桥来源证据

- 基线：`feature/p1-19-bridge-inspector` @ `926e406f7fa82e965f155a102459a172e371d2cc`
- 依据：`origin/main:.agents/tasks/P1-19-gemini.md`（Revision 2）与 `docs/qa/P1-17-20-PREINTEGRATION.md`
- 关键改动：
  1. `tools/bridge-inspector/arnis-compare.mjs`：
     - 严格按 `tools/arnis/upstream.mjs` 签名调用 `assessTowerBridge({ use3d, hasModel122, placementLog, verifiedComponents })`，彻底移除先前的错误字段及硬编码 `hasPiers: true`、`hasSuspensionCables: true`。
     - 分别为 Java（预期 `arnis_building_entry`）与 Bedrock 3DMR 122（预期 `3dmr_122`）输出 `assessment`、`attribution`（区分 `missing_log`、`skipped_no_3d`、`unverified_source`、`source_mismatch`、`matched`）与 `unverifiedComponents`；来源不匹配时 `effectiveLandmarkRestored` 强制为 `false`。
     - 明确区分 `inputKind: 'synthetic_fixture' | 'measured_world'`，任何情况都不因方块/固体数量或固定 `true` 宣布走廊可通行（始终保持 `unknown_requires_client_walkthrough`）。
     - 新增异步只读入口 `compareTowerBridgeTargets`，复用 `tools/arnis/verify.mjs` 的 `verifyOutputTarget`（同时兼容 Java 返回的 `collectedBlocks` 与基岩返回的 `blocks`）。
  2. `tools/bridge-inspector/cli.mjs`：
     - 保留 `audit-fixtures` / `demo`（标明 `synthetic_fixture`），新增 `audit-worlds` 子命令及 `--java-dir`、`--bedrock-mcworld`、`--java-log`、`--bedrock-log`、`--java-use3d`、`--bedrock-use3d` 可选参数（严格只读）。
  3. `tools/bridge-inspector/bridge-inspector.test.mjs`：
     - 使用自制合成 Java `.mca` 世界目录与 Bedrock `.mcworld` 归档覆盖：缺日志、两种真实来源日志格式、错误归属、部分已验证构件、端到端只读回读（校验源字节 SHA-256 零变化）及 CLI 错误参数拒绝。
- 尚未验证项：真实塔桥存档（Java 目录与基岩 3DMR 122 归档）及桌面/客户端步行实测仍由 Windows 侧 Codex 复测。

## 5. 第 3 版返工 · 兼容 `tools/arnis/runner.mjs` 成功 JSON 日志

- 基线：`feature/p1-19-bridge-inspector` @ `987421d`
- 依据：`origin/main:docs/qa/P1-18-28-WINDOWS-REVIEW.md`（P1-19 第 3 版）
- 复现前现象：直接传入 `runner.mjs` 生成的完整 JSON 日志（`process.stdout` 含转义换行）时，Java 与 Bedrock 均返回 `unverified_source`。
- 关键改动：
  1. `tools/bridge-inspector/arnis-compare.mjs`：保留纯文本与合成夹具路径，新增 `parseRunnerJsonLog`，去除 UTF-8 BOM 并统一 CRLF，仅从成功完成的 runner JSON（`ok === true && stage === 'completed' && process.code === 0 && !timedOut && !cancelled`）的 `process.stdout` 提取放置证据；核对平台一致性与可用摘要（Java `outputDigest`、基岩 `fileSha256`，基岩同文件 SHA-256 跨版本 `outputDigest` 变化不误拒）；拒绝任意 JSON 字段猜测来源。来源匹配后仍保持构件 `unverified` 与 `walkwayInteriorStatus: 'unknown_requires_client_walkthrough'`。
  2. `tools/bridge-inspector/bridge-inspector.test.mjs`：新增 BOM/CRLF runner JSON 正反例（正常匹配、跨版本基岩 SHA-256 兼容、平台互换/矛盾、未完成/超时、伪造 `landmarkReport`、摘要失配）。
- 尚未验证项：Windows 本地真实塔桥存档复测、桌面主入口接线与客户端步行实测。
