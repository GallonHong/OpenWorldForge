# P1-14 · Arnis 真实地理输入与验收报告

- 分支：`feature/p1-14-arnis`
- 基线：`origin/main` `c4a00dd13355dfb9ef165e80d364cd41e41aa307`
- 契约：`.agents/contracts/P1-14.md`（地形列与坐标对照 v1）
- 角色边界：本机仅修改 `tools/arnis/`、`docs/qa/P1-14-ARNIS.md`、`.agents/reports/gemini/P1-14.md`；未触碰 `apps/`、`packages/`、`crates/`、`contracts/`、`tools/terrain/`、调度文件或依赖清单。Windows 相关检查与集成交由 Windows 端 Codex（GPT）执行。

## 1. 上游核查与差异记录

- **固定上游**：`louis-e/arnis` `00ca325cf42482c992eb1d1af2af701b695987d3`（`v3.6.0`，`Apache-2.0`，仓库外浅克隆于 `<external>/owf-arnis-ref` 并执行 `cargo build --release --no-default-features`，耗时 `2m 22s`，未提交二进制产物）。
- **塔桥对照**：`ysimonx/3dmr-landmarks` `3ac553079f0c3dfa5572566e074b687f7ef81c4e`（`world/tbr_modele.py`），仅作朝向（`22.65°`）、高程（桥墩 `-4..9 m`、主塔 `8.8..47 m`/塔尖 `65 m`、桥面 `8.6..9.6 m`、高位人行道 `42..46 m`、悬索 `14..44 m`）与材质对照，未复制脚本或模型。
- **直接复用**：相对路径只读动态引入工作区已有 `packages/client/node_modules/nbtify/dist/index.js` 与 `packages/client/node_modules/@zip.js/zip.js/index.js`；未另写 NBT 引擎，未修改 `package.json`。
- **实际二进制参数探测（`probe`）发现的差异**：
  1. `arnis 3.6.0` 实测共 `153` 个 `--*` 参数；`--world-name` 仅适用于 `--one-world`，普通模式传递会报错退出（`Error: --world-name only applies to --one-world.`），因此 `tools/arnis/runner.mjs` 仅在 `--one-world` 场景外省略该参数。
  2. 12 月运行默认启用圣诞装饰；离线/确定性运行已显式传入 `--christmas off`。
  3. **真实限制**：`src/land_cover/mod.rs:469` 与 `src/main.rs:198` 在 `bbox` 位于 `-60°..+84°` 时即使传 `--mode geo-only --offline --overture=false --canopy-height=false --measured-heights=false --measured-trees=false --measured-roofs=false --no-3d`，仍会因缺少 ESA WorldCover 2021 缓存瓦片而退出码 `1`（无单独 CLI 开关关闭 `land_cover`）。真实生成测试在保留本地 `--file`、`--mode geo-only`、`--no-3d`、`--christmas off` 且关闭 Overture/Canopy/Measured 的前提下，不传 `--offline` 让缺失的海洋/离线瓦片快速回退到平坦地面。
  4. `arnis` 要求 `--output-dir` 事先存在（`runner.mjs` 自动在临时隔离目录中创建 `stagingOut`）。

## 2. 模块清单（`tools/arnis/`）

| 文件 | 职责 |
| --- | --- |
| `upstream.mjs` | 固定 Arnis `00ca325c` 与塔桥 `tbr_modele.py` 规格、`TOWER_BRIDGE_SPEC`（`way 378541210`、`Q83125`、`3DMR 122`）、缺模型诚实评估 |
| `validate.mjs` | 严格参数白名单、`min_lat,min_lng,max_lat,max_lng` 有序 bbox、预算、`groundLevel`、路径穿越/玩家存档保护、覆盖保护、`.osm`/Overpass JSON 解析与 SHA-256 |
| `sample.mjs` | 无时间戳确定性原创离线河段/桥面/道路/建筑样本（`.osm` XML 与 Overpass JSON）及塔桥离线小样本 |
| `columns.mjs` | P1-14 v1（`schema: 1`）3×2 负坐标契约校验与保守体素→地形列提取器（绝不把悬空桥面或屋顶当地面；水下缺固体床底记 `null` 并诊断） |
| `verify.mjs` | 三层证据（`cli_started` / `files_found` / `semantic_readback`）：Java `.mca` 4 KiB 扇区表 + `zlib` + `nbtify` + `BigInt` 非跨边界解包；Bedrock `.mcworld` ZIP + `level.dat` 小端 NBT + `db/` 存在性校验 |
| `runner.mjs` | `spawn(..., { shell: false })` 参数数组、POSIX 进程组超时/取消回收、临时目录隔离、版本/参数探测、分离确定性摘要与运行时间戳的清单 JSON |
| `cli.mjs` | 独立 Node 24 CLI：`plan`（默认只读）、`sample`、`run`（需显式 `--execute`）、`verify`、`probe` |
| `arnis.test.mjs` | 8 项 `node --test` 自动化测试（模拟进程与真实 Arnis 结果严格分开） |
| `NOTICE.md` | Apache-2.0 / ODbL / 3DMR / 复用包归属声明 |

