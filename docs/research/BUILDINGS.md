# 建筑、结构、MCP 和街区的复用约束

[返回开工决策表](../REUSE.md) · [上游固定版本与源码](SOURCES.md) · [地形与材质](TERRAIN.md)

**适用范围**。以下是着手对应任务时的检查顺序。先用本仓库已有实现，P1-09 的 [Sponge 编解码](../qa/P1-BLUEPRINTS-SPONGE.md)已实际接入。其他外部能力按候选处理。单体建筑以可复用蓝图为单位，街区以道路、地块、建筑实例、连接和公共路线为单位。单体可离线导入、生成、手修、存为变体，街区放置不再次依赖 AI。

## 一、先拆解 Archivox 现成能力

对照版本为 [Archivox 2.0.2 · d3df54c](https://github.com/ariamather/Archivox/tree/d3df54cf229ef47166b48de3a71d542ad08c44e6)。路径以其仓库为根。优先保留能独立运行的模块，通过文件、局部选区和候选结果衔接。切勿把另一个应用的全量状态树挂到世界编辑会话。先找调用方和测试，必要时用相同小样本比较行为。

| 准备做的功能 | 必查入口 | 复用决定和缺口 |
| --- | --- | --- |
| 单体编辑与历史 | `apps/studio/src/App.tsx`、`editor/BuildStage.tsx`，`packages/core/src/index.ts` 的 SceneHistory、同目录 sceneOverlay.ts | 独立单栋任务优先评估现有工作台或交换建筑快照。世界版本、保护、跨区冲突和撤销继续走 owf-session，禁止再造第二套世界历史。 |
| 批量生成建筑变体 | `apps/cli/voxel.mjs`、`pipeline.mjs`、`seed-worker.mjs` | 先复跑配方、固定种子、批处理和验收报告。能从 CLI 获得建筑资产就适配输出，避免同功能生成器和任务池。离线核心不强制用户另装 Studio。 |
| 曲线、拱、放样、屋壳、楼梯、变换 | `packages/workflow-kernel/src/programCapabilities.ts`、`agentProgramsV2Compiler.ts` | 优先评估现有施工算子和参数化构件。补地块、世界坐标、标高和保护映射。由 Rust 校验候选。 |
| 楼层、房间、精装与通路 | `packages/core/src/workflowTemplates.ts`、`workflowPlanning.ts`，工作流内核的 `workflowInspectionPaths.ts` | 复用整栋、分阶段、导入精装和参考图流程。逐项检查入口、门洞、楼梯、净空和双向路线。单栋检查不能替代跨楼和街区可达性。 |
| 材料、渐变、表面散布 | 工作流内核的 `agentMaterialsCatalog.ts`、`agentProgramsV2Surfaces.ts` | 优先复用材质族、搜索、渐变、局部替换与散布规则。坡度、湿度、道路退让、实例覆盖接统一材质图。 |
| 蓝图与工程交换 | `packages/project-file/src/index.ts`、`packages/schematic/src/exchange.ts` | 查 .voxelproj v5 的构件、历史与素材，以及 schem、litematic、Java NBT、旧 schematic、genMC JSON。优先用已有编解码器，不把 .voxelproj 直接改名为 .owfedit。 |
| Java 资源与朝向 | `packages/mod-resources/src/index.ts`、`blockstates.ts`、`state-rotation.ts` | 核实模型继承、变体条件、方向域、铁轨、连接键与自定义循环。与现有解析器和 Rust 变换逐样本核对，缺失规则走共享模块。不能猜测基岩数字枚举。 |
| 近景渲染及分页 | `packages/core/src/scenePageIndex.ts`、`renderProtocol.ts`，Studio 的 `chunkMeshBuilder.ts`、`buildRenderer.ts`、`editor/viewportPageScene.ts` | 检查增量上传、透明排序、图集、剖切和拾取。本项目已有几何与拾取，优化先测脏页和显存。流送、远景、任务预算按世界规模另验。 |
| 画布、步骤和缓存 | Studio 的 `WorkflowGraphCanvas.tsx`、`workflowGraphLayout.ts`、`workflowRunInvalidation.ts` | 比较布局与布线、按部件失效和 React Flow。建筑任务图、地形数据图各有求值语义，共用已选的画布能力。 |
| MCP、预览和回执 | `apps/relay/mcp.mjs`、`apps/relay/catalog.json`、Studio 的 `agent/router/dispatch.ts` 和 `bindings.ts`、`packages/agent-tools/src/edit-transaction.ts` | 优先对照既有候选、提交、丢弃、回执及工具目录。正式的范围、权限、过期检查和写入继续由本地会话负责。 |
| Java 存档和基岩结构 | `packages/world-save/src/section.ts`、`region.ts`、`sink.ts`，`packages/schematic/src/bedrock.ts`、`agent-export-bedrock.ts` | Java 1.20.1 编码可作对照。基岩两个出口对未知方块行为不同，不能用任一路径代替现有结构补丁和回读验证。 |

**历史证据**。上游 CLI 的种子 42 样楼两次得到相同 363 格，验证过撤销、重做、工程重开和单一楼梯朝向。上游完整复跑 1,141 项，1,133 通过、2 超时取消、6 跳过，退出码 1。单独加长超时的诊断通过不能写作全套通过。百万格探针中 SceneHistory 约 204.3 MiB，单独 ScenePageIndex 约 1.33 MiB，两者覆盖的数据不同。所查 Studio 限制每轴 768、总体积 67,108,864 格，交换层另有 1,000,000 格预检，基岩结构分片为 64×384×64。三者不可混用，也不是 OWF 的限制。不能从页索引内存推导整城帧率或宣称已实现整世界编译。

## 二、结构和世界文件要分开验收

1. 已有 [结构补丁](../../crates/formats/src/structure/patch.rs)和[会话导出](../../crates/session/src/editing/structure.rs)直接处理原始结构及其工程副本。Archivox 的 exchange 导入列表未见 .mcstructure，结构导出也未提供保留原文件全部层和附加数据的局部修改语义。这个缺口是保留当前实现的理由。新格式先用现成转换器，不能平行维护相同格式的第二个写入器。
2. 先确定版本、维度、原点、坐标和层。OWF 页内序为 `x + 16*z + 256*y`，结构线性序为 `z + sizeZ*(y + sizeY*x)`，Arnis 所查基岩子区块序为 `x*256 + z*16 + y`。分别使用适配器和非对称尺寸、负坐标、跨页样本，不复用错误的线性索引。
3. 编辑必须区分 -1、显式空气、未载入、主层和次层。主层预览、完整原始 NBT、面索引各有用途。保留调色板顺序、类型、版本、实体及未知字段。未经支持的含水、容器、重复映射或未知状态明确拒绝，不能静默改空气或丢层。先核对 [P1-STRUCT-01](../qa/P1-STRUCT-01.md) 与[当前导出范围](../EDITING.md)。
4. 游戏文件只导出独立副本。检查已改格、未改格、元数据、压缩与未修改时字节一致性。在不同阶段记录预写状态、首次保存、重读和游戏内邻块更新。原有建筑工程、蓝图、游戏结构、Java 区域和 .mcworld 分开描述。当前基线在单一有效版本下仅允许补充无属性的空气、圆石、玻璃和金块，其他新状态需先验证映射。
5. 完整基岩世界写入先评估 Arnis 的 `world_editor/bedrock.rs`、v9 子区块、第二层、批写和其锁定的 leveldb-rs。不要直接换普通 LevelDB。另验目标平台版本、自定义 Addon、负 Y、含水楼梯、容器及实体。不要从结构回读推断整世界可用。

## 三、MCP 建筑工作台与返工

- AI 建筑工作台入口放在 MCP。编辑器负责选择、保护、差异、手修、验证和应用，离线编辑不能依赖在线模型。普通建造、已有地块改造、场景生成与蓝图编辑分开。PixelBuilder 仅有页面与教程观察，没有验证其后端、规模、性能或游戏交付。参考图要标明约束的是体量、材料还是局部细节。
- 现有 Archivox relay 的内部模板不证明已提供标准 MCP Prompts 或 Resources。接入前检查实际能力协商。初始化只讲工程边界、任务恢复和权限。任务模板覆盖按文新建、导入精装、局部改建、生成变体和复核。节点指导按需加载。工具写清必需输入、写入副作用、返回和错误恢复。检查点、版本、允许的下一步由工作流保存。
- 借鉴造境的阶段检查，使用自行编写的提示与规则。先读工程与目标版本、可写范围、周边只读上下文和锁定对象。再给出候选，必要时先看白模，按同一组检查点复查。模型不获直接文件写入权。过期、切换工程、保护变化、重复请求、取消、进度和失败恢复由本地强制检查。首选本地 stdio 方案，其他传输另评估。
- 锁首层商铺，二层改旅店，保留东桥。必须同时检查楼梯到客房、桥头到走廊、桥下街道。衣柜挡路只移衣柜，漏测桥下就补测。报告区分失败、未知、未复测、未实机验证。不得靠删检查点消除失败。返工无改善或预算耗尽时保留最近合格版本，无合格结果保留原工程。手工移动桥头后旧预览作废。
- 母版和变体保留构件、连接点、依赖、来源与版本。手绘、导入、程序化与 AI 使用同一资产约定，断开模型后仍可放置和编辑。复用[编辑契约](../CONTRACTS.md)，按同一输入比较 UI、CLI、MCP 的结果。完整流程仍待实现。

## 四、从连片街区到单体连接

- 世界坐标统一，路网、道路纵断面、地块选址、建筑实例与写入分开。一个 XZ 允许多层路面和入口。The Lost Cities 可参考主次路、短桥、跨区边唯一归属、楼层与损毁。Arnis 的 level_profile 用固定标高和动态规划控制纵断面，另加最大纵坡、绕行和隧道的硬检查。minecraft-citygen 先看标牌入库、道路端口匹配、四邻地块、连续临街面、临街旋转、占地和装配。不能把统一 ground_y 减去地面偏移当作山地标高求解。种子 12345 的 432×432 山地样本中，两种二维排布分别有 316/325、297/318 栋占地高差超过 4 格。先测地基、支撑、挖填、溪流和入口，无法满足时允许留空。
- 街区先定公共空间、必经路线和上下层入口，后选楼、墙面和连接。先用模板建立基线，局部模块再比较 WaveFunctionCollapse 和 DeBroglie。约束传播失败时有限回退装饰、连接样式和未锁定楼栋，不能让局部拼接替代全局通行和支撑检查。
- 连接点按用途区分 wall_attach、door、bridge、roof、balcony、rope、vine、stairs、awning、utility。除锚点还要表示法线、可用面、开口、落脚面、净宽净高、方向、跨度、保留体积和归属。贴墙、开洞、改室内分别授权。共享墙拆单侧仍需封闭。自动分析外轮廓、门窗、楼层和平台只产候选，支持人工标记和改正。元数据独立绑定资产版本及局部原点，变换同步更新，替换源资产触发复核。
- 先通主路、桥和楼梯，再加捷径、绳索、彩旗、管线、树木与摊位。连接曲线可用悬链线或带下垂的抛物线，落格后复核整段和头部净空。枝叶避让门窗、通路和手工物。风格控制材料与密度，不自行改变通行权限。跨区连接只生成一次，移桥只重算旧新影响范围及依赖。
- 候选样本为下街 Y=64、露台 Y=72、阳台与上街 Y=74，桥跨 9 格、高差 2 格、目标净宽 3 格。跨度 3–15、高差 0–3、宽 2–4 是待测参数。验收两端可达、桥上双向、桥下畅通、栏杆不侵占净宽、拆桥后孤岛诊断和乱序分区无重复。必经桥与允许绕行要分开，不能仅看俯视图。
