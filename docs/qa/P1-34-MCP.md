# P1-34 · 在本机提取窗口连接 MCP

## 给地图作者

**只看地形与街道。** 在已授权的提取窗口向 `owf_help` 查询「调研街区道路与水岸」。用 `owf_run` 执行 `survey_area` 可直接获取最高可见方块、最高和最低 Y、可见水面列、触顶列与常见材料。默认断面穿过选区中心，`crossX`、`crossZ` 可指定世界坐标，越界即拒绝。两条断面分别沿 X、Z 输出等高同材料的闭区间。屋顶、桥面、树冠都可能位于地面上方，未见方块的列没有地表结论。超过 128 段时记录截断。

需要照片时用 `capture_slice`，从返回的 `samples` 任选一个像素，连同当前 `frameId` 传给 `resolve_pixel`。新取景会使旧帧失效。原版屏障和隐形光源不计入地图地表和照片，提取数据仍保留原方块。调查无需候选编号，不能切换用户授权范围或写入世界。

**只让模型观察、打点、复核。** [编号锚点与双图盲测](P0-MCP-ANCHORS.md)说明如何用 `observe`、`point`、`review` 完成一次三维分割。模型可以只选编号。桌面端求解并留下待核蒙版，原始世界、人工确认和入库权限保持不变。

[P0 更新](../tasks/P0-WORLD-PRODUCTION.md)保留两个引导工具。可以查询「先识别店铺，再入库」「别撤销，只查状态」「取图 Y=64」。多阶段请求先执行识别，查看最新修订后再查询入库。清单中的 `leafTotal` 是整份当前修订的末级数量，`total` 包含父级。两店是否共享方块请查对象详情中的 `sharedCount` 与 `sharedWith`，不能用外框重叠推断。

在桌面版打开地图或工程，圈定允许处理的范围，进入建筑提取工作台。核对选区和识别结果后启用 MCP。一次授权只有一个范围，有效期 30 分钟。关闭连接、切换来源或重新授权后，旧客户端需要重新接入。不要把授权凭据写进提示词、截图、版本库或共享配置。

在支持 **stdio** 的本机 MCP 客户端中新增服务器。使用 Node.js 24，命令填 `node`，参数填 [extraction34.mjs](../../tools/mcp/extraction34.mjs) 的**绝对路径**。同时保留同目录的 `extraction34-tools.json` 和 `guide34.mjs`。客户端启动进程时传递以下环境变量。

| 变量 | 取值 |
| --- | --- |
| `OWF_MCP_PORT` | 提取窗口显示的临时端口 |
| `OWF_MCP_TOKEN` | 本次 64 位十六进制授权凭据。优先使用客户端的本机凭据管理功能 |
| `OWF_MCP_MODE` | 默认 `guided`，仅显式设为 `classic` 时才额外列出 18 个基础工具 |

客户端配置格式各异。下面是支持 `mcpServers` 配置的示例，路径和环境变量均为占位内容。更新授权后重启客户端的 MCP 服务器进程。

```json
{
  "mcpServers": {
    "owf-extraction": {
      "command": "node",
      "args": ["C:/OpenWorldForge/tools/mcp/extraction34.mjs"],
      "env": {
        "OWF_MCP_PORT": "<本机端口>",
        "OWF_MCP_TOKEN": "<本次授权凭据>",
        "OWF_MCP_MODE": "guided"
      }
    }
  }
}
```

### DeepSeek Harness 接入

本机已安装的 `@deepseek-ai/dsh-mcp-client` 0.3.0-rc.5 使用独立的插件配置。若当前配置已经提供凭据服务，可在受信任的个人配置中使用以下字段。将 `OWF_MCP_PORT` 与 `OWF_MCP_TOKEN` 作为本次凭据提供，命令和脚本路径按安装位置调整。没有凭据服务时，在客户端的私有环境变量配置中传入这两项，并移除模板展开选项。不要把实际密钥填入共享文件。

```yaml
- id: mcp-owf
  name: '@deepseek-ai/dsh-mcp-client'
  config:
    serverName: owf
    transport: stdio
    command: node
    args: ['C:/OpenWorldForge/tools/mcp/extraction34.mjs']
    expandTemplates: true
    env:
      OWF_MCP_MODE: guided
      OWF_MCP_PORT: '${credential:OWF_MCP_PORT}'
      OWF_MCP_TOKEN: '${credential:OWF_MCP_TOKEN}'
```

