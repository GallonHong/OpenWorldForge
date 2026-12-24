# 数据准备执行手册：`.mcstructure` 清洗、分桶与 GPT 标注

##PS：其他格式的mc建筑同理，可以直接转化为统一的OpenWorldForge的格式，不只局限于mcstructure

这份指南用于准备 **OpenWorldForge** 的首批 3D 建筑数据。遵循 **「一份数据、两种用途」** 目标：

1. **短期直接用**：直接充实 OpenWorldForge 模块化部件库与风格卡；
2. **中长期直接训练**：直接用于训练 OpenWorldForge 的 `≤16³` 语义槽 3D 小部件模型并同步充实模块化部件库。

---

## 核心分工原则（非常重要）

**不要把几百个 `.mcstructure` 直接拖进 GPT 聊天框让它盲猜！** 正确姿势是两层配合：

- **本地脚本干粗活**：将 `.mcstructure` / `.schem` / `.litematic` / `.nbt` 统一解码并转为 OpenWorldForge **`owf-part-v1` 格式**（规范化 `palette` + 稀疏非空气 `blocks` 体素真值，**不要**用渲染面片 `quads`），同时完成去空气裁边、过滤脏方块、哈希去重、按尺寸分桶、统计 Top-12 方块与导出四视图缩略图。
- **GPT 干脑力活**：先让 GPT 帮你写出上面的脚本；再用 GPT 的**视觉能力**同时看「四视图拼图 + `stats.json` 方块统计」，批量生成结构化 JSON 标注，并合并写入每条样本的 `text` / `part_role` / `expert` / `quality_score` 字段。

---



## 第 1 步：用 GPT 编写本地 Python 清洗与四视图导出脚本

把下面这段 **Prompt A** 完整复制给 GPT（Plus / Pro / Codex），让它生成 `prepare_mcstructure.py`：

### Prompt A（可直接复制给 GPT）

```text
你是一名 Python 3D 体素数据工程师。我有一批 Minecraft 建筑文件（主要为基岩版 .mcstructure，也可能包含 .schem / .litematic / .nbt），准备统一转换为 OpenWorldForge 的训练格式 `owf-part-v1`（规范化 palette + 稀疏 blocks 体素真值 + text）。

请帮我写一个本地可运行的 Python 脚本 `prepare_owf_parts.py`，要求：
1. 读取输入目录下的 .mcstructure 文件（Bedrock 小端 NBT 格式，支持读取 structure.block_indices 与 palette.default.block_palette；如有双层/含水层索引请取主方块层并保留安全兜底），并预留适配器以便接入 .schem / .litematic / .nbt。
2. 自动剔除四周多余的 minecraft:air 和 minecraft:structure_void（Tight Crop），并过滤或记录剔除 command_block、barrier、structure_block。
3. 计算每个裁剪后结构的非空气体素哈希值（SHA-256）用于去重；完全重复的文件跳过并在日志中记录。
4. 按裁剪后的最大边长 max(W, H, D) 自动分桶导出到输出目录：
   - parts/ (最大边 <= 16)
   - small_buildings/ (17 <= 最大边 <= 32)
   - large_buildings/ (最大边 > 32)
5. 为每个结构导出统一的 `owf-part-v1` 骨架 JSON（<id>.owfpart.json，严格对齐仓库 ml/data/templates/owf-part.schema.json，不使用渲染表面 quads）：
   - 包含 schema: "owf-part-v1"、id、source_format、bucket、front_axis（默认 "unknown" 或 "+Z"）、size [W, H, D]、sha256；
   - palette：规范化方块调色板 [{ "id": "minecraft:...", "properties": {...} }]，索引 0 固定为 minecraft:air；
   - blocks：稀疏非空气体素真值列表 [[x, y, z, palette_index], ...]；
   - 标注字段（part_role / expert / style_tags / roof_type / front_facing_visible / quality_score / issues / text）先填默认值或留待步骤 3 合并写入。
6. 同时导出两份配套辅助文件用于 GPT 视觉标注：
   - stats/<id>.json：包含 id、source_format、bucket、size [W, H, D]、non_air_blocks、fill_ratio、sha256、top_blocks（占比 Top-12 的核心方块名及数量）、detected_features（是否包含光源、玻璃、楼梯/半砖屋顶、水、农作物）。
   - renders/<id>.png：将正视图（+Z 看向 -Z）、右视图、俯视图和等轴测 3D 体素视角拼成一张 1024x1024 的四视图缩略图；为常见 Minecraft 方块配置合理的近似 RGB 颜色，用纯白或浅灰背景确保轮廓和屋檐清晰可辨。

请给出：
1. 完整可运行的 `prepare_owf_parts.py` 代码；
2. 依赖安装命令（如 amulet-nbt 或 nbtlib、numpy、pillow、matplotlib）；
3. 一条可以直接复制执行的运行示例命令。
```

