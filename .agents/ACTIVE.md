# P1-16 · 地形图层与智能方块化

```text
Round: P1-16
Next: P1-17
Parallel: P1-17 P1-18 P1-19 P1-20
Revision: 2
State: ACTIVE
gemini: feature/p1-16-terrain-layers
codex: feature/p1-16-integration
```

[P1-15](rounds/P1-15.md) 已完成。按[协作约定](WORKFLOW.md)使用 `node tools/agent-check.mjs codex` 或 `node tools/agent-check.mjs gemini`。P1-16 继续作为当前集成轮。**第 2 版交接优先于第 1 版分工。** Gemini 是地形雕刻、图层编辑和视口笔刷的唯一实现负责人，直接续做现有地形分支 `1cc5c25`，不要从 main 重建。Codex 已停止地形实现，等 Gemini 交付后负责审查、Windows 复测与集成。

[Gemini 地形接手任务](./tasks/P1-16-gemini.md) · [Codex 验收任务](./tasks/P1-16-codex.md) · [河湾样本](./contracts/P1-16.md)

已授权并行开发 [P1-17 资产实例](rounds/P1-17.md)、[P1-18 道路样式](rounds/P1-18.md)、[P1-19 桥梁接驳](rounds/P1-19.md)、[P1-20 街区联动](rounds/P1-20.md)。按[并行领取规则](WORKFLOW.md)读取主线分工，复用[共同小桥](contracts/SMART-BRIDGE.md)。Gemini 下次检查优先处理 P1-16 第 2 版，保留已交付的方块化 `637efe6` 和资产编辑器 `8e7516b`。P1-17 至 P1-20 的分工不变。集成按轮次顺序，不自动开启 P1-21。
