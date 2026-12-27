# 首版编辑契约与共用样本

## 当前工程的地形与街道联动

- `op.street.bridge` 缺省关闭。显式开启时仅支持沿 X 或 Z 轴的两个端点，路宽沿用 1、3 或 5 格，不能与街区轮廓同时使用。用现有 `Alignment` 纵断面沿实测两岸找坡，保留连续、等高且完全覆盖路宽的河面和两端至少八格干地引道。返回 `district.street.span={water,deck,clearance,wetCells}`，桥面高于水面三格，桥上、桥下各留两格净空。按格核对涉水列，遇到保护、手改、未知、水下超过 128 格、引道需多于一格挖方或六格填方时拒绝。山体可调整引道，不能直接覆盖受保护的桥下范围。新地图套用预设时需重新指定桥位。

- `op.street.entrances` 为可选布尔值。启用时按门前实际路肩和门槛逐家检查，山路联动会自动检查受影响或搬迁的店铺。返回 `district.street.access`，各项 `{group,at,rise,stair,note}` 描述组号、候选踏步位置、高差、是否建议建造和说明。只有宽路侧面的已核对铺装、直线落脚点和两格净空满足时才补一级朝向门槛的石砖楼梯。楼梯与主候选同时应用、取消和撤销。

- `terrain_feedback(token,op)` 与 `street_feedback(token,op)` 只读当前编辑会话，返回 `columns` 数组及可选 `warning`。每项为世界坐标 `[x,z,旧高,新高]`，联动与道路候选按格显示填挖位置，最多抽取 4096 项。遇到待应用候选或过期令牌拒绝，结果不能直接写入。
- `voxel_edit` 的 `action:"district"` 可带 `op.street.zone={layout:"block"|"market",outline:[[x,z],…]}`，此时 `path` 传空数组。未指定区域时沿用 2 至 16 点路径。可选 `preserveTrees` 禁止自动清出林地，`refit` 明确允许按当前地表重选线路。只换铺装或灯距时禁止自动改线。返回的 `district.street.nodes` 是本次六个注册节点的读写统计，`enclosed` 只计算实际围合、有临街面的可建地块。
- 山脊增改或移动、山地区域调整若触及单条可调整的程序街道，先恢复临时基底，再合并当前地形、铺装、商铺与植被。只读反馈与正式预览使用同一求解过程。返回的 `district.street.joint` 包含 `terrainWrites`、`regraded` 和 `rerouted`，依次为路面覆盖前地形写入数量、原中心线同列改标高数量和新增中心线列数。以 `district.writes` 作为最终唯一写入集，路面和铺位由 `street` 持有，外围地形和恢复格标作 `landmass`，合计最多 8192 格。
- 必须显式应用或取消联合候选。单个 `District` 事件同时保存地形文档、还原路基、分组及净变更，旧工程缺少联合字段时照常重放。遇到多条街道、锁店、手改路面或未知范围冲突时拒绝整次改动。普通画笔和林区笔触不触发此自动重排。

**设计版本 0.1。** 已实现启动握手、三维坐标往返与稀疏分页容器，桌面工作副本支持下述编辑子集。完整 A01 用例仍为设计约定。操作名描述应用层语义。Tauri 命令与 MCP 工具可以采用不同的传输封装，校验和结果必须一致。

## 已实现的启动握手

桌面客户端通过只读 Tauri 命令 `bootstrap` 读取协议版本、引擎版本和页边长。协议 v1 见 [JSON Schema](../contracts/bootstrap.schema.json) 与[共享响应样本](../contracts/bootstrap.example.json)。浏览器模式读取此样本，桌面模式只接受真实 IPC 数据。协议不匹配时显示错误。后端测试与样本比较，前端测试用 Ajv 和运行时校验分别验证合法与错误输入。

## 世界规划草稿 v1 与远景细节

[草稿 Schema](../contracts/world-plan.schema.json) · [河谷样本](../contracts/world-plan.example.json) · [越界拒绝](../contracts/world-plan.invalid.json) · [Rust 实现](../crates/session/src/world_plan.rs) · [客户端](../packages/client/src/world-plan.ts)

桌面版草稿由 `version`、无符号 32 位示例世界种子和有序区域组成。草稿在本机独立保存。每个区域保留独立种子与所有用途的参数，切换用途不丢旧参数。此版示例把世界种子和区域种子分别放入 64 位采样种子的高、低半部。已有工程的 64 位种子及地形历史没有改动。

- 范围固定在 X、Z 各 `[−64,64)`，顶点是 `[−64,64]` 的整数格边，判定取列中心。区域 ID 唯一，所有轮廓和孔洞都要校验，不能自交、贴边或互相穿越。显式孔洞不参与该区域，其他层可独立覆盖。具体上限和枚举见 Schema。Rust 另查拓扑、总顶点数和编号冲突。
- `world_plan_map`、`world_plan_mesh`、`world_plan_copy` 接收同一份 `doc` 和递增的 `generation`。规划时钟独立于街区生成图，新的请求使旧任务失效。`world_plan_cancel` 按代次取消。四个命令均不持有打开工程的写入句柄。
- 俯视图按 X 最快、Z 次之返回 16,384 个 `[地面Y, 水面Y或null, 树位, 城镇预留, 外泄风险]`。求值多读一格外圈。先算山体、湖床与水面，再按最终坡差、邻域和预留区筛树。风险结果可预览。冲突水位、低岸、未知邻列进入诊断。
- 三维响应沿用只读 `VoxelPreview`。生成副本时用同一份高精度体素，传输 `offset`、`height`、`palette` 和有序竖向连续段 `[局部X, 局部Z, 起始Y偏移, 长度, 调色板索引]`。空气隐式保留，客户端拒绝越界或重叠，再由 Archivox 编码并走现有 `schematicInput → loadPreview`。不信任前端生成的可写方块列表。
- LOD 只影响已加载网格的显示。远景启用条件为至少 8 页且水平跨度至少 48 格。按正交缩放或透视下每页最近深度估算每格 CSS 像素，≤3.5 进入远景，≥4.5 恢复近景。几何简化保留页边与材质边界，透明面不参与方向裁剪。开启资源包时保留原始位置和 UV。统计只表示主颜色通道在视锥裁剪前的网格数量，不代表帧率、显存或可读世界范围。

### 城市、生态和路面

