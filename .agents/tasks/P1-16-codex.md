# P1-16 · Codex 负责交付后的审查、Windows 复测与集成

**第 3 版。** 地形雕刻、图层编辑、视口笔刷及对应共享入口已全部移交 [Gemini](P1-16-gemini.md)。Codex 不在地形分支续写，不启动第二套实现。此前的[阶段一报告](https://github.com/GallonHong/OpenWorldForge/blob/1cc5c2557040771dad485c40c591b4cff44e4394/.agents/reports/codex/P1-16.md)只记录已交付基础。

1. 按[协作约定](../WORKFLOW.md)读取 `node tools/agent-check.mjs codex`。若 peer 尚未交付第 3 版，保留已有集成分支 `feature/p1-16-integration` 和[Windows 联验记录](https://github.com/GallonHong/OpenWorldForge/blob/a4214cecf9ddd18d39f447f73cbb13fa8e32a529/docs/qa/P1-16-WINDOWS.md)，不重复提交，不重领地形编码。保留其他已授权轮次的独立分工。
2. Gemini 第 3 版报告 READY_FOR_REVIEW 且对应检查通过后，在原集成分支 `a4214ce` 基础上合入最新 origin/main 和经过审查的地形修复，确认包含 `d53a128`。方块化 `d72036b` 已在集成分支，先核对远端是否有增量。核实分支尖端、许可、共享入口、测试和回退。需返工交由 Gemini 在原分支修复。
3. 保留已归档的同名报告。方块化第 1 版报告另存为 `.agents/reports/gemini/P1-16-voxel.md`，原路径保留地形最新报告。Codex 第 1 版报告另存为 `.agents/reports/codex/P1-16-terrain-core.md`，本轮验收报告用 `.agents/reports/codex/P1-16.md`、Revision 3，保留第 2 版失败记录。不得用旧报告覆盖新进度。
4. 先复测 `cargo test --locked -p owf-session --test terrain_handoff` 与重新构建后的 `pnpm test:desktop -g "P1-16 terrain acceptance"`，确保 6 项全部通过。检查已有笔触与山脊的编辑入口。按 [PRD 002](../../docs/prd/002-terrain-and-water.md) T01–T04 和[河湾样本](../contracts/P1-16.md)复核，运行地形及转换专项、`pnpm check`、`pnpm test:e2e`、`pnpm build`、`pnpm test:desktop`。验证手工门廊、撤销、保存重开和蓝图回读。主线发布遵守既有集成条件，保留后续授权。
