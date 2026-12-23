# 第一阶段：`MCVoxelAI` 基线验证计划

本目录用于记录基于 [MCVoxelAI](https://github.com/ChthollySeniorious1105/MCVoxelAI)（**MIT**）的**轻度探针验证计划**。

> **核心原则**：借壳测数据与硬件，**不**把 `MCVoxelAI` 整套多阶段系统背进 OpenWorldForge 主工程。

---

## 一、本阶段只验证三件事

1. **输入桥接与数据合格度**：编写薄转换脚本，将 `ml/data/` 中清洗并通过试跑验收的 `.mcstructure`（Bedrock 小端 NBT）转为 `MCVoxelAI` 可读取的体素张量输入；确认尺寸分桶、朝向对齐和 Tight Crop 无损。
2. **Apple Silicon（M5 Max 128GB MPS）实测基准**：
   - 单模块（优先体素重建 / PartNet3D 子模块）前向与反向训练吞吐；
   - MPS 算子兼容性（记录是否存在需要回退 CPU 的算子）；
   - 峰值统一内存占用与单 epoch 耗时。
3. **可合法复用的 MIT 零件评估**：逐项审查以下底层工具思路，确认后续迁移进 `ml/part-gen/` 时保留原作者版权声明与 MIT 许可证：
   - 90° / 180° / 270° 旋转增强时的方块朝向属性联动表（`stairs` / `slab` / `trapdoor` / `log` / `fence_gate` 等）；
   - 方块语义归类表（墙体 / 屋顶 / 窗户 / 柱框 / 光源 / 装饰）；
   - 体素连通性检测、悬空检查与简单评估指标。

---

## 二、明确不做（防止偏航）

- **不**引入 `MCVoxelAI` 的 WebGL Studio 到 OpenWorldForge 桌面端；
- **不**引入其 `ArchDSL` / `ArchSynth` 替代 OpenWorldForge 的模块化语法与 MCP；
- **不**在小数据阶段同时串联微调全套 VAE + Rectified-Flow DiT + PartNet3D + Painter 多阶段模型；
- **不**将任何第三方数据集或本地 `.mcstructure` 提交至本仓库。

---

## 三、退出条件（进入第二阶段）

满足以下条件即可冻结基线探针、转入 [`../part-gen/`](../part-gen/README.md)：

- 至少跑通 1 轮小批量（30–50 样本）的 MPS 训练与采样/重建验证，并记录基准数据；
- 确认首批 `300–500` 个高质量 `parts/` 样本已按统一规范完成清洗、分桶与标注；
- 明确列出准备抽离复用的 MIT 工具模块及版权归属说明。
