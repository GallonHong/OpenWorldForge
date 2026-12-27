# 完整世界俯视地图与三维远景专项记录

本轮在 `integration/editor-productization` 的共享编辑树上使用合成输入。覆盖 [PRD 008](../prd/008-world-import-and-editing.md) 中 W04a、W04b 的数据、几何与部分预算检查。桌面联验另计。

## 调用与保护边界

- [Rust 后台窗口](../../crates/session/src/world_browser/background.rs) 沿用 `world_surface` 的来源令牌、取消代次和 3 × 3 区块请求。可选 `profile: true` 对已读取区块附加 `bands?: number[]`。每四项依次为 X 最快的列号 `x + 16*z`、底 Y、顶 Y、当前窗口调色板号。高度含两端，同列自下向上，空气与隐形标记不入列。单区块超过 8,192 段则省略整个简模，仍可读取原始顶面。不将缺失区块填成平地。前景 `world_window` 拒绝该标志，背景读取不能替换提取或编辑使用的前景凭据。
- [地图接入](../../apps/desktop/src/world-browser/SurfaceSurvey.tsx) 调用 `useSurfaceSurvey(session, center, busy, {changed, revision, packs})`。其中 `changed` 是 Rust 世界工程当前生效的绝对格和状态列表。稀疏变更按区块、列、Y 分组，只丢弃真正改变的块。删屋顶后从原始列恢复下层，撤销时重新核对来源。另一种接入方式使用 `overrides(x,y,z)` 和闭区间 `dirty`，无范围时整层失效。换来源重建控制器，换资源栈清除衍生色与网格。
- [地图](../../apps/desktop/src/world-browser/overview.ts) 先画索引、区块及 4 × 4 格色块，再按每格一像素覆盖当前焦点周边。使用相邻区块高差与西北侧最多 12 格的投影。网格、热区、标注、明暗独立开关。高清层用已有材质解析器、候选顺序和贴图解码，取顶面首帧透明度加权色。灰度面按草、叶、水着色，缺图回退图例色。远距离未精化的概要保持原始概览色。
- [缓存](../../packages/client/src/world-browser/surface-store.ts) 继续使用来源指纹、主世界及区域键。新高清磁盘缓存最多 8,192 个槽，每槽保存一个区块的原始顶面高度和 RGB，数值数组合计上限 16 MiB，另有键和数据库开销。复核完整键与坐标，碰撞仅导致回源。工程修改与资源包色不写入底图检查点，简模不由磁盘像素推断。索引缓存无法读取时仍可回源。
- [三维接入](../../apps/desktop/src/world-browser/WorldHorizon.tsx) 调用 `useWorldHorizon(viewer, view, atlas, enabled)`。共享主相机和精细窗口，切到地下剖层即隐藏地表远景。同一 `view` 重新加载精细模型后调用返回值的 `refresh()`。正交和透视按每格投影像素切换，缩至 3.5 或以下简化，放至 4.5 或以上还原。远景合并相接的同高面与亚像素材质变化，保留上下分离的实心段及暴露的侧面和底面。相邻区块到达或丢弃后按相邻列重新裁面。
- 三维简模永远不进入普通拾取、框选、编辑、提取、导出和阴影目标。显式 `horizonPointAt` 仅用于加载目标坐标。只读视口随后在原屏幕位置用 `pickBlockAt` 重新拾取。精细预览未就绪或重拾未命中时没有可编辑命中。
- 默认视距半径 12 区块，可选 4 至 32。默认缓存 64 MiB，可选 16 至 256。预算的 50% 给高度、颜色及实心段，12% 给合并面，38% 按每四边形两份 248 字节估算聚合几何与显存，另有 80,000 面上限。诊断中的缓存值不含精细窗口、JS 对象、数据库、图像、临时转换、驱动开销和进程其他内存。过密片留空并提示，移近后以精细窗口为准。

## 可复测结果

运行以下专项命令。测试使用自制的层叠高架、水面、负坐标、资源色以及前后台读取样本。

```powershell
cargo test --locked -p owf-session --lib world_browser::
cargo clippy --locked -p owf-session --lib -- -D warnings
pnpm exec tsc --noEmit --pretty false
pnpm exec vitest run packages/client/src/world-browser/world-layers.test.ts packages/client/src/world-browser/desktop.test.ts packages/client/src/world-browser/survey.test.ts packages/viewport/src/world-lod.test.ts packages/viewport/src/horizon.test.ts packages/viewport/src/lod.test.ts apps/desktop/src/world-browser/scene-horizon.test.ts --reporter=dot
```

