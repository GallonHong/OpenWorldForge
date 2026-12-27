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

圈地最多 256 个拐点，含手种树的整体跨度不超过 126×126 格，大冠幅树种按实际半径缩减可用范围。最多 12 层，山地林带占两层。最多 128 棵独立手种树。单次写入不超过 65,536 格。湖面高差上限 80 格。缺少所需地表时先补读，没有自动扩大读取范围。地基依靠自然材料、手改记录和保护范围识别，局部核对最低修改面下方四格支撑和邻近入口。无法区分所有天然石和玩家石墙，重要结构应提前划保护范围。道路与建筑避让统计包含其他非自然地表。

## 当前世界街道

“程序化 → 画路径”取视口路径拐点或选区长轴。使用当前窗口的世界坐标和编辑后地表，不加载固定示例。预览确认后建立商铺分组，双击进组改建，退组后店外设施独立。选择“平移街道”，拖动后再预览改线。需要留在原址的店铺，在本次改线前勾选“改线时锁定位置”。

沿用 `action=district`，请求增加可选 `op.street`。只接受手动入口、当前 project 与 dependencies，禁止和旧桥梁请求同时传入。2 至 16 个锚点，宽 1、3 或 5 格，使用 [已有通道求解](../../crates/world/src/roads/corridors.rs) 按现场坡度及临水代价规划。临街店铺来自城镇样例的原始手工模板。通过街区分区归属、冲突和 8192 格预算检查后才进入当前工程的待应用记录。商铺分组号为 257 至 1280，普通组仍按历史步号创建。只有处在此街道历史中的商铺才可随路平移。单独放置的建筑、保留树和分组外设施不参与搬迁。

```powershell
cargo test --locked -p owf-session --test editor_street --test editor_groups --test road --test editor_landscape
pnpm exec vitest run packages/client/src/street-path.test.ts
```

合成样本用负高度地块、跨页地表和正东十格改线。把酒馆门头改为金块，组内添铁块吧台，退组后另放灯，锁定鱼市。验证原路恢复、新铺位接路、锁定铺位另接步道、离开窗口再返回、重开工程撤销和重做。另测保护区绕行、失败不换修订、自动林地恢复和手种树不动。招牌用方块图案验收，未覆盖手写文字实体。商铺首批只接 Java，默认要求能完整放下模板的平地，无法验证的实体、附加层和临街铺位拒绝提交。工程改动不自动写回源世界。

## 保存当前街道预设

在同一工程完成组内手改并应用，打开“程序化 → 画路径 → 街道预设”。只勾选要独立收录的店铺。保存时按当前 token 和 revision 提取已加载的外框，使用组成员坐标过滤邻店、灯和空地，重新定位到局部坐标，再由 Archivox 进行 Sponge 编码和回读。非成员格作为结构空位保存。勾选项写入本机素材库新条目，没有勾选的沿用内置模板或上一次绑定的版本。

预设记录存于当前设备的 `owf.street-presets.v1`，记录路宽、铺装、灯距、选路风格、商铺顺序、选中素材的固定版本与入口方向。没有保存源地图路径。新工程加载时只读取该版本，库中新版不替换既有预设。版本已删除或摘要不符时停止。预设目录写入失败时，撤回本次批次创建、且未再被使用的独立副本。实体数据无法按该模板迁移时停止收录。

```powershell
pnpm exec vitest run packages/client/src/street-preset.test.ts
cargo test --locked -p owf-session --test editor_street --test editor_groups
```

测试将同一街的两家店标为手改，只勾选其中一家。使用真实 Sponge 编解码和内存素材库验证独立版本、排除非成员灯具、第二个工程读回、发布新版后仍读旧版、目录失败撤回。Rust 用合成模板核验跨朝向门槛、手改格、危险方块拒绝和禁止覆盖正在改线的既有商铺。桌面端持久化使用现有 IndexedDB 素材库，实际跨窗口加载待集成验证。

## 手刷林区与本地单株

“生态 → 刷林区”按整个拖动路径补充林区，“擦出空地”写入持久的排除列。沿用连续笔刷的采样、覆盖和历史入口。每次松手独立应用，整笔可撤销。选择林区后仍可调密度、种子和树种。切换到圈地，单击林中树干或树冠，再选“保留林中这棵树”。单株列表可移动或移除。手动保留的树优先于新生成的树。

