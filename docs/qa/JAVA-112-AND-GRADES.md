# 旧版 Java 读取与顺坡路网

## 打开原始世界

把旧存档解压到单独目录。在「浏览完整世界」选择包含 `level.dat` 与 `region` 的世界根目录。仅检查小范围可从「打开世界」选择单个 `.mca`。文件夹入口按区域文件索引核对区块绝对坐标，独立区域预览沿用原有记录封装，不做文件名对应的绝对槽位校验。两个入口都不修改原始区域文件。

[读取器](../../crates/formats/src/legacy_java.rs)复用 OWF 的 NBT 限额、解压、稀疏页和调色板。按每条记录而非仅按世界标题选择格式。支持 Java 1.12、1.12.1、1.12.2 正式版（DataVersion 为 1139、1241、1343）。新旧区块混存时分别检查，不会把其他版本的 `Level` 数据猜成 1.12。未覆盖更早的数字格式和 1.13～1.17 的旧式调色板布局。

- 读取 `Level.xPos/zPos` 和 `Sections`。每段 `Blocks` 为 4,096 字节，`Data` 和可选的 `Add` 各 2,048 字节。位置顺序为 X、Z、Y，偶数位置取低四位，奇数位置取高四位。拒绝重复段、错误长度和非法坐标，损坏区块不能污染邻区。
- 由[生成脚本](../../tools/platform-bridge/generate-legacy-java.mjs)对照现有 Java 1.20.1 目录，检查并补齐 [1,691 个旧状态](../../crates/formats/src/legacy_java/states.tsv)。来源及变更见[第三方声明](../../THIRD_PARTY.md)。楼梯、双格植物和门在读完窗口后再检查相邻信息。围栏、墙和玻璃板的连接为保守显示，仍标记复核。跨独立窗口拼接的边界如果缺少邻居，不自动判定为安全迁移。
- 旧实体仅提取必要外观信息。头像、旗帜、花盆和床可以辅助显示，命令、物品栏、玩家档案等不写入新资产。未知旧状态以独立的非空占位保留编号和附加值。几何观察可看到受限格，严格提取和编辑不会默默丢弃它们。结构空位和缺页不能当显式空气。安全选区生成的独立 Sponge 副本采用已解析的 Java 1.20.1 状态，来源版本不变。
- 尚未提供旧世界回写、模组注册表重建或完整游戏行为迁移。浏览时使用局部精细网格，远处色块为导航概览。

## 本地真实地图回归

原始 Java 1.12 样本的 41 个区域文件与解压件逐文件一致。仅在隔离目录进行验证。对照副本由本机工具预先转换，缺少部分旧实体信息，只做差异检查，不作为所有状态的标准答案。仓库不包含世界文件、个人路径或原始实体数据。

| 检查项 | 本机结果 |
| --- | --- |
| 原始数字区块读回 | 20,368 / 20,368 区块，26,676 个含方块数据的区段 |
| 与现代化副本比较 | 21,391,299 个非空占用位置一致，双方各自独有格为 0 |
| 状态差异 | 21,308,077 格状态一致，80,628 格仅属性不同，2,594 格 ID 不同，主要是头颅和花盆 |
| 旧方块实体 | 15,256 个位置标记。1 个未识别的数字状态被单独保护 |
| 实际桌面 | 完整目录进入三维并切换等轴，单个区域独立打开，退出后原区域文件逐字节不变 |
| 调研 MCP | 原始世界 5 个只读窗口，推荐的 39 个像素均能反查方块，超范围断面被拒绝 |

## 依地形选线和整平

在「世界规划 → 城市生成」使用滨水、依山或老城街区。点一条路或切换「道路高差」，查看当前高程、累计升降、连续 8 格的最大高差、挖填和回头弯。工具客户端通过 [plan_routes](../../apps/desktop/src/world-planning/mcp/plan-routes.ts) 读取同一结果。旧方格模式保留原先的规则。规划仍在独立的 128×128 草稿窗口求值，打开存档不会自动在其地表施工。

1. [主街和邻里路](../../crates/session/src/world_plan/city/organic.rs)同时考察两种纵向、不同进入方向和整条路宽。选线比较岸距、高程带、地面起伏、横断面整地量、连续爬坡与转向代价，逐格避开保护区。
2. [支路和小径](../../crates/session/src/world_plan/city/approach.rs)比较直连、斜向接驳、折返和既有 A* 找到的绕行路径。按爬升、局部陡坡、整地和既有道路占用评分，低代价的可行路线优先。没有可行路径时不穿透受保护列。
3. [路床求解](../../crates/session/src/world_plan/city/profile.rs)对整条路宽取中位高程，沿行进方向平滑，交叉口共用标高。在相连路面传播上下界。主街优先每 4 格升降 1 格，邻里路优先每 2 格升降 1 格。只有局部无法满足时才逐步放宽。最终单步不超过 1 格，陆地单点开挖和填高各不超过 4 格，保留固定桥面。允许的坡度是规划偏好，无法保证车辆或玩家物理模拟。
4. [临街地块](../../crates/session/src/world_plan/city/frontages.rs)保留连续可建核心和沿街边缘，允许斜坡边角裁切。入口同时检查临街和后退方案。条件不足时保留空地及原因。

[地形测试](../../crates/session/src/world_plan/city/tests/terrain.rs)用独立构造的地表对照。岸线移动 8 格，主街 108 个共同站位横向位移中位数为 8 格。两种镜像台地上，含弯道外侧与端帽的五格主街挖填量为 328、329 格，同宽直弦参照分别为 768 格。四格缺口不能让五格道路穿过，移动五格通道后路线随之移动。三格浅渠及错层水面不建栈道。最终路网复核支撑、净空及从主街步行的连通性。

验收种子为 0、1、5、11、37、132、185、1355、3545、8779、9971、231921、1898。两种示例共 26 次原生地图和独立蓝图求值均通过，渔港 10～22 栋，山城 15～25 栋。示例 1898 的主街全线高差分别为 3 格和 7 格，连续 8 格最大高差分别为 2 格和 3 格。该统计仅代表程序化样本。

## 复测

```powershell
cargo test --locked -p owf-formats --test legacy_anvil
cargo test --locked -p owf-session --test legacy_java_browser
cargo test --locked -p owf-session --lib world_plan::city::tests::terrain -- --nocapture
cargo build --locked --release -p owf-session --example plan_preview
$env:OWF_PLAN_PREVIEW_EXE = (Resolve-Path target/release/examples/plan_preview.exe).Path
pnpm check
pnpm build
pnpm test:desktop --grep "harbor streets|P1-40/45|P1-25 read-only"
```

可选的 [原始与现代副本对照](../../crates/formats/tests/legacy_anvil_audit.rs)读取 `OWF_LEGACY_AUDIT_ROOT` 下的 `legacy/region` 和 `converted/region`。命令为 `cargo test --release --locked -p owf-formats --test legacy_anvil_audit -- --ignored --nocapture`。桌面可指定 `OWF_P0_JAVA_ROOT` 与 `OWF_LEGACY_VIEW`，后者为有效地标的两整数 JSON 数组，执行 `pnpm test:desktop --grep "local original legacy"`。调研窗口参数见[联调记录](../tasks/P1-38-48.md)。
