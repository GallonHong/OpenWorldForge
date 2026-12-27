# OpenWorldForge

**面向 Minecraft 的离线优先世界编辑器。** 目标是在同一个工程中支持建筑编辑、地形雕刻、程序化生成和可选的 MCP 建筑工作台。

OpenWorldForge is an offline desktop editor. Open a supported Java or Bedrock save, explore it in the main viewport, edit a local working copy and export a new world. The source remains untouched.

**[连接本机 MCP](docs/EDITING.md#连接本机-mcp)**　用 `pnpm dev` 启动桌面版，点顶部「MCP」或底部的连接状态。空工程可直接启用规划 MCP。提取 MCP 需要先选择方块，也可以用连排商街示例。启用后可复制客户端配置。

**[主视口快速上手](docs/EDITING.md#打开完整世界并开始编辑)**　从「文件 → 打开存档目录或压缩包」进入地图，双击街区后即可选方块、打点提取、雕刻地形或布置道路。支持 Java、基岩目录、ZIP 与 .mcworld。首次修改自动保留本机工作副本。完整世界输出、游戏重进与硬件实测按[验收记录](docs/tasks/EDITOR-PRODUCTIZATION.md)分别报告。

> **滨水山城与坐标返图。** 在「编辑 → 世界规划 → 城市生成 → 滨水山城」比较建筑位置、街道和楼内外路线。使用本机原版资源的步骤见[资源包](docs/RESOURCE_PACKS.md)，范围与测量见[联合规划验证](docs/qa/P1-49-56-INTEGRATION.md)。

> **从空白项目到可编辑街区。** 用 Ctrl/Cmd + N 新建工程，点「建造」拖铺方块。打开「选址与智能放置」比较仓库方案，或选「帮助 → 街区示例 · 河湾街区」体验改线和恢复。见[使用指南](docs/EDITING.md)与[七轮集成结果](docs/qa/P1-22-28-WINDOWS.md)。

> **P1-34 · 智能提取与个人素材库。** 在 Windows 桌面版「帮助」菜单试用连排商街和靠墙书桌。支持层级识别、局部复核、批次续作和本机自动入库。查看[操作](docs/EDITING.md#智能提取建筑和内饰)、[算法与限制](docs/qa/P1-34-RECOGNITION.md)和 [MCP 接入](docs/qa/P1-34-MCP.md)。
>
> **P1-15 · 早期独立测试。** [商铺测试宿主](docs/qa/P1-15-MCP.md)支持受限预览和独立审批。[Windows 集成验收](docs/qa/P1-15-WINDOWS.md)涵盖离线建筑样本与两版塔桥存档逐格回读。当前测试宿主只操作内存商铺。

> **地形与真实地理输入。** 可用命令行[生成河谷蓝图](docs/qa/P1-14-TERRAIN.md)，或用外部 Arnis [生成伦敦塔桥](docs/qa/P1-14-WINDOWS.md)。桌面端可在主世界圈地、雕刻、刷林与规划街道。真实地理生成仍需外部流程。

> **本地素材库。** 从底栏打开[素材库](docs/EDITING.md#本地素材库p1-13)，添加并收藏结构。下次启动可在另一工程选择版本，拖到方块表面预览，确认后应用。查看 [Windows 验收与限制](docs/qa/P1-13-ASSET-LIBRARY.md)。

> **编辑与交换。** 打开 Java 区域 `.mca`、Sponge 蓝图 `.schem`、Litematica `.litematic`、Java 模板 `.nbt`、基岩结构 `.mcstructure`、工程 `.owfedit` 或石门示例。按 B 框选，Ctrl + C 复制，点选目标后 Ctrl + V 预览。支持移动、旋转镜像、线性阵列和洪水填充。Ctrl + S 保存工程，基岩结构和三种 Java 蓝图均可导出经回读校验的同格式副本。原文件保持只读。查看[操作与限制](docs/EDITING.md)、[资源包管理](docs/RESOURCE_PACKS.md)及[输入范围](docs/VOXEL_PREVIEW.md)。

**参与开发或交给 AI 前**，请读 [AGENTS.md](AGENTS.md) 和[复用决策表](docs/REUSE.md)。已有模块、并行开发边界、上游版本和验证样本均可从仓库内找到。

## 启动

先按[开发指南](docs/DEVELOPMENT.md)准备 Node.js 24、pnpm 11 和 Rust stable MSVC。Windows 桌面还需要 WebView2、C++ 构建工具和 Windows SDK。

```powershell
pnpm install --frozen-lockfile
pnpm dev
```

单独开发前端可用 `pnpm dev:web`，浏览器会明确标注模拟数据。两种模式共用端口，任选一种启动。使用 `pnpm check` 检查项目，`pnpm build` 构建 Windows 可执行文件。

## P1 后续目标

打开一栋两层商铺，锁住首层和东侧桥头，把二层的一块石砖换成圆石。预览只显示这一个变化。提交后可以撤销、重做和重开工程。若在预览期间另一位作者修改了窗户，旧预览必须停止提交，保留新窗户。

这个小场景将先验证选区、保护区、差异预览与工程历史。随后扩展到基岩版结构交换、MCP 局部改建、地形雕刻和跨巷廊桥。

## 技术基线

| 组成 | 选型 |
| --- | --- |
| 桌面与界面 | Tauri 2、React 19、TypeScript、Vite |
| 三维视口 | Three.js、WebGL 2，按页更新网格 |
| 本地引擎 | Rust 2024、Rayon，二维地形层与稀疏三维方块页 |
| 工程存储 | SQLite、Zstandard，独立于游戏导出格式 |
| 程序化与 AI | React Flow 节点画布、Rust 求值、可选 MCP 工具服务 |
| 协作与验证 | Cargo 与 pnpm 工作区、JSON Schema、Vitest、Playwright |

## 从这里开始

1. [架构与取舍](docs/ARCHITECTURE.md) · 查看模块边界、数据所有权和 MCP 如何接入。
2. [编辑契约与样本](docs/CONTRACTS.md) · 对齐坐标、权限、候选与撤销语义。
3. [开发路线图](docs/ROADMAP.md) · 查看阶段依赖、演示目标和验收条件。
4. [贡献指南](CONTRIBUTING.md) · 了解如何提案、分支协作和提交证据。
5. [界面设计规范](docs/UI_GUIDELINES.md) · 查看设计变量、基础组件、键盘交互与面板示例。
6. [产品需求索引](docs/prd/README.md) · 查看[素材库](docs/prd/001-asset-library.md)、[地形与水系](docs/prd/002-terrain-and-water.md)、[PCG 节点](docs/prd/003-procedural-generation.md)、[建筑与城市](docs/prd/004-buildings-and-cities.md)、[生态演替](docs/prd/005-ecology.md)、[智能资产](docs/prd/006-smart-assets.md)、[新建工程与自由建造](docs/prd/007-projects-and-building.md)、[完整世界导入](docs/prd/008-world-import-and-editing.md)、[世界生成专家系统](docs/prd/009-world-planning.md)及[ForgeDetail 建筑外壳生成与白模精雕](docs/prd/010-forgedetail.md)。
7. [建筑工作台提案](docs/prd/011-design-assistant.md) · 从选址与高语义 MCP 到[构件与素材提取](docs/prd/012-building-kits.md)、[水岸生存基地](docs/prd/013-riverfront.md)、[批量分栋与纠错](docs/prd/014-building-extraction.md)及[模型实验](ml/README.md)。
8. [协作任务中心](.agents/ACTIVE.md) · 查看当前轮次、共享契约和分支分工。Mac 端见[一次性接入说明](.agents/MAC.md)。
9. [P1-28 后的模块化开发计划](docs/POST_P1_28.md) · 查看[可提前独立验证的任务卡](docs/tasks/P1-29.md)、接口归属与集成条件。

## 许可与素材

Java 蓝图导入与导出复用 Archivox 2.0.2 的 Sponge、Litematica 和 Java 结构模块。见[第三方来源与声明](THIRD_PARTY.md)和[接入验证](docs/qa/P1-BLUEPRINTS-SPONGE.md)。

本仓库原创内容采用 [MIT License](LICENSE)。开发或测试请使用自己制作或已获授权的资源，不要提交游戏安装包、资源包、私人存档或访问凭据。

OpenWorldForge 是独立社区项目，与 Mojang 和 Microsoft 无隶属或官方认可关系。
