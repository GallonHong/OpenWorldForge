# ML 数据集规范（`owf-part-v1` 与整栋建筑采集）

本目录定义 OpenWorldForge 建筑数据的统一格式 **`owf-part-v1`**、清洗分流规则与质量标准。完整采集与授权策略见 **[`../DATA_COLLECTION_POLICY.md`](../DATA_COLLECTION_POLICY.md)**，模型实验边界见 **[`../EXPERIMENTS.md`](../EXPERIMENTS.md)**。

> 当前流程见 [PRD 014](../../docs/prd/014-building-extraction.md)。先用整栋和已授权地图，不强制拆件或逐栋标注后才能训练。小设施单独统计。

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

### 地图窗口和分栋旁文件

- **整栋**仍按 v1 与 [Schema](templates/owf-part.schema.json)核验，尺寸、状态、非空气和必填元数据缺失时标记待复核。v1 的 `source_format` 没有地图目录或 `mcworld` 枚举。只在确实产生受支持的中间资产时记录对应格式，并在旁文件保留最初地图来源，不能伪造格式或标签。
- **地图窗口**走本地派生索引，保存来源组、快照、维度、XYZ 原点、尺寸、已知范围、状态与任务掩码。窗口可用于局部恢复，不能冒充完整建筑，也无须捏造风格、用途或自然语言描述。
- **实例与纠错**另存[区域、共享关系、操作和确认记录](../SEGMENTATION.md)，按稳定样本 ID 与版本关联。真实金标、程序银标和合成归属可按确认区域并存。旁文件留在仓库外或本地已忽略的 `ml/data/raw/` 下，输出清单只引用获准版本。本文不增加 v1 字段。
- **入批检查**先按来源和近重复划分，再生成四视图、变换和窗口。检查未知、显式空气与不覆盖的差别，方向状态与掩码同变换，重复运行不能多计同一件。批次按任务记录排除原因与回读失败数。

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
2. **非破坏性清洗。** 在副本上裁去外围空气并保留覆盖信息。标记特殊方块、底座与孤立格，先看差异再剥离，改动另存掩码。按内容哈希和近重复关系分组。
3. **视觉与统计。** 完整资产可导出 `stats/<id>.json` 和四视图辅助人工复核，沿用[结构化标注格式](./templates/annotation.schema.json)。训练不依赖外部服务。历史外部标注单独追溯，未确认该用途时不作为训练、评分或筛选信号。
4. **质量分级。** 完整建造素材 4–5 分优先，3 分备选，更低分隔离。分栋困难样本按边界标注可靠性另评，不能因为建筑破旧就丢弃有价值的纠错。
5. **用途核对。** 参照[本地台账模板](./templates/manifest.template.csv)和[数据策略](../DATA_COLLECTION_POLICY.md)记录训练范围与公开分发范围。样例行禁止入训。

---

## 四、当前进度备忘（v1 批次）

- 已完成格式校验与视觉标注：**554 条**（`owf-batch-v1-geometry.zip` + `prompt-b-returns.zip` + `renders.zip`，0 漏标、0 语法错误），其中约 **234 栋整栋现代风建筑/高塔** 可用，其余素材按新规则复核分流；
- **待办**：
  1. 关联已有授权和来源分组，分别统计可用原件、可用标注与缺失项；
  2. 后续优先补齐现代风以外的整栋建筑风格（**中世纪 / 生存木屋、维多利亚 / 哥特、东亚 / 中式古建**）。

---

## 五、模板与手册入口

- 旧批次处理与可选标注参考：[历史手册](./prompts/classmate-data-pipeline.md)
- 本地版权与来源台账模板：[`templates/manifest.template.csv`](./templates/manifest.template.csv)
- GPT 视觉标注 JSON Schema：[`templates/annotation.schema.json`](./templates/annotation.schema.json)
- 统一训练格式 Schema 与示例：[`templates/owf-part.schema.json`](./templates/owf-part.schema.json) / [`templates/owf-part.example.json`](./templates/owf-part.example.json)
