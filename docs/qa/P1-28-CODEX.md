# P1-28 · 河湾街区与局部重算

打开「帮助 → 街区示例 · 河湾街区」。在 P1-20 同一自制河湾镇生成函数上扩展南岸，保留桥、河道、旧建筑、箱子和人工树。新范围 [−56,59,−22] 到 [39,77,47]，种子 1898。原 P1-20 入口与样本不变。打开和调整参数时自动计算报告，选「预览变化」后才出现编辑器的应用与取消按钮。

桌面复测使用 `pnpm test:desktop --grep "P1-28 an actual district"`。无需先点运行就显示生成步骤和 2,112 格变化，工程保持 r0。缩短引道时显示冲突并禁用预览。清除结果后可重新运行，切换参数或取消时旧结果失效。保存工程重开时自动显示 0 格变化。

`district_report → fragments::prepare → district_evaluation::evaluate` 固定六个节点。复用真实桥头断面与净空检查、地形笔划、`site_solver`、双地块回退和三方合并。仅切换铺装、且现场读取值与保护状态一致时，`repave` 复用既有选址。`graph_preview` 消费宿主保存的一次性方案，带上令牌、修订、参数、请求代次和结果标识。前端不提交可写方块列表。用于比较的摘要不承担授权。`Step::Generation` 保存补丁、归属、原值和接受值，恢复和撤销均使用原编辑历史。

| Windows 与真实源样本 | 实测结果 |
| --- | --- |
| 完整引道与短引道 | 共用桥面每侧步道 2 格，车行部分从 7 过渡到 9，完整宽度 13→11→13。短引道拒绝，旧场景不变 |
| 两处仓库争用通道 | A 近位挡住 B，退到 A-south。锁定冲突及 30 格居中门拒绝，29 格可行 |
| 首次生成 | 2,112 格，取消仍为 r0，重新预览并确认后 r1 |
| 单改铺装 | 530 格，复用布局，全部差异来自铺装节点 |
| 道路东移 12、山脊西移 32 | 本次修改 2,955 格，其中 1,449 格恢复旧地面 |
| 乱序、正序、清缓存 | 同一初态的差异逐项一致，快照标识包含归属。旧请求和取消请求无法产生预览 |
| 另存与重开 | r3 项目保留参数，再运行变化 0 格。一次撤销和重做恢复同一蓝图写集。独立 `.schem` 已由客户端回读后保存 |

`pnpm test:desktop -g P1-28` 走完整桌面流程。额外真实样本按以下方式在干净的 target 目录生成。测试文件只用独占创建，不覆盖旧夹具。

```powershell
$env:OWF_DISTRICT_SOURCE = '1'
pnpm exec vitest run packages/client/src/district-source.test.ts
$env:OWF_GENERATION_FIXTURE = (Resolve-Path target/generation.ows1).Path
cargo test -p owf-session --locked --test generation -- --include-ignored
cargo test -p owf-session --locked --lib editing::generation::fragments::tests
```

初版 Rust 测试误将封装原始 Sponge 字节的 OWE1 直接交给区域读取器，收到「区块数据不完整」。已按客户端正常重开方式，先解码源成员，再由 OWS1 传输给会话。桌面端另行使用真正文件选择器重开验证。该功能限固定河湾街区与内置建筑、桥梁、立面规则，不含任意城市生成、自由连线的图编辑器或整世界写回。

[统一构建、命令和边界](P1-22-28-WINDOWS.md) · [操作说明](../EDITING.md) · [数据契约](../CONTRACTS.md)
