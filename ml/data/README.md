# ML 数据集与模块化部件资产规范

本目录定义 OpenWorldForge 早期 3D 建筑数据的采集、清洗、分桶、标注与验收标准，遵循 **「一份数据、两种用途」** 原则：

- **短期直接可用**：清洗并标注好的 `.mcstructure`（及其他常见 MC 建筑格式经统一转换后的体素结构）可直接支撑 OpenWorldForge 模块化部件库、蓝图库与 Style Pack 设计；
- **中长期直接训练**：直接用于训练 [`ml/part-gen`](../part-gen/README.md) 的**共享 Dense 3D 底座 + 5 个硬路由 Role-LoRA 专家**。

> **多格式说明**：除基岩版 `.mcstructure` 外，其他常见 Minecraft 建筑格式（如 `.schem` / `.litematic` / Java `.nbt` 等）均可复用项目现有解码与映射能力（如 `packages/client/src/blueprints.ts`、`crates/session/src/editing/asset.rs`），统一转换为 **`owf-part-v1`（规范化 `palette + blocks` 体素真值 + `text`）**，再进入同一套训练与拼装管线。

---

## 一、统一训练与交换格式：`owf-part-v1`

项目统一采用 **`owf-part-v1`** 作为所有建筑部件/小建筑的训练与交换格式（单文件 `<id>.owfpart.json` 或按行打包进 `dataset.jsonl`）：

- Schema 定义：[`templates/owf-part.schema.json`](./templates/owf-part.schema.json)
- 真实示例：[`templates/owf-part.example.json`](./templates/owf-part.example.json)

### 为什么选「项目统一体素真值 + `text`」

1. **彻底消除基岩/Java 方块名分裂**：所有源格式先归一化为标准 `palette`（`minecraft:<id>` + `properties`，索引 `0` 固定为 `minecraft:air`）与稀疏非空气 `blocks`（`[x, y, z, palette_idx]`），训练代码永远只读 1 种格式；
2. **复用现有变换与拼装链路**：结构与 `blueprints.ts` 的 `Delta` 天然同构，直接复用已验证的 90°/180°/270° 旋转镜像朝向联动；生成的部件零成本回流编辑器；
3. **切记不要用渲染用的 `pages[].quads`**：[`contracts/voxel.schema.json`](../../contracts/voxel.schema.json) 中的 `quads` 是给 Three.js 渲染用的表面面片缓存（已剔除内部被遮挡方块），**不能用于训练**；训练必须使用完整的 `palette` + 稀疏 `blocks` 体素真值。

### 两步生成流水线

```text
原始 MC 文件（.mcstructure / .schem / .litematic / .nbt）
    ↓（统一解码、归一化 BlockState、Tight Crop、去重、导出四视图与 stats）
统一体素骨架 owf-part-v1 + stats/<id>.json + renders/<id>.png
    ↓（GPT 看四视图 + stats 输出符合 annotation.schema.json 的标注 JSON）
合并写入 text / part_role / expert / quality_score / issues → 完整 owf-part-v1 / dataset.jsonl
```

---

## 二、给同学的完整执行手册与模板

- 完整执行手册：[`prompts/classmate-data-pipeline.md`](./prompts/classmate-data-pipeline.md)
- 版权与来源台账模板：[`templates/manifest.template.csv`](./templates/manifest.template.csv)
- GPT 视觉标注 JSON Schema：[`templates/annotation.schema.json`](./templates/annotation.schema.json)
- 统一训练格式 Schema 与示例：[`templates/owf-part.schema.json`](./templates/owf-part.schema.json) / [`templates/owf-part.example.json`](./templates/owf-part.example.json)

---

## 三、尺寸分桶标准

所有样本完成 Tight Crop（剔除四周 `minecraft:air` 与 `minecraft:structure_void`）后，按最大边长 `max(W, H, D)` 分桶：