Rust 7 项、Vitest 7 个文件共 41 项通过。专项运行时 TypeScript 和会话库 Clippy 通过。包含跨零坐标桥底、桥下水面、侧向无阻挡射线、跨页去内面、未知区块、普通射线隔离、聚焦窗口换代、迟到结果、过期来源键、低预算回收、资源包替换、局部修改及撤销。

| 合成输入 | 结果 |
| --- | --- |
| 同一高架视野，虚拟边界 1,024² 与 4,096²，半径 12 区块 | 各取 625 个区块，精细 3 × 3 以外各 616 块简模，共 7,692 三角形，面缓存各 107,688 字节 |
| 相同视野冷构建一次，含合成列和 CPU 合并面 | 本机一次分别为 196.84 与 170.81 ms。无真实文件、GPU 或浏览器帧，耗时随运行环境波动 |
| 大边界两点相隔 2,048 格，往返 10 次 | 两处和原中心三处的面缓存稳定在 323,064 字节。逐项比较已返回同一缓存实例 |
| 独立调度器，2 处 5 × 5 区块，往返 10 次 | 共读取 10 个合成后台窗口，首次覆盖两处后稳定在 512,200 字节。一次测得热调度 P95 为 0.17 ms |
| 4 MiB 预算下逐次投递 841 个区块 | 旧块被回收，焦点仍有分层，计量不超配额，关闭后归零 |

## 仍需桌面联验

虚拟边界测试仅验证局部访问与缓存增长，未生成 4,096² 个实际存档方块。本专项未启动可见窗口，未使用私人地图，未测实际 Java 与基岩大存档的冷启动、首个可拾取画面、跨窗飞行帧时间、跳转 P95、峰值进程内存、真实显存或数据库文件体积。桌面应分别检查两种格式的高架飞行、地下剖切、主编辑视口重新拾取、修改后地图回看、撤销和资源包切换，并在相机不动时开关 LOD 比对近景世界格与写入目标。远景使用体素色与实心轮廓，楼梯、门窗、透明层的逐面外观由精细窗口提供。

## 高清地图与实测计时补充

近距底图现在从当前资源栈的顶面首帧保留 8 × 8 采样。地图大于等于 8 CSS 像素/格时绘制 8 × 8，大于等于 3 时绘制 4 × 4，远看使用每格平均色和分级概览。局部纹理画布像素预算为 12 MiB。资源缺失时按地表 ID 给出草木、混凝土、路面标线、水面、砖石等参考色。只有已知的真实高度参与阴影和坡面计算。地图不模拟透明层的逐层折射、生物群系混色或材质动画。默认概览色缓存键已切换到 `aerial-1`，旧色表不会以当前配色的名义恢复。

在地图工具栏点「诊断」展开补图进度、失败原因、暂停、取消、定位和重试。已知区域的读错和不支持单独标识，定位缺页优先找距当前位置最近的失败块。重试重新核对来源索引并跳过已读取块。网格、标注与热区分别切换，标注包括出生点、书签、定位环和区域文字。三维与地图之间切换保留热区开关。

从 `[data-surface-done]` 读取以下运行时指标。每个 DesktopWorld 单独计时，取消或失败窗口不计为成功。

| 属性 | 起点与终点 |
| --- | --- |
| `data-open-ms` | 开始建立世界来源至原生索引打开成功 |
| `data-first-window-ms` | 开始建立来源至第一个前景窗口返回 |
| `data-first-map-ms` | 开始建立来源至首个带图集的 Canvas 地图绘制提交 |
| `data-first-mesh-ms` | 第一个成功的三维窗口请求至解析出预览，不含 GPU 上传 |
| `data-last-window-ms`、`data-jump-count`、`data-jump-p95-ms` | 首窗后的成功窗口读取，P95 取最近 32 次 |
| `data-map-p95-ms` | 最近 64 次地图 Canvas CPU 提交时长的 P95 |
| `data-hd-bytes`、`data-hd-tiles`、`data-hd-pending` | 当前高清层估算字节数、瓦片数和待载窗口数 |

追加 `packages/client/src/world-browser/map-pixels.test.ts` 到上方 Vitest 命令后共 8 文件 46 项通过，另运行 `cargo test --locked -p owf-formats --test legacy_anvil` 6 项通过，覆盖 DataVersion 2730 与其他区块混读、错误片隔离。模拟取消、长距离移焦及缺页恢复时，已经成功的格子不重计。上述读数入口不代表已经测量真实客户端帧率。