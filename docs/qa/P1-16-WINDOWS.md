# P1-16 · Windows 联验

## 第 3 版 · 修复复测通过

主线 `b67c9ea`，Gemini 地形 `7a33436` 和方块化 `d72036b`，保留第 2 版集成提交 `a4214ce` 与原始故障记录。地形修订未改变 [Rust 移交用例](../../crates/session/tests/terrain_handoff.rs) 的文件内容。`719930f` 先按原断言通过了 3 项 Rust 与 3 项桌面复现。`6c6f7e2` 纳入素材库高度修复 `49ba783` 并重新构建，随后补强桌面联验。

| 用例 | Windows 结果 |
| --- | --- |
| 抬高地形与深层保留 | 拖动、取消、应用、撤销、重做、另存重开和导出后，上层有新增方块，底部仍有 625 格基岩 |
| 仅锁定时撤销 | 撤销恢复可编辑状态并保留原笔触。会话覆盖重做、分支历史、重命名、亚格累积与旧工程读取 |
| 山脊与手工门廊 | 自制 GLB 门廊经 CLI 转成 3×2×5 的 `.schem`，从素材库拖入、取消，再以 [−17,64,−1] 放置并撤销、重做。山脊西移 32 格成功，导出回读门廊各非空气格状态一致。与手工方块直接相交仍拒绝 |
| 远离原点的参数编辑 | 最小角 [200,60,−180]，41×16×33。选中山脊后将起点 X 改为 214、半径改为 4.5、强度改为 0.85，再平移 [−3,4]。重开工程仍为起点 [211,−162]，半径和强度不变 |

- `pnpm check` 通过，包含 93 项 Vitest、153 项 Rust 测试（含文档测试）。`pnpm test:e2e` 14 项、`pnpm build` 和 `pnpm test:desktop` 15 项通过。[桌面用例](../../tests/desktop.spec.ts)使用独立 WebView2 配置。编译有前端分包体积提示。
- `cargo test --locked -p owf-world --test terrain --test terrain_layers` 共 12 项，`cargo test --locked -p owf-session --test terrain_contract --test terrain_handoff` 共 10 项。`node --test tools/voxel-import/voxel-import.test.mjs tools/agent-check.test.mjs` 共 9 项。专项与全量有重叠。
- `node tools/terrain/river-valley.mjs target/r16v3-1898.schem 1898 small` 生成 40×25×32 的河湾，最小角 [−20,56,−16]，11 棵树、16 页、13,734 格，回读和放置撤销通过。重复运行请指定新的输出文件名。
- 调用点见 [TerrainPanel](../../apps/desktop/src/TerrainPanel.tsx)、[地形会话](../../crates/session/src/editing/terrain.rs)、[图层计算](../../crates/world/src/terrain/layers.rs)与[模型转换记录](P1-16-VOXEL.md)。模型转换仍用独立 CLI，再由现有蓝图和素材库载入。未测试大型第三方扫描模型或 Minecraft 客户端实机加载。

---

# P1-16 · Windows 第 2 版联验（历史记录）

**当时暂缓发布。** 集成分支 `feature/p1-16-integration`。主线 `1599439`，地形 `d53a128` 包含 `1cc5c25`，方块化 `d72036b` 包含 `637efe6`。主线继续使用 P1-15 产品基线。既有两个功能分支的 CI 通过，以下额外场景在两条分支合并后补测。

## 三个阻塞项

| 场景 | Rust 会话最小复现 | Windows WebView2 发布构建 | 修复目标 |
| --- | --- | --- | --- |
| 抬高草地损坏深层 | Y=60 为基岩，Y=61–62 为泥土，Y=63 为草方块。原点半径 3、强度 1、偏移 +2，导出差异包含 13 个 Y=60 的格子 | 25×25 平地原有 625 个基岩。俯视拖动、取消、再拖动、应用、撤销、重做、另存、重开并导出，地表以上新增 22 格，底部只有 605 个基岩 | 原样保留全部深层、洞穴、矿物和原有结构。只更新应变化的表层，恢复地形时仍以确认前的原始列为准 |
| 撤销锁定误删笔触 | 应用笔触 → 锁定 → 撤销，图层数从 1 变成 0 | 真实界面 r1 抬高、r2 锁定、r3 撤销后列表消失 | 首次撤销只解锁，方块差异不变；重做恢复锁。检查重命名、启停、仅亚格变化、重开与撤销后新建分支 |
| 移山误判手工地物 | 手工金块在 [−17,64,−1]。山脊 [−8,−2] 至 [8,2]，半径 3，向西移动 32 格 | 用实际 GLB 门廊转换的 .schem 放在 [−17,64,−1]，与新旧山脊都不相交。移山被手工建筑保护拒绝 | 中间空隙只读不写，移动成功，门廊原位逐格一致。直接相交仍须整笔拒绝 |

### 源码定位

- [plan_terrain](../../crates/session/src/editing/terrain.rs) 当前按整列重建，非表层有统一石头回退。建议比较旧层与新层的实际作用范围和高度差，先区分地形拥有的单元与原始非地形内容。只对真正需要修改的单元检查冲突。不要删除保护判断或把未知列当空气。
- [affected_xz_bounds](../../crates/world/src/terrain/layers.rs) 的包围盒覆盖两端之间的空隙。采样邻域并不授予写入权。旧层和新层均未影响的位置不应回写基底值。对半径、边界与平滑外圈分别做测试。
- [Editor::run](../../crates/session/src/editing.rs) 的 MetadataOnly 路径修改了文档和修订，未在历史步骤中记录对应元数据。Undo/Redo 从最近的地形步骤重建文档。需要把可撤销的元数据变化纳入同一历史，并保留旧 OWE1 兼容。
- [TerrainPanel](../../apps/desktop/src/TerrainPanel.tsx) 的新山脊与新图层使用固定坐标，当前移动入口只有西移 32 格。后续需要可选择已有对象和修改控制点、笔触半径与强度的入口，而非只能修改下一笔。另查导入蓝图范围不含原点的情况。

## 复现

[跨平台 Rust 验收](../../crates/session/tests/terrain_handoff.rs) 只需地形实现。使用与原 terrain_contract 相同的测试传输格式，压缩尾为夹具，实际蓝图交换由桌面测试补验。

```sh
cargo test --locked -p owf-session --test terrain_handoff
cargo test --locked -p owf-session --test terrain_contract
cargo test --locked -p owf-world --test terrain --test terrain_layers
```

[桌面联验](../../tests/desktop.spec.ts) 需要两个分支的实现，使用真实 WebView2、隔离配置和合成输入。生成门廊时调用现有体素转换 CLI，回读使用 Archivox 编解码。无需私人存档或外部模型。

```sh
pnpm build
pnpm test:desktop -g "P1-16 terrain acceptance"
```

上述新增两组用例各失败 3 项。保留断言，修复后逐项复测，再跑完整的 `pnpm check`、`pnpm test:e2e`、`pnpm build`、`pnpm test:desktop`。未完成真实客户端加载与游戏内行走验证。

## 已通过的基线

新增回归前，合并版 `3feeef4` 上 `pnpm check` 通过（前端 91 项，Rust 145 项，含文档测试），网页 13 项、发布构建和既有桌面 11 项通过。地形基础 5 项、图层 6 项、原会话 3 项通过。方块化 CLI 和协作检查器合计 9 项通过。`node tools/terrain/river-valley.mjs target/river.schem 1898 small` 用新文件名运行，40×25×32，最小角 [−20,56,−16]，11 棵树，13,734 格，16 页，已回读并验证放置撤销。网页地形使用模拟会话，不能替代桌面端验收。
