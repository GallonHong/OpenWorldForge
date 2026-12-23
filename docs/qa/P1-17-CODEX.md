# P1-17 · 关联实例 Windows 集成

接入 `LibraryDrawer` 和 `AssetPanel` 的精确版本载入，复用 `PartTreePanel`、Archivox 蓝图输入输出及 `Editor::run`。`crates/session/src/editing/linked.rs` 通过现有放置变换得到完整目标，调用 `crates/world/src/instances.rs` 三方比较。应用时只改未被覆盖的实际差异，元数据和方块历史同步。契约和限制见 [编辑契约](../CONTRACTS.md) 和 [操作说明](../EDITING.md)。

- `pnpm check` 通过，Vitest 97 项，Rust 158 项含文档测试。`node --test tools/asset-editor/asset-editor.test.mjs` 4 项通过。`pnpm test:e2e` 14 项、`pnpm build` 和 `pnpm test:desktop` 16 项通过。前端发布构建有分包体积提示。
- S01 以共用小桥验证一次导入两份、只标一份与未确认标注排除。S02 在 Windows 发布构建用自制两格母版放置 A、B，框选 A 塔顶和灯并锁定，将塔顶手改成金块。取消一次升级后仅把 B 从石砖升到玻璃，解除关联再撤销。删除库记录，另存、重开、撤销与重做，导出重新读出金块、海晶灯、玻璃和海晶灯。
- [Rust 会话回归](../../crates/session/tests/linked.rs) 另验跨负页的旋转镜像落点、手改冲突坐标、保护、版本不匹配、移除缓存、旧令牌、锁定保留与历史重放。第一次桌面专项在完成断言后因测试工程未保存触发关闭确认，已让测试先确认离开自己的临时场景，复跑通过。
- 未实现占地改变、拆分与整实例移动。遇方块实体或附加层请使用原有普通放置。没有用实际塔桥世界、第三方扫描件或 Minecraft 客户端验证此轮操作。
