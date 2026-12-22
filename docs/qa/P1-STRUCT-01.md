# P1-STRUCT-01 质量与验收报告

- 任务：基岩版 `.mcstructure` 保真读写与安全补丁
- 分支：`feature/bedrock-structure-codec`
- 基线：`adabc00adddca9e8f780a0aa6f14d5cf6b238940`（`feature/voxel-editing`，已包含 `f77ddc7`）
- 模块路径：`crates/formats/src/structure/`（仅在 `crates/formats/src/lib.rs` 增加 `pub mod structure;`）

## 1. 测试环境

- 操作系统：macOS 26.6（arm64，Apple M2 Max）
- 工具链：`rustc 1.100.1 (20ddd0171 2026-11-25)`，LLVM `23.1.5`
- Cargo 路径：`/Users/gallonhong/.cargo/bin/cargo`
- 约束核查：零新增依赖、零 `unsafe`、模块内零文件系统 I/O、未修改现有 `owf_formats::decode` / `Volume` / `nbt.rs` / 锁文件 / CI / UI

## 2. 里程碑提交记录（M1–M10）

| 里程碑 | 提交哈希 | 说明 |
| --- | --- | --- |
| M1 | `b6bcad5` | `feat(formats): add P1-STRUCT-01 limits, error types, and synthetic LE NBT fixtures` |
| M2 | `676c955` | `feat(formats): add bounded lossless little-endian NBT reader and writer` |
| M3 | `5db3bec` | `feat(formats): support plain and zlib-compressed mcstructure wrappers with byte-exact roundtrip` |
| M4 | `c99f795` | `feat(formats): add validated structure coordinate view and dual-layer queries` |
| M5 | `4c31d51` | `feat(formats): add lossless BedrockPaletteEntry and unambiguous palette resolution` |
| M6 | `ba7a298` | `feat(formats): add atomic preflight and copy-on-write patch engine` |
| M7 | `7d833d6` | `feat(formats): add block entity, secondary layer, and unknown metadata protection` |
| M8 | `6333efc` | `feat(formats): add canonical PatchAudit and independent roundtrip verifier` |
| M9 | `2b0f237` | `test(formats): add 30k randomized differential and fault regression suite` |
| M10 | 见 `git log` | `test(formats): add structure_roundtrip release example and P1-STRUCT-01 QA report`（同时将 `StructureLimits::default()` 的 `max_nbt_tags` 调整为 `2_500_000`、`max_total_alloc_bytes` 调整为 `128 MiB` 以匹配 `max_volume = 1_048_576`） |

## 3. 实际执行的验证命令与结果

以下命令均在 `owf-structure` 工作区执行且退出码为 `0`：

1. `cargo fmt -p owf-formats -- --check` — 通过
2. `cargo clippy --locked -p owf-formats --all-targets -- -D warnings` — 通过（0 警告）
3. `cargo test --locked -p owf-formats -p owf-world -p owf-session -p owf-geometry` — 全部通过：
   - `owf-formats`：unit 1 + `structure_codec` 3 + `structure_m1` 1 + `structure_nbt` 2 + `structure_patch` 4 + `structure_random` 2 = **13 passed, 0 failed**（doc-tests 0）
   - `owf-geometry`：**4 passed, 0 failed**（doc-tests 0）
   - `owf-session`：**7 passed, 0 failed**（doc-tests 0）
   - `owf-world`：unit 12 + `block_palette` 12 + `grid` 9 + `palette` 5 + `tools_acceptance` 2 + `tools_cancel` 2 + `tools_core` 6 + `tools_ops` 5 = **53 passed, 0 failed**（doc-tests **19 passed**）
4. `cargo test --release --locked -p owf-formats` — **13 passed, 0 failed**（其中 30,000 次随机差分测试 `differential_30000_randomized_structure_operations` 用时 `0.49s`）
5. `cargo run --release --locked -p owf-formats --example structure_roundtrip` — 通过（见第 5 节实测数据）

## 4. 三层验证口径区分

| 层级 | 状态 | 覆盖内容 |
| --- | --- | --- |
| 单元测试 + 30k 随机差分回归 | 已通过 | 12 种 NBT Tag 与 IEEE-754 位模式、字段顺序、Plain/Zlib 无修改字节级往返、双层与负坐标边界、`i32` 溢出、调色板歧义拒绝、原子预检/取消/并发冲突、方块实体/次层/未知元数据保护、截断/尾字节/重复键/压缩炸弹回归 |
| 独立 `owf_formats::decode` 可见子集交叉校验 | 已通过 | `verify_patch_roundtrip` 在完成完整无损 NBT 字段对比后，额外调用现有只读预览适配器 `owf_formats::decode` 核对非空气可见子集（如示例 `structure_roundtrip` 输出 `预览子集核对=3`） |
| Minecraft 基岩版客户端实机导入验证 | **未执行** | 本轮未在真实 Minecraft Bedrock 客户端导入导出结果，也未使用游戏导出的真实 `.mcstructure` 样本 |

## 5. Release 性能与压缩比实测

来自 `cargo run --release --locked -p owf-formats --example structure_roundtrip`（中位数 / 最慢值，仅记录本机实测数据，不设机器相关通过阈值）：

示例功能演示输出：

