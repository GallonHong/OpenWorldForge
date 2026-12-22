# 第三方源码与分发声明

## Archivox 蓝图模块

上游为 [ariamather/Archivox 2.0.2](https://github.com/ariamather/Archivox/tree/d3df54cf229ef47166b48de3a71d542ad08c44e6)，固定提交 `d3df54cf229ef47166b48de3a71d542ad08c44e6`，Copyright 2026 ariamather。以下适配源码沿用 Apache-2.0。OpenWorldForge 自研部分继续使用根目录 MIT 许可。

| 本仓库路径 | 上游入口及改动 |
| --- | --- |
| `packages/client/src/archivox/index.ts` | [Sponge 编解码](https://github.com/ariamather/Archivox/blob/d3df54cf229ef47166b48de3a71d542ad08c44e6/packages/schematic/src/index.ts)，保留读写和数据验证，移除汇总所有格式的 exchange 再导出。 |
| 同目录的 `exchange-common.ts`、`sponge-legacy.ts`、`nbt-limits.ts` | [同名上游模块](https://github.com/ariamather/Archivox/tree/d3df54cf229ef47166b48de3a71d542ad08c44e6/packages/schematic/src)。复用坐标、状态、实体处理、旧格式升级和 NBT 读取限制。 |
| 同目录的 `scene.ts` | 摘取上游 packages/core/src/index.ts、parts.ts 和 packages/schematic/src/litematica.ts 的 SceneBlock、ScenePart 和 LitematicaRegion 等类型，隔离整套 Studio 依赖。 |

以上文件加来源及改动标记、改本地导入和排版。未带入上游示例、游戏资源、旧发行包或其他格式映射数据。上游 NOTICE 按原文保留，其中描述的发行内容属于上游项目。

分发时随附 [Archivox 许可](apps/desktop/public/licenses/Archivox-LICENSE.txt) 与 [NOTICE](apps/desktop/public/licenses/Archivox-NOTICE.txt)，以及本次引入的 [NBTify 2.2.0](apps/desktop/public/licenses/nbtify-LICENSE.txt) 和 [mutf-8 1.2.5](apps/desktop/public/licenses/mutf-8-LICENSE.txt) 的 MIT 许可。桌面与 Web 构建从 public/licenses 复制这些文本。后续移植须逐文件补来源、改动及声明。