---

## 第 2 步：部件拆解规范与采集配比（Hero Parts 优先）

`parts/`（`≤16×16×16`）是我们第一批模型的**最高优先级**。模型采用 **「共享 Dense 底座 + 5 个硬路由 Role-LoRA 专家」** 架构——各 `part_role` 标注为 **`quality_score` 4–5 分**的精品切片，将直接用来微调对应的专项专家（`wall_expert` / `window_expert` / `doorway_expert` / `roof_expert` / `prop_expert`）。

### 1. 黄金采集配比（首批 300–500 个 `parts/`）

| 优先级 | 类别（`part_role`） | 占比目标 | 建议数量 | 对应 Role-LoRA 专家 |
| --- | --- | --- | --- | --- |
| **第一梯队：建筑立面核心** | `window` / `balcony`（窗户、花箱窗、小阳台） | ~55%（合计） | 50–80 | `window_expert` |
| | `doorway` / `stair`（门廊、入口、外置楼梯与藤蔓拱门） | | 40–60 | `doorway_expert` |
| | `roof` / `chimney` / `tower`（老虎窗、山墙雕花、露台檐口、烟囱、小尖塔） | | 50–80 | `roof_expert` |
| | `wall` / `corner`（宽 `3` 或 `5` 格带 `1` 格边界柱的墙段与双列转角柱） | | 40–60 | `wall_expert` |
| **第二梯队：聚落生活微件** | `lamp`（L 型悬挂路灯、矮灯柱、挂灯拱架、篝火台） | ~35%（合计） | 40–60 | `prop_expert` |
| | `stall`（集市小摊、货箱木桶堆、告示牌、长椅、木推车） | | 40–60 | `prop_expert` |
| | `well` / `gazebo` / `bridge`（水井、小凉亭、花园拱门、栈桥单段） | | 30–50 | `prop_expert` |
| **第三梯队：生存功能微件** | `farm`（迷你温室、小型立体种植格、锻造/附魔小棚） | ~10% | 20–40 | `prop_expert` |

### 2. 三条拆解铁律

1. **宁少勿散**：首批 300–500 个部件里，**优先做精 8–10 个高频类别（每类 40–50 个）**，不要摊大饼搞 30 个类别每类只收 8 个。
2. **必须保留 3–5 格厚度景深**：墙段、窗户、门廊切片一定要同时包含**外挑装饰层**（凹凸柱、活板门、花箱、阳台、吊灯）+ **墙窗主层** + **内退层**（窗台/室内暖光），**严禁**只切 1 格厚的“纸片墙”。
3. **不要浪费时间切“纯规则几何”**：以下内容将由 OpenWorldForge 确定性程序规则直接生成，不用切给模型——
   - 大面积纯平地板、纯直空白墙面、大面积纯直屋顶斜坡；
   - 长直碎石渐变路、大面积标准阶梯农田网格；
   - 纯随机草花散布、大片泥土/草皮底座、水岸地形护坡。

> **源素材是大建筑时**：先挑 **20–30 栋最精致的代表作**，在游戏里用**结构方块（Structure Block）**按上表切出独立部件。
>
> **朝向统一技巧**：导出带明显正面的部件或建筑时，尽量让**正面统一朝向 `+Z`（南）**；如果来不及全部旋转，先在 `manifest.csv` 的 `front_axis` 列如实标注（如 `+Z` / `-Z` / `+X` / `-X`）。

---

## 第 3 步：用 GPT 视觉能力批量生成结构化标注

把步骤 1 生成的 **`renders/<id>.png`（四视图）** 和 **`stats/<id>.json`（方块统计）** 一起发给 GPT，同时复制下面的 **Prompt B**。

> **省额度技巧**：不要一次只传 1 个样本！建议每次上传 **4–6 张四视图** + 对应的 `stats.json` 片段（明确标注好编号），让 GPT 一次返回一个 JSON 数组；如果会用 OpenAI Batch API，成本还能再降一半。

### Prompt B（可直接复制给 GPT）

