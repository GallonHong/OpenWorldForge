# ML 数据集规范（`owf-part-v1` 与整栋建筑采集）

本目录定义 OpenWorldForge 建筑数据的统一格式 **`owf-part-v1`**、清洗分流规则与质量标准。完整采集与授权策略见 **[`../DATA_COLLECTION_POLICY.md`](../DATA_COLLECTION_POLICY.md)**，模型实验边界见 **[`../EXPERIMENTS.md`](../EXPERIMENTS.md)**。

> **核心调整**：不再要求人工逐块把网上建筑拆成拼装散件。**只收集多风格高质量整栋建筑**（支持 `.mcstructure` / `.schem` / `.litematic` / `.nbt`，统一转换为 `owf-part-v1`），自动用于三件事：① **统计风格包**、② **半自动挑精品外挂件与英雄件**、③ **训练数据**。

---

## 一、统一训练与交换格式：`owf-part-v1`

所有建筑、小建筑与外挂件均采用 **`owf-part-v1`**（单文件 `<id>.owfpart.json` 或按行打包进 `dataset.jsonl`）：

- Schema 定义：[`templates/owf-part.schema.json`](./templates/owf-part.schema.json)
- 真实示例：[`templates/owf-part.example.json`](./templates/owf-part.example.json)

关键约束：

1. **只存体素真值，严禁用渲染 `pages[].quads`**：规范 `palette`（`minecraft:<id>` + `properties`，索引 `0` 固定为 `minecraft:air`）+ 稀疏非空气 `blocks`（`[x, y, z, palette_idx]`）；
2. **统一所有 MC 格式**：基岩 `.mcstructure` 与 Java `.schem` / `.litematic` / `.nbt` 均归一化为同一套 `owf-part-v1`；
3. **保留最小元数据**：`style_tags`、`quality_score`（1–5）、`front_axis`、`part_role` / `expert`、`text`（`en_short` / `en_detailed` / `zh`）与 `issues`。

---

## 二、整栋建筑的三大自动用途与分流

| 类别 / 分桶 | 尺寸条件 | 处理方式与用途 |
| --- | --- | --- |
| **`small_buildings/`** | `17 <= max(W, H, D) <= 32` | **主力采集对象**：自动统计风格包 + 半自动提取精品外挂件/英雄件 + 训练/评测数据 |
| **`large_buildings/`** | `max(W, H, D) > 32` | **主力采集对象**：同上（重点提供多样屋檐、老虎窗、门廊、塔顶等外挂件/英雄件样本） |
| **`parts/`** | `max(W, H, D) <= 16` | **精品外挂件与小部件**：来自半自动提取、参数化合成或按规格制作；直接喂给 **实验 1** |
| **自动分流（不进建筑主力训练集）** | 车辆、工程机械、纯树木、路口、`<4` 格超小家具（床/垃圾桶/信箱） | 单独留作静态资产库（Asset Library）候选，避免污染建筑模型分布 |

---

## 三、清洗与标注标准

1. **输入前先筛子包**：只选建筑目录，避免误把纯汽车包、纯树木包、家具包整包扫进来。
2. **自动清洗**：Tight Crop（剔除四周 `air` / `structure_void`）、过滤 `command_block` / `barrier` / `structure_block`、SHA-256 去重；记录并清理底层纯草皮/泥土底座与孤立 1 格浮空噪点。
3. **视觉 + 统计双驱动标注**：导出 `stats/<id>.json` 与 `1024×1024` 四视图 `renders/<id>.png`，由 GPT 按 [`templates/annotation.schema.json`](./templates/annotation.schema.json) 输出标注并合并成 `owf-part-v1` / `dataset.jsonl`。
4. **质量分级**：`4–5` 分用于正式训练与外挂件筛选；`3` 分仅作备选；`< 3` 分移入 `rejected/`。
5. **授权核对（`trainable=true`）**：进入正式训练或公开分发前，在本地使用 [`templates/manifest.template.csv`](./templates/manifest.template.csv) 核对每条样本的来源与授权状态。

---

## 四、当前进度备忘（v1 批次）

- 已完成格式校验与视觉标注：**554 条**（`owf-batch-v1-geometry.zip` + `prompt-b-returns.zip` + `renders.zip`，0 漏标、0 语法错误），其中约 **234 栋整栋现代风建筑/高塔** 可用，另有车辆/树木/家具/路口需分流；
- **待办**：
  1. 在正式开训前完成该批次本地来源与 `trainable=true` 授权核对；
  2. 后续优先补齐现代风以外的整栋建筑风格（**中世纪 / 生存木屋、维多利亚 / 哥特、东亚 / 中式古建**）。

---

## 五、模板与手册入口

- 数据准备执行手册与 GPT 提示词：[`prompts/classmate-data-pipeline.md`](./prompts/classmate-data-pipeline.md)
- 本地版权与来源台账模板：[`templates/manifest.template.csv`](./templates/manifest.template.csv)
- GPT 视觉标注 JSON Schema：[`templates/annotation.schema.json`](./templates/annotation.schema.json)
- 统一训练格式 Schema 与示例：[`templates/owf-part.schema.json`](./templates/owf-part.schema.json) / [`templates/owf-part.example.json`](./templates/owf-part.example.json)
