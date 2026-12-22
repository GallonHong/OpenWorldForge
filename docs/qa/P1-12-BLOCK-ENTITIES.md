# P1-12 · 方块实体迁移交付与验收报告

- 分支：`feature/p1-12-block-entities`
- 基线：`origin/main`（`f9c991e`）
- 并行边界：未触碰 Codex 独占的 `apps/desktop/src/WorldPanels.tsx`、`world.css`、材料统计新文件及 `tests/web.spec.ts`；`THIRD_PARTY.md` 另起专节追加。

## 1. 分阶段提交记录

| 提交 | 内容 |
| --- | --- |
| `e6b0987` | Milestone 1：`owf-formats` 新增 BE NBT 与 `block_entity_data` 受控补丁/回读校验（保留未知兄弟字段）；新增 `crates/session/src/editing/entity.rs` 安全策略与转换；打通 `OWE1` 稀疏实体持久化、`asset.rs` 与 `structure.rs` 同版基岩闭环 |
| `b4edace` | Milestone 2：`OWS1` 头新增 `data_version` 与 `entity_data`；`applySchematicDelta` 与 `blueprint-patch.ts` 接入 Sponge v3、Java `.nbt`、Litematica 实体写回与回读校验（含负尺寸区域与仅实体变更） |
| `d68472e` | Milestone 3：修复基岩旋转/镜像时调色板记录丢失、通过实体信息消歧基岩单箱 `type=single`；补齐双箱配对/断裂拒绝、双面告示牌、跨版纯文本告示牌与白名单物品单箱回转、附魔/未知物品整箱拒绝测试 |
| 见 `git log` | Milestone 4：选区工具（`Copy`/`Paste`/`Move`/`Array`）接入稀疏实体与双箱边界校验、65,536 格稀疏压力测试、独立只读 `EntityDetails.tsx` 组件、`tests/desktop.spec.ts` 真实 Tauri IPC 用例、契约与本报告 |

## 2. 实际验收矩阵

| 类别 | 项目 | 状态 | 说明 |
| --- | --- | --- | --- |
| 基岩同版 `.mcstructure` | 单箱、陷阱箱、木桶、潜影盒、漏斗、发射器、投掷器 | 支持 | 保留槽位、数量、物品嵌套 tag、自定义名与类型 |
| 基岩同版 `.mcstructure` | 空闲熔炉/高炉/烟熏炉 | 支持 | 活跃燃烧/烹饪进度或经验非零时拒绝 |
| 基岩同版 `.mcstructure` | 普通/墙挂/悬挂告示牌（含中文/引号/表情/双面/发光/上蜡） | 支持 | `block_position_data` 未知兄弟字段原样保留 |
| 基岩同版 `.mcstructure` | 双箱成对（旋转/镜像） | 支持 | 镜像同步翻转 `pairlead`；缺半箱或冲突整组拒绝 |
| Java 同格式（Sponge v3 / `.nbt` / `.litematic`） | 单箱、告示牌、非实体方块、仅实体变更、负尺寸区域 | 支持 | Sponge `BlockEntities`、`.nbt` 剥离 `x/y/z`、Litematica `TileEntities` |
| Java 三格式互通 | 兼容 `DataVersion` 下单箱与告示牌交换 | 受限 | 版本不一致或无依据时明确拒绝 |
| Java 1.20.1 ↔ Bedrock 1.20.0 | 纯文本告示牌（≤4 行，无富文本/发光/染色/clickEvent） | 支持 | 双向语义回读验证通过；样式不支持时拒绝不截断 |
| Java 1.20.1 ↔ Bedrock 1.20.0 | 空单箱与首批白名单普通物品单箱 | 受限 | 仅开放 `ITEM_BRIDGE_TABLE` 34 项显式映射；任何槽位含未映射/附魔/非零耐久/嵌套标签整箱拒绝 |
| Java 1.20.1 ↔ Bedrock 1.20.0 | 跨版双箱 | 拒绝 | 首批不开放跨版双箱，拒绝放置空壳 |
| 安全硬拒绝 | 命令方块、结构方块、拼图方块、刷怪笼、末地折跃门、`LootTable`/`Command`/危险 `clickEvent` | 拒绝 | 任何模式下均硬拒绝，`allow_partial` 无法绕过 |
| 选区工具 | `Copy` / `Paste` / `Move`（重叠区）/ `Array` 携带实体 | 支持 | 单一快照规划，失败不清源；普通笔刷/清空/洪水填充继续受 `entity_cells` 保护 |
| 桌面 UI | 只读实体数量与告示牌/槽位明细 (`EntityDetails.tsx`) | 支持 | 纯文本渲染，不渲染不可信 HTML |
| 实机验证 | Minecraft Java / Bedrock 客户端加载导出文件 | 未测试 | 全部验证基于合成真实格式夹具与自动回读校验 |

