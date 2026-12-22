# P1-13 · Codex 契约与集成

依据 [工作流](../WORKFLOW.md) 在 `feature/p1-13-library-core` 工作，以包含当前 ACTIVE 的 origin/main 为起点，产品基线至少包括 `e350478`。报告路径为 `.agents/reports/codex/P1-13.md`。

1. 复查 [PRD 001](../../docs/prd/001-asset-library.md)、[身份契约](../contracts/P1-13.md)、P1-12 导入和放置链。核对 Archivox d3df54cf 的 apps/studio/src/storage.ts 版本检查。用已有 AJV 与 Vitest 维护 contracts/library-*.json、packages/client/src/library-contract.test.ts，覆盖版本引用、格式平台、中文、非法 ID、超限和同名不同内容。不得另建存储或第二套素材导入。
2. Gemini 独占生产接线、持久化、UI 和桌面用例。审查其交付时独立检查实际存储能否产生符合契约的记录、重启后版本不漂移、删除不损坏既有工程、无滥用权限或提交用户数据。必要时补适配验证，不能仅凭静态样本宣布接线完成。
3. 交付后按最新 commit 核对 CI、Windows 集成复测、验收报告和主线。未收到有效 Gemini 报告时保留本轮，不抢写对方模块。后续候选轮次见 [ROADMAP.md](../ROADMAP.md)。
