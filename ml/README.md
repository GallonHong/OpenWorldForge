# OpenWorldForge · ML 与模块化部件生成实验区

本目录是 OpenWorldForge 的**独立 Python / 数据实验工作区**，专门用于推进 **「两步走」的 3D 建筑部件生成路线**：先用 `MCVoxelAI` 做基线探针验证数据与 Apple Silicon（MPS）性能，再抽离可合法复用的工具思路，围绕 OpenWorldForge 的模块化建筑与 Style Pack 体系自研轻量级单阶段部件生成模型。

> **独立边界说明**：`ml/` 不修改主工程的 `apps/`、`packages/`、`crates/`、依赖锁文件或 CI 流水线。

---

## 一、两步走技术路线

| 阶段 | 目录 | 定位与目标 | 交付边界 |
| --- | --- | --- | --- |
| **第一阶段：基线探针** | [`baseline-mcvoxelai/`](./baseline-mcvoxelai/README.md) | 轻度适配 [MCVoxelAI](https://github.com/ChthollySeniorious1105/MCVoxelAI)（MIT），只用薄转换器导入清洗后的 `.mcstructure`，在 M5 Max（128GB MPS）上验证数据质量、训练速度与 MPS 算子兼容性 | **不**引入其 WebGL Studio、ArchDSL 或整套多阶段重管线 |
| **第二阶段：自研小部件模型** | [`part-gen/`](./part-gen/README.md) | 针对 `≤16³` 模块化部件自研极简单阶段模型（如 20M–50M 参数的**语义槽 3D MaskGIT / 轻量 Transformer**），输出「结构骨架 + 语义材质槽 + 朝向」 | 材质着色直接交给 OpenWorldForge 确定性的 **Style Pack 换肤引擎**，省去独立 Painter 模型 |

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
├── baseline-mcvoxelai/
│   └── README.md                         # 第一阶段：MCVoxelAI 基线验证计划与复用边界
└── part-gen/
    └── README.md                         # 第二阶段：自研语义槽 3D 部件生成模型设计草图
```

---

## 三、版权与合规红线（必须严格执行）

1. **保持纯粹 MIT 开源**：OpenWorldForge 主仓库与可分发资产包严格维持 MIT 兼容许可。
2. **禁止提交原始素材与模型产物**：严禁向 GitHub 提交任何 `.mcstructure`、`.mcworld`、`.schem`、`.litematic`、渲染预览图、未脱敏的 `manifest.csv` 或模型权重（均已通过 `.gitignore` 隔离）。
3. **复用 MIT 代码须保留声明**：第一阶段评估并借鉴 `MCVoxelAI`（MIT）中的工具代码或算法（如朝向同步旋转增强、方块语义归类）时，必须在对应文件及 `THIRD_PARTY.md` 中保留原作者版权声明与 MIT 许可证文本。
4. **严禁混入传染性协议内容**：严禁拷贝、翻译或移植任何 AGPL-3.0 项目（如 `ouranix`）的代码或 Skill 文本。
5. **数据集分层隔离**：仅明确标注为 `CC0` / `MIT` / `自建原创` / `已获授权` 且 `trainable=true` 的样本可以进入训练与公开资产包；仅作研究参考的社区素材必须与训练集物理隔离。
