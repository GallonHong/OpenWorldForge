Revision: 1
Status: IN_PROGRESS

主线基线 `af18fb8`，分支 `feature/p1-16-terrain-layers`。阶段一交付 [连续高度与跨页求值](../../../docs/qa/P1-16-TERRAIN.md)。`crates/world/src/terrain/layers.rs` 复用 `HeightTile::sample` 和 `Surface`，当前由 Rust 专项测试调用，尚未接入视口或编辑事务。未增加依赖。

- Windows `pnpm check`、地形及图层 9 项通过。T03 通过，T01 的量化地表、水位与接缝已验证。Gemini `637efe6` 在独立工作树通过 7 项转换测试，两种转换结果在 P1-15 桌面测试场地完成取消、应用与撤销。
- 下一阶段处理对象与世界笔触、位置变更的旧新范围、保护与历史，以及平滑、蓝图回读和视口交互。大型模型和游戏客户端均不在本阶段验证范围。P1-16 尚未提交合并。
