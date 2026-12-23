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