```text
你是一名专业的 Minecraft 建筑数据标注员，正在为 OpenWorldForge 的 ≤16³ 语义槽 3D 小部件生成模型制作高质量中英文双语标注。

我将提供若干个结构的【四视图拼图（正视/右视/俯视/等轴测）】和对应的【stats.json 方块统计】。
请严格遵守以下规则：
- 只依据图片中真实可见的外观和 stats.json 数据进行描述，严禁凭空捏造图中不存在的结构或室内摆设。
- 严格按下方 JSON 数组格式输出，不要附加任何解释文字或 Markdown 闲聊。
- 所有枚举值必须严格取自指定集合（与仓库 ml/data/templates/annotation.schema.json 一致）。

输出格式：
[
  {
    "id": "结构编号，必须与提供的 id 完全一致",
    "category": "part | small_building | prop | terrain_feature",
    "part_role": "wall | corner | window | balcony | doorway | stair | roof | chimney | tower | lamp | stall | well | gazebo | bridge | farm | house | other",
    "style_tags": ["例如 medieval", "victorian", "east_asian", "survival_cozy", "rustic", "modern"],
    "roof_type": "gable | hip | flat | gambrel | pagoda | none | mixed",
    "front_facing_visible": "yes | no | uncertain",
    "palette": {
      "primary": ["主材质核心方块名，如 minecraft:spruce_planks"],
      "secondary": ["辅材/框架方块名，如 minecraft:stripped_spruce_log"],
      "accent": ["点缀/光源/绿植方块名，如 minecraft:lantern"]
    },
    "caption_en_short": "10-15 个英文单词的精炼标签，适合检索和文本条件训练",
    "caption_en_detailed": "2-3 句精准英文描述，涵盖体块比例、层级、屋顶形式、核心材质与立面装饰细节",
    "caption_zh": "1-2 句简洁中文描述，方便团队检索",
    "quality_score": 4,
    "issues": ["若存在火柴盒、边缘被截断、多余泥土底座、方向不明、缺少装饰等扣分项写在此处；无问题则为 []"]
  }
]
```

> **质检过滤与合并规则**：`quality_score` 满分 5 分；**低于 3 分**或存在严重截断/大块泥土底座的样本，移动至 `rejected/` 留档，不要混入正式训练集。通过质检的标注 JSON 会合并写回对应的 `<id>.owfpart.json`（映射为 `text` / `part_role` / `expert` / `quality_score` / `palette_summary` 等字段，参考 [`../templates/owf-part.example.json`](../templates/owf-part.example.json)），最终按行打包成训练直接读取的 `dataset.jsonl`。

---

## 第 4 步：最终本地交付目录与两阶段验收

> **重要：4–5 分精品整栋建筑转好后千万保留别删！** 它们除了能人工切出 `parts/`，后续还会由训练程序自动在外立面随机裁剪 `16³` 连续表皮窗口（包含墙+窗+屋檐+转角上下文），专门用于训练 **「3D 模型（GLB）粗白模 → MC 满细节精雕」** 能力——**不用额外人工标注**。

### 交付目录结构

```text
owf-dataset-v0/
├── parts/                    # <= 16x16x16 的 <id>.owfpart.json（最优先）
├── small_buildings/          # 17..32 格的 <id>.owfpart.json（保留精品供表皮精雕训练）
├── large_buildings/          # > 32 格的 <id>.owfpart.json（拆解母体 + 保留精品供表皮精雕训练）
├── stats/                    # <id>.json
├── renders/                  # <id>.png（1024x1024 四视图）
├── annotations/              # <id>.json（GPT 视觉标注原始输出）
├── dataset.jsonl             # 合并体素 + text 后的最终训练文件（每行一条 owf-part-v1）
└── rejected/                 # 质量分 < 3 或残缺样本（隔离存放）
```

### 两阶段验收（防止白忙一周！）

1. **第一阶段：试跑 50 个样本（30 个 `parts/` + 20 个 `small_buildings/`）**
   完成试跑后先发给项目负责人抽检以下 4 项：
   - [ ] Tight Crop 有没有把屋檐、悬挑灯笼、活板门、楼梯扶手误裁掉；
   - [ ] 四视图是否清楚可辨，能不能一眼看出屋顶和材质差异；
   - [ ] 随机抽查 10 条 `caption_en_detailed`，确认 GPT 没有“看图瞎编”；
2. **第二阶段：批量扩量（试跑通过后再开始）**
   - 第一批正式目标：**300–500 个高质量 `parts/`** + **100–200 个 `small_buildings/`**。

---

## 第 5 步：5 条必看避坑清单

1. **绝对不要先跑完 500 个再检查**：一定先跑 50 个试跑验收格式和脚本质量。
2. **不要只给 GPT 方块清单**：不附四视图渲染图，GPT 根本不知道这些方块拼出来是屋顶还是墙壁，描述质量会断崖式下降。
3. **不要把整座大城堡和小窗户混在一个桶里**：严格按 `<=16 / 17-32 / >32` 分桶。
4. **不要把底下的大片草坪/泥土一起裁进去**：在 Minecraft 导出前尽量清空周围无关地形；脚本也要能提醒大面积 `grass_block` / `dirt` 底座。
