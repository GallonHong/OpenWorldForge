# P1-17 · 智能资产、母版与实例

```text
Round: P1-17
Next: P1-18
Parallel: P1-18 P1-19 P1-20
Revision: 1
State: ACTIVE
gemini: feature/p1-17-asset-editor
codex: feature/p1-17-asset-instances
```

在同一母版上放置 A、B。锁定 A 的塔顶和灯，仅升级 B 到 v2。 按 [PRD 006](../docs/prd/006-smart-assets.md) 的 S01–S02 验收。

[Codex](./tasks/P1-17-codex.md) · [Gemini](./tasks/P1-17-gemini.md) · [契约](./contracts/P1-17.md) · [协作约定](./WORKFLOW.md)

允许从带本轮授权的最新 origin/main 独立开工。依赖未合入时使用固定样本，报告 IN_PROGRESS 并保留联调缺口。按顺序集成，不更改其他轮次的活动分支。

[P1-16 Windows 联验](../docs/qa/P1-16-WINDOWS.md)已通过。续做现有分支，先看 [P1-17 至 P1-20 分支复核](../docs/qa/P1-17-20-PREINTEGRATION.md)。Gemini 已提交四轮独立组件，Codex 先接入 P1-17 的实例和会话，再按顺序验收后续各轮。保留 P1-18 至 P1-20 并行授权。
