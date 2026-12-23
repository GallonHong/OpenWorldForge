# P1-13 · 本地素材库交付与验收报告

- 分支：`feature/p1-13-asset-library`
- 基线：`origin/main` `5647102`（包含 `e350478` 产品基线；远端已同步至 `eec3a7e`）
- 契约：`.agents/contracts/P1-13.md`（素材身份与版本契约 v1）
- 并行边界：未触碰 Codex 独占的 `contracts/library-*`、`packages/client/src/library-contract.test.ts`、调度文件与其他分支。

## 1. 上游复用核查

- **直接复用**：`packages/client/src/assets.ts`（`assetInput`、`importAsset`、`MAX_ASSET_FILE_BYTES`）、`packages/client/src/blueprints.ts`、`packages/client/src/archivox/`（`decodeSchematic` / `decodeExtra`）、`apps/desktop/src/AssetPanel.tsx`、`crates/session/src/editing/asset.rs`（`plan_place`）、`@owf/ui` 基础组件与设计变量。
- **源码参考**：固定上游 `ariamather/Archivox` `d3df54cf229ef47166b48de3a71d542ad08c44e6` 的 `apps/studio/src/storage.ts`（`Asset`/`AssetVersion`/`listAssets`/`saveAsset`）与 `AssetLibrary.tsx`；未直接拷入工程专属记录模型或新依赖，避免混淆工程内资产与跨工程全局库。

## 2. 里程碑完成情况

| 里程碑 | 内容 | 状态 |
| --- | --- | --- |
| 1–4 | 四格式样本、独立 IndexedDB/Memory 四仓存储、契约 v1 校验、同名防覆盖、不可变新版本、精确版本引用、批量失败隔离 | 已完成并合入 `22cd6d3`（CI `51251053680` 已通过） |
| 5 | `ThumbnailQueue` 按需并发受限（并发 2、内存上限 64）等轴 SVG 缩略图、占位图回退、丢弃重建 | 已完成 |
| 6–7 | `LibraryDrawer.tsx` / `library.css`：默认收起、单一“＋ 添加”入口、全部/最近/收藏视图、中文搜索/标签/格式筛选、分页（12 项/页）、`Ctrl+Space`、IME 安全、分层 `Esc`、780×520 与 1280×800 响应式 | 已完成 |
| 8–9 | 精确版本选择、拖入视口（`application/x-owf-library-ref`）与键盘“放置”替代入口、联动 `AssetPanel` 选中、取消不写入、移除库记录后工程独立重开 | 已完成 |
| 10–12 | 缩略图单测、`tests/web.spec.ts` Web E2E、`tests/desktop.spec.ts` 同 profile 两次启动桌面 E2E、`docs/EDITING.md` 与本报告 | 代码与单测完成；Windows WebView2 E2E 交由 CI 与 Codex 复测 |

## 3. 生产调用点

- `packages/client/src/library/{types,store,thumbnails,index}.ts`
- `packages/client/src/index.ts`
- `apps/desktop/src/{LibraryDrawer.tsx,library.css,AssetPanel.tsx,main.tsx}`
- `tests/{web,desktop}.spec.ts`

## 4. 验证与未验证项

- **本地 Mac 已验证**：`pnpm check` 全量（Prettier、`tsc --noEmit`、Vitest、`build:web`、`cargo fmt`、`cargo clippy --workspace --all-targets --locked -- -D warnings`、`cargo test --workspace --locked`）。
- **未在 Mac 验证（如实标注）**：
  1. 本机 macOS 缺少 Playwright Chromium（详见 `pnpm test:e2e` 输出说明），Web 与 Windows 桌面 E2E（含同 profile 两次启动 IndexedDB 持久化）待 GitHub Actions Windows runner / Codex 复测。
  2. 未在 Minecraft Java / Bedrock 客户端实机加载导出文件。
  3. `.mcstructure` 缩略图当前采用清晰等轴格式/平台占位图，避免在浏览器侧重复实现完整基岩调色板网格解析器；不阻断放置与编辑。
