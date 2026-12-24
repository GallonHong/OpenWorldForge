# `part-gen`：共享 Dense 3D 底座 + 硬路由 Role-LoRA 部件生成模型

本目录用于开发和直接训练 OpenWorldForge 专属的 `≤16³` 语义槽 3D 小部件生成模型，采用 **「共享 Dense 3D 底座 + 5 个硬路由 Role-LoRA 专家」** 架构，直接服务于模块化建筑拼装工作流与轻量 AI（如 DeepSeek）+ 高语义 MCP。

---

## 一、模型架构：为什么选「共享底座 + 硬路由 Role-LoRA」

传统大模型常见的**动态路由 Token-level MoE** 在我们这个场景下有 3 个硬伤：小数据易把专家“饿死”导致塌缩、拼装器调用时**本来就已知目标 `part_role`** 无需路由器瞎猜、且稀疏路由在 Apple Silicon（MPS）上往往比普通 Dense 矩阵乘更慢。

因此 `part-gen` 采用更契合 3D 建筑部件的方案：

```text
                [ 共享 Dense 3D 建筑底座（10M–50M） ]
            吃全部合规部件数据，学通用 3D 空间感、对称、落地、朝向语法
                                   │
         ┌──────────────┬──────────┼──────────┬──────────────┐
         ▼              ▼          ▼          ▼              ▼
   wall_expert    window_expert  doorway_expert  roof_expert   prop_expert
  (wall, corner) (window, balcony) (doorway, stair) (roof, chimney, tower) (lamp, stall, well,
                                                                           gazebo, bridge, farm)
    2–5 MB         2–5 MB         2–5 MB        2–5 MB        2–5 MB
```

### 5 个硬路由专家 + 双轴 LoRA 扩展（Role-LoRA × Style-LoRA）

1. **小数据也能雕出高细节**：底座学牢通用 3D 建筑语法后，单个 Role-LoRA 只需 **50–100 个 4–5 分精品**就能专项精修；
2. **双轴 LoRA 正交叠加**：除了按部件分工的 **Role-LoRA**（`wall_expert` / `window_expert` / `doorway_expert` / `roof_expert` / `prop_expert`），还可按建筑流派叠加 **Style-LoRA**（如 `style_gothic` 哥特玫瑰花窗与飞扶壁、`style_east_asian` 中式飞檐、`style_modern` 现代商综），单风格仅需 **80–150 个精品切片**（约 **3 MB `.safetensors`**），**无需重训共享底座**；
3. **单点升级零回退**：后续补充新门廊、新窗户或新流派时，只需几分钟单独重训对应 LoRA，其他类别 100% 不退化；
4. **MPS 推理零额外开销**：调用时按 `part_role` 与目标风格直接硬路由切换/合并对应 LoRA 权重；
5. **天然适配社区生态**：未来可让建筑作者用几十个精品样本训出自己的 3 MB 风格/部件 LoRA 分享加载。

### M5 Max（128GB 统一内存）参数甜点区

硬件物理上限不是瓶颈，**数据量才是唯一约束**：

| 数据规模 | 推荐底座参数量 | 备注 |
| --- | --- | --- |
| 300–1,000 个样本 | **10M–30M** | 防止过拟合背题，训练与迭代极快 |
| 3,000–10,000 个样本（含程序化合成预训练） | **30M–100M** | 造型多样性与细节上限显著提升 |
| 上万样本 + 未来升 `32³` 整栋小建筑 | **150M–300M** | 仅在数据真正充足时考虑扩容 |

---

## 二、保障高细节生成的 5 项训练与推理设计

Minecraft 建筑的“高级感”主要来自**凹凸景深 + 微几何方块**（活板门、倒置楼梯、上下半砖、栅栏、灯笼、花盆、树叶）。为防止模型糊成火柴盒，固定以下 5 项设计：

1. **「语义角色 + 微几何形状/朝向」词表（~50–80 Token）**：
   - 不把所有实心方块粗暴归成“墙/空气”，而是保留关键微结构形态与朝向，例如：
     `air`、`pillar_full`、`wall_primary`、`wall_recessed`、`trim_stair_upside_down_<dir>`、`trim_slab_top`、`trim_slab_bottom`、`trim_trapdoor_<dir>`、`railing_fence`、`window_pane`、`light_lantern`、`foliage_leaf`。
   - 词表仍小而紧凑（易收敛），具体方块材质交给 OpenWorldForge 确定性 **Style Pack 换肤引擎**，省掉单独训练 Painter 模型。
2. **强制保留 3–5 格厚度景深切片**：
   - 墙/窗/门廊样本同时包含**外挑层**（凸柱/活板门/花箱/阳台/吊灯）+ **墙窗主层** + **内退层**（窗台/暖光），绝不用 1 格厚纸片墙训练。
