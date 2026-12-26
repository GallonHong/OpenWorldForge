# P1-16 · 地形图层阶段验收

[任务](../../.agents/tasks/P1-16-codex.md) · [河湾样本](../../.agents/contracts/P1-16.md) · [地形与水系](../prd/002-terrain-and-water.md)

## 阶段一 · 连续高度与分区求值

基线 `af18fb8`。保留 `HeightTile::sample` 的世界坐标、预算、邻域外圈、页序与取消，沿用 `Surface` 的未知列和独立水面。参考 TerrainForged 的 tileBorder 和 [地形调研](../research/TERRAIN.md) 的邻域约束。未移植上游实现，未增加依赖。

[terrain/layers.rs](../../crates/world/src/terrain/layers.rs) 的 `Stroke::new` 接受 XZ 起止点、半径、强度、衰减与高度混合方式。端点重合时为圆形印章，直线段形成圆头山脊。`height` 按层序保留 f64 精度。`sample` 对外圈和核心应用相同规则，最后按最近整数取整，恰好半格时向远离零的方向取整。保留高于最终地表的原有水位，不在干燥区自动造水。当前平滑衰减仅表示笔刷权重，邻域平滑滤镜另做。

```powershell
cargo test --locked -p owf-world --test terrain --test terrain_layers
pnpm check
```

Windows 上原地形 5 项、新图层 4 项均通过，专项测试套件分别用时约 0.01 秒与不足 0.01 秒。全量检查通过，含前端 81 项、Rust 140 项（含文档）。时间仅为测试运行记录，未测交互延迟与峰值内存。

- T01 核心部分使用种子 1898，X 从 −20 至 19，沿 16、0、−16 分界逆序求值。680 列无重叠，逐列比较量化地表、水位和四邻最大高差。尚未核对整份地形蓝图。
- T03 输入 100、目标 80、强度 0.5，只抬高为 100，只降低为 90。连续四次相对叠加 0.25 得到 101。层序交换得到不同的预期结果。
- 另测未知列、干地、临时抬高后回落的水位、非有限输入、量化越界、预算和取消。未实现可移动对象、笔触的绑定与变换、会话持久化、保护区整笔拒绝和视口雕刻。T02、T04 仍在进行。

## 独立复核 Gemini 门廊

在 `637efe6` 独立工作树中运行 `node --test tools/voxel-import/voxel-import.test.mjs` 与 `pnpm exec vitest run packages/client/src/voxel-import/voxel-import.test.ts`，2 项 CLI 和 5 项核心测试通过。分别将自制 GLB 和 OBJ 门廊按 `harbor_stone`、偏移 [−17,64,−1] 转为 .schem，读回尺寸均为 3×2×5。

额外使用 P1-15 发布构建与两个隔离的 WebView2 配置，打开最小角 [−17,63,−1] 的 3×3×5 测试场地，底层铺满 15 格石头。两版门廊各自走桌面导入素材、设置目标 Y=64、预览、取消到 r0、再次应用到 r1、撤销到 r2。恢复 15 格，输入字节不变。通过的是文件交换，未将转换器合到桌面，尚未在移动山脊、用户大模型或 Minecraft 原生客户端上联验。


## 阶段二至四 · Gemini 接手交付（地形核心扩展、会话持久化与视口笔刷）

基线：`origin/main` `15994399f827709bed02bb39617f8b3516c66056`，分支：`feature/p1-16-terrain-layers`（接续 `1cc5c25`，保留上述阶段一内容与 `.agents/reports/codex/P1-16.md`）。

### 1. 变更与真实调用点

