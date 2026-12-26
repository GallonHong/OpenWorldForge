# Windows 复核 · P1-18、19 修订与 P1-21 至 P1-28 首次交付

主线基线 `f2671fc`。这是独立分支的复核。P1-17 仍是当前集成轮，P1-20 的两份 `.schem` 与两平台世界导出之间的差别见[首次复核](P1-17-20-PREINTEGRATION.md)。本次未把任何未完成模块接入桌面，未运行 Minecraft 客户端。

## 已通过的测试

在每个交付提交的隔离工作树中以 Node 24、锁定依赖运行 `node --test tools/<模块>/<模块>.test.mjs` 和 `pnpm exec vitest run packages/client/src/<模块> apps/desktop/src/<模块>`。已有 54 项通过，包含下表中的独立验证器和组件测试。P1-28 的两个面板用例为静态渲染。请另测宿主接线、真实视口和文件保真。

| 轮次 | 提交 | 模块 | Node | Vitest |
| --- | --- | --- | ---: | ---: |
| 18 | fc4c32b | road-styles | 2 | 4 |
| 19 | 987421d | bridge-inspector | 5 | 3 |
| 21 | 8babc49 | multi-selection | 2 | 2 |
| 22 | 3a5bd10 | block-catalog | 2 | 3 |
| 23 | 86b0405 | project-templates | 2 | 3 |
| 24 | a429893 | free-build | 2 | 2 |
| 25 | 945236b | world-browser | 2 | 3 |
| 26 | 77ceb75 | suitability | 2 | 2 |
| 27 | 6b20194 | placement-review | 2 | 2 |
| 28 | bb500c1 | district-graph | 2 | 7 |

## P1-18 引道通过独立对照

