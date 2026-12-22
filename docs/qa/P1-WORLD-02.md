# P1-WORLD-02 验收与实测记录

本报告记录 `feature/world-palette`（基于 `origin/task/p1-world-02` / `0918214`）在纯 Rust 标准库范围下的实现、自动化测试、可运行示例与 Release 实测结果。不涉及编辑授权、保护区、事务历史、持久化文件格式或桌面 UI 验证。

## 1. 测试环境

| 项目 | 值 |
| --- | --- |
| 操作系统 | macOS 26.6（arm64） |
| CPU | Apple M2 Max |
| Rust 工具链 | `rustc 1.100.1 (20ddd0171 2026-11-25)` |
| LLVM | `23.1.5` |
| Host | `aarch64-apple-darwin` |
| 依赖约束 | 仅 Rust 标准库（无新增依赖、无 `unsafe`、`--locked`） |

## 2. 执行命令

```sh
cargo fmt -p owf-world -- --check
cargo clippy --locked -p owf-world --all-targets -- -D warnings
cargo test --locked -p owf-world -p owf-session
cargo test --release --locked -p owf-world
cargo run --release --locked -p owf-world --example palette_roundtrip
git diff --check
git diff --cached --check
```

## 3. 公共接口与复杂度

| 模块 / 接口 | 说明 | 时间复杂度 |
| --- | --- | --- |
| `block::BlockState::with_properties` | 从键值对序列严格构造；拒绝非法 ID、空白、空键及重复键（`DuplicatePropertyKey`） | `O(k log k)`（`k` 为属性数） |
| `palette::PalettedPage::try_get` | 越界返回 `Err(PageIndexError)`，有效未知格返回 `Ok(None)`，不分配 | `O(1)` |
| `palette::PalettedPage::try_remove` | 越界返回 `Err(PageIndexError)`，更新占用计数与引用计数；废弃项保留至 `compact` | `O(1)` |
| `palette::PalettedPage::active_state_count` | 返回当前仍有槽位引用的有效状态数（区别于含废弃项的 `palette().len()`） | `O(1)` |
| `palette::PalettedPage::insert` | 同值写入走快速路径（不改计数）；新值命中废弃项直接复用；满 4096 项时自动 `compact` | 均摊 `O(1)`（满容触发时 `O(4096)`） |
| `palette::PalettedPage::apply_batch` | 先校验并去重全部 `(index, Option<T>)`，越界或冲突整批拒绝且零副作用，返回真实变更格数 | `O(m log m)`（`m` 为批次长度） |
| `palette::PalettedPage::compact` | 按槽位 `0..4096` 首次出现顺序重建规范活跃表，回收废弃项 | `O(4096)` |
| `palette::PalettedPage::to_snapshot` / `from_snapshot` | 只读导出规范 `PageSnapshot<T>`；恢复时校验槽位数、表长、重复项与悬空引用 | `O(4096)` |
| `palette::PalettedPage::to_packed_snapshot` / `from_packed_snapshot` | 4096 位已知掩码（64 × `u64`，LSB-first）+ 跨 `u64` 边界紧凑位流索引（`bit_width` 为 `0..=12`） | `O(4096)` |

### 位压缩索引布局

- `known_mask`：固定 `KNOWN_MASK_WORDS = 64` 个 `u64`（4096 位，LSB-first）。槽位 `i` 已知当且仅当 `(known_mask[i / 64] >> (i % 64)) & 1 == 1`。
- `bit_width`：与 `Palette::bit_width()` 一致——表长 `0` 或 `1` 时为 `0`，表长 `2..=4096` 时为 `(len - 1).ilog2() as u8 + 1`（最高 `12`）。
- `packed_indices`：长度固定为 `64 * bit_width` 个 `u64`（`bit_width == 0` 时为空）。跨 `u64` 边界的编号低位存放在 `word[w]` 的高位，高位存放在 `word[w + 1]` 的低位；未知槽位写入 `0`。
- 局部 ID 仅在当前页/当前快照内有效，不可跨页复用。

## 4. Release 示例与实测数据

`cargo run --release --locked -p owf-world --example palette_roundtrip` 输出摘要：