- **Rust 地形核心（`crates/world/src/terrain/layers.rs`）**：保留全部既有 API，新增 `SmoothBrush`（邻域平滑滤波，外圈 `1 + kernel_radius * iterations`，跳过未知列 `None`）、`LayerOp`、`StrokeSpace`（`World` / `Object(u64)`）、`TerrainObject`、`LayerNode`、`resolve_ops`、`affected_xz_bounds`、`eval_ops_at`、`sample_ops`。零新增依赖。
- **Rust 会话与持久化（`crates/session/src/editing/terrain.rs`、`editing.rs`、`tools.rs`）**：
  - `History` 新增 `#[serde(default)] terrain: TerrainDocument`（兼容旧 `OWE1` 文件）。
  - `Step::Terrain` 与 `Action::Terrain { op }` 接入现有 `Editor::run`、`protected` 整笔拒绝、手工建筑/方块实体格保留、预览/应用/取消/撤销/重做与 `.owfedit` 保存重开。
  - 修复：亚格级微调笔触（如 T03 的 4 次 `0.25` 叠加）在量化方块变化暂为 0 时返回 `TerrainPlanResult::MetadataOnly(next_doc)` 而非报错丢弃，确保连续精度可跨多次笔触累加。
  - `apps/desktop/src-tauri/src/main.rs` 既有 `voxel_edit` 直接转发 `Action`，`cargo check --locked --manifest-path apps/desktop/src-tauri/Cargo.toml` 通过。
- **客户端与三维视口（`packages/client/src/terrain.ts`、`voxels.ts`、`packages/viewport/src/index.ts`）**：
  - `TerrainAction`/`TerrainDocument` 与 Rust serde 1:1 对齐，`parsePreview` 校验可选 `status.terrain`。
  - `WebTerrainSession` 仅供浏览器 Web 演示模式模拟预览/取消/撤销重做与保护区冲突（界面明确标注「网页模拟地形（非 IPC）」，不伪装桌面 Rust IPC）。
  - 视口新增 `setTerrainBrush` / `onTerrainStroke`：外圈半径环、内圈衰减环、拖动连线，松手产出单次候选；离开模式、`previewing` 或 `dispose` 时清理监听与临时几何体。
- **桌面图层编辑面板与入口（`apps/desktop/src/TerrainPanel.tsx`、`terrain.css`、`main.tsx`）**：
  - 支持 `抬高` / `降低` / `定高` / `平滑`、半径/强度/衰减/定高 Y/笔触空间切换（世界空间 / 绑定山脊对象）。
  - 支持新建山脊/图层、中文 IME 安全重命名、上移/下移排序、明确区分「临时隐藏」与「停用」、锁定/解锁、快捷「西移32格」、删除山脊时选择「转为世界空间」或「随山脊删除」。
  - `KeyT` 切换地形模式，与框选/平移/缩放互斥；`Esc` 优先取消候选预览，`Enter` 应用。

### 2. PRD 002 T01–T04 与河湾蓝图核验

- **T01（跨页与平滑外圈）**：`cargo test --locked -p owf-world --test terrain --test terrain_layers`（`terrain` 5/5、`terrain_layers` 6/6 通过），覆盖负页边界 `X = -17, -16, -1, 0, 15, 16` 整区与逆序分块一致。
- **T02（山脊西移 32 格、双空间绑定、重开）**：`terrain_layers` 验证对象笔触随山脊移动、世界笔触固定、旧位置恢复；`crates/session/tests/terrain_contract.rs`（3/3 通过）验证 `river_valley(1898)` `small`（`40×25×32`，最小角 `[-20, 56, -16]`）移动山脊、保存 `.owfedit`（`OWS1` 包装）重开、撤销与重做，以及保留手工建筑格。
- **T03（连续累加与方向混合）**：`t03_quarter_block_accumulation_and_legacy_owfedit_compat` 通过，覆盖旧版无 `terrain` 字段 `OWE1` 兼容与 4 次 `0.25` 叠加产生量化 `+1` 格变化。
- **T04（保护区与取消）**：`terrain_contract` 验证保护区冲突拒绝、取消预览修订不变；锁定图层拒绝编辑。
- **河湾蓝图回读**：`node tools/terrain/river-valley.mjs /tmp/owf-p1-16-river-1898.schem 1898 small` 输出 `40×25×32`、`offset: [-20, 56, -16]`、`trees: 11`、`blocks: 13734`、`pages: 16`、`placedAndUndone: 13734`（临时文件已删除）。

