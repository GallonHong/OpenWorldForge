# OpenWorldForge · 建筑生成与程序化分栋实验

**两条线并行。** [OWF 生产工具](../docs/prd/014-building-extraction.md)先用规则、点选和人工复核提取整栋建筑。ForgeDetail 可用已有授权建筑和未分栋的地图窗口做恢复、白模精雕与生成实验。无须等到收齐 5,000 栋或训练完识别模型。

ForgeSegment 等合成归属和真实纠错可回放后再训练，优先解决相邻区域是否属于同一栋的问题。ForgeWorld 仅保留为共享表示研究。下文为方案，尚未交付模型、训练脚本或采集入口。

## 阅读入口

| 文件 | 解决的问题 |
| --- | --- |
| [实验路线](./EXPERIMENTS.md) | 两条线的先后顺序、建造训练与对照、何时考虑共享编码器 |
| [分栋与纠错](./SEGMENTATION.md) | 真实金标、合成归属、程序银标与独立地图评测 |
| [模型原型](./part-gen/README.md) | 训练窗口、全局上下文、规模与验证顺序 |
| [采集策略](./DATA_COLLECTION_POLICY.md) | 收什么、收多少、如何处理高塔与近重复 |
| [数据格式](./data/README.md) | 三个存储桶、尺寸边界、授权与样例 |
| [历史批次手册](./data/prompts/classmate-data-pipeline.md) | 已有四视图与标注批次的复查参考 |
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
├── SEGMENTATION.md                       # 可选边界模型与人工纠错实验
├── DATA_COLLECTION_POLICY.md             # 整栋建筑与小型设施采集策略
├── data/
│   ├── README.md                         # owf-part-v1 格式说明、分流与质量规则
│   ├── prompts/
│   │   └── classmate-data-pipeline.md    # 旧批次处理记录与可选标注参考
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
2. **禁止提交原始素材与模型产物。** 地图、蓝图、渲染图、纠错事件、非公开来源台账和模型权重保留在本地。优先放到仓库外，不能假定任意位置都已被 `.gitignore` 覆盖。
3. **按用途保留授权。** 正式训练沿用 `trainable=true` 和对应证据。原件、标注、对外服务处理和公开分发分别按[采集策略](./DATA_COLLECTION_POLICY.md)核对。
4. **复用 MIT 代码须保留声明**；**严禁混入 AGPL-3.0 代码或 Skill 文本**。
