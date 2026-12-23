# P1-14 · Codex 地形核心

分支 feature/p1-14-terrain，报告 .agents/reports/codex/P1-14.md。按 [轮次](../rounds/P1-14.md)与[坐标契约](../contracts/P1-14.md)执行。职责在 crates/world/src/terrain.rs、lib.rs、现有工具的必要共享函数、crates/world/tests/terrain.rs、crates/session/examples/terrain_tile.rs、tools/terrain/、docs/qa/P1-14-TERRAIN.md。Gemini 负责独立 Arnis 客户端与真实地理样本。

- 复用 page_offset、grid、Box3i、现有 64 位种子工具、Archivox Sponge 编解码。先看 TerrainForged Tile / Steepness、Tectonic 采样规则和 Arnis 的高程处理。仅做源码对照的部分单独记载。
- 有界按需采集带外圈的二维高度列，区分未知、固体、水面，支持负原点、坡度和页级输出。世界采样函数与分块顺序无关，检查极端坐标、预算和取消。
- 用可重放的程序化河谷样本验证分块、跨页与无重复写入。通过已有编码器产出可打开的 .schem 并解码核验。不得写入玩家存档或提交二进制样本。可视化只用现有编辑器，本轮不改 UI、MCP 或正式存档格式。
- 测试包含非方形契约样本、负边界、不同分块尺寸、反向调度、未知邻居、真实 64 位种子区分与越界。报告命令、实测结果与限制。
