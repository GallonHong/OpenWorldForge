# P1-05 开发与验证

目标是让第二位贡献者能独立打开同一份三维示例，核对前端和 Rust 的通信。桌面版支持[局部方块编辑和工程保存](EDITING.md)。基岩版结构支持单独导出和回读校验。当前没有 MCP 服务或整世界导出。自动测试使用自制数据。

## Windows 准备

- 安装 Git 和 Node.js 24。在 PowerShell 中运行 `npm install --global pnpm@11.24.0`，已有匹配版本可跳过。
- 完整桌面开发需要 [Tauri Windows 前置条件](https://v2.tauri.app/start/prerequisites/)，包括 Visual Studio 的“使用 C++ 的桌面开发”工作负载、Windows SDK 和 WebView2 Runtime。
- 通过 [rustup](https://rustup.rs/) 安装 stable MSVC 工具链，重新打开终端，执行 `rustup component add rustfmt clippy`。使用 `rustc -Vv` 确认 host 为 `x86_64-pc-windows-msvc`。本轮在 Windows x64 验证。
- 只开发面板、检查浏览器预览时，使用 Git、Node 与 pnpm 即可。桌面版和浏览器预览共用 1420 端口，同一时间启动一个。

### 首次打开

在仓库根目录运行。首次安装要下载依赖，Rust 首次编译需要几分钟。

```powershell
pnpm install --frozen-lockfile
pnpm dev
```

看到松林小屋和底部的“Rust 引擎已连接”后，单击屋顶，确认大纲高亮“瓦顶与烟囱”且细节栏显示范围与颜色。按 F 聚焦，选择“仅显示所选”，再用“显示全部”恢复。左键拖动旋转、右键平移、滚轮缩放。视口左上角切换角度与光照，右上角切换网格、线框、复位与最大化。退出窗口会结束桌面开发会话。

新增面板时，先阅读[界面设计规范](UI_GUIDELINES.md)，通过 `@owf/ui` 引入公共组件。预览选中状态和隐藏列表属于桌面应用。视口模块只回传部件 ID、几何信息和相机方向。

### 视口导航复核

按 V 切换透视，按住右键转向并使用 WASD 移动。滚轮调速，Q 降低、E 升高。按 Esc 或切走窗口，确认相机不再移动。松开右键后用中键平移，单按 Q 应恢复选择工具。选中部件按 F 后记录机位（Shift + 1），按 Home 复位，换选其他部件后按 1，应恢复相机并保留新选择。重启程序后机位清空。飞行与轨道控制共用画布和拾取逻辑。

### 工作区复核

在 1280 × 800 窗口选中屋顶，在大纲搜索“瓦顶”，拖动“场景大纲”标题到左边缘。确认出现蓝色预览，松开时两侧分栏，搜索与选择仍在。调整分隔条后重开应用，确认停靠与尺寸恢复，场景选择与筛选回到初始状态。将窗口缩至 780 × 520 后再放大，检查双栏能恢复。最后用“窗口 → 重置工作区布局”回到默认右栏。

### 浏览器单独开发

```powershell
pnpm dev:web
```

打开 [本机预览](http://127.0.0.1:1420/)。状态栏应为“浏览器模拟数据”。浏览器使用[同一份样本](../contracts/bootstrap.example.json)，不具备桌面写入能力。桌面连接失败会显示错误，不能用模拟结果冒充成功。

### 构建与验证

| 命令 | 用途 |
| --- | --- |
| `pnpm format` | 用 Prettier 和 rustfmt 格式化源码 |
| `pnpm check:web` | 格式、TypeScript、Vitest 和 Vite 构建 |
| `pnpm check:rust` | rustfmt、Clippy 和 Rust 单元测试 |
| `pnpm check` | 顺序运行两端检查 |
| `pnpm exec playwright install --only-shell chromium` | 首次安装浏览器测试运行时 |
| `pnpm test:e2e` | 自动启动独立 Vite 实例，测试浏览器渲染和视口工具。先退出已有开发服务 |
| `pnpm exec playwright install webkit` | 首次安装 WebKit 交互测试运行时 |
| `pnpm test:webkit` | 在开发前端复测菜单焦点、世界规划、授权失败、重试和关闭时的取消。测试替身只模拟桌面传输，原生授权另测 |
| `pnpm build` | 构建嵌入前端的 Windows EXE，不生成安装包 |
| `pnpm test:desktop` | 使用独立的 WebView2 测试目录和随机本机端口启动 Release 程序。核对真实 IPC、画布重绘和选择，关闭测试窗口后再次启动，核对布局恢复 |

双击 `target\release\openworldforge.exe` 可独立打开已构建的示例，运行需要 WebView2。直接执行 `cargo build --release` 不包含 Tauri 的完整前端打包步骤，请使用 `pnpm build`。测试截图位于 `test-results` 下，下一轮 Playwright 运行会清理该目录。

## 故障定位

macOS 下在空工程点「编辑 → 世界规划…」，应打开规划面板。按钮按下、失焦、松开和点击的顺序在不同浏览器中有差异。菜单在鼠标按下时显式保留焦点，在实际点击时才执行命令。[跨浏览器回归](../tests/menu-mcp.spec.ts)覆盖拖出取消和键盘选择。[桌面回归](../tests/mcp-entry-flow.ts)另用隔离配置创建空工程，从两个主入口启用本机服务，再通过 stdio 完成一次真实请求和撤权验证。

- 找不到 Cargo 时，重新打开终端和 IDE，检查 `Get-Command cargo` 及用户 PATH 中的 `.cargo\bin`。
- 缺少 linker 或系统库时，检查 MSVC 和 Windows SDK，避免混用 GNU 工具链。
- 端口冲突时，先核对本项目是否已经运行。不要终止其他项目的进程。
- 窗口显示初始化错误时，核对 WebGL 2、WebView2 和 `contracts/bootstrap.schema.json`。只通过 Web 测试不能证明桌面 IPC 成功。
- 首次构建如长时间停在依赖下载阶段，先检查 npm 和 crates.io 的网络访问，保留两份锁文件。

### 在 Windows 静默检查桌面程序

本机执行 `pnpm build` 后用 `pnpm test:desktop`。测试通过 [独立窗口启动器](../tools/desktop-tests/isolated-window.ps1)在独立的 Windows 桌面和单独的 WebView2 配置目录中启动本次构建。不会切换系统正在使用的桌面、移动个人窗口或启动游戏。真实 IPC、窗口关闭提醒和画布检查照常执行。为了在无前台显示器的桌面上稳定渲染，只有测试进程使用 SwiftShader。此结果不能用来推断独显性能。

可用 `powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -File tools/desktop-tests/isolated-window.ps1 -Probe` 单独验证创建权限。若环境不允许创建独立桌面，报错退出，保留无界面测试和远端 Windows 检查，不自动改到用户正在使用的显示器。测试只在其独立桌面上按进程和标题查找本次编辑器实例，正常发送关闭请求并核实退出码。失败时关闭测试管道回收该实例。脚本没有前台切换功能。

GitHub 托管的 Windows 作业已具备一次性隔离虚拟机，运行相同的原生用例时直接使用该虚拟机的桌面。启动条件同时检查 GitHub Actions 与 github-hosted 标识。普通本机、仅设置 CI 的机器和自托管运行器均走独立桌面，创建失败时不会改在当前屏幕打开。

两个环境都以本次启动的进程号与主窗口标题发送关闭请求，再检查进程正常退出。独立工具窗可能处于最上层，因此不能只关闭前台窗口。软件渲染测试停用遮挡降速。LOD 飞行前明确聚焦画布，用 32 格/秒档位跨页，再恢复原设置。桌面作业包含从零编译和整个串行操作流程，时限为 45 分钟。

测试用新世界可能落在系统文档盘，测试输出则位于另一个盘。[测试收集器](../tests/collect-world-export.ts)仅在 `EXDEV` 时复制到新目录，保留原输出。跨盘拒绝覆盖与权限错误用 `pnpm exec vitest run tests/collect-world-export.test.ts` 复测。生产环境的存档输出路径与保护规则不变。
