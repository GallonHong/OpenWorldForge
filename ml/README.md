# OpenWorldForge · ML 与模块化部件生成实验区

本目录是 OpenWorldForge 的**独立 Python / 数据实验工作区**，围绕 OpenWorldForge 的模块化建筑与 **Style Pack** 体系，直接训练 **「共享 Dense 3D 底座 + 硬路由 Role-LoRA 专家」** 的轻量级 `≤16³` 语义槽小部件生成模型（`part-gen`）。

> **独立边界说明**：`ml/` 不修改主工程的 `apps/`、`packages/`、`crates/`、依赖锁文件或 CI 流水线。

---

## 一、四层协作铁三角与主线架构

本项目的核心原则是**各干最擅长的事**——不拿 3D 模型取代 LLM，也不额外训练神经网络去做零容错的建筑拼装：

```text
1. 外层 LLM（如 DeepSeek / GPT）或用户   ── 总建筑师：听懂需求、规划体块（Massing）与风格搭配
          ↓
2. 统一训练与交换格式 owf-part-v1（规范 palette + 稀疏 blocks 体素真值 + text）
   通吃 .mcstructure / .schem / .litematic / .nbt，不使用渲染缓存 pages[].quads
          ↓
3. ml/part-gen/（共享 Dense 底座 + 硬路由 Role-LoRA） ── 3D 雕刻师：0.5 秒捏高细节 ≤16³ 语义部件
   ├── 通用 Dense 3D 底座（20M–50M，学通用 3D 建筑语法与朝向）
   └── 5 个硬路由 Role-LoRA 专家（单专家 2–5 MB）：
       wall_expert / window_expert / doorway_expert / roof_expert / prop_expert
          ↓
4. 确定性拼装算法（Shape Grammar + coreBounds / overhang / sockets） ── 施工队：100% 精准对齐、0 穿模
          ↓
5. 确定性 Style Pack 换肤 + 后处理软装 + 物理门禁 ── 质检员：统一配色、接缝修补、拦截悬空堵门
```

这样设计的核心收益：

- **小数据友好**：通用底座先吃全部数据学会 3D 常识，单个 Role-LoRA 专家只需 **50–100 个 4–5 分精品**就能雕出极细局部结构，避免传统动态路由 MoE 饿死专家或路由塌缩；
- **算力与迭代可控**：单专家仅 2–5 MB，在 Apple Silicon（M5 Max 128GB MPS）上新增/重训单个专家只需几分钟，且完全不破坏其他类别效果；
- **100% 贴合产品**：组装全靠确定性算法保证严丝合缝，材质着色交给 Style Pack 一键换肤，省掉独立 Painter 模型与组装网络。

---

## 二、目录结构

```text
ml/
├── .gitignore                            # 忽略本地数据集、预览图、权重与 Python 缓存
├── README.md                             # 本文件：路线说明与合规红线
├── data/
│   ├── README.md                         # 数据规范、Hero Parts 配比、Role-LoRA 映射与验收门槛
│   ├── prompts/
│   │   └── classmate-data-pipeline.md    # 可直接转发给同学的采集/清洗/标注完整指南与 GPT 提示词
│   └── templates/
│       ├── manifest.template.csv         # 版权与来源台账模板
│       ├── annotation.schema.json        # GPT 视觉标注 JSON Schema（Draft 2020-12）
│       ├── owf-part.schema.json          # 统一训练样本格式 owf-part-v1 JSON Schema
│       └── owf-part.example.json         # owf-part-v1 示例样本（5×5×3 生存风窗户）
└── part-gen/
    └── README.md                         # 共享 Dense 底座 + 硬路由 Role-LoRA 设计、细节策略与拼装契约
```

---

## 三、版权与合规红线（必须严格执行）

1. **保持纯粹 MIT 开源**：OpenWorldForge 主仓库与可分发资产包严格维持 MIT 兼容许可。
2. **禁止提交原始素材与模型产物**：严禁向 GitHub 提交任何 `.mcstructure`、`.mcworld`、`.schem`、`.litematic`、渲染预览图、未脱敏的 `manifest.csv` 或模型权重（均已通过 `.gitignore` 隔离）。
3. **借鉴外部 MIT 工具思路须保留声明**：如后续参考外部 MIT 项目的方块朝向旋转表或辅助工具思路，必须在对应文件及 `THIRD_PARTY.md` 中保留原作者版权声明与 MIT 许可证文本。
4. **严禁混入传染性协议内容**：严禁拷贝、翻译或移植任何 AGPL-3.0 项目（如 `ouranix`）的代码或 Skill 文本。
5. **数据集分层隔离**：仅明确标注为 `CC0` / `MIT` / `自建原创` / `已获授权` 且 `trainable=true` 的样本可以进入训练与公开资产包；仅作研究参考的社区素材必须与训练集物理隔离。
