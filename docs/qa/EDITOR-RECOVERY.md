# 主世界工程恢复与版本核验

## 适用范围

以下记录使用合成 Java 区域和基岩版 LevelDB。Windows 桌面通过专用 WebView2 配置在隔离桌面运行。测试不使用私人存档，不向源世界写入，不代表已验证游戏内重进、流体更新或物理断电。

## 首次提交与中断

主编辑器首次更改世界时，`performEdit` 提供当前工程独立草稿键。Rust `Editor::run_checked` 先完成笔刷、分组、实体、网格与预算检查，再用候选历史和原始备份生成 `OWE1`。`drafts::FirstDraft` 复用同一草稿目录、写锁、临时文件、同步落盘和原子替换。写入失败不会发布该修订，已有预览仍可应用。成功后 `DraftWriter` 接收实际回执，后续修订继续按原有后台队列合并，只写已应用的历史。

用 `tests/editor-recovery-flow.ts` 的 `verifyInterruptedDraft(withDesktop, root)` 复测，`root` 取本次测试专属空目录。实际桌面走查已通过。

1. 打开合成 Java 世界并预览一格修改。临时让专用草稿目录不可写，应用失败并显示磁盘提示，保留预览、零改动和零备份。恢复目录后直接再次应用，核对草稿中只有一次修改。这里模拟实际文件系统失败，没有写满硬盘。
2. 手动另存工程，再去另一地区完成第二次修改并撤销。核对已写入的草稿为修订 3、历史游标 1、可重做 1 笔。在另一笔金块预览中触发测试启动器的中止清理，只终止该隔离实例，跳过正常关闭等待。
3. 移走来源，第二个进程从最近工程恢复。没有未应用的金块预览，仍可重做与撤销。尝试关联同名、同长度、区域时间戳相同但第一处已修改区域内容不同的存档，当前工程拒绝重新关联。改选移位的原件可恢复并继续撤销。原区域文件及上次手动另存的工程摘要不变。

后续后台写入尚未完成时突然退出，只保证上一次完整记录。首笔落盘检查覆盖主编辑器的世界编辑命令，独立蓝图与另存流程仍按各自保存契约执行。

## 跨页、同步与导出

- `world_recovery` 建造通过负区块边界的桥，桥面高 65，栏杆高 66，桥墩延伸至 54。新版远处有房屋时，新工程仍能从新版读取房屋，旧工程不能用新版冒充旧来源。移除另一页桥墩中间一格时，三格栏杆都要复核。测试还核对部分保留、未决不提交、两份工程独立重开与撤销。只改归属的组成员如果在新版变成其他方块或缺失，也必须明确处理。
- `world_export` 用合成四区域仓库和分层基岩区块，核验未修改邻区的告示文本、箱子与附加层。原生恢复复用 `BedrockIndex::recovery_section` 解码保留的层，重建覆盖计数并检查原主层和保护位置，避免把层内特殊格恢复成可写空气。已备份的邻区内容不符时，两端均拒绝发布副本。
- Java 快速身份来自 `level.dat` 摘要和区域文件清单、大小、时间戳。它用于快速筛选。重新关联时按需核对全部已备份的原始页和依赖。同步复核额外记录本次读取窗口的区块字节摘要并在生成独立工程前重新比对。导出另行核对提交时的源文件与暂存副本。未读、未备份的远处没有初始逐格证据，不能声称已证明它与最初版本完全一致。修改存档前应关闭游戏并保留原始快照。
- 桥墩复核是局部启发式。原有邻列检查之外，沿存在下方净空的连续直线桥面最多检查 6 格，沿遇到的支撑向下最多 12 格。弯桥、斜撑、超长跨度和未加载区不保证发现所有结构依赖。迁移不自动推断承载安全。改动了实体或附加层的工程仍按原规则拒绝自动迁移或不安全的整图导出。

## 聚焦复测

```powershell
cargo test -p owf-session --locked --test world_edit --test world_recovery --test world_export --test world_groups --test editor_groups
cargo test -p openworldforge --locked --bin openworldforge drafts::tests
pnpm exec vitest run packages/client/src/project-drafts.test.ts packages/client/src/world-browser/sync.test.ts packages/client/src/world-browser/extraction.test.ts packages/client/src/world-export/export.test.ts
```

`world_export` 中另有两项需要外部桥接输入的忽略用例，本次没有作为通过项统计。