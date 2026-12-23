# P1-16 · Gemini 接手地形雕刻、图层编辑与视口笔刷

**当前任务第 2 版。** 从 [origin/main 当前轮次](../ACTIVE.md) 和[协作约定](../WORKFLOW.md)领取。优先完成这三项，直接修改 Rust 会话、客户端和桌面视口，实现完整操作链。Codex 暂停这部分编码，负责交付后的 Windows 复测与集成。

## 接手现有地形分支

1. 运行 `node tools/agent-check.mjs gemini`，确认 P1-16、revision 2 和 `feature/p1-16-terrain-layers`。按约定用 `--claim` 领取，结束前释放本机锁。本分支已由 Codex 移交 Gemini，后续以 Gemini 为唯一写入方。首次显示 NEW 指这条分支缺少 Gemini 报告，代码已存在。
2. 先 fetch 并检查本地未提交工作。跟踪已有 `origin/feature/p1-16-terrain-layers`，从其最新提交续做，确认包含 `1cc5c2557040771dad485c40c591b4cff44e4394`。不从 main 新建同名分支，不重置旧工作，不覆盖原 Codex 报告。分支中的旧任务单可能仍是第 1 版，按 `git show origin/main:.agents/tasks/P1-16-gemini.md` 获取本版。
3. 在地形分支新建 `.agents/reports/gemini/P1-16.md`，首两行分别写 `Revision: 2` 和 `Status: IN_PROGRESS`。每个可验证阶段正常提交并推送本分支，记录实际基线、真实调用点、测试结果、失败和下一步。不要改写第 1 版的[方块化报告](https://github.com/GallonHong/OpenWorldForge/blob/637efe67570064e33d951de6b24f6f643d4eec5a/.agents/reports/gemini/P1-16.md)或 P1-17 资产编辑器分支。
4. 先读 AGENTS、GEMINI、复用表、地形研究、架构、UI 规范、[PRD 002](../../docs/prd/002-terrain-and-water.md)、[共用样本](../contracts/P1-16.md)与[地形阶段一记录](https://github.com/GallonHong/OpenWorldForge/blob/1cc5c2557040771dad485c40c591b4cff44e4394/docs/qa/P1-16-TERRAIN.md)。先复测 `cargo test --locked -p owf-world --test terrain --test terrain_layers`。

## 实现与接线权限

允许改动地形专用的 `crates/world`、`crates/session`、必要桌面 IPC、`packages/client`、`packages/viewport`、`apps/desktop/src` 的工具栏、模式切换、视口与面板，以及对应契约、样本、测试、地形工具和 `docs/qa/P1-16-TERRAIN.md`。共享入口只做本轮必要接线。不得修改调度、其他角色分支或其他轮次的模块。

- **地形核心。** 复用 `crates/world/src/terrain.rs` 的 HeightTile、Surface、跨页外圈及 `terrain/layers.rs` 的 Stroke、height、sample。已支持圆印章、线段山脊、相对叠加、定高、只抬高、只降低、线性和平滑衰减。补邻域平滑滤镜、可移动山脊控制点、世界与对象空间笔触。保留连续精度，重算旧新覆盖范围与滤波外圈，未知列和水位分开处理。
- **工程与事务。** 沿用 `Editor::run`、History、Step、保护区和现有工程读写。图层和笔触随编辑一起预览、确认、撤销、重做、保存与重开。包含版本、旧工程兼容、失败回滚和停止计算。不要让 UI 单独写方块。导出只写经回读验证的新副本。
- **图层编辑。** 支持新建、命名、排序、启停、锁定、强度、选择和调整已有笔触。明确区分临时隐藏和停用。移动或删除山脊时说明附着笔触的处理方式，世界空间笔触保持原位。不能覆盖手工建筑或被保护区域。
- **视口笔刷。** 在实际桌面编辑器增加地形模式，复用 `apps/desktop/src/main.tsx` 的 performEdit、`packages/viewport/src/index.ts` 的拾取和输入路由及 packages/ui。让玩家直接在三维视口操作抬高、降低、定高、平滑。显示落点、半径、强度与衰减，拖动显示范围，松手生成一次候选。支持应用、Esc 取消、撤销与重做。与相机、框选、输入框、素材拖放互斥，离开模式清理监听与临时对象。

## 验收与交付

按 PRD 002 的 T01–T04 逐项给证据。覆盖负坐标、逆序分区、山脊西移 32 格、两种笔触绑定、四次 0.25 格叠加、保护区冲突、取消、撤销重做和保存重开后继续编辑。用种子 1898 的 small 河湾蓝图回读，核对未编辑区、旧位置和水位。补真实指针拖动与菜单快捷键用例，界面在 1280×800 和 780×520 下可用。

运行专项、`pnpm check`、`pnpm test:e2e`、`pnpm build` 和可用的平台验证。Mac 上未运行的 Windows WebView2、游戏客户端实测必须标明。提交后核对 GitHub CI，交付时报告写 READY_FOR_REVIEW。受阻先推进独立工作并记录最小复现。不要自行合入 main。
