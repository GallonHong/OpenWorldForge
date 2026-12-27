# 建筑与路网协同规划、白模和规划 MCP 联验

对应 [P1-49～56](../tasks/P1-49-56.md)。本轮在 `integration/editor-productization` 合并基线 `d46ca7c` 上接入。首版联合求解使用独立的 128 × 128 河谷草稿。完整存档中的单街、商铺、山体和过河桥由[存档地形与街道](EDITOR-LANDSCAPE.md)单独验收。

## 在桌面复测

1. 打开「编辑 → 世界规划」，进入城市生成，选滨水山城的联合规划示例，试排后展开三套选址。选择可行方案可查看沿街入口、预计人流、土方和不通过的原因。试排和切换方案都不修改原存档。
2. 点鱼市，比较三条路线。第一条走楼内，另外两条分别在关楼和移除楼体后检查室外通路。检查两端坐标不变，再看上门、下门与独立楼梯。
3. 先保留白模，再分别试双门和封门素材。开门要拆掉实体方块时先核对坐标及具体状态。放弃调整即可回到原方案。普通外接台阶由程序适配，授权 MCP 自动应用也无法替代这次室内批准。
4. 按[桌面回放](../../tests/joint-city-flow.ts)的顺序启用规划 MCP。用当前帧定位酒馆，改变朝向，检查入口和接路，再撤销、保存、重开、查看三维并生成独立副本。记下授权范围、修订、帧号和候选编号即可，不记录密钥。

## 真实调用链

- [输入与标识](../../crates/session/src/world_plan/city/joint/spec.rs)和[客户端校验](../../packages/client/src/joint-city.ts)共用 [Schema](../../contracts/world-plan.schema.json)。旧输入没有 `city.joint` 就沿用原路网。新输入的建筑有独立编号，素材标注绑定编号、版本与摘要。坐标 X、Z 为 −64…63，Y 是支撑方块高度。`version: 1` 表示格式，`rules` 标明求解规则。候选摘要含规则、种子、区域、保护信息、道路与素材。过期候选不能套到下一次生成。
- [协同求解](../../crates/session/src/world_plan/city/joint.rs)根据岸距、高程、坡度和用途提出位置，用位置影响选线，再在街边比较落脚、支撑与挖填。比较保留滨水主街、主街靠近目的地和高处台地三种方案。沿用原手绘线、道路宽度、固定位置和留空约束。搜索有预算，不保证全局最优。
- [体量与入口](../../crates/session/src/world_plan/city/joint/building.rs)先用绑定的真实素材，其次用可用模板或分级白模。L1 预留入口不算通行，L2 有实际楼板和楼梯。没有卸货门标注时不推断一扇新门。开洞批准绑定到具体对象、版本、朝向、入口和移除格。批准只影响放置副本。
- [步行图](../../crates/world/src/site_solver/walk.rs)逐个 XYZ 验证站立面、支撑、净空、步差、用途和宽度。桥上、桥下不通过相同 XZ 自动连通。关闭和移除使用相同街道端点。[最终复核](../../crates/session/src/world_plan/city/joint/movement.rs)在生成真实方块后重新验证。独立台阶使用实际踏面高程，地面仍保留地基高度。
- [相对需求](../../crates/session/src/world_plan/city/joint/trips/flows.rs)按用途和住宅规模估算，按入口宽度和行走负担分摊，余数按固定顺序分配。公共穿行只采用一种可用走法，重复提出送货要求不会增加总需求。预留入口和不通的需求保留在分母，未知用途另列。绕行收益只给实际朝向公共空间且可达的店面，同一家店每次行程只计一次。[卸货门](../../crates/session/src/world_plan/city/joint/delivery.rs)找实际街沿，检查货运全宽避开广场。[捷径](../../crates/session/src/world_plan/city/joint/shortcuts.rs)按节省的出行负担与占地、受影响树木比较。所有数字都是规则估计，未模拟交通工具或逐时居民。
- [局部复算](../../crates/session/src/world_plan/city/joint/local.rs)复建同一受理版本和变更后的实际方块，核对其他对象的出入口及逐格差异。只接受焦点建筑和必要引道范围内的变化。楼体以外的依赖发生变化且无法保真时拒绝整次修改。[缓存](../../crates/session/src/world_plan/pages.rs)每个规划会话只保留一个完整的联合结果。命中要求种子、完整配置、编译后的地形和材质区域、保护列完全相同。失效、等待批准、局部调整或取消都不能复用为已批准结果。植被和最终方块核验继续执行。

## 返图、坐标与原版资源

[工具目录](../../tools/mcp/plan-tools.json)提供 `plan_context`、`plan_observe`、`plan_locate`、关系提案和 `plan_adjust`。使用 `frameId` 与像素定位可见面，重叠编号需读高度或切到剖面。重试原操作不会重复应用。不同批次、修订、取景或资源栈会令旧图失效。纯文本请求保留同一标记表。自动应用范围限当前获授权的草稿，不直接写游戏世界。