[城市样本](../contracts/world-city.example.json)和[可执行示例](../packages/client/src/city-plan.ts)沿用草稿 v1。可选 `city` 描述模式、区域引用、手绘街道、宽度、已解析的资产版本、留空与锁定记录。每个分区必须对应一个启用的预留区。重叠分区、非法桥头、锁定冲突均产生位置诊断。仅有空地时仍可创建副本。

- 路线输入 `bridge` 缺省为关闭。打开时要求两点、轴向、宽 13、两端各 8 格完整引道。桥面和栈道的真实 Y 见街道三维点。其下的水面及河床仍在原地表五元组内。
- 路面完成后每条路线可返回 `grade`，单位均为方块。`relief` 是中心线最高与最低 Y 之差，`ascent` 和 `descent` 为累计升降。`maxStep` 是最大相邻步差，`maxRunRise` 是任意不超过 8 步的两个点的最大绝对高差。`maxCut`、`maxFill` 比较施工前地面和最终全宽路面，不计悬于水面的桥板。非平地回头弯由 `switchbacks` 标示。旧响应可以没有这组统计。
- 分区 `landmarks` 只在显式启用时允许算法加入内置设施。旧稿缺省关闭。可选铺装 `town` 使用分级道路材料。路线输出可带 `tier`，枚举为 `main`、`lane`、`path`、`pier`。可选 `places` 每项包含 `kind`、`regionId` 和世界坐标 `at`。鱼市、酒馆、观景台以 `lotId` 关联建筑入口。码头记录栈道起点，无归属建筑。
- `nature` 提供森林与山体绑定、锁区、保留树、岸线密度和可选局部挖填。[地形生态操作](tasks/P1-43-44.md)说明各自的边界。面板和 [MCP](tasks/P1-40-45.md) 使用同一会话实现。应用规划只进入本地历史，工程另存和导出副本分开进行。

### 规划区域的可选材质图

[笔刷与避让样本](../contracts/world-plan.material.json)沿用草稿 v1。用途增加 `road` 和 `material`。`graph` 为可选的六节点有向图，连线最多 16 条，材料池最多 8 项。图描述可以保存未接完的端口，求值前由 [Rust](../crates/world/src/materials.rs) 复核必需端口、边类型和环路。允许范围直连加权选块，或通过坡度和蒙版筛选。无命中、空池和总权重为零不改原材质。

`world_plan_map` 保留五元组，并返回同序的 `materials`、`roads`、`diagnostics` 与 `stats`。后者报告材质列、树位、重算页和复用页。最近一份成功的 128² 结果按 64 页缓存。比较输入时计入几何、邻接外圈、孔洞、材质和生态依赖。过期或取消不能发布缓存。三维及蓝图重用全精度地表决策，体素网格仍完整生成。

## 提取窗口、分栋归属和副本

Java 1.12.x 逐区块读取数字 ID。未映射格保留 `owf:legacy_<编号>_<附加值>` 并受限，旧方块实体和不确定的连接状态通过原 `extraction_losses` 标记。几何复核与安全迁移分开。原始世界保留源版本，校验通过的旧世界选区导出为 Java 1.20.1 的独立 Sponge 副本。详见[旧版读入范围](qa/JAVA-112-AND-GRADES.md)。

- `world_window` 可附有界的提取请求。编辑器入口 `extract_building` 接收工程令牌、修订和原有选区操作序列。两条路径都在 Rust 解算真实格成员。[传输结构](../packages/client/src/world-browser/extraction.ts)使用 `i = x + sizeX × (z + sizeZ × y)`，内部为相对坐标。非空气、显式空气和扣除孔洞互斥，未加载列不得补成空气。
- 原窗口复核绕过客户端缓存重读来源，按选区窗口指纹校验恢复。书签保存坐标、扣除范围和指纹，不保存方块。Java 方块实体按相对索引传输 NBT，入库前由 Archivox 重写局部 Pos 并回读。Bedrock 稀疏结构复用原调色板、编码和回读路径，孔洞写为 −1，附加水与不支持的实体明确拒绝。
- `separate_buildings` 只接收实心世界坐标和两个种子。按六邻接最短距离返回对应输入顺序的归属、双侧距离和候选边。归属 0 代表待核，1 和 2 分别代表 A、B，3 表示人工确认的共享，4 表示排除。等距或两侧都不可达的格子保留待核。种子冲突、重复坐标、超预算及过期选区均拒绝。
- 确认后可独立导出或打包。Java 孔洞经 `minecraft:structure_void` 交给既有 OWF 素材解码器处理，其他工具的放置语义需单验。批次中的 `manifest.json` 保存原始点序、归属和纠错事件，每个子目录内有副本、四张正交图和 `capture.json`。锚点及正逆平移记录在清单中，不旋转方块状态。宿主 `save_extraction` 只接收限长字节，在固定导出目录独占新建文件，不能指定任意路径。

### P0 大地图导航与局部复核

- [提取协议](../packages/client/src/world-browser/extraction.ts)在 `extract` 中增加可选 `geometry` 与 `mode`。缺省继续走旧严格入口。开启几何识别时必须显式选择 `mode`，Java 只允许 `lossless`，基岩另有 `building` 和 `training`。改变模式或范围后重新核对。提取、预检和保存副本的职责分开。
- `restricted` 与 `stripped` 均为使用原始选框编号的 [格子, 原因] 数组，前者代表可见但不能迁移的实心格，后者代表已按模式简化的实体。两者不重叠，裁剪时随成员重排。缺页、无效数据和重复实体冲突不会因选择几何识别而变成可用方块。整栋保存前须检查最终成员与配对依赖，原框中不相干的受阻格不影响其他对象。
- `entityTypes`、`entityVersions` 分别记录相关基岩实体的类型及原生状态版本，`entities` 保留允许迁移的内容。Java `entityPairs` 记录成对双箱的原始槽位。基岩几何快照使用会话内 `nativeProof` 复核来源，原位成员、状态、模式、版本、实体与依赖必须匹配。最多缓存 8 份、合计估算 24 MiB，过期须重新核对。不把凭证传给 MCP、断点或标注文件。对照见[实体回归](../crates/session/tests/p0_bedrock_entities.rs)。
- [同版编码](../crates/session/src/editing/extraction/snapshot.rs)保留源格上的实际状态。基岩 `building` 和 `training` 输出增加顶层 `owf_migration`，标明模式及省略项。读回复查范围、调色板、实体、缺失标记和每个源格。训练模式禁止入库。场景编辑和单格新建沿用各自规则。

