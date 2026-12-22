# 开工前先确定哪些代码可以复用

这份约束适用于 OpenWorldForge 仓库内的所有实现、评审和任务分派。目标是维护一套可验证的世界数据和写入规则，最大限度利用已有代码。专题里的候选算法、产品设想和历史数字不构成新增开发任务。

**P1-09 接入更新**。Sponge 读写已直接复用 Archivox 2.0.2。先查 [已移植的编解码与验证函数](../packages/client/src/archivox/index.ts)、[共用格式函数](../packages/client/src/archivox/exchange-common.ts)、[蓝图适配](../packages/client/src/blueprints.ts)、[Rust 会话](../crates/session/src/editing/schematic.rs)、[许可与修改](../THIRD_PARTY.md)。不要把下面 P1-08 的历史核查当成当前状态。其他格式仍须单独验证。

## 先找到正确的工作树

- 正式仓库是 [GallonHong/OpenWorldForge](https://github.com/GallonHong/OpenWorldForge)。先核对根目录、远端和 HEAD。若只有 `Archivox/`、`TerrainForged/`、`Tectonic/` 和 `research/`，当前在研究资料目录。不要把其中任何一个上游仓库当成产品仓库。
- `git status -sb` 只列本地变化。用 `git ls-files apps crates packages tests` 看已跟踪源码，`git log -5 --oneline` 看已提交内容。分支和 main 指向同一提交时，二者的差异为空。
- 已有实现基线为 [P1-08 · 1c62397](https://github.com/GallonHong/OpenWorldForge/tree/1c62397048e1042555b3f4b9344612876571311b)。下表随代码更新，开工时复核当前提交。该基线可查到对 Archivox 的调研，未发现产品直接依赖该仓库、调用其 CLI 或纳入其实现的记录。不可据此声称没有受其设计影响。

### P1-08 的复用核查样例

检查了产品依赖清单、导入、CLI 调用、上游标识和两棵源码树。对 1c62397 与 Archivox d3df54cf 的 Git 跟踪文件按 rs、ts、tsx、js、mjs、cjs、css 过滤，排除上游顶层 examples 与 assets，得到 97 和 832 个文件。去掉空白、空行及常见整行注释前缀后，未发现整文件一致，也未发现连续 12 个有效行且总长至少 200 字符的相同片段。此方法会遗漏短片段、跨语言移植与重构，不能证明所有代码都独立创作。

具体重叠包括分页、画面更新、状态旋转、局部历史和部分结构导出。后续优化先跑上游对照，不能把“已经自己写过”当作继续另写同类模块的理由。同一功能在 Rust 与 TypeScript 都有实现时，先对齐输入、输出、授权、适用版本和错误行为，再决定保留哪一侧或增加适配。

## 每次开发按这个顺序判断

1. **先找现成实现。** 查本仓库、已有依赖、历史任务和测试。用 `git grep -n` 搜功能名、数据类型和格式扩展名。从 UI 或命令追到实际写入和测试，不能只读 README。查 `git branch -a`、`git log --oneline origin/main..origin/相关分支` 和 `git diff --stat origin/main...origin/相关分支`，把“相关分支”换成实际名称。能联网时先更新远端引用，离线写明快照。
2. **再查对应专题与上游实现。** 从[固定版本索引](research/SOURCES.md)打开相关文件，定位输入、输出、边界、依赖和测试。没有本地上游时可以读取固定链接或在产品仓库外检出对应版本。不要以找不到另一台电脑的绝对路径为由重写。查不到时明确未核对部分，先做不依赖它的验证。
3. **选成本最低且可验证的方式。** 本地接口可用就扩展调用者。外部库或 CLI 可用就直接调用，差异尽量放在薄适配层。确有运行时、许可、性能或数据语义障碍时，保留可执行的对照样本，评估提取或移植，再决定是否独立实现缺失部分。避免在前端、Rust 和 MCP 分别维护同一个算法。不得为了形式上的复用替换已经更合适的实现。
4. **写清决定和证据。** 编码前说明“已有路径与函数 → 上游版本与入口 → 直接使用、适配、移植、仅对照或独立开发 → 具体缺口 → 对照样本”。交付时给出实际调用路径、改动、依赖声明和测试。新增外部实现时把状态、版本与通知位置补进仓库。仅看文档标“资料”，读到实现标“源码”，跑过样本列命令与范围。可运行对照不等于产品已接入，构建通过不等于游戏内通过。

## 本仓库已有能力，禁止平行实现

| 任务 | 先查这里 | 复用要求 |
| --- | --- | --- |
| 页、坐标、方块状态 | [grid.rs](../crates/world/src/grid.rs)、[block.rs](../crates/world/src/block.rs)、[palette.rs](../crates/world/src/palette.rs) | 用 split、join、BlockState 和现成页容器。16³ 页，负坐标向下整除，端点均包含，X 东 Y 上 Z 南。区分未载入、显式空气、保留与未指定。 |
| 选区、相交、差集、线球柱、壳与墙 | [world/tools](../crates/world/src/tools/mod.rs) 中的 Box3i、Selection 和 shapes | 优先接已有库函数，球体和柱体暂缺桌面入口。不能因没看到按钮就另写几何算法。 |
| 复制、移动、阵列、旋转、镜像、洪水填充、混合笔刷 | [clipboard.rs](../crates/world/src/tools/clipboard.rs)、[transform.rs](../crates/world/src/tools/transform.rs)、[flood.rs](../crates/world/src/tools/flood.rs)、[ops.rs](../crates/world/src/tools/ops.rs) | 工具只产出 IntentBatch。先镜像再旋转，重叠移动先读快照。变更按页字典序和页内序排列，保留 touched_pages、统计和警告。查看[算法测试](../crates/world/tests/tools_ops.rs)。 |
| 权限、预览、历史、保护、缓存 | [Editor::run](../crates/session/src/editing.rs)、[工具适配](../crates/session/src/editing/tools.rs)、[网格缓存](../crates/session/src/voxels.rs) | Rust 会话是唯一写入入口。校验令牌、可见与已知范围、实际变化格、保护区和预算。失败整笔回退，按受影响页及边界邻页失效。撤销重开不依赖当前剪贴板。不要把单机令牌说成完整多人授权或 A01 回执。 |
| 文件与游戏格式 | [预览读取](../crates/formats/src/lib.rs)、[完整结构编解码](../crates/formats/src/structure/mod.rs)、[结构导出](../crates/session/src/editing/structure.rs) | 轻量读取和保真补丁用途不同。优先复用 BedrockStructure、apply_patch、verify_patch_roundtrip。不要从预览网格重建 NBT、改源文件或另开写入通道。 |
| 资源与渲染 | [资源解析器](../packages/client/src/resources/resolver.ts)、[表面网格](../crates/geometry/src/lib.rs)、[视口](../packages/viewport/src/voxels.ts)、[模型](../packages/viewport/src/shapes.ts)、[贴图](../packages/viewport/src/textures.ts) | 同一高低优先级资源栈、面序和旋转约定，按真正命中的面取样。模型显示、碰撞、智能选块是不同问题。缺图保留诊断和回退。 |
| 编辑交互与新客户端 | [桌面入口](../apps/desktop/src/main.tsx)、[面板](../apps/desktop/src/EditPanel.tsx)、[UI 基础组件](../packages/ui/src/index.tsx)、[客户端](../packages/client/src/voxels.ts)、[Tauri](../apps/desktop/src-tauri/src/main.rs) | 复用已有选择、命令、快捷键、示例与校验。同步 [contracts](../contracts)、[接口说明](CONTRACTS.md)、[编辑指南](EDITING.md)。浏览器示例不能证明原生文件写入。 |

## 查哪份调研

- **建筑、MCP、跨版格式、街区与道路**，读[建筑专题](research/BUILDINGS.md)。优先看 Archivox 模块表，再看 Lost Cities、Arnis、minecraft-citygen、WFC 及相关限制。
- **地形、雕刻、材质图、智能方块化**，读[地形专题](research/TERRAIN.md)。优先看 TerrainForged、Tectonic、Nucleation 与邻块规则。视口还需读 [UI_GUIDELINES.md](UI_GUIDELINES.md)。
- **查出处或升级版本**，读[固定版本、许可线索和原始资料目录](research/SOURCES.md)。固定链接是定位依据，不锁定未来依赖。若更换版本，重核差异与测试。

## 并行协作与验收

- 派任务时用[统一模板](tasks/README.md)，保留原始需求、基线 SHA、可改文件、接口负责人和共享样本。首选让一人交付算法或适配、另一人接线，第三人独立验收。禁止两个分支分别维护相同的映射、校验或文件写入。遇到未提交修改保留现场。
- 合并前逐项比较功能和拒绝路径，即使 Git 没有报冲突。例子是结构导出回读时的非默认调色板校验，两边都可能加在同一函数不同位置。只保留一套覆盖更完整的检查，保留两边有价值的测试。上游追加修复时按最新 SHA 重新查重，不能只凭分支名称判断已合入。
- 公共走查用[两层商铺 A01](CONTRACTS.md)。锁定首层和东侧桥头，只改二层，核对单格成功、混合越权整笔失败、切层不丢数据、旧预览失效、撤销重开、重复回执和权限变更。区分已实现和待实现的用例。工具交互以[请求样本](../contracts/tools.example.json)和[桌面测试](../tests/desktop.spec.ts)复核。
- 代码变更按 [AGENTS.md](../AGENTS.md) 运行相应检查。格式交换另测原文件未变、原精度差异、重新打开、游戏客户端。对照过的版本、平台、缺口和失败必须分开写。
