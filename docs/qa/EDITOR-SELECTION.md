# 编辑器选区、独立组与本机草稿

本轮只用合成数据。主窗口和拆窗由集成入口负责。未启动正式桌面，未读取玩家存档。

## 选区 W03b / W03c

- 主视口和选区详情共用 `useEditorSelection`。两个镜头分别创建视口，详情可隔离、揭顶、打点和补扣。详情关闭不销毁任务。选区操作通过 `onHistory` 加入全局撤销顺序。
- `inspect_observation` 的独立手动蒙版请求使用 Rust `Review::preview_selection`，不接管批次、不写工程。点击建筑只选实际包含该格的唯一建筑根。多点分割继续使用原有引导求解器。手动增减按世界坐标保存，重算后合并。空气和未知格不能手选，点与手选冲突须先改点。
- 单次最多 65,536 格，水平各轴 128 格，垂直 512 格，至多 64 个点。自动按触边方向补读四轮，每轮核对重叠状态、实体信息和目标成员。不能可靠补齐时保留已验证的蒙版，显示原因并禁止确认。明确有限蓝图允许把纯手选另标为局部素材，不把截断建筑判为完整。配对与迁移检查仍生效，依附和支撑仍需玩家检查。
- 入库前重读并验证状态与成员摘要，经 `SmartJob.storeReviewed` 复用截取、结构编码和素材库回执。IndexedDB 仅记录草稿坐标、摘要与回执。重开须有同一来源和可重新读取的范围。未保存源数据、原生凭据或孤立的未知页。

## 分组与草稿

- 普通放置按实际写入的非空气位置成组。选区可直接成组或随首次整体移动、旋转成组。复制产生独立组。组编辑中改窗保留其归属，增建雨棚自动加入，删除移出。退出后另建路灯不会自动加入。分组记录使用同一个工程历史游标。跨窗保留当前组，重新打开工程保留成员并退出临时编辑模式。
- 本机工程草稿与手动另存分目录。文件按工程键更新，完成临时写入和同步后才替换，过期代号不能覆盖或删除新版。只序列化已提交历史，空白新建工程也可保留。Java 草稿重开仍走 `fileInput` 和 Archivox。普通工程上限 18 MiB 加文件头，流式世界工程 66 MiB 加文件头。草稿只包含本次工程允许保存的窗口备份，不提供完整世界写回。
- 关闭或切换工程前由主窗口等候 `drafts.flush()`。失败时显示失败原因和重试入口。恢复与丢弃需从最近草稿明确选择。

## 聚焦验证

```powershell
cargo test -p owf-session --offline --locked --test p134_review --test editor_groups --test p133_portability
cargo test --offline --locked -p openworldforge --bin openworldforge drafts::tests
pnpm exec vitest run packages/client/src/project-drafts.test.ts packages/client/src/extraction/editor-selection.test.ts packages/client/src/extraction/entity-policy.test.ts
node tests/editor-selection-flow.mjs
```

- Rust 会话覆盖连排外墙、无点手选再补点、遗漏门半、冲突与取消、局部素材、跨负页放置、组内外增删、碰撞回滚、撤销重做、跨窗和离线重开。原生草稿测试用临时目录模拟临时文件不可写、损坏、旧请求和重试，未把真实磁盘写满。
- 客户端覆盖负坐标扩框、受阻格和换目标拒绝、重放摘要、稀疏 Java 结构回读、草稿序号及较大的 OWM1 文件头分流。大文件头测试不等同于完整大地图解码。
- 独立无头 Chromium 使用真实 React、详情视口、IndexedDB 与 Java 结构编码。测试通过视口回调传入模拟命中，模拟只读求解响应和库后端，核对详情关闭、主窗口补点、撤销重做、取消、回执及刷新恢复。原生算法和真实结构落位由上述 Rust 测试独立覆盖，真实双屏拖拽、主入口热键、实际关闭桌面及大存档性能仍由集成验收。