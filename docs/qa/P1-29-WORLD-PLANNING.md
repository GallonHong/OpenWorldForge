# 世界规划与远景 LOD · Windows 验证

基于主线 `e70440e` 的独立开发分支 `feature/p1-planning-29`。人工指定的范围涵盖可编辑规划草稿、独立河谷预览、Java 蓝图副本与已加载页的远景显示。未更改自动接单轮次。[操作](../EDITING.md#圈山造湖与查看远景) · [接口与样本](../CONTRACTS.md#世界规划草稿-v1-与远景细节)

## 调用与分工

| 负责部分 | 实际路径 | 关键条件 |
| --- | --- | --- |
| 轮廓与权重 | [regions.rs](../../crates/world/src/regions.rs) · [跨页回归](../../crates/world/tests/p129_regions.rs) | 以格边定义轮廓，格心取样。精确轮廓、可控扰动、多尺度扰动共用孔洞与距离规则。锁边有独立 Rust 测试，尚无逐边锁定按钮 |
| 地形、水体与树位 | [landscape.rs](../../crates/world/src/landscape.rs) · [规则测试](../../crates/world/tests/p129_landscape.rs) · [体素生成](../../crates/session/src/landscape_mesh.rs) | 复用 `HeightTile::sample`、`river_valley`、`field`、方块目录和 `render_cached`。工作窗口含一格采样外圈。树位按世界坐标确定，预留区不自动施工 |
| 俯视编辑 | [WorldPlanner](../../apps/desktop/src/world-planning/WorldPlanner.tsx) · [地图与控制点](../../apps/desktop/src/world-planning/plan-map.tsx) | 复用 UI 组件。圈地、扣洞、移动、参数、撤销与草稿保存独立于已打开工程 |
| 远景 LOD | [视口入口](../../packages/viewport/src/index.ts) · [切换和索引](../../packages/viewport/src/lod.ts) · [地表简化](../../packages/viewport/src/lod-surface.ts) | 按每格投影尺寸切换。符合条件的同材质浅起伏 4 × 4 表面可合并，保留两格页边。远景的方向裁剪仅限主颜色通道，拾取复用原始精细面 |
| 会话及集成 | [Tauri](../../apps/desktop/src-tauri/src/world_plan.rs) → [Rust 草稿求值](../../crates/session/src/world_plan.rs) → [客户端](../../packages/client/src/world-plan.ts) → [三维窗口](../../apps/desktop/src/world-planning/WorldPlanStudio.tsx) | 预览不持有当前工程的写入句柄。明确请求副本后复用 Archivox 的 Sponge 编解码及正常打开工程路径，无新增依赖 |

## 样本与结果

- [示例草稿](../../contracts/world-plan.example.json)固定种子 1898。X 和 Z 均从 −64 到 63。北部山脉、西岸森林、湖泊和南岸预留区叠加。精确矩形带孔的独立手算样本得到 1,008 列，分到四页各 252 列。扣除未知列与保护列后有 1,006 列候选。
- 高岸湖盆最初会切出直壁。改为羽化整个开挖落差，一列的最终地面低于水位才放水。固定高岸 Y=80、水面 Y=64、开挖深度 7 的剖面结果为 80、77、74、70、66、62、57。保留原来的深湖作为回归，默认示例移到较高的西岸，水面 Y=80。
- 首版 32 格山高配深湖，含底跨度为 62 层，超出现有 Sponge 输入的 100 万格上限。保留该组合的拒绝测试。新样本山高 28，实测导出并读回 **128 × 58 × 128、391,931 个非空气方块**。读回检查水平偏移、树叶与水，未运行 Minecraft 客户端。
- 在 Windows 隔离桌面 WebView2 软件渲染下，示例轴测共有 182 个已加载页，其中 140 页减少了三角形，主通道计数从 46,314 降到 29,906。放大和手动关闭恢复完整数，复位后重新简化。打开副本后切到俯视，开关 LOD 前后中心拾取材质一致。另用[视口测试](../../packages/viewport/src/lod.test.ts)核对完整命中和正交、透视阈值。三角形计数受视角与窗口大小影响，未测帧率或显存收益。
- 早期桌面用例把复选菜单项定位为普通菜单项而超时，改为 `menuitemcheckbox` 后通过。已关闭该次超时遗留的隔离测试进程，重建成功。

## 复测

`pnpm check` 通过，包含 239 项包测试和 Rust 默认套件。另跑了 4 项俯视编辑用例。两个需外部输入的 Rust 用例分别使用已有 Riverbend 浏览帧及本机生成的街区输入复测通过。构建仍有 Vite 分块体积与静态、动态引用提示。

`pnpm test:e2e` 通过 14 项。`pnpm build` 后的 `pnpm test:desktop` 通过 30 项。更新默认示例并扩大蓝图读回检查后，再构建并通过 [P1-29 桌面用例](../../tests/desktop.spec.ts)。该用例在独立的测试输出目录保留俯视图、三维图和 `river-valley.schem`，不上传游戏资产或本机配置。

```powershell
pnpm check
pnpm exec vitest run apps/desktop/src/world-planning/plan-edit.test.ts
pnpm test:e2e
pnpm build
pnpm test:desktop -g P1-29
pnpm test:desktop
```

## 未覆盖

此版只生成独立的 128 × 128 河谷。默认树形为橡树，城镇预留仅影响自动树木。湖岸风险检查限相邻地表，未模拟三维流体、桥下或地下出口。自然轮廓采用种子扰动，尚未自动拟合整条流域。未接入语音或自然语言规划、已有地图上的任意区域写入、跨窗口流送和全世界远景缓存。副本不反向改变草稿。
