# 地形、节点、材质与智能方块化的复用约束

[开工决策表](../REUSE.md) · [版本与源码入口](SOURCES.md) · [建筑与街区](BUILDINGS.md)

下面是调研给后续任务的约束和候选。引入这些算法前先对照现有实现、许可和小样本。当前三维视口能显示部分异形块，不代表已经实现自动判形、地形引擎或通用节点编辑器。

## 一、世界生成与手工雕刻

**一份地表和水系**。统一世界种子、坐标、尺度、海平面、边界、出口、手绘山脊和保护区。粗高程决定流域和交通方向。用 TerrainForged 作地表与水系对照，Tectonic 贡献曲线、区域混合、山脊细节和按需三维密度。不要把两套成品高度相加，避免抬高已切好的河床或叠加海平面。

| 任务 | 先查源码 | 实施边界与验证 |
| --- | --- | --- |
| 噪声、陆地、区域 | TerrainForged 的 NoiseUtil、TerrainProvider、RtfTerrain，Tectonic 的 raw_continents、regions | 复用 Perlin、Simplex、Worley、扭曲、阶地和权重。样条保留导数、端点外推和单控制点。密度控制值不能直接当方块高度。保留完整 64 位世界种子，为模块派生稳定子种子。 |
| 山脊与风化 | Tectonic 的 ridges、weathering、vertical_scale、offset/final、ConfigNoise | 先归一化不同数据包版本的字段，再核对差分扭曲、偏移顺序、频率和尺度。山脊增强在主河切割之前。高度场负责大部分地表，洞穴、隧道、拱、悬挑与地下河才局部使用三维密度和独立流体规则。 |
| 主河和溪流 | SimpleRiverGenerator、BaseRiverGenerator、RiverCarver、StreamNetwork、StreamCarver | 主干规划与河谷、河岸、河床剖面分开。主河几何分叉不等于流域汇流。可接作者样条、指定入海口或粗高程规划。溪流先追踪和找洼地溢流，再依据最终表面约束湖岸、水位和床底。保存固体顶面、流体与禁建范围。河道权重不是实际退距。 |
| 侵蚀和坡度 | TerrainForged 的 rtf/tile/filter/Erosion、Smoothing、Steepness、GeneratorContext.tileBorder | 固定计算块、补采样范围、迭代次序和水滴种子。该基线 128² 核心默认取到 160² 后裁边，512² 编辑分区可负责调度。就地滤波不能随意并行打乱。已有路径落地的两格邻域不适用于全局搜路。 |
| 雕刻、平台和路床 | Terrain3D 的 terrain_3d_editor.cpp、terrain_3d_data.cpp，Godot Road Generator 的 terrain3d_road_connector.gd。WorldPainter 的 Flatten、Smooth、Tile 仅对照操作 | 保留基础场、相对雕刻、绝对定高、蒙版和覆盖层。笔触一次确定高度和退让方式，支持填高、削低、平滑及羽化。整笔可撤销，固定入口不随换种子漂移。道路变更合并刷新旧新影响带，复核水路、净空与通行。 |
| 城市贴地 | Arnis 的高程后处理、terrain_surface 和 level_profile，Lost Cities 的路网，CityGen 的地块 | 用最终高程检查坡度和水域，逐栋设置锚点和入口。跨区要有唯一归属。桥、涵洞和平台施工后重新检查，细节见建筑专题。 |

**上游验证能说明什么**。TerrainForged 探针中同种子、打乱与并行样本结果一致，109 条溪流样本无逆升。512 对边界点的平均跨边步差 0.230 格，块内 0.199 格。不能宣称全部边界严格无缝。原高程中种子 1 与 4294967296 折叠后出现相同结果，负整点 floor 也需对照。兼容行为与正确世界页索引分开，覆盖整数两侧、负页、海岸和河谷。Tectonic 做过 27 项注入已知输入的标量断言，未运行完整模组。实验采样器在 x=100、shift=8、scale=0.25 时批量和单点分别得到 27 与 33。预览和批量要共用一种已验证坐标语义。

### 圈选区域的算法候选