## 3. 上游复用与生产调用点

- **上游参考**：固定提交 `ariamather/Archivox` `d3df54cf229ef47166b48de3a71d542ad08c44e6`（Apache-2.0），参考 `packages/world-save/src/vanillaBlockEntities.json`、`packages/schematic/src/block-entity.ts`、`packages/world-save/src/entities.ts`，未拷入 `world-save` 模板依赖。
- **直接复用**：`packages/client/src/archivox/{index.ts,exchange-common.ts,extra/}`、`blueprints.ts`、`blueprint-patch.ts`、`crates/formats/src/structure`、`crates/session/src/editing/{bridge,tools,structure,asset}.rs`。
- **关键生产调用点**：
  - `crates/formats/src/structure/nbt.rs`：`read_be_root` / `write_be_root`
  - `crates/formats/src/structure/patch.rs`：`BedrockStructure::apply_patch_with_entities`、`block_entity_data`
  - `crates/formats/src/structure/audit.rs`：`verify_patch_roundtrip_with_entities`
  - `crates/session/src/editing/entity.rs`：`EntityPayload`、`validate_bedrock_entity`、`validate_java_entity`、`convert_java_to_bedrock`、`convert_bedrock_to_java`
  - `crates/session/src/editing/asset.rs`：`plan_place`
  - `crates/session/src/editing/tools.rs`：`Snapshot::capture_with_entities`、`rewrite_entity_for_tool`、`Patch::from_bridge_with_entities`
  - `crates/session/src/editing/structure.rs`：`extract_bedrock_entities`、`export_structure`
  - `packages/client/src/blueprints.ts`：`schematicInput`、`applySchematicDelta`
  - `packages/client/src/blueprint-patch.ts`：`patchExtra`
  - `apps/desktop/src/EntityDetails.tsx`、`apps/desktop/src/AssetPanel.tsx`

## 4. 已知缺口与未验证项

1. **Minecraft 游戏客户端实机未验证**：所有基岩与 Java 导出文件均通过自动化编码-解码-字段逐项回读测试，但未在游戏客户端实际打开检查渲染与交互。
2. **Windows 桌面 E2E 复测**：已在合并后的 Windows 分支完成，见第 5 节。
3. **跨版物品映射为显式首批子集**：仅包含 34 项基础建筑方块与常用普通物品；附魔、药水、书本内容、耐久损伤、潜影盒嵌套与 Java 1.20.5+ 组件均按安全策略整箱拒绝。
4. **熔炉活跃进度与配方**：仅迁移空闲熔炉，含燃烧/烹饪进度或经验记录的熔炉拒绝迁移。
5. **跨版 `block_entity_data` 坐标**：当前遵循 `structure_world_origin + local`（即目标世界坐标，当 `origin=[0,0,0]` 时与局部坐标重合）；待游戏客户端实机抽检确认非零原点结构导入表现。

## 5. Windows 合并复测

在 `377753b` 上合并方块实体 `f6d054a` 和材料清单 `fa411e6`。两个分支均追加了 `THIRD_PARTY.md`，两处声明已保留。[原分支检查](https://github.com/GallonHong/OpenWorldForge/actions/runs/51145187187) 的桌面任务通过，Windows 检查因 `asset.rs` 四处 rustfmt 差异停止。本地复现并格式化后重新检查。

| 本机 Windows x64，Node 24.19.0、pnpm 11.24.0、Rust 1.100.1 MSVC | 结果 |
| --- | --- |
| `pnpm check` 与最后一次 `pnpm check:rust` | 格式、类型、构建、Clippy 通过，Vitest 69 项，Rust 含文档测试 129 项 |
| `pnpm test:e2e` | Chromium 11 项通过 |
| `pnpm build` 和 `pnpm test:desktop` | Windows Release 构建成功，WebView2 10 项通过 |

- [桌面回归](../../tests/desktop.spec.ts) 使用原点为 `[-17,7,-3]` 的目标，预览后应用、移除素材、撤销、重做、保存并重开工程。导出后重新导入至新会话，核对箱名、槽位 1 的 6 颗钻石、相邻告示牌的中文、换行、引号和表情。命令方块在部分模式下被拒绝。
- 回归用例复现并修正了非零起点的双箱粘贴配对偏移，以及仅填空位时粘贴与阵列跳过主方块却仍写实体的问题。补丁回放检查双箱相邻和双向配对，防止只写半箱。
- 异常物品列表、重复或越界槽位不再按可迁移库存处理。危险点击事件检查覆盖 JSON 和复合标签中的两种键名。跨 Java 格式的实体迁移需两个已知且相同的 DataVersion。
- 以上数据由合成格式样本和 OWF 回读验证。仍须将非零原点样本在 Minecraft 客户端实际放置，检查容器和告示牌的交互行为。
