# P1-BLUEPRINTS-01 质量与验收报告

- 任务：Archivox 多格式蓝图适配（Java Structure `.nbt` 与 Litematica `.litematic`）
- 分支：`feature/archivox-extra-formats`（基线 `origin/task/p1-blueprints-01`，包含 `18cae086ccf6dc50e7f97d528f1ca45f462e22e6`）
- 上游参考：[ariamather/Archivox 2.0.2](https://github.com/ariamather/Archivox/tree/d3df54cf229ef47166b48de3a71d542ad08c44e6)（固定提交 `d3df54cf229ef47166b48de3a71d542ad08c44e6`，仓库外检出目录 `../owf-archivox-ref`）
- 责任分工：本分支仅新增 `packages/client/src/archivox/extra/`、`docs/qa/P1-BLUEPRINTS-01.md`，并在 `THIRD_PARTY.md` 末尾追加“附加蓝图格式”章节。Sponge `.schem`、桌面文件入口、Rust 会话与最终合并由 Codex 负责。

## 1. 阶段 1 · 复用判断与基线记录

### 已有实现与边界

- 本地共享模块（直接复用，未修改）：
  - `packages/client/src/archivox/index.ts`：`SchematicDocument`、`SchematicSize`、`createSchematic`、`decodeSchematic`、`encodeSchematic`
  - `packages/client/src/archivox/scene.ts`：`SceneBlock`、`LitematicaRegion`
  - `packages/client/src/archivox/exchange-common.ts`：`BlueprintExportOptions`、`BlueprintExportResult`、坐标/状态/实体/NBT 工具与限额校验
  - `packages/client/src/archivox/nbt-limits.ts`：`MAX_SCHEMATIC_FILE_BYTES`、`checkNbtByteLength`、`inflateSchematic`、`checkJavaCompound`
- 上游参考入口与取舍：
  - 移植 `packages/schematic/src/java-structure.ts` → `packages/client/src/archivox/extra/java-structure.ts`（Apache-2.0，保留 Copyright 与显著修改标记）
  - 移植 `packages/schematic/src/litematica.ts` → `packages/client/src/archivox/extra/litematica.ts`（Apache-2.0，保留 Copyright 与显著修改标记）
  - **明确排除**：不带入上游 `java-catalog.ts`、`data/java-1.20.1.json` 映射表、上游示例、夹具、真实地图或附加资源。因此涉及原版方块状态表校验处改为原样保留语法合法状态并给出显式警告。
- 现有依赖（零新增）：复用 `nbtify@2.2.0`、`mutf-8@1.2.5`，许可文本复用 `apps/desktop/public/licenses/{Archivox-LICENSE,Archivox-NOTICE,nbtify-LICENSE,mutf-8-LICENSE}.txt`。

### 基线测试结果

- 环境：macOS 26.6（arm64），Node `v24.18.0`，pnpm `11.24.0`（上游参考仓库 `11.25.0`）。
- 本地 `pnpm install --frozen-lockfile`：通过（4.4s）。
- 本地 `pnpm exec vitest run packages/client/src/archivox/sponge.test.ts`：**2 passed, 0 failed**（13ms）。
- 上游 `node --test packages/schematic/test/exchange.test.mjs packages/schematic/test/java-structure.test.mjs`：**12 passed, 0 failed**（188.509ms）。