| 分桶目录 | 尺寸条件 | 典型内容 | 用途优先级 |
| --- | --- | --- | --- |
| `parts/` | `max(W, H, D) <= 16` | 墙段、转角柱、窗户、阳台、门廊、外楼梯、老虎窗/屋顶、烟囱、路灯、摊位、水井、小凉亭、迷你温室 | **最高**：直接训练共享底座与 5 个 Role-LoRA 专家 |
| `small_buildings/` | `17 <= max(W, H, D) <= 32` | 独立小屋、岗楼、小商店、桥头堡 | **高（务必保留精品）**：除了拆解小部件，**4–5 分精品整栋建筑转成 `owf-part-v1` 后须保留**——训练程序会自动在其外立面随机裁剪 `16³` 表皮窗口，用于训练 **GLB 粗白模 → MC 满细节精雕** |
| `large_buildings/` | `max(W, H, D) > 32` | 完整大建筑、庄园、塔群、大型城堡 | **拆解母体 + 表皮矿山（务必保留精品）**：不直接整栋喂入小部件模型；既可人工拆出高复用 `parts/`，也可由训练程序自动随机裁剪 `16³` 外表皮窗口（含墙+窗+屋檐+转角上下文），支撑 GLB 精雕与 `Style-LoRA` |

> **「一鱼三吃」总结**：`parts/` 训独立部件生成与 5 个 Role-LoRA；保留的 4–5 分 `small_buildings/` + `large_buildings/` 经自动表皮切片 + 在线退化后训 **GLB 粗白模精雕**；按风格分组的精品样本（单风格 80–150 个）可额外训 3 MB 的 **Style-LoRA**（如哥特/中式/现代）。

---

## 四、Hero Parts 采集优先级与黄金配比

核心原则：**模型只学「审美密度高、规则写不死」的视觉锚点（Hero Parts）；高度重复、可任意拉伸的规则几何交给确定性程序生成。**

| 优先级 | 类别（`part_role`） | 占比目标 | 首批建议数量（300–500 总量） | 为什么优先收 |
| --- | --- | --- | --- | --- |
| **第一梯队：建筑立面核心** | `window` / `balcony` | ~55%（合计） | 50–80 | 体积小、造型变化丰富、最显建筑档次 |
| | `doorway` / `stair` | | 40–60 | 建筑视觉中心（门檐、藤蔓拱门、带栏杆外置楼梯） |
| | `roof` / `chimney` / `tower` | | 50–80 | 重点收**老虎窗、山墙雕花、露台檐口、烟囱、尖塔顶** |
| | `wall` / `corner` | | 40–60 | 宽 `3` 或 `5` 格带 `1` 格边界柱的装饰墙段与双列转角柱 |
| **第二梯队：聚落生活微件** | `lamp` | ~35%（合计） | 40–60 | L 型悬挂路灯、矮灯柱、挂灯拱架、篝火台 |
| | `stall` | | 40–60 | 集市小摊、货箱/木桶堆、告示牌、长椅、木推车、小棚屋 |
| | `well` / `gazebo` / `bridge` | | 30–50 | 水井、小凉亭、花园拱门、栈桥单段/桥头柱、小喷泉 |
| **第三梯队：生存功能微件** | `farm` | ~10% | 20–40 | 迷你温室、小型立体种植格、精致锻造/附魔小棚 |

### 1. 「宁少勿散」铁律

首批 **300–500 个 `parts/`** 中，**宁可做精 8–10 个高频类别（每类 40–50 个）**，也不要摊大饼搞 30 个类别、每类只有 8 个。类别越聚焦，底座和每个 Role-LoRA 专家越容易学出高细节。

### 2. 不需要喂给模型的排除清单（交给确定性规则）

以下内容用 OpenWorldForge 程序化规则可做到 100% 精准、任意拉伸且零耗时，**不要浪费人工切片和模型容量**：

