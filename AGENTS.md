# OpenWorldForge 协作约定

先读 README、docs/ARCHITECTURE.md、docs/CONTRACTS.md 和 docs/ROADMAP.md。启动与验证见 docs/DEVELOPMENT.md。当前为 P1-08 选区工具与基岩结构副本导出，操作与边界见 docs/EDITING.md，输入范围见 docs/VOXEL_PREVIEW.md 与 docs/RESOURCE_PACKS.md。按当前任务的范围工作。

界面任务先读 docs/UI_GUIDELINES.md。优先复用 packages/ui 的变量与基础组件，保持工具栏、菜单、快捷键和三维视口的状态一致。

- 明确本次任务、可改模块和验收输入。避免无关重构，保留其他贡献者未提交的修改。
- 工程真值由 Rust 会话维护。UI、MCP 与 CLI 必须使用同一套编辑规则，不能各自实现独立的写入逻辑。
- 共享数据结构发生变化时同步更新契约与样本。不能为了让实现通过而静默更改样本预期。
- 保留源资产。将编辑候选、提交、工程保存和导出分开处理。默认不覆盖原始世界或导入文件。
- 禁止在仓库中记录本地账号、凭据、私人聊天、私人存档和未获授权的素材。
- 交付时说明改动、验证方法、失败结果和未验证部分。优先运行 `pnpm check`，视口变更补跑 `pnpm test:e2e`，桌面集成变更需重新 `pnpm build` 并执行 `pnpm test:desktop`。
