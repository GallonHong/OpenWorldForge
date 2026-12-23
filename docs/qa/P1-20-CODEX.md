# P1-20 · 街区联动、跨分区更新与交付阶段验证

[本轮任务](../../.agents/tasks/P1-20-codex.md) · [固定输入](../../contracts/smart-bridge.example.json) · [验收目标](../prd/006-smart-assets.md)

已实现不同分区提出的方块更新去重、修订检查和归属冲突拒绝。

district::preview 复用 BlockState、Budget、build_batch 与规范页序，对重叠输入先去重再查询现状。四块区域在桥心重叠，同一座桥只读写 187 格，正序、逆序和整区的坐标与状态相同。额外覆盖未知、手工修改、保护区、取消、扫描与输出预算。

Windows 在项目根执行 `cargo test --locked -p owf-world --test district`，4 项通过。另跑 `pnpm check`。未新增依赖，不包含真实地标、玩家存档或外部模型。

**剩余工作**　接入真实道路和实例、完整历史、工作区修订重查、界面与 MCP 对照、双版回读和游戏内验收。当前为纯候选，S07–S08 尚未全部完成。
