# P1-28 · Gemini 验收记录（街区生成、道路改线与局部重算）

- 分支：`feature/p1-28-district-graph`
- 基线 `origin/main`：`f2671fce92a8ab85b2dd706e842580733202639d`
- 对照契约：`.agents/contracts/P1-28.md`、`contracts/smart-bridge.example.json`、`docs/prd/009-world-planning.md`（D05–D08、G01–G04、S07）

## 已测场景与样本

1. **D05 共用小桥 13→11→13**：验证车行道离散过渡 `[7, 7, 7, 9, 9, 9, 9, 9]`、两侧各 2 格步道、桥下水面与净空、塔楼与锁定路灯 `owf:lamp_gas` 原样保留；引道缩短为 2 格时返回 `infeasible_bridge_approach` 并回退至旧桥快照。
2. **D06 双地块共享唯一通道与门宽**：首栋未锁定阻塞通道时自动回退至 `north-alt-clear` 并记录 `backtracks`；首栋已锁定时返回 `shared_access_conflict` 并支持回退；29 格立面可行、30 格立面返回 `even_facade_center_conflict` 不擅自移动门洞。
3. **D07 道路东移 +12 与山脊西移 -32**：旧 `generator` 路格被清理，保护门廊 `[-17, 64, -1]` 与远处手工树 `[36, 64, 18]` 逐格不变，跨页实例 ID 唯一；仅改铺装材质/配色时 `plot_siting` 缓存命中且建筑锚点零变化。
4. **D08 确定性与并发守卫**：整区、正序分区、乱序/逆序分区与清缓存重跑的方块、归属、实例 ID、冲突与锚点逐项一致；旧请求（`generation=4 < 5`）标记 `stale_generation` 并丢弃，取消请求 `recordHistory: false`。
5. **边界与输入校验**：缺失必填字段返回 `missing_inputs` 与具体缺项；允许写入越界返回 `write_out_of_bounds` 并整笔回退。

## 未验证项（待 Windows Codex 接入）

- Rust 世界引擎集成、正式版本化 IPC、主入口 `main.tsx` 挂载、Windows WebView2 E2E 与 Minecraft 实机验证。

## 第 2 版返工 · 消费已批准引道切片契约（移除重复过渡算法与硬编码）

- 复现前现象（`bb500c1`）：`fitBridgeTransitionWidths(11,7,8)` 返回 `[7,7,9,9,9,11,11,11]`（与已批准 `[7,9,9,9,9,11,11,11]` 不一致）；延长引道 `9→7@12` 会继续拉伸过渡段；且 `9→7` 存在硬编码特判。
- 修复内容：删除重复过渡公式与生产样本硬编码，改由 `consumeApprovedBridgeTransition` 消费已批准引道切片契约（`APPROVED_BRIDGE_TRANSITIONS` 静态夹具或显式注入的 `bridge.approvedTransition`）；校验奇偶偏移（`half_block_shift`）、短引道（`short_approach`）、未批准组合（`missing_approved_slice`）以及延长引道超出 `requiredApproach` 后保持外宽不拉伸。
- 新增回归：`9→7`、`11→7`、延长引道 `12`/`10`、奇偶冲突、短引道、未批准组合，以及 `11→7` 下整区/乱序/清缓存重算一致。
