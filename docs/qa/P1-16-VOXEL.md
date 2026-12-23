# P1-16 · GLB / OBJ 智能方块化与素材交付报告

- 分支：`feature/p1-16-voxel-import`
- 基线：`origin/main` `ecf267dc20c877f22a0289a2aaf890fa2e28187c`
- 契约：[P1-16 河湾地形与模型导入](../../.agents/contracts/P1-16.md)
- 边界：仅新增 `packages/client/src/voxel-import/`、`tools/voxel-import/`、`docs/qa/P1-16-VOXEL.md` 与 `.agents/reports/gemini/P1-16.md`。不依赖 Blender，未修改 `apps/desktop/`、`crates/`、`packages/client/src/index.ts`、`package.json` 或调度文件，未提交外部模型/截图/缓存。

## 1. 复用与许可矩阵

| 能力 | 来源 / 许可 | 处理方式 |
| --- | --- | --- |
| `.schem` 编码与往返回读 | 仓库内 `packages/client/src/archivox/`（Apache-2.0，Archivox `d3df54cf`） | **直接调用** `createSchematic`、`encodeSchematic`、`decodeSchematic` |
| 素材库交付入口 | 仓库内 `packages/client/src/library/`（MIT） | **窄接口适配** `toLibraryFile(result)`，测试直连 `AssetLibraryStore` + `MemoryLibraryBackend` |
| 三角形-AABB 体素化思想 | 对照 `louis-e/arnis` `00ca325c` `src/models_3d/voxelize.rs`（Apache-2.0）与经典 Akenine-Möller SAT | 自写纯 TS 零依赖保守体素化器（避免引入 Rust `dda-voxelize` / Blender 外部依赖，保留薄墙、门洞与桥栏杆） |
| 玻璃哨兵色 | 对照 Arnis `#FF00FF` 约定 | **复用规则**，结合 `alphaMode: 'BLEND'` / 低 alpha 映射到透明玻璃方块 |
| GLB / OBJ 解析 | 纯 TS 零依赖自研窄子集解析器 | **严格禁用外链**：禁止 `http://`/`file://`/相对 URI 与 `mtllib` 路径穿越，仅处理自包含二进制与内联材质 |
| 颜色表与基岩说明 | 对齐 `packages/client/src/library/thumbnails.ts` 与 Arnis | 内置 25 种原版方块 CIELAB（`ΔE76`）量化 + 3 种风格预设（`default`/`harbor_stone`/`warm_timber`） |

## 2. 共用样本 `3×2×5` 门廊实测

- 样本：`porch-3x2x5`（GLB 与 OBJ 双格式，自制合成模型，不含第三方资产）
- 坐标系：`X` 向东、`Y` 向上、`Z` 向南，`scale = 1` 格/米，对齐 `offset = [-17, 64, -1]`（跨越 `X = -16` 负页边界）
- 验证要点：
  - 精确输出尺寸 `3×2×5`，`roundtripVerified = true`
  - 开放网格在 `fillMode: 'auto'` 下自动保持空心（`open_mesh_kept_hollow`），南面门洞 `(1,0,4)`/`(1,1,4)` 与西面薄墙窗洞 `(0,1,2)` 均保持空气
  - 东墙半透明窗格 `(2,1,2)` 映射为玻璃类方块
  - 转换报告 `schema: 1` 明确记录 `placementGuard.requiresKnownGround = true`（实际地面未知时禁止自行放置）
  - 重复运行两次生成的 `.schem` 逐字节完全一致

## 3. 模块与复核命令

- 核心库：`packages/client/src/voxel-import/{types,palette,parsers,voxelize,convert,fixtures,index,voxel-import.test}.ts`
- 离线 CLI：`tools/voxel-import/{cli.mjs,voxel-import.test.mjs}`

```sh
node --test tools/voxel-import/voxel-import.test.mjs
pnpm test -- packages/client/src/voxel-import/voxel-import.test.ts
node tools/voxel-import/cli.mjs fixture porch --format glb --out /tmp/porch.glb
node tools/voxel-import/cli.mjs convert /tmp/porch.glb --out /tmp/porch.schem --report /tmp/porch.report.json --offset -17,64,-1 --style harbor_stone
node tools/voxel-import/cli.mjs verify /tmp/porch.schem
```

## 4. 风格变体与 P1-15 建筑工作台衔接

- 内置 `default`、`harbor_stone`、`warm_timber` 三种风格变体与 `allowedBlocks` 受限调色板。
- 转换报告输出 `materialReport.lowConfidenceCells`（含局部坐标 `[x,y,z]`、`block`、`deltaE`、`reason`），供未来建筑工作台定位低置信区域进行局部返工（不跨分支拷贝未合入的 P1-15 代码）。

## 5. 限制与未验证项

- **合成样本 vs 真实外部模型**：本轮全部测试使用代码确定性生成的自制 GLB / OBJ 合成模型，尚未用大型真实第三方扫描 GLB（如百万面/贴图烘焙资产）做实测。
- **贴图采样**：当前支持 `COLOR_0` 顶点色与 PBR `baseColorFactor` / `alphaMode`，未实现内嵌 PNG/JPEG UV 贴图采样解码（避免在零依赖纯 TS 内重复引入完整图像解码器）。
- **基岩跨版**：报告仅附带已知基岩属性/渲染差异说明（`bedrockLossNotes`），未改动既有基岩桥接表。
- **Windows / 桌面集成 / Minecraft 实机**：Windows CI、与地形山脊移动的联调及客户端实机加载由 Codex（GPT）与后续集成轮次验收。