## 3. 实测证据（真实 Arnis `00ca325c` 在 Mac 本机执行）

所有输出均生成于仓库外临时目录，验证后已清理，未提交任何二进制世界文件或缓存。

### 3.1 原创离线样本 → Java Anvil（`river.osm`，`sha256: 8d6457e1...`）

- 生成与语义回读：`ok: true`，`evidence: { files_found: true, semantic_readback: true }`
- `level.dat`：`LevelName = "Arnis World 1"`，`DataVersion = 4189`（1.21.4），`Spawn = [1, -59, 1]`
- 区域统计：`1` 个 `.mca`，`63` 个区块，`1,512` 个子区块，`49,493` 个非空气方块，`34` 种方块，`bounds: [0,-64,0]..[133,-47,111]`
- 要素统计：`water: 2,415`、`roads: 2,695`、`buildings: 2,024`、`grassOrGround: 26,697`
- **重放确定性**：两次独立运行语义 `outputDigest` 完全一致：`f8df3b134a83e39b329ffcbc5c956b4211fe75f3ef852a1c560c570e21cbff7c`
- **河段+桥区地形列提取**（`origin: [50, 48]`, `size: [32, 16]`）：`waterCols: 207`、`unknownGroundCols: 0`，河床固体完整可读

### 3.2 原创离线样本 → Bedrock `.mcworld`

- 生成与回读：`ok: true`，`112,994` 字节，`sha256: 42422c5cdf82bbb9091df9b751366537a9b314ea45752ab1b119e06c215c88ac`
- ZIP：`8` 条目；`levelname.txt = "Arnis World: Unknown Location"`
- `level.dat` 小端 NBT（剥离 8 字节头）：`StorageVersion = 10`，`Spawn = [66, -59, 55]`，`levelError: null`
- `db/`：`db/000001.ldb`、`db/CURRENT`、`db/MANIFEST-000002`（`subchunkDecoded: false`，如实标注当前 Node CLI 未接入完整 LevelDB 子区块解码器）

### 3.3 伦敦塔桥 1 格/米离线样本与 768×768 评估

- **1 格/米离线样本**（`way 378541210`、`Q83125`、`3DMR 122`，`bbox: 51.50435,-0.07725,51.50675,-0.07345`）：`263.01×266.87 m`，`289` 区块，`226,385` 个非空气方块，`41` 种方块，`water: 61,482`、`roads: 11,993`、`buildings: 6,640`
- **地标评估**：`landmarkRestored: false`，`modelStatus: "skipped_no_3d_flag"`。严禁以通用 OSM 桥梁冒充塔桥地标已还原。
- **768×768 评估计划**（`51.50209,-0.08088,51.509,-0.0698`）：估算 `766.87×768.36 m`（`767×769 = 589,823` 格占地），在默认预算上限（`1024×1024 m` / `1,500,000` 格）内。

## 4. 可复核命令

```sh
node --test tools/arnis/arnis.test.mjs
node tools/arnis/cli.mjs verify --columns
node tools/arnis/cli.mjs plan --preset tower-bridge --eval-768
node tools/arnis/cli.mjs sample --out /tmp/river.osm
node tools/arnis/cli.mjs probe --bin ../owf-arnis-ref/target/release/arnis
```

## 5. 已知限制与未验证项

1. Arnis `00ca325c` 在 `-60°..+84°` 严格 `--offline` 模式下仍强校验 ESA WorldCover 2021 缓存瓦片，缺少无土地覆被纯离线 CLI 开关；未缓存时 `--offline` 会按设计以退出码 `1` 报错。
2. Bedrock `.mcworld` 已完成 ZIP、`levelname.txt`、`level.dat` 与 `db/` 文件存在性回读，尚未接入完整 LevelDB 子区块方块解码。
3. 伦敦塔桥 `3DMR 122` 未联网拉取，因此 `landmarkRestored` 严格保持 `false`。
4. 未在 Minecraft Java / Bedrock 客户端实机打开生成存档；Windows 端测试与 CI 由 Codex（GPT）负责。

## Windows 独立复测

在 Gemini 提交 `4c72b0b` 上运行 `node --test tools/arnis/arnis.test.mjs`，首次 7/8 通过。Windows 无法直接运行测试里的 POSIX 脚本，同步启动失败又触发了未初始化的定时器引用。现使用 Node 作为跨平台模拟进程，原样传递 Arnis 参数和中文路径。运行器在启动前初始化清理状态，取消信号也覆盖版本探测。回读不通过时保留失败证据，只清理临时目录。既有目标只能移除仍为空的目录。

复测 8/8 通过。覆盖同步失败、预先取消、运行中取消、进程超时、覆盖保护、无效产物不发布、合成 Java 区域与基岩存档回读。未在 Windows 运行真实 Arnis 二进制或加载塔桥模型。Mac 上的真实工具记录与本次模拟进程验证分开计数。