实际运行 `Transition::fit / at` 与 `planBridgeCrossSection`。3,456 组输入含 2,034 组可行和 1,422 组拒绝，断面切片与首个拒绝原因均一致。标准 2+9+2 进入净宽 11 的桥洞，距洞口 1…8 格的车行宽为 7、7、7、9、9、9、9、9。净宽 12 返回半格偏移拒绝。可用引道长于所需长度不会继续拉伸过渡段。[Rust 测试与对照参数](https://github.com/GallonHong/OpenWorldForge/blob/dfc683c9dea0d860861f25c505c2791f6a5c992d/docs/qa/P1-18-CODEX.md)已更新，真实工程 S03–S04 接线另验。

## P1-19 塔桥实测

沿用 P1-15 的本地 Java 目录和基岩归档，以 `audit-worlds` 分别测试原始 JSON 日志、提取的放置文本行、交换平台的证据及省略日志。Java 读取 1,042,916 格，基岩 1,048,016 格。两者单一横断面的最小空气净空为 7，内部通行均保持未知。Java 日志的输出摘要与现读摘要一致。基岩归档的文件 SHA-256 与原日志相同，旧版汇总摘要和当前汇总摘要不同，不能把跨版汇总值作为文件身份的唯一依据。

[生成器](../../tools/arnis/runner.mjs)将原始输出保存在 `process.stdout`。[当前读取入口](https://github.com/GallonHong/OpenWorldForge/blob/987421d/tools/bridge-inspector/arnis-compare.mjs)把整份 JSON 当作普通行文本，导致带转义换行的放置记录不能匹配。纯文本的 Java 建筑条目与 3DMR 122 已能正确区分，不需要改动现有存档或重新生成世界。

## 独立补测与返修入口

每项在表中同一提交上复现。按原分工修复独立模块，Codex 负责正式规则与集成复核。自制回归应先在原提交上失败，再证明新提交通过。不要针对给定坐标或常量特判。

### [P1-19 · 塔桥日志与存档匹配](../../.agents/tasks/P1-19-gemini.md)

两版真实存档配原始纯文本放置行均 matched，交换后均 source_mismatch，缺日志均 missing_log。直接传入 runner 保存的完整 JSON 日志，两端都变成 unverified_source。

保留纯文本和合成夹具路径，同时识别 tools/arnis/runner.mjs 的成功 JSON 输出，只从 process.stdout 取放置证据。验证平台与可用的源文件摘要。错误、未完成、矛盾、摘要不匹配的证据必须明确拒绝或保持未知，不能从任意 JSON 字段猜测来源。自制 runner 格式的正反例，含 BOM、换行和错误归属。来源正确也不得自动确认组件或通行。

### [P1-21 · 换轴后孔洞丢失](../../.agents/tasks/P1-21-gemini.md)

在 XY、XZ、YZ 各建一个 3×3 平面，扣掉中心格。都剩 8 格，但仅 XY 返回 hasHoles=true，另两个平面仍允许单框镜像。

在实际选中集合上判定工具适用性，三个平面与反向角点结果一致。补边缘缺格、L 形、跨负页及稀疏远距样本。未填满外包盒时不得把单框变换标为可用，不遍历无界空隙。

### [P1-22 · 选材资格没有核对版本](../../.agents/tasks/P1-22-gemini.md)

validateMaterialSelection 对 Java 的 minecraft:stone、空属性、version=unknown 和目标 mcstructure 仍返回可导出，与已支持的 1.20.1 / schem 完全相同。

区分取样、同版放置与目标格式导出。检查版本和目标平台，无法证明支持时返回具体受限原因。跨版仅在有可靠映射和显式授权能力时提示可用，最终校验归 Rust。补未知版本、同名异平台和状态类型变化测试。

### [P1-23 · 工程边界整数溢出](../../.agents/tasks/P1-23-gemini.md)

blank_world，Java 1.20.1，原点 [2147483647,60,−16]、尺寸 [32,16,32]、平面 Y=64。validateProjectCreate 返回 ok=true，最大 X 为 2147483678，超出会话 i32 坐标。

在生成网格或创建场景前验证原点、含端点最大角、平面高度、体积和页数。拒绝超出 i32 的坐标和不安全整数，返回字段原因。补最大值恰好合法、最小值、负页、超出一格与取消保留旧工程。

### [P1-24 · 稀疏拖动与基岩副本](../../.agents/tasks/P1-24-gemini.md)

仅向 FreeBuildSession 输入 [−2,64,0] 和 [2,64,0]，返回 2 格。现有测试预先输入了中间格。5×4×5 小屋的基岩主层索引 45 为 −1。调色板有两个不属于当前基岩快照的 Java 名称，楼梯的 upside_down_bit 还被编码为 Int32。

补只有首尾命中的连续笔划样本与中间格保护拒绝。界面须明确预览与宿主确认的差别。复用现有平台映射核对基岩名称、类型、方向和显式空气。用独立读取断言核对原始 NBT，不能只靠同一套写入、反解函数自证正确。详细数值见复核报告。

### [P1-25 · 总览基准的测量范围](../../.agents/tasks/P1-25-gemini.md)

runOverviewBenchmark(4096,6,48) 仅写入 36 个 loaded 状态和 10 个位置，缓存峰值 46。没有触发 48 的淘汰阈值，firstPickableMs 没有等待真实可拾取画面，roundTrip10Ms 也不是两个地点间的 10 次往返。

保留协调器微基准并准确命名。新增可注入加载和可拾取完成回执的测量入口。相同视野下往返两端各 10 次，大图两点相距 2048 格，记录各次用时、P95、淘汰和峰值，补强制回收与取消样本。模拟、实际读取和真实视口计时分列，未接线的指标写未测。

### [P1-26 · 非法空间事实参与评分](../../.agents/tasks/P1-26-gemini.md)

复制手算候选 A，令 distanceToRoad=−5，其余输入不变。仓库预设返回成功且 A 得 −15 分，反而优先于正常候选。

验证距离、挖填格数、坐标和代价均在契约范围内。负数、非有限数、未知值或越界输入应给出可定位的拒绝原因，不可参与推荐。保留平分稳定性、未知列保护和原有 A/B/C 手算样本。

### [P1-27 · 预算耗尽被当作无解](../../.agents/tasks/P1-27-gemini.md)

单入口仓库放在 [0,65,0]，道路锚点 [10,0]，无阻挡、水域或手工门廊，地基下限 61，两个修订均为 1。预算 19 报超限，20 报入口全堵，500 能找到方案。

区分搜索超限、已证明无路、缺少数据和过期。预算按整次请求累计或明确每次搜索与全局上限，返回已检查数量，不能将每个入口都重新赋满预算。覆盖 19、20、500 及真实全阻断，保留原母版和零写入。

### [P1-28 · 非标准道路过渡重复实现](../../.agents/tasks/P1-28-gemini.md)

fitBridgeTransitionWidths(11,7,8) 从桥头向外返回 7,7,9,9,9,11,11,11。P1-18 的 Rust 与已修复界面均为 7,9,9,9,9,11,11,11。标准 9→7 样本则有专门硬编码。

让街区消费已批准的引道切片，独立开发时从固定契约注入，保留独立预期并去掉生产样本特判。补 9→7、11→7、奇偶冲突、短引道与延长引道。不得复制未合入分支的实现。更新后再验整区、乱序和局部重算等价。

## 小屋副本独立对照

- 对 `buildCabinSample` 的原始小端 NBT 直接读 `block_indices` 与 `block_palette`。尺寸 5×4×5，门洞 [2,1,0] 的索引为 2×4×5 + 1×5 + 0 = 45。当前输出 −1 表示结构空位，不等于显式空气。应在已有目标方块上分别验证保留和清空语义。
- 以 [bridge_data.json](../../crates/session/src/editing/bridge_data.json) 的版本 18087969 为准。该样本直接写入的 `minecraft:oak_planks` 与 `minecraft:stone_bricks` 不在基岩表中，应按现有映射对应 `minecraft:planks` 的 `wood_type=oak` 和 `minecraft:stonebrick` 的 `stone_brick_type=default`。楼梯 `upside_down_bit` 使用与现有基岩编码一致的布尔字节。检查方向和上下半部，不能把 Java 名称原样往返当作平台兼容。