[世界规划模式](../prd/009-world-planning.md#世界规划模式)先从 [OWF 地形图层](../../crates/world/src/terrain/layers.rs)与[已有测试](../../crates/world/tests/terrain_layers.rs)接续。下列固定版本做过隔离样本，只用于选型。引入前仍需复核依赖与许可，验证能否尊重手绘边界、孔洞、世界坐标、受保护格和取消操作。

| 用途与源码 | 样本观察 | 接入前要验证什么 |
| --- | --- | --- |
| 大地貌与水系 · [TerrainForged](https://github.com/foldedapples/TerrainForged/blob/f623776a812486c5cd55eb29d610a433bc52f052/common/src/main/java/net/freak4u/terrainforged/engine/worldgen/TerrainEngine.java) | 独立运行 common 引擎。种子 12345，从 X=−7136、Z=8224 采样 512² 列，预览与最终高度分别向下取整后有 247,354 列不同 | 作为可选离线地形来源。湖盆、选址和导出读取最终地表及水系，再合成手工修改。不能直接用拖动草图决定水位 |
| 轮廓运算 · [iOverlay 9.5.0](https://github.com/iShape-Rust/iOverlay/blob/84c5fb14931eebbdcf52175daa81b206fadbdfce/iOverlay/src/lib.rs) | 29 × 17 的矩形扣去 5 × 5 内院得到一外环、一内环 | 验证格心归属、接触边与跨负坐标分页。水平轮廓另需指定三维表面 |
| 局部雕刻与蒙版 · [symbios-ground 0.4.3](https://github.com/TheJanusStream/symbios-ground/blob/59980670a8f34bf802de905ebbd808147893f20c/src/shapes/land.rs) | 128² 地表移山 16 格，更新范围 2,745 格，结果与全量重算相同。[材质映射](https://github.com/TheJanusStream/symbios-ground/blob/59980670a8f34bf802de905ebbd808147893f20c/src/splat.rs)四条规则均未命中时仍输出第三层满权重 | 独立保留规则命中信息，无命中保持原材质。其坡度量为 `1 − normal.y`，不能把角度直接传入 |
| 细节与树位 · [FastNoiseLite 1.1.1](https://github.com/Auburn/FastNoiseLite/blob/4603b31a3e2a77e98cd0083463b62b745126a0da/Rust/src/lib.rs)、[fast_poisson 1.0.2](https://github.com/Kromey/fast_poisson/blob/5c8273cb790c600219fc32121f70458220ac9dfe/src/lib.rs) | 单精度下 16,777,216 与下一格的坐标重合。种子 1898，128² 平面最小间距 6，得到 298 个浮点候选 | 远坐标、取整后的间距、跨页树冠及林间净空分别验证。在规划区域内只生成候选，原始森林的素材与避让由 OWF 决定 |
| 城镇预留区 · [symbios-tensor 0.7.0](https://github.com/TheJanusStream/symbios-tensor/blob/67faa1bb7c4110d8809b5615ebaea934a94b07d2/src/lib.rs) | 在 OWF 河谷和 TerrainForged 山地均生成了道路与矩形地块。[分片接口](https://github.com/TheJanusStream/symbios-tensor/blob/67faa1bb7c4110d8809b5615ebaea934a94b07d2/src/streaming.rs)不保证道路跨片相接 | 先固定规划区出口。复核建筑实际占地、入口、道路和保护区，禁止仅按地块中心落楼 |

## 二、专业地编、节点与方块材质

- 按[界面规范](../UI_GUIDELINES.md)复用已有停靠布局、工具栏、视口、资源面板和属性组件。参考 UE5 操作习惯，右键飞行时 WASD、Q/E 和滚轮由相机接管，F 聚焦。手势开始时确定接收者，输入框、中文输入法、菜单、弹窗和失焦要隔离。Esc 取消候选，撤销只针对已提交操作。Alt 环绕、吸附、变换手柄、雕刻快捷键是待评审交互，不可写成当前全支持。
- 地编和 Houdini 式节点编辑共用一份工程与求值器。优先比较 React Flow 与 Archivox 工作流画布，画布处理端口和连线，Rust 维护图语义、求值和候选。TerrainGraph 参考样条、印章、版本缓存。VisualTerrain 参考混合及子图输入，独立识别合法共享依赖和环路。Godot Voxel 参考区间分析、按输出裁剪和分块执行。Hesiod 只对照端口、烘焙和蒙版工作流。
- 方块材质蓝图先用母图、可复用子图、实例和稳定参数 ID。UE 材质实例、Houdini 具名蒙版及 HDA、Substance Designer 参数公开、Axiom 表面渐变、WorldPainter 混合材质和 Archivox 材质族提供交互参考。先用预设验证“雨后山城”和“潮湿墙脚”。查看中间结果、旁路、锁定和应用须分开。暂不要求通用脚本蓝图。
- 首批 15 个候选节点按需取用。输入为地表高度、建筑表面、具名蒙版、手绘层。分析为坡度、相对高度、斑块噪声。蒙版为范围曲线、取反、组合、来源筛选。材质为方块池、加权混合、确定性选块、候选输出。先查现有 BlockFilter、WeightedPalette 与候选 API。明确二维列投到哪个三维表面，硬排除优先于手刷补选，空池或零权重保留原状并解释原因。
- 区分侵蚀前控制量与侵蚀后的实际坡度。缓存键包括算法版本、有效参数、输入指纹、资产与覆盖层版本、种子、原点、范围、分辨率和邻域。移动画布或改显示名不触发重算。检查一格应能反查来源、权重和排除原因。尽量按需追溯，避免常驻整城逐格轨迹。
- 种子 12345 的 512² 山地、35° 坡度样本中，16 格分块不补邻域会改判 2,630 列，补一圈后差异为零。步长 2、4、8 的粗采样对齐内点分别有约 4.93%、12.10%、20.84% 改判。每个算子声明自己的邻域，不能统一固定一圈。低分辨率重算标为草稿，提交前以原精度复算并展示差异。仅缩放显示不重新判材。

## 三、原生方块化与曲线

1. **先看输入。** 已有方块保留离散状态，禁止无故转网格再反推。原生屋顶、拱、样条、球体可直接提供内部查询。封闭 GLB/OBJ 先评估 mesh_to_sdf，确认符号与单位。开放网格、细杆、窗棂保留三角形相交证据、壳厚和保细节标记。只对边界局部加密。不要让生产流程依赖 Blender、bpy、.blend、UE 或 Houdini 运行时。
2. **先验证已有判形器。** 首选核对 Nucleation 的 `src/building/contour.rs` 中 `fit` 和 curves.rs。对一格作 4³ 体积采样，比较空气、整块、两种半砖及 24 种楼梯候选。误差相同保留先出现者会漏薄片。VoxelVision 4.2.0 的八角模板可作几何对照，角点全空不能排除穿心细杆。使用格心、面心、子格和表面证据复核。形状模板和采样策略是两件事。
3. **先约束再选材。** 保护区、手动挖空、必要开口、支撑和通行净空先筛选。评估多填、漏填、轮廓与邻域连续性，稳定打破平分。从具备目标形状的材质族选色。缺少相应半砖或楼梯时说明保形、保色与回退。Arnis 的雕像评分脚本仅适合对照，Shape Layers 的内部 decide 未公开导出。
4. **邻块决定最终形状。** harpas 与 sapling 可对照楼梯、墙、栅栏和门的邻接状态，需适配各自注册表。Java、基岩分别验证。八分格掩码 0x1F 在两套实现可分别为朝西外右和朝北外左，先比占用再比状态与邻块更新。限制迭代次数，不稳定就报告冲突。未加载邻居保留未决，不能当空气。Nucleation 所查版本写出第二层全为 -1，不能取代本项目保真结构补丁。
5. **共享构件。** 同一曲线支持桥面、围墙、护栏、实体和开口。保留原始控制点、锚点、路径里程、实例种子和落格结果。两端平台、楼梯、净宽和桥下空间有独立约束。树干、分枝、树冠和散布共用种子、间距、坡面、密度与排除区。替换材料若改变碰撞要复查路线。几何性能问题先比较 block-mesh-rs 的合并策略和本仓库 owf-geometry。
6. **验收。** 比较 24 种楼梯、上下半砖、旋转镜像、薄檐窄窗、开口房、曲线与 GLB 同桥、跨分区围墙及手工开口。整块和乱序分块结果对照。比较碰撞、通行、轮廓、缺口、运行时间、峰值内存与目标版本回读。上述开源判形候选来自源码调研，未由该调研证明已通过项目编译或游戏实测。
