# P1-15 · 受限建筑编辑与本地 MCP

[请求契约](../../.agents/contracts/P1-15.md) · [请求样本](../../contracts/building-request.example.json) · [回执格式](../../contracts/building-preview.schema.json)

## 验证范围

`crates/session/examples/building_mcp.rs` 是独立的本机测试宿主。一个进程只绑定一个内存商铺，石头范围为 [−18,64,−2] 至 [−13,67,4]，首层由宿主保护。进程结束即释放工程，未接入正在运行的桌面工程或外部模型。演示工程使用 OWS1 测试夹具，不能充当可导出的原始蓝图。

遵循 MCP 2025-11-25 的[初始化](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle)、[stdio](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)与[工具](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)子集。每行一个 JSON-RPC 2.0 消息，含换行最多 256 KiB，标准输出仅写协议。依次执行 initialize、notifications/initialized、tools/list、tools/call。仅声明工具能力。对照 Archivox d3df54cf 的 relay/mcp.mjs、catalog 和 edit-transaction.ts 的协商、候选与回执，未复制 HTTP 中继或引入新依赖。

## 操作与拒绝

1. 在仓库根运行 `cargo build --locked -p owf-session --example building_mcp`。MCP 客户端启动 `target/debug/examples/building_mcp.exe`（非 Windows 去掉扩展名）。默认可预览和取消，提交总是拒绝。
2. `building_context` 返回宿主允许范围与修订。`building_preview` 接收样本正文，返回预览 ID、变更格数与修订。`building_cancel` 按 previewId 放弃。预览有效期默认 300 秒，可用启动参数 `--ttl-ms` 缩短。下次工具请求先释放过期候选。每进程串行处理，最多保留 128 笔成功预览的请求记录。
3. 要验证提交，宿主启动时传 `--review-dir <新的私有目录>`，由进程创建。将此目录放在模型及其其他工具不可写的位置。另一个可信终端执行 `node tools/mcp/review.mjs <同目录> <previewId>`，核对完整请求和变更数量，再输入完整编号。审批文件与预览内容须逐字节相同。不要把审批脚本暴露为工具。文件审批只适用于可信本地测试，不能隔离具有同一文件权限的其他程序。
4. `building_commit` 只接受 previewId 和独立 opId。成功后同一组合返回原回执，改用其他预览会拒绝。无任意文件、脚本或审批接口。重启后不复用审批目录和回执，旧文件供操作者核对。

`Editor::preview_building` 校验会话令牌、工程修订、允许区域、锁、预算、已加载单元和实体。拒绝重复异值，合并同值，跳过无变化格。用既有 `Patch::from_bridge` 排序和压缩调色板，走 `Editor::run`、`Step::Patch` 和既有提交、撤销、重开路径。模型不能直接反序列化内部补丁。基岩写入待平台映射验证。

## Windows 复现

```powershell
cargo test --locked -p owf-session --test building_contract
cargo build --locked -p owf-session --example building_mcp
node --test tools/mcp/contract.test.mjs tools/mcp/stdio.test.mjs
```

分支实测 Rust 对照 2 项、Node 契约与真实子进程 5 项通过。检查预览和手工提交的方块差异、首层整笔拒绝、旧令牌、撤销与重开、重复确认、审批不匹配、超时与超限帧。主线联调时设置 `$env:OWF_TEST_BUILDING='1'` 再跑 Node 测试，以真实规划器的三个样本补验。
