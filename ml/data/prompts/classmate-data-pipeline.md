# 历史批次手册 · 结构清洗、分桶与视觉标注

> **仅用于复查旧批次。** 当前新批次按[数据入口](../README.md)、[采集策略](../../DATA_COLLECTION_POLICY.md)与 [PRD 014](../../../docs/prd/014-building-extraction.md)办理。下文保留原流程以便解释历史字段。训练采集默认使用本地原格、程序派生与人工复核，不自动上传四视图、原件或台账，也不默认把第三方输出用于训练。已有原件与旧标注分别记录允许用途。

## 原流程说明

这份指南用于准备 **OpenWorldForge** 的首批 3D 建筑数据。遵循 **「一份数据、两种用途」** 目标：

1. **短期直接用**：直接充实 OpenWorldForge 模块化部件库与风格卡；
2. **中长期直接训练**：直接用于训练 OpenWorldForge 的 建筑精雕、补全与小设施生成模型并同步充实模块化部件库。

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
4. 采集不限高。解析前检查资源预算，任一轴超过 512 格时保留原件并隔离待分区，不截断、不写超限 v1。按裁剪后的最大边长 max(W, H, D) 自动分桶导出到输出目录：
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

## 第 2 步：采集原则（收整栋精品建筑和完整小设施，不用人工拆部件！）

**调整说明**：网上建筑尺寸和模数各不相同，人工进游戏逐块拆部件成本极高且很难对齐拼装。**分别采集多风格整栋建筑与完整小设施**——入库后程序会自动用于：① 统计风格包、② 半自动框选精品外挂件/英雄件、③ 训练数据。

### 1. 选材与避坑（最省时间！）

1. **先看文件夹名字，分批处理建筑与小设施子目录**：
   - **优先收集**：现代风以外的多风格整栋建筑——**中世纪 / 生存木屋、维多利亚 / 哥特 / 欧式石建、东亚 / 中式古建**（`17..32` 格 `small_buildings` 和 `>32` 格 `large_buildings` 都要！）；
   - **另收一批**：摊位、手推车、马车、水井、凉亭与街景设施。按[采集目标](../../DATA_COLLECTION_POLICY.md)复核旧批次，勿把小推车随汽车一起排除。
   - **不要混进来**：纯汽车/挖掘机载具包、纯松树/树木包、十字路口包、单张床/垃圾桶/信箱等超小家具包。
2. **保留 `4–5` 分精品整栋建筑**：转成 `owf-part-v1` 后**全部保留**，后续由脚本自动统计风格并半自动筛出精品外挂件（老虎窗、烟囱、门檐、花箱、阳台、路灯等），**不用再手动用结构方块切部件**。
3. **朝向标注**：导出或整理时若知道正立面朝向，尽量统一朝 `+Z`（南），不确定时先标 `unknown` 即可。

---

## 第 3 步：用 GPT 视觉能力批量生成结构化标注

把步骤 1 生成的 **`renders/<id>.png`（四视图）** 和 **`stats/<id>.json`（方块统计）** 一起发给 GPT，同时复制下面的 **Prompt B**。

> **省额度技巧**：不要一次只传 1 个样本！建议每次上传 **4–6 张四视图** + 对应的 `stats.json` 片段（明确标注好编号），让 GPT 一次返回一个 JSON 数组；如果会用 OpenAI Batch API，成本还能再降一半。

### Prompt B（可直接复制给 GPT）

```text
你是一名专业的 Minecraft 建筑数据标注员，正在为 OpenWorldForge 的 建筑精雕、补全与小设施生成模型制作高质量中英文双语标注。

我将提供若干个结构的【四视图拼图（正视/右视/俯视/等轴测）】和对应的【stats.json 方块统计】。
请严格遵守以下规则：
- 只依据图片中真实可见的外观和 stats.json 数据进行描述，严禁凭空捏造图中不存在的结构或室内摆设。
- 严格按下方 JSON 数组格式输出，不要附加任何解释文字或 Markdown 闲聊。
- 完整摊位用 prop / stall，手推车、马车用 prop / cart，汽车不可标为 cart。合并阶段两者映射为 prop_expert。
- 所有枚举值必须严格取自指定集合（与仓库 ml/data/templates/annotation.schema.json 一致）。

输出格式：
[
  {
    "id": "结构编号，必须与提供的 id 完全一致",
    "category": "part | small_building | prop | terrain_feature",
    "part_role": "wall | corner | window | balcony | doorway | stair | roof | chimney | tower | lamp | stall | cart | well | gazebo | bridge | farm | house | other",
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

> **重要：4–5 分精品整栋建筑转好后务必保留！** 后续程序会自动用它们来统计风格包、半自动提取精品外挂件与英雄件，并作为训练/评测数据。

### 交付目录结构

```text
owf-dataset-v0/
├── small_buildings/          # 17..32 格整栋建筑 <id>.owfpart.json（主力）
├── large_buildings/          # > 32 格整栋建筑 <id>.owfpart.json（主力）
├── parts/                    # <= 16x16x16（完整小设施与建筑小件）
├── stats/                    # <id>.json
├── renders/                  # <id>.png（1024x1024 四视图）
├── annotations/              # <id>.json（GPT 视觉标注原始输出）
├── dataset.jsonl             # 合并体素 + text 后的最终训练文件（每行一条 owf-part-v1）
└── rejected/                 # 质量分 < 3 或残缺样本（隔离存放）
```

### 两阶段验收（防止白忙一周！）

1. **第一阶段：试跑 30–50 条，覆盖整栋、摊位和推车**
   完成试跑后先发给项目负责人抽检以下 3 项（避免把汽车/树木子包误扫进去）：
   - [ ] 样本是建筑或目标小设施，检查摊位与推车没有被误排，排除汽车、纯树木和微型家具；
   - [ ] Tight Crop 有没有把屋檐、悬挑灯笼、活板门误裁掉，四视图是否清楚可辨；
   - [ ] 随机抽查 10 条 `caption_en_detailed`，确认 GPT 没有“看图瞎编”；
2. **第二阶段：批量扩量（试跑通过后再开始）**
   - 优先按风格批量补齐：**中世纪 / 生存木屋、维多利亚 / 哥特、东亚 / 中式古建** 整栋建筑。

---

## 第 5 步：5 条必看避坑清单

1. **绝对不要先跑完 500 个再检查**：一定先跑 50 个试跑验收格式和脚本质量。
2. **不要只给 GPT 方块清单**：不附四视图渲染图，GPT 根本不知道这些方块拼出来是屋顶还是墙壁，描述质量会断崖式下降。
3. **不要把整座大城堡和小窗户混在一个桶里**：严格按 `<=16 / 17-32 / >32` 分桶。
4. **不要把底下的大片草坪/泥土一起裁进去**：在 Minecraft 导出前尽量清空周围无关地形；脚本也要能提醒大面积 `grass_block` / `dirt` 底座。
