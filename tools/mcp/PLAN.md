# 世界规划的本机 MCP

在桌面端打开「编辑 → 世界规划 → 城市生成」。可载入自制示例「滨水山城」，或在城镇预留区启用「联合选址」，试排后应用。打开工具栏「规划 MCP」，按需指定区域或允许草稿应用，启动后只把端口和临时密钥交给可信本机客户端。客户端以 `OWF_MCP_MODE=planning` 运行 `node tools/mcp/extraction34.mjs`，用 `OWF_MCP_PORT`、`OWF_MCP_TOKEN` 传入本次连接。密钥不要放进请求、日志或项目文件。关闭规划、撤销授权或切换限定区域会断开连接。

## 按图定位

1. `plan_context({})` 返回授权与已批准草稿的首帧。纯文字客户端传 `textOnly:true`，同一授权内后续取景沿用此设置。授权公开全窗摘要和取景，区域限制约束调整范围。若 `ready:false`，等待预览完成后重新查询。
2. 后续请求传 `batchId` 和 `revision`。查看草稿时省略 `previewId`，查看或叠加候选时传入实际候选 ID。每次重新取景、重新生成、切换资源包或改变草稿后，旧图不能用于新操作。独立草稿的 X、Z 从 −64 到 63，向东、向南增大，Y 向上增加。
3. `plan_observe` 的 `view` 可选 `top`、`iso`、`section`、`walk`、`roads`、`trips` 和 `unreachable`。用 `centerX`、`centerZ` 定位，跨度 `span` 为 8–128 的偶数。剖面指定 `sliceY`，行人视角还需给出所在列和脚下高度，`heading` 可选 north、east、south、west。专题图保留分析色，预计行程为规划估算。异形方块在轴测与行人视角按占据格展示。
4. `markers[].pixel` 是目标投影，`badge` 是排开后的图签。用 `plan_locate` 加 `frameId`、`x`、`y` 查询像素，原点在左上角，编号 0–383。方块命中和标记投影分开返回，示意图投影不证明实际有实心面。标记重合时按 `at[1]` 取对应高度的剖面，再指定 `entranceId`。
5. `frame.textures` 报告当前资源包在命中像素中的匹配数、回退数和透明裁剪次数。资源优先级与视口一致，动画取首帧。返回的是合成画面和标记，不附包文件、纹理原图或本机路径。无 PNG 时检查 `frame.image` 和 `retry`，不可推断客户端已收到图像。`frameCost` 中字符数是图签与取景描述的长度，耗时为本机绘制和编码，不含求解、解包或模型时间。

## 试排与撤销

- `plan_adjust` 和 `plan_relation` 都要指定当帧的 `frameId`、`regionId`、`objectId`、唯一 `opId`。例如将酒馆的 `facing` 设为 `east`，或将市场的 `relation` 设为 `freightOutside`，`required:true`，再选货运门和 `side`。不能解除已有硬要求。切换备选用 `plan_choose` 加当前 `digest`、`alternativeId` 和新 `opId`，只允许全窗授权。
- 每三次实际调整、修路、落位、局部纠错、遇到冲突和应用前可触发返图。查询和重试不增加计数。重试应保持同一编号与参数，回执不重传 PNG。可随时重新取景。对照时使用同样的取景参数和比例。
- 同一时间保留一个候选。`plan_inspect` 核对指标、问题与变化范围。`plan_cancel` 丢弃候选。`plan_apply` 只接收当前通过复核的预览，写入独立草稿历史一次。`plan_undo` 只能撤销本次授权最近一次应用。三者都需独立 `opId`。没有自动保存、导出、修改源地图或批准室内改造的权限。遇到待确认的门洞，须由玩家查看相应版本和逐格变化后在界面确认。

准确字段见 [工具目录](./plan-tools.json)。图文传输回放只证明客户端收到了数据，不能据此认定某个模型理解了图像。