- 读取窗口时，`extract.observe=true` 要求只读诊断。返回 `observation`，不能同时返回 `extraction`。跨窗沿用原记录和来源复核。观察不更新已发布窗口，不创建素材或断点。程序只向用户建议范围，写入前仍要用严格提取重新核对。
- `observation.Ok` 在原始选区的局部线性坐标下增加 `blocked: [index, reason][]`。已知格、扣除格与受阻格互斥且覆盖全部体积。受阻格不进入实体负载和识别输入，不能当作空气、负例或普通扣除格。缺页、同格冲突、非法 NBT 和超预算仍阻止观察。
- `inspect_observation` 使用独立的单任务识别通道，读取当前已知格，不接收编辑历史，也不触发普通编辑会话或 MCP 授权。较新的预检或 `cancel_observation` 可以终止旧代次。预检返回的包围范围只作建议，不能用它直接生成资产。协议样例见 [窗口回归](../crates/session/tests/world_browser.rs)与[客户端防误用测试](../packages/client/src/world-browser/roof-scope.test.ts)。

- 前台 `world_window` 保留已发布窗口的校验与提取语义。可选的整数 `meshY` 只用于三维剖切，显示闭区间 [Y−23, Y]。`keepOnEmpty` 用于连续漫游，空落点不能取代原有可提取窗口。远景像素不进入拾取或写入。
- 后台 `world_surface_index` 枚举当前基岩主世界的区块。Java 通过区域表枚举。`world_surface` 与 `world_surface_cancel` 独立处理一个只读地表窗口，禁止携带网格、提取或街区写入请求。旧来源令牌与取消结果不得发布。索引过大时 `world_db_stage` 以成员为单位暂存数据库，按同一代次结束或放弃，调用方不能指定本机落盘路径。
- `world_db_stage` 保留 `[generation,name]` 整件和 `[generation,name,offset,total]` 原始分片头，可选 `[generation,name,offset,total,rawLength,"zlib"]` 只压缩当前分片。偏移、长度及配额均按原字节算。桌面按顺序发送，每片最多 4 MiB，单件最多 32 MiB，最多 4,096 件、合计 256 MiB。原生端要求单条完整流、无尾随、解压长度精确。发送前可回退原始分片，发送后出错或取消只放弃该代，不重复提交。快照仍按原件校验。
- [地表调度器](../packages/client/src/world-browser/survey.ts)按地图内容、区域、维度和版本校验 IndexedDB 缓存。只缓存颜色、高度、热区证据与仅浏览标记。失败项不记为已读。前台窗口是选取和提取的唯一来源。基岩同坐标实体冲突时，可浏览项为 `loaded` 且含 `diagnostic`，严格提取和恢复仍需重新核验。
- [独立分界校验](../crates/world/src/recognition/buildings/audit.rs)检查原始成员、墙段与室内通路。满足条件的自动纠错无需个人再点确认，原有手工锁、截断和冲突仍有约束力。共用下层用 `kind=space` 表示。MCP 清单增加 `count`、`leaf` 和跨页的 `leafTotal`，详情用 `sharedCount` 及 `sharedWith` 报告同一父级的实际格交集。自动放行不产生人工训练标签。

### P1-34 智能选择与批次

- 跨窗时，`world_window` 在已发布窗口记录后追加 `district` 需要的区块。沿用来源令牌、窗口字节复核和取消代次，Java 本次记录总量最多 16 MiB，基岩读取当前索引。水平各轴最多 128 格，外框体积最多 65,536。未知区不补空气。
- [识别会话](../crates/session/src/recognition.rs)的 `start_recognition` 输入范围、状态调色板和含空气的已知格，孔洞不进入成员集合。`review_candidates` 绑定 scope、revision 和操作。对象使用独立 id、可选 parent、kind、源格集合、证据和 reasons。父级保留自己的方块，共享通过多个引用表示。incomplete 为真必须扩大范围重新取样。
- 操作使用原快照索引。只在观察窗口内把世界坐标换为索引。缩放、截面、投影编号和 LOD 不改变真实坐标。手工修正优先，MCP 不能确认待核项。撤销重做、纠错、批量入库和本地文件输出各自保持边界。
- 批次断点在本机 IndexedDB 记录操作日志、内容标识、待办和成功回执，不保存原世界、原始地图字节或 MCP 密钥。还原时先重放当前分支，再逐条校验可选的 `redoHistory`，栈末是下一条重做。旧断点缺省为空。自动编辑不得丢弃未重做的人工操作。每个新入库操作的索引、版本、结构字节与回执在同一事务提交。重试沿用原操作号。重新建批具有独立身份。
- [MCP 参数目录](../tools/mcp/extraction34-tools.json)由本机桥和 Node 适配器共用。写请求须包括 batchId、revision 和 opId。旧连接和跨批请求拒绝，重复请求不会产生第二份素材。校验使用[引导测试](../tools/mcp/guide34.test.mjs)及[桌面测试](../tests/desktop.spec.ts)，示例输入见[街区与家具](../packages/client/src/extraction/recognition-samples.ts)。

### 街区分析与回框

- `inspect_district(generation, bounds, tiles)` 和局部预检共享取消代次。外框含两端，X 和 Z 每轴最多 256 格，Y 最多 512 格，总体积不超过 1,000,000 格。最多 64 片，含重叠总读取不超过 2,000,000 格，单片仍受前述单件预算限制。桌面按水平轴切片，邻片重叠两列，保留原扣除和识别模式。
- 每片为 `{min,size,palette,values,restricted?}`。X 最快，`values` 全长，0 是显式空气，正数为调色板索引，−1 为扣除，−2 为受阻未知。可识别但不能直接迁移的实心格另列在 `restricted`。各片必须连通、完整覆盖，重叠位置的方块状态、扣除和限制必须一致。
- 只读返回 `{items,known,holes,blocked,overlap,tiles}`，每项包含 `id,parent,kind,name,count,box,incomplete,restricted,notes`。ID 仅在本次分析中定位，不能用作候选 ID 提交或保存。回框后必须重新走单件读取、实体检查和识别。见[测试和范围](qa/P0-DISTRICT.md)。

### 自动补读与分层候选

