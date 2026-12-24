# OpenWorldForge · ForgeDetail 建筑与场景细节实验

产品目标是让玩家框选简易建筑、选择风格、预览外观并保留室内设施。首轮用摊位和小推车验证完整生成，用真实火柴盒验证精雕。外部 GLB 翻译另设测试。以下是实验计划，尚未交付模型或编辑器入口。

## 阅读入口

| 文件 | 解决的问题 |
| --- | --- |
| [实验路线](./EXPERIMENTS.md) | 完整生成、精雕、补全如何分工，如何与程序规则盲测 |
| [模型原型](./part-gen/README.md) | 训练窗口、全局上下文、规模与验证顺序 |
| [采集策略](./DATA_COLLECTION_POLICY.md) | 收什么、收多少、如何处理高塔与近重复 |
| [数据格式](./data/README.md) | 三个存储桶、尺寸边界、授权与样例 |
| [执行手册](./data/prompts/classmate-data-pipeline.md) | 清洗、四视图标注与抽检 |
| [模块化套件](./MODULAR_KIT_SPEC.md) | 玩家手搭与参数化骨架、接点、材质槽及拼装校验 |

## 工程边界

确定性引擎处理地基、楼层、屋顶、开间与通行。模型提出局部或小型独立候选，Style Pack 映射材质，Rust 会话负责检查与提交。保留无模型工作流。实验仅在 `ml/` 内开展，不变更主工程依赖或排期。

## 目录结构

```text
ml/
├── .gitignore                            # 忽略本地数据集、预览图、权重与 Python 缓存
├── README.md                             # 本文件：总览与索引
├── MODULAR_KIT_SPEC.md                   # 模块化套件与确定性拼装规范 v1
├── EXPERIMENTS.md                        # ML 实验路线、边界与淘汰门槛
├── DATA_COLLECTION_POLICY.md             # 整栋建筑与小型设施采集策略
├── data/
│   ├── README.md                         # owf-part-v1 格式说明、分流与质量规则
│   ├── prompts/
│   │   └── classmate-data-pipeline.md    # 数据准备执行手册与 GPT 提示词
│   └── templates/
│       ├── manifest.template.csv         # 本地版权与来源台账模板
│       ├── annotation.schema.json        # GPT 视觉标注 JSON Schema（Draft 2020-12）
│       ├── owf-part.schema.json          # 统一训练样本格式 owf-part-v1 Schema
│       ├── cart.example.json             # 推车契约样例
│       └── owf-part.example.json         # owf-part-v1 示例样本
└── part-gen/
    └── README.md                         # 共享模型与训练窗口设计
```

---

## 版权与合规红线

1. **保持纯粹 MIT 开源**：OpenWorldForge 主仓库与可分发资产包严格维持 MIT 兼容许可。
2. **禁止提交原始素材与模型产物**：严禁向 GitHub 提交任何 `.mcstructure`、`.mcworld`、`.schem`、`.litematic`、`.nbt`、渲染预览图、未脱敏的 `manifest.csv` 或模型权重（均已通过 `.gitignore` 隔离）。
3. **授权核对不可省略**：正式入训或分发前须核对每条样本的 `trainable=true` 状态（见 [`DATA_COLLECTION_POLICY.md`](./DATA_COLLECTION_POLICY.md)）。
4. **复用 MIT 代码须保留声明**；**严禁混入 AGPL-3.0 代码或 Skill 文本**。
