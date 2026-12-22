# P1-MAC-01 · 在 macOS 上跑通松林小屋

> **已暂缓。** 当前优先执行 [P1-WORLD-01 · Rust 方块世界与修改预览](https://github.com/GallonHong/OpenWorldForge/blob/task/p1-world-01/docs/tasks/P1-WORLD-01.md)。如已开始本任务，请在原目录保留进度，使用新目录和新分支开发内核。以下步骤留待恢复平台验证时执行。

从 P1-02 的 `94034b1` 开始，给下一位 Mac 开发者留下可重复的检查脚本和实机记录。只验证手头这台 Mac 的系统与架构。Windows 端并行开发 P1-03 工作区布局。

## 开始

在新的工作目录执行以下命令。已有仓库时先检查未提交的修改，获取远端分支后从 `origin/task/p1-mac-01` 新建工作分支，保留原有工作。

```sh
git clone --branch task/p1-mac-01 https://github.com/GallonHong/OpenWorldForge.git owf-mac
cd owf-mac
git switch -c feature/macos-smoke
```

先读 [协作约定](../../AGENTS.md)、[开发指南](../DEVELOPMENT.md)和[界面规范](../UI_GUIDELINES.md)。核对 `sw_vers`、`uname -m`、`xcode-select -p`、`rustc -Vv`、Cargo、rustfmt、Clippy、Node 24、pnpm 11.24.0。缺失项给出针对本机的解决步骤。脚本不自行升级系统工具，不用 sudo。

## 两项交付

1. 新增 `scripts/macos/smoke.sh`。可从任意目录用 Bash 调用，兼容路径含空格。检查平台和工具链，切到仓库根目录，按下列顺序验证。标明失败步骤，失败返回非零。确认本次构建的可执行文件存在，输出启动方式。脚本默认运行完即退出，人工验收另做。不要自动关闭其他服务。
2. 新增 `docs/MACOS.md`。写明准备步骤、脚本用法、构建产物位置、实测环境、逐项结果及复现方法。每项标明通过、失败或未验证。缺少工具或原生窗口操作权限时，保留已完成的工作和首个阻塞错误，继续能独立完成的检查。

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm exec playwright install --only-shell chromium
pnpm test:e2e
pnpm build
```

测试前退出本项目已开的开发服务。浏览器测试独占 1420 端口。当前构建为 `tauri build --no-bundle`，按实际 Cargo 输出定位二进制，默认查找 `target/release/openworldforge`。本轮不做安装包、签名、公证或发布。

## 原生窗口验收

分别运行 `pnpm dev` 和关闭开发服务后的 Release 程序。两次都检查以下项目。现有 `tests/desktop.spec.ts` 在非 Windows 平台跳过，Chromium 测试也不能证明 Mac 桌面窗口可用。

| 操作 | 预期 |
| --- | --- |
| 打开松林小屋 | 有三维画面，底栏显示“Rust 引擎已连接”，没有“浏览器模拟数据” |
| 点屋顶，再按 F | 大纲和细节同为“瓦顶与烟囱”，相机聚焦。记录触控板旋转、平移和缩放的实际操作 |
| 隐藏池塘，再恢复 | 可见部件从 7 变 6 再回到 7，画面同步变化 |
| 搜索框输入 f，再退出输入并切换 Shift + Space | 输入时不触发聚焦，视口可最大化和恢复 |
| 缩小到 780 × 520，再放大 | 观察中文截断、面板滚动、画布清晰度和点选偏移，记录实际显示缩放 |

## 交接

只提交上述脚本和文档。平台问题记录最小复现、预期和实际结果，附建议修复位置。不要改共享 UI、视口、Rust 业务代码、锁文件和 CI，不调整 P1-03 布局。截图只截应用窗口并去除个人信息，在交接时提供即可。

用 `bash -n scripts/macos/smoke.sh` 检查语法，从仓库外实际运行脚本。只暂存这两个文件，检查 `git diff --cached --check` 和暂存清单后提交到 `feature/macos-smoke`。有写权限时推送自己的工作分支，否则保留本地提交并提供补丁。不要合并。返回提交号、两种桌面启动结果、脚本退出状态和最优先的兼容性问题。
