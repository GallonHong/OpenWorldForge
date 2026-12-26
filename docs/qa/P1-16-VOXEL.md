# P1-16 · GLB / OBJ 智能方块化与素材交付报告

- 分支：`feature/p1-16-voxel-import`
- 基线：`origin/main` `2f4defbd17a31235678efdb8ee7ee17674446157`（已合并主线 `P1-15` 以完成低置信返工联调）
- 契约：[P1-16 河湾地形与模型导入](../../.agents/contracts/P1-16.md)
- 边界：仅修改 `packages/client/src/voxel-import/`、`tools/voxel-import/`、`docs/qa/P1-16-VOXEL.md` 与 `.agents/reports/gemini/P1-16.md`。不依赖 Blender，未修改 `apps/desktop/`、`crates/`、`packages/client/src/index.ts`、`package.json` 或调度文件，未提交外部模型/截图/缓存。

## 1. 复用与许可矩阵

| 能力 | 来源 / 许可 | 处理方式 |
| --- | --- | --- |
| `.schem` 编码与往返回读 | 仓库内 `packages/client/src/archivox/`（Apache-2.0，Archivox `d3df54cf`） | **直接调用** `createSchematic`、`encodeSchematic`、`decodeSchematic` |
| 素材库交付入口 | 仓库内 `packages/client/src/library/`（MIT） | **窄接口适配** `toLibraryFile(result)`，测试直连 `AssetLibraryStore` + `MemoryLibraryBackend` |
| 建筑工作台低置信返工校验 | 仓库内 `tools/building/planner.mjs`（MIT，P1-15 已合入） | **直接调用** `validateBuildingCandidate`、`BUILDING_CONTRACT_SCHEMA` |
| 三角形-AABB 体素化思想 | 对照 `louis-e/arnis` `00ca325c` `src/models_3d/voxelize.rs`（Apache-2.0）与经典 Akenine-Möller SAT | 自写纯 TS 零依赖保守体素化器（避免引入 Rust `dda-voxelize` / Blender 外部依赖，保留薄墙、门洞与桥栏杆） |
| 玻璃哨兵色 | 对照 Arnis `#FF00FF` 约定 | **复用规则**，结合 `alphaMode: 'BLEND'` / 低 alpha 映射到透明玻璃方块 |
| GLB / OBJ 解析与内嵌 PNG | 纯 TS 零依赖自研窄子集解析器 + `DecompressionStream('deflate')` | **严格禁用外链**：禁止 `http://`/`file://`/相对 URI 与 `mtllib` 路径穿越；内嵌 PNG 支援 8-bit 类型 0/2/3/4/6 与标准 5 种滤波，解压前强校验 `maxTextureBytes` / `maxTexturePixels` |
| 颜色表与基岩说明 | 对齐 `packages/client/src/library/thumbnails.ts` 与 Arnis | 内置 25 种原版方块 CIELAB（`ΔE76`）量化 + 3 种风格预设（`default`/`harbor_stone`/`warm_timber`） |

## 2. 共用样本 `3×2×5` 门廊与新增能力实测

- 样本：`porch-3x2x5`（GLB 与 OBJ 双格式，自制合成模型，不含第三方资产）
- 坐标系：`X` 向东、`Y` 向上、`Z` 向南，`scale = 1` 格/米，对齐 `offset = [-17, 64, -1]`（跨越 `X = -16` 负页边界）
- 核心校验要点：
  - 精确输出尺寸 `3×2×5`，`roundtripVerified = true`
  - 开放网格在 `fillMode: 'auto'` 下自动保持空心（`open_mesh_kept_hollow`），南面门洞 `(1,0,4)`/`(1,1,4)` 与西面薄墙窗洞 `(0,1,2)` 均保持空气
  - 东墙半透明窗格 `(2,1,2)` 映射为玻璃类方块
  - `rotationYDeg: 90` + `mirrorX: true` 正确交换宽高为 `5×2×3`
  - 内嵌 PNG UV 贴图采样（`createTexturedFixtureGlb`）：同一面片左右 UV 分别映射为不透明暖砖色与半透明青色玻璃
  - 贴图预算防护：`4096×4096` 伪造 PNG 头在解压 IDAT 前即被 `maxTexturePixels` 拒绝；`maxTextureBytes: 16` 亦准确拒绝
  - 转换报告 `schema: 1` 明确记录 `placementGuard.requiresKnownGround = true`（实际地面未知时禁止自行放置）
  - 重复运行两次生成的 `.schem` 逐字节完全一致

## 3. 稀疏 vs 密集基准（macOS arm64，Node 24）

| 样本 | 实心方块 / 总体积 | 耗时 | 估算峰值内存 |
| --- | --- | --- | --- |
| 稀疏开放 `porch`（`3×2×5`） | `22 / 30` | `10.84 ms` | `8,828 B` |
| 密集实体 `cube`（`12×12×12`，`scale=3`） | `1,728 / 1,728` | `18.95 ms` | `32,006 B` |

## 4. P1-15 建筑工作台低置信返工联调

- 新增 `tools/voxel-import/building-rework.mjs` 与 CLI 子命令 `rework-plan`。
- 读取受限调色板转换报告中的 `materialReport.lowConfidenceCells`，映射到世界坐标后自动跳过底层保护区 `Y = 64`，仅针对非保护低置信格生成受限 P1-15 v1 候选，并直接通过 `tools/building/planner.mjs` 的 `validateBuildingCandidate` 校验（`ok: true`、`schema: 1`）。

## 5. 模块与复核命令

- 核心库：`packages/client/src/voxel-import/{types,png,palette,parsers,voxelize,convert,fixtures,index,voxel-import.test}.ts`
- 离线 CLI 与联调：`tools/voxel-import/{cli,building-rework,voxel-import.test}.mjs`

```sh
node --test tools/voxel-import/voxel-import.test.mjs
./node_modules/.bin/vitest run packages/client/src/voxel-import/voxel-import.test.ts
node tools/voxel-import/cli.mjs fixture porch --format glb --out /tmp/porch.glb
node tools/voxel-import/cli.mjs convert /tmp/porch.glb --out /tmp/porch.schem --report /tmp/porch.report.json --offset -17,64,-1 --style harbor_stone --palette minecraft:stone,minecraft:oak_planks
node tools/voxel-import/cli.mjs rework-plan /tmp/porch.report.json --protect-ground --block minecraft:stone_bricks
node tools/voxel-import/cli.mjs verify /tmp/porch.schem
```

## 6. 限制与未验证项

- **合成样本 vs 真实外部模型**：本轮测试使用代码确定性生成的自制 GLB / OBJ 与合成 PNG 贴图，尚未用大型真实第三方扫描 GLB 实测。
- **贴图格式**：当前支持内嵌 8-bit PNG（类型 0/2/3/4/6）；非 PNG（如 JPEG）输出 `unsupported_image_mime` 警告并回退到 `baseColorFactor`。
- **基岩跨版**：报告仅附带已知基岩属性/渲染差异说明（`bedrockLossNotes`），未改动既有基岩桥接表。
- **Windows / 桌面集成 / Minecraft 实机**：Windows WebView2 构建/桌面测试（`pnpm build`、`pnpm test:desktop`、`pnpm test:e2e`）、与地形山脊移动的联调及客户端实机加载由 Codex（GPT）与后续集成轮次验收。
