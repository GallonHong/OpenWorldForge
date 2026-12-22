# P1-TOOLS-01 验收与实测记录

本报告记录 `feature/world-tools`（基于 `origin/task/p1-tools-01` / `26b5fee`）在纯 Rust 标准库范围下连续完成的八个里程碑、自动化测试、可运行 Release 示例与实测数据。所有算法仅生成只读候选 `IntentBatch`，不包含权限判定、保护区拦截、修订校验、事务提交或持久化逻辑。

## 1. 测试环境

| 项目 | 值 |
| --- | --- |
| 操作系统 | macOS 26.6（arm64） |
| CPU | Apple M2 Max |
| Rust 工具链 | `rustc 1.100.1 (20ddd0171 2026-11-25)` |
| LLVM | `23.1.5` |
| 依赖约束 | 仅 Rust 标准库（零新增依赖、零 `unsafe`、`--locked`） |

## 2. 八个里程碑与模块

| 里程碑 | 提交说明 | 主要模块 / 公开类型 |
| --- | --- | --- |
| M1 | 闭区间与分页遍历 | `tools::box3`（`Box3i`、`PageSlice`、`BoxPagesIter`、`BoxCoordsIter`、`compare_coords`） |
| M2 | 紧凑选区、布尔运算与盒壳 | `tools::selection`（`Selection` 按页 64×`u64` 位图、`union`/`intersection`/`difference`/`symmetric_difference`、`box_shell`/`box_walls`/`box_outline`） |
| M3 | 离散三维几何生成器 | `tools::shapes`（`Axis`、`ShapeMode`、`line`/`sphere`/`ellipsoid`/`cylinder`） |
| M4 | 过滤、批量意图与加权混合材质 | `tools::ops`（`BlockFilter`、`WeightedEntry`、`WeightedPalette`、`BatchOp`、`apply_operation`） |
| M5 | 有边界迭代洪水填充 | `tools::flood`（`Connectivity`、`FloodConfig`、`flood_fill`，支持取消与泄漏检测） |
| M6 | 剪贴板、粘贴与重叠安全移动 | `tools::clipboard`（`RotationY`、`Mirror`、`Transform`、`Clipboard`、`PasteOptions`、`move_selection`） |
| M7 | 方向状态变换与线性阵列 | `tools::transform`（`transform_block_state`、`ArrayOverlapPolicy`、`linear_array`） |
| M8 | 20,000 次随机差分验收、示例与实测 | `tests/tools_acceptance.rs`、`examples/tools_roundtrip.rs`、`docs/qa/P1-TOOLS-01.md` |

## 3. 最小可编译调用示例

```rust
use owf_world::block::BlockState;
use owf_world::tools::{
    BatchOp, BlockFilter, Box3i, Budget, Selection, apply_operation,
};

fn build_replace_candidate(
    read: impl FnMut([i32; 3]) -> Option<BlockState>,
) -> Result<owf_world::tools::IntentBatch, owf_world::tools::ToolError> {
    let budget = Budget::new(4096, 4096);
    let sel = Selection::from_box(Box3i::new([0, 0, 0], [8, 9, 8])?, budget)?;
    let op = BatchOp::Replace {
        filter: BlockFilter::Exact(BlockState::new("minecraft:stone_bricks").unwrap()),
        target: BlockState::new("minecraft:cobblestone").unwrap(),
    };
    // 仅生成规范有序的候选意图，需交由 owf-session 做保护区、修订与权限二次校验。
    apply_operation(&sel, &op, budget, read)
}
```

## 4. 复杂度与安全边界

- **规范顺序**：所有输出按页坐标 `[px, py, pz]` 字典序、再按页内 `x + 16 * z + 256 * y` 升序排列。
- **预算与溢出**：所有操作在分配大集合前预检 `Budget { max_scanned, max_output }`；`Box3i::volume()` 使用 `u128`，坐标变换/线段/球体/椭球/圆柱/阵列步距均使用 `checked_*` 或宽整数，极端输入快速拒绝。
- **内存表示**：`Selection` 使用 `BTreeMap<[i32; 3], Box<[u64; 64]>>`，每个涉及页仅占 `512 B` 位图主体，空页自动回收；`flood_fill` 为迭代 `VecDeque` BFS，零递归栈风险。
- **错误语义**：未知格（`None`）返回 `Err(ToolError::UnknownBlock)`，绝不当作空气；任何错误均不返回可提交的部分结果。
- **未支持的方向枚举**：如 `rotation`、`facing_direction`、`cardinal_direction` 等数字或未识别枚举属性，原样保留并附带可定位坐标与属性名的 `ToolWarning`。

## 5. 执行命令与验证结果

| 检查命令 | 结果 |
| --- | --- |
| `cargo fmt -p owf-world -- --check` | 通过（退出码 0） |
| `cargo clippy --locked -p owf-world --all-targets -- -D warnings` | 通过（0 warnings） |
| `cargo test --locked -p owf-world -p owf-session -p owf-geometry -p owf-formats` | 通过（四 crate 单元/集成/Doc-tests 全过） |
| `cargo test --release --locked -p owf-world` | 通过（20,000 次差分测试 Release 耗时 `0.09s`） |
| `cargo run --release --locked -p owf-world --example tools_roundtrip` | 通过（输出见下） |
| `git diff --check` / `git diff --cached --check` | 通过 |

## 6. Release 实测输出（`tools_roundtrip`，不设机器相关阈值）

```text
=== 1. A01 两层商铺候选意图生成（仅生成候选，不代表授权或已提交） ===
  替换候选: 1 格 -> Intent { at: [2, 6, 0], state: BlockState { id: "minecraft:cobblestone", properties: {} } }；旋转粘贴候选: 1 格 -> Intent { at: [4, 6, 0], state: BlockState { id: "minecraft:stone_bricks", properties: {} } }
=== 2. Release 选区与批量意图实测（不设机器相关硬性阈值） ===
  说明：bitmap 仅统计每页 64x u64 位图主体（512 B/页），不含 BTreeMap 节点与 Intent Vec 堆内存。
  16^3 实心立方体             | scanned=   4096 | emitted=   4096 | pages=   1 | bitmap~=    512 B | median=   392.1 µs | worst=   652.9 µs
  64^3 实心立方体             | scanned= 262144 | emitted= 262144 | pages=  64 | bitmap~=  32768 B | median= 19409.6 µs | worst= 30125.1 µs
  256x128x256 稀疏组合       | scanned=   3776 | emitted=   3776 | pages= 164 | bitmap~=  83968 B | median= 13697.8 µs | worst= 14421.2 µs
```

> 说明：`256x128x256 稀疏组合` 中 `box_outline` 按当前通用实现扫描包围盒全量坐标（`8,388,608` 格）后仅输出 `3,776` 格；若后续超大稀疏外框成为高频操作，可按 12 条棱直接生成以将复杂度降至 `O(输出格数)`。

## 7. 已知局限与未验证事项

- 本轮仅在 macOS arm64 环境完成 Rust 侧验证；未运行 Windows MSVC、`pnpm check`、Tauri 桌面测试或 Playwright E2E。
- 尚未包含撤销/重做、保护区、修订校验、权限、持久化或异形方块几何渲染。
- `tools::transform` 对未识别的数字方向属性（如告示牌 `rotation`）仅保留并发出告警，未做版本特定映射表。
- `box_outline` 当前实现扫描整个包围盒以保证与参考定义完全一致；后续如有大尺度线框需求可做棱边直生优化。
