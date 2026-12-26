# P1-17 至 P1-20 · Windows 分支复核

核对时四个 Gemini 分支报告均为 READY_FOR_REVIEW，对应 Codex 核心分支仍为 IN_PROGRESS。各分支尖端的 GitHub windows、desktop 均已通过。下表是独立分支测试，不能代替活动工程的桌面联验。按 [PRD 006](../prd/006-smart-assets.md) 逐轮接入。

| 轮次 | Gemini 界面与工具 | Codex 核心 | 本机专项结果（Node / Vitest） |
| --- | --- | --- | --- |
| P1-17 | `8e7516b` asset-editor | `0d94372` instances | 4 / 4 |
| P1-18 | `00716b4` road-styles | `79143ee` roads | 2 / 4 |
| P1-19 | `926e406` bridge-inspector | `e5fc71c` bridges | 2 / 3 |
| P1-20 | `bc0e68e` district-scenarios | `c10ebb3` district | 3 / 3 |

各 Gemini 提交分别在独立工作树运行 `node --test tools/<模块>/<模块>.test.mjs` 和 `pnpm exec vitest run packages/client/src/<模块>`，合计 11 + 14 项通过。模块名取表中英文目录。四个分支均未改动共享桌面主入口，运行环境仍需由 Codex 接线。

## 接入前的具体检查

1. **实例与母版。** 固定样本已测 S01–S02。将 [实例草稿](https://github.com/GallonHong/OpenWorldForge/blob/8e7516b/packages/client/src/asset-editor/instances.ts) 与 [Rust 升级候选](https://github.com/GallonHong/OpenWorldForge/blob/0d94372/crates/world/src/instances.rs) 对照。草稿会变换坐标，但 `buildOwnedCells` 直接使用原 `b.state`。真实旋转镜像须沿用会话状态变换，加入带朝向的楼梯与含实体结构。验证升级 B 不改 A、删除库记录后离线重开、解除绑定与撤销。
2. **道路断面不一致，阻止直接集成。** 用[小桥样本](../../contracts/smart-bridge.example.json)，外侧左、中、右为 2、9、2，最小车行宽 7，两侧引道及所需长度均为 8。对照 [planBridgeCrossSection](https://github.com/GallonHong/OpenWorldForge/blob/00716b4/packages/client/src/road-styles/cross-section.ts) 与 [Transition::fit / at](https://github.com/GallonHong/OpenWorldForge/blob/79143ee/crates/world/src/roads.rs)。实跑结果如下。让界面消费同一批准的离散断面，补双向、镜像、奇偶宽度和受阻端对照，避免预览和提交采用不同几何。
3. **桥梁核验。** 在 `926e406` 读取本机已有的 [P1-15 两版塔桥](P1-15-WINDOWS.md)。对 Java 目录与基岩归档分别用 `verifyOutputTarget` 收集方块，再传给 [compareJavaAndBedrockTowerBridge](https://github.com/GallonHong/OpenWorldForge/blob/926e406/tools/bridge-inspector/arnis-compare.mjs)。Java 1,042,916 格、基岩 1,048,016 格。两版单一横断面均有 37/37 个水样、最小空气净空 7 格，均保留通行未知。CLI 默认使用合成样本。当前调用给 `assessTowerBridge` 的字段与其实际读取的 `placementLog`、`verifiedComponents` 等不一致，Java 来源评估返回 unverified。接入时按证据传参，不能自动认定组件或通行已验证。
4. **街区输出。** [副本生成器](https://github.com/GallonHong/OpenWorldForge/blob/bc0e68e/packages/client/src/district-scenarios/export-replica.ts) 通过 Archivox 编解码切换风格前后的两份 `.schem`。该结果只验证两个方案，不代表 Java 和基岩分别完成世界导出。S07 还需真实视口、节点和 MCP 共用会话对照。S08 仍需目标格式回读和两版客户端通行记录。

| 测试输入 | 界面草稿 | Rust 核心 |
| --- | --- | --- |
| 桥洞宽 11，北端由近到远第 1–8 格的车行宽 | 7、7、8、8、8、8、9、9 | 7、7、7、9、9、9、9、9 |
| 其余参数不变，桥洞宽 12 | 通过，中心偏移报 0 | 拒绝，HalfBlockShift |

本次未变更上述开发分支及私人存档，未执行 Minecraft 客户端实机测试。
