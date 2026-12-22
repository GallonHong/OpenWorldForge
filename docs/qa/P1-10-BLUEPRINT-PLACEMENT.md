# P1-10 · 蓝图素材导入与放置交付报告

- 分支：`feature/p1-10-blueprint-placement`
- 基线：`origin/integration/p1-blueprints`（已核实包含 `4f0836cc42f78f04e36744b65e6bceb4a9c31acc`）
- 上游参考：[ariamather/Archivox `d3df54cf`](https://github.com/ariamather/Archivox/tree/d3df54cf229ef47166b48de3a71d542ad08c44e6)（仅离线对照 `state-rotation.ts`，Rust 运行时不启动 Node，未引入上游资源或映射表）

## 1. 阶段提交记录

| 阶段 | 提交哈希 | 内容 |
| --- | --- | --- |
| 阶段 A（P1-STATE-01） | `208f21d` | 扩展 `crates/world/src/tools/transform.rs`（原版 4 种铁轨白名单、Java 文本 `rotation="0".."15"`、`horizontal_facing`/`horizontal_axis`、原版 `orientation`、双箱 `type=left/right`）；新增 `crates/world/tests/state_transform.rs`（含 10,000 组群不变性）、`crates/world/examples/state_transform_cli.rs`、`tools/archivox-state/compare.mjs`、`docs/qa/P1-STATE-01.md` |
| 阶段 B（Rust 会话 + Tauri） | `9a1c65f` | 新增 `crates/session/src/editing/asset.rs`（不可变会话素材缓存、4 格式解析、跨平台拒绝、`PlacementStats`、过期素材校验、独立 `Step::Patch` 提交）；接线 `crates/session/src/editing.rs`、`tools.rs`、`apps/desktop/src-tauri/src/main.rs`（`import_asset` / `remove_asset` / `clear_assets`） |
| 阶段 C（客户端 + 桌面 UI） | `63fb279` | 新增 `packages/client/src/assets.ts`、`assets.test.ts`、`apps/desktop/src/AssetPanel.tsx`；扩展 `packages/client/src/voxels.ts`、`index.ts`、`apps/desktop/src/main.tsx`、`edit.css` |
| 阶段 D（文档 + 回归验证） | 见 `git log` | 更新 `docs/EDITING.md` 并完成本报告 |

## 2. 复用调用链

- Java 格式导入：复用 `packages/client/src/blueprints.ts` 的 `schematicInput`（底层调用已有 `archivox/` Sponge 与 `archivox/extra/` `.nbt`/`.litematic`）→ `OWS1` 二进制帧 → `crates/session/src/editing/schematic.rs` 的 `unpack`。
- 基岩格式导入：直接调用 `owf_formats::structure::BedrockStructure::from_bytes`（保留 `-1` 未指定孔洞与显式空气差异，跳过并报告方块实体、附加层/含水格和无法无损转换的属性）。
- 放置规划与提交：复用 `owf_world::tools::{Clipboard, Transform, PasteOptions, transform_block_state}` → `Editor::plan_place` 计算 `PlacementStats` 并调用 `Clipboard::paste` → `Step::Patch` 进入统一历史栈与保护区校验。
- 视口渲染：继续复用既有页级体素网格与透明/异形模型管线，提交前候选即真实方块网格。

## 3. 验证结果

- 环境：macOS 26.6（arm64，Apple M2 Max），Node `v24.18.0`，pnpm `11.24.0`，`rustc 1.100.1`。
- 阶段 A 上游差分对照（`node tools/archivox-state/compare.mjs --upstream ../owf-archivox-ref`）：**10,000 组**，`5,864` 完全一致、`514` 上游拒绝/OWF 保留告警、`245` 有意模组铁轨白名单策略差异、`3,377` OWF 独有 `mirror=z`、**`0` 非预期差异**。
- 阶段 B：`cargo clippy --locked --workspace --all-targets -- -D warnings` 通过（含 Tauri 桌面壳），`cargo test --locked -p owf-session` **21 passed, 0 failed**。
- 阶段 C：`pnpm typecheck` 通过，`pnpm exec vitest run packages` **19 test files, 65 tests passed**。
- 阶段 D 全量检查（`pnpm check`、`pnpm test:e2e`、`pnpm build`）结果见最终交接回复。

## 4. 已知限制与待 Codex 最终复核事项

1. **未做实机验证**：未在 Minecraft Java / Bedrock 客户端加载导出结果，未在 Windows MSVC 环境运行 `pnpm test:desktop`（Mac 上的本地构建不能替代 Windows 桌面测试）。
2. **仅限同平台放置**：Java 素材只能放入 Java/示例场景，基岩 `.mcstructure` 只能放入基岩场景；跨平台无可靠映射时明确拒绝。
3. **素材内实体/附加层**：导入为放置素材时跳过并记录首个局部坐标警告，不静默删数据也不复制容器/实体 NBT。
4. **后续体验可增强项**：
   - 目前通过 `EditStatus.assets` + `PlacementStats` + 真实候选网格呈现放置结果；如需独立半透明“幽灵预览着色”与锚点三维十字标，可在 `packages/viewport/src/voxels.ts` 进一步叠加。
   - 如需将 `PlacementStats` 的冲突坐标也在 `Editor::run` 错误文本中直接拼出，可将 `editing.rs` 内部 `Result<T>` 扩展为结构化错误或 `String`。
   - 建议 Codex 最终复核：`contracts/voxel.schema.json` 是否需要同步补充 `assets` 与 `placement` 可选字段定义，以及 Windows GitHub Actions 上的 `pnpm test:desktop`。
