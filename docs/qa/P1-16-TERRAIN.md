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
