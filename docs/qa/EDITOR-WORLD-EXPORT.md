# W08 / W09 独立世界副本

## 入口和拒绝条件

- [客户端](../../packages/client/src/world-export/index.ts) 使用当前选择的目录、ZIP 或 .mcworld，通过现有来源索引和工程身份校验。每段最多 4 MiB，传输时由两端独立计算 SHA-256，传输后再次读取所有成员。支持目录中的大文件，归档内任一成员展开上限为 128 MiB。沿用打开世界时的归档根选择，仅复制归属该世界的文件。多世界 ZIP 内的同级世界和带独立 level.dat 的嵌套备份均排除。
- [桌面命令](../../apps/desktop/src-tauri/src/world_export.rs) 从同一 Rust Editor 获取有效历史的净修改。前端无法指定输出路径或提交替换方块。预览未提交、工程或来源变更、超过 65,536 个净改格、改动方块实体或附加层、来源页不符时拒绝。工程保存、撤销历史与副本相互独立。
- [暂存与发布](../../crates/session/src/editing/world_export/stage.rs) 在文档目录的 OpenWorldForge/Exports 下预检可用空间。拒绝已存在世界的子目录、链接、歧义路径、重复或乱序成员。写入独立暂存目录，逐文件核验，对照原始页和导出结果，最终核对工程令牌与修订。成功后仅发布在新建的唯一目录内，失败、取消和过期时不发布。选中来源只通过 File 快照读取，无法代替游戏关闭或系统级排他锁检查。
- [Java](../../crates/session/src/editing/world_export/java.rs) 修改主世界已有区块，保留压缩方式 1、2、3。外置记录、缺页、扇区重叠和明确未完成的区块不放行。仅在副本追加重编码区块并更新对应位置表，原有扇区与未改表项逐字节保留。现代 sections 要求数据版本与来源一致，范围 2860 至 4189。3465 按 Java 1.20.1 目录校验，其他现代版本仅基础方块。
- [基岩](../../crates/session/src/editing/world_export/bedrock.rs) 仅修改有明确来源的持久化 v8/v9 主层。调色板优先使用唯一原始记录，新条目必须满足版本和目录约束。保留附加层原始字节，存在高度记录时限制为已列出的不透明整块互换。沿用 [活动表与 WAL](../../crates/formats/src/world_index/leveldb/world_export.rs)，按 MANIFEST 和所有记录的最大序号追加带 CRC32C 的 WriteBatch，不改旧前缀、SST、清单、其他维度或未知记录。缺少可追加活动日志、运行时调色板、歧义键和无法保真的状态均拒绝。新 .mcworld 根直接包含 level.dat 和 db/。
- 两平台都用原生世界读取器回读改动区块，逐格比较净改及未改状态，并检查实体原始内容、已知页和附加层。零改动保留全部成员。重打包时按成员解压内容核验，不要求 ZIP 压缩流相同。

## 旧版 Java 与可恢复范围

[Level.Sections 适配](../../crates/session/src/editing/world_export/java/legacy.rs) 按区块自己的 DataVersion 判断，允许已升级存档中保留旧区块。修改区块版本不能高于存档版本，不补写缺失区块或把未知页当空气。原始 NBT 中的实体、附加字段和群系等保留在副本。旧版读取器对方块实体仅登记保护位置，因此单凭离线工程无法重建这些载荷，完整导出必须重新提供原存档。

| 原区块 | 可写边界 |
| --- | --- |
| 1.12、1.12.1、1.12.2 | 仅 1139、1241、1343。反查读取器已有的数字 ID 表，限定唯一可逆的无属性不透明建材。核对目标格原 Blocks、Data、Add 后只写一字节和对应半字节。歧义映射、扩展编号、增删实体或改变遮光均拒绝。 |
| 1.13 至 1.15.2 | 1519 至 2230。以连续位存储 Palette 和 BlockStates，跨 64 位字接续。1.13 只允许列明的不透明整块互换。 |
| 1.16 至 1.17.1 | 2566 至 2730。每个 64 位字末尾留空。两种布局均按实际调色板长度核对索引数量，拒绝与声明版本不符的布局。 |

1.14 起已知页内的基础建材、普通玻璃和空气可在允许范围内互换。旧版整块等遮光互换保留原高度图与光照。需要重新计算时，只清除受影响区块的标准高度图条目、区段光照和完成标记，保留扩展字段。现代版沿用原有失效方式。实际光照重建仍需进入游戏验证。

## 基岩暂存与中断

数据库最多 4,096 个文件，每个最多 32 MiB，补丁最多 1,024 个子区块和 16 MiB，整个副本追加后展开不超过 256 MiB。桌面导出复用分段快照索引，生成补丁和核对原页共用第一次活动记录扫描。前后快照及分片 WAL 所需的连续值暂存到独立文件，主层索引按每格 2 字节保留。旧的内存接口仍受 64 MiB 限制。导出前按原始大小的 5 倍另加 96 MiB 预检修改副本空间，未修改时按 2 倍另加 16 MiB。

每 256 KiB 复制、打包或回读时检查取消。旧任务一旦开始核验即不能重新接收片段或再次准备。中断后销毁暂存，重新导出从原件开始。发布前重新核对任务、工程令牌和修订。进程被强制结束时不保证能回收未发布的临时文件。

## 合成验证

```powershell
cargo test --locked -p owf-session --test world_export -- --include-ignored --skip generated_bedrock_bridge
cargo test --locked -p owf-formats --test world_index --test legacy_anvil
pnpm exec vitest run packages/client/src/world-export
node tools/world-export/verify.mjs
```