本地树种使用现有 Java Sponge 素材和确定版本，工程保存内部快照，不依赖原件持续可用。当前限单根、最多 512 方块、幅度 15 格以内、高 24 格以内，所有原木、木块和树叶须连通。林区内容增加可选 tree、painted，工程增加可选 saplings，缺省仍用内置树。单株功能不含树木编辑器。

复跑 `cargo test --locked -p owf-session --test editor_landscape` 与 `pnpm exec vitest run packages/client/src/terrain-tree.test.ts`。用本地云杉测试刷林、选中保留、删除林区、工程重开、移动单株和撤销，并验证更换种子或密度不会覆盖擦出的路径。无连接树冠在预览前拒绝。

桌面联验入口为 [verifyEditorLandscapeFlow](../../tests/editor-landscape-flow.ts)。从全新桌面实例打开内存合成的 45×16×45 蓝图，检查折线雕刻、应用与撤销，画街道、东移 10 格并锁定第二家店铺，记录预览图后应用、撤销和重做。

## 净空、配套建设与全宽道路

新画山地在求值前检查门口、建筑、手改、手种树及浅层空腔，保留一圈退让空间，再逐渐增加高度。已记录的退让位置随工程恢复。移动既有山形遇到后来的手改，仍须逐格核对，不能按旧地貌覆盖。

“地形 → 坡面衔接 → 预览挡土墙和台阶”只捕获下一次拖动。沿主轴规划 2–64 格的直线，每格至多抬升一级，首尾留落脚点。复用当前地表和已知格检查，三格全宽核对地下支撑和两格净空。只接受能安全填筑的坡面。受阻时回报坐标，不挖穿现有坡体。确认后按手工设施计入普通修改历史。刷林区时同一低频只读预览会分别显示将增加和去除的树干与树冠格。

合成窗口复验 `editor_landscape` 15 项、`editor_street` 7 项、`editor_groups` 4 项、`road` 6 项。五格断面在 34 排地面上外侧切下 34 格、另一侧填入 34 格，外一列不动，撤销清空净修改。固定两端锚点，水岸平移四格时中段连续九排从 X=-4 移到 X=0。山路绕开四格高脊线，浅层通道上方未铺装。镜像坡面各建三级台阶，验证全宽、取消、应用后手改保护和撤销。新街道可设 4–32 格地灯间距，0 为关闭，间距进入街道预设。支持的道路仅在地表落地，不得跨越未知或无支撑的沟槽。

## 联动增补复验

最终同批次执行以下专项。前一节的数字是增补前的阶段记录，不与这一批重复累加。

```powershell
cargo test --locked -p owf-session --test editor_groups --test editor_landscape --test editor_street --test road
pnpm exec vitest run packages/client/src/terrain-tree.test.ts packages/client/src/terrain-trail.test.ts packages/client/src/terrain.test.ts packages/client/src/street-preset.test.ts packages/client/src/street-path.test.ts packages/viewport/src/terrain-feedback.test.ts
pnpm exec tsc --noEmit --pretty false
```

Rust 共 39 项通过，分为普通组 4、地形生态 17、街道 12、既有道路 6。Vitest 六个文件共 14 项通过，最后一次 TypeScript 检查无诊断。

- **路和林地。** 在已建街道上重新布林、换种子，再移走道路。旧路段恢复的橡树原木和树叶逐格等同于直接用新种子生成的对照林区。只更改林下蕨类密度时，树干和树冠不动。扩湖后有效岸线上的甘蔗从 32 格调整为 40 格，旧岸植物退去，再扩大淹到手种树时整次拒绝。
- **转向和换铺装。** 道路转向时优先保持原朝向，原朝向无法容纳时检查安全旋转。测试含手改门头、转向后的门前通路。只换铺装时路线、分组和两家商铺内的手改均不动。酒馆优先街角，鱼市优先临水位置，八格内没有可靠水岸会提示只保留沿街摊位。没有建造新码头。
- **双店跨图。** Rust 回归先改酒馆金块门头、铁块吧台和面包店翡翠块橱窗。仅快照酒馆，再把原街门头换成钻石块。在新工程放置快照，逐格核实金块、铁块和原版浅蓝玻璃橱窗，同时确认原工程仍有最新的钻石门头和翡翠橱窗。客户端另用真实 Sponge 编解码和本地内存库确认独立副本及固定版本。基岩窗口复测原生铺装、地灯、重开撤销，并拒绝跨版套入 Java 店铺。
- **桌面。** 集成负责人已报告 Windows 用例 `editor productization · terrain, forest and existing streets` 首次通过。该 helper 实际覆盖合成蓝图导入、折线松手、撤销、两店移街和锁定，未覆盖桌面上的素材库跨图、真实游戏重进或完整联合城市评分。没有读写用户地图。文字告示牌、库存等实体不会在街道模板中无损迁移，遇到不支持的数据会拒绝操作。

