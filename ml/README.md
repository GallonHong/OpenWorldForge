# OpenWorldForge · ML 与模块化部件生成实验区

本目录是 OpenWorldForge 的**独立 Python / 数据实验工作区**，直接围绕 OpenWorldForge 的模块化建筑与 **Style Pack** 体系，训练轻量级单阶段 **语义槽 3D 小部件生成模型（`part-gen`）**。

> **独立边界说明**：`ml/` 不修改主工程的 `apps/`、`packages/`、`crates/`、依赖锁文件或 CI 流水线。

---

## 一、主线架构

直接走 **单主线闭环**（不做额外多阶段基线框架适配）：

```text
ml/data/（清洗、分桶、四视图与结构化标注）
    ↓
ml/part-gen/（直接训练 ≤16³ 语义槽 3D MaskGIT / 轻量 Transformer）
    ↓
语义结构槽 + 形状/朝向（wall_primary / roof_stair / window_pane / light_source …）
    ↓
OpenWorldForge 确定性 Style Pack 换肤引擎 + 模块化拼装与物理门禁
```

这样做的核心收益：

- **小数据友好**：不用伺候 3–4 个串联神经网络，专注 `≤16³` 部件与 20–40 类语义槽，几百个高质量部件就能跑出可用结果；
- **算力可控**：20M–50M 参数单阶段模型，直接在 Apple Silicon（M5 Max 128GB MPS）上快速训练与迭代；
- **100% 贴合产品**：输出直接对接 OpenWorldForge 模块化拼装（`coreBounds` / `overhang`）与 Style Pack 换肤引擎，省去单独训练 Painter 模型。

---

## 二、目录结构

```text
ml/
├── .gitignore                            # 忽略本地数据集、预览图、权重与 Python 缓存
├── README.md                             # 本文件：路线说明与合规红线
├── data/
│   ├── README.md                         # 数据规范、分桶标准与两阶段验收门槛
│   ├── prompts/
│   │   └── classmate-data-pipeline.md    # 可直接转发给同学的采集/清洗/标注完整指南与 GPT 提示词
│   └── templates/
│       ├── manifest.template.csv         # 版权与来源台账模板
│       └── annotation.schema.json        # 结构化标注 JSON Schema（Draft 2020-12）
└── part-gen/
    └── README.md                         # 自研语义槽 3D 小部件生成模型设计与直接训练里程碑
```

---

## 三、版权与合规红线（必须严格执行）

1. **保持纯粹 MIT 开源**：OpenWorldForge 主仓库与可分发资产包严格维持 MIT 兼容许可。
2. **禁止提交原始素材与模型产物**：严禁向 GitHub 提交任何 `.mcstructure`、`.mcworld`、`.schem`、`.litematic`、渲染预览图、未脱敏的 `manifest.csv` 或模型权重（均已通过 `.gitignore` 隔离）。
3. **借鉴外部 MIT 工具思路须保留声明**：如后续参考外部 MIT 项目的方块朝向旋转表或辅助工具思路，必须在对应文件及 `THIRD_PARTY.md` 中保留原作者版权声明与 MIT 许可证文本。
4. **严禁混入传染性协议内容**：严禁拷贝、翻译或移植任何 AGPL-3.0 项目（如 `ouranix`）的代码或 Skill 文本。
5. **数据集分层隔离**：仅明确标注为 `CC0` / `MIT` / `自建原创` / `已获授权` 且 `trainable=true` 的样本可以进入训练与公开资产包；仅作研究参考的社区素材必须与训练集物理隔离。