使用该服务名时，插件公开的工具名带有 `mcp__owf__` 前缀。建议先用短指令验证当前任务。

> 用 mcp__owf__owf_help 查询“商铺入库”。通过 mcp__owf__owf_run 只加入已确认单店。跳过未决项，返回批次和结果。

若客户端支持多轮对话，遇到待核的店铺时可继续要求“查 C 和 D 的边界与证据，先不要改归属”。输入的 C 和 D 是玩家给出的称呼，工具参数须使用查询返回的真实编号。

### 第一次使用

先让客户端执行一次只读查询。工具列表可离线显示，成功读取当前候选才说明已经连上桌面。引导模式只展示 `owf_help` 和 `owf_run`，适合需要明确步骤的模型。下面两段提示词分别用于观察和执行。

> 调用 owf_help，查询“商铺入库”。先告诉我当前批次、已识别的店铺和哪些还需要复核。这一步只查，不执行入库。

> 在我已授权的范围内识别商铺，按给出的编号和证据纠正分栋，把符合条件的单店加入素材库。如果 C 和 D 的边界不清，只暂缓它们，保留整栋及其他已确认单元。按 owf_help 的提示调用 owf_run，缺少的坐标和编号先查证。完成后汇报批次、入库项、待核原因和撤销方法。

工具返回的数据会交给所选 MCP 客户端。启用远程模型前确认该客户端可以接收候选摘要、坐标及按需生成的图像。适配器自身只连接本机桌面，未集成任何模型供应商。

## 操作与恢复

- 先用 `list_candidates` 分页取得实际 ID 和修订，或用 `owf_help` 获取下一步参数。可用 `inspect_candidate` 查看依据，用 `capture_slice` 和 `resolve_pixel` 观察。剖切同时给 `axis` 和 `level`。像素从左上角开始，遮挡和未命中处保持未知。
- 重新扫描、单点查家具、多点拆分、合并、标共享、扣除、入库、停止和撤销均要求本次授权的 `batchId`、独立 `opId` 和当前整数 `revision`。使用引导时请沿用帮助返回的完整输入。切换批次后，即使候选编号和修订相同也不能沿用旧请求。多点拆分同时提供 `candidateId`。坐标为整数世界格，使用窗口已发布的范围。具体参数见[工具声明](../../tools/mcp/extraction34-tools.json)。使用引导模式时，把操作名和完整参数放在 `owf_run` 的 `action` 和 `input` 中。
- 断线或超时后先查 `get_batch`，核对当前任务和已入库项。相同操作重试沿用原编号和完整参数。不要为未知结果另发新编号。停止用 `stop_batch`，撤回本批已完成项目用 `undo_batch`。后续已变更或仍被引用的素材须按桌面提示复核。断开连接或取消传输不等同于撤销已完成操作。
- 用户授权仅覆盖本次提取和本机素材库操作。适配器不接受路径、任意命令、原始方块写入或世界保存，也不提供审批、训练、上传和发布工具。旧版 [商铺测试宿主](P1-15-MCP.md) 仍是独立的内存样例。

## 维护与验证

[Node 适配器](../../tools/mcp/extraction34.mjs) 与 [Tauri 桥](../../apps/desktop/src-tauri/src/extraction_mcp.rs) 共用工具字段清单。工具调用发往 `127.0.0.1` 上由系统分配的端口。每次调用单独验证凭据、工具名、必填字段、未知字段、类型和长度。Rust 同时将请求中的批次号与启用时绑定的批次号比对，过期请求在转交工作台前拒绝。Rust 仅经当前窗口的 Channel 传递调用，等待带范围与请求序号的回复。业务方负责成员范围、修订、入库回执和撤销。单帧上限 256 KiB，桌面结果上限 1 MiB，最多 8 个同时连接，单次业务请求最长 60 秒。发生取消、撤权或连接中断，通知工作台中止未完成操作。

