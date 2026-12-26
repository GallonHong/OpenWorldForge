# P1-29A–H 至 P1-33G · 集成与验收

[操作步骤](../EDITING.md#从地图提取建筑) · [草稿、选区和副本契约](../CONTRACTS.md) · [模块计划](../POST_P1_28.md) · [首轮世界规划与 LOD](P1-29-WORLD-PLANNING.md)

基线为 `main@e70440e`。本轮先保留世界规划与 LOD 的 `050a463` 和需求文档的 `1be3bef`，再在 `integration/p1-29-33` 合流。任务为人工指定，未变更主线轮次、自动锁、训练数据或工作流。29I 旧格式导入单列。下列验收对应本轮小窗口、两栋建筑和固定材质图。

## 开发分工与实际调用

| 模块 | 调用路径和交付 |
| --- | --- |
| 29A 世界窗口 | [桌面读档](../../packages/client/src/world-browser/desktop.ts)复读来源，通过 [Rust 窗口](../../crates/session/src/world_browser/extraction.rs)核对有界选区、扣除格、实体和已知页。原始地图只读 |
| 29B 单栋工作台 | [活动选区解算](../../crates/session/src/editing/extraction.rs)与世界浏览器共用[副本结构](../../packages/client/src/extraction/index.ts)。[工作台](../../apps/desktop/src/extraction/ExtractionStudio.tsx)支持分层查看、裁边、锚点、逐格纠错、加入素材库和独立副本 |
| 29C 摄影棚 | [正交投影与反查](../../packages/viewport/src/capture/frame.ts)复用方块形状、颜色、页坐标和面命中。由[摄影棚](../../apps/desktop/src/capture/BuildingCapture.tsx)切换方向、深度、编号、剖面和白模 |
| 29D / 29F 求值与材质 | [六节点图](../../crates/world/src/materials.rs)核对端口、重复边、环路、坡度和材料池，复用加权选块。由 [PlanCache](../../crates/session/src/world_plan/pages.rs)按几何与邻域失效，取消或过期结果不得替换已发布页 |
| 29E 画布 | [画布](../../apps/desktop/src/graph-canvas/GraphCanvas.tsx)负责连线、分组、缩放、平移、错误定位。[材质面板](../../apps/desktop/src/graph-canvas/MaterialWorkbench.tsx)管理预设。规则求值经原规划会话 |
| 29G 区域与生态 | [区域](../../crates/world/src/regions.rs)、[地形规则](../../crates/world/src/landscape.rs)、[网格](../../crates/session/src/landscape_mesh.rs)共享种子、范围、排除和树位，按整窗生成副本 |
| 29H 分栋 | [双种子距离](../../crates/world/src/boundaries.rs)复用六邻接与预算，返回候选边、距离和待核格。[C7 输入](../../contracts/attached-shops.example.json)只含点位与种子。单材质和带立面的示例使用相同占用，归属没有作为算法输入 |

分项交付见 [P1-30 框选与隔离](../tasks/P1-30.md)、[P1-31 正交观察与单体提取](../tasks/P1-31.md)和 [P1-32 坡地材质图](../tasks/P1-32.md)。各项可独立复测。

## 七组组合结果

| 编号 | 复核过程 | 实际结果 |
| --- | --- | --- |
| 33A | [四区域样本](../../tests/world-extraction-fixture.ts)横跨 X=−2…2、Z=510…514，Y=64…65。扣掉 (0,65,512) 的灯，在桌面导出并重新读取 Sponge | 28 个非空气格、21 格显式空气、1 个孔洞。箱子与告示牌实体、含水楼梯、世界偏移均保留。另用 [双平台放置](../../crates/session/tests/p133_portability.rs)逐格比对 50 格，确认空气能清除目标而孔洞不替换目标 |
| 33B | 在同一次确认上重复打包，逐项检查 ZIP、清单与相机文件名 | 输出路径不同，第一次文件字节不变。两份蓝图、8 张 1024² PNG、两份摄影清单及一份总清单共 13 项。摄影棚只显示最近命中，不从遮挡推定内部 |
| 33C | [桌面材质图](../../tests/planning-graph-flow.ts)切到 80°、旁路、断线、定位并恢复，保存后重开 | 同一输入初次命中 1,570 列，80° 命中 0 列，旁路命中 1,586 列。断线时禁用三维预览，接直通与旁路一致。无界面验证见[图算法测试](../../crates/world/tests/p129_materials.rs) |
| 33D | 将图保存为笔刷，应用到另一片区域后拖动，比较缓存和全量结果 | 桌面拖动后 6 页重算、58 页复用。独立 16 × 16 样本扣除 4 × 4 孔洞后 240 列命中，移到另一页重算 2 页。零权重和保护条件单独验证 |
| 33E | 画道路避让带，再平移材质区。交叉口、空地、树冠和蓝图核对见[规划联调测试](../../crates/session/src/world_plan/graph_tests.rs) | 避让后树位从 121 减到 105。移动纯材质区后仍为 105。桥面和道路施工不属于该避让带 |
| 33F | 两种子拆分，初判 13 个等距待核格。手动设共享，再将 Y=75 的三格挑檐归给 B。撤销、重做、隔离、打开独立副本 | 两份副本分别 112 和 92 格。读取实际 ZIP 后按世界坐标合并，12 个共享格状态相同，共 192 个唯一格。越界点 (−1,75,2) 仅归 B。未观察的地下室不作为背景 |
| 33G | [窗口与历史](../../crates/session/tests/world_browser.rs)对跨四页的修改丢弃缓存、重开、撤销、重做及锁定冲突。[来源验证](../../packages/client/src/world-browser/extraction.test.ts)搬移目录、替换同名内容与淘汰旧窗口 | 原内容可重新核验。错源、失效预览、未确认输出及保护冲突不提交。双平台放置后重开仍可撤销。浏览器书签只保存范围和指纹，脱源编辑依赖保存副本 |

## 验证命令与问题记录

```powershell
pnpm check
pnpm exec vitest run apps/desktop/src/world-planning apps/desktop/src/graph-canvas packages/viewport/src/capture packages/client/src/extraction
cargo test --locked -p owf-world --test p129_regions --test p129_boundaries --test p129_landscape --test p129_materials
cargo test --locked -p owf-session --test p133_portability --test world_browser
pnpm test:e2e
pnpm build
pnpm test:desktop -g P1-33
pnpm test:desktop
```

- `pnpm check` 包含 256 项包测试及 Rust 默认套件 313 项通过。另跑的 19 项聚焦用例与默认测试有重叠。两项可选 Rust 回放使用已存在的窗口中间帧与生成的河湾输入，单独通过。未上传回放文件。
- Windows 重新构建后 `pnpm test:desktop` 通过全部 33 项。第 31–33 项分别由材质图、双店复核和跨区提取三条实际桌面流程完成。第 32 项还通过重新打开副本、点选单格、重新提取并关闭工作台，检查原工程仍在 r0。
- 首次桌面复核摘要在换行处丢了空格，修正拼接后通过。摄影棚控件曾受工作台通用样式覆盖，已缩小选择器作用范围。一次网页测试因开发时修改文件触发页面刷新，保持输入不变重跑 14 项全部通过。构建仍有 Vite 分块大小提示。
- 当前分栋是有界双种子建议，未给出整图自动发现或准确率结论。摄影棚使用示意色，默认正面 +Z 未确认。批次只处理工作台的当前一或两栋，未交付全图队列、断点续作或训练回流。基岩非空附加层与无法保真的实体按位置拒绝。本轮不改写原世界，不覆盖 W08–W10，未在 Minecraft 客户端中验证流体、连接更新或通行。
