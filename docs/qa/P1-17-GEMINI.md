# P1-17 · Gemini 智能资产、母版与实例验收说明

基线 `origin/main`：`2f4defbd17a31235678efdb8ee7ee17674446157`
分支：`feature/p1-17-asset-editor`

## 1. 模块与调用入口（供 Codex 统一接线）

| 层级 | 入口路径 | 职责与公开接口 |
| --- | --- | --- |
| 客户端核心 | [packages/client/src/asset-editor/index.ts](../../packages/client/src/asset-editor/index.ts) | `AssetEditorSession`、`annotatePartBox`、`suggestAutoParts`、`confirmPartAnnotation`、`rejectPartAnnotation`、`buildPartTree`、`buildHarborBridgeMaster`、`encodeHarborBridgeSchem` |
| 桌面界面组件 | [apps/desktop/src/asset-editor/index.ts](../../apps/desktop/src/asset-editor/index.ts) | `SmartAssetEditor`、`PartTreePanel`、`BoxAnnotationForm`、`InstanceInspector`、`createSmartBridgeEditorDemo` |
| 离线校验 CLI | [tools/asset-editor/cli.mjs](../../tools/asset-editor/cli.mjs) | `demo`、`verify-fixture`、`verify-upgrade` 子命令（Node 24 标准库） |

## 2. 复用与来源边界

- **Archivox 2.0.2（`d3df54cf`，Apache-2.0）**：直接复用 [scene.ts](../../packages/client/src/archivox/scene.ts) 的 `ScenePart`、`PartBox`、`Position`、`SceneBlock`，以及 [archivox/index.ts](../../packages/client/src/archivox/index.ts) 的 `createSchematic`、`encodeSchematic`、`decodeSchematic` 进行 `.schem` 读写，未另建蓝图编解码器。
- **本地素材库（P1-13）**：直接复用 [store.ts](../../packages/client/src/library/store.ts) 与 [types.ts](../../packages/client/src/library/types.ts) 的 `AssetLibraryStore`、`MemoryLibraryBackend`、精确版本引用与校验函数；普通非关联放置保持原行为，删除库记录后已放置实例仍保留确认快照用于重开与导出。
- **界面规范与公共组件**：全部复用 `@owf/ui`（`Panel`、`Foldout`、`Property`、`SearchField`、`ToolButton`、`VectorReadout`）及 `tokens.css` 变量。
- **真实对照与固定样本隔离**：自制固定小桥样本严格读取 [smart-bridge.example.json](../../contracts/smart-bridge.example.json)（`harbor-bridge` 11×13×17，桥面 `X=-5..5, Y=68, Z=-8..8` 共 187 格跨 4 个 16 格页）；真实伦敦塔桥元数据复用 [upstream.mjs](../../tools/arnis/upstream.mjs) 的 `TOWER_BRIDGE_SPEC`（Arnis `00ca325c`，Apache-2.0，Java 专用条目与基岩 3DMR 122 分开标明），仓库内不存放任何第三方模型文件或私人路径。

## 3. S01–S02 验收覆盖与可复现命令

```bash
# 1. 类型检查与前端/智能资产单元测试（S01, S02, 构件失联拒绝, 同名保护, 中文名称与循环树校验）
./node_modules/.bin/tsc --noEmit
./node_modules/.bin/vitest run packages/client/src/asset-editor

# 2. 全量 packages 单元测试与离线 CLI 验收
./node_modules/.bin/vitest run packages
node --test tools/asset-editor/asset-editor.test.mjs
node tools/asset-editor/cli.mjs demo
```

## 4. 尚未在本机验证的项目

- **Rust 会话与 IPC 接线**：`crates/world/src/instances.rs` 与桌面主窗口联动归 Codex 统一接线，且本机（Mac）未安装 `cargo`，Rust 检查与 Windows WebView2 桌面端回归由 GitHub Actions 与 Windows 集成阶段验证。
- **真实塔桥三维导出与客户端实机**：留待 P1-20 联调及 Windows/游戏客户端实测，不在本轮虚构结果。
