# OpenWorldForge · Gemini / Antigravity 开工入口

自动协作请先看 [Mac 一次性接入](.agents/MAC.md)、[当前轮次](.agents/ACTIVE.md)和[双机协作约定](.agents/WORKFLOW.md)。定时任务每次从 `origin/main` 读取这些文件，避免重复执行旧任务。

先阅读并执行根目录 [AGENTS.md](AGENTS.md)。所有 AI 共用这份约束。

1. 核实仓库根目录、当前 SHA、任务基线、主线和关联远端分支。不要从历史任务单的旧 SHA 开始新任务。
2. 读 [docs/REUSE.md](docs/REUSE.md)，按功能查专题和[固定源码链接](docs/research/SOURCES.md)。即使 Mac 上没有 research 文件夹也能查阅。请打开对应函数和测试，不能只看项目名。
3. 编码前写出可以直接调用的模块、需要适配的边界、缺失能力和验证样本。遇到同一模块已有人做时，先确定唯一实现和接线人。禁止独立重写同一算法、状态表、文件格式或提交链。
4. 只在分配的分支及文件范围工作。交接遵循 [docs/tasks/README.md](docs/tasks/README.md)。区分源码阅读、调用、移植、对照测试和游戏实测，不把未运行的检查报成通过。

如果收到早于这些约束的任务，先从最新主线读取上述文件。保留已有本地改动。
