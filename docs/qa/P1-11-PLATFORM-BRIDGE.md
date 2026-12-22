# P1-11 · 跨版放置与数据保留交付报告

- 分支：`feature/p1-11-platform-bridge`
- 基线：`origin/feature/p1-10-blueprint-placement`（`d4e0759`）
- 上游映射源：[ariamather/Archivox `d3df54cf`](https://github.com/ariamather/Archivox/tree/d3df54cf229ef47166b48de3a71d542ad08c44e6) 的 `java-1.20.1.json` 与 `bedrock-1.20.0.json`（Apache-2.0，基础映射源自 GeyserMC，MIT；许可原文随附 `apps/desktop/public/licenses/Geyser-MIT.txt`）

## 1. 离线映射生成与穷举统计

命令：`node tools/platform-bridge/generate-mapping.mjs --upstream ../owf-archivox-ref`

- Java 源 SHA-256：`39ada81d86b07c90eb8264af6fff57e1c1e77acbcc266be40c2ded73f5433c57`
- Bedrock 源 SHA-256：`5f397643130225b8a66c312c37bb88525ae793f3c90a39350cf9696682b5d694`
- 目标基岩版本：`18087969`（`1.20.0`）
- 产物：`crates/session/src/editing/bridge_data.json`（`1,247,066` 字节）

| 指标 | 数量 |
| --- | ---: |
| Java 1.20.1 方块种类 | 1,003 |
| Java 1.20.1 状态总数 | 24,135 |
| 命中 Bedrock 1.20.0 映射 | 24,135（未命中 0） |
| 含 `waterlogged=true` 的映射状态 | 8,301 |
| 标记 `lossy-group`（转角楼梯/双箱/旗帜/花盆/非红床/非零音符盒） | 5,122 |
| Bedrock 反向键总数 | 13,725 |
| 反向唯一且非有损可逆 | 11,464 |
| 反向歧义或有损组 | 2,261 |

> 注意：**映射命中不等于无损。** 转角楼梯（5 个 Java 形状共用同一基岩状态）、双箱、旗帜、花盆、非红床及音符盒音高依赖邻格或方块实体，因此默认严格模式会阻止提交并报告原因。

## 2. 阶段提交记录

| 提交 | 内容 |
| --- | --- |
| `b561a5c` | 新增 `Geyser-MIT.txt`、更新 `THIRD_PARTY.md`、修复 Windows CI `tests/desktop.spec.ts` 文件选择器 strict-mode 报错、新增 `generate-mapping.mjs` 与 `bridge_data.json` |
| `4487bd0` | 新增 `crates/session/src/editing/bridge.rs`，升级 `asset.rs` 保留原始数据与类型化单元格、放开跨版导入、扩展 `Patch`（向后兼容 `bedrock_palette` / `secondary_writes`）、更新 `export_structure` 支持新增类型化记录与静水附加层导出与双层回读验证 |
| 见 `git log` | 安全分类 `block_position_data`（命令方块/双箱/单箱/告示牌/非实体附加数据），同步更新 `contracts/voxel.schema.json`、`packages/client/src/assets.ts`、`voxels.ts`、`apps/desktop/src/AssetPanel.tsx`、`main.tsx`、`edit.css`、`docs/EDITING.md` 及本报告 |

## 3. 核心调用链

- **Java → 基岩**：`AssetData::Java` → Java `transform_block_state`（阶段 A）→ `bridge::java_to_bedrock`（输出原生 `Byte/Int/String` `BedrockPaletteEntry` + `waterlogged`）→ `Patch::from_bridge`（持久化主层 + 类型化记录 + `secondary_writes`）→ `Editor::export_structure`（写入主层与静水附加层，执行 `verify_patch_roundtrip` 与双层逐格核验）。
- **基岩 → Java**：`AssetData::Bedrock`（含完整 `BedrockPaletteEntry`、附加层与 `block_position_data` 分类）→ 仅静水允许转 `waterlogged` → `bridge::bedrock_to_java`（唯一性 + 有损组 + 回转验证）→ Java `transform_block_state` → `Step::Patch`。
- **同版保真**：无旋转/镜像时 `Bedrock → Bedrock` 透传原始类型化记录，支持仅附加水层变更。

## 4. 已知限制与未验证项

1. **Minecraft 游戏实机未验证**：所有测试均基于合成真实格式夹具与回读校验，未在 Minecraft Java / Bedrock 客户端实机加载。
2. **方块实体暂未跨文件直写**：`block_position_data` 已做安全分类与原因报告（命令方块禁止复制、双箱需成组迁移、单箱/告示牌暂保留源数据并跳过），未直接向目标 `.mcstructure` 注入新实体 NBT。
3. **孤立基岩楼梯反查**：因 5 种 Java 楼梯形状共用同一基岩状态，孤立基岩楼梯反向转换时按歧义处理（严格模式拒绝，`allow_partial` 跳过并保留目标）。
4. **桌面 E2E 回归**：本机 Mac 缺 Playwright Chromium，Windows 桌面测试 `pnpm test:desktop` 交由 GitHub Actions 运行并核实结果。

## 5. Windows x64 本地复测

基于 `b9a32fb`，使用 Node 24.19.0、pnpm 11.24.0、Rust 1.100.1 MSVC 和 WebView2。新增用例使用真实 Release 窗口和临时用户目录。首轮新增用例完成导出校验后，关闭窗口因未保存提示超时。测试改为确认退出测试工程、返回示例后再关闭，产品代码未改动。

| 检查 | 最终结果 |
| --- | --- |
| `pnpm check` | 格式、类型、前端构建、Clippy 通过，Vitest 65 项、Rust 含文档测试 120 项通过 |
| `pnpm test:e2e` | 浏览器 10 项通过 |
| `pnpm build` 和 `pnpm test:desktop` | Windows Release 构建成功，桌面 9 项通过 |
| Archivox 对照 | 从上述固定提交在独立目录重建映射表，与仓库文件逐字节相同。旋转和镜像 10,000 组对照，非预期差异 0 |

新增的 [Windows 桌面跨版用例](../../tests/desktop.spec.ts) 将含水橡木上台阶、Z 轴橡木原木和未映射方块放入三格玻璃结构。严格模式拒绝整批，勾选仅放置可靠部分后替换两格、保留第三格。移除素材、撤销、重做、工程保存和重开后，导出基岩结构并将其作为素材放回 Java 目标。最终解析导出的 Sponge 蓝图，含水、半高、原木轴向、原有玻璃及负坐标偏移全部符合预期。此用例未覆盖所有版本或方块实体，未在游戏客户端加载。