## 主视口山脊、真实街区与节点联动

在导入的桌面工程中，地形页「山脊控制」支持沿线画山、拖端点、平移、拉峰高与拖山脚。移动手柄只请求只读反馈，松手后核对候选再应用。普通雕刻沿用松手提交。程序化页「圈街区」支持画轮廓、沿用选区或复用已有区域轮廓。单区轮廓由 3 至 256 个控制点构成，包围盒两边均为 8 至 128 格。求路使用同一份工程地表、保护与归属，围合方案需要产生具有可建地和临街面的地块。市场按可用岸线方向选路，缺水时保留沿街摊位并提示。选「节点蓝图」可核对已注册的六个节点与实际读写量，编辑路宽、铺装和自动植被避让，选中铺位节点可查看对应商铺组。

```powershell
cargo test --locked -p owf-session --test editor_landscape --test editor_street --test terrain_contract --test terrain_handoff
pnpm exec vitest run packages/client/src/street-preset.test.ts packages/client/src/street-path.test.ts packages/client/src/terrain-handles.test.ts packages/viewport/src/terrain-handles.test.ts
pnpm exec tsc --noEmit --pretty false
```

本轮 Rust 四套分别通过 18、18、7、3 项，Vitest 共 8 项通过，TypeScript 无诊断。样本均为合成数据。

- 山脊跨页移动 16 格，附着笔触随山移动，固定笔触保留在旧址。拖动反馈与应用后结果一致，重开和撤销可恢复峰高。另一用例把山脊从 Z=0 移至 Z=10 后再铺路，核实旧址 Y=-8、新峰 Y=-5、相邻路面高差不超过一格。此后的单街联动见下节。
- 自交轮廓拒绝，空地内的街区闭合且所有新写入均在圈内，六个节点变化总量等于实际写入量。横向宽于纵向的选框里河岸沿 Z 轴延展，市场仍沿真实岸线生成。
- 新开「保留所有生成树」会改变旧路线时，常规换铺装预览拒绝。显式「按当前地形重算」可预览绕林改线，逐格比对树干树冠，一次撤销恢复原路。跨工程预设保留布局和避树策略，新轮廓由当前工程提供，不复制旧地图范围与位置锁。
- 桌面 helper `tests/editor-landscape-flow.ts` 在已有两店移街流程后新增画山、拉高 3 格、撤销、按窗口圈地和六节点检查。集成轮次 joint5 已通过该流程至 r13。当前街道蓝图沿用固定依赖，未开放自由连线。

## W10a 单街与山体联合预览

后续门前踏步补测令 `editor_street` 增至 22 项，全部通过。三格宽街道的两家店都能在路肩布置踏步，单格路保持中心净宽。移动受影响店铺时保留原门头方块，核对搬迁与门前踏步随山形改变，一次撤销同时恢复所有格。

使用 `cargo test --locked -p owf-session --test editor_landscape --test editor_street --test editor_groups --test terrain_contract --test terrain_handoff`。本轮分别通过 18、20、6、7、3 项。新用例将山移回已建设的街道，比较读回反馈、取消前后的工程字节和重开后的联合撤销重做。一次提交后旧峰与新峰两处路面高程互换，再把路移走，两处恢复到新的山体基底。另测重叠两条道路、后改金块路面、锁定的店铺和门口均不能自动覆盖。

桌面 helper 新增 r14 至 r17，画山跨越一条现有街道，出现一次联合预览，提交后仅需一次撤销，原街道仍可编辑。已在桌面集成轮次 throughput2 复跑通过。

## W10a 跨水路段

用 `cargo test --locked -p owf-session --test editor_street` 复跑，25 项全部通过。用 `cargo clippy --locked -p owf-session --test editor_street` 检查同一目标通过。桥梁端点与客户端契约另测 `pnpm exec vitest run packages/client/src/street-path.test.ts packages/client/src/street-preset.test.ts packages/client/src/terrain-handles.test.ts packages/viewport/src/terrain-handles.test.ts`，9 项通过。

