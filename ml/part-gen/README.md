# `part-gen`：自研语义槽 3D 小部件生成模型

本目录用于开发和直接训练 OpenWorldForge 专属的**极简单阶段 3D 部件生成模型**，直接服务于模块化建筑拼装工作流与轻量 AI（如 DeepSeek）+ 高语义 MCP。

---

## 一、核心设计思想：结构与材质解耦

与直接预测数千种具体方块 ID 的重型多阶段管线不同，`part-gen` 选择**「语义结构槽 + 确定性换肤」**：

- **输入条件**：
  - 文本描述（来自 `caption_en_short` / `caption_en_detailed`）；
  - 部件角色 `part_role`（`wall` / `window` / `roof` / `doorway` / `stair` / `lamp` / `farm` 等）；
  - 目标包围盒尺寸约束（最大 `16×16×16`）。
- **模型架构方向**：
  - 单阶段 **3D 离散掩码扩散（MaskGIT）** 或轻量 3D 自回归 Transformer；
  - 参数规模控制在 **20M–50M**，直接在 Apple Silicon（M5 Max 128GB MPS）上训练与微调。
- **输出空间（20–40 类语义结构槽 + 形状/朝向）**：
  - 示例：`air`、`wall_primary`、`wall_secondary`、`pillar_frame`、`roof_stair_<dir>`、`roof_slab_<half>`、`window_pane`、`trim_trapdoor_<dir>`、`light_source`、`foliage_accent` 等。
- **材质着色**：
  - **不需要**额外训练一个重型 Painter 模型；直接交给 OpenWorldForge 确定性的 **Style Pack 换肤引擎** 映射成云杉生存风、维多利亚石砖风、中式木构风等具体方块调色板，保证 100% 风格一致与零怪色块。

---

## 二、直接训练的 3 个递进里程碑

| 里程碑 | 数据门槛 | 目标与验收标准 |
| --- | --- | --- |
| **`v0-sanity`（管线与过拟合验证）** | 30–50 个试跑样本（`ml/data/` 第一批） | 打通 `.mcstructure` → 语义槽张量 → 90°/180°/270° 旋转增强（含朝向联动）→ PyTorch MPS 单批过拟合；验证 loss 正常下降、MPS 算子可用、反向导出的 `.mcstructure` 可在游戏/编辑器中正确显示 |
| **`v1-role-part`（角色与尺寸条件生成）** | 300–500 个高质量 `parts/` | 按 `part_role` + 目标包围盒条件生成结构清晰、无明显悬空的 `≤16³` 语义部件，接入连通性与基础物理检查 |
| **`v2-text-part`（文本条件 + 产品对接）** | 500+ 高质量部件 + 中英文 caption | 接入冻结的轻量文本编码器，实现 `Text + part_role + bbox → 16³` 生成，并对接 OpenWorldForge 模块化拼装（`coreBounds` / `overhang`）与 Style Pack 一键换肤 |

---

## 三、下一步最先落地的代码模块

按最小可运行原则逐步实现：

1. `vocab.py`：语义结构槽枚举、常见 Bedrock 方块 → 语义槽映射规则，以及 90°/180°/270° 旋转时的朝向属性联动表（`stairs` / `slab` / `trapdoor` / `log` / `fence_gate` 等）；
2. `dataset.py`：Bedrock `.mcstructure` 解析、Tight Crop、朝向对齐、按 `manifest.csv` 仅读取 `trainable=true` 样本与数据增强；
3. `model.py`：轻量单阶段 3D MaskGIT / Transformer（面向 `16×16×16` 网格，20M–50M 参数）；
4. `train.py`：面向 Apple Silicon PyTorch MPS 的训练与日志/断点保存脚本（默认支持 `v0-sanity` 单批过拟合模式）；
5. `export.py`：将模型输出的语义槽体素经默认材质表（或指定 Style Pack）反向导出为 `.mcstructure`，便于直接放入 Minecraft 或 OpenWorldForge 检验效果。

---

## 四、与 OpenWorldForge 主工程的接口契约

生成并换肤后的部件需能无缝对接主工程模块化拼装体系：

1. **尺寸与边界语义**：严格区分主体占用边界（`coreBounds`）与屋檐/灯笼/窗台等外挑部分（`overhang`），支持相邻部件 `1` 格边界柱共用。
2. **朝向规范**：默认正立面朝向 `+Z`，输出前通过确定性规则检查楼梯、半砖、活板门等方向属性合法性。
3. **确定性门禁**：接入后需通过基础物理与结构校验（连通性、无异常悬空光源/孤立方块、尺寸越界拦截）后再进入可放置预览。
