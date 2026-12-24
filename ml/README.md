# OpenWorldForge · ML 与模块化建筑生成实验区

本目录是 OpenWorldForge 的**独立 Python / 数据实验工作区**，采用 **「确定性套件拼装主干 + 外挂件生成优先 + 整栋建筑采集简化 + 受控精雕对照实验」** 的务实路线。

> **独立边界说明**：`ml/` 不修改主工程的 `apps/`、`packages/`、`crates/`、依赖锁文件或 CI 流水线。

---

## 一、核心文档索引（建议按顺序阅读）

| 文档 | 内容 |
| --- | --- |
| **[`MODULAR_KIT_SPEC.md`](./MODULAR_KIT_SPEC.md)** | 模块化套件规范（每风格 15–30 件：多宽度开间 `3/4/5` + 填充段、`1:1`/`1:2` 屋顶、**外挂件层**、英雄件、手搭 `4–6` 构件槽位与拼装后校验） |
| **[`EXPERIMENTS.md`](./EXPERIMENTS.md)** | 模型实验路线与淘汰门槛：**实验 1 主力**（`5M–20M` 起步，`≤16³` 外挂件/小部件生成）、**实验 2 受控次选**（受限外立面薄壳精雕，赢不了程序化美化就砍掉） |
| **[`DATA_COLLECTION_POLICY.md`](./DATA_COLLECTION_POLICY.md)** | 数据采集策略：**只收整栋多风格建筑**（取消人工拆部件要求），自动三用（统计风格包 / 半自动挑精品外挂件与英雄件 / 训练数据），并保留 `trainable=true` 授权核对 |
| **[`data/README.md`](./data/README.md)** | 统一格式 **`owf-part-v1`**（规范 `palette + blocks + text`，绝不用渲染 `quads`）、清洗分流规则与验收标准 |
| **[`part-gen/README.md`](./part-gen/README.md)** | `ml/part-gen/` 最小代码模块、条件设计、渐进里程碑与与套件拼装的边界 |

---

## 二、整体架构总览

```text
1. 确定性套件与拼装主干（MODULAR_KIT_SPEC.md）
   每风格按规格精制 15–30 件（多宽度开间 + 填充段 + 1:1/1:2 屋顶 + 英雄件）
   + 玩家手搭 4–6 构件槽位 + 拼装后门/楼梯/净空与方块连接校验
          ↓
2. 外挂件层（立面多样性的主要来源）
   雨棚 / 花箱 / 百叶 / 小阳台 / 老虎窗 / 烟囱 / 招牌 / 挂灯 / 藤蔓
   ├── 来源 A：按规格精制 & 从整栋建筑半自动筛选精品
   └── 来源 B：ml/part-gen/ 实验 1（≤16³，5M–20M 起步条件生成，验证值得再扩容）
          ↓
3. 确定性 Style Pack 换肤（含屋面/屋檐/山墙三槽 + P1-12 生存材料清单）
          ↓
4. 受控次选实验（EXPERIMENTS.md · 实验 2）
   仅改外立面外侧一层薄壳 + 门窗/通道掩码锁死 + 语义标签输入
   （与纯程序化美化规则对比，赢不了不进主线）
```

---

## 三、目录结构

```text
ml/
├── .gitignore                            # 忽略本地数据集、预览图、权重与 Python 缓存
├── README.md                             # 本文件：总览与索引
├── MODULAR_KIT_SPEC.md                   # 模块化套件与确定性拼装规范 v1
├── EXPERIMENTS.md                        # ML 实验路线、边界与淘汰门槛
├── DATA_COLLECTION_POLICY.md             # 整栋建筑采集、三用复用与授权核对策略
├── data/
│   ├── README.md                         # owf-part-v1 格式说明、分流与质量规则
│   ├── prompts/
│   │   └── classmate-data-pipeline.md    # 数据准备执行手册与 GPT 提示词
│   └── templates/
│       ├── manifest.template.csv         # 本地版权与来源台账模板
│       ├── annotation.schema.json        # GPT 视觉标注 JSON Schema（Draft 2020-12）
│       ├── owf-part.schema.json          # 统一训练样本格式 owf-part-v1 Schema
│       └── owf-part.example.json         # owf-part-v1 示例样本
└── part-gen/
    └── README.md                         # 外挂件/小部件生成模型设计（实验 1 为主）
```

---

## 四、版权与合规红线

1. **保持纯粹 MIT 开源**：OpenWorldForge 主仓库与可分发资产包严格维持 MIT 兼容许可。
2. **禁止提交原始素材与模型产物**：严禁向 GitHub 提交任何 `.mcstructure`、`.mcworld`、`.schem`、`.litematic`、`.nbt`、渲染预览图、未脱敏的 `manifest.csv` 或模型权重（均已通过 `.gitignore` 隔离）。
3. **授权核对不可省略**：正式入训或分发前须核对每条样本的 `trainable=true` 状态（见 [`DATA_COLLECTION_POLICY.md`](./DATA_COLLECTION_POLICY.md)）。
4. **复用 MIT 代码须保留声明**；**严禁混入 AGPL-3.0 代码或 Skill 文本**。
