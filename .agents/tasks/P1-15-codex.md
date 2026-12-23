# P1-15 · Codex 负责 MCP 与编辑事务

分支 `feature/p1-15-mcp-session`。按[协作约定](../WORKFLOW.md)从最新 origin/main 领取，记录基线和 CI，报告 `.agents/reports/codex/P1-15.md`。先读 AGENTS、复用表、建筑专题、架构和[建筑候选 v1](../contracts/P1-15.md)。限 `crates/session`、`tools/mcp`、`contracts/building-*`、必要工作区清单、专用测试和 `docs/qa/P1-15-MCP.md`。Gemini 负责 Arnis 与纯规划器。Codex 统一接线。

1. 核对 Archivox d3df54cf 的 relay/mcp.mjs、catalog 和 edit-transaction.ts，记录可复用入口与许可。复用 `Editor::run`、保护区、候选、撤销与持久化，不在 Node 再建历史。
2. 固化请求、回执、拒绝样本，接入 Rust 有界批量预览。绑定工程、会话、数据修订、上下文、权限及请求内容。部分失败丢弃整批，取消和过期释放候选。重试不能重复提交。
3. 打通本地 stdio MCP 的初始化、能力协商、工具列表、只读上下文、预览、取消及受控确认。先支持本机测试工程。默认禁止模型自行确认，批准来自独立宿主交互。无公网监听、无任意路径或命令工具。协议版本和现有实现对照后记录。
4. 用固定输入、实际进程往返和手工会话对照。覆盖非法帧、超限、保护区、未知页、乱序、并发、超时、重复确认、撤销及重开。与 Gemini 样本联调在集成分支做，保留独立测试。
5. 每阶段运行专项与 pnpm check，记录失败及未测客户端。不得把模拟请求写成真实模型调用。交付后按检查器接续 P1-16。
