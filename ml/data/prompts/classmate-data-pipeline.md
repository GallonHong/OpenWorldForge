# 同学数据准备执行手册：`.mcstructure` 清洗、分桶与 GPT 标注

这份指南用于准备 **OpenWorldForge** 的首批 3D 建筑数据。遵循 **「一份数据、两种用途」** 目标：

1. **短期直接用**：直接充实 OpenWorldForge 模块化部件库与风格卡；
2. **中长期直接训练**：直接用于验证 `MCVoxelAI` 基线和训练我们自研的 `≤16³` 语义槽 3D 小部件模型。

---

## 核心分工原则（非常重要）

**不要把几百个 `.mcstructure` 直接拖进 GPT 聊天框让它盲猜！** 正确姿势是两层配合：

- **本地 Python 脚本干粗活**：解析 `.mcstructure`、裁掉多余空气、过滤脏方块、哈希去重、按尺寸分桶、统计 Top-12 方块、导出四视图缩略图。
- **GPT 干脑力活**：先让 GPT 帮你写出上面的 Python 脚本；再用 GPT 的**视觉能力**同时看「四视图拼图 + `stats.json` 方块统计」，批量生成结构化 JSON 标注。

---

## 第 0 步：先建版权与来源台账（红线，开工第一件事）

开始整理文件前，先把仓库里的模板 [`../templates/manifest.template.csv`](../templates/manifest.template.csv) 复制到你的**本地数据目录**，改名为 `manifest.csv`。

每放进一个 `.mcstructure`，都必须记录：

- `id`：唯一编号（如 `part_0001`、`bld_0001`）
- `source_name` / `source_url`：作者或来源页面
- `license`：必须如实填写（如 `CC0` / `MIT` / `自建原创` / `已获授权` / `仅本地参考`）
- `trainable`：`true`（明确可训练/可分发）或 `false`（仅本地研究，不可混入训练集）

> **绝对红线**：不要把 `.mcstructure`、渲染图、填好的 `manifest.csv` 或未授权素材提交到 GitHub 仓库；只把清洗打包好的数据通过网盘/本地传给项目负责人审查。

---

## 第 1 步：用 GPT 编写本地 Python 清洗与四视图导出脚本

把下面这段 **Prompt A** 完整复制给 GPT（Plus / Pro / Codex），让它生成 `prepare_mcstructure.py`：

### Prompt A（可直接复制给 GPT）

```text
你是一名 Python 3D 体素数据工程师。我有一批 Minecraft 基岩版的 .mcstructure 文件，准备用来制作 3D 建筑/部件生成模型的训练数据集。

请帮我写一个本地可运行的 Python 脚本 `prepare_mcstructure.py`，要求：
1. 读取输入目录下的所有 .mcstructure 文件（Bedrock 小端 NBT 格式，支持读取 structure.block_indices 与 palette.default.block_palette；如果存在含水层/双层索引请正确取主方块层并保留安全兜底）。
2. 自动剔除四周多余的 minecraft:air 和 minecraft:structure_void（Tight Crop），并过滤或记录剔除 command_block、barrier、structure_block。
3. 计算每个裁剪后结构的非空气体素哈希值（SHA-256）用于去重；完全重复的文件跳过并在日志中记录。
4. 按裁剪后的最大边长 max(W, H, D) 自动分桶复制到输出目录：
   - parts/ (最大边 <= 16)
   - small_buildings/ (17 <= 最大边 <= 32)
   - large_buildings/ (最大边 > 32)
5. 为每个结构导出两份配套文件：
   - stats/<id>.json：包含 id、original_filename、bucket、size [W, H, D]、non_air_blocks、fill_ratio、sha256、top_blocks（占比 Top-12 的核心方块名及数量）、detected_features（是否包含光源、玻璃、楼梯/半砖屋顶、水、农作物）。
   - renders/<id>.png：将正视图（+Z 看向 -Z）、右视图、俯视图和等轴测 3D 体素视角拼成一张 1024x1024 的四视图缩略图；为常见 Minecraft 方块配置合理的近似 RGB 颜色，用纯白或浅灰背景确保轮廓和屋檐清晰可辨。
6. 生成总表 manifest.csv，表头严格使用：
   id,original_filename,bucket,width,height,depth,non_air_blocks,sha256,front_axis,source_name,source_url,license,trainable,quality_score,status,notes
   其中 source_name/source_url/license/trainable/front_axis/quality_score 留空或填默认值 pending，方便我后续补填。

请给出：
1. 完整可运行的 `prepare_mcstructure.py` 代码；
2. 依赖安装命令（如 amulet-nbt 或 nbtlib、numpy、pillow、matplotlib）；
3. 一条可以直接复制执行的运行示例命令。
```

---

