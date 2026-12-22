# P1-RES-01 · 资源索引与方块状态解析

从 `origin/task/p1-res-01` 新建 `feature/resource-resolver`。基线包含 P1-05 和 WORLD-02。团队目标是给同一个区块切换 Java / 基岩版纹理后，拾取和世界数据保持不变。连续完成以下四个里程碑，每步附测试与提交。

## 职责与接口

Codex 维护归档与文件夹输入、资源包界面、基础同名回退、GPU 纹理数组、六面 UV、网格与最终集成。Gemini 负责从已有只读资源索引解析模型和纹理引用。无需再解压文件、读本地游戏目录、解码 PNG 或编写另一套渲染器。

读 [AGENTS.md](../../AGENTS.md)、[架构](../ARCHITECTURE.md)、[预览契约](../CONTRACTS.md)和 [types.ts](../../packages/client/src/resources/types.ts)。仅新增 `packages/client/src/resources/resolver.ts`、`packages/client/src/resources/resolve/` 下的实现与测试、`packages/client/src/resources/resolver.test.ts` 和 `docs/qa/P1-RES-01.md`。不改类型文件、入口、依赖、锁文件、UI、Rust、CI 或其他任务的文件。

导出 `export const createResolver: CreateResolver = ...`。输入是从高到低排列的 PackSource，已按包根去除外层目录。paths 保留原始相对路径，read 异步返回字节或 undefined。每次创建对应独立缓存。resolve 返回的 pack 必须为输入的 key，path 必须是真实存在的 PNG 路径，turns 为从该面正面看顺时针 90° 的次数。无可靠结果返回 undefined 供调用方回退，禁止捏造文件。面序固定为西、东、下、上、北、南。

## 1 · 统一索引与资源覆盖

- 构造大小写敏感的逻辑路径索引，分离 Java 命名空间和基岩版别名。仅访问输入清单，不访问网络、磁盘、绝对路径或包含 ..、反斜杠、协议头的引用。
- 同版按每个资源路径独立覆盖。高优先级只替换 PNG 时仍能复用低优先级的模型。多版本混排先尝试优先级高的可用映射。文件损坏、缺失、歧义要有来源可追踪的去重诊断，避免无限增长。
- 同一来源同一路径只读一次，合并并发读取；切换包顺序后创建新实例不得沿用旧索引。限制单 JSON 大小、模型继承深度、引用层数和变体展开量。解析输入以 unknown 开始，不使用 eval。

## 2 · Java 状态到六面纹理

- 解析 assets/<namespace>/blockstates、models/block 和 textures/block。覆盖默认及属性 variants、多个条件、布尔值、数字值、multipart 常用 AND/OR、parent 继承与 #变量链。拒绝循环引用。加权多选无坐标时采用稳定的代表项并报告近似。
- 支持 cube_all、cube_column、cube_bottom_top、cube 和完整立方体 elements.faces，解析 x/y 直角旋转、面 UV rotation、可表达的 uvlock、tintindex。区分纹理路径的默认命名空间和显式命名空间。用原木横放、草方块、朝向熔炉和自定义方块作验收。
- 非整块、复杂 UV 裁切或无法唯一映射的模型保留诊断并安全回退。不要为此引入几何生成代码。

## 3 · 基岩版资源映射

- 支持 manifest.json、blocks.json、textures/terrain_texture.json。处理带命名空间和原版短名、全表面、up/down/side 与六面单独引用、字符串路径、textures 对象、数组与常见 variations。支持省略 .png 扩展名。
- 不对缺行为包定义的自定义几何作猜测。针对需要行为包、无法解析的 TGA、仅有动画或缺图的情况给出可定位的提示。可用普通 PNG 时仍应解析首帧来源。
- 当两个包只覆盖部分面时按面回退，保留实际 PNG 来源。测试覆盖顺序交换、同名别名、跨命名空间和缺资源。

## 4 · 交叉验收

用 Vitest 和手写的最小内存 PackSource 构造自有样本。逐面断言 pack、path、turns 和 tint。加入畸形 JSON、目录逃逸、父链和变量环、重复并发请求、空包和缺资源。用至少 1000 个状态验证重复解析稳定性，记录读取次数、缓存命中和耗时口径。不要设与机器相关的耗时断言。不要提交游戏资产、用户包或私有路径。

在仓库根目录使用 Node 24、pnpm 11.24.0，执行 `pnpm install --frozen-lockfile`、`pnpm check:web`、`git diff --check` 和 `git diff --cached --check`。有 Rust 环境再运行 `pnpm check`。用 `git diff --stat origin/task/p1-res-01...HEAD` 确认范围。推送自己的工作分支，不合并或强推。提供提交号、接口示例、测试结果、已知例外和给 Codex 的接入说明。
