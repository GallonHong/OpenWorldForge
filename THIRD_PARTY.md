# 第三方源码与分发声明

## Archivox 蓝图模块

上游为 [ariamather/Archivox 2.0.2](https://github.com/ariamather/Archivox/tree/d3df54cf229ef47166b48de3a71d542ad08c44e6)，固定提交 `d3df54cf229ef47166b48de3a71d542ad08c44e6`，Copyright 2026 ariamather。以下适配源码沿用 Apache-2.0。OpenWorldForge 自研部分继续使用根目录 MIT 许可。

| 本仓库路径 | 上游入口及改动 |
| --- | --- |
| `packages/client/src/archivox/index.ts` | [Sponge 编解码](https://github.com/ariamather/Archivox/blob/d3df54cf229ef47166b48de3a71d542ad08c44e6/packages/schematic/src/index.ts)，保留读写和数据验证，移除汇总所有格式的 exchange 再导出。 |
| 同目录的 `exchange-common.ts`、`sponge-legacy.ts`、`nbt-limits.ts` | [同名上游模块](https://github.com/ariamather/Archivox/tree/d3df54cf229ef47166b48de3a71d542ad08c44e6/packages/schematic/src)。复用坐标、状态、实体处理、旧格式升级和 NBT 读取限制。 |
| 同目录的 `scene.ts` | 摘取上游 packages/core/src/index.ts、parts.ts 和 packages/schematic/src/litematica.ts 的 SceneBlock、ScenePart 和 LitematicaRegion 等类型，隔离整套 Studio 依赖。 |
| 同目录的 `material-counts.ts` | 适配上游 [materialCounts.ts](https://github.com/ariamather/Archivox/blob/d3df54cf229ef47166b48de3a71d542ad08c44e6/apps/studio/src/materialCounts.ts) 的备料规则与 [MaterialLedger.tsx](https://github.com/ariamather/Archivox/blob/d3df54cf229ef47166b48de3a71d542ad08c44e6/apps/studio/src/editor/MaterialLedger.tsx) 的 CSV 转义。直接按预览调色板计数加权，限制多件属性范围，对未知用量留空，不引入 Studio 查询或性能监控。 |

以上文件加来源及改动标记、改本地导入和排版。未带入上游示例、游戏资源或旧发行包。上游 NOTICE 按原文保留，其中描述的发行内容属于上游项目。

### 旧版 Java 数字方块

[生成脚本](tools/platform-bridge/generate-legacy-java.mjs)读取上述固定提交的 [legacy-java-1.12.json](https://github.com/ariamather/Archivox/blob/d3df54cf229ef47166b48de3a71d542ad08c44e6/packages/schematic/src/data/legacy-java-1.12.json)，核验文件 SHA-256，使用 OWF 现有 Java 1.20.1 目录校验属性域和补齐缺省属性，生成 [states.tsv](crates/formats/src/legacy_java/states.tsv)。只保留 1,691 项数字编号和附加值到现代状态的映射。按 `id × 16 + data` 排序。上游 NOTICE 说明此映射参考了 [PrismarineJS/minecraft-data](https://github.com/PrismarineJS/minecraft-data/tree/11fed0c9126d8a4f9a72ee4809f66d996f503688) 的 MIT 许可数据。

[相邻状态处理](crates/formats/src/legacy_java/neighbours.rs)的楼梯拐角规则改编自同一提交的 [mcedit.ts](https://github.com/ariamather/Archivox/blob/d3df54cf229ef47166b48de3a71d542ad08c44e6/packages/schematic/src/mcedit.ts)。上述适配沿用 Archivox 的 Apache-2.0 许可和版权声明，随应用分发 [LICENSE](apps/desktop/public/licenses/Archivox-LICENSE.txt) 与 [NOTICE](apps/desktop/public/licenses/Archivox-NOTICE.txt)。OWF 的 Anvil 字节解码、区块拼接、旧实体展示和提取限制由本项目实现。仅本机对照使用 Chunker，无运行时依赖。

分发时随附 [Archivox 许可](apps/desktop/public/licenses/Archivox-LICENSE.txt) 与 [NOTICE](apps/desktop/public/licenses/Archivox-NOTICE.txt)，以及本次引入的 [NBTify 2.2.0](apps/desktop/public/licenses/nbtify-LICENSE.txt) 和 [mutf-8 1.2.5](apps/desktop/public/licenses/mutf-8-LICENSE.txt) 的 MIT 许可。桌面与 Web 构建从 public/licenses 复制这些文本。后续移植须逐文件补来源、改动及声明。

## 附加蓝图格式

以下文件在 `packages/client/src/archivox/extra/` 下新增，用于接入 Java Structure `.nbt` 与 Litematica `.litematic` 编解码。复用仓库已有 `nbtify`、`mutf-8` 依赖与 `Archivox-LICENSE.txt` / `Archivox-NOTICE.txt`，未新增依赖，也未带入上游 `java-catalog.ts`、`data/java-1.20.1.json` 映射表、示例或测试夹具。

| 本仓库路径 | 上游入口及改动 |
| --- | --- |
| `packages/client/src/archivox/extra/java-structure.ts` | 移植自 [Archivox `java-structure.ts`](https://github.com/ariamather/Archivox/blob/d3df54cf229ef47166b48de3a71d542ad08c44e6/packages/schematic/src/java-structure.ts)（`d3df54cf229ef47166b48de3a71d542ad08c44e6`，Copyright 2026 ariamather，Apache-2.0）。改用本地共享 `../index`、`../scene`、`../exchange-common`、`../nbt-limits`；移除 `java-catalog.ts` 依赖并保留语法合法的方块状态原样写出；补齐来源与改动标记、严格 TS 约束和 Prettier 排版。 |
| `packages/client/src/archivox/extra/litematica.ts` | 移植自 [Archivox `litematica.ts`](https://github.com/ariamather/Archivox/blob/d3df54cf229ef47166b48de3a71d542ad08c44e6/packages/schematic/src/litematica.ts)（`d3df54cf229ef47166b48de3a71d542ad08c44e6`，Copyright 2026 ariamather，Apache-2.0）。复用 `../scene` 的 `LitematicaRegion` 与 `../exchange-common`；移除 `java-catalog.ts` 依赖，在 `dataVersion < 0` 时发出显式警告并按 `3465` 原样写出；校验 `options.litematicaVersion` 范围（v4–v7）；补齐来源与改动标记、严格 TS 约束和 Prettier 排版。 |
| `packages/client/src/archivox/extra/index.ts` | OpenWorldForge 自研薄适配入口（MIT），导出固定接口 `ExtraFormat`、`decodeExtra`、`encodeExtra`。 |

## 跨版方块映射（Java 1.20.1 ↔ Bedrock 1.20.0）

| 本仓库路径 | 上游来源、版本与许可 |
| --- | --- |
| `tools/platform-bridge/generate-mapping.mjs` | OpenWorldForge 离线生成脚本（MIT），显式接收 `--upstream` 参数读取固定提交 `d3df54cf` 的映射源并产出 `bridge_data.json` 与 SHA-256 哈希。 |
| `crates/session/src/editing/bridge_data.json` | 由上述脚本自 [Archivox `d3df54cf`](https://github.com/ariamather/Archivox/tree/d3df54cf229ef47166b48de3a71d542ad08c44e6/packages/schematic/src/data) 的 `java-1.20.1.json` 与 `bedrock-1.20.0.json`（Apache-2.0，基础跨版映射源自 GeyserMC，MIT）提取生成。 |
| `apps/desktop/public/licenses/Geyser-MIT.txt` | GeyserMC 跨版映射数据 MIT 许可原文，随分发包附带。 |

未打包任何原版游戏贴图、模型、JAR 或其他受限游戏资源。

集成时在 index.ts 的文档类型及 extra/java-structure.ts、extra/litematica.ts 中增加原始容器、覆盖范围与导出限制信息。桌面同格式保存通过 [blueprint-patch.ts](packages/client/src/blueprint-patch.ts) 保留原始元数据。

## 方块实体迁移参考（P1-12）

本轮仅参考固定上游 [ariamather/Archivox 2.0.2](https://github.com/ariamather/Archivox/tree/d3df54cf229ef47166b48de3a71d542ad08c44e6)（提交 `d3df54cf229ef47166b48de3a71d542ad08c44e6`，Copyright 2026 ariamather，Apache-2.0）中 `packages/world-save/src/vanillaBlockEntities.json` 的外壳↔方块实体对应关系及 `packages/schematic/src/block-entity.ts`、`packages/world-save/src/entities.ts` 的校验口径，在 `crates/session/src/editing/entity.rs` 中自研实现无依赖校验与转换逻辑。未新增第三方依赖，未拷入 `world-save` 模板依赖或任何受限游戏资源。

### Riverbend world verification

`tools/riverbend/worlds.mjs` is an opt-in test adapter for the two self-authored Riverbend scenes. It loads `packages/world-save/src/{index,levelDat,terrain}.ts` from an operator-supplied, clean [Archivox checkout at d3df54cf](https://github.com/ariamather/Archivox/tree/d3df54cf229ef47166b48de3a71d542ad08c44e6/packages/world-save) (Apache-2.0, same source and notices as the existing exchange layer). The adapter supplies a new-directory sink, explicit plot spawn and independent readback. It runs an external local Chunker CLI 1.21.0 JAR using Java to convert that new Java 1.20.1 save to Bedrock 1.21.100. Its tested digest is in the adapter. No JAR, external checkout, textures, user worlds or account data are included. Archive and world verification reuse the existing zip.js, nbtify and Arnis readers. The comparison is limited to the documented sample and fields.

### 独立世界副本

[导出会话](crates/session/src/editing/world_export.rs) 直接调用 [zip 9.10.0](https://crates.io/crates/zip/9.10.0) 封装并流式回读基岩归档，[fs2 0.4.3](https://crates.io/crates/fs2/0.4.3) 预检独立输出卷可用空间。Java 沿用 [flate2 1.1.11](https://crates.io/crates/flate2/1.1.11) 处理 gzip/zlib，副本读回使用已在依赖树中的 [sha2 0.11.3](https://crates.io/crates/sha2/0.11.3)。分发随附 [zip MIT](apps/desktop/public/licenses/zip-9.10.0-LICENSE.txt)、[fs2 MIT](apps/desktop/public/licenses/fs2-0.4.3-LICENSE.txt)、[flate2 MIT](apps/desktop/public/licenses/flate2-1.1.11-LICENSE.txt) 和 [sha2 MIT](apps/desktop/public/licenses/sha2-0.11.3-LICENSE.txt) 许可。

Archivox 固定版 world-save 的 section、region、sink 仅用于对照。对照 [leveldb-rs 6cd88082](https://github.com/louis-e/leveldb-rs/tree/6cd88082d25fc3ad73c955d4ffda039ae0f28205) 的日志分片与 MCPE 压缩器配置，生产代码沿用 OWF 原有活动表、CRC32C 和调色板解析，不引入数据库恢复或压实库。独立检查脚本复用仓库现有 zip.js、nbtify 和 Arnis 对照读取器。