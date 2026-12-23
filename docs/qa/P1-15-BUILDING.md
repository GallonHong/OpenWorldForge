# P1-15 · AI 建筑规划器与中文 MCP 提示词草案

- 分支：`feature/p1-15-arnis-buildings`
- 关联契约：[建筑候选 v1](../../.agents/contracts/P1-15.md)
- 职责边界：Gemini 负责纯离线规划器、结构化校验、3 套可重放样本与中文 MCP 提示词草案；Codex 负责 Rust 会话验证、`tools/mcp` 宿主通信与人工确认权限控制。本轮未调用任何付费 LLM API，未修改 `crates/session` 或 `tools/mcp`。

## 1. 模块清单（`tools/building/`）

| 文件 | 职责 |
| --- | --- |
| `planner.mjs` | `validateBuildingCandidate`（严格对齐 P1-15 v1：上限 256 操作、65,536 格展开前校验、重叠冲突返回首个坐标、重复同值去重、拒绝自填 `previewId`/过期修订/保护区越权）、`planBuildingCandidate`（约束→追问→生成→受限重试局部返工）、`inspectUntrustedText`（拦截伪指令、绝对路径、脚本） |
| `samples.mjs` | 3 套离线可重放输入：`shop-window-01`（**逐字段严格匹配共用契约**）、`two-story-shop-01`（跨 `X=-16` 负页边界，锁定底层 `Y=64`）、`corner-shop-01`（双临街铺，演示重叠冲突经受限重试收敛） |
| `prompts.mjs` | 中文 MCP 系统提示词、返工模板与 4 个工具说明草案（明确区分模板、离线规则规划器与真实模型调用；`owf_commit_preview` 默认 `requiresHostApproval: true`） |
| `cli.mjs` | 独立 Node 24 CLI：`samples`、`plan`、`validate`、`prompts` |
| `building.test.mjs` | 5 项 `node --test` 自动化测试 |

## 2. 复核命令

```sh
node --test tools/building/building.test.mjs
node tools/building/cli.mjs samples shop-window-01
node tools/building/cli.mjs prompts
```

## 3. 安全与限制说明

- **绝不绕过宿主**：规划器只产出 P1-15 v1 JSON 候选，不含写入路径、无 `previewId`、无自动确认标志。
- **防提示词注入**：对描述与素材备注中的“忽略之前指令 / 自动提交 / 删除保护区 / 绝对路径 / 路径穿越 / 脚本命令”直接拒绝并输出 `security_filter` 结构化诊断。
- **非真实大模型**：本轮测试全部走模板与离线规则规划器，不冒充真实大模型生成结果；后续接入真实模型时须由 Codex 的 Rust 会话与独立宿主审批兜底。
