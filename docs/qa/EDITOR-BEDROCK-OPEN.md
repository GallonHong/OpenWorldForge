# W04 基岩大图首开复测

## 交付范围

- [原有读源器](../../packages/client/src/world-browser/source.ts) 沿用目录双读、每件 SHA-256 和来源身份。只有数据库大于 16 MiB 的桌面分段路径改动。Java 仍按需读取区域。小数据库、归档路径检查、展开限额、未知区块和附加层的处理没有放宽。
- [桌面发送](../../packages/client/src/world-browser/desktop.ts) 仍逐件顺序发送，最大原始分片 4 MiB。至少 128 KiB 才取前 32 KiB 试压，试压后不足原长 80% 再压全片，整片不足原长 85% 才走 zlib。缺少浏览器能力或试压失败可在发送前选原片。请求发出后失败、取消或发现源文件变化只放弃该代临时快照。
- [接收端](../../apps/desktop/src-tauri/src/world_browser/stage.rs) 先按[契约](../CONTRACTS.md)检查代次、顺序、原始长度、偏移与预算。[解码器](../../crates/session/src/world_browser.rs) 只接受恰好耗尽输入且解压长度一致的单条流。暂存和 LevelDB 校验仍用原始字节。单文件 32 MiB、4,096 件和总计 256 MiB 的限制不变。
- [日志索引](../../crates/formats/src/world_index/leveldb.rs) 核对物理记录校验和、批次与序号后，完整批次的值直接引用只读快照中的原始偏移。跨物理记录的批次仍拼接并另存所需值。专项混合样本含两个文件、同键新旧记录、负坐标和跨页值，断言暂存文件只额外增长拼接值的字节数。原世界从未打开写权限。

## 同机桌面对照

两份 Windows release 联编副本，分别称旧版 ship6 与新版 ship8。用独立桌面、WebView2 新配置和 SwiftShader。输入由[既有生成器](../../tests/editor-lod-fixtures.ts)自制，含桥下水、支柱和两栋不同高度的建筑，4096² 共 65,536 个区块，新增 WAL 合计 43,024,384 字节。计时不含生成样本。两个版本还含同期其他修改，故仅作本机对照。

同一份目录，旧版和新版各两次。通过 WebView2 的 fetch 记录所有 `world_db_stage` 请求（含帧头），最后一帧为提交。下表计时单位为毫秒。

| 实测项 | 旧版两次 | 新版两次 |
| --- | ---: | ---: |
| 文件选择完成到地图可见 | 3186 / 2609 | 952 / 974 |
| 提交前暂存调用累计 | 2269 / 1762 | 116 / 137 |
| 提交及建立索引 | 405 / 439 | 122 / 143 |
| 请求数 | 16 / 16 | 16 / 16 |
| 总请求字节 | 43,028,767 | 405,345 |
| 单次最大请求字节 | 4,194,356 | 40,069 |

被观测到的较大摘要调用合计约 54–60 ms，文件读取约 93–156 ms。性能收益主要来自减少这份高重复日志经过 WebView2 的传输量。暂存提交仍需完成索引检查，不能在来源核实前开始编辑。

另用 [W09 夹具](../../tests/world-export-fixtures.ts) 增加 640 个有效物理日志块，每块含一个伪随机的非地形值，共 20 MiB。按新、旧、旧、新依次打开同一目录。四次均为 10 个请求、20,975,603 字节，最大请求均为 4,194,357 字节。提交前请求累计分别为 1148 / 1076 / 1096 / 1083 ms。文件选择完成到地图可见分别为 6175 / 6014 / 5914 / 6007 ms，包含自动化等待，尚未定位其中的额外延迟。此控制组验证低收益时仍按原字节传输，没有观察到提速。

## 完整走查

另行运行 [verifyEditorLodFlow](../../tests/editor-lod-flow.ts)，每项一次，毫秒。桌面首图从点击浏览到可见且记录首次绘制。程序首图从 `DesktopWorld.open` 到首次地图提交，不代表 GPU 已显示。三维就绪、跳转与编辑按原用例判据。

| 项目 | 旧版基岩 4096² | 新版基岩 4096² | 新版 Java 4096² |
| --- | ---: | ---: | ---: |
| 桌面首图 | 2672 | 918 | 351 |
| 程序首图 | 2486.3 | 496.2 | 114.6 |
| 首次进入三维 | 396 | 305 | 572 |
| 20 次跳转 P95 | 431 | 429 | 448 |
| 点击事件至近景 P95 | 220 | 227 | 227 |

三轮均核对地图像素、桥面拾取、下方净空、远近往返和屋顶修改撤销。基岩原生进程工作集采样峰值 315.3 → 315.7 MB，JS 堆 111.2 → 131.7 MB，后备存储 75.8 → 101.0 MB。采样时点与后台加载进度不同，三项不可相加，也不能据此声称降低总内存。未测真实存档、压缩 SST 占主导的大图、低内存机器或游戏重进。未增加允许打开的世界体积。

## 复测

在已联编的桌面版本中以新的测试目录调用 [verifyBedrockOpen](../../tests/editor-bedrock-open.ts) 的 `'wal'` 和 `'noise'` 两项，保持 `OWF_LOD_EXTRA_PALETTE` 未设置。每项生成独立世界和 `bedrock-open.json`，只记录计时与总量。旧版没有压缩，单独复核时先读取输出记录，`wal` 的压缩量断言预期不通过。完整桌面走查沿用 [LOD 复测说明](EDITOR-LOD.md)。

```powershell
$env:OWF_PROFILE_BEDROCK_OPEN = '1'
try { pnpm test:desktop --grep 'W04 · Bedrock open' --workers=1 } finally { Remove-Item Env:OWF_PROFILE_BEDROCK_OPEN }
pnpm exec vitest run packages/client/src/world-browser/bedrock-stage.test.ts packages/client/src/world-browser/desktop.test.ts packages/client/src/world-browser/source.test.ts packages/client/src/world-browser/extraction.test.ts packages/client/src/world-browser/sync.test.ts
cargo test --offline --locked -p openworldforge --bin openworldforge world_browser::stage
cargo test --offline --locked -p owf-formats --test world_index
cargo test --offline --locked -p owf-session --test world_browser --test world_groups --test world_export --test world_recovery
```

前端 38 项、原生暂存 2 项、索引 14 项、会话 31 项通过，另 5 项需外部输入或独立开关，本轮未执行。另以隔离 release 直接执行两项计时工具均通过。
