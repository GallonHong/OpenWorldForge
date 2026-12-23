# P1-14 · 跨页地形与河谷样本

[任务](../../.agents/tasks/P1-14-codex.md) · [地形列契约](../../.agents/contracts/P1-14.md) · [研究记录](../research/TERRAIN.md)

## 离线复现

在仓库根目录使用 Node 24、Rust 和已安装的工作区依赖，目标文件必须尚不存在。输出仅写入指定的新文件。第一次编译可能需要获取 Cargo 依赖。

```sh
cargo test --locked -p owf-world --test terrain
node tools/terrain/river-valley.mjs target/River-Valley.schem 1898 full
node tools/terrain/river-valley.mjs target/River-Bend.schem 1898 small
```

在桌面版使用「打开世界」选择大样本。小样本也可在现有工作副本的「放置素材」里导入、预览并提交。大样本包围盒体积超过 65,536 格，不适合作为一次粘贴的素材。生成参数目前只在命令行提供。示例种子 1898 仅决定地形，与历史年代和真实地理无关。

| 样本 | X × Y × Z | 世界原点 | 非空气格 | 云杉 | 预览网格页 |
| --- | --- | --- | ---: | ---: | ---: |
| River-Valley | 144 × 46 × 112 | [-73,56,-57] | 371531 | 81 | 218 |
| River-Bend | 40 × 25 × 32 | [-20,56,-16] | 13734 | 11 | 16 |

## 设计与复用

- [HeightTile::sample](../../crates/world/src/terrain.rs) 接收世界坐标回调。外围一圈只参与采样和计算四邻地面最大落差。列顺序按 X 最快，分区输出复用 Box3i::iter_canonical 和已有负坐标分页。不复制三维网格；独立表示未知、地面与水面。预算计入外圈，任一读取出错、超预算、外圈溢出或取消即不返回部分结果。
- [示例](../../crates/session/examples/terrain_tile.rs) 使用现有工具层的 splitmix64 和 WeightedPalette，按 32 × 32 核心分区、尾块裁剪。地面规则为演示用世界坐标插值山脊、弯曲河道和 Y=62 定水位。树木和表层装饰仅供样本展示，边缘树冠和材质不作为地形列接缝保证。
- [转换入口](../../tools/terrain/river-valley.mjs) 调用仓库已移植的 Archivox createSchematic、encodeSchematic、decodeSchematic，按坐标逐格比较状态，通过 schematicInput 生成 OWS1 后调用 Editor::open 检查真实网格。小样本还在内存中的示例场景调用 import_asset、放置预览、提交及撤销。
- 已检查 TerrainForged f623776a 的 Tile 和 Steepness、Tectonic 7968155 的 raw_continents、Arnis 00ca325c 的高程后处理。这些用于边界和数据语义对照，未引入其代码、地理数据或素材。未添加依赖。

## 实测范围

Windows 上运行 pnpm check，69 项 Vitest、134 项 Rust 含文档测试通过。5 项地形测试包括非对称负坐标样本、未知邻居、极端高度、预算与取消、种子高位变化。73 × 51 区域按九个不等尺寸分区逆序采样，地面、水位、最大落差逐列与一次采样相同，未重复或漏列。

两份生成文件均经现有 Windows P1-12 Release 的 WebView2 窗口打开并切到轴测视角。小样本 13,734 格放置、提交和撤销经 Rust 会话调用验证。未运行完整桌面套件或 Minecraft 游戏客户端。当前未提供地形笔刷、真实 DEM、河流流域模拟或整世界输出。