- `autoScope` 只在地图提取面板主动选择「自动扩框并核对」后运行。在授权 MCP 前按中心附近的原始楼栋，使用实际成员在世界坐标中的交集跟踪目标，最多补读三次。各次保持旧框、扣除、模式及完整重叠区状态，单次仍为 65,536 格上限。若外扩引起重叠冲突，丢弃全部扩框结果。只有再次观察原框与起始数据一致，才允许重新核对原框。受阻、超预算、截断和归属未决仍分别处理。
- 返回的 `selection`、`rounds`、`reason` 只描述选框。会话在该框另做正式提取，交接工作台时复查指纹。扩框不会续用上一次会话、蒙版或授权。MCP 的三个动作均不能触发跨窗口读取。
- 局部分层候选可附 `floors`，表示从观察数据得到的层数。仅在有待核楼栋、没有未知格的场景中补充，原有楼栋和子单元保留。相邻实体、共用地面及悬挑连接不自动获得某一栋的归属。新候选与公共铺面默认待核。

### 三维蒙版与本地纠错记录

- 可选的候选 `suggested` 使用原窗口的 `positive`、`negative`、`shared` 索引。用户发起 `op="suggest"` 并给出一个原候选 ID，无需附带点位。Rust 复制原候选的成员与约束，新蒙版独立待核，不覆盖原件。撤销与重做保持原始分支。轨迹中建议步骤的来源为 `automatic`。MCP 可以经对象详情读取对应的 `suggestedPins` 世界坐标并使用 `guide_mask`，也可使用下述编号路径。
- [编号路径](qa/P0-MCP-ANCHORS.md)复用 `review_candidates`。只读 `recognition_advice(scope,revision,targetId?,candidateId?)` 分别支持观察和蒙版复核，`targetId` 只能指原候选，`candidateId` 只能指蒙版。MCP 的三组编号先减一转换为快照格号。只有 `automatic=true` 的 `guide` 接受 `anchorRequest={targetId?,autoFill?}`。Rust 在同一历史位置重新推导可选编号，允许已有点、观察点与复核提示中的真实格。未知位置和互相冲突的约束均拒绝。自动填充和边界检查在同一次会话动作内完成。旧 XYZ 动作无需添加字段。
- `review` 按实际成员计算增删、触边、孤立部件和顶底柱差异。原候选只作为对照，`consistent` 不等于批准。重复操作返回原回执，若修订已改变，蒙版回执额外带 `stale=true` 与 `currentRevision`。不得沿用此时可能已被复用的编号。
- 候选与 MCP 对象详情可返回 `recommendedPins`。仅桌面人工发起的 `suggest` 接受可选 `pinBudget`，整数 1–64，表示三类点的目标总数。未修改的建筑或单元生成独立副本。未确认且未逐格改动的引导蒙版可在原位增加点数，不得覆写旧点。实际数量以返回的 `guidance` 三组长度为准。自动动作、过期修订、无效数量和无可用位置均不改历史。
- 连续自动补点以开始补点的蒙版为基线。只接受完整范围内的一格相邻边界变化，累计增删格的对称差最多为基线的 10%。超限时保留原成员与新增点，提示手动修正。基线仅在会话中维护，撤销、重做和恢复由动作重建。人工重新提交三类点后可重新指定目标范围。
- 在 `observe(targetId)` 和 `review` 的 `questions` 中，`priority` 从 1 开始，`regionSize` 是待判断区域的实心格数，`reason` 说明该处的歧义。最多 5 个真实格，沿用同一套编号。优先级不代表概率，调用者自行决定采纳、改变角色或跳过。当前快照和修订下的点才可使用，历史重放时按原位置重新生成。
- 有模式的标注在 `source` 中附带 `mode` 与非空的 `restricted`、`stripped` 和 `entityTypes`。这些索引保留局部上下文，确认集合不得包含受阻格，标注不写入实体 NBT。工作台使用 `owf.p134.topology-v4` 的新断点命名空间，旧分栋 ID 不重放到新边界，旧断点不自动迁移。
- `start_recognition` 可绑定 `benchmarkSource={snapshotDigest,restricted}`。`review_benchmark` 只接受当前会话、修订和匹配快照，按[本地人工基准](qa/P0-BENCHMARK.md)返回或另存 `owf-benchmark-v1`。手工参考的 `exposure` 为 `blind`、`practice` 或 `unknown`。可选 `assisted.pins` 为最终三类点数和总数。`pointCurve` 只含可安全重放的实际引导步骤，未记录的点数不补算。基准文件不携带原始世界、调色板或方块实体内容。

