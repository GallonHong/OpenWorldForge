# W08 / W09 独立世界副本

## 入口和拒绝条件

- [客户端](../../packages/client/src/world-export/index.ts) 使用当前选择的目录、ZIP 或 .mcworld，通过现有来源索引和工程身份校验。每段最多 4 MiB，传输时由两端独立计算 SHA-256，传输后再次读取所有成员。支持目录中的大文件，归档内任一成员展开上限为 128 MiB。只复制含唯一 level.dat 的世界根及其下所有文件。
- [桌面命令](../../apps/desktop/src-tauri/src/world_export.rs) 从同一 Rust Editor 获取有效历史的净修改。前端无法指定输出路径或提交替换方块。预览未提交、工程或来源变更、超过 65,536 个净改格、改动方块实体或附加层、来源页不符时拒绝。工程保存、撤销历史与副本相互独立。
- [暂存与发布](../../crates/session/src/editing/world_export/stage.rs) 在文档目录的 OpenWorldForge/Exports 下预检可用空间。拒绝已存在世界的子目录、链接、歧义路径、重复或乱序成员。写入独立暂存目录，逐文件核验，对照原始页和导出结果，最终核对工程令牌与修订。成功后仅发布在新建的唯一目录内，失败、取消和过期时不发布。选中来源只通过 File 快照读取，无法代替游戏关闭或系统级排他锁检查。
- [Java](../../crates/session/src/editing/world_export/java.rs) 修改含现代 sections 的主世界区域，支持区块压缩 1、2、3。要求数据版本与来源一致，范围 2860 至 4189。3465 按 Java 1.20.1 目录校验，其他版本仅基础方块，尚未逐版本做游戏验收。旧格式、外置记录、缺页、扇区重叠和未完成区块不放行。仅在副本追加重编码区块并更新对应位置表，原有扇区与未改表项逐字节保留。无损 NBT 保留有序字段，修改区块的标准高度图、光照数组和已完成光照标记失效，依赖现代 Java 加载时重建，游戏内表现待实测。
- [基岩](../../crates/session/src/editing/world_export/bedrock.rs) 仅修改有明确来源的持久化 v8/v9 主层。调色板优先使用唯一原始记录，新条目必须满足版本和目录约束。保留附加层原始字节，存在高度记录时限制为已列出的不透明整块互换。沿用 [活动表与 WAL](../../crates/formats/src/world_index/leveldb/world_export.rs)，按 MANIFEST 和所有记录的最大序号追加带 CRC32C 的 WriteBatch，不改旧前缀、SST、清单、其他维度或未知记录。缺少可追加活动日志、运行时调色板、歧义键和无法保真的状态均拒绝。基岩修改限数据库 64 MiB、单项 32 MiB、一次 1,024 个子区块或 16 MiB 补丁，整个副本展开不超过 256 MiB。新 .mcworld 根直接包含 level.dat 和 db/。
- 两平台都用原生世界读取器回读改动区块，逐格比较净改及未改状态，并检查实体原始内容、已知页和附加层。零改动保留全部成员。重打包时按成员解压内容核验，不要求 ZIP 压缩流相同。

## 合成验证

```powershell
cargo test --locked -p owf-session --test world_export
cargo test --locked -p owf-formats --test world_index
pnpm exec vitest run packages/client/src/world-export
node tools/world-export/verify.mjs
```

[Rust 用例](../../crates/session/tests/world_export.rs) 覆盖 Java 跨四区域 16 格改动、箱子与牌子原始实体、含水楼梯、下界和未知玩家文件、再次导出不覆盖、路径逃逸、取消、同页非目标格篡改、撤销过期、两平台零修改。基岩覆盖负 Y、主层修改、第二层水、箱子、未知记录、跨 32 KiB 日志分片与损坏 CRC。客户端另测 ZIP 包装层、目录大文件分段、来源变动及取消和传输失败。

[独立回读](../../tools/world-export/verify.mjs) 仅用[新建的测试目录](../../tests/world-export-fixtures.ts)，调用 Rust 导出，再用 zip.js 与既有 Arnis 对照工具读取归档和 WAL。实测 4 个成员、4 条活动记录。两个指定位置从圆石改为金块，另外 12,286 格及非地形记录保持一致。

本轮没有在真实 Java 或基岩客户端进入、退出和重进，没有验证光照实际重建、流体与邻接方块后续更新、第三方扩展运行结果或大存档磁盘峰值。上述结果仅证明限定输入下的工具回读。
