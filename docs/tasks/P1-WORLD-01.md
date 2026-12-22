# P1-WORLD-01 · 三维分页与稀疏存储

> 本轮已完成。以下保留首轮分工记录。下一轮见 [P1-WORLD-02](P1-WORLD-02.md)。

**第二版分工。** Gemini 交付可复用的 Rust 分页模块。Codex 主责引擎架构、编辑正确性、性能难点及跨模块集成。旧版任务中的保护区、预览与逆变更已移交 Codex。Mac 桌面适配继续暂缓。

## 三条并行工作线

| 负责人 | 本轮交付 | 修改范围 |
| --- | --- | --- |
| Gemini | 三维坐标往返、稀疏页容器、边界测试和用法示例 | `crates/world/src/grid.rs`、`crates/world/tests/grid.rs`，在 `crates/world/src/lib.rs` 仅增加 `pub mod grid;` |
| Codex | P1-03 工作区、方块状态、保护区、差异预览与逆变更，随后接入版本校验、原子提交、撤销重做与持久化 | 负责其余世界模块、会话、编辑器和共享契约。集成时统一处理模块导出 |
| 同学 | 先根据 A01 写 01–03 的输入、预期差异、冲突位置和应保持原值的格子。再独立计算一组跨负坐标页的样本 | 从 `94034b1` 建 `test/a01-cases`，仅新增 `docs/qa/A01-cases.md` |

后续地形生成、跨页网格更新、结构格式保真及 MCP 编辑权限均由 Codex 主导设计和集成。Gemini 可以继续承担接口明确、能独立测试的算法模块。

## Gemini 从这里开始

已按第一版开始工作时，保留原分支和未提交文件，运行 `git fetch origin` 后用 `git show origin/task/p1-world-01:docs/tasks/P1-WORLD-01.md` 核对本版要求。已有分页代码可以复用。旧版额外实现保留在原分支，交接时列出供 Codex 评审，别混入分页提交。首次开始可在新目录执行以下命令。

```sh
git clone --branch task/p1-world-01 https://github.com/GallonHong/OpenWorldForge.git owf-world-dev
cd owf-world-dev
git switch -c feature/world-grid
```

先读 [AGENTS.md](../../AGENTS.md)、[架构第 2–4 节](../ARCHITECTURE.md)和[编辑契约](../CONTRACTS.md)。只需 Rust stable、rustfmt、Clippy 和现有标准库即可开始，无需等待桌面环境。

### 交付一 · 坐标往返

保留已有的 `PAGE_EDGE`、`page_offset` 及其测试。下面是本轮 Rust 模块接口，坐标数组按 X、Y、Z 排列。

- `split(at: [i32; 3]) -> ([i32; 3], u16)` 按轴调用现有换算，返回页坐标和页内序号。页边长 16，序号为 `x + 16*z + 256*y`，范围 0–4095。
- `join(page: [i32; 3], index: u16) -> Option<[i32; 3]>` 还原世界坐标。序号越界或任一轴结果超出 i32 时返回 `None`，不可截断或溢出。
- 验收样例为 `[-1, 16, -17]` 对应页 `[-1, 1, -2]`、序号 255。逐轴覆盖 i32 两端和 −17、−16、−1、0、15、16，验证一页内 4096 个位置的唯一性与往返。补测无效页坐标及序号 4096。

### 交付二 · 稀疏页容器

提供 `SparseGrid<T>`，对外支持 `new()`、`get(&self, at: [i32; 3]) -> Option<&T>`、`insert(&mut self, at: [i32; 3], value: T) -> Option<T>` 和 `remove(&mut self, at: [i32; 3]) -> Option<T>`。写入和移除返回旧值。按页组织内存，不为未访问区域分配整片空间。

- 缺格返回 `None`。显式空气由调用方作为普通值传入，例如 `Some(&0u8)`，不在通用容器里定义方块含义。移除仅清除容器内的值，编辑层如何恢复下层数据由 Codex 负责。
- 测试读取缺页不分配、跨页互不覆盖、替换返回旧值、移除最后一格回收空页。用一个非 Copy 类型跑通外部调用。页数量可以在模块内测试，不必公开内部存储。
- 不实现权限、锁定、编辑事务、预览、历史、文件格式、调色板压缩或界面。不要改依赖、锁文件、协议或其他模块。

## 验收与交接

```sh
cargo fmt -p owf-world -- --check
cargo clippy --locked -p owf-world --all-targets -- -D warnings
cargo test --locked -p owf-world
cargo test --locked -p owf-session
git diff --check
git diff --cached --check
```

有完整环境时再跑 `pnpm check`。仅暂存约定的三个文件，核对暂存清单后提交。交接时给出分支、提交号、公开接口测试位置、实际通过和未完成的检查。有权限时推送自己的工作分支，否则保留本地提交并提供补丁。不要自行合并。

由 Codex 验证旧启动握手兼容，接入真实方块状态，再按 A01 验收单格预览、柜台混合修改整笔拒绝和桥头保护。分页测试仅验证数据层。A01 的编辑与会话验收另行记录。
