# OpenWorldForge

**面向 Minecraft 的离线优先世界编辑器。** 目标是在同一个工程中支持建筑编辑、地形雕刻、程序化生成和可选的 MCP 建筑工作台。

OpenWorldForge is an early-stage desktop editor for Minecraft worlds. The current bootstrap displays a read-only 3D scene and verifies the Rust connection.

> **P1-07 · 方块编辑。** 桌面版打开 Java 地形区域 `.mca`、基岩版 `.mcstructure` 或“场景 → 体素示例 · 石门遗址”。按 B 拖动框选，预览修改，按 Enter 应用，Ctrl + S 另存可重开的 `.owfedit` 工程。支持部分异形方块、透明材质、保护区和撤销重做。查看[编辑指南](docs/EDITING.md)、[资源包管理](docs/RESOURCE_PACKS.md)及[输入范围](docs/VOXEL_PREVIEW.md)。原始文件保持只读。游戏格式导出、完整基岩版存档与 MCP 工作台尚未接入。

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
3. [路线图与首轮任务](docs/ROADMAP.md) · 从一个可独立验收的小任务开始。
4. [贡献指南](CONTRIBUTING.md) · 了解如何提案、分支协作和提交证据。
5. [界面设计规范](docs/UI_GUIDELINES.md) · 查看设计变量、基础组件、键盘交互与面板示例。

## 许可与素材

本仓库原创内容采用 [MIT License](LICENSE)。开发或测试请使用自己制作或已获授权的资源，不要提交游戏安装包、资源包、私人存档或访问凭据。

OpenWorldForge 是独立社区项目，与 Mojang 和 Microsoft 无隶属或官方认可关系。