3. **小装饰 Token Loss 加权（2×–4×）+ MaskGIT 多步迭代解码**：
   - 空气与主墙通常占比 ~85%，而灯笼、活板门、楼梯、花草只占 ~5%；训练时对微几何装饰槽赋 **2×–4× Cross-Entropy 权重**，配合 MaskGIT 先出柱墙骨架、后长细小装饰的迭代采样节奏。
4. **4–5 分精品微调 + 可选「程序化合成预训练」提成功率路线**：
   - Role-LoRA 专家只吃 `quality_score` 为 **4–5 分**的精品切片；
   - 如初期真实样本偏少（300–500），可先用 OpenWorldForge 程序化规则批量合成 **5,000–10,000 个合法规则部件**预训练底座（学会 3D 连通、对称、不悬空），再用真实精品 `.mcstructure` 微调，大幅提升可用率。
5. **推理端并行采样 + 确定性门禁（Rejection Sampling）**：
   - M5 Max 本地一次并行生成 **4 个候选**（约 0.3–1 秒），自动过滤断连、悬空、越界或堵门样本，选结构评分最高者输出。

---

## 三、直接训练的 4 个递进里程碑

| 里程碑 | 数据门槛 | 目标与验收标准 |
| --- | --- | --- |
| **`v0-sanity`（管线与过拟合验证）** | 30–50 个试跑样本（`owf-part-v1`） | 打通 `owf-part-v1`（`dataset.jsonl` / `.owfpart.json`）→ 语义槽 `(16, 16, 16)` `uint8` 张量缓存 → 90°/180°/270° 旋转+镜像增强（**×8**，含朝向联动）→ PyTorch MPS 单批过拟合；确认 loss 下降、反向导出 `owf-part-v1` 可在编辑器加载并导出 `.mcstructure` / `.schem` |
| **`v1-base-dense`（共享 Dense 底座）** | 300–500 个高质量 `parts/`（可选叠加程序化预训练） | 带 `part_role` 与包围盒尺寸条件的通用底座，能稳定生成全部核心类别的 `≤16³` 语义结构槽骨架 |
| **`v2-role-lora`（5 个硬路由专家）** | 每个专家 50–100 个 4–5 分精品切片 | 冻结底座，分别微调 `wall_expert` / `window_expert` / `doorway_expert` / `roof_expert` / `prop_expert`（单专家 2–5 MB `.safetensors`），对比底座验证微结构细节显著提升 |
| **`v3-text-part`（文本条件 + 产品对接）** | 500+ 精品部件 + 中英文 caption（建议配合合成预训练） | 接入冻结的轻量文本编码器支持 `Text + part_role + bbox → 16³`，并全面对接 OpenWorldForge 模块化拼装与 Style Pack 一键换肤 |

---

## 四、确定性拼装契约（不训练组装神经网络）

**建筑拼装 100% 由确定性算法完成，不额外训练组装模型**（避免概率连乘导致的穿模、漏风与堵门，并保证单件可撤销替换）。标准 4 步装配流水线：

1. **体块规划（Massing）**：由用户或外层 LLM（如 DeepSeek）决定粗体块轮廓与功能分区，算法按奇数开间模数（如宽 `3` / `5` 格 + 共用 `1` 格边界柱）切分网格；
2. **几何接口契约**：所有模型生成或资产库部件均携带 `coreBounds`（主体占用盒，严禁重叠）、`overhang`（屋檐/灯笼/花箱外挑允许区）和 `sockets`（正立面 `+Z`、贴地高程、共柱位、出入口）；
3. **按施工顺序确定性装配**：地基找平 → 立转角柱 → 一楼门廊/墙段 → 二楼阳台/外置楼梯 → 主体屋顶封顶并嵌入老虎窗/烟囱 → 沿路散布路灯与庭院微设施；
4. **统一换肤 + 接缝修补 + 物理门禁**：整栋建筑一次性套用同一套 **Style Pack** 换肤（叠加底脚深色渐变），自动修复楼梯拐角/栅栏连接并拦截门前堵塞与悬空方块。

### 实战示例：水岸生存基地主屋的 8 类小部件拆解（全部 `≤16³`）

