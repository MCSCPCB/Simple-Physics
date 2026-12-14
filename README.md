# Simple Physics

面向 Minecraft 基岩版实体的 Blockbench 物理插件。支持刚体、布料、软体和曲线链。

在时间线上预览物理效果，导出 Molang 供游戏实时计算，或将模拟结果烘焙为关键帧。

## 安装

Blockbench 5.0 及以上版本（桌面版和网页版） · **Bedrock 版实体** 项目

在 **文件 → 插件** 中选择 **从文件加载插件**，打开已下载的 [simple_physics.js](dist/simple_physics.js)。

## 披风示例

打开[披风示例](examples/wind_cape_ready.bbmodel)，切换到 **物理模式**，播放 `animation.wind_cape.swing`。

只有躯干 `body` 带有关键帧。从侧面看，披风上沿紧随肩部，下摆则在躯干换向后继续摆动片刻。

<details>
<summary>从初始模型制作披风</summary>

打开[初始模型](examples/wind_cape.bbmodel)，切换到物理模式。分组在大纲中选择，参数在 **物理属性** 面板中设置。

1. 选中 `body`，启用碰撞，碰撞形状选「模型方块」。
2. 选中 `cape`，启用布料，保留默认的棉布预设和 `2 × 2` 细分。
3. 展开「形状与钉固」，只勾选「上边」，钉固目标选「父级分组」。

取消上边的钉固后，披风会沿着躯干滑落。物理设置随 `.bbmodel` 项目保存。

</details>

<details>
<summary>细分、阻力与阻尼（可选）</summary>

**细分**　增加纵向段数，披风沿长度方向的弯曲会更平滑。

**阻力**　选择「物理 → 添加力场」。在「物理对象」面板中将类型设为「阻力」，强度设为 `0`，二次阻力设为 `0.3`。移动越快，披风受到的阻力越大。

**阻尼**　选中 `cape`，展开「动态参数与瞬时速度」，单击「阻尼倍率」旁的 **fx**，输入 `q.is_in_water ? 3 : 1`。入水后摆动衰减得更快。可在「物理世界 → 预览输入」中切换 `q.is_in_water` 对比效果。

</details>

## 实时模拟

选择 **物理 → 导出物理资源包**，无需烘焙。导出的 ZIP 不能直接安装，需将其中的 JSON 片段合并到现有资源包。

<details>
<summary>导出设置与文件合并</summary>

选择「实体」或「附着物」，按目标文件的 `description` 填写导出设置。

- 目标标识符取 `identifier` 的值。
- 模型别名取 `geometry` 中的键名。例如 `"default": "geometry.wind_cape"` 对应 `default`。
- 若显示「渲染控制器」，填写使用该模型的控制器标识符。

单击「预检片段」，确认后选择「保存 ZIP」。按字段合并，保留原文件中的其他内容。再次导出时替换旧片段。

| 目录 | 合并方式 |
| --- | --- |
| `animations/` | 将动画定义合入 `animations`。 |
| `entity/` 或 `attachables/` | 在 `description` 中合并 `animations` 别名，更新 `queryable_geometry` 和 `scripts`。 |
| `models/entity/` | 按模型标识符和骨骼名更新字段，添加新骨骼。`cubes: []` 表示清空原方块。 |
| `render_controllers/` | 将对应控制器的 `rebuild_animation_matrices` 设为 `true`。 |

模型和渲染控制器片段仅在几何结构有变化时生成。

**脚本顺序**

1. 将 `initialize` 和 `pre_animation` 的条目分别追加到 `description.scripts` 下的同名数组。
2. 将 `animate` 条目追加到驱动骨骼的动画和控制器之后。保留原顺序、条件和重复调用，确保物理计算读取当前帧的姿态。
3. 保留 `should_update_bones_and_effects_offscreen: true`。

**启用条件**

模拟默认开启。自定义条件时，只替换 `pre_animation` 中 `v.sp_enabled=1;` 的 `1`。以下示例要求属性 `demo:state` 对客户端可见，且仅在值为 `2` 时启用模拟。

```json
"(v.sp_rt_world)?{v.sp_enabled=q.property('demo:state')==2;};"
```

停用时由普通动画接管。再次启用时从当前姿态开始模拟。

</details>

## 动画烘焙

选择 **物理 → 烘焙 → 烘焙为动画**，设置时长和采样帧率。默认生成新动画 `physics_baked`。

写入「当前动画」会替换物理骨骼的整条位置、旋转和缩放轨道，包括烘焙范围外的关键帧。

## 参考

<details>
<summary>组件与面板</summary>

在大纲中选择分组后，使用「物理属性」面板添加组件。同一分组只能启用刚体、布料、软体中的一种。

| 组件 | 用途 |
| --- | --- |
| 刚体 | 模拟物体的运动与碰撞。多个刚体可通过关节连接成布娃娃。 |
| 布料 | 将薄方块细分为可弯曲的网格，用于披风、衣摆等。 |
| 软体 | 模拟软垫等物体受力后的形变与回弹。 |
| 曲线链 | 根据两端的位置和朝向调整 4–64 段骨骼，用于软管、线缆等。 |
| 碰撞 | 为布料和软体提供随骨骼移动的碰撞表面。 |

「物理对象」管理力场、刚体约束和钉固区域。「物理世界」设置重力、预览地面和解算品质。

</details>

<details>
<summary>分段布料与自动缝合</summary>

同一布料分组内，沿边相接、折叠或略有搭接的布片默认自动缝合。两侧细分段数可以不同。仅在角点接触的布片不会自动连接。

分段衣摆只需在父分组启用布料并钉固上边。若在子分组单独启用布料，两段将独立模拟。

手动缝合时，在「形状与钉固 → 连接网格点」中设置目标长度，再依次选择两侧的网格点。`0` 表示合拢两点，`-1` 表示保留初始间距。

</details>

<details>
<summary>常见问题</summary>

| 现象 | 检查项 |
| --- | --- |
| 物理属性面板为空 | 在大纲中选中分组，单个方块没有独立的物理设置。 |
| 披风穿过身体 | 打开「物理 → 显示 → 碰撞体」检查轮廓，确认布料已启用「对象碰撞」。 |
| 预览卡顿 | 降低细分段数，减少参与碰撞的分组，再选择「物理 → 重置模拟」。 |
| 烘焙后找不到布料或软体的关键帧 | 查看名称以 `sp_deform_` 开头的辅助骨骼。 |
| 游戏中出现重影 | 按模型片段中的 `cubes: []` 清空对应骨骼的原方块。 |
| 找不到骨骼 | 检查 `queryable_geometry` 指向的模型和当前显示的模型是否都包含所需骨骼。 |

</details>

<details>
<summary>从源码构建</summary>

安装 Node.js 和 pnpm，在仓库根目录运行以下命令。构建产物为 `dist/simple_physics.js`。

```sh
pnpm install --frozen-lockfile
pnpm build
```

</details>