- 大面积纯平地板、纯直空白墙面、大面积纯直屋顶斜坡；
- 长直碎石渐变道路、大面积标准阶梯农田网格；
- 纯随机草花散布、大片纯草皮/泥土底座、水岸地形护坡。

---

## 五、`part_role` → Role-LoRA 专家映射表

共享 Dense 3D 底座吃**全部合规 `parts/`** 学习通用 3D 建筑语法；在此基础上，5 个硬路由 Role-LoRA 专家各自只吃对应 `part_role` 的 **`quality_score >= 4`（4–5 分精品）** 进行专项微调：

| Role-LoRA 专家 | 负责的 `part_role` | 典型专项微结构 | 建议最低精品数 |
| --- | --- | --- | --- |
| **`wall_expert`** | `wall`, `corner` | 双列凹凸柱、柱脚活板门包边、廊道立面、壁挂灯位 | 50–80 |
| **`window_expert`** | `window`, `balcony` | 拱窗、倒置楼梯窗眉、窗台花箱、百叶活板门、凸出小阳台 | 50–100 |
| **`doorway_expert`** | `doorway`, `stair` | 挑檐门廊、门柱吊灯、带栏杆外置楼梯、藤蔓树叶拱门 | 50–80 |
| **`roof_expert`** | `roof`, `chimney`, `tower` | 横向/尖顶老虎窗、山墙雕花、平顶露台围栏压顶、烟囱、小尖塔 | 50–100 |
| **`prop_expert`** | `lamp`, `stall`, `well`, `gazebo`, `bridge`, `farm` | L 型悬挂路灯、集市小摊、木桶堆、水井、凉亭、桥段、迷你温室 | 50–100 |

> `house` 用于整栋 `small_buildings/` 标记，`other` 用于暂未归类的独立小件，均不直接单独开 Role-LoRA 专家。

---

## 六、清洗、景深切片与标注核心标准

1. **保留 3–5 格厚度景深（极重要）**：墙段、窗户、门廊切片必须同时包含**外挑装饰层**（柱子/活板门/花箱/阳台/吊灯）+ **墙窗主层** + **内退层**（室内窗台/暖光），**严禁**只切 1 格厚的“纸片墙”。
2. **脏方块过滤**：剔除或标记 `command_block`、`barrier`、`structure_block`、红石测试电路及大块多余纯草皮/泥土底座。
3. **内容哈希去重**：基于非空气体素计算 `SHA-256`，自动剔除完全重复样本。
4. **统一正面朝向**：有明确正立面的部件/建筑尽量统一旋转为**正面朝 `+Z`**，并在 `manifest.csv` 中记录 `front_axis`。
5. **视觉 + 统计双驱动标注**：每个样本先导出 `stats/<id>.json`（尺寸、非空气数、填充率、Top-12 方块）与 `1024×1024` 四视图 `renders/<id>.png`（正视 / 右视 / 俯视 / 等轴测），再交给 GPT 按 [`annotation.schema.json`](./templates/annotation.schema.json) 输出结构化 JSON。
6. **两档质量用途**：
   - `quality_score >= 3`：可用于通用底座早期管线测试；
   - **`quality_score` 为 `4–5` 分**：正式用于共享底座与 5 个 Role-LoRA 专家微调；
   - `< 3` 分：隔离到 `rejected/`，不混入训练集。

---

## 七、两阶段验收门槛

1. **第一阶段（试跑抽检）**：先交付 **30 个 `parts/` + 20 个 `small_buildings/`** 全套产出，重点核验：
   - Tight Crop 是否误伤屋檐、灯笼、活板门、花盆等外挑细节；
   - 切片是否保留了足够的 3–5 格凹凸景深；
   - 四视图是否能清楚分辨材质、屋顶形态与正立面方向；
   - 抽查 10 条 `caption_en_detailed`，确认无幻觉捏造。
2. **第二阶段（第一批正式目标）**：通过试跑后扩量到 **300–500 个高质量 `parts/` + 100–200 个 `small_buildings/`**。
