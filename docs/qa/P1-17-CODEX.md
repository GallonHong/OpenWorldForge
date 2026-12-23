# P1-17 · 智能资产、母版与实例阶段验证

[本轮任务](../../.agents/tasks/P1-17-codex.md) · [固定输入](../../contracts/smart-bridge.example.json) · [验收目标](../prd/006-smart-assets.md)

已实现单个固定占地实例的版本升级候选与三方比较。

沿用素材库的精确 ID 与版本边界，核对 Archivox d3df54cf 的 saveAsset 过期检查。复用 BlockState 和 build_batch。plan_upgrade 只读输入，输出新基线、保留坐标和规范页序差异。测试手改、锁定、同值收敛、异值冲突、未知区域、过期版本和扫描预算。

Windows 在项目根执行 `cargo test --locked -p owf-world --test instances`，3 项通过。另跑 `pnpm check`。未新增依赖，不包含真实地标、玩家存档或外部模型。

**剩余工作**　接入素材库与工程持久化，处理移动、拆分、替换、解除绑定、撤销重开和桌面构件标注。S01–S02 尚未端到端验收。
