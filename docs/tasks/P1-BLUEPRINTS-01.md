# P1-BLUEPRINTS-01 · Archivox 多格式蓝图适配

你负责 Java 结构 .nbt 与 Litematica .litematic 的真实编解码、兼容性检查和独立测试。使用中文。先读 AGENTS.md、GEMINI.md、docs/REUSE.md、docs/research/BUILDINGS.md、docs/research/SOURCES.md、THIRD_PARTY.md 和 docs/tasks/README.md。按其中要求简短说明复用判断后连续完成下列工作，每阶段提交可审查的增量，无需逐项等待确认。

## 分工与分支

- 从 `origin/task/p1-blueprints-01` 创建 `feature/archivox-extra-formats`。只新增 `packages/client/src/archivox/extra/` 内的适配、测试和自制夹具，以及 `docs/qa/P1-BLUEPRINTS-01.md`。只允许在 THIRD_PARTY.md 末尾追加独立的“附加蓝图格式”章节。
- Codex 负责 Sponge .schem、桌面文件入口、导入和导出、Rust 会话、工程保存、UI、统一接线与最终合并。不要碰共用 index.ts、scene.ts、exchange-common.ts、nbt-limits.ts、sponge-legacy.ts、其他包、依赖、锁文件、CI、GitHub 主线和 Codex 分支。
- 优先直接移植 [Archivox 固定源码](https://github.com/ariamather/Archivox/tree/d3df54cf229ef47166b48de3a71d542ad08c44e6/packages/schematic/src) 的 litematica.ts、java-structure.ts。先在仓库外检出该 SHA，阅读上游测试。保留 Apache-2.0、Copyright 和显著修改标记，复用仓库已有许可证、NOTICE 和两个 NBT 依赖。禁止整仓复制、带入上游示例、真实地图、映射库或附加资源。
- 共用基础已在 `packages/client/src/archivox/`。复用 ../index 的 SchematicDocument 和 SchematicSize、../scene 的 SceneBlock 和 LitematicaRegion、../exchange-common 的 BlueprintExportResult、BlueprintExportOptions、坐标与状态函数、../nbt-limits 的有界解压。不得另写 NBT、VarInt、状态解析器或另定义同名结构。接口缺口在报告写明，先以本目录薄适配处理。

## 固定交接接口

在 extra/index.ts 导出两个异步入口，下面是类型签名。所有路径相对 extra/。参数中的方块为文档局部坐标，保留完整状态字符串与可选 entity 字节，不能把 offset 烘焙两次。

```ts
import type { SchematicDocument } from '../index';
import type { SceneBlock } from '../scene';
import type { BlueprintExportOptions, BlueprintExportResult } from '../exchange-common';
export type ExtraFormat = 'litematic' | 'nbt';
export declare function decodeExtra(format: ExtraFormat, bytes: Uint8Array): Promise<SchematicDocument>;
export declare function encodeExtra(format: ExtraFormat, document: SchematicDocument, blocks: readonly SceneBlock[], options?: BlueprintExportOptions): Promise<BlueprintExportResult>;
```

## 十个交付阶段

1. 记录上游版本、调用链、实际改动文件、依赖、许可、可复用范围和原测试结果。先跑本分支 sponge.test.ts 与上游 schematic/test 的 exchange、java-structure 用例建立基线。
2. 接入上游 Java Structure NBT 读取。检查大小端、Gzip 与原始数据支持、DataVersion、负值、尺寸、调色板、位置和不完整结构。保留用户可理解的错误。
3. 接入上游 Java Structure 写出。验证读写读的状态、坐标、方块实体、数据版本。多调色板、普通实体、未指定格、结构空位与未知状态须明确保留、警告或拒绝，禁止静默丢失。
4. 接入上游 Litematica 读取。覆盖多区域、负向轴、负原点、跨长整数位打包、非整 64 位边界及空区域。区分局部坐标、区域坐标与文档偏移。
5. 接入上游 Litematica 写出。保留可表达的区域名、原点、范围、状态、方块实体。不能保留的计划刻、实体、版本或元数据列明警告。重叠区域不得静默覆盖冲突。
6. 做两个入口的只读输入、诊断及版本兼容验证。检测未知格式、重复坐标、越界、损坏位流、超深或截断 NBT、异常体积和解压限额，失败无部分结果。不得绕开现有限额。
7. 复用现有 Sponge 编解码做三格式互操作对照。用原创非对称带方向样本、带水属性台阶、楼梯、模组状态、方块实体和负偏移，逐项比较并报告损失。不要宣称跨版本映射或游戏内兼容。
8. 同一输入分别调用上游固定版本和本地适配器，比较规范化后的输出、警告、拒绝结果。记录至少一个差异或明确给出无差异的样本范围。常规 CI 不依赖本地上游目录，独立对照脚本只能按显式参数加载开发者指定的上游。
9. 固定种子做至少 1,000 组小规模随机往返，含非对称尺寸、边界位宽和偏移。另测中型稀疏、密集样本读写时间和内存，报告环境与最坏样例。较慢任务用独立命令，默认测试保留代表性回归。
10. 给出真实可编译调用示例、格式能力矩阵、异常样例、后续接线建议、署名和验证记录。明确哪些实现直接复用，哪些是新增适配。仅提交自己的功能分支。禁止为了通过测试修改主线预期。

## 验收

Node 24，pnpm 11.24.0。根目录运行 pnpm install --frozen-lockfile、pnpm typecheck、pnpm exec vitest run packages/client/src/archivox、pnpm check:web、git diff --check origin/task/p1-blueprints-01...HEAD、git diff --stat origin/task/p1-blueprints-01...HEAD。具备 Rust 环境再跑 pnpm check。报告实际通过、失败和未运行项。最后 git push -u origin feature/archivox-extra-formats，交接完整 SHA、测试命令、限制与接入路径，不自行合并或强推。
