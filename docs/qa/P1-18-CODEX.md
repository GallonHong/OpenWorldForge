# P1-18 · 世界风格、道路样条与横断面 Windows 集成

## 最终接线

以主线 `951ca2d`、原核心 `dfc683c`、预设模块 `fc4c32b` 验收。[操作说明](../EDITING.md)与[共享契约](../CONTRACTS.md)记录方向和参数。`RoadPanel` 复用 `StyleInheritancePanel`、`CrossSectionPreview` 和三个预设，草稿不写世界。`Editor::plan_road` 按 `Field::resolve` 选值，`Alignment::sample` 使用现有 `tools::line` 对四控制点一次样条分段取样，桥头共享一行；`Transition::at` 生成逐格断面。地面只在启用自动标高后采样，基岩材料经已有跨版映射，差量交给 `Patch`、历史、保护区和分页失效处理。

- `pnpm check` 含 101 项 Vitest 和 170 项 Rust（含文档测试）。`node --test tools/road-styles/road-styles.test.mjs` 两项。`pnpm test:e2e` 14 项。重新 `pnpm build` 后 `pnpm test:desktop` 17 项。发布构建保留前端体积提示。
- `cargo test --locked -p owf-world --test roads` 七项，`cargo test --locked -p owf-session --test road` 五项。含 187 格桥面、四页、383 格总铺装、旧令牌、保护区、半格、短引道、曲折端点、手改、损坏记录、取消无写、历史重开。第一次测试在示例门的 Y=68 撞到原木柱，现将它保留为拒绝样本，另用水面 60 的独立输入验证正确标高。
- Windows 桌面导入真实格式的自制 `.schem`，切换现代道路、短引道阻止、锁灯、显式无标线、取消、确认、撤销、重做后再用 Archivox 读出 251 格灰色混凝土、132 格平滑石和保留的原灯。另用原有港区快照补齐光滑砂岩步道输入。在真实发布版将 `Harbor.schem` 的中心置于 (0,68,0) 选择现代，保存导出，和 `Modern.schem` 按坐标、状态与偏移逐项核对，3,565 个非空气方块零差异，输入字节未改。
- 目前沿 +Z 的单一路段，只铺路面、步道、可选中心线和原有边灯，其他用途仅显示继承。既有手改不覆盖，原路改线不自动挖除。未做整城路网、Minecraft 客户端行走、基岩版路面实机或真实塔桥自动施工。下面两节仅为独立开发时的记录。

## 第 2 版 · 两端逐格对照

Windows 在 Rust 核心 `79143ee` 与界面独立分支 `fc4c32b` 上对照。编译原始 `Transition::fit / at`，用 Node 24 执行原始 `planBridgeCrossSection`。笛卡尔积为左右步道 (2,2)、(1,3)、(3,1)，外侧车行宽 7/9/11，洞宽 9…16，所需引道 0/1/3/8，可用北南端 (0,0)、(2,5)、(8,8)、(7,12)、(13,9)、(16,16)，正向与镜像两种。最小车行宽 7，前端允许最窄步道 1。镜像对齐行进方向后，比较所有成功切片的车道、左右步道、切片数量，失败时核对错误类型与首个受阻端。

3,456 组中 2,034 组可行，1,422 组拒绝，未发现差异。标准 11 格洞宽前 8 格车道为 7、7、7、9、9、9、9、9。12 格拒绝半格偏移，13 格无需收窄。另固定 11 格车行宽收至 7 格和单端短引道的预期，防止只靠标准样本通过。

`cargo test --locked -p owf-world --test roads` 6 项与 `pnpm check` 均通过。此处只检查独立几何算法，未完成下述正式接线与 S03–S04 验收。

## 第 1 版记录

[本轮任务](../../.agents/tasks/P1-18-codex.md) · [固定输入](../../contracts/smart-bridge.example.json) · [验收目标](../prd/006-smart-assets.md)

已实现按字段继承和直线引道横断面计算，保留两侧步道与中心线。

按 PRD 006 解析锁定、实例、道路、街区、世界、变体和母版。用 Option 区分继承与显式无。Transition::fit 校验宽度、两端可用长度与半格偏移，at 以距洞口的格数给出横断面。尚无道路几何内核可直接调用，此模块只算预设与宽度，不另建地形或写入链。覆盖 13→11→13、短引道、非对称镜像与极端宽度。

Windows 在项目根执行 `cargo test --locked -p owf-world --test roads`，4 项通过。另跑 `pnpm check`。未新增依赖，不包含真实地标、玩家存档或外部模型。

**剩余工作**　接入材料与实例界面、样条、道路标高和增量预览。S03、S04 尚需真实工程验证。
