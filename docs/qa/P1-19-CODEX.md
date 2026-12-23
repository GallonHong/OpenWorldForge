# P1-19 · 自适应桥梁、接点与净空阶段验证

[本轮任务](../../.agents/tasks/P1-19-codex.md) · [固定输入](../../contracts/smart-bridge.example.json) · [验收目标](../prd/006-smart-assets.md)

直桥接点能校验朝向、位置和净宽，桥面扫描拒绝水位缺失、保护区和净空不足。

Span::sockets 和 inspect 复用 Transform、Box3i 和 Budget。验收输入 11×17，Y=68，水面 Y=60，七格净空。扫描 1,683 格，仅返回 187 个桥面落点。重复匹配、反向、镜像、越界和取消均有用例。输入为宿主已标明的通航区域，实际桥墩必须从通航范围中划出。

Windows 在项目根执行 `cargo test --locked -p owf-world --test bridges`，4 项通过。另跑 `pnpm check`。未新增依赖，不包含真实地标、玩家存档或外部模型。

**剩余工作**　补曲线接驳、多种标高、预留支撑体积、通行路径、实景剖面及旧预览失效验证。当前只覆盖同高、奇数宽的单段直桥。
