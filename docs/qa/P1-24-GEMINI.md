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