[Rust 用例](../../crates/session/tests/world_export.rs) 覆盖 Java 跨四区域 16 格改动、箱子与牌子原始实体、含水楼梯、下界和未知玩家文件、再次导出不覆盖、路径逃逸、取消、同页非目标格篡改、撤销过期、两平台零修改。基岩覆盖负 Y、主层修改、第二层水、箱子、未知记录、跨 32 KiB 日志分片与损坏 CRC。客户端另测 ZIP 包装层、目录大文件分段、来源变动及取消和传输失败。

[旧版合成区块](../../crates/session/tests/world_export/legacy.rs) 覆盖 1139、1241、1343、1519、1631、1976、2230、2566、2586、2724、2730。负区块内调色板从 16 扩至 17 项，对照跨字和补齐后的位分布，保存工程重开后再导出，另覆盖五位索引二次导出和版本冲突拒绝。[基岩中断与容量用例](../../crates/session/tests/world_export/staging.rs) 通过 4 MiB 片段发送三份各 22 MiB 的自制活动日志，解包逐块比较旧前缀，只允许最后一份追加。另在追加后、核验新数据库时中断，检查无法发布、暂存清空和全新任务成功。

Windows 单独运行上述 66 MiB 用例，调试版 Rust 测试进程的 PeakWorkingSet64 记录到 68,669,440 字节，约 65.5 MiB。包含测试数据构造、分片、导出与回读，不含浏览器或图形界面。日志每个 32 KiB 块带一条小记录和零填充，不能据此推断密集地形库或 256 MiB 上限下的峰值。

[独立回读](../../tools/world-export/verify.mjs) 仅用[新建的测试目录](../../tests/world-export-fixtures.ts)，调用 Rust 导出，再用 zip.js 与既有 Arnis 对照工具读取归档和 WAL。实测 4 个成员、4 条活动记录。两个指定位置从圆石改为金块，另外 12,286 格及非地形记录保持一致。

本轮没有在真实 Java 或基岩客户端进入、退出和重进，没有验证光照实际重建、流体与邻接方块后续更新、第三方扩展运行结果或大存档磁盘峰值。上述结果仅证明限定输入下的工具回读。


## 独立读取器复核 W08 / W09

[离线入口](../../tools/world-export/readback.py) 仅接收本机工具参数。它在新临时目录运行[合成夹具](../../crates/session/tests/world_export/external.rs)，经过实际 `Editor` 修改、工程序列化、重开、`WorldExport::prepare` 与 `publish`。随后由 [Chunker 回读程序](../../tools/world-export/ChunkerReadback.java) 检查导出副本。验证前后核对输入与输出的文件清单和 SHA-256。脚本不接收现有世界路径，不联网下载工具，不启动游戏或网络服务。

复测需要本机可信的 Chunker CLI JAR、JDK 17、Python 3、当前工作区的离线 Rust 依赖。`OWF_CHUNKER_JAR` 指向现有 JAR，`--java` 和 `--javac` 可指定本机可执行文件。安装过 nbtlib 时，附加 `--nbtlib` 可执行第二条 Java 读取路径。

```powershell
python -B tools/world-export/readback.py --chunker "$env:OWF_CHUNKER_JAR"
python -B tools/world-export/readback.py --chunker "$env:OWF_CHUNKER_JAR" --nbtlib
```

本次使用 Chunker 1.21.0（`main-50aaf6d`，JAR SHA-256 为 `63148e587f5ee5a2ca7ebae1079b235c82ae4d1eff8f7a8a8a3398332513dda6`）、Temurin 17.0.19 与 nbtlib 2.0.4。只调用本机公开类，未将第三方代码、JAR、游戏文件或素材打包进 OWF。

| 输入 | 第三方读取与独立比对 |
| --- | --- |
| Java 1.12 系列，DataVersion 1139、1241、1343 | Chunker 的 `MCAReader.readColumn` 读取负 X 区块。逐格比较 Blocks、Data、Add，核对目标金块、相邻半字节与扩展 ID。 |
| Java 1.13–1.17，1519、1631、1976、2230、2566、2586、2724、2730 | 同一读取器解压并读 NBT。用独立索引计算检查调色板从 16 增至 17，包含旧式跨 64 位字及新版字尾补齐。 |
| Java 现代样本，2860、3120、3465、3955、4189 | 读取 `sections[].block_states`。以上 16 份分别检查 4,096 格，每份仅指定一格改变，原箱子字段和位置保留，另外两个维度的区域文件与 level.dat 逐字节不变。nbtlib 另行检查全部 16 组 level.dat、区域头、压缩记录和目标状态。 |
| 基岩版 v8/v9 LevelDB | 在原始输入与 .mcworld 解包结果的额外临时副本上，用 Chunker 所带、支持 ZLib 的 IQ80 LevelDB 实际打开、关闭、重开。启用校验和检查，8 个逻辑键全部可读。Chunker 读取小端调色板和箱子 NBT，另按 XZY 顺序独立比对 24,576 个层内位置。除负 Y 的一格修补、跨 v9/v8 区块放置的两个素材方块外，24,573 格保持一致。X=16 的素材孔洞原圆石、第二层水、箱子、两个其他维度、未知记录和测试玩家记录保留。导出仅追加活动日志，原前缀未变。 |

这里的 Java 区块和基岩数据库是覆盖格式边界的最小合成样本。第三方库负责读取文件与数据库，测试程序负责比较坐标、状态和不变量。结果没有验证游戏世界初始化、DataFixer 转换、光照重算、流体更新、客户端导入或退出重进，不代表版本范围内所有区块、游戏机制和附加包兼容。