- `review_candidates` 新增 `op="guide"`。空 `ids` 创建独立候选，单个蒙版 ID 在原位细化。每次提交全部约束，`slots` 为正点，`negative` 为排除点，`shared` 为共享点。后两者缺省为空。至少一个正点，合计不超过 64 个已观测实心格，三组独立且不重复。三维视口和 [MCP](qa/P1-34-MCP.md#三维蒙版) 在同一个会话中求解。
- `guidance` 返回三组局部索引 `positive`、`negative` 和 `shared`。共享点约束当前目标包含该格，其他候选保持原样。跨对象归属仍用原 `share` 操作。补扣和跨对象共享后 `edited=true`，避免下次求解覆盖手工调整。自动请求不能改写人工蒙版。新建和细化均需要人工确认，范围不完整时禁止确认。
- `save_mask_trace` 校验当前 scope、revision 和 candidateId，重放当前有效分支，核对最终成员后才写新文件。只接受已人工确认、完整且带有三维引导的候选。桌面显式导出到文档目录的 `OpenWorldForge/Annotations/mask-<时间戳>.json`。导出、结构另存和素材库入库相互独立。
- 记录主体见[可回放的最小样例](../contracts/guided-mask.example.json)，由[会话测试](../crates/session/tests/p134_review/guide.rs)逐字段核对。桌面文件在同一层附加 `source`，含 `platform`、`dimension`、`sourceGroup`。后者是平台、维度与当前来源标识组成的 JSON 数组的 SHA-256 摘要，不含明文文件路径或地图名。记录含世界坐标和完整局部方块布局，分享前应检查选区范围。

| `owf-guided-mask-v1` 字段 | 含义 |
| --- | --- |
| `candidateId`、`kind`、`revision` | 当前候选在该会话中的编号、类别和导出修订 |
| `min`、`size`、`palette`、`cells` | 世界原点、三轴格数、状态字符串及已知格的 [局部编号, 调色板编号]。局部编号按 `x + sizeX * (z + sizeZ * y)` 排列。空气使用调色板 0，缺席格为未观测 |
| `steps[]` | 只保留该目标在有效分支上的动作。含从零开始的全局步骤 `step`、`action`、`source`（`human` 或 `automatic`）、三组完整世界 XYZ 点，以及可选的 `editedPoints` 和 `otherOwners` |
| `removed`、`added`、`confirmedSlots` | 从空集合开始，逐步删除、加入局部编号，最终结果须等于确认集合。变化总计最多 1,048,576 格次，整个文件最多 32 MiB |
| `unlabelled` | 未观测及未审核的格子不默认计为负例。仅对本目标作出确认，不推断邻居的完整归属 |

## 体素预览与桌面编辑 v1

桌面命令 `voxel_preview` 接收二进制请求。首字节为版本 1，接着是两个小端 i32 表示包含端点的最低和最高 Y。其余字节为单字节 0（石门示例）、完整的基岩结构文件，或最多九个连续的 Anvil 区块记录（含大端长度及压缩标记，去除扇区填充）。不接收路径。浏览器使用[同一示例](../contracts/voxel.example.json)。失败返回诊断，保留上一次有效画面。

[响应定义](../contracts/voxel.schema.json)中的 min/max 为剖切后非空方块的世界坐标范围。pages 只含有外露面的页。每个矩形为 `[x,y,z,face,width,height,state]`。起点是实体格的页内坐标。面序为 −X、+X、−Y、+Y、−Z、+Z，正面沿法向轴偏移一格。给定法向轴 A，宽沿 (A+1)%3，高沿 (A+2)%3。state 是本次响应中调色板的索引，0 保留为空，不跨请求复用。secondary 表示结构中被主层遮挡的附加层方块数。预览不具备写入权限，不能根据缺面推断工程内某格为空气。

桌面调用 `voxel_preview` 成功时替换当前单用户会话。也可传入下述工程字节。可编辑响应附带 `edit`，包括会话令牌、工程修订、预览变化数、未保存状态、保护范围和撤销重做能力。材质可附 `layer`（blend 或 cutout）。页的 `parts` 保存异形格 [x,y,z,state]，由视口展开。仅有异形格的页允许空 quads。编辑后无可见方块时允许空 pages，边界可保留原范围。

`voxel_edit({token, action})` 接收上次成功响应的令牌及[动作样本](../contracts/edit.example.json)。动作包括 preview、commit、cancel、undo、redo、slice、protect 和 unlock。preview 的 stroke 可用 fill、shell、walls、outline 或 line，filter 精确匹配方块状态，empty_only 要求目标全空。已排序的 IntentBatch 先作用于临时工作副本。检查已知范围、保护区、预算和网格生成全部成功后才发布结果。令牌每次成功后更新，工程修订只在提交、撤销、重做或保护范围变化时递增。touched_pages 加上受影响的相邻页用于 Rust 网格缓存失效。客户端当前仍接收完整可见表面。

`save_copy({token})` 独占新建本地工程，返回完整路径。文件依次由 ASCII 标记 OWE1、4 字节小端无符号源数据长度、原始输入字节（去除 9 字节请求头）、UTF-8 JSON 历史组成。历史含 steps、cursor、revision、protected。打开时重放游标前的操作，保留重做分支。详情见[编辑指南](EDITING.md)。

## 选区工具和结构导出

[工具请求样本](../contracts/tools.example.json)按顺序交给 `voxel_edit`，每步使用上次返回的 token。copy 读取 source 快照，更新令牌，不增加工程修订。tool 接收 paste、move、array 或 flood 并生成候选。原地旋转镜像使用零位移的 move。方向变换的顺序及步距定义见[操作手册](EDITING.md)。源和目标都使用世界坐标，包含端点。

响应 edit 可附 clipboard（三轴尺寸）、destination（预览时目标最小角和最大角）、warning（保留未转换属性的提示）。工具提交以独立调色板 palette 和按页排序的 writes 保存，写入项为 [x,y,z,局部调色板编号]。历史仍支持旧的单笔 stroke。具体写入项由会话生成，不作为 IPC 动作接受。剪贴板不持久化。

桌面命令 `export_structure({token})` 只接受当前已提交的基岩结构会话，返回 [新文件路径, 净修改格数]。导出从原始字节生成独立副本，不使用客户端网格或剖切图像。失败不新建最终文件，不变更工作副本、游标、令牌或工程保存状态。限制见[编辑指南](EDITING.md)与[编解码验收](qa/P1-STRUCT-01.md)。

## Java 蓝图传输

额外格式沿用 OWS1 帧，头部 format 和响应 source 为 schem、nbt 或 litematic。对 Java 模板缺省格及 Litematica 区域间隙，临时网格用 65535 表示不可写，显式空气仍用 0。后两种格式在 OWE1 的源数据区增加 ASCII 标记 OWJ1 和类型字节 N 或 L，再紧接原始文件，区分原始 Java NBT 与基岩结构、Sponge 和 Litematica 的 Gzip。此标记不写入游戏文件。原始 Java NBT 也可未压缩。输出扩展名由 Rust 会话确定，调用方不能指定路径。

`source=schem` 对应 Java Sponge 蓝图。打开蓝图或带此源文件的 OWE1 时，客户端重新解析原始 Gzip 内容。只在 voxel_preview 的 9 字节请求头后加入临时 OWS1 帧，依次为 ASCII 标志、4 字节小端 JSON 长度、UTF-8 JSON（size、offset、palette、entities）、小端 u16 方块索引、原始 Gzip 或完整 OWE1。头部 JSON 最大 4 MiB，网格最多一百万格。零号为空气。entities 是带实体格子的线性序号。局部序为 x + width × (z + length × y)，世界坐标只加一次 offset。OWS1 不写入工程文件。

导出时 `schematic_delta({token})` 仅返回已提交的净修改，结构与[样本](../contracts/schematic-delta.example.json)一致，writes 是 [世界 x, y, z, 本次调色板索引]。客户端用原始蓝图应用差异并重新解码核对，`save_schematic` 接收 8 字节小端令牌和压缩内容，Rust 再检查会话与预览状态，仅在预设目录独占创建新文件。语义回读由客户端完成，Rust 不维护第二套 Sponge 编解码器。

## P1-17 关联实例

`voxel_edit` 新增 `action: "instance"`。`op.kind` 为 place、mark、lock、upgrade 或 detach。使用现有令牌和历史，不另开写入入口。`edit.instances` 只列已确认的实例，含工程内 ID、library_id、精确版本、变换、边界和带稳定 ID 的构件。`edit.instance_preview` 提供升级目标、原版本、新版本、实际变化格数和保留坐标。纯版本升级也需要确认，此时 pending 为 1，界面显示实际变化 0 格。

素材库按精确版本解包为原有缓存。library_id 和 version 表示库引用，asset_id 和 asset_version 表示本次会话中的不可变缓存，两组不可混用。place 依据 target、anchor 和 orientation 在已知空位预览。upgrade 校验旧版本、固定占地和目标引用，以转向后的方块状态做三方比较。令牌失效、失联、缓存移除或冲突不得发布，冲突回传首个手改坐标。mark、lock、detach 为可撤销的元数据动作，detach 不删方块。历史步保留恢复所需基线和实际补丁，旧工程没有关联步仍可读取。

[完整请求与回归](../crates/session/tests/linked.rs) · [桌面样本](../tests/desktop.spec.ts) · [使用范围](EDITING.md)

## 空间和状态

- 坐标使用整数三元组 `[x, y, z]`，单位为方块。X 向东，Y 向上，Z 向南。包围盒的 min 和 max 都计入选区。范围倒置时拒绝请求。
- 页索引按每轴除以 16 后向下取整。世界 X = −1 对应页 −1、局部 15。X = −16 对应页 −1、局部 0。X = −17 对应页 −2、局部 15。
- 仅隐藏某层不影响导出。未知格需要先读取，不能作为空气覆盖。显式挖空写入空气，取消覆盖恢复下层当前结果，未出现在修改中的坐标保持原值。
- 方块状态由带命名空间的 `id` 与 `properties` 组成。相等判断保留属性类型、流体与方块实体内容，不依赖调色板编号。首个样本只含普通整块和空气。

## 编辑操作

| 操作 | 输入与结果 | 失效行为 |
| --- | --- | --- |
| 读取 | 返回工程 ID、修订、选区、写入范围、锁定范围和上下文修订 | 无权读取时只返回授权错误 |
| 预览 | 提交基准修订、上下文修订和修改意图。产生绑定当前工程与授权的 previewId、逐格差异和冲突清单 | 任一修改越界、被保护或读到未知内容，整笔不可应用。预览永不改工程修订 |
| 提交 | 使用 previewId 和独立的 opId，重查权限和修订，原子保存变更、逆操作和回执 | 版本过期返回 STALE_REVISION 或 STALE_CONTEXT，不覆盖手工修改。空变更不产生历史 |
| 查回执 | 同一授权下以工程 ID、opId 查已执行操作 | 相同 opId 与相同内容返回原结果。同 ID 不同内容返回 OP_ID_CONFLICT |
| 放弃 | 释放候选及其临时资源 | 不影响既有历史，不会撤销已提交操作 |
| 撤销 / 重做 | 在当前修订上应用逆操作或重放，成功后修订递增 | 不恢复旧版本号。撤销后有新的有效提交时清空重做分支 |

校验次序为授权、已完成操作的幂等回执、候选归属、修订与上下文、写入范围及状态，再执行写入。这样提交成功但响应丢失时，重试不会被自己的新修订误拒。界面仅按服务端返回的可用操作启用按钮。

## A01 · 两层商铺

下例是手工定义的最小测试向量，坐标在蓝图局部空间内。未列出的格子在本样本中初始为空气。楼层和桥头保护均在预览前生效。真实工程未加载区域不适用此约定。

```json
{
  "projectId": "shop-a01",
  "revision": 7,
  "contextRevision": 3,
  "bounds": { "min": [0, 0, 0], "max": [8, 9, 8] },
  "writable": { "min": [0, 5, 0], "max": [8, 9, 8] },
  "protected": [
    { "id": "shop", "min": [0, 0, 0], "max": [8, 4, 8] },
    { "id": "bridge", "min": [8, 6, 4], "max": [8, 7, 5] }
  ],
  "blocks": [
    { "at": [2, 1, 3], "state": { "id": "minecraft:oak_planks", "properties": {} } },
    { "at": [2, 6, 0], "state": { "id": "minecraft:stone_bricks", "properties": {} } },
    { "at": [3, 6, 0], "state": { "id": "minecraft:glass", "properties": {} } }
  ]
}
```

每个用例从原始样本开始，连续动作除外。表内是预期结果，尚未运行。

| 编号 | 操作 | 验收标准 |
| --- | --- | --- |
| 01 | 预览把 [2,6,0] 换成圆石 | 差异恰好 1 格。原格仍是石砖，修订仍为 7 |
| 02 | 同一笔同时改二层墙面与首层柜台 | 返回受保护的柜台位置。整笔写入 0 格 |
| 03 | 在 [8,6,4] 放石砖 | 返回桥头保护冲突。四格净空均不变 |
| 04 | 隐藏首层后保存并重开 | 柜台数据仍存在，保护范围仍生效 |
| 05 | 预览后另行提交窗位修改，再采用旧预览 | 旧候选失效，保留新窗位和原墙面 |
| 06 | 改墙、撤销、重做、保存重开 | 修订依次为 8、9、10，墙面最终为圆石，其他格不变 |
| 07 | 提交成功但响应丢失，原 opId 和参数重试 | 返回原回执，只写一次。换内容再用原 ID 则拒绝 |
| 08 | 工程数据不变，但用户缩小可写区后提交 | 返回上下文过期，不写入。界面重新读取选区 |

A01 是坐标和事务样本，不代表完整建筑模型。后续用自制几何样本分别检查路径、碰撞、材质、方向与跨版导出。

## P1-18 · 道路切片

`voxel_edit` 的 `action: "road"` 接收 `op`，类型见 [RoadSpec](../packages/client/src/road-profile.ts)。`center` 是桥面中心 XYZ，`half_span` 为两端距中心的格数，沿 +Z 依次为北引道、北桥头、桥面、南桥头、南引道。`outer` 为左步道、车道、右步道，`opening` 为洞宽，奇数总宽，车行最少 7 格。`approaches`、`drift` 和 `rise` 按北南顺序给出长度、X 偏移和相对标高。`follow` 仅在两外端采样已知干燥地面。`mirrored` 同时翻转左右、南北及横移。`build` 默认为否，开启只允许向已知空气铺一层。

`layers` 按用途独立取锁定、实例、道路、街区、世界、变体、母版中的首个值。`none` 表示显式无，路面和步道必填。`edit.road` 返回已批准的 `spec`、`fields`（来源和值）、逐行 `slices`（X、Y、Z、有符号离桥距离、左、车、右）、实际写入包围盒和页数。桥面距离为 0。草稿没有写权限。预览、取消、提交、撤销、重做、工程重开均沿用原会话和补丁协议。最近一次已应用的道路参数随历史游标恢复。[验收](qa/P1-18-CODEX.md)。

## P1-19 · 桥梁接驳与关联实例平移

- `bridge_probe(token, op, line?)` 只读。`op` 复用道路参数，加 `join.water_y`、`join.mode`（`transition`、`follow_north`、`follow_south`）与 `join.south`（南端道路用途）。默认接点来自样条在两端的实际断面，显式提供 `anchors` 时每端必须有唯一反向且等宽的同格接点。两外端落脚必须已知，与桥面高差不超过三格。每个桥下通航列从指定水面到桥面逐格检查，至少七格空气。两侧须各有一条具有两格头部空间、按行连通的步道。失败返回冲突位置或参数，不能由客户端推定通过。廊顶不能证明廊内可走。
- 结果包含令牌、两端坐标与外法线、落脚点、断面、引道长度、净空、桥面缺口、灯和可修复断点。`action: "road"` 带 `join` 时在 Rust 重新检查，过渡用中部有限带内的确定性铺装。桥下和地基不写入。只有明确标成 `road` 或 `lamp` 且未锁定的关联构件跟随道路；手改保护优先。`action: "cableRepair"` 只接收一对端点，须为不超过 512 格的轴对齐索段，仅补相同铁链或铁栏杆中间的一个已知空格。保护区、手改缺口及基岩原始方向未核实时拒绝。
- `instance.move` 带 `id`、`previous`、`target` 和 `keep_manual`。移动完整实例的非空气占地和构件标注。原关联放置只接受空气，移出区域仅清理仍与母版一致的自有格。目标冲突、未知格、手改未确认、保护区或游标过期时整笔拒绝。手改留在原位须显式选择，移入区不能与保留格重叠。工程内绑定及位置可撤销和重开，不依赖素材缓存或原文件。

## P1-20 · 街区与受限 MCP

`action: "district"` 和 `op: { project, dependencies, trigger, order, preset, budget, road? }`。`project` 取会话当前修订，现阶段所有持久化依赖与工程共用历史，`dependencies` 为 1 加当前修订。传输仍须当前 `token`，独立的异步图版本另行校验。预算限制 1…8192 个净改格，扫描含双端重叠最多为其两倍。`order` 为 `forward`、`reverse`、`whole`，`trigger` 记录界面、节点或受限请求来源，不增加权限。使用固定河湾镇时不传 `road`，由 Rust 核对预设目标、既有桥、库存、树、窗和灯。一般道路使用已确认的 `RoadSpec` 与两端绑定并重算，不接受外部原始补丁。

`edit.district` 在候选阶段与该步已确认时包含 `writes`（每格坐标、归属、构件、方块 ID）、变更页、去重数量和范围。写入按页 XYZ，页内 `x + 16z + 256y`。沿用早期样本的比较摘要时只复制排序索引，在页内按 XYZ 对照，不能变更写入顺序或将此摘要用作审批凭据。`P_NORTH` 与 `P_SOUTH` 共享中线，归属不同或同格异值时全拒绝。保护、未知格、附加层、历史预算和实体规则继续由原会话处理。

受限 stdio 宿主由操作者传入 `--riverbend-frame` 与独立 `--review-dir`。模型只见 `district_context`、`district_preview`、`district_cancel`、`district_commit`。宿主只读固定蓝图帧，工具没有文件参数或任意坐标。见[请求格式](../contracts/district-request.schema.json)、[样本](../contracts/district-request.example.json)、[实际验证及限制](qa/P1-20-CODEX.md)。

### P1-21 · 按页多选

[石门样本](../contracts/selection.example.json) 是 `selection_probe(token, selection)` 的第二个参数。请求含 `activeBoxId` 和 1 至 64 个按先后执行的 `ops`，每项含唯一正整数 `id`、`mode`（`replace/add/subtract`）、含两端的 `min/max` 整数格和 `nonAirOnly`。倒序端点按轴归一化。每一步去重后最多 65,536 格，累计框体扫描最多 262,144 格，含重复框。最终成员另作一次有界读取，未载入格不能推测为空气。

只读返回 `activeBoxId、totalCells、nonAirCells、bounds、pageMasks、conflict`。空集的 bounds 为 null。每页由 `page、slots、count、nonAirCount` 构成，按页 XYZ 再按 `x + 16z + 256y` 严增。客户端校验坐标、顺序、每页与整体计数。conflict 是首个落在保护区的选中格，仅供预警。最终判定只检查实际写入。

填充、精确状态替换与删除用 `{action:"masked", stroke, selection}`。复制与移动在原有 `source` 上附同一 `selection`，不提供时仍按旧单框处理。Rust 在当前令牌内重新解析选择，使用去重集合的最小角作锚点，拒绝不支持组合选区的工具。`clipboard_cells` 保存实际格数，`clipboard` 保留外接尺寸。工程历史只保留实际变更和必要的实体数据，重开不依赖临时选区或剪贴板。

### P1-22 · 离线选材与工程快捷栏

[固定记录](../contracts/material.example.json)含 `platform/version/id/properties/targetFormat`。Java 1.20.1 的属性为文本，基岩 1.20.0 的属性保持原生布尔、整数与文本。基岩校验整条合法组合。版本与目标格式不匹配、来源未确认或未知属性一律保留信息并限制写入。原始目录与旧版同格式导出路径仍各自受来源校验约束。

- `block_snapshot` 返回既有 Archivox 映射快照字节。`block_capabilities(token)` 返回本工程平台、源数据版本与按完整 ID 的默认状态能力。`block_probe(token, material)` 核对具体组合，`block_sample(token, at)` 从当前会话取样并排除附加层和实体。
- `voxel_edit(token, action, material?)` 对新选材核对状态与笔刷一致，旧预设按原表示验证。原始 Java/基岩状态在小范围预设中只为旧工作副本保留，不承诺版本不符时可导出。完整记录经素材库选择时不会自动跨版。预览和确认都核对实际变更格的附加层及实体。
- `{action:"hotbar",index,record}` 使用 0 至 8 下标，null 清槽。OWE1 的可选 `hotbar` 含 9 个完整记录或空值，旧工程缺省为空，变化会使工程变脏，不占用方块撤销历史。过期记录可查看，再次使用时重新校验。收藏和最近记录保存在本机，按平台区分。
- `cargo run --locked -q -p owf-session --example catalog_audit` 逐平台输出默认状态、限制和汇总 JSON。它描述固定版本支持的同版编码候选，当前工作副本、目标位置、源调色板和导出回读可以进一步收紧结果。

## P1-23 至 P1-28 · 自建工程、只读世界和规划

以下调用复用桌面现有 IPC 和会话。测试输入在 `.agents/contracts/P1-23.md` 到 `P1-28.md`，Windows 记录见[合并验收](qa/P1-22-28-WINDOWS.md)。新增字段可选。旧 OWE1 不必有自建工程、快捷栏或生成事件。

- `create_project(intent, token?, folder?)` 先检查旧会话、名称、平台与离线版本、尺寸、页数、目录写权限。渲染成功后再次比较原令牌才替换。`read_recent_project(folder, file)` 只读项目目录下的 OWE1/OWP1 文件。OWP1 保存初始内容和有类型的地表，工程内的缺省格作为已知空气，不外推到旧世界源。显示平面不属于体素。
- `voxel_edit` 的 `build` 载荷为 `stroke = {mode, samples, axis, material?, revision}`。放置需要完整选材，擦除不接受材质。相同起笔平面、去重、整笔授权和历史预算先于发布。成功返回 `built`，不产生待确认预览。`rotate_build_material` 只返回已核验的下一个方向。
- `project_java(token, selection?)` 返回最小角、尺寸、数据版本、调色板及 [x + sizeX × (z + sizeZ × y), paletteIndex] 非空气记录。0 号为空气。Archivox 编码并逐格回读，再经带令牌的 `save_schematic` 另存。`project_bedrock` 在 Rust 内编码、回读、独占写入，返回小端 u32 路径长度、UTF-8 路径，勾选加入库时再附原字节。selection 是可复算的选择步骤，不能用显示蒙版充当写权限。
- `world_open / world_window / world_cancel / world_close` 使用独立只读会话。`world_browser.rs` 与 `world-browser/desktop.ts` 维护小端长度、JSON 头和有预算的二进制成员。世界跳转输入为格坐标，Rust 窗口中心为区块坐标，负坐标向下取整。过期请求不能替换当前窗口。地图与拾取共享同一窗口。
- `suitability_report` 和 `placement_report` 不改变工程。`placement_preview` 重新校验 revision、scope、settings、candidateId 与当前素材版本。应用前仍检查待确认状态、保护和格数预算。
- `district_report` 按令牌、修订、代次和参数绑定报告。`district_cancel` 可在工作区锁外发出取消。`graph_preview` 必须精确匹配宿主保留的候选、参数、代次和摘要。摘要仅供结果对比。接受后 `Step::Generation` 保存版本化参数、实际补丁和每格的稳定对象、原始值与上次生成值。缓存不入档。重开后 `graphSettings` 恢复最近已应用的参数，撤销时同步回退。

## 主世界编辑与恢复

以下约定扩展已有世界浏览和编辑会话。实现与回放见[主编辑器交接](tasks/EDITOR-PRODUCTIZATION.md)。命令参数在客户端使用 camelCase，源世界只作输入。

- [`world_surface`](../packages/client/src/world-browser/desktop.ts) 的请求可带 `profile: true`。只有已读区块才允许返回 `bands`，按列号、最低 Y、最高 Y、调色板下标四个整数记录一个实心段。每块至多 8,192 段，列号 0–255，同列升序且不相交，首尾高度都包含。缺失分层不代表内部全空或全实。远景和高清底图没有编辑权限。
- [`edit_world_window`](../apps/desktop/src-tauri/src/streaming.rs) 的 `windowKey` 包含浏览会话编号和代次，`center` 为区块坐标。在线时 Rust 从已验证窗口取得方块，离线时仅使用可恢复备份。`resume` 要求匹配旧编辑令牌。地图、近景与副屏共享一个编辑会话，切换视角不写历史。
- [`voxel_edit`](../packages/client/src/voxels.ts) 在首次修改前可携带 `draft: {key, name}`。首次落盘返回 `{preview, firstDraft}`，前端按修订 1 校验。写盘失败不发布修改。普通操作仍返回原预览结构。流式工程的 OWE1 源段以 OWM1 开头，保存来源身份、必要原始窗口和可重放的历史，远景缓存不入档。
- [草稿](../apps/desktop/src-tauri/src/drafts.rs)用 `list_drafts` 枚举，`save_draft` 核对 token、revision 和预期时间戳。`read_draft` 与 `discard_draft` 需要 key 和 stamp。手动保存的工程与本机草稿分开。来源重新关联用 `verify_world_backup` 逐窗核对。主动同步调用 [`compare_world_version`](../apps/desktop/src-tauri/src/world_sync.rs) 分批比较旧备份、旧修改和新来源。收齐前返回空值。复核后 `apply_world_version` 依据 decisions 生成独立工程，或用 `cancel_world_version` 取消。
- [选区预检](../apps/desktop/src-tauri/src/recognition.rs)的 `inspect_observation` 可接收 `selection` 和 `confirmSelection`，按编辑后的真实观测计算手动蒙版，不接受历史写入。[`group`](../packages/client/src/groups.ts) 的 `transform` 只能给一个组号或一组格位。复制产生独立组。分组、笔刷和街道提交沿用 Rust 撤销顺序。若返回 `terrainConflict: true`，必须有非空警告、`pending: 0` 且没有放置或建造结果，禁止显示应用按钮。
- [导出新世界](../apps/desktop/src-tauri/src/world_export.rs)用 `begin_world_export` 取得单一任务号。`world_export_part` 依次发送小端 u32 头长、最多 16 KiB 的 JSON 成员头、最多 4 MiB 的原始分段。发布前 `finish_world_export` 复核来源与当前工程，失败或 `cancel_world_export` 不发布。可写版本和限制按[平台验证表](qa/EDITOR-WORLD-EXPORT.md)执行。

## 联合规划与本机取景

[规划文档](../contracts/world-plan.schema.json)的 `city.joint` 可选。格式 `version: 1`，当前求解规则 `owf-joint-2`。旧文档没有该字段时沿用原路网。选址、通行、白模替代和室内修改批准绑定到相应对象、版本和候选，求解缓存不代替批准。

[`plan_context`、`plan_observe`、`plan_locate`、`plan_adjust`](../tools/mcp/PLAN.md)共用草稿批次、修订和帧号。图签像素与实际命中分开返回。专题图使用分析色，规划返图用 `frame.textures` 报告贴图覆盖，提取的 `capture_slice` 和 `observe` 使用 `material`。资源或目标改变后须重新取景。应用授权仅限本次草稿，不能修改源存档或批准室内拆改。
