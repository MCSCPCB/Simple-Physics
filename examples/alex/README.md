# Alex 换装 · Simple Physics

这是一个独立的基岩版玩家资源包，使用本目录 [Alex 原模型](alex.bbmodel) 的贴图和动作。只想试效果，直接导入 [Alex-Wardrobe.mcpack](Alex-Wardrobe.mcpack)，不需要安装 Blockbench、插件或行为包。

## 在游戏里对比

1. 使用基岩版 **1.26.40** 或更高版本。先在测试世界单独启用 **Alex 换装 | Simple Physics**。不要同时启用 A&S 或其他替换 `minecraft:player` 的包。
2. 打开已启用资源包的设置，在 **玩家换装** 下选择一档。更改设置后重新进入世界，让资源重新加载。
3. 切换到**第三人称**，先空手、不穿盔甲测试。两个 Alex 档位使用相同的模型和常规动作，适合走同一路线比较。

| 选项 | 看到的效果 |
| --- | --- |
| 原版玩家（默认） | 保留自己的皮肤和原版动作。 |
| Alex · 原动画 | 使用模型自带的行走、疾跑、坐姿、握拳动作和基础玩家姿态适配。 |
| Alex · 实时物理 | 在上一档的基础上，实时计算后发、左右刘海和胸前衣料的运动。 |

**推荐路线：** 从背后看，先走几步，再疾跑两秒后突然松开前进键。注意后发扬起的高度和停下后多摆的那一下。换到正面或侧面，左右转头，看两片刘海的滞后；观察急停时衣料的小幅回弹。最后走进水里停住，再上岸，观察头发浮起和回落。

换装只作用于本地玩家的第三人称世界模型。其他玩家、第一人称、背包纸娃娃、地图头像和旁观模式保留原版。此示例没有为所有装备、手持物、睡眠和特殊动作逐项适配；这些场景和实际帧率仍需游戏内确认。

## 离线对照

左边是原动画，右边是实时物理。画面由相同的动作采样和导出后的几何、Molang 生成，不是游戏录像。最后一段对两侧同时切换入水查询，未绘制水面。也可查看[五组定格对比](comparison.png)（上排原动画，下排物理）。

![行走、疾跑、急停、转头和入水的同步对照](comparison.gif)

## 在 Blockbench 调试

安装本仓库的[简易物理插件](../../README.md#安装)，打开 [alex_wardrobe.bbmodel](alex_wardrobe.bbmodel)。这是转换后的 Bedrock 实体工程，包含贴图、关键帧和物理配置。`alex.bbmodel` 是保留的原始工程。

进入 **物理模式**，播放 `walk` 或 `run`。展开 **物理世界 → 预览输入**，尝试以下数值。只播放动作不会自动模拟游戏里的移动速度。

| 情景 | `q.ground_speed` | `q.is_in_water` |
| --- | ---: | ---: |
| 无风静止 | 0 | 0 |
| 行走 | 3.5 | 0 |
| 疾跑 | 5.6 | 0 |
| 水中静止 | 0 | 1 |

预览输入只用来调试，游戏里由玩家的实际查询值驱动。后发使用 `2 × 4` 布料，两片刘海各用 `1 × 2` 布料，胸前衣料用低细分软体，中央接缝跟随变形。碰撞只取头和上下躯干的三个方块，并按发片排除不相关的碰撞体。总计 55 个点（含 12 个被动跟随点）、27 个面片，3 个子步、2 轮约束。水中效果按整个玩家的入水状态切换，不计算逐点水位。

## 导出和重建

手动导出实时片段时，目标类型选 **实体**，标识填 `minecraft:player`，查询模型别名填 `aw_pose`，可见渲染控制器填 `controller.render.aw.alex`。参照[接入说明](../../README.md#接入已有资源包)合并到普通换装包。不要在已经合并过的成品包里重复追加动画调用。

- [model.ts](model.ts) 转换模型、合成贴图并保留常规动作。[wardrobe.ts](wardrobe.ts) 接入玩家定义、设置和动作状态机。
- [physics.ts](physics.ts) 配置物理，调用插件的标准 `createPhysicsScene()` 和 `buildPhysicsFragments()`。宿主提供无方块的查询骨架 `aw_pose`，可见 Alex 接收模型补丁。启用条件是 `v.sp_enabled=v.aw_live;`，未手改物理动画、求解公式或调用顺序。
- [build.ts](build.ts) 在 30、60、120 FPS 的模拟时间步下执行导出片段，核对换装条件、物理开关、急停、入水和回落，并检查打包结果。[review.ts](review.ts) 生成离线对照图。

要从源码重新生成示例，在仓库根目录安装主项目依赖，再执行下面的 PowerShell 命令。`BEDROCK_RESOURCES` 指向本机游戏的 `data/resource_packs` 目录，其中需有 `vanilla_1.21.130/entity/player.entity.json`。示例构建以原始 `alex.bbmodel` 和脚本配置为输入，**会覆盖** `alex_wardrobe.bbmodel`、成品包和对照图；自己调参请另存工程。

```powershell
npm.cmd install --prefix examples/alex --ignore-scripts --no-package-lock
$env:BEDROCK_RESOURCES = 'D:\MINECRAFT\LeviLauncher\games\versions\1.26.40.05\data\resource_packs'
node scripts/test.mjs examples/alex/build.ts
```