- `已安全修改 [1, 0, -1] -> minecraft:cobblestone（未改格校验=15，保留调色板前缀=5，预览子集核对=3）`
- `拒绝破坏箱子实体格: ProtectedCell { at: Some([-2, 0, -1]), reason: "block_entity", message: "coordinate [-2, 0, -1] (index 0) has block_position_data" }`

基准测试结果（`StructureLimits::default()`：`max_volume = 1_048_576`、`max_nbt_tags = 2_500_000`、`max_total_alloc_bytes = 128 MiB`）：

| 用例 | 体积（格） | 原始大小（B） | 压缩比 | `idx_mem` 估算（B） | 解析 中位/最慢（ms） | 补丁 中位/最慢（ms） | 回读 中位/最慢（ms） |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `16^3 Plain` | 4,096 | 16,829 | 1.00x | 16,384 | 0.35 / 1.11 | 0.08 / 0.25 | 0.34 / 1.03 |
| `16^3 Zlib` | 4,096 | 325 | 51.78x | 16,384 | 0.35 / 0.42 | 0.09 / 0.11 | 0.34 / 0.43 |
| `64^3 Plain` | 262,144 | 1,049,021 | 1.00x | 1,048,576 | 21.77 / 22.07 | 5.09 / 7.20 | 21.46 / 23.62 |
| `64^3 Zlib` | 262,144 | 1,329 | 789.33x | 1,048,576 | 20.84 / 21.04 | 4.72 / 4.74 | 20.57 / 21.00 |
| `128x64x128 Sparse` | 1,048,576 | 12,577 | 333.53x | 4,194,304 | 84.12 / 84.12 | 26.17 / 26.17 | 83.98 / 83.98 |

## 6. 最小可编译集成示例（供 Codex 调用）

```rust
use owf_formats::structure::{
    BedrockStructure, LayerTarget, PatchOptions, StructureLimits,
    entries_from_intent_batch, verify_patch_roundtrip,
};
use owf_world::tools::IntentBatch;

pub fn patch_structure(
    raw: &[u8],
    batch: &IntentBatch,
    is_cancelled: impl Fn() -> bool,
) -> Result<Vec<u8>, owf_formats::structure::StructureError> {
    let limits = StructureLimits::default();
    let structure = BedrockStructure::from_bytes(raw, limits)?;
    let entries = entries_from_intent_batch(batch, LayerTarget::Primary);
    let options = PatchOptions::default();

    let preflight = structure.preflight_patch(&entries, options, &is_cancelled)?;
    let (patched_bytes, audit) = structure.apply_patch(&entries, options, &is_cancelled)?;
    debug_assert_eq!(preflight.changed, audit.changed);

    verify_patch_roundtrip(&structure, &patched_bytes, &audit.changed_coords, limits)?;
    Ok(patched_bytes)
}
```

## 7. 明确拒绝的输入清单

由 `StructureError` 精确报告并拒绝（不静默降级、不猜测 Java↔Bedrock ID 映射）：

- 体积/字节超限：`InputTooLarge`（输入或解压后超过 `max_input_bytes` / `max_decompressed_bytes`）
- 截断与尾字节：`UnexpectedEof`、`TrailingBytes`（根 Compound 或 Zlib 流后存在多余字节）
- 非法/未知 NBT：`MalformedNbt`、`UnknownTagId`、`DuplicateCompoundKey`
- 资源预算超限：`NbtLimitExceeded`（嵌套深度、Tag 总数、字符串长度、累计堆分配预算、体积/边长/调色板上限）
- 压缩与格式：`CompressionError`、`UnsupportedFormat`（非 `format_version = 1` 或不支持的 `compression` 标记）
- 结构与坐标：`InvalidStructure`、`CoordinateOverflow`、`OutOfBounds`、`LayerNotPresent`、`InvalidPaletteIndex`
- 调色板与语义安全：`UnrepresentableState`、`AmbiguousPaletteMatch`（重名/多版本/多类型记录）
- 补丁与并发：`ConflictingPatch`、`ExpectationMismatch`、`PatchLimitExceeded`、`Cancelled`
- 默认保护策略：`ProtectedCell`（`block_position_data` 方块实体格、存在次层的格、`palette.default` 未知元数据及无法归属坐标的非数值 `block_position_data` 键）
- 回读校验失败：`VerificationFailed`

## 8. 已知限制与未验证范围

- **未验证环境**：Windows MSVC 工具链、桌面端 Tauri/UI、`pnpm check`。
- **真实样本未验证**：全部测试均基于合成 LE NBT `.mcstructure` 夹具，尚未用真实 Minecraft Bedrock 客户端导出的文件做导入/导出回归。
- **Zlib 重编码字节差异**：未修改时 `to_bytes` 对 Plain 与 Zlib 均做到字节级原样往返；发生补丁修改后，Zlib 流使用 `flate2` 默认压缩级别重编码，其压缩字节可能与 Mojang 原编码器不完全一致（但解压后的 LE NBT 语义与字段顺序完全保真）。
- **保守保护策略**：当 `protect_unknown_metadata` 开启（默认）且遇到 `palette.default` 下未知字段或非数值/越界 `block_position_data` 键时，将保守拒绝修改以避免破坏未知元数据。
- **与 `owf_formats::decode` 的分工**：现有 `decode` 仍是只读有损预览适配器；`owf_formats::structure` 负责无损读写与安全补丁，二者不互相替代。
