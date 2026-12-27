# W04a 普通地表读取对照

## 范围

[后台请求](../../crates/session/src/world_browser/background.rs) 仅在 `world_surface` 且 `profile=false` 时启用 [列收集](../../crates/formats/src/world_index/surface.rs)。前台窗口与 `profile=true` 的桥底、洞口、侧面分层继续生成完整体素。地表结果只含按原顺序登记的调色板 ID 字符串、每块状态和诊断、每列可见最高 Y 与对应 ID。没有可交给编辑、拾取或提取的简化 Volume。

- [Java 入口](../../crates/formats/src/world_index.rs) 与 [原解码器](../../crates/formats/src/lib.rs) 共用 Anvil 记录边界、解压预算、NBT、区块坐标、Palette 属性、连续或字内补齐索引和实体校验。有效现代方块实体仍走有界类型读写验证，但地表无需保留其内容副本。遇到依赖邻格的旧数字 ID，放弃这次列收集，使用原始字节对整个窗口执行原路径。混合窗口已检查的前缀可能因此再次解码。提前返回的列从不发布。
- [基岩入口](../../crates/formats/src/world_index/bedrock.rs) 与浏览窗口共用同一索引、活动值、子区块与实体解析。每个子区块只需 256 个 16 位占位掩码决定副层能否补空。隐形屏障占据实际格但不会成为列顶，结构空位允许副层填入。重复实体保留只读诊断，后续坏记录仍使该区块整体失败。
- 完整扫描每个索引，屋顶下的损坏仍会令该区块失败。单一状态无索引的区段可直接收集顶面和纵向范围。保持原有 512 格垂直跨度限制，隐形实心格也参与限额。3 × 3 窗口至多 9 × 32 个区段，横向及页数不可能超过原有 512 格和 640 页上限。没有修改文件展开、数据库、页、实体或导出预算。来源切换、取消和发布仍走既有只读会话。

## 可复测输入

[同一请求的命令级对照](../../crates/session/src/world_browser/background/surface_tests.rs) 在一份浏览会话内对比原完整网格扫描和列收集，逐字节比较序列化的 Snapshot。覆盖负坐标、非正序区段、隐形标记、透明玻璃、水、实心下层、完整屋顶下的损坏索引、1.12 与现代区块混合、实体、取消后重读。[旧 Java 测试](../../crates/formats/tests/legacy_anvil.rs) 覆盖 1.15.2 与 1.17.1 五位调色板的跨字分界。[窗口测试](../../crates/formats/tests/world_index.rs) 对照三种 Java 压缩标记、错误槽、尾随数据、基岩 v8/v9、第二层水、负高、重复实体、隐藏格导致的跨度超限和区块失败后的状态隔离。

```powershell
cargo test --locked -p owf-session --lib world_browser::
cargo test --locked -p owf-formats --test legacy_anvil --test world_index
cargo test --locked -p owf-session --test world_export
cargo clippy --locked -p owf-session -p owf-formats --lib --tests -- -D warnings
cargo test --locked --release -p owf-session --lib world_browser::background::surface_tests::surface_timing -- --exact --ignored --nocapture
```

世界浏览 10 项、格式 19 项、导出常规 9 项通过。两个另需自制目录或大型 WAL 的导出压力用例按默认跳过。原生基准单独执行。

## 同一 release 内交替计时

每轮同一个 3 × 3 输入，先验证输出相同，再轮换两条路径的先后顺序各 24 次。Java 用未压缩的现代四位索引，基岩用自制 v9 四位索引 WAL，双方使用同一 X、Y、Z 材质分布。顶区段含道路、玻璃、水和隐藏标记，多层样本下方七段是密集填充。下表为最终复测，单位为每窗口微秒，P50 和 P95 分别取排序后的第 12、23 个数。

| 平台与每块区段数 | 原完整网格 P50 / P95 | 列收集 P50 / P95 |
| --- | ---: | ---: |
| Java 单段 | 1210 / 1501 | 121 / 220 |
| Java 八段 | 13953 / 15696 | 1121 / 1312 |
| 基岩单段 | 1219 / 1490 | 109 / 155 |
| 基岩八段 | 12628 / 14163 | 1154 / 1353 |

以上为自制样本在本机的原生后台请求耗时。含请求解析、源记录解码与校验、地表构造和结果释放，不含初始数据库索引建立、磁盘冷读、响应 JSON 编码、WebView 传输、调度、材质贴图、绘制或真实大型存档。不能把该比例当作桌面首图或交互跳转的提速。