外部 stdio 支持 [2025-11-25 握手](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle) 与 [2026-07-28 逐请求元数据](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio) 的工具子集。新版可直接调用 `server/discover`。两个版本均支持 `tools/list`、`tools/call` 和 `ping`。引导目录由工具实现，未注册 MCP Prompts 或 Resources。对照 [Archivox d3df54cf 的协议适配](https://github.com/ariamather/Archivox/blob/d3df54cf229ef47166b48de3a71d542ad08c44e6/apps/relay/mcp.mjs) 与本仓已有商铺 stdio 测试，未引入 HTTP 中继或外部 SDK。

```powershell
cargo test --locked -p openworldforge extraction_mcp
node --test tools/mcp/extraction34.test.mjs
```

Rust 专项使用真实本机套接字和测试 Channel 检查请求限制、授权替换、撤权、断线和回执。Node 专项启动真实 stdio 子进程，以测试端点检查普通和引导工具、版本、帧大小、取消和图像结果。[桌面测试驱动](../../tests/mcp34-driver.ts) 由集成测试调用。以上两个专项不覆盖真实桌面入库、模型决策质量或某个第三方客户端的配置界面。

### 可选的本机 Harness 验证

在 Windows 仓库根目录运行以下命令。它在已安装的 Harness 可执行文件中使用 Node 运行模式，加载随附的真实 MCP 客户端插件和 Cordis 上下文。测试提供内存工具注册表和合成数据端点，不加载个人配置或模型服务。需要独立安装的 Node.js 24 在 PATH 中可用。

```powershell
$previous = $env:ELECTRON_RUN_AS_NODE
try {
  $env:ELECTRON_RUN_AS_NODE = '1'
  & "$env:LOCALAPPDATA/Programs/DeepSeek Harness/DeepSeek Harness.exe" "$PWD/tools/mcp/deepseek34.cjs" | Out-String
  if ($LASTEXITCODE -ne 0) { throw 'Harness MCP 检查失败' }
} finally {
  $env:ELECTRON_RUN_AS_NODE = $previous
}
```

[验证脚本](../../tools/mcp/deepseek34.cjs) 在 0.3.0-rc.5 上实测注册两个工具，查询“商铺入库”后直接使用返回的动作参数。合成回执包含 A、B、E、F，排除未决 C、D 和父建筑，旧修订、旧批次、缺少批次号及 `voxel_edit` 均被拒绝。该检查没有写入真实素材库。

桌面集成测试可在已授权的合成选区调用 `verifyDeepseek34(port, secret)`。它通过进程环境传递凭据，运行同一脚本的 `--desktop-readonly` 模式。该模式只执行帮助查询和列举候选，核对任务与修订一致，仅输出插件版本、工具名、修订及总数。不会执行帮助返回的任何操作建议。测试不评估真实语言模型的指令理解效果。

## 三维蒙版

对于支持自动引导的分栋结果，先查询 `inspect_candidate`。返回的 `suggestedPins` 含目标正点、相邻主体负点和实际重合的共墙点，均为世界 XYZ。可直接把这三组点放进 `guide_mask` 的新建参数，省略原候选的 `candidateId`。生成后复核新 ID 和完整点集。自动点是建议，不能当成人工确认。

列表和批次返回 `mode`、`restrictedCount`、`strippedCount` 与 `libraryAllowed`。候选详情按该候选的实际成员报告。收录前同时检查 `ready` 和 `libraryAllowed`。训练模式禁止收录，受阻格及残缺的双箱配对需要先处理，模型不能切换提取模式绕过限制。共享统计新增已核实且无待核项的独立建筑根之间的实际重合格，不包含引导蒙版或仅有包围盒重叠的对象。

`owf_help` 查询“三维蒙版正负点”后，将建议的 `guide_mask` 交给 `owf_run`。保留当前的 `batchId`、`revision` 和 `opId`，补入 `positive`，必要时补入 `negative` 与 `shared`。每项都是实心方块的整数世界 XYZ 数组。先用 `capture_slice` 取不同方向或不同高度的视图，紧接着在对应帧用 `resolve_pixel` 查坐标。不要猜测被遮挡的楼层。三组点不能冲突或重复，合计最多 64 个，至少一个正点。

- 多个正点共同描述一个目标。若要将一个对象拆成多个独立对象，沿用 `select_by_seeds`。共享点只保证这一格进入当前蒙版，需要同时调整多个对象的归属时使用 `mark_shared`。
- 首次不带 `candidateId`。结果的 `mask.id` 是新编号。查询“查看蒙版 p1_0”会优先建议只读详情，实际使用返回的编号。详情中的 `guidance` 给出原世界坐标。细化时只有 `mask.editable` 为真才可以带原编号，传回包含旧点在内的完整点集。修改参数时使用新操作号。
- 每次新建或细化都是待核候选。人工编辑或确认后禁止自动细化。自动任务不能覆盖待重做的人工操作。按类别提出批量入库建议时跳过蒙版，已确认的蒙版可按明确编号选择。MCP 没有确认和标注导出权限。
