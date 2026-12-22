# P1-WORLD-02 · 从方块状态到可回读的调色板页

第二轮由 Gemini 负责 Rust 方块页，Codex 同时开发 P1-04 视口导航。目标是用真实三维坐标构造、修改和重建一页建筑数据。交付公开库接口、自动化测试、可运行示例与实测记录。按以下四个里程碑连续开发，分别提交，每步带测试。

## 起点与范围

从包含本任务书的最新 `origin/main` 建 `feature/world-palette`。阅读 [协作约定](../../AGENTS.md)、[架构](../ARCHITECTURE.md)、[编辑契约与 A01](../CONTRACTS.md)、[现有网格](../../crates/world/src/grid.rs)和对应测试。沿用 Rust stable 和标准库。

- 新增 `crates/world/src/block.rs`、`crates/world/src/palette.rs`、`crates/world/tests/palette.rs`、`crates/world/examples/palette_roundtrip.rs`、`docs/qa/P1-WORLD-02.md`。可在 `crates/world/src/palette/` 拆分子模块。在 `crates/world/src/lib.rs` 仅增加模块导出。
- 复用 `grid::{split, join, PAGE_VOLUME, SparseGrid}`。保持已有接口、依赖、锁文件、CI、会话、编辑器和同学的 A01 文档不变。
- 范围为普通整块、显式空气、未知格和内存快照。流体、方块实体、文件格式暂不接入。保护区、版本、预览、撤销和事务留给 Codex。

## 1 · 有类型的方块状态

在 `block` 模块提供 `BlockState`、`PropertyValue` 和明确的构造错误。支持带命名空间的 ID、无属性方块、显式 `minecraft:air`，属性至少覆盖 Bool、Int(i32)、String。拒绝缺失或空命名空间、空路径、含空白的 ID、空属性名与重复属性名。输入必须能表达重复项。保留合法自定义命名空间和属性。

属性顺序不影响相等性和哈希。整数 1、布尔 true 与字符串 "1" 必须是不同状态。提供只读访问器和空气构造方式。状态不含坐标或调色板编号。

## 2 · 单页调色板

实现 `palette::PalettePage`。新页含 4096 个未知位置，按上一轮索引顺序定位。支持新建、查询、覆盖、移除、已知格数和有效状态数。用 Result 区分越界错误和有效未知格，用 Option 区分未知与空气。写入或移除返回旧值。读取不分配条目，重复写入同值不改变计数。

格子只保存局部索引。同页相同状态共享一条记录。覆盖和移除更新引用数，最后一个引用消失后释放或复用槽位。填满 4096 种状态后仍能替换一格。避免单格写入时复制整页或扫描全部位置。不同页的编号不能用于跨页相等判断。

## 3 · 批处理、整理与内存快照

- 批量接口以页内索引和可选目标状态为输入。空批次无变化，同索引同值去重，不同值或任一越界整批拒绝。错误时逐格内容和统计量均不变。返回真正变化的格数。规则只用于本模块。
- 整理时清除废弃槽位。导出独立快照，包括状态表和 4096 个位置的索引。按局部序号从小到大首次遇到的顺序生成规范状态表。未知标记不能挤占 4096 种有效状态容量。等价内容即使写入顺序不同，快照也要相同。
- 从快照恢复时拒绝错误长度、悬空引用、重复状态、过多条目等畸形输入。提供可测试的错误类型。损坏输入不得触发 panic 或留下部分写入。仅供内存往返，不制定磁盘格式。

## 4 · 验收、示例与成本

1. 通过公开 API 测试上述行为，覆盖索引 0、4095、4096、u16 极值、全未知、全空气、4096 种不同状态、单格反复替换超过 65536 次和空槽复用。打乱同一批输入顺序检查结果及拒绝行为。
2. 用固定种子生成可重复的操作序列，对照 `Vec<Option<BlockState>>` 完成至少 10000 次混合读写、删除、批处理和快照往返。定期逐格比较，报告首个差异的种子、步骤、坐标和前后值。无需新增随机库。
3. 示例按 A01 填充商铺边界内的空气和三个方块，边界外保持未知。展示 [2,6,0] 从石砖到圆石的存储变化并回读，不宣称验证了编辑授权。另用负坐标和跨页样本，经 split 分组、每页往返、join 还原，逐格对照 SparseGrid。
4. 在 `docs/qa/P1-WORLD-02.md` 报告环境、命令、接口与复杂度。用 Release 示例分别测空页、单材质页、16 种状态和 4096 种状态的读写与回读。写清规模、次数和统计口径。区分索引字节、堆内存估算和实际测量，勿用 size_of 代替全部堆内存，勿设机器相关耗时门槛。

## 交接

```sh
cargo fmt -p owf-world -- --check
cargo clippy --locked -p owf-world --all-targets -- -D warnings
cargo test --locked -p owf-world -p owf-session
cargo test --release --locked -p owf-world
cargo run --release --locked -p owf-world --example palette_roundtrip
git diff --check
git diff --cached --check
```

完整环境补跑 `pnpm check`。核对与主线差异后推送 `feature/world-palette`，不要自行合并或强推。交接给 Codex 时附分支、提交号、示例输出、实测结果、未验证范围与接口疑问。无写入权限时保留本地提交并导出补丁。
