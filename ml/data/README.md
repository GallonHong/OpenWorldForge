# ML 数据集规范（`owf-part-v1` 与整栋建筑采集）

本目录定义 OpenWorldForge 建筑数据的统一格式 **`owf-part-v1`**、清洗分流规则与质量标准。完整采集与授权策略见 **[`../DATA_COLLECTION_POLICY.md`](../DATA_COLLECTION_POLICY.md)**，模型实验边界见 **[`../EXPERIMENTS.md`](../EXPERIMENTS.md)**。

> 收集整栋建筑与完整小型设施，不强制拆件。采集目标见[数据策略](../DATA_COLLECTION_POLICY.md)。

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

## 二、尺寸和任务分流

沿用三个存储桶，按裁边后最长边 L 分配，Y 轴高度单独保留。细分档仅用于采样统计，不新增 bucket 枚举。

| L（格） | 统计档 | 存储桶 | 推荐用途 |
| --- | --- | --- | --- |
| 1–3 | XS | parts | 静态预制件 |
| 4–8 | S | parts | 推车、路灯 |
| 9–16 | M | parts | 摊位、凉亭、局部补全 |
| 17–32 | L | small_buildings | 小屋、精雕 |
| 33–64 | XL | large_buildings | 住宅、局部窗口 |
| 65–128 | XXL | large_buildings | 城堡、高楼 |
| 129–512 | Landmark | large_buildings | 地标全局特征和细节 |

采集不限高，但 v1 的 size 每轴为 1–512。513 格高塔保留本地源文件并标记待分区，不可截断后冒充整栋。分区需在本地索引记录父 ID、原尺寸、原点与分区范围，逐区重新裁边和分桶。未验证重组前不入训。切片不能冒充完整小建筑。

摊位用 `stall`，手推车、货运板车与马车用 `cart`，均可映射 `prop_expert`。旧标注的 `other` 需按图复核，旧版严格校验器须同步更新枚举。见[推车格式样例](./templates/cart.example.json)，仅用于契约测试，不计入训练。汽车、工程机械、纯树木和路口单独分流。

## 三、清洗与标注标准

1. **输入前先筛子包**：分别选择建筑和完整小设施目录，避免误把纯汽车包、纯树木包、家具包整包扫进来。
2. **自动清洗**：Tight Crop（剔除四周 `air` / `structure_void`）、过滤 `command_block` / `barrier` / `structure_block`、SHA-256 去重；记录并清理底层纯草皮/泥土底座与孤立 1 格浮空噪点。
3. **视觉 + 统计双驱动标注**：导出 `stats/<id>.json` 与 `1024×1024` 四视图 `renders/<id>.png`，由 GPT 按 [`templates/annotation.schema.json`](./templates/annotation.schema.json) 输出标注并合并成 `owf-part-v1` / `dataset.jsonl`。
4. **质量分级**：`4–5` 分用于正式训练与外挂件筛选；`3` 分仅作备选；`< 3` 分移入 `rejected/`。
5. **授权核对（`trainable=true`）**：进入正式训练或公开分发前，在本地使用 [`templates/manifest.template.csv`](./templates/manifest.template.csv) 核对每条样本的来源与授权状态。

---

## 四、当前进度备忘（v1 批次）

- 已完成格式校验与视觉标注：**554 条**（`owf-batch-v1-geometry.zip` + `prompt-b-returns.zip` + `renders.zip`，0 漏标、0 语法错误），其中约 **234 栋整栋现代风建筑/高塔** 可用，其余素材按新规则复核分流；
- **待办**：
  1. 在正式开训前完成该批次本地来源与 `trainable=true` 授权核对；
  2. 后续优先补齐现代风以外的整栋建筑风格（**中世纪 / 生存木屋、维多利亚 / 哥特、东亚 / 中式古建**）。

---

## 五、模板与手册入口

- 数据准备执行手册与 GPT 提示词：[`prompts/classmate-data-pipeline.md`](./prompts/classmate-data-pipeline.md)
- 本地版权与来源台账模板：[`templates/manifest.template.csv`](./templates/manifest.template.csv)
- GPT 视觉标注 JSON Schema：[`templates/annotation.schema.json`](./templates/annotation.schema.json)
- 统一训练格式 Schema 与示例：[`templates/owf-part.schema.json`](./templates/owf-part.schema.json) / [`templates/owf-part.example.json`](./templates/owf-part.example.json)
