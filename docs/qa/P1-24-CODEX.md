# P1-24 · 连续笔划与结构交换

视口 `build-stroke.ts` 只记录手势、起笔面和显示候选。`editing::construction` 用已选材质和原修订调用 `build_strokes::plan_stroke`，复用 `owf_world::tools::line`、`Patch`、已有保护与撤销。选区导出重新解析 `selection::Spec`，有孔洞、不可读格、附加层或方块实体时拒绝。Java 调用现有 Archivox `createSchematic → encodeSchematic → decodeSchematic`。基岩复用原生调色板和小端结构编解码，写入后独立回读主层和全 −1 的附加层。原始项目保持未保存或已保存状态。

## Windows 实测

- 在 Y=64 从 X=−2 快拖到 2，往返重复采样。Esc 后仍为 r0，重新拖动只改 5 格，一次撤销回到零，重做、中键取样、Shift 拖动擦除和 B/Q 切换通过。`construction.rs` 的集成测试覆盖中间保护格整笔失败、过期修订、隐藏高度、两版旋转四次回到原状态、矩形选区和孔洞拒绝。
- `cabin_exchange.rs` 从两份真实空工程各画 9 笔。在 [−2,64,−2] 起的 5×4×5 范围内，25 格木地板、28 格石墙、2 格玻璃、10 格相向的橡木楼梯和 35 格显式空气共 100 格。保存重开逐格比较，保留双格门洞。基岩第二工程先填堵门两格，包含空气放置的净变化为 67，一次撤销恢复原字节。
- 在 `OWF_CABIN_FIXTURES=1` 下运行 `cargo test -p owf-session --locked --test cabin_exchange` 可在空的工作区 target 目录生成两份测试工程。用 Windows 编辑器分别重开、导出并加入素材库，Java `.schem` 为 285 字节，基岩 `.mcstructure` 为 1,454 字节。两份新文件重新打开均为 65 个非空气格。各自放进第二个同平台新项目，撤销至 0，重做回到 65。此用例使用完整玻璃块，与 Gemini 的玻璃板离线样本分开。
- 初测发现基岩楼梯存在多种 Java 候选，不能拿反向映射猜方向。改为基岩原生 `weirdo_direction`，保留上下半部与类型。未识别方向不承诺可旋转。

输出限制为一百万格，Java 每轴最多 512，基岩最多 64×384×64。素材库放置另受会话预算限制。不包含游戏内通行测试。

[统一构建、命令和边界](P1-22-28-WINDOWS.md) · [操作说明](../EDITING.md) · [数据契约](../CONTRACTS.md)