[帧管理](../../apps/desktop/src/world-planning/mcp/plan-frames.ts)和[取景](../../apps/desktop/src/world-planning/mcp/plan-camera.ts)在本机走同一资源包优先级。命中射线使用原始透明度，远景只对颜色做分级采样。没有贴图时用示意色，统计见 `textures`。道路、行程和不可达图保留专题图例。异形方块仍按占据格显示，动画贴图取首帧。贴图匹配率不等于原版模型几何还原度。

在隔离 WebView2 中使用本机 Java 原版客户端资源及自制滨水山城样本，384 × 384 取景实测如下。没有把客户端或贴图加入仓库。图像大小随资源包和渲染器变化。

| 取景 | 命中贴图的像素 | 回退像素 | PNG 字节 | 单次取景 ms |
| --- | ---: | ---: | ---: | ---: |
| 俯视 | 147456 | 0 | 32539 | 64.7 |
| 轴测 | 147456 | 0 | 202630 | 101.6 |
| 行人 | 71551 | 0 | 53318 | 91.2 |
| 剖面 | 62667 | 0 | 47126 | 26.6 |
| 酒馆调整后 | 147456 | 0 | 88594 | 37.6 |

另取同机位轴测图 20 次，帧内计时 P50 为 67.1 ms、P95 为 79.7 ms。此计时含取景、标注和 PNG 编码，不含草稿求解、载入资源包或客户端网络等待。回放验证程序收到了图像和标记、旧帧被拒、撤销恢复原摘要。未接付费模型，不能由上述结果推断模型能否理解图片。

## 性能与对照

Windows 11 26300、Ryzen 9 7945HX、约 31 GiB 可用物理内存配置，Rust release。对 [固定草稿](../../contracts/world-joint.example.json)种子 1898 的三种方案各重复对照。以下每项为 20 次，单位毫秒，计时排除 JSON 和文件 I/O。内存为整个测试进程的工作集峰值，含测量代码。

| 操作 | 仅地形页缓存 P50 / P95 | 复用已核对方案 P50 / P95 |
| --- | ---: | ---: |
| 冷启动求解 | 330.1 / 438.5 | 340.7 / 430.3 |
| 相同请求 | 324.0 / 396.0 | 0.66 / 1.11 |
| 局部调整酒馆 | 437.7 / 592.3 | 460.9 / 563.7 |
| 生成独立蓝图数据 | 355.4 / 489.0 | 29.4 / 40.3 |
| 运行中取消至线程返回 | 1.00 / 1.50 | 1.12 / 2.29 |

工作集峰值依次为 80.0 和 79.4 MiB。相同请求和副本生成受益最大。局部调整仍完整复算，冷启动和取消没有稳定提速。回放逐项比较城镇报告、路线、地表列、道路和材质，并检查取消不发布半成品。首次批准和保护范围变更均不得命中先前结果。

[地形对照](../../crates/session/src/world_plan/city/tests/terrain.rs)在自制平原、岸线平移、镜像山坡、无水平台和保护缺口上验证实际几何。首次发现用地基标高代替独立台阶高度，修正后全路宽和站立空间检查通过。平移岸线同时改变鱼市位置和道路。无水场景不放码头，五格路不能穿过四格保护缺口。[入口测试](../../crates/session/src/world_plan/city/tests/joint_cases.rs)还覆盖上门封堵、同一栋楼分摊两门、货运独立接路、移除大厅、要求冲突和过期应用。未知、不可达和等待批准均独立呈现。

## 复跑

```powershell
cargo test -p owf-world --locked --lib site_solver::walk
cargo test -p owf-session --release --locked --lib world_plan::city::
cargo test -p owf-session --release --locked --lib native_joint_profile -- --ignored --nocapture --test-threads=1
cargo build -p owf-session --release --locked --example plan_preview
$env:OWF_PLAN_PREVIEW_EXE = (Resolve-Path 'target/release/examples/plan_preview.exe').Path
$env:OWF_JOINT_PREVIEW_EXE = $env:OWF_PLAN_PREVIEW_EXE
pnpm exec vitest run packages/client/src/plan-mcp.test.ts packages/client/src/plan-mcp-joint.test.ts packages/client/src/plan-mcp-materials.test.ts packages/client/src/plan-mcp-frames.test.ts packages/client/src/joint-city.test.ts packages/client/src/plan-delivery.test.ts
pnpm build
$env:OWF_PLAN_FRAME_REPEATS = '20'
pnpm test:desktop --workers=1 --grep 'P1-56'
```

桌面默认只打印图像大小和覆盖信息。需要核对实际合成图时，另设 `OWF_PLAN_FRAME_PROOF=1`，仅在专用测试输出中写入 PNG。不要提交本机材质或地图截图。
