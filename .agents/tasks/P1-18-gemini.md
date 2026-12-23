# P1-18 · Gemini · 世界风格、道路样条与横断面

分支 `feature/p1-18-road-styles`，报告 `.agents/reports/gemini/P1-18.md`。先读 [协作约定](../WORKFLOW.md)、AGENTS、[复用表](../../docs/REUSE.md)、建筑与地形专题、[本轮契约](../contracts/P1-18.md)及[共同验收](../contracts/SMART-BRIDGE.md)。并行领取用 `node tools/agent-check.mjs gemini --parallel P1-18 --claim`，提升为当前轮后使用普通领取。记下远端主线基线和已有提交，续做时不得丢弃已交付代码。

## 第 2 版 · 统一引道断面

见 [Windows 分支复核](../../docs/qa/P1-17-20-PREINTEGRATION.md)。使用本轮原分支，确认包含 `00716b4`，按主线清单从最新尖端继续。报告保留第 1 版证据，开始返工时更新为 `Revision: 2` 与 `Status: IN_PROGRESS`。不要重建分支或修改另一端的实现。

修复 cross-section.ts 与 CLI 断面样本。左右逐格对称收放，奇偶差无法保持整格中心时给明确拒绝。对照契约核验 11、12、13 格桥洞、非对称步道镜像、过短引道与长引道。面板标明冲突端和修正值，已有锁与无标线逻辑保持。补覆盖整个过渡段的断言，不只验两端。

**目标**　把港区石砖路切到现代预设，灯仍锁定，桥面明确无标线。

准备维多利亚港区、现代和蒸汽朋克三套有来源记录的方块用途预设。实现横断面预览、继承来源、显式无标线、锁定和恢复默认。补非对称人行道、不同引道长度、镜像、两端风格冲突与材料缺失的离线界面测试。

**改动范围**　`packages/client/src/road-styles/`、`apps/desktop/src/road-styles/`、`tools/road-styles/` 与独立测试。复用 packages/ui，遵循界面规范，提供组件入口、演示数据与调用说明。共享入口、Rust、仓库依赖与另一方文件由 Codex 统一接线。 另可写本角色报告与 `docs/qa/P1-18-GEMINI.md`。

**交付**　按 S03、S04 道路部分 给出可复现命令、实际调用点、通过与未测范围。先用固定输入独立验证，再用真实上游数据对照。每阶段运行专项和 pnpm check，视口与桌面改动补对应回归。保留原件、版权说明和失败证据，禁止上传私人路径、外部模型和真实世界文件。主线集成与 Windows 验收归 Codex。
