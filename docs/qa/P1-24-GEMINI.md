# P1-24 · Gemini 自由建造、连续笔划与结构副本验收说明

- 基线 `origin/main`：`f2671fce92a8ab85b2dd706e842580733202639d`
- 分支：`feature/p1-24-free-build`

## 1. 模块与调用入口

- 核心：[packages/client/src/free-build/index.ts](../../packages/client/src/free-build/index.ts)
- 桌面组件：[apps/desktop/src/free-build/index.ts](../../apps/desktop/src/free-build/index.ts)
- 离线校验：[tools/free-build/cli.mjs](../../tools/free-build/cli.mjs)

## 2. 必验结果

- `X=-2..2` 快拖（含重复命中点）：去重净变化 **5** 格，**一次撤销**全部复原。
- 拖动经过受保护格、窗口失焦、Esc 取消均零改动；`Shift+1..3` 不抢占机位快捷键；IME 组合态拦截手势；绕 Y 轴旋转正确更新 `facing` / `axis`。
- 自制小屋（10 格带朝向橡木楼梯、2 格玻璃板、中空门洞）：
  - **Java `.schem`**（复用 Archivox）：导出、回读通过，门洞保持空气；
  - **Bedrock `.mcstructure`**（复用 `nbtify` 小端 NBT）：导出、回读通过，`weirdo_direction=0` 保留朝向，门洞保持空气；
  - 解码结果独立放置到第二个工程会话成功。

## 3. 尚未验证项

- 主入口与视口手势接线、Rust 连续笔划事务、Windows WebView2 E2E 与 Minecraft 客户端加载交由 Codex。

## 4. 第 2 版返工 · 稀疏拖动插值、基岩快照映射与显式空气语义

- 复现前现象（`a429893`）：
  1. 仅输入 `[-2,64,0]` 和 `[2,64,0]` 仅产生 `2` 格；
  2. 5×4×5 小屋基岩 `.mcstructure` 原始 NBT 中 `layer0[45]` 为 `-1`（空位而非显式空气）；
  3. 调色板写入了 Java 名称 `minecraft:oak_planks` / `minecraft:stone_bricks`（不在基岩 v18087969 快照内）；
  4. `oak_stairs.states.upside_down_bit` 类型为 `Int32`（应为 `Int8` 布尔字节）。
- 修复内容：
  - `FreeBuildSession.sampleHit` 对 `lastSampled -> at` 做三维整数格连续插值（含起止去重），中间受保护格 `[0,64,0]` 整笔拒绝零写入。
  - `FreeBuildWorkbench` 显式区分“本地预览（待宿主确认）”与宿主已确认写入。
  - `cabin-export.ts` 对齐 `bridge_data.json` v18087969（`minecraft:planks{wood_type=oak}`、`minecraft:stonebrick{stone_brick_type=default}`、`minecraft:glass_pane{}`、`minecraft:air{}`、`oak_stairs.upside_down_bit` 使用 `Int8`），门洞写入显式 `minecraft:air`（索引 45 为非负），未列出坐标保持 `-1` 空位并在导入时区分清空/保留语义。
- 新增独立原始 NBT 断言（直接 `nbtify.read` 对照 `bridge_data.json` `bedrockPalette`）及 `top` 半部楼梯与显式空气/空位覆盖测试。
