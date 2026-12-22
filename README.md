# OpenWorldForge

**面向 Minecraft 的离线优先世界编辑器设计。** 从一栋可编辑的建筑开始，把手工雕刻、程序化生成与可选的 MCP 建筑工作台放进同一个工程。

OpenWorldForge is a planned open-source desktop editor for Minecraft worlds. The first milestone is a small, reversible building edit with a protected ground floor.

> **项目状态 · 架构已确定，尚无可运行程序。** 仓库目前提供技术决策、首版编辑契约和协作任务。没有安装包、游戏素材或内置模型服务。

## 第一个可演示场景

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
3. [路线图与首轮任务](docs/ROADMAP.md) · 从一个可独立验收的小任务开始。
4. [贡献指南](CONTRIBUTING.md) · 了解如何提案、分支协作和提交证据。

## 许可与素材

本仓库原创内容采用 [MIT License](LICENSE)。开发或测试请使用自己制作或已获授权的资源，不要提交游戏安装包、资源包、私人存档或访问凭据。

OpenWorldForge 是独立社区项目，与 Mojang 和 Microsoft 无隶属或官方认可关系。
