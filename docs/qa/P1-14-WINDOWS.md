# P1-14 · 伦敦塔桥 Windows 实测

[地形测试](P1-14-TERRAIN.md) · [Gemini 原始测试与限制](P1-14-ARNIS.md) · [适配层](../../tools/arnis/cli.mjs)

本轮集成地形 `0320c33`、地理输入 `4c72b0b` 及 Windows 修复 `3907f46`。Windows 从 [Arnis 00ca325c](https://github.com/louis-e/arnis/tree/00ca325cf42482c992eb1d1af2af701b695987d3) 用 `cargo build --release --locked --no-default-features` 构建，探测到 3.6.0，153 个参数。首次编译有上游未使用项等警告，退出码为 0。没有将上游代码、二进制、地图、模型、私人路径或生成存档上传至本仓库。

## 复现

准备空输出目录，将外部二进制的绝对路径赋给 PowerShell 的 `$bin`，将仓库外工作目录赋给 `$lab`。以下命令从 OWF 根目录运行。联网获取一次 [OSM 实际范围](https://api.openstreetmap.org/api/0.6/map?bbox=-0.07855,51.50352,-0.07213,51.50756) 为 `tower.osm`，核对 [way 378541210](https://www.openstreetmap.org/way/378541210) 的 `wikidata=Q83125` 和 `3dmr=122`。本次文件 2,193,963 字节，SHA-256 为 `da76434f64b74d904159c560dcd2b6dc409591ed9566ada7ac4a75823b293997`。实时数据可能不同。使用独立缓存，通过 [3DMR 元数据](https://3dmr.eu/api/info/122) 与 [GLB](https://3dmr.eu/api/model/122) 取得模型 122 修订 4，文件分别放在缓存根下 `arnis/3dmr/122.json` 和 `122.glb`。不预置时也可先由上游联网预热，再检查实际缓存。

```powershell
$env:ARNIS_CACHE_ROOT = Join-Path $lab 'cache'
$bbox = '51.50352,-0.07855,51.50756,-0.07213'
$osm = Join-Path $lab 'tower.osm'
$warm = New-Item -ItemType Directory -Path (Join-Path $lab 'prewarm')
node tools/arnis/cli.mjs probe --bin $bin
& $bin --file $osm --bbox $bbox --output-dir $warm.FullName --scale 1 --mode geo-only --projection local --ground-level -62 --christmas off --overture=false --canopy-height=false --measured-heights=false --measured-trees=false --measured-roofs=false --prewarm | Out-Host
foreach ($case in 'java','bedrock','control') {
  $format = if ($case -eq 'bedrock') { 'bedrock' } else { 'java' }
  $skip = if ($case -eq 'control') { 'true' } else { 'false' }
  node tools/arnis/cli.mjs run --execute --bin $bin --input $osm --bbox $bbox --preset tower-bridge "--no-3d=$skip" --offline=true --mode geo-only --format $format --timeout-ms 300000 --output-dir "$lab/$case" --manifest-out "$lab/$case.json"
  if ($LASTEXITCODE) { throw "Arnis failed for $case" }
}
```

预热必须完成，特别是 ESA WorldCover。Windows GUI 子系统的程序直接在终端启动有时不等待，实测使用 Node 子进程等待预热完成并捕获标准输出。取 445×450 格，1 格/米，原点在西北，平坦地面 Y=−62。本次范围比内置小样本大，覆盖两侧桥头。使用当代地理数据，没有重建历史街区。

## 从存档取证

| 运行 | 真实生成与读回 |
| --- | --- |
| Java 3D | Arnis 报告放置 Q83125 的专用建筑条目，80,430 格。812 区块、19,488 子区块、1,042,916 个非空气格、173 种 ID。两次生成统计摘要均为 `98b76fd07dc98798f03765d5b9cc27842916e1a1fb2875790e814137188adb7b` |
| Java 关闭 3D | 同一 OSM、缓存、比例、地面与范围。812 区块、1,040,831 非空气格、165 种 ID。全区按坐标比较方块 ID 有 103,642 格不同。该开关也影响其他道具，不能把整个差值归为桥体 |
| 基岩 3D | 日志确认 3DMR 122，42,880 格。两次归档结构摘要一致。14 个 ZIP 条目、9 个 db 文件，StorageVersion 10，出生点 [222,−59,224]。尚未逐格解码 LevelDB，保留 `subchunkDecoded: false` |

用 [decodeMcaBuffer](../../tools/arnis/verify.mjs) 加 `collectBlocks: true` 读 `region/r.0.0.mca`，按 [X,Y,Z] 和 ID 比较，未计方块属性。Java 的两处塔身在 (236,190) 与 (204,266) 的 Y=−58 有实心墩，Y=0 有塔身。两侧桥头 (274,100) 与 (167,356) 在 Y=−40 可见安山岩。以 (222,224) 为中心，向南轴 `(−sin θ, cos θ)`，右侧横向 `(cos θ, sin θ)`，θ=22.65°，坐标四舍五入。

- 沿轴 −22 到 22 米每米采样。横移 0 的 Y=−52 桥面、横移 −8 和 4 的 Y=−22 两条步道各有 45/45 非空气采样。中心桥面为磨制深板岩。抽样不能证明全程可走。
- 沿轴 6 米，横向 −18 到 18 米的 37 个样点 Y=−62 均为水，上方最少连续 7 格空气。其他位置有局部灰色铺面侵入水面，待查桥面与河道优先级。未验证整段通航。
- 桌面真实 WebView2 依次打开区块 (14,11)、(13,14)、(12,16)，3×3 邻域分别显示 28,930、12,626、29,208 格。工程保持 r0，原文件前后字节相同。全景预览为读回 ID 的独立诊断配色，未模拟透明、台阶等细节。没有进入 Minecraft 客户端。
- 适配层按真实日志区分专用建筑条目和 3DMR，未取得日志时保留未知。只有分项证据齐全才能确认完整还原。`outputDigest` 是摘要，不能证明逐格相等。大区域改为逐项合并，另用 147,456 格夹具验证不会超过 JS 参数上限。

## 来源与交付

Building data by the Arnis project. [建筑数据条款](https://tiles.arnisproject.com/entries/v1/TERMS.txt)独立于源码，生成世界保留原始照片署名。地图 © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright)。[ESA WorldCover 2021 v200](https://esa-worldcover.org/en) 使用 ESA WorldCover consortium 处理的 Copernicus Sentinel 数据。第三方模型和数据条款见[上游声明](../../tools/arnis/NOTICE.md)。

Windows 专项执行 `node --test tools/agent-check.test.mjs tools/arnis/arnis.test.mjs`（4+8 项）和 `cargo test --locked -p owf-world --test terrain`（5 项）。全量执行 `pnpm check`、`pnpm test:e2e`、`pnpm build`、`pnpm test:desktop`。