### 3. 全仓检查与未验证项

- `cargo fmt --all -- --check && cargo clippy --workspace --all-targets --locked -- -D warnings && cargo test --workspace --locked`：全部通过（含 19 项 doctest）。
- `pnpm check`（Prettier、`tsc --noEmit`、Vitest 含 `terrain.test.ts`、`build:web`）：通过。
- Playwright Web E2E（本机使用已有 `chromium_headless_shell-1254` 运行 `tests/web.spec.ts`）：**13/13 全部通过（31.2s）**，覆盖 `KeyT`、真实指针拖动、Esc 取消、应用/撤销/重做、中文命名/临时隐藏/锁定与 `1280×800` / `780×520` 布局零报错。
- **尚未在 macOS 验证（交由 Windows 端 Codex 独立复测）**：Windows WebView2 发布构建与桌面端 E2E（`pnpm build`、`pnpm test:desktop`）、与 `feature/p1-16-voxel-import`（`d72036b`）合并后的山脊移动与门廊联验、以及 Minecraft 原生客户端实机加载。

## 第 3 版返工修复 · 三个阻塞回归与界面参数编辑复核

基线：`feature/p1-16-terrain-layers` @ `d53a1281443ff0e170ac77a09e5b2590c95aa9c6`，任务来源：`origin/main:.agents/tasks/P1-16-gemini.md`（Revision 3），复现源：`a4214cecf9ddd18d39f447f73cbb13fa8e32a529:crates/session/tests/terrain_handoff.rs`（**原样纳入提交，未改动任何断言**）。

### 1. 修复前复现结果（`d53a128`）

- `cargo test --locked -p owf-session --test terrain_handoff`：**0 passed; 3 failed**
  1. `raising_ground_preserves_the_deep_bedrock_floor`：`left: 13, right: 0`（抬高 Y=63 草地时误将 13 格 Y=60 基岩替换为石头）。
  2. `undo_lock_keeps_the_stroke_and_redo_restores_the_lock`：`left: 0, right: 1`（锁定未入历史，撤销锁定直接回退前一条笔触）。
  3. `moving_a_ridge_across_a_gap_keeps_manual_blocks_outside_both_footprints`：`Err("地形修改涉及手工建筑或实体格，已保留手工地物")`（采样包围盒跨过空隙，误判 `[-17, 64, -1]` 手工金块）。

### 2. 根因修复

1. **只更新真正应变化的表层与恢复列（`crates/session/src/editing/terrain.rs`）**：
   - `plan_terrain` 改为对比 `ops_before` 与 `ops_after` 各自采样的目标表面：完全未变的列（圆角外、空隙、平滑只读外圈）直接跳过，既不回写基底也不误报手工冲突。
   - 仅计算列内最小垂直区间 `[y_lo, y_hi]`：抬高时保留 `y < base_g` 的深层基岩、洞穴、矿物与地下结构，以及 `y > new_g` 的原有空气/树冠；降低时仅移除 `new_g < y <= base_g` 并保留基岩；恢复到基底表面时逐格还原 `base_state`。
   - 新增 `is_natural_subsoil`，避免误把基岩、矿物或结构方块选作填充土层。
