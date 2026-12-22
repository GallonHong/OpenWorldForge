# P1-STATE-01 阶段 A · 方向状态变换与上游对照报告

- 分支：`feature/p1-10-blueprint-placement`（基线 `origin/integration/p1-blueprints`，包含 `4f0836cc42f78f04e36744b65e6bceb4a9c31acc`）
- 上游参考：[ariamather/Archivox `d3df54cf`](https://github.com/ariamather/Archivox/tree/d3df54cf229ef47166b48de3a71d542ad08c44e6) 的 `packages/mod-resources/src/state-rotation.ts`（仓库外检出 `../owf-archivox-ref`，仅作离线对照，Rust 运行时不启动 Node）

## 1. 支持矩阵与缺口修复

| 属性 / 类型 | 修复前 | 阶段 A 后 |
| --- | --- | --- |
| 原版直轨/弯轨/上坡轨 `shape`（4 种白名单） | 未处理 | 支持镜像后顺时针 90° 旋转（含 `ascending_*`），非白名单或异常值保留并告警 |
| 模组轨道 / `create:track` `shape` | 未区分 | **显式保留并告警**（不按名称正则误判为原版铁轨） |
| Java 文本 `rotation="0".."15"`（`minecraft:` 命名空间） | 一律告警保留 | 支持文本 `"0".."15"`（禁前导零）：X 镜像 `(16-v)%16`，Z 镜像 `(24-v)%16`，顺时针 90° `(v+4k)%16`；整数型或非原版命名空间保留并告警 |
| `horizontal_facing` / `horizontal_axis` | 未处理 | 支持标准水平方向/轴变换，非法值保留并告警 |
| 原版 `orientation`（如 `minecraft:jigsaw`） | 未处理 | 按 `_` 分段变换水平方向分量，`up`/`down` 不变 |
| 双箱 `minecraft:chest` / `trapped_chest` 的 `type=left/right` | 未处理 | 镜像时互换 `left`/`right`，纯旋转不变 |
| `facing_direction` / `cardinal_direction` / `weirdo_direction` / `direction` / `minecraft:*` | 保留并告警 | 继续保留并告警（不按 Java 规则猜测基岩数字枚举） |

## 2. 10,000 组上游差分对照（`tools/archivox-state/compare.mjs`）

命令：`node tools/archivox-state/compare.mjs --upstream ../owf-archivox-ref`

- 环境：Node `v24.18.0`，`darwin arm64`（Apple M2 Max）
- 总组合：**10,000**（`498.8 ms`）
  - **完全一致**（`mirror=none|x`）：`5,864`
  - **上游拒绝 / OWF 保留并告警**（如 `create:track`、`weirdo_direction`）：`514`
  - **有意策略差异**（`mod:custom_rail[shape=south_east]`：上游用 `/(?:^|[:_])rail$/u` 正则旋转模组铁轨，OWF 严格限定 4 种原版铁轨白名单，保留原值并告警）：`245`
  - **OWF 独有 `mirror=z`**（上游仅导出 `reflectCopiedPropertiesX`）：`3,377`
  - **非预期差异**：`0`

## 3. 测试与验证口径区分

- **Rust 单元/集成/10,000 组群不变性测试**：`crates/world/tests/state_transform.rs` 通过（含 `Clipboard::paste`、`move_selection`、`linear_array` 跨负坐标页与告警坐标验证）。
- **工作区回归**：`cargo fmt --all -- --check`、`cargo clippy --locked -p owf-world --all-targets -- -D warnings`、`cargo test --locked -p owf-world -p owf-session -p owf-geometry -p owf-formats`、`cargo test --release --locked -p owf-world` 全部通过。
- **Minecraft 客户端实机验证**：**未执行**。
