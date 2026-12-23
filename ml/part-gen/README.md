# 第二阶段：自研语义槽 3D 小部件生成模型（`part-gen`）

本目录用于规划 OpenWorldForge 专属的**极简单阶段 3D 部件生成模型**，直接服务于模块化建筑拼装工作流与轻量 AI（如 DeepSeek）+ 高语义 MCP。

---

## 一、核心设计思想：结构与材质解耦

与直接预测数千种具体方块 ID 的重型多阶段管线不同，`part-gen` 选择**「语义结构槽 + 确定性换肤」**：

- **输入条件**：
  - 文本描述（来自 `caption_en_short` / `caption_en_detailed`）；
  - 部件角色 `part_role`（`wall` / `window` / `roof` / `doorway` / `stair` / `lamp` / `farm` 等）；
  - 目标包围盒尺寸约束（最大 `16×16×16`）。
- **模型架构方向**：
  - 单阶段 **3D 离散掩码扩散（MaskGIT）** 或轻量 3D 自回归 Transformer；
  - 参数规模控制在 **20M–50M**，在 Apple Silicon（M5 Max 128GB MPS）上可快速迭代训练与微调。
- **输出空间（20–40 类语义结构槽 + 形状/朝向）**：
  - 示例：`air`、`wall_primary`、`wall_secondary`、`pillar_frame`、`roof_stair_<dir>`、`roof_slab_<half>`、`window_pane`、`trim_trapdoor_<dir>`、`light_source`、`foliage_accent` 等。
- **材质着色**：
  - **不需要**额外训练一个重型 Painter 模型；直接交给 OpenWorldForge 确定性的 **Style Pack 换肤引擎** 映射成云杉生存风、维多利亚石砖风、中式木构风等具体方块调色板，保证 100% 风格一致与零怪色块。

---

## 二、与 OpenWorldForge 主工程的接口契约

生成并换肤后的部件需能无缝对接主工程模块化拼装体系：

1. **尺寸与边界语义**：严格区分主体占用边界（`coreBounds`）与屋檐/灯笼/窗台等外挑部分（`overhang`），支持相邻部件 `1` 格边界柱共用。
2. **朝向规范**：默认正立面朝向 `+Z`，输出前通过确定性规则检查楼梯、半砖、活板门等方向属性合法性。
3. **确定性门禁**：接入后需通过基础物理与结构校验（连通性、无异常悬空光源/孤立方块、尺寸越界拦截）后再进入可放置预览。

---

## 三、启动前置条件

- `ml/data/` 完成首批 **300–500 个高质量 `parts/`** 样本验收；
- `ml/baseline-mcvoxelai/` 完成数据管道、MPS 实测与方块旋转/语义映射工具清单评估。
