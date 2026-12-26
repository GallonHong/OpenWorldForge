# OpenWorldForge 协作约定

适用于 Codex、Gemini / Antigravity、DeepSeek 和所有接手者。**先查已有实现，再写缺口。** 新任务和修复都遵守本文件。旧任务单只记录当时的基线，不能拿旧提交覆盖新主线。

自动协作入口为[当前轮次](.agents/ACTIVE.md)和[双机协作约定](.agents/WORKFLOW.md)。仅自动接单时按远端 main 的分工执行。人工指定任务先核对分支边界，保留其他工作。

## 开工先做复用检查

1. 用 `git rev-parse --show-toplevel`、`git status -sb` 和 `git log -1 --oneline` 确认工作树。正式仓库为 [GallonHong/OpenWorldForge](https://github.com/GallonHong/OpenWorldForge)，根目录有 `apps/desktop`、`crates`、`packages`。只有 Archivox、TerrainForged、Tectonic 和 research 的同名目录是调研区。不要在调研区重建产品。
2. 先读[复用决策表](docs/REUSE.md)。按任务读对应专题，[建筑、导出、AI 与街区](docs/research/BUILDINGS.md)或[地形、节点、材质与智能方块化](docs/research/TERRAIN.md)。[固定版本索引](docs/research/SOURCES.md)可在没有原作者电脑的环境打开。涉及单体建筑、蓝图交换、Java 状态、渲染和 MCP，必须先检查 Archivox 的相应模块。
3. 搜本仓库的实现、调用者、契约和测试。并行开发先核对远端主线及相关分支的增量、负责人、改动文件和接口。发现重叠时共用同一实现，由一人负责接线，另一人补样本、适配或测试。没有远端可用时写明所查快照，不虚构检查。
4. 能用现有入口就调用，缺一部分就补适配。引入上游前核实版本、源码及依赖许可、通知和素材边界。跨语言先考虑已有 CLI、文件交换、生成数据和对照测试。只有存在可验证的缺口才自研该部分。禁止凭语言不同、没有本地副本、想换框架或“AI 更容易重写”直接另建一套。
5. 在实现前用几句话说明找到的路径、决定、缺口和验证样本，交接时附真实调用点、测试和未验证项。小修在任务回复里写即可。新增依赖或实质移植要在仓库留来源和变更记录。不要将“读过源码”“对照测试”写成生产复用。按[任务模板](docs/tasks/README.md)给其他 AI 分工，同步传递这些规则。

## 工程与交付

先读 README、docs/ARCHITECTURE.md、docs/CONTRACTS.md 和 docs/ROADMAP.md。启动与验证见 docs/DEVELOPMENT.md。进度以 .agents/ACTIVE.md 和 docs/ROADMAP.md 为准。Sponge 读写已接入 Archivox，先查 THIRD_PARTY.md 和 packages/client/src/archivox，操作与边界见 docs/EDITING.md，输入范围见 docs/VOXEL_PREVIEW.md 与 docs/RESOURCE_PACKS.md。按当前任务的范围工作。

界面任务先读 docs/UI_GUIDELINES.md。优先复用 packages/ui 的变量与基础组件，保持工具栏、菜单、快捷键和三维视口的状态一致。

- 明确本次任务、可改模块和验收输入。避免无关重构，保留其他贡献者未提交的修改。
- 工程真值由 Rust 会话维护。UI、MCP 与 CLI 必须使用同一套编辑规则，不能各自实现独立的写入逻辑。
- 共享数据结构发生变化时同步更新契约与样本。不能为了让实现通过而静默更改样本预期。
- 保留源资产。将编辑候选、提交、工程保存和导出分开处理。默认不覆盖原始世界或导入文件。
- 禁止在仓库中记录本地账号、凭据、私人聊天、私人存档和未获授权的素材。
- 交付时说明改动、验证方法、失败结果和未验证部分。优先运行 `pnpm check`，视口变更补跑 `pnpm test:e2e`，桌面集成变更需重新 `pnpm build` 并执行 `pnpm test:desktop`。

在用户使用中的 Windows 电脑上，自动检查保持后台静默。桌面测试走 [独立测试桌面](docs/DEVELOPMENT.md)与 `pnpm test:desktop`，浏览器组件测试用无头模式。创建测试桌面失败时不要自动改在主屏或副屏弹窗。用户主动打开编辑器不受影响。

人工指定多轮统一验收时，先按依赖合到独立集成分支，各模块做对应专项，最终候选统一做一次完整回归。按失败范围重验，不逐轮重复相同构建。保留每轮来源与结果，按实际候选提交核对 GitHub 作业后再合入主线。
