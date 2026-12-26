# P1-24 · Codex · 自由建造、连续笔划与结构副本

从最新 origin/main 读 [当前轮次](../ACTIVE.md)、[协作约定](../WORKFLOW.md)、[交付约定](../contracts/P1-21-28.md) 和[本轮样本](../contracts/P1-24.md)。分支 `feature/p1-24-build-strokes`，报告 `.agents/reports/codex/P1-24.md`。基线用检查器返回的主线 SHA，已有分支从最新提交续做。

**目标**　从首块搭到小屋，保存重开，再把小屋独立放入第二个工程。 对照 [PRD 007](../../docs/prd/007-projects-and-building.md) F05–F06。

**负责范围**　`crates/session/src/build_strokes.rs` 及其子模块、`crates/session/tests/build_strokes.rs` 与必要的模块导出。先查现有实现，有适配入口则直接调用。正式接线由 Codex 在本轮成为当前轮并核实双方增量后统一处理。 可写本角色报告和 `docs/qa/P1-24-CODEX.md`。Gemini 拥有独立面板、适配及工具目录。

**实施与复用**　复用编辑历史、朝向变换、保护区、Archivox 蓝图与基岩结构编码。沿起笔面插值、去重、整笔预览校验并提交。按工作区和选区构造新结构，处理锚点、显式空气、孔洞、实体与附加层。新文件回读验证后发布。需要修改格式层时由本轮 Codex 独占该适配入口。

**必须验证**　从 X=−2 快拖至 2，重复采样只改 5 格，一次撤销。中间保护、失焦与取消均零改动。带楼梯、玻璃窗和中空门洞的小屋分别以 .schem 与 .mcstructure 导出、回读、异工程再放置。两份 .schem 不算两平台。

**交付**　`cargo test --locked -p owf-session --test build_strokes`。另验预算、取消、错误输入及旧路径兼容性。 按约定跑 `pnpm check` 和适用的平台回归，列出调用点、已测输入、失败、未测部分及下一步。未接线的部分注明仍用固定输入。仅正常推送自己的分支。