## 第 2 步：如果手头大多是“整栋大建筑”，怎么拆解出小部件？

`parts/`（`≤16×16×16`）是我们第一批模型的**最高优先级**。如果源素材大多是超过 32 格的大房子，先挑 **20–30 栋最精致的代表作**，在 Minecraft 基岩版里用**结构方块（Structure Block）**按下面 5 类拆出独立部件：

1. **墙体立面段**：推荐宽 `3` 或 `5` 格，保留两侧各 `1` 格边界柱，方便后续像乐高一样无缝拼接。
2. **窗户模块**：包含完整窗框、窗台、百叶/活板门、花盆或雨棚。
3. **门廊 / 入口模块**：包含门洞、台阶、门檐、两侧灯笼或门柱。
4. **屋顶单元**：斜坡段、山墙面、横向老虎窗、屋脊装饰。
5. **独立微设施**：L 型悬挂路灯、桥梁单段、围栏畜棚、阶梯式立体农田、小摊位、水井。

> **朝向统一技巧**：导出带明显正面的部件或建筑时，尽量让**正面统一朝向 `+Z`（南）**；如果来不及全部旋转，先在 `manifest.csv` 的 `front_axis` 列如实标注（如 `+Z` / `-Z` / `+X` / `-X`）。

---

## 第 3 步：用 GPT 视觉能力批量生成结构化标注

把步骤 1 生成的 **`renders/<id>.png`（四视图）** 和 **`stats/<id>.json`（方块统计）** 一起发给 GPT，同时复制下面的 **Prompt B**。

> **省额度技巧**：不要一次只传 1 个样本！建议每次上传 **4–6 张四视图** + 对应的 `stats.json` 片段（明确标注好编号），让 GPT 一次返回一个 JSON 数组；如果会用 OpenAI Batch API，成本还能再降一半。

### Prompt B（可直接复制给 GPT）

```text
你是一名专业的 Minecraft 建筑数据标注员，正在为 3D 体素生成模型（类似 MCVoxelAI / PartNet3D 的语义槽部件模型）制作高质量中英文双语标注。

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
    "part_role": "wall | window | roof | doorway | corner | tower | stair | bridge | lamp | farm | house | other",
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

> **质检过滤规则**：`quality_score` 满分 5 分；**低于 3 分**或存在严重截断/大块泥土底座的样本，移动至 `rejected/` 留档，不要混入正式训练集。

---

## 第 4 步：最终本地交付目录与两阶段验收

### 交付目录结构

```text
owf-dataset-v0/
├── manifest.csv              # 已补齐版权、来源、朝向与质量分的总表
├── parts/                    # <= 16x16x16（最优先）
├── small_buildings/          # 17..32 格
├── large_buildings/          # > 32 格（仅作拆解母体）
├── stats/                    # <id>.json
├── renders/                  # <id>.png（1024x1024 四视图）
├── annotations/              # <id>.json（通过 GPT 标注并核对）
└── rejected/                 # 质量分 < 3 或残缺样本（隔离存放）
```

### 两阶段验收（防止白忙一周！）

1. **第一阶段：试跑 50 个样本（30 个 `parts/` + 20 个 `small_buildings/`）**
   完成试跑后先发给项目负责人抽检以下 4 项：
   - [ ] Tight Crop 有没有把屋檐、悬挑灯笼、活板门、楼梯扶手误裁掉；
   - [ ] 四视图是否清楚可辨，能不能一眼看出屋顶和材质差异；
   - [ ] 随机抽查 10 条 `caption_en_detailed`，确认 GPT 没有“看图瞎编”；
   - [ ] `manifest.csv` 中每条样本的 `source_url`、`license`、`trainable` 是否填写准确且干净。
2. **第二阶段：批量扩量（试跑通过后再开始）**
   - 第一批正式目标：**300–500 个高质量 `parts/`** + **100–200 个 `small_buildings/`**。

---

## 第 5 步：5 条必看避坑清单

1. **绝对不要先跑完 500 个再检查**：一定先跑 50 个试跑验收格式和脚本质量。
2. **不要只给 GPT 方块清单**：不附四视图渲染图，GPT 根本不知道这些方块拼出来是屋顶还是墙壁，描述质量会断崖式下降。
3. **不要把整座大城堡和小窗户混在一个桶里**：严格按 `<=16 / 17-32 / >32` 分桶。
4. **不要把底下的大片草坪/泥土一起裁进去**：在 Minecraft 导出前尽量清空周围无关地形；脚本也要能提醒大面积 `grass_block` / `dirt` 底座。
5. **不要混入来源不明的素材**：哪怕只有 5 个未授权文件混进 `trainable=true`，后期也得整批排查重练；拿不准版权的统一标 `license=仅本地参考`、`trainable=false`。
