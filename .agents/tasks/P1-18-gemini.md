# P1-18 · Gemini · 世界风格、道路样条与横断面

分支 `feature/p1-18-road-styles`，报告 `.agents/reports/gemini/P1-18.md`。先读 [协作约定](../WORKFLOW.md)、AGENTS、[复用表](../../docs/REUSE.md)、建筑与地形专题、[本轮契约](../contracts/P1-18.md)及[共同验收](../contracts/SMART-BRIDGE.md)。并行领取用 `node tools/agent-check.mjs gemini --parallel P1-18 --claim`，提升为当前轮后使用普通领取。记下远端主线基线和已有提交，续做时不得丢弃已交付代码。

**目标**　把港区石砖路切到现代预设，灯仍锁定，桥面明确无标线。

准备维多利亚港区、现代和蒸汽朋克三套有来源记录的方块用途预设。实现横断面预览、继承来源、显式无标线、锁定和恢复默认。补非对称人行道、不同引道长度、镜像、两端风格冲突与材料缺失的离线界面测试。

**改动范围**　`packages/client/src/road-styles/`、`apps/desktop/src/road-styles/`、`tools/road-styles/` 与独立测试。复用 packages/ui，遵循界面规范，提供组件入口、演示数据与调用说明。共享入口、Rust、仓库依赖与另一方文件由 Codex 统一接线。 另可写本角色报告与 `docs/qa/P1-18-GEMINI.md`。

**交付**　按 S03、S04 道路部分 给出可复现命令、实际调用点、通过与未测范围。先用固定输入独立验证，再用真实上游数据对照。每阶段运行专项和 pnpm check，视口与桌面改动补对应回归。保留原件、版权说明和失败证据，禁止上传私人路径、外部模型和真实世界文件。主线集成与 Windows 验收归 Codex。
