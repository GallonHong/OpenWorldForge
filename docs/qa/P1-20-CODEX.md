# P1-20 · 街区联动与两平台副本 Windows 集成

主线 `e3d085f`、原始核心 `c10ebb3`、Gemini `bc0e68e`。桌面从「场景 → 街区示例 · 河湾镇」进入，或在已有道路上用「街区联动」。[会话契约](../CONTRACTS.md)和[操作说明](../EDITING.md)分别说明状态、保护区与入口。

## S07 · 三种请求

`DistrictPanel → Editor::plan_district → owf_world::district::preview`。UI 与单个道路节点使用同一 Rust 入口。实际分区由已载入工程和道路规则生成，更新先按归属去重，核对状态、保护区、页内顺序与预算，再进历史。一般工程复用 `plan_road`、接驳与锁定标注。MCP 使用独立、受限的同一类会话，以相同蓝图帧启动，无网络监听或跨进程共享桌面编辑权。只有指定河湾镇输入允许固定 MCP 更新。当前节点是固定道路求值，不含任意画布编程。

1. 在仓库根执行 `cargo build --locked -p owf-session --example building_mcp` 和 `node tools/riverbend/frame.mjs target/riverbend.ows`。帧输出拒绝覆盖，可第三个参数传入桌面导出的原始港区 `.schem`。
2. 操作者用 `target/debug/examples/building_mcp.exe --riverbend-frame target/riverbend.ows --review-dir <新的私有目录>` 启动，将 [请求](../../contracts/district-request.example.json) 交给 `district_preview`。宿主审批路径不交给模型。省略审查目录时只能预览或取消。
3. 另一个可信终端用 `node tools/mcp/review.mjs <同目录> <完整预览编号>` 核对坐标与材料。只有同一候选的字节完全匹配时 `district_commit` 才可应用。此审批是本地测试机制，无法隔离持有同一用户权限的其他程序。

四页、227 个净修改格、11 个接缝重复格。正序、逆序、整区、独立 stdio 回执和旧样本的比较摘要均为 `d627119383735367`。比较时另按旧样本的页内 XYZ 顺序生成摘要；工程写入仍用 `x + 16z + 256y`。上限 226 时保持零写入。另验不同归属、异值、保护格、取消、过期修订、未审批和相同 opId 重放。另存工程、重开、撤销重做后，窗口、手工树、锁灯、箱子物品字节未变。原 JS 样本只含箱壳和旧玻璃 ID，桌面夹具另补灯柱、河道、店铺、玻璃与带类型的箱子 NBT，未改其测试预期。

## S08 · 世界和蓝图分开

本机由真实桌面导出 Harbor.schem 和 Modern.schem。用 `node tools/riverbend/worlds.mjs <蓝图> <新输出目录> <Archivox 工作树> <Chunker CLI JAR>` 分别制作两套新存档。[来源](../../THIRD_PARTY.md)标明外部版本，需 Node 24、已安装依赖的固定 Archivox 检出和 Java 17。只面向此自制场景，不可用于覆盖用户存档。Java 使用上游 `writeFlatWorld` 和 `levelDat`。上游 Windows 临时目录改名曾报 EPERM，改用拒绝覆盖的新目录输出，并在已生成的路上设置出生点。Chunker 转换后用既有 zip.js 封装，再用 `tools/arnis/verify.mjs` 重新解码区域文件与 LevelDB。只有两端回读均通过才产生 `verification.json`。

| 检查 | 港区与现代各自结果 |
| --- | --- |
| Java 1.20.1 / 基岩 1.21.100 | 每版含地面 306,492 格，地面之上样本 11,580 格。按平移后的坐标和 ID 逐格核对，基岩 `brick_block` 对应 Java `bricks` |
| 水道与道路 | 187 个水面列，七格空气，三条路面与两格头部空间共 99 组取样 |
| 物品和状态 | 箱子槽位 2 有 8 颗钻石；另验朝向、水深、原木轴、灯具和树叶持久性。未宣称任意方块属性无损 |
| 出生点与保留内容 | (6,74,20)，手工树和窗户仍在，原图未改，样本无悬索 |
| 客户端 | 基岩现代副本已导入并看到铺装、护栏与路灯。未完成步行或库存交互。未进入 Java 客户端，港区副本仅文件回读。 |

## Windows 验证

- `pnpm check` 通过，含 Rust 185 项（含文档测试）和 Vitest 107 项。`pnpm test:e2e` 14 项、`pnpm build` 和 `pnpm test:desktop` 19 项最终通过。构建保留体积提示。
- `cargo test --locked -p owf-world --test district` 四项，`cargo test --locked -p owf-session --test road` 六项。`node --test tools/district-scenarios/district-scenarios.test.mjs` 三项。编译 `building_mcp` 后用 `node --test tools/mcp/contract.test.mjs tools/mcp/stdio.test.mjs tools/arnis/arnis.test.mjs tools/bridge-inspector/bridge-inspector.test.mjs` 另验 24 项。
- 首次全量回归中，跨重启素材库场景的第二个测试窗口在已完成操作后 8 秒内未正常退出。三进程并发也出现两次退出超时。诊断和正式单进程均连续三次通过，随后全量复跑通过。未延长超时、未删除断言，尚不能确定并发退出的根因。

## 第 1 版阶段记录

[本轮任务](../../.agents/tasks/P1-20-codex.md) · [固定输入](../../contracts/smart-bridge.example.json) · [验收目标](../prd/006-smart-assets.md)

已实现不同分区提出的方块更新去重、修订检查和归属冲突拒绝。

district::preview 复用 BlockState、Budget、build_batch 与规范页序，对重叠输入先去重再查询现状。四块区域在桥心重叠，同一座桥只读写 187 格，正序、逆序和整区的坐标与状态相同。额外覆盖未知、手工修改、保护区、取消、扫描与输出预算。

Windows 在项目根执行 `cargo test --locked -p owf-world --test district`，4 项通过。另跑 `pnpm check`。未新增依赖，不包含真实地标、玩家存档或外部模型。

**剩余工作**　接入真实道路和实例、完整历史、工作区修订重查、界面与 MCP 对照、双版回读和游戏内验收。当前为纯候选，S07–S08 尚未全部完成。
