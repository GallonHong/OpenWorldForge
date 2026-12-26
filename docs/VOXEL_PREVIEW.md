# P1-05 · 查看本地世界和结构

## 如何试用

1. 桌面版选择“打开世界”。Java 版选择存档中地形目录 `region` 下的 `r.x.z.mca`，不要选择实体或兴趣点目录。基岩版选择结构方块导出的 `.mcstructure`。没有文件时可选“场景 → 体素示例 · 石门遗址”。浏览器只提供随仓库发布的示例快照。
2. Java 区域默认选文件内最靠近局部 (16,16) 的已有区块，加载同文件内周围最多 3 × 3 个区块。右侧“中心区块”可以更换位置。列表坐标根据标准区域文件名计算，拾取结果以区块内容为准。基岩结构如有原点则叠加原点，否则采用局部零点。
3. 按 Q 进入选择模式，单击表面查看方块 ID、世界坐标、所在页、页内坐标、朝向与状态属性。按 F 聚焦，Esc 取消，Home 复位。V 切换透视。小屋示例仍按部件选取。
4. “世界数据”的两个 Y 值包含上下端点。设为相同值可以看单层，点击“应用”重新生成剖面。复位图标恢复全高。切换区块或高度会重置选择与机位。读取失败时原视图仍可用。
5. 点击“返回小屋”退出。再次打开文件会重新读取，不会写回源文件。

## 当前范围

| 类型 | 支持与限制 |
| --- | --- |
| Java | 现代 Anvil 的 `sections[].block_states`，以及 [1.12.x 正式版数字区块](qa/JAVA-112-AND-GRADES.md)的 `Level.Sections[].Blocks/Data/Add`。支持内置 Gzip、Zlib、未压缩记录。暂不支持中间版本的 `Level.Sections[].Palette/BlockStates`、LZ4 和外部 .mcc。独立文件只读局部窗口，完整目录另校验区域槽位和区块坐标 |
| 基岩版 | 小端 NBT，format_version 1。按 Z 最快的顺序解码。主层为空时可显示附加层，重叠位置仅显示主层。未接入 .mcworld、LevelDB、实体或方块实体 |
| 几何 | 按 16³ 页剔除相邻遮挡面。同状态同方向可见面合并为矩形。加载窗口外及切面外按外露处理。支持[本地贴图与资源包](RESOURCE_PACKS.md)，缺图时显示示意色。楼梯和半砖等使用局部模型。玻璃和水使用透明批次，[支持范围与近似](EDITING.md) |
| 限额 | 请求净数据最多 16 MiB，单次解压 16 MiB，Java 合计 32 MiB。结构体积最多 1048576 格。预览各轴最多 512 格，640 页，8192 个状态（含空位），合并面与异形格共 12 万项，其中异形最多 1.2 万格。超过限制会报错 |
| 数据 | 后台任务处理当前选择的字节，历史可随工作副本另存。坐标、属性和计数供检查使用，不能据此还原或导出完整存档 |

## 复核

- `cargo test --workspace --locked` 验证负坐标、数值极限、合并、跨页剔除、剖切和损坏数据。`cargo run -p owf-session --example preview` 输出石门的 JSON 预览，供对照[共享样本](../contracts/voxel.example.json)。
- `pnpm check` 与 `pnpm test:e2e` 覆盖六个面上的合并网格拾取、区域窗口边界、协议校验、聚焦和返回小屋。
- `pnpm build` 后执行 `pnpm test:desktop`，使用程序生成的三格原木和负 Y 区块走文件选择、真实 IPC、损坏文件和高度筛选。测试截图在被忽略的 test-results 中。不要提交个人地图、私有截图或本机路径。

格式参考 [Bedrock Wiki 结构格式](https://github.com/Bedrock-OSS/bedrock-wiki/blob/wiki/docs/nbt/mcstructure.md)、[Java 区域格式](https://minecraft.wiki/w/Region_file_format)和[区块格式](https://minecraft.wiki/w/Chunk_format)。
