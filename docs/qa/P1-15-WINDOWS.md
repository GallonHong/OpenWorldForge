# P1-15 · Windows 集成复测

[本地 MCP](P1-15-MCP.md) · [离线规划器](P1-15-BUILDING.md) · [Arnis 适配层](P1-15-ARNIS.md) · [原始塔桥范围与署名](P1-14-WINDOWS.md)

## 输入与分支

基线 `ecf267d`。Codex `12fedb0`，Gemini `3d88433`，Windows 核验修复 `37bff1d`。Windows 集成只读复用上轮由真实 Arnis 3.6.0 生成的两次 Java 和两次基岩存档。范围为 445×450 格，1 格/米。未重新下载地图，也未将第三方模型、生成世界、缓存或本机日志提交到仓库。

## 逐格核验

```powershell
node tools/arnis/cli.mjs verify $javaWorld --canonical-digest
node tools/arnis/cli.mjs verify $bedrockArchive --canonical-digest
node tools/arnis/cli.mjs diff $javaWorld $otherJavaWorld
node tools/arnis/cli.mjs diff $bedrockArchive $otherBedrockArchive
node tools/arnis/cli.mjs bridge-audit $javaWorld
node tools/arnis/cli.mjs bridge-audit $bedrockArchive
```

以上变量为调用者指定的 Java 世界目录与对应 .mcworld 文件。只比较同版同范围的两次输出。摘要按坐标、图层、方块 ID 和解码后的属性计算。集成修复后用 JSON 编码属性键值对，避免数值 1 与字符串 “1” 混淆，旧摘要须用同一版本重新生成。`level.dat` 会含运行时元数据，不作 OSM 输入指纹。

| 平台 | 区块 / 子区块 | 非空气主层方块 | 坐标、图层和状态差异 | 摘要前 16 位 |
| --- | --- | --- | --- | --- |
| Java | 812 / 19,488 | 1,042,916 | 0 | `f6b952284c5b1067` |
| 基岩 | 812 / 1,260 | 1,048,016 | 0 | `ddf2a769e162e0ea` |

基岩子区块最低 Y 为 −64。真实样本附加层为 0，另用含水楼梯夹具核验附加层。两种平台用的模型不同，不能据这张表推出跨版逐格一致。核验限于已解码的方块，未覆盖容器、移动实体、光照或整个压缩包的二进制等价。Snappy 与非主世界维度仍不在本次通过范围内。

### 伦敦塔桥采样区别

Java 采用 Arnis 建筑条目，基岩使用 3DMR 122。若直接照搬 Java 的 Y=−22 和左右偏移，基岩高架步道各为 0/45。按实际剖面修正后，固定中点 (222,224) 与轴角 22.65°，沿轴 −22 至 22 每米采样。以下三列顺序均为桥面、西侧、东侧。

| 平台 | 三条参考层的 Y | 步道横向偏移 | 各参考层非空气且非水 | 上方连续两格未见方块的表面 |
| --- | --- | --- | --- | --- |
| Java | −52、−22、−22 | −8、+4 | 各 45/45 | 三条均在参考层，各 45 点 |
| 基岩 | −52、−17、−17 | −8、+6 | 各 45/45 | 桥面 −49 共 45 点，西侧 −13 共 44 点及 −14 共 1 点，东侧 −13 共 45 点 |

`axialProfile` 统计固定层，`surfaceSamples` 仅向上搜索 4 格。基岩固定层正上方仍有方块，探测到的表面可能是廊顶，不能证明内部、两岸入口或整段可通行。同一横断面（沿轴 6 格）两版水样均为 37/37，最小净空 7 格。此断面没有侵入候选，其他位置仍有局部铺面问题。只读检查不修改原世界，疑似道路、保护区与墩体保留。不自动把 `landmark_verified` 设为真，未做 Minecraft 游戏内验证。

## 建筑请求与 Windows 桌面

```powershell
pnpm check
pnpm test:e2e
pnpm build
pnpm test:desktop
cargo build --locked -p owf-session --example building_mcp
$env:OWF_TEST_BUILDING = '1'
node --test tools/agent-check.test.mjs tools/arnis/arnis.test.mjs tools/building/building.test.mjs tools/mcp/contract.test.mjs tools/mcp/stdio.test.mjs
```

用实际 stdio 进程接收规划器结果。单窗、双层商铺、拐角铺分别生成 1、15、9 格差异，取消后修订不变。独立审批、重复提交、过期、并发冲突和超限另测。测试宿主操作内存样本，未连接桌面活动工程或真实大模型。

**本机结果**。Windows 合并版 `pnpm check` 通过，前端 81 项，Rust 136 项（含文档测试）。网页端 12 项、Windows 发布构建和真实 WebView2 桌面 11 项通过。专项 27 项通过，包括 4 项协作检查器、17 项地理与建筑规划、6 项请求契约和 MCP 进程测试。以上命令使用已有 Node 24、pnpm 和 Rust 工具链，未新增依赖。
