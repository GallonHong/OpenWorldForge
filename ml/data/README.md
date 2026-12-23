# ML 数据集与模块化部件资产规范

本目录定义 OpenWorldForge 早期 3D 建筑数据的采集、清洗、分桶、标注与验收标准，遵循 **「一份数据、两种用途」** 原则：

- **短期直接可用**：清洗并标注好的 `.mcstructure` 可直接支撑 OpenWorldForge 模块化部件库、蓝图库与 Style Pack 设计；
- **中长期直接训练**：直接用于训练 [`ml/part-gen`](../part-gen/README.md) 语义槽 3D 小部件模型并充实 OpenWorldForge 模块化部件库。

---

## 一、给同学的完整执行手册

可直接把下面这份文档转发给负责数据准备的同学：

- [`prompts/classmate-data-pipeline.md`](./prompts/classmate-data-pipeline.md)

配套模板（请复制到**本地数据目录**使用，不要把填好的台账提交到 Git）：

- 版权与来源台账模板：[`templates/manifest.template.csv`](./templates/manifest.template.csv)
- 结构化标注 JSON Schema：[`templates/annotation.schema.json`](./templates/annotation.schema.json)

---

## 二、尺寸分桶标准

所有样本完成 Tight Crop（剔除四周 `minecraft:air` 与 `minecraft:structure_void`）后，按最大边长 `max(W, H, D)` 分桶：

| 分桶目录 | 尺寸条件 | 典型内容 | 用途优先级 |
| --- | --- | --- | --- |
| `parts/` | `max(W, H, D) <= 16` | 墙段、窗户、门廊、屋顶段、老虎窗、楼梯、路灯、阶梯农田、小凉亭 | **最高**：直接训练单阶段小部件模型 |
| `small_buildings/` | `17 <= max(W, H, D) <= 32` | 独立小屋、岗楼、小商店、桥头堡 | **高**：基线验证与部件库扩展 |
| `large_buildings/` | `max(W, H, D) > 32` | 完整大建筑、庄园、塔群、大型城堡 | **拆解母体**：不直接喂给基础小部件模型，优先从中切分高复用 `parts/` |

---

## 三、清洗与标注核心标准

1. **版权台账先行**：每入库一个文件都必须在本地 `manifest.csv` 中登记 `source_name`、`source_url`、`license`、`trainable`。
2. **脏方块过滤**：剔除或标记 `command_block`、`barrier`、`structure_block`、红石测试电路及大块多余纯草皮/泥土底座。
3. **内容哈希去重**：基于非空气体素计算 `SHA-256`，自动剔除完全重复样本。
4. **统一正面朝向**：有明确正立面的部件/建筑尽量统一旋转为**正面朝 `+Z`**，并在台账中记录 `front_axis`。
5. **视觉 + 统计双驱动标注**：禁止只看方块名盲猜；每个样本先导出 `stats/<id>.json`（尺寸、非空气数、填充率、Top-12 方块）与 `1024×1024` 四视图 `renders/<id>.png`（正视 / 右视 / 俯视 / 等轴测），再交给 GPT 按 [`annotation.schema.json`](./templates/annotation.schema.json) 输出结构化 JSON。

---

## 四、两阶段验收门槛

为避免早期格式偏差造成大批量返工，必须执行两阶段验收：

1. **第一阶段（试跑抽检）**：先交付 **30 个 `parts/` + 20 个 `small_buildings/`** 全套产出，重点核验：
   - Tight Crop 是否误伤屋檐、灯笼、活板门、花盆等外挑细节；
   - 四视图是否能清楚分辨材质、屋顶形态与正立面方向；
   - 抽查 10 条 `caption_en_detailed`，确认无幻觉捏造；
   - 核对 `manifest.csv` 版权与 `trainable` 字段准确无误。
2. **第二阶段（第一批正式目标）**：通过试跑后扩量到 **300–500 个高质量 `parts/` + 100–200 个 `small_buildings/`**。
