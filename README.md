# Simple Physics

面向 Minecraft 基岩版实体的 Blockbench 物理插件，支持刚体、布料、软体和曲线链。

物理动画可烘焙为关键帧，也可在游戏中由 Molang 实时驱动。

## 快速开始

适用于 Blockbench 5.0+（桌面版和网页版）。

1. 下载 [simple_physics.js](dist/simple_physics.js)，在「文件 → 插件」中选择「从文件加载插件」。
2. 打开「Bedrock 版实体」项目，切换到「物理模式」。
3. 在大纲中选中分组，通过「物理属性」面板启用组件。播放时间线即可预览效果。

标有 `fx` 的参数支持 Molang 表达式。物理设置随 `.bbmodel` 项目保存。

[披风示例](examples/wind_cape_ready.bbmodel)沿用[原始模型](examples/wind_cape.bbmodel)的躯干动画，披风本身没有关键帧。躯干停下后，下摆仍会摆动片刻。

## 动画烘焙

选择「物理 → 烘焙 → 烘焙为动画」，按指定帧率采样。默认将关键帧写入新动画 `physics_baked`。

写入「当前动画」会替换物理骨骼的整条位置、旋转和缩放轨道，包括烘焙范围外的关键帧。

## 实时模拟

选择「物理 → 导出物理资源包」，指定目标实体或附着物。实时模拟无需烘焙。

目标标识符取自 `description.identifier`，模型别名为 `description.geometry` 中的键名（如 `default`）。若有「渲染控制器」一栏，填写使用该模型的控制器标识符。

### 合并资源包片段

导出的 ZIP 无法直接安装。将其中的 JSON 片段合并到现有资源包，重新导出时替换旧片段。

- **动画**　将动画定义合并到 `animations`。
- **实体或附着物**　在 `description` 中合并动画别名和脚本，更新 `queryable_geometry`。
- **模型**　按名称更新或添加骨骼。`cubes: []` 表示清空该骨骼原有的方块。
- **渲染控制器**　将对应控制器的 `rebuild_animation_matrices` 设为 `true`。

仅当模型结构发生变化时，才会生成模型和渲染控制器片段。

### 动画脚本

在 `description.scripts` 中，将 `initialize` 和 `pre_animation` 的条目分别追加到同名数组。保留 `should_update_bones_and_effects_offscreen: true`，使实体在画面外时仍能更新骨骼。

物理模拟需要读取当前帧的骨骼姿态。将 `animate` 条目追加到驱动动画和控制器之后，保留原顺序、条件和重复调用。

模拟默认开启。自定义启用条件时，仅将 `pre_animation` 中 `v.sp_enabled=1;` 的 `1` 替换为 Molang 表达式，如 `q.is_in_water`。

## 从源码构建

```sh
pnpm install --frozen-lockfile
pnpm build
```

构建产物为 `dist/simple_physics.js`。
