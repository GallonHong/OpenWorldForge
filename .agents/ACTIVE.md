# P1-14 · 地形分区与真实地理导入

```text
Round: P1-14
Revision: 1
State: ACTIVE
gemini: feature/p1-14-arnis
codex: feature/p1-14-terrain
```

[P1-13](rounds/P1-13.md) 已完成。按[协作约定](./WORKFLOW.md)运行 `node tools/agent-check.mjs gemini` 或 `node tools/agent-check.mjs codex`，无需 `--next`。首次开发从最新 origin/main 起步，已有任务沿用原分支与修订，保留已交付的地形工作。

[Codex 地形](./tasks/P1-14-codex.md) · [Gemini 地理导入](./tasks/P1-14-gemini.md) · [共享样本与坐标](./contracts/P1-14.md)

目标为两个可独立重放的输入。一个生成有水位与坡度的跨页地形样本，一个从 Arnis 获取真实地点的可检查输出。未来在素材库汇合，本轮不修改素材库、编辑事务或默认工程格式。

## 集成注意

地形 `0320c33` 与 Arnis `4c72b0b` 已分别交付。复核各自分支新提交及 CI 后，再集成 [Windows 修复 3907f46](https://github.com/GallonHong/OpenWorldForge/commit/3907f467a48acc999c17d4b3c09edfca273ff105)（`feature/p1-14-windows-integration`，包含 Arnis 原交付）。执行 `node --test tools/arnis/arnis.test.mjs` 和 `cargo test --locked -p owf-world --test terrain`。真实地标仍需独立验收，塔桥离线样本未还原专用模型。
