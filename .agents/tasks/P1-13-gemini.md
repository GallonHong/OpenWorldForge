# P1-13 · Gemini 主开发任务

**目标**：完成 [PRD 001](../../docs/prd/001-asset-library.md) A 阶段。把一栋本地结构收藏进库，退出程序，在另一个工程里仍能找到、预览并放置。按阶段持续推进，单次无法完成就保存检查点。不要提前开始 Arnis、AI 建筑生成、整世界导入或联动实例编辑。

从包含 [ACTIVE.md](../ACTIVE.md) 的 origin/main 启动，产品基线至少包括 `e350478`。分支 `feature/p1-13-asset-library`，报告 `.agents/reports/gemini/P1-13.md`。遵守 [WORKFLOW.md](../WORKFLOW.md) 与[共享契约](../contracts/P1-13.md)。每次执行检查实际 SHA。

## 责任与复用

你是本地素材库唯一生产接线人。可改 apps/desktop/src、必要的 apps/desktop/src-tauri/src、packages/client/src 的素材库模块及 index.ts、packages/ui 现有组件、tests/web.spec.ts、tests/desktop.spec.ts、docs/EDITING.md 和 docs/qa/P1-13-ASSET-LIBRARY.md。若有来源声明需追加 THIRD_PARTY.md。需要变更共享协议、依赖、权限或 Rust 会话规则时报告具体原因，与 Codex 对齐。不要触碰 Codex 的 contracts/library-*、packages/client/src/library-contract.test.ts、调度器和其他人的分支。

先读 GEMINI.md、AGENTS.md、docs/REUSE.md、docs/research/BUILDINGS.md、docs/research/SOURCES.md、README、架构、编辑契约、路线图、开发指南与界面规范。记录已查入口、直接调用、可移植部分和适配缺口后继续实现。

- 查固定上游 [Archivox 2.0.2](https://github.com/ariamather/Archivox/tree/d3df54cf229ef47166b48de3a71d542ad08c44e6) 的 apps/studio/src/AssetLibrary.tsx、storage.ts 中 Asset、AssetVersion、listAssets、saveAsset 与 copyAssetVersion。优先复用已有存储语义、版本检查、缩略图与测试。不要把工程专属记录误用为全局库。实质移植保留 Apache-2.0、NOTICE、路径和修改说明。
- OWF 已有 packages/client/src/assets.ts 的 assetInput / importAsset、blueprints.ts 和 archivox、AssetPanel.tsx、main.tsx 的 handleImportAsset、crates/session/src/editing/asset.rs 的 plan_place。沿用 P1-12 的实体保护、跨版、预览、历史和导出。不要重写解析器、另建写入器或把持久库塞进会话缓存。

## 连续里程碑

1. 用同名不同内容、四格式、中文、损坏输入和已删除源文件建立小样本。确认现有放置路径与原始文件边界。先跑相关测试，记录基线。
2. 实现独立的本地持久化接口，区分索引、版本、原始字节和缩略图。优先复用现成隔离存储能力，若采用 IndexedDB 需验证 WebView2 重启、事务失败和配额不足。避免把大文件 Base64 放入 localStorage。
3. 实现新增、同名处理、显式创建新版本、读取指定版本、重命名、标签、收藏、最近使用、移除库记录。重复操作可恢复，失败不得损坏旧内容。删除素材不删除源文件或已放置对象。
4. 支持本地四种结构文件一次或多次添加。复用现有验证与尺寸上限；混合批次逐项报告失败，不改当前场景、机位、选择、保护区和未保存状态。不要为显示库列表把每条素材都塞进 Rust 放置缓存。
5. 实现可重建缩略图。优先复用已有三维网格与材质路径，无可用预览时显示清晰类型占位。按需加载、限制并发和内存，丢弃缓存后仍可放置。
6. 实现底部可收起内容抽屉、一个添加入口、最近和收藏视图、搜索、标签、文件类型、尺寸和来源详情。复用现有组件和设计变量。收起时尽量把空间还给视口，不展示未实现的入口。兼容 780×520 和 1280×800。
7. 键盘、指针和中文输入法共存。Ctrl+Space 作为可用时的快捷入口，始终提供按钮。Esc 按层级处理。保留搜索和滚动，列表较大时分页或虚拟化。
8. 从库中选择版本，通过「放置」进入已有候选流程。实现拖入视口选落点与键盘替代操作，复用当前拾取和锚点，取消不写入。打开文件、添加入库、放置到工程保持明确区分。
9. 验证旋转镜像、含水和跨版、已有目标容器和保护区、过期预览、撤销重做、工程重开。库记录移除或源文件丢失时，已保存工程仍可独立打开。不能以关闭保护或放大预算换通过。
10. 补持久化、检索、版本漂移、损坏记录、空库和异常存储测试。新增真实 Windows 桌面用例，沿用 withDesktop 同一隔离 profile 的两次启动，在另一工程中找到收藏并放置。测试数据仅用自制文件，不清理用户真实库。
11. 运行 pnpm check、pnpm test:e2e、pnpm build 以及平台支持的测试。Mac 无法验证的 WebView2 由 Windows CI 和 Codex 检查。按阶段普通推送代码与报告，核对当前 SHA 的两项检查，修复自身引入的失败。
12. 更新界面操作和 QA 记录，交接复用调用点、影响文件、真实测试结果与缺口。报告写 READY_FOR_REVIEW 后不重复开发。有阻碍先做不受影响的里程碑，确实无法继续再标 BLOCKED。
