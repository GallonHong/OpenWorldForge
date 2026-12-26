# P1-19 · 自适应桥梁、接点与净空 Windows 验收

## 第 3 版集成

基线 `f776a5e`，保留原核心 `e5fc71c` 与 Gemini 第三版 `675c52a`。`RoadPanel / BridgeCheck` 把当前会话令牌、道路和选中索段传给 `bridge_probe`。`Editor::inspect_span` 使用已批准的 `Alignment`、`Span::inspect` 和 `Socket::match_road`，判定两侧步道可逐行到达。`Editor::plan_road` 在预览时重查，沿用跨版映射和普通补丁历史。`LinkedPanel` 平移调用 `move_selection`，保留原版状态、归属、标记和手改冲突坐标。界面接入现有三块检查面板，仅将接点面板的输入类型收窄到所显示的真实字段；对齐多模块共用小桥 JSON 的导入属性。未新增依赖。

- S04–S05，世界五项桥梁测试、会话三项接驳测试。覆盖 11×17 桥面、两端标高差、无候选、重复候选、未知列、错误水位、锁定区域、旧令牌，以及步道只能对角相接时拒绝。Windows 桌面自制 Java 蓝图测量 187 列，每列水面上方七格净空。两端分别按石砖和混凝土接驳，框选铁链断点先取消再补一格。Archivox 回读保留 187 格水，水面至桥底之间没有新增方块，两端材质和三格索段正确。
- S06，四项关联实例测试。标为道路的构件可继承，未标注和锁定的保留。桌面移除母版、重开工程并移动 A。默认报手改坐标，确认留在原位后只从原址清除仍归 A 的灯。导出回读原金块、移动的石砖与灯、未动的 B，再撤销回原位。Rust 另验保存移动结果后重开、撤销与重做。
- 在本机原有 Arnis 塔桥样本用 `node tools/bridge-inspector/cli.mjs audit-worlds` 分别提供 Java 目录、基岩 `.mcworld` 和对应日志。完整 runner JSON 和抽取的原始 stdout 均匹配。Java 读取 1,042,916 格，来源 `arnis_building_entry`；基岩读取 1,048,016 格，来源 `3dmr_122`。各自横断面 37 个水面样本，最小净空 7，侵入 0。互换 JSON 双端均 `source_mismatch`，不传日志均 `missing_log`。对照前后 154 个输入文件哈希一致。两端各有五个未验证组件，均未认定地标完全还原，行走保持 `unknown_requires_client_walkthrough`。私有原件、日志和模型未上传。
- 范围为单跨直桥、分段线性引道和显式框选的单格直索缺口。仅 Java 状态索段可修复，基岩原始方向未经验证。未实现任意曲线桥体、自动推断全塔悬索、整桥力学或游戏内行走。关联移动只接受原放置在空气的固定占地。参数与使用说明见[契约](../CONTRACTS.md)和[编辑说明](../EDITING.md)。

`pnpm check` 通过（Vitest 104 项，Rust 含文档测试 180 项），`node --test tools/bridge-inspector/bridge-inspector.test.mjs` 6 项，`node --test tools/asset-editor/asset-editor.test.mjs` 4 项，`pnpm test:e2e` 14 项，`pnpm build` 后 `pnpm test:desktop` 18 项。发布构建仍提示分包体积。另用本机 `Harbor.schem` 在 Windows 选择跟随南端，已确认 `.owfedit` 重开后绑定、水位和模式保留。导出与原 `Modern.schem` 3,565 格位姿、状态零差异；来源字节未变。

## 第 1 版阶段记录

[本轮任务](../../.agents/tasks/P1-19-codex.md) · [固定输入](../../contracts/smart-bridge.example.json) · [验收目标](../prd/006-smart-assets.md)

直桥接点能校验朝向、位置和净宽，桥面扫描拒绝水位缺失、保护区和净空不足。

Span::sockets 和 inspect 复用 Transform、Box3i 和 Budget。验收输入 11×17，Y=68，水面 Y=60，七格净空。扫描 1,683 格，仅返回 187 个桥面落点。重复匹配、反向、镜像、越界和取消均有用例。输入为宿主已标明的通航区域，实际桥墩必须从通航范围中划出。

Windows 在项目根执行 `cargo test --locked -p owf-world --test bridges`，4 项通过。另跑 `pnpm check`。未新增依赖，不包含真实地标、玩家存档或外部模型。

**剩余工作**　补曲线接驳、多种标高、预留支撑体积、通行路径、实景剖面及旧预览失效验证。当前只覆盖同高、奇数宽的单段直桥。
