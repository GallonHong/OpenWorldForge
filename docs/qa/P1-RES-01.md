# P1-RES-01 验收与实测记录

本报告记录 `feature/resource-resolver`（基于 `origin/task/p1-res-01` / `c00cdc46`）在纯 TypeScript 只读 `PackSource` 边界下的资源索引与方块状态六面解析实现、测试与实测数据。不包含归档解压、本地游戏目录读取、PNG 解码、GPU 纹理数组或编辑器 UI。

## 1. 测试环境

| 项目 | 值 |
| --- | --- |
| 操作系统 | macOS 26.6（arm64） |
| CPU | Apple M2 Max |
| Node.js | `v24.18.0` |
| pnpm | `11.24.0`（通过 `packageManager` 字段执行） |
| TypeScript | `5.9.3`（strict + `noUncheckedIndexedAccess`） |
| Vitest | `4.1.12` |
| Vite | `7.3.8` |

## 2. 执行命令

```sh
pnpm install --frozen-lockfile
pnpm check:web
git diff --check
git diff --cached --check
```

- `pnpm check:web` 涵盖 Prettier 格式检查、`tsc --noEmit`、Vitest 全包测试（8 个测试文件 / 26 个用例）与 `@owf/desktop` Vite 构建，全部通过。

## 3. 接口与接入示例

入口文件：[resolver.ts](../../packages/client/src/resources/resolver.ts)

```ts
import { createResolver } from '@owf/client/src/resources/resolver';
import type { PackSource } from '@owf/client/src/resources/types';

// packsHighToLow 必须从高优先级到低优先级排列，路径已去除外层目录。
const resolver = createResolver(packsHighToLow satisfies readonly PackSource[]);

// 面序固定为 0=west, 1=east, 2=down, 3=up, 4=north, 5=south。
const face = await resolver.resolve({ id: 'minecraft:oak_log', properties: { axis: 'z' } }, 0);
if (face) {
  // face.pack: 输入 PackSource.key
  // face.path: 真实存在的 PNG 相对路径
  // face.turns: 从该面正面看顺时针 90° 次数 (0..3)
  // face.tint?: 'grass' | 'foliage' | 'water'
}

// 去重、带来源且有数量上限（512）的诊断列表。
console.log(resolver.warnings);
```

## 4. 模块划分与安全边界

- `resolve/constants.ts`：面序常量与安全上限（单 JSON `2 MiB`、模型继承深度 `16`、纹理变量链深度 `16`、变体/多部件展开上限 `256`、去重诊断上限 `512`）。
- `resolve/index.ts`：大小写敏感路径校验（拒绝绝对路径、Windows 盘符、`..`/`.`、反斜杠、协议头、控制字符）、命名空间解析、`WarningCollector`、`PackIndex`（分离 Java/Bedrock 视图、字节与 JSON 并发读取合并缓存、按实例完全隔离）。
- `resolve/java_rotation.ts`：右手 Y-up 坐标下 `x`/`y` 直角旋转、`uvlock` 与面 UV 旋转换算（西、东、下、上、北、南）。
- `resolve/java.ts`：`blockstates`（`variants` / `multipart` `AND`/`OR`/`|` / 加权代表项）、`models/block`（`parent` 继承与环检测、`cube_all`/`cube_column`/`cube_column_horizontal`/`cube_bottom_top`/`orientable`/`orientable_with_bottom`/`cube` 内建模板、完整立方体 `elements` 与裁切 UV 回退）、`#变量` 链与环检测、默认/显式命名空间与独立 PNG 覆盖。
- `resolve/bedrock.ts`：`manifest.json` 校验、`blocks.json`（短名/命名空间、全表面、`up`/`down`/`side` 与六面单独引用、跨包按面回退）、`textures/terrain_texture.json`（字符串、对象、数组、`variations`、省略 `.png`）、`flipbook_textures.json` 动画提示、TGA 提示与缺行为包提示。

## 5. 1024 状态稳定性与缓存实测

测试位置：`packages/client/src/resources/resolver.test.ts`（不设机器相关耗时断言）。

| 指标 | 实测值 |
| --- | ---: |
| 不同状态数 | `1,024` |
| 两轮总面解析次数（`1024 × 6 × 2`） | `12,288` |
| 第 1 轮底层 `pack.read()` 次数 | `2,048`（每状态恰好 1 次 `blockstate` + 1 次 `model`） |
| 第 2 轮底层 `pack.read()` 次数 | `0`（缓存命中率 `100%`） |
| 第 1 轮耗时（冷缓存） | `87.16 ms` |
| 第 2 轮耗时（热缓存） | `3.53 ms` |
| 两轮结果逐项一致 | 是 |
| 诊断警告数 | `0` |

## 6. 已知例外与未验证项

- **刻意回退（安全返回 `undefined` 并输出去重诊断）**：
  - Java 非整块元素（如台阶/楼梯）、带任意角度旋转的元素、裁切 UV（非 `[0,0,16,16]`）、循环 `parent` 或 `#变量`、非 90° 倍数旋转。
  - 基岩版仅有 `.tga` 无 `.png`、仅动画无静态 PNG、缺少行为包定义的自定义非 `minecraft` 方块。
  - 含 `..`、`\`、绝对路径、协议头、控制字符或超 `2 MiB` 的 JSON/引用。
- **近似处理（输出去重诊断）**：
  - Java 加权多选变体（无世界坐标输入）按最大权重（同权取首项）选稳定代表项。
  - 基岩版多条目或 `variations` 数组取首个可解析 PNG。
  - 基岩版 `flipbook_textures.json` 存在静态 PNG 时返回首帧 PNG。
  - Java 多层完整立方体（如草方块叠加层）保留首层基础纹理。
- **未验证项**：
  - 未接入真实游戏 JAR/ZIP/MCPACK 文件与用户自定义纹理包。
  - 仅在 macOS arm64 环境执行前端校验，未在 Windows 桌面 WebView2 环境下复测。
