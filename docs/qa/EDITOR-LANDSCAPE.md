# 主视口地形与生态验收

本轮按 PRD 008 W06b 在当前编辑工程上验收。样本由测试现场合成，没有使用玩家地图。桌面启动、发布构建和真实世界副本回读需由集成测试另行确认。

## 复用路径与契约

- [主视口](../../packages/viewport/src/index.ts) 的 TerrainTrail 保留拖动路径。[反馈队列](../../packages/viewport/src/terrain-feedback.ts) 每次最多有一个在途请求，等待 110 毫秒合并新位置。Esc、切换模式、切换世界和松手使未返回的反馈失效。网页模拟无原生求值，只画笔迹。
- [客户端](../../packages/client/src/terrain.ts) 生成 `action=terrain`。连续操作是 `op=brush`，用 `samples` 传 1 至 4096 个 XZ 点，半径 0.5 至 32。无 samples 的旧 `addStroke` 仍走显式预览。[地形图层](../../crates/world/src/terrain/layers.rs) 对一笔内的各段取最大权重，转角、重叠和折返不重复叠高。平滑仍共用原格网、邻域与舍入规则。
- [Rust 地形会话](../../crates/session/src/editing/terrain.rs) 对 `terrain_feedback(token,op)` 和松手操作共用求值与保护检查。反馈只读，返回至多 4096 个 `[x,z,原地表Y,新地表Y]` 和可选 warning。显示会抽稀长路径，松手重新检查完整路径。绿色方柱表示填高，橙色表示挖低，红色笔迹表示当前不宜提交。具体冲突点在松手核对后列出。
- [圈地面板](../../apps/desktop/src/TerrainPanelAreas.tsx) 使用世界坐标。旧地形文档 schema 1 可缺省 `areas`、`pins` 和图层 `samples`。`op=putArea` 首次省略 area.id，修改时携带原 id。区域包含 name、outline、seed、feather 和 recipe。recipe.kind 可为 mountain、lake、forest、wooded 或 reserve。后两项分别是山地林带、生态留白。`op=deleteArea` 按 id 删除，`op=tree` 以 at 和 remove 单独管理手种树。
- [区域求值](../../crates/session/src/editing/terrain/areas.rs) 将编辑底图与已启用雕刻图层送入 Region 和 landscape::evaluate，复用规划树冠规则。水面按局部基准平移后还原到世界 Y。两份结果求差，移走旧轮廓可恢复之前的地表。区域有方块差异时走统一候选、应用和取消。仅更改参数时直接产生可撤销记录。
- 复用当前桥接目录的 Java 默认状态和基岩原生状态。基岩橡木叶使用 `leaves`、`old_leaf_type=oak`、`persistent_bit=true`、`update_bit=false`，木干使用 `oak_log`、`pillar_axis=y`。工程编辑不意味着所有版本的地图都能导出，副本发布仍有原生版本、来源一致性和格式检查。

## 专项复跑

```powershell
cargo test --locked -p owf-world --test terrain_layers --test editor_terrain_path
cargo test --locked -p owf-session --test editor_landscape --test terrain_contract --test terrain_handoff
cargo test --locked -p owf-session --lib landscape_mesh
pnpm exec vitest run packages/client/src/terrain.test.ts packages/client/src/terrain-trail.test.ts packages/viewport/src/input-settings.test.ts packages/viewport/src/terrain-feedback.test.ts
```

本轮分次通过 10 个世界算子测试、10 个编辑窗口测试、10 个原地形流程测试、4 个规划网格测试和 13 个客户端与视口测试。

1. 在已知的负高度 Java 窗口跨 X=0 页缝拖一笔 L 形后折返。半径 1、抬高 2 格，15 列共 30 格，弯内对角线不变。工程重开后一次撤销恢复原状，重做还原整笔。
2. 在同一窗口分别布置手改金块、木板地基、近旁房门、浅层洞顶、方块实体、保护范围及缺页。检查拒绝时的坐标和建议、零新增写入以及未变修订。离开手改范围的路径仍能应用。
3. 取相同 token 重复只读反馈，核对工程导出字节不变。松手提交后逐格对照填高结果。再次提交旧 token 的反馈请求必须失败。
4. 手种一棵橡树，圈选跨页林区，先取消再应用，将密度改为 0 后只剩手种树。覆盖其树基的雕刻被拒绝。重开撤销恢复原来的林区和手种树。
5. 在 Y=-8 石地规划 Y=-6 的湖面，低岸报错，修正为 Y=-8 后水面正确。移除区域逐格恢复石地。山地林带叠加留白会移除生成树，山体不变。平移山脉后原址恢复，若新址有手改则保留旧方案。
6. 流式状态的 changed 列出历史触及的坐标，包括已恢复的原空气和石块。对恢复后的状态逐格核对原始材料，不能仅依据列表是否为空判断净变化。

## 桌面待复核与边界

在有完整支撑的现有地表上打开“生态”或“程序化”，拖动圈地或使用已有矩形选区。修改参数后预览，主工具条应用或取消。选择已有区域，点击“拖动平移”，再拖动、预览并应用。切换顶视图和透视图，保存后重新选择同一编号区域。真实指针交互、颜色效果和响应时间以桌面验证为准。

圈地最多 256 个拐点，含手种树的整体跨度不超过 126×126 格，最多 12 层，山地林带占两层。最多 128 棵独立手种树。单次写入不超过 65,536 格。湖面高差上限 80 格。缺少所需地表时先补读，没有自动扩大读取范围。地基依靠自然材料、手改记录和保护范围识别，局部核对最低修改面下方四格支撑和邻近入口。无法区分所有天然石和玩家石墙，重要结构应提前划保护范围。道路与建筑避让统计包含其他非自然地表，未进行城市道路重布。挡土墙和台阶为人工衔接提示。
