Revision: 1
Status: READY_FOR_REVIEW

# P1-16 · Gemini 开发报告（智能方块化与素材交付）

## 基线与分支

- 远端主线基线：`2f4defbd17a31235678efdb8ee7ee17674446157`（已普通合并 `origin/main` 以接入已验收的 P1-15 `tools/building/planner.mjs`）
- 功能分支：`feature/p1-16-voxel-import`
- 并行边界：仅改动 `packages/client/src/voxel-import/`、`tools/voxel-import/`、`docs/qa/P1-16-VOXEL.md` 与本报告。未修改 `apps/desktop/`、`crates/`、`packages/client/src/index.ts`、`package.json`、`pnpm-lock.yaml` 或调度文件。

## 复用核查

- 直接调用：`packages/client/src/archivox/`（`createSchematic`、`encodeSchematic`、`decodeSchematic`）、素材库接口测试（`AssetLibraryStore` + `MemoryLibraryBackend`）、以及 P1-15 `tools/building/planner.mjs`（`validateBuildingCandidate`、`BUILDING_CONTRACT_SCHEMA`）。
- 源码对照：`louis-e/arnis` `00ca325c` `src/models_3d/voxelize.rs`（`#FF00FF` 玻璃哨兵约定）、`packages/client/src/library/thumbnails.ts`（方块色系对照）、`tools/terrain/river-valley.mjs`（Node 24 `registerHooks` 加载方式）。

## 已完成里程碑

1. **`packages/client/src/voxel-import/`（纯 TypeScript，零新增依赖）**：
   - `png.ts`：新增跨运行时零依赖 8-bit PNG 编解码器（支持类型 0/2/3/4/6 与 5 种 scanline 滤波），基于标准 `DecompressionStream('deflate')`，在解压前强校验 `maxTextureBytes` / `maxTexturePixels`。
   - `parsers.ts`、`voxelize.ts`、`convert.ts`、`types.ts`、`fixtures.ts`：新增 GLB `TEXCOORD_0` 与内嵌 PNG 贴图（`bufferView` / `data:` URI）解析与重心坐标 UV 采样；非 PNG 格式安全降级并记录 `unsupported_image_mime`；依然严格拒绝所有外部 URI 与路径穿越；补充 `createTexturedFixtureGlb()`、`createOversizedTextureGlb()`。
   - `palette.ts`：25 种原版方块 CIELAB `ΔE76` 量化、3 种离线风格预设、受限调色板、低置信格定位与基岩损失说明。
2. **`tools/voxel-import/`（Node 24 离线 CLI 与 P1-15 联调）**：
   - `building-rework.mjs`：读取 P1-16 `lowConfidenceCells` 并过滤保护区（如 `Y=64`），构造受限 P1-15 v1 候选并通过 `tools/building/planner.mjs` 的 `validateBuildingCandidate` 校验。
   - `cli.mjs`：新增 `rework-plan` 子命令（只读，拒绝覆盖已有文件）。
   - `voxel-import.test.mjs`：覆盖中文/空格路径转换与防覆盖、OBJ 确定性、`rework-plan` 联调与稀疏/密集基准（稀疏 `porch` 22/30 格 `10.84ms`/`8,828B`，密集 `12×12×12` 1728/1728 格 `18.95ms`/`32,006B`）。
3. **文档**：更新 `docs/qa/P1-16-VOXEL.md`。

## 本次验证与结果

- `./node_modules/.bin/vitest run packages/client/src/voxel-import/voxel-import.test.ts`：7/7 通过。
- `node --test tools/voxel-import/voxel-import.test.mjs`：4/4 通过。
- `pnpm check`（Prettier、`tsc --noEmit`、Vitest 全套、`build:web`、`cargo fmt`、`clippy`、`cargo test --workspace --locked`）：以本次推送前执行为准（见下方记录）。
- `git diff --check`：通过。

## 尚未验证的内容

- 大型真实第三方扫描 GLB 与 JPEG 内嵌贴图解码（当前非 PNG 格式仅安全降级并警告）。
- Windows WebView2 构建/桌面端测试（`pnpm build`、`pnpm test:desktop`、`pnpm test:e2e`）、与地形山脊移动的联调及真实 Minecraft 客户端实测（交由 Windows 端 Codex 执行）。