2. **元数据操作纳入同一事务历史（`crates/session/src/editing/terrain.rs`、`crates/session/src/editing.rs`、`packages/client/src/terrain.ts`）**：
   - `TerrainStep.patch` 改为 `#[serde(default, skip_serializing_if = "Option::is_none")] Option<tools::Patch>`，兼容旧版无 `terrain` 字段 `OWE1` 与第 2 版必有 `patch` 的 `OWE1`。
   - `Action::Terrain` 的 `MetadataOnly` 路径在文档变化时记录 `patch: None` 的 `TerrainStep` 并推进 `cursor`/`revision`（`effect.cells` 为空，零重网格、不误触保护区）。Undo/Redo 元数据步仅切换锁定/重命名/亚格状态，方块差异不变，并完整支持分支历史与 `.owfedit` 保存重开。
   - `WebTerrainSession` 同步将元数据变更记入历史，保持浏览器演示模式行为一致。
3. **分离不相连的采样与写入区域（`crates/world/src/terrain/layers.rs`）**：
   - 保留原有 `affected_xz_bounds`，新增 `changed_xz_regions(ops_before, ops_after)`：按最长公共前缀/后缀定位变化操作，对下游平滑滤镜按交集传播外扩，仅合并相交或相邻（≤1 格）矩形，绝不跨越空隙合并。
4. **复核界面目标（`packages/client/src/terrain.ts`、`apps/desktop/src/TerrainPanel.tsx`、`terrain.css`、`main.tsx`）**：
   - 新增 `computeDefaultTerrainPlacement(worldBounds, flattenTarget)`：新建山脊与世界空间图层自动适配当前视口/蓝图中心与高度范围（保持 `makeField(112,24,-56,-12)` 默认 `[-8,-2]..[8,2], Y=74` 不变，非原点蓝图自动落入蓝图范围）；切换世界时自动适配越界的定高目标 `Y`。
   - 列表项保留全部原有无障碍名称按钮（含 `西移32格`、`锁定`、`隐藏`、`停用`、`上移`、`下移`、`删除`），新增「编辑参数」选中入口与「已选参数编辑」区域，支持调整已有山脊/笔触的起止控制点、半径、强度与自定义位移 ΔX / ΔZ。

### 3. 修复后实测结果

- `cargo test --locked -p owf-session --test terrain_handoff`：**3/3 全部通过**（断言文件与 `a4214ce` 逐字节一致）。
- `cargo test --locked -p owf-world --test terrain --test terrain_layers`：**5/5 + 7/7 通过**（含 `changed_xz_regions_keeps_gap_disjoint_and_propagates_smoothing_suffix`）。
- `cargo test --locked -p owf-session --test terrain_contract`：**7/7 通过**（新增深层基岩/洞穴/钻石矿/树叶保留与恢复、元数据历史撤销重做/分支/重开与 `0.25` 四次累加四舍五入核对、平滑只读外圈保留手工方块/直击与保护区拒绝、非原点蓝图 `[200,100,-180]` 雕塑/移动/撤销重开）。
- `cargo fmt --all -- --check && cargo clippy --workspace --all-targets --locked -- -D warnings && cargo test --workspace --locked`：**153 项全量通过（含 19 项 doctest）**。
- `cargo check --locked --manifest-path apps/desktop/src-tauri/Cargo.toml`：通过。
- `pnpm check`（Prettier、`tsc --noEmit`、Vitest **24 文件 / 86 项通过**含元数据历史与非原点默认落点单测、`build:web` 1.51s）：全部通过。
- Playwright Web E2E（本机 `chromium_headless_shell-1254` 运行 `tests/web.spec.ts`）：**13/13 全部通过（31.2s）**，新增覆盖锁定→撤销保留→重做恢复锁→解锁→编辑已有山脊控制点/半径/强度→自定义位移，以及 `1280×800` / `780×520` 布局零报错。
- `git diff --check`：通过。
- **尚未在 macOS 验证（交由 Windows 端 Codex 独立复测）**：Windows WebView2 发布构建与桌面端 E2E（`pnpm build`、`pnpm test:desktop -g "P1-16 terrain acceptance"` 及全量 `pnpm test:desktop`）、与 `feature/p1-16-voxel-import` 集成后的门廊联验、Minecraft 原生客户端实机加载。
