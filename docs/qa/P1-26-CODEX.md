# P1-26 · 地形事实与规则评分

Windows 入口为「选址与智能放置 → 地形选址」。`PlanningPanel → querySuitability → suitability_report → Editor::suitability_report`。只读采样实际地表、保护和已建道路，复用 `site_analysis` 的事实、评分与排序。默认显示当前工程或单个完整矩形，单位为格。无路段时明确标注使用北侧首个已知行估距。手算对照与真实地形报告分开，不把手算 A/B/C 当成现场最优坐标。

| 接路权重 D | 挖填权重 F | 甲 A | 乙 B | 推荐 |
| ---: | ---: | ---: | ---: | --- |
| 3 | 2 | 12 | 18 | A |
| 8 | 2 | 32 | 28 | B |
| 6 | 2 | 24 | 24 | A |

现场先创建 Java 超平坦工程，核对实际热图。再在「手算对照」输入权重并点「重新评分」，三次都排除覆盖保护石阶的 C，平分按稳定 ID 选择 A。初次自动化只改文本框就读取旧分数，已改成显式提交表单再断言。候选与编辑修订隔离，查看热图不生成历史。

运行 `cargo test -p owf-world --locked --test site_analysis`、`cargo test -p owf-session --locked --test planning` 与 `pnpm test:desktop -g P1-26` 可检查。地形旧契约与移山门廊两组共 10 项回归通过。热图限 256×256 列，按 3×3 地基估算。精确建筑占地交给仓库规划。

[统一构建、命令和边界](P1-22-28-WINDOWS.md) · [操作说明](../EDITING.md) · [数据契约](../CONTRACTS.md)
