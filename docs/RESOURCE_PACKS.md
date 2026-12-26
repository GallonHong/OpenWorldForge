# P1-06 · 本地资源与体素材质

## 使用方法

1. 从工具栏打开“资源包”。桌面版检测标准 Minecraft Java 版本目录中按数字命名的版本，提供版本列表。首次进入体素场景、素材库或世界规划时自动尝试最高数字版本。手动选择其他版本后点“载入原版”。找不到游戏时可直接选择本机 JAR。材质图的方块配比与立面复核使用同一套资源顺序，立面复核还可切换到真实方向的贴图。
2. “导入资源包”接受 JAR、ZIP 或 MCPACK，“选择文件夹”接受解压后的单个资源包。加载器只读取清单、模型、方块状态、贴图和相关元数据，不执行包内代码，不向网络发送资源。层级与自定义包仅保留在当前会话。
3. 在小屋场景中点“打开体素示例”，或通过桌面版打开 [.mca 或 .mcstructure](VOXEL_PREVIEW.md)。松林小屋是手工组合的部件样例，保留自身配色。
4. 上面的包优先。用勾选、上下箭头和移除按钮调整层级。切换只更新纹理与面属性，不修改方块、相机、机位和选择。选中方块后可查看命中面的贴图缩略图、来源和文件名，悬停查看完整包内路径。
5. 底栏显示贴图覆盖率，按已生成的各矩形格数加权，并向下取整。它反映当前预览外露面中有多少匹配到了可解码 PNG，不代表整个游戏资源或异形模型的还原程度。展开“解析提示”或“示意色回退项”检查缺失情况。

## 解析接口

通过公开入口引入类型与工厂。包顺序变化需要新建实例。pack 为实际提供 PNG 的资源包 key，路径相对资源包根目录。西、东、下、上、北、南分别对应 0–5，turns 为从外侧看顺时针旋转的 90° 次数。

```ts
import { createResolver, type PackSource } from '@owf/client';

export async function westFace(packsHighToLow: readonly PackSource[]) {
  const resolver = createResolver(packsHighToLow);
  const face = await resolver.resolve({ id: 'minecraft:oak_log', properties: { axis: 'z' } }, 0);
  return { face, warnings: resolver.warnings };
}
```

- 资源包必须含 Java 的 `assets/<namespace>/textures/block/*.png` 或基岩版的 `textures/blocks/*.png`。允许外层目录。每个文件最多一个包，拒绝加密、越界和重复路径。
- Java 使用 blockstates、模型继承和纹理变量。基岩版支持 blocks.json 与 terrain_texture.json 映射。解析器返回 undefined 时尝试常见文件名。PNG 损坏时尝试更低层资源，仍缺失则保留示意色。详见[解析器验收报告](qa/P1-RES-01.md)。
- WebGL 2 纹理数组使用 64 × 64 像素的统一图层、就近采样与多级纹理，按当前可见面面积优先加载。最多 512 层，同时受显卡限制。合并矩形保留逐格 UV。水平原木端面、草地方块顶底面和侧面可独立解析。
- 当前使用整格几何、固定染色、低透明度像素裁剪。纵向方形序列按每秒 8 帧预览，最多 32 帧。未实现精确动画时序、群系混色、透明排序、异形几何、着色器包或高分辨率原样输出。线框模式沿用几何显示。
- 自动检测版本 JAR 上限 96 MiB，手动包上限 128 MiB，最多 60000 个条目，每个候选资源最多 8 MiB，单个模型或映射 JSON 最多 2 MiB。归档解析依赖 `@zip.js/zip.js` 2.28.0，[BSD-3-Clause 声明](../apps/desktop/public/zip-js-LICENSE.txt)随应用静态资源分发。
- 仓库只发布读取逻辑与自制测试向量。不要提交原版 JAR、第三方资源包、贴图或使用私人地图的测试截图。

## 复核

执行开发指南中的完整检查。自动化测试覆盖六面坐标、模型与纹理覆盖、损坏资源回退，以及切换 ZIP 和 MCPACK 前后图像与选中方块的变化。没有安装 Minecraft 的机器也能运行。原版资源实测另用本机合法客户端进行。