- 合成河道水面 Y=-7，三格宽的桥横跨四行水，桥面 Y=-4。核实 12 列的河床、水面、桥下两格不写入。移到另一侧并反向画桥后，原桥面恢复为空气。重开工程撤销后逐格比对初次过桥方案。
- 抬高一侧引道两格，纵断面跟随新岸坡，桥面标高、水面和通行净空不变。一次撤销恢复地形和道路。将山直接移向桥下范围时整笔拒绝。
- 水位不齐、桥下遮挡、桥面已有结构、单岸长度不足、斜桥和水面宽度不完整均拒绝。跨水模式不建桥墩，不覆盖河道，尚未支持斜向、多汊河和多桥拼接。
- `tests/editor-landscape-flow.ts` 的 `verifyEditorBridgeFlow` 是独立合成蓝图桌面流程，先检查店铺踏步，再建桥和改线。此节只记录已实际运行的引擎与客户端用例，新增桌面流程另由集成验收。

## W06b 真实格式完整世界与异地林区

`tests/editor-landmass-fixtures.ts` 生成两个独立目录。Java 使用压缩 `level.dat` 和带区块坐标、调色板、压缩记录、扇区表的 Anvil 区域文件。基岩使用小端 `level.dat`、CURRENT、MANIFEST 及校验过的 LevelDB 日志。两者均含 21 个区块，地表 Y=70，设有一座木仓库和地下一条双格高空道。坐标与全部方块均为本测试构造，不需要用户游戏存档，没有启动游戏。

```powershell
pnpm exec vitest run tests/editor-landmass-fixtures.test.ts packages/client/src/voxels.test.ts
$env:OWF_LANDMASS_FIXTURES = (Get-ChildItem -LiteralPath target -Directory -Filter 'landmass-fixtures-*' | Sort-Object LastWriteTime -Descending | Select-Object -First 1).FullName
cargo test --locked -p owf-session --test landmass_world -- --ignored
cargo test --locked -p owf-session --test editor_landscape --test editor_street --test terrain_contract --test world_edit
cargo clippy --locked -p owf-session --test landmass_world
pnpm exec tsc --noEmit --pretty false
```

两个存档回放、55 项编辑回归、7 项夹具及客户端校验均通过，聚焦 Clippy 与 TypeScript 通过。原生回放从文件抽取真实区块记录与数据库，经 `Browser::open`、`window`、`editable_window` 和 `Editor::world_window` 进入编辑流程。重开时释放浏览器，只用工程字节。

- **保护与取消。** 仓库 X=-11、Z=-11，地下空道 X=22、Z=17，当前窗口以外的 X=32 都拒绝施工并保留坐标。未应用山脉预览时取消，导出工程字节与预览前完全一致。把窗口横移一个区块，进入只看得到半片林区的位置，再尝试删除完整林区，原工程保持不变。
- **远处独立区域。** 在 X=0 附近跨区块建立山、林、湖、山脊及可改线街道，去 X=128 新建第二片林区并落笔。旧实现将两地之间的空白也计入 126 格预算。现在只计算当前窗口内的相关区域，保留全工程编号、层次与树木归属。对原地林区与远地林区分别疏林，逐格核实另一侧内容没变。位置锁、未知页、旧址与新址的保护检查继续生效。
- **离线重开。** 另存后离线重开改林木密度、山脊坡宽，再让新山体接触现有街道。再次另存、离线重开，撤销和重做分别对比地形文档、街道报告和逐格更改。改线后还能回到另一处备份窗口撤销并精修远林。
- **桌面实测。** 在已构建的桌面应用运行 `pnpm exec playwright test --project=desktop --workers=1 -g "landmass saved world"`。首轮 ship6 因客户端误拒绝零候选的冲突提示而失败。增加显式拒绝标记后，ship7b 的 Java 与基岩均通过。两套皆从「浏览完整世界」选择目录，演练未读边界、圈山取消、创建山林湖、画脊拉峰、建街改线、地图跳转 128 格、落笔返回和「另存工程」。从小屋打开独立工程后复核两个备份位置，离线疏林与改线再撤销。源文件和另存工程在后续编辑中未被改写。第二片异地林区、半片林区拒绝和二次联合重开由原生回放覆盖。

当前单次编辑窗口仍为 3×3 区块。一个连续区域、移动前后的范围及树冠必须在当前完整窗口内，缺页时要求返回原区域或补读。没有扩大全图读取，也没有将未观测范围当作空气。此处验证的是 OWF 完整存档读入与工程重开，没有验证游戏客户端载入或对原存档回写。
