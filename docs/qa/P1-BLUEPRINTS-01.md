# P1-BLUEPRINTS-01 质量与验收报告

- 任务：Archivox 多格式蓝图适配（Java Structure `.nbt` 与 Litematica `.litematic`）
- 分支：`feature/archivox-extra-formats`（基线 `origin/task/p1-blueprints-01`，包含 `18cae086ccf6dc50e7f97d528f1ca45f462e22e6`）
- 上游参考：[ariamather/Archivox 2.0.2](https://github.com/ariamather/Archivox/tree/d3df54cf229ef47166b48de3a71d542ad08c44e6)（固定提交 `d3df54cf229ef47166b48de3a71d542ad08c44e6`，仓库外检出目录 `../owf-archivox-ref`）
- 修改范围：仅新增 `packages/client/src/archivox/extra/`、`docs/qa/P1-BLUEPRINTS-01.md`，并在 `THIRD_PARTY.md` 末尾追加“附加蓝图格式”章节。未修改共用 `index.ts`、`scene.ts`、`exchange-common.ts`、`nbt-limits.ts`、`sponge-legacy.ts`、`sponge.test.ts`、其他包、依赖、锁文件、CI 或主线。

## 1. 阶段 1 · 复用判断、来源与基线

### 复用、适配与排除

| 模块 | 状态 | 来源与说明 |
| --- | --- | --- |
| `packages/client/src/archivox/index.ts` | 直接复用（未改） | `SchematicDocument`、`SchematicSize`、`createSchematic`、`decodeSchematic`、`encodeSchematic` |
| `packages/client/src/archivox/scene.ts` | 直接复用（未改） | `SceneBlock`、`LitematicaRegion` |
| `packages/client/src/archivox/exchange-common.ts` | 直接复用（未改） | `BlueprintExportOptions`、`BlueprintExportResult`、坐标/状态/实体/NBT 工具与限额校验 |
| `packages/client/src/archivox/nbt-limits.ts` | 直接复用（未改） | `MAX_SCHEMATIC_FILE_BYTES`、`checkNbtByteLength`、`inflateSchematic`、`checkJavaCompound` |
| `extra/java-structure.ts` | 移植适配（Apache-2.0） | 移植自上游 `packages/schematic/src/java-structure.ts`（`d3df54cf`），保留 Copyright 与显著修改标记 |
| `extra/litematica.ts` | 移植适配（Apache-2.0） | 移植自上游 `packages/schematic/src/litematica.ts`（`d3df54cf`），保留 Copyright 与显著修改标记，新增 `options.litematicaVersion` 范围校验（v4–v7） |
| `extra/index.ts` | 自研薄适配（MIT） | 导出固定接口 `ExtraFormat`、`decodeExtra`、`encodeExtra` |
| 上游 `java-catalog.ts`、`data/java-1.20.1.json` | **明确排除** | 不引入上游映射数据、示例、夹具、真实地图或附加资源；语法合法状态按原样保留并给出显式警告 |

依赖零新增，继续复用仓库已有 `nbtify@2.2.0`、`mutf-8@1.2.5` 与 `apps/desktop/public/licenses/{Archivox-LICENSE,Archivox-NOTICE,nbtify-LICENSE,mutf-8-LICENSE}.txt`。

### 阶段 1 基线测试

- 环境：macOS 26.6（arm64，Apple M2 Max），Node `v24.18.0`，pnpm `11.24.0`（上游参考仓库 `11.25.0`）。
- 本地 `pnpm install --frozen-lockfile`：通过（4.4s）。
- 本地 `pnpm exec vitest run packages/client/src/archivox/sponge.test.ts`：**2 passed, 0 failed**（13ms）。
- 上游 `node --test packages/schematic/test/exchange.test.mjs packages/schematic/test/java-structure.test.mjs`：**12 passed, 0 failed**（188.509ms）。

## 2. 里程碑提交记录（M1–M10）

| 里程碑 | 提交哈希 | 说明 |
| --- | --- | --- |
| M1 | `bfb4f58` | `chore(client): establish P1-BLUEPRINTS-01 baseline, provenance, and extra/index skeleton` |
| M2 | `493214c` | `feat(client): port Java Structure .nbt decoder with typed NBT and validation tests` |
| M3 | `3df27d6` | `feat(client): port Java Structure .nbt encoder with warnings and round-trip tests` |
| M4 | `f6554c3` | `feat(client): port Litematica .litematic decoder with signed region and bit-pack tests` |
| M5 | `efa4876` | `feat(client): port Litematica .litematic encoder with region preservation and version checks` |
| M6 | `4054280` | `test(client): add immutability, limit, bitstream, and fault validation tests` |
| M7 | `8008918` | `test(client): add three-format interoperability tests across schem, nbt, and litematic` |
| M8 | `1b1b669` | `test(client): add standalone upstream differential compare script` |
| M9 | `d4cc179` | `test(client): add seeded random round-trip regression and 1200-case bench script` |
| M10 | 见 `git log` | `docs(qa): complete P1-BLUEPRINTS-01 report and handoff notes` |

## 3. 真实可编译调用示例（供 Codex 接线）

```ts
import { createSchematic, decodeSchematic, encodeSchematic } from '../index';
import type { SceneBlock } from '../scene';
import { decodeExtra, encodeExtra, type ExtraFormat } from './extra/index';

export async function convertToExtra(format: ExtraFormat, schemBytes: Uint8Array) {
  const document = await decodeSchematic(schemBytes);
  const exported = await encodeExtra(format, document, document.blocks, {
    title: document.title,
  });
  const reopened = await decodeExtra(format, exported.bytes);
  return { bytes: exported.bytes, warnings: exported.warnings, reopened };
}

export async function createSingleBlockNbt(blocks: readonly SceneBlock[]) {
  const doc = createSchematic({ width: 4, height: 2, length: 3 }, 3465);
  return encodeExtra('nbt', doc, blocks, { clearBeforePlace: false });
}

export async function roundTripSchem(bytes: Uint8Array) {
  const doc = await decodeExtra('litematic', bytes);
  return encodeSchematic(doc, doc.blocks);
}
```

> 约定：`blocks` 始终为文档局部坐标 `[0..width, 0..height, 0..length)`，请勿将 `document.offset` 重复叠加。

## 4. 三格式能力与损失矩阵（`.schem` vs `.nbt` vs `.litematic`）

| 能力 / 字段 | Sponge v3 `.schem` | Java Structure `.nbt` | Litematica `.litematic` |
| --- | --- | --- | --- |
| 压缩格式 | Gzip 大端 NBT | 读取支持 Gzip 与原始大端 NBT；写出为 Gzip 大端 NBT | Gzip 大端 NBT（v4–v7） |
| 负偏移 `offset` | 保留 | **丢失**（以最小角为原点，发警告） | 保留 |
| 多区域 / 负向轴 `regions` | 不支持 | **丢失**（合并为单模板，发警告） | 支持无重叠多区域与负向轴；重叠或包围盒变更时回退合并并警告 |
| 方块状态字符串（含模组命名空间） | 保留 | 保留（含自定义命名空间警告） | 保留（含自定义命名空间警告） |
| 带类型方块实体（`Short`/`Long`/`Float`/数组/空列表） | 保留 | 保留（禁止挂在空气或结构空位） | 保留（禁止挂在空气或结构空位） |
| `minecraft:structure_void` | 保留 | 导出默认省略并警告（`clearBeforePlace` 下亦跳过） | 保留 |
| 普通实体 `Entities` | 保留 | 读取警告丢弃；跨格式导出警告未导出 | 读取警告丢弃；跨格式导出警告未导出 |
| 群系 `Biomes` / 计划刻 | 群系保留 | 跨格式导出警告群系未导出 | 计划刻读取警告丢弃；跨格式导出警告群系未导出 |
| `DataVersion` | 保留 | 缺失记 `-1` 并警告；导出 `<0` 按 `3465` 标记并警告；`>3465`/`<3465` 保留并警告 | 缺失记 `-1` 并警告；`<0` 警告并按 `3465` 原样写出；`>3465` 未显式指定 `litematicaVersion` 时拒绝 |
| 体积 / 条目 / 解压限额 | 100 万格 / 32 MiB | 100 万格 / 100 万 NBT 条目 / 32 MiB（含实体累计解压预算） | 100 万格（单区域与累计）/ 1,024 区域 / 32 MiB |

## 5. 异常与拒绝样例清单

由 `java-structure.test.ts`、`litematica.test.ts`、`validation.test.ts` 覆盖：

- 未知 `ExtraFormat`（如 `'schem'`、`'mcstructure'`）
- 小端序 NBT、非 Gzip 的 `.litematic`、截断 NBT、根 Compound 后多余尾字节
- 重复 Compound 键、`__proto__` 字段、嵌套超过 128 层、解压后超过 32 MiB 的 Gzip 炸弹
- `DataVersion` 非 Int、同时存在 `palette` 与 `palettes`、空 `palettes`、调色板编号越界
- `blocks` / `TileEntities` 位于空气格或 `minecraft:structure_void`
- 重复坐标、越界坐标、体积超过 1,000,000 格、实体累计解压超过 32 MiB、`.nbt` `clearBeforePlace` 超过 100 万 NBT 条目
- `.litematic` 版本超出 v4–v7（读与写均拒绝）、空区域或超过 1,024 区域、重复区域名、`BlockStates` 长整数长度不符、位打包索引越界、未指定 `litematicaVersion` 时的 `dataVersion > 3465`

## 6. 上游固定版本对照结果（M8）

命令（常规 CI 不依赖外部目录，脚本仅按显式 `--upstream` 参数加载）：

```sh
node packages/client/src/archivox/extra/upstream-compare.mjs --upstream ../owf-archivox-ref
```

实际输出：

- `[EXACT]` `nbt-standard-1201`：输出 NBT、解码结果与警告与上游完全一致
- `[EXACT]` `litematic-signed-multi-region`：输出 NBT、解码结果与警告与上游完全一致（规范化 `TimeModified` 后）
- `[DIFF]` `nbt-unmapped-state-no-catalog`：上游因 `java-catalog.ts` 发出 `超出 Java 1.20.1 原版方块表` 警告；本地排除映射表，警告为空，数据与字节语义一致
- `[DIFF]` `litematic-unknown-dv-unmapped-state`：上游因 `java-catalog.ts` 拒绝导出；本地排除映射表，改为显式警告 `源 Java 数据版本未知，未做原版方块表校验，按 Java 数据版本 3465 原样写入方块状态。` 并原样写出
- `[DIFF]` `litematic-invalid-version-rejection`：上游在写出阶段放行 `litematicaVersion: 9`、仅在回读时拒绝；本地在写出阶段即显式拒绝（`Litematica 版本 v9 超出支持范围（v4–v7）。`）

## 7. 随机往返（1,200 组）与中型基准实测（M9）

命令：`node packages/client/src/archivox/extra/bench-and-fuzz.mjs`

- 环境：Node `v24.18.0`，`darwin arm64`，`Apple M2 Max`
- 随机往返：**1,200 / 1,200 通过**（600 `.nbt` + 600 `.litematic`，覆盖非对称尺寸、边界位宽 2/3/5/6/7/8 bit、负偏移与负向多区域），总耗时 `319.9 ms`，最坏单次往返 `7.50 ms`（`nbt 9x4x9 blocks=25 palette=2 regions=1`）
- 中型基准（中位数 / 最慢值）：

| 用例 | 方块数 | 输出大小（B） | 编码 中位/最慢（ms） | 解码 中位/最慢（ms） | `heapΔ`（MiB，未强制 GC） |
| --- | ---: | ---: | ---: | ---: | ---: |
| `nbt 32x16x32 sparse` | 862 | 4,089 | 1.89 / 2.06 | 0.77 / 1.17 | -6.83 |
| `nbt 32x16x32 dense` | 16,384 | 48,353 | 26.07 / 28.12 | 14.24 / 17.34 | 32.00 |
| `nbt 48x24x48 sparse` | 2,910 | 11,936 | 4.94 / 5.06 | 2.38 / 2.70 | -15.42 |
| `litematic 32x16x32 sparse` | 862 | 858 | 0.45 / 0.51 | 1.78 / 1.85 | 26.65 |
| `litematic 32x16x32 dense` | 16,384 | 588 | 3.92 / 4.41 | 3.28 / 4.19 | -38.27 |
| `litematic 48x24x48 sparse` | 2,910 | 1,234 | 1.03 / 1.37 | 5.73 / 7.15 | 51.18 |

> 注：Node 默认未开启 `--expose-gc`，测量窗口内触发 V8 回收时 `heapΔ` 会出现负值，仅作数量级参考，不设机器相关通过阈值。默认 Vitest 回归套件 `random-roundtrip.test.ts` 保留 80 组代表性随机样例（~64ms）。

## 8. 后续接线建议与未验证项

- **接线建议**：Codex 在统一蓝图导入/导出入口中，按文件扩展名路由 `.schem` → `../index`、`.nbt` / `.litematic` → `./extra/index` 的 `decodeExtra` / `encodeExtra`，将返回的 `warnings` 展示给用户并保持“只另存副本、不覆盖源文件”。
- **未验证项**：
  - 本轮未在 Minecraft Java 客户端、Litematica 模组或 Create 模组中实机导入导出。
  - 未做跨版本方块状态 ID 映射（有意排除上游 `java-catalog.ts` / `java-1.20.1.json`）。
  - 未在 Windows MSVC 工具链上验证 `pnpm check` 或真实 Tauri 桌面打包/E2E。
- **验收命令结果**：以本分支最终交付前实际执行的命令输出为准（见最终交接回复）。
