# P1-15 · MCP 编辑事务、真实世界补齐与建筑规划

```text
Round: P1-15
Next: P1-16
Revision: 1
State: ACTIVE
gemini: feature/p1-15-arnis-buildings
codex: feature/p1-15-mcp-session
```

[P1-14 已验收](rounds/P1-14.md) · [塔桥实测](../docs/qa/P1-14-WINDOWS.md) · [协作约定](WORKFLOW.md) · [路线图](ROADMAP.md)

从含本任务的最新 origin/main 起步，记录实际 SHA。按角色运行 `node tools/agent-check.mjs codex` 或 `node tools/agent-check.mjs gemini`，写入前领取本机锁。

- [Codex](tasks/P1-15-codex.md) 负责 Rust 会话与 MCP 的一致性、失败恢复和最终联调。
- [Gemini](tasks/P1-15-gemini.md) 先做基岩子区块、桥下铺面、塔桥证据和重放差异，再做 AI 建筑规划器与返工样本。任务可分阶段交付。
- [共用契约](contracts/P1-15.md)规定第一扇窗户的受限改建。双方各自完成报告且对应 CI 通过后，可按 `--next` 独立领取[已授权的 P1-16](rounds/P1-16.md)。不提前切换另一角色，不自动启动 P1-17。
