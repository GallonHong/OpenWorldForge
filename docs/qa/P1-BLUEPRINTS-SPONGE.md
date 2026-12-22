# P1-09 · Archivox Sponge 适配验证

## 分工和来源

基线为 [Archivox 2.0.2](https://github.com/ariamather/Archivox/tree/d3df54cf229ef47166b48de3a71d542ad08c44e6)。直接复用 [Sponge 读写](../../packages/client/src/archivox/index.ts)、[v1/v2 升级](../../packages/client/src/archivox/sponge-legacy.ts)、[NBT 限额](../../packages/client/src/archivox/nbt-limits.ts)和 [exchange-common](../../packages/client/src/archivox/exchange-common.ts)。来源和文件级改动见 [THIRD_PARTY.md](../../THIRD_PARTY.md)。不依赖本机 Archivox 路径或 Studio。

- [客户端适配](../../packages/client/src/blueprints.ts)经 fileInput 按需加载。原始 Gzip 和临时调色板数据由 [Rust 接口](../../crates/session/src/editing/schematic.rs)校验范围并送入现有 Editor。格子状态保持 Java 文本类型。结构空位不可写，带方块实体格不能被复制或覆盖。
- 工程保存仍为 OWE1，原始输入只存 Gzip，重开后重新解码并回放历史。与基岩结构共用 net_changes，不从网格取数据。客户端在完整原始文档上应用提交差异，调用 encodeSchematic 写出 v3 后再次 decodeSchematic，核对尺寸、偏移、版本、全部方块、方块实体及其他 NBT 数据。没有净修改时直接保留原始字节。
- 文件保存由 Rust 检查令牌、会话类型、待提交状态、压缩标志和大小，独占创建导出副本。限制见[编辑指南](../EDITING.md)和[协议](../CONTRACTS.md)。没有扩展到 Java 区域回写、Java 与基岩转换或游戏内验证。

## 可复核的验证

1. 在固定版本 Archivox 工作区安装锁定依赖后运行 `node --test packages/schematic/test/schematic.test.mjs packages/schematic/test/exchange.test.mjs packages/schematic/test/java-structure.test.mjs`。本机 Node 24 的 28 项通过。这是上游选定测试，非完整上游套件。
2. 本仓库运行 `pnpm exec vitest run packages/client/src/archivox packages/client/src/blueprints.test.ts` 和 `cargo test --locked -p owf-session editing::schematic`。覆盖非对称尺寸、无修改、重读、实体、未知格、越界和无效索引。自制样本在测试内生成。
3. Windows 上执行 `pnpm build` 后运行 `pnpm exec playwright test --project=desktop -g "use Archivox"`。三格原木的偏移为 [-17,70,-3]，中格改朝东橡木楼梯，保存工程、重开、撤销重做、导出回读。再打开损坏文件，保留上一份有效场景。
4. 本机额外使用上游检出目录的 packages/schematic/test/fixtures 下 sponge-v1-reference.schem 和 worldedit-v2.schem。用桌面版尝试删除 [0,3,-2] 的箱子，均被拒绝。把 [-3,2,-4] 石头改玻璃后导出，由上游原始解码器重开，v3 尺寸均为 4×3×5，偏移 [-3,2,-4]，数据版本分别为 1631 和 3465。未改箱子数据、楼梯状态、群系与实体对照通过，原始夹具未纳入仓库。
5. 旧版升级中 Byte Array 的内存视图可能由 Uint8Array 变为 Int8Array，列表可附 NBT 类型符号。初次直接比较 JavaScript 对象会失败，改用同类型序列化后的 NBT 字节比较。v2 样本另做完整解压字节对照，与相同修改的上游写出结果一致。

## 多格式联调

合入 [Gemini 的适配模块](P1-BLUEPRINTS-01.md)后，用同一入口处理 Java 模板与 Litematica。原始容器使用 extraRoot，避免把额外格式的根错误传给 Sponge 编码器。本机 Windows 通过两种格式的编辑、保存、重开、导出、回读测试。校验样本含稀疏模板、负向多区域与间隙。

独立运行 `node packages/client/src/archivox/extra/bench-and-fuzz.mjs`，1,200 组通过。用 `node packages/client/src/archivox/extra/upstream-compare.mjs --upstream <上游目录>` 对照上游。标准 Java 1.20.1 和负向多区域样本完全匹配。三组差异来自未引入 Java 方块目录后的警告、缺版本时的处理和非法 Litematica 版本限制。桌面同格式保存保留原容器，低层转换器可接受的输入不代表桌面允许有损写出。没有运行游戏或模组客户端。