- **A01 商铺单页存储回读**（仅验证存储层，不含编辑授权或保护区校验）：
  - 包围盒 `[0,0,0]..=[8,9,8]` 填入 `810` 格（其余 `3286` 格保持未知 `None`）。
  - `[2,6,0]` 从 `minecraft:stone_bricks` 替换为 `minecraft:cobblestone`，经过 `PageSnapshot` 与 `PackedPageSnapshot` 往返均逐格一致。
  - 活跃状态数：`4`，`bit_width`：`2`，索引字节数：`1536 B`。
- **负坐标与跨页 `SparseGrid` 对照**：
  - `7` 个样本跨越 `6` 页（含 `[-1, 16, -17]`、`[-16, -1, -1]`、`[i32::MIN, 0, i32::MAX]`），经 `split` 分组、每页位压缩往返、`join` 还原后与 `SparseGrid` 逐格一致。

### 单页 Release 耗时与内存口径（单次均值，不设机器相关阈值）

| 场景 | 活跃状态数 | `bit_width` | 轮次 | `write`（新建并写入 4096 格） | `read`（4096 次 `try_get`） | `snap_rt`（普通快照往返） | `packed_rt`（位压缩往返） | `idx_bytes` | `size_of` | `est_heap` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 空页 | 0 | 0 | 200 | 1.8 µs | 4.6 µs | 10.3 µs | 8.8 µs | 512 B | 128 B | ~16,384 B |
| 单材质页 | 1 | 0 | 200 | 241.9 µs | 3.6 µs | 91.2 µs | 89.0 µs | 512 B | 128 B | ~16,447 B |
| 16 状态页 | 16 | 4 | 200 | 594.7 µs | 2.8 µs | 241.6 µs | 251.2 µs | 2,560 B | 128 B | ~19,492 B |
| 4096 状态页 | 4096 | 12 | 50 | 1,901.4 µs | 3.0 µs | 2,547.5 µs | 2,484.5 µs | 6,656 B | 128 B | ~847,732 B |

### 内存口径说明

- **`size_of`**：`size_of::<PalettedPage<BlockState>>()` 仅反映栈上句柄大小（`128 B`），**不代表**整页实际内存占用。
- **`idx_bytes`**：`PackedPageSnapshot::index_byte_len()` = `(known_mask.len() + packed_indices.len()) * 8`，仅统计紧凑索引与已知位掩码缓冲（空页与单材质页均仅 `512 B` 掩码，16 状态页 `2,560 B`，4096 状态页 `6,656 B`）。
- **`est_heap`**：示例内估算 `slots (4096 × Option<u16>) + ref_counts + palette entries` 的字节数，**不含** `HashMap` 哈希表桶、`Vec` 冗余容量与系统分配器元数据，仅用于不同材质复杂度间的相对量级对比。

## 5. 测试覆盖摘要

- `crates/world/tests/block_palette.rs`：`BlockState::with_properties` 严格构造与重复键拒绝、保留 `set_property` 覆盖语义、引用计数与废弃项复用、单格覆盖超过 `65,536` 次（`70,000` 次）。
- `crates/world/tests/palette.rs`：索引边界 `0`/`4095`/`4096`/`u16::MAX`、全未知/全空气、打乱批次顺序与冲突/越界零副作用、规范快照与畸形输入拒绝（槽位数/表长/重复项/悬空 ID/`known_mask` 长度/`bit_width`/`packed_indices` 长度）、`0/1/2/3/5/8/11/12` 位跨 `u64` 往返及越界解码 ID。
- 固定种子差分测试（`seed=0x2026_1222_5EED_0002`）：对照 `Vec<Option<BlockState>>` 模型执行 `12,000` 次混合读写、移除、批处理、整理、普通快照与位压缩快照往返，每 `500` 步及结束时逐格核对，失败时输出种子、步骤、坐标与前后值。

## 6. 未验证范围与遗留说明

- 本轮仅在 macOS arm64 环境执行 Rust 单元测试、集成测试、Release 测试与示例，未在 Windows MSVC 或完整桌面环境运行 `pnpm check`、`apps/desktop` 或 Playwright E2E。
- 尚未包含磁盘/网络二进制序列化格式、Zstandard 压缩、流体层、方块实体及跨页编辑事务。
- 4096 状态最坏情况下，`Palette` 内部 `HashMap` 与 `entries` 双份存储以及 `BlockState` 内 `BTreeMap` 属性堆分配占主导；后续若需进一步降低单页内存，可在存储层或基准实测后评估 `Arc<BlockState>` 或紧凑属性表示。
