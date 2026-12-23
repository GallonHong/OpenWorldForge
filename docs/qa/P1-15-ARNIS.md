# P1-15 · Arnis 真实世界补齐（Bedrock 子区块、差异定位与桥下审计）

- 分支：`feature/p1-15-arnis-buildings`
- 基线：`origin/main` `2a6115d14983c0d89fe76377444739cf8c8e2f14`
- 关联文档：[P1-14 Windows 塔桥实测](P1-14-WINDOWS.md)、[P1-14 Arnis 原始报告](P1-14-ARNIS.md)

## 1. 复用路径与缺口核查

- **直接复用**：工作区已有 `packages/client/node_modules/nbtify/dist/index.js`（小端/大端 NBT 编解码）、`packages/client/node_modules/@zip.js/zip.js/index.js`（ZIP 读取）、Node 24 内置 `node:zlib`（`inflateSync` / `inflateRawSync`）。未修改 `package.json` 或新增第三方依赖。
- **源码对照**：固定上游 `louis-e/arnis` `00ca325cf42482c992eb1d1af2af701b695987d3` 的 `src/world_editor/bedrock.rs`（LevelDB 压缩类型 `0=None`/`2=zlib`/`4=raw deflate`、SubChunk v9、`x*256 + z*16 + y` 线性序、含水第二层与有符号 `sectionY`）。
- **本轮补齐的缺口**：
  1. **Bedrock `.mcworld` 真实子区块回读**：新增 [bedrock-db.mjs](../../tools/arnis/bedrock-db.mjs)，只读解析 SSTable（`.ldb`/`.sst`）、WAL（`.log`）与 SubChunk v8/v9（保留 `states` 属性、附加含水层与有符号负 `Y`），不再只检查归档存在性。遇到 Snappy（类型 1）或运行时 ID 调色板时显式报错，绝不伪造成功。
  2. **坐标+状态级差异定位与清单脱敏**：新增 [diff.mjs](../../tools/arnis/diff.mjs)，区分 `same_count_swap`（同数量换位）、`state_diff`（同 ID 不同属性）、`timestamp_only`（仅时间戳变化）与 `upstream_input_diff`（上游输入/投影/模型版本变化）；持久化清单剥离 `/Users/*`、`C:\Users\*` 等本机路径与用户名。
  3. **塔桥剖面与桥下灰铺面可取消修正候选**：新增 [bridge-audit.mjs](../../tools/arnis/bridge-audit.mjs)，沿桥轴（`θ = 22.65°`）与横向剖面测算桥面、双步道、水面连续性与桥下空气净空，仅对周边水体证据充足且不在主墩/保护区/有效路面内的灰铺面生成可取消候选列表，绝不覆盖原世界。
  4. **安全预算与负例**：`verifyBedrockWorld` 增加 ZIP 条目数上限（4096）、单条目与总展开大小上限（64 MiB / 128 MiB）、zip-slip `..` 路径穿越拦截，并细化证据为 `metadata_readable` / `blocks_readable` / `landmark_verified`。

## 2. 真实 Arnis `00ca325c` 跨格式实测对比（Mac 本机，仓库外 `/tmp`）

同一原创离线样本 `river.osm`（`0,0,0.001,0.0012`，`--mode geo-only --ground-level -62 --christmas off --no-3d`）经真实 Arnis `3.6.0` 生成后回读对照：

| 指标 | Java Anvil（`region/r.0.0.mca`） | Bedrock `.mcworld`（新 LevelDB 解码器） |
| --- | ---: | ---: |
| `evidence.metadata_readable` | `true` | `true` |
| `evidence.blocks_readable` | `true` | `true`（`subchunkDecoded: true`） |
| `chunks` | `63` | `63` |
| `subchunks` | `1,512`（含空） | `64`（已写） |
| `signedMinY` | `-64` | `-64` |
| `bounds` | `[0,-64,0]..[133,-47,111]` | `[0,-64,0]..[133,-47,111]` |
| `nonAirBlocks` | `49,493` | `49,489` |
| `water` / `roads` / `buildings` | `2,415` / `2,695` / `2,024` | `2,415` / `2,695` / `2,024` |
| `bedrock` / `dirt` / `grass_block` | `15,008` / `12,948` / `10,940` | `15,008` / `12,948` / `10,940` |
| `canonicalDigest` | `8f320f5d...` | `3ecd29c5...` |

差值 4 格来自 Arnis Java 版独有的路牌/装饰物生成差异，其余水体、道路、建筑、基岩与泥土逐格数量完全一致。

## 3. 限制与未验证项

- **未在 Mac 本机重跑 Windows 445×450 联网塔桥 `.mcworld` 实测**：按用户分工，Windows 端复测与最终集成由 Codex（GPT）执行；本机仅记录并对齐 `eval445Bbox` 常数及剖面审计逻辑。
- **Snappy 压缩 LevelDB**：纯 Node 24 零新依赖解码器支持无压缩（0）、zlib（2）、raw deflate（4，Arnis 默认写入格式）；若读取 Minecraft 官方客户端经 Snappy（1）压缩的存档，会显式报错，后续可按需接入 Rust/WASM Snappy。
- **非主世界维度子区块**：14 字节多维 key 会记录警告并跳过，当前仅解码主世界（维度 0）。
- **未在 Minecraft 客户端实机打开**。
