# P1-14 · Gemini 负责 Arnis 真实地理输入

P1-13 已在集成分支修复并验收。按[协作约定](../WORKFLOW.md)执行当前任务，使用 `node tools/agent-check.mjs gemini --claim`，无需 `--next`。首次从最新 origin/main 起步，已有工作沿用原分支。见[当前轮次](../ACTIVE.md)。专用 feature/p1-14-arnis，报告 .agents/reports/gemini/P1-14.md。每次按可验收阶段自主开发、测试并正常推送；执行前检查主线和其他分支，勿覆盖旧工作。只写 tools/arnis/、docs/qa/P1-14-ARNIS.md、必要的独立测试数据源码和自己的报告。Codex 负责 Rust 地形、tools/terrain/、共享契约和最终集成。暂不修改 GUI、会话、工作流、依赖清单、调度文件或其他分支。

## 先查后写

遵循 AGENTS.md、GEMINI.md 和 docs/tasks/README.md，读 README、架构、契约、路线图、开发指南、docs/REUSE.md、docs/research/{BUILDINGS,TERRAIN,SOURCES}.md 与 PRD 001。先简述复用路径、差距和样本，然后直接推进。主参考 [louis-e/arnis 00ca325c](https://github.com/louis-e/arnis/tree/00ca325cf42482c992eb1d1af2af701b695987d3)，核对 src/args.rs、osm_parser.rs、projection/、data_processing.rs、models_3d/three_dmr/placement.rs、models_3d/voxelize.rs、landmarks.rs、element_processing/bridge_towers.rs、world_editor/bedrock.rs。检查 Apache-2.0、NOTICE、各数据及模型条款。使用外部 CLI 与已有解析器优先，不复制整仓、游戏素材、历史地图、凭据、私有世界、第三方模型或编译产物。查 packages/client/src/voxels.ts、crates/formats 和 Archivox 的现成格式入口，禁止另写 NBT、OSM 引擎或方块化内核。

## 连续里程碑

1. 用本地可用或从固定上游源码构建的 Arnis 核对实际支持参数。记录版本、能力、主线提交与本地工具差异。系统无二进制时先完成离线流程，明确真实运行阻碍，禁止假成功。
2. 用 Node 24 标准库提供独立 CLI，分为计划、执行、核验。离线测试无需联网、凭据或 Arnis。默认仅输出计划，实际生成必须明确选择，路径不能由模型内容或 OSM 指令决定。
3. 支持本地合成 .osm XML 或 Overpass JSON 文件，校验有序 bbox、经纬度、非数值、比例和输出预算。记录经纬顺序，适配实际 Arnis 参数。拒绝未知参数、路径穿越、过大范围及覆盖已有存档。
4. 使用参数数组和独立临时目录运行，禁止 shell 拼接、全盘扫描或写进玩家 saves。支持取消、超时、异常退出、中文与带空格的路径。失败中间产物与已有输出隔离。
5. 生成小型原创离线地图样本，包含河段、桥面、道路和建筑。让相同输入可重放，输出机器可读来源清单、输入摘要、范围、比例、投影、Y 参考、实际工具版本和输出摘要。不要把时间戳差异等同地形变化。
6. 分别检查 Java 区域和 Bedrock .mcworld 输出路径与能力。至少打通一种真实结果；启动 CLI、找到文件与完成语义回读分别记证据。可用时复用 OWF 现成读入路径，不能只看退出码和扩展名。
7. 按[共享样本](../contracts/P1-14.md)校验输入输出。实现独立的小型地形列转换或核验入口，用真实可取得的列数据对照 3×2 负坐标样本。没有原始地面证据时报告未知，禁止把房顶或桥面当作地面。
8. 准备伦敦塔桥小范围生成计划。真实桥体为 OSM way 378541210、Wikidata Q83125、3DMR 122，中心参考 51.5055426, -0.0753419。先 1 格/米小样本，再评估 768×768。按双桥墩、桥头、道路、步道、桥下净空分项报告。模型被跳过时明确指出，禁止以通用桥替代后宣称地标已还原。
9. 查 [塔桥脚本](https://github.com/ysimonx/3dmr-landmarks/blob/3ac553079f0c3dfa5572566e074b687f7ef81c4e/world/tbr_modele.py)作为朝向、高程与材质对照。历史配色、室内和开桥另行规划。联网获取公开样本仅在许可和权限允许时做，缓存留在仓库外，尊重服务限制。
10. 补 Node 测试覆盖输入验证、坐标、进程失败、中断、文件覆盖保护、缺模型、日志和摘要。模拟进程与真实执行结果分开。提供从空目录开始可复核的命令与来源声明，避免加入额外系统依赖。
11. 运行专用测试、pnpm check 和可用回归。按阶段推送并查本次 SHA 的 windows 与 desktop CI。报告列出成功、失败、未运行、可复现命令、上游调用和跨平台限制。仅在约定功能可审查时标 READY_FOR_REVIEW；真实运行遇阻且其余任务完成时标 BLOCKED 并给出最小缺口。