| 编号 | 位置 | 部件名与大致尺寸 | 来源 |
| --- | --- | --- | --- |
| **P1** | 主楼四角竖向凹凸柱 | `corner_pillar`（`3×5×3` 上下叠两段） | `wall_expert` / 资产库 |
| **P2** | 一楼左侧入口大门 | `doorway_entry`（`5×5×4`） | `doorway_expert` |
| **P3** | 二楼正面与侧面大窗小阳台 | `window_balcony`（`5×5×4`，复用 2–3 次） | `window_expert` |
| **P4** | 主楼顶部平顶观景露台 | `terrace_edge` + `terrace_corner`（`5×3×3`） | 确定性规则环铺 |
| **P5** | 右附翼斜顶正中横向长窗 | `roof_dormer_wide`（`7×4×4`） | `roof_expert` |
| **P6** | 右附翼一楼带柱阴影廊道 | `wall_arcade`（`5×4×3`） | `wall_expert` |
| **P7** | 正面外置木楼梯 + 藤蔓拱门 | `ext_stair_vine`（`5×6×6`） | `doorway_expert` / 组合微件 |
| **P8** | 院落路灯、木桥与阶梯农田 | `lamp_hanging`（`3×6×2`）+ 桥段 + 参数化农田 | `prop_expert`（路灯/桥段）+ 规则生成（农田） |

---

## 五、双模式能力：GLB 宏观蓝图 + 粗白模精雕重铸（Coarse-to-Fine Refinement）

大型 3D 模型（如 `.glb`）擅长奇幻轮廓、流线曲面和哥特大教堂等**宏观骨架**，但直接体素化往往是缺乏 MC 景深细节的“低模马赛克”。`part-gen` 共享底座天然可扩展为**「从零生成 + 看粗白模精雕 MC 细节」双模式**，且**不需要额外收集配对数据集**：

1. **自监督退化造训练对（零额外人工标注）**：
   - 训练时对每一份干净的 `owf-part-v1` 精品样本在线生成“故意糊化版”——把活板门、倒置楼梯、半砖、灯笼、花盆、栅栏、玻璃板等精细方块抹平/粗量化为 4–5 类粗占位块（`air` / `coarse_wall` / `coarse_roof` / `coarse_opening` / `coarse_frame`），模拟 GLB 直接体素化后的粗糙壳体；
   - **输入** = 粗白模轮廓，**目标** = 原版满细节 MC 语义结构槽。
2. **Condition Dropout（一次训练同时双修）**：
   - 共享底座训练时随机 **50% 概率喂入粗白模条件**、**50% 概率将条件全置空**；
   - 推理时不给白模 = **从零生成部件**；给 GLB 粗白模 = **严格贴合轮廓雕出真正 MC 细节**。
3. **整栋精品自动表皮 `16³` 切片（补齐连续上下文）**：
   - 若只用孤立 `parts/` 训练，滑窗扫描大建筑时容易在“半面墙 + 半截屋檐 + 转角”处发懵；
   - 直接复用 `small_buildings/` 与 `large_buildings/` 中 **4–5 分精品整栋建筑**，由训练程序在其外立面表皮自动随机裁剪大量 `16×16×16` 窗口，**零额外人工成本**补齐真实接缝上下文。
4. **端到端 GLB 推理流水线**：
   - 复用仓库现有 [`packages/client/src/voxel-import/`](../../packages/client/src/voxel-import/index.ts) 导入 `.glb`；
   - 按 **门高 = 3 格 / 层高 = 4–6 格** 标定缩放比例并做中空化 + 自动插楼板（确保内部可进入）；
   - 只扫描外立面表皮执行 `16×16×16` 滑窗精雕（步长 `12`、重叠 `4` 格固定前一块已生成边界做 MaskGIT Outpainting 无缝衔接）；
   - 最后统一套用同一套 **Style Pack** 换肤与连通性/悬空门禁校验。

---

## 六、下一步最先落地的代码模块

按最小可运行原则逐步实现：

1. `vocab.py`：~50–80 个「语义角色 + 微几何形态/朝向」Token 词表、4–5 类粗白模退化映射、细节 Loss 权重表，以及 90°/180°/270° 旋转+镜像时的朝向属性联动表；
2. `dataset.py`：直接读取统一格式 **`owf-part-v1`**（`.owfpart.json` / `dataset.jsonl`，严格校验 `palette + blocks` 体素真值，拒绝渲染用 `quads`），支持 `parts/` 直接加载与 `small_buildings/` / `large_buildings/` 4–5 分精品**外立面自动随机 `16³` 切片**、在线自监督粗白模退化（Condition Dropout），并一次性缓存语义槽张量至 M5 Max 统一内存；
3. `model.py`：轻量单阶段 3D MaskGIT / Transformer 底座（预留可选粗轮廓条件通道）+ 可插拔硬路由 Role-LoRA / Style-LoRA 适配层；
4. `train.py`：面向 Apple Silicon PyTorch MPS 的训练脚本（支持 `v0-sanity` 单批过拟合、`v1-base-dense` 双模式底座训练、`v2-role-lora` 单专家微调与后续 `Style-LoRA` 微调）；
5. `export.py`：语义槽体素经默认材质表 / 指定 Style Pack 直接反向导出为标准 **`owf-part-v1`**（可无缝导入 OpenWorldForge 编辑器预览拼装，再导出 `.mcstructure` / `.schem`），含并行采样与连通性/悬空门禁。
