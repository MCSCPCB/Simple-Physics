# 布料与软体实现依据

本模块生成纯 Molang 标量程序。JavaScript 只用于 Blockbench 编辑器、几何生成、
Molang 编译与离线解释执行；资源包不包含脚本运行时。

## 已有可行实现与本地适配

| 部分 | 依据 | 本地实现 |
| --- | --- | --- |
| 骨骼 TRS、度数三角函数、`Rz(-rz) Ry(ry) Rx(-rx)` | `ClothPhysics/tools/cloth.mjs` 的 `euler`、`R`、`frame` | `deformable.ts` 的 `frame` |
| 世界朝向、坐标重定位、20 Hz 位置插值 | 同文件 `origin`；`Simple-Ragdoll/core/program.mjs` 的 `anchorPrograms` | `deformableProgram` 的 capture 阶段 |
| 粒子、长度约束、固定点、阻尼 | `ClothPhysics` 的 `constraint`、`step`；下面的 Müller 参考实现 | 可变质量粒子、柔顺长度约束、目标约束 |
| 四角拟合成三层骨骼 | `ClothPhysics` 的 `cell`、`geometry`、`channels` | `fitTile`；outer rotation → middle scale → inner rotation |
| 细分块之间的几何与 UV 重叠 | 同文件 `meshVariants`、`geometry` | 布料内部边横向 8%、纵向 6% 的相邻纹理延伸；外边界不扩大 |
| 方块 UV、镜像、上下表面翻转、90° UV 旋转 | Blockbench `js/outliner/types/cube.js` 的 `updateUV`，`js/formats/bedrock/bedrock.js` 的 `parseCube` | `cubeFaces`、`sliceFace`、`remapFace`、`DeformableMesh` |
| 跨 Molang 表达式传值 | 已引入的 `ragdoll/core/chunks.mjs` | 原样使用其临时变量存活分析；跨段临时值提升为 `v` |
| 复用计算动画、顺序执行 | 已引入的 `ragdoll/core/compute.mjs` | 每个 capture/integrate/solve/end/finish 内核只生成一次，重复引用 |
| 休眠与移动骨骼唤醒 | `ClothPhysics` 的 `wake`、`step`，`VanillaRagdoll` 的稳定状态检测 | 足够小的实际位移持续 0.5 秒后休眠；目标、碰撞体或地形变化唤醒 |
| 动画驱动盒体碰撞、方块标签地形近似 | `ClothPhysics` 的 `upperFrames`、`upperContacts`、`contacts` | 通用骨骼盒体的局部空间排斥；地形按完整方块近似 |
| 接触材质 | `Simple-Ragdoll/core/dynamics.mjs` 的材质摩擦组合、法向反弹；披风的速度阻尼 | 地形摩擦按双方系数乘积开方，分离法向恢复与切向阻尼 |
| 渲染矩阵更新 | `ClothPhysics` 的 `renderController` | 仅为当前导出目标复制渲染控制器，开启 `rebuild_animation_matrices` |

ClothPhysics 固定版本：
`22d93df4566c87aac43d643b8eed31341bf90fb2`，来自用户本地 `.sample/ClothPhysics`。
其原实现是特定披风网格，**不具备任意体积软体支持**。
Simple-Ragdoll 的版本和修改记录另见 `ragdoll/PROVENANCE.md`。

Blockbench 的方块预览参考版本：
`9ce0c69767b69f2c73125e44fc93d3c700215260`。
原文件：
https://github.com/JannisX11/blockbench/blob/9ce0c69767b69f2c73125e44fc93d3c700215260/js/outliner/types/cube.js

## 体积软体的额外依据

Matthias Müller, *Ten Minute Physics — Soft Body Simulation*：
https://github.com/matthias-research/pages/blob/451ba6601ec951f9d1f70d776cb855aaf870fb3f/tenMinutePhysics/10-softBodies.html

使用 `getTetVolume`、`solveEdges`、`solveVolumes` 中的距离约束、带符号四面体体积、
体积梯度和质量加权位置修正。原实现使用 JavaScript 数组；本插件将同一类运算
展开为 Molang 标量赋值，数组和四面体拓扑只存在于生成器中。
该适配是本次新增工作，不能称作原披风样例已经验证的 Molang 软体实现。
许可证见 `TEN_MINUTE_PHYSICS_LICENSE.txt`。

新增的规则方块网格采用绕 000→111 对角线一致划分的六个四面体。
共享网格点，表面用与布料相同的三层骨骼拟合。模型转入世界坐标的 Z 翻转
会反转带符号体积；求解目标同时反号。离线测试检查了转换前后的体积朝向、
总体积保持、初始姿态还原、运动后有限数值，以及编译前后的数值一致性。
任意三角网格的四面体化、多方块焊接和任意连续表面蒙皮没有因此自动得到支持。

## 新增适配与参数刻度

以下内容属于本插件新写的适配，已有依据是上述算法和标量操作，
并非样例原封不动提供的功能：

- 任意方块尺寸、XY/YZ/XZ 方向、方块/父骨骼旋转、UV 重映射。
- 规则体积网格及其表面辅助骨骼；每个源方块是独立网格，不自动焊接。
- 球、盒、胶囊区域在绑定姿态中选取顶点，之后固定选择集合并跟随目标骨骼。
- UI 数值到材料参数的映射：布料长度刚度使用 `100 × stiffness`，
  软体边使用 `30 × pull/push`，弯曲使用跨一格的距离约束，
  软体边阻尼使用 `10 × damp`，目标回归使用带阻尼的位置约束。
  **这些是插件自己的控制刻度，不声称等同 Blender 参数或已标定的真实材料。**
- 布料拟合块内边重叠比例与 256 粒子预算是本插件的质量/开销选择。
- “同程序”指相同查询输入下执行同一标量程序及输出通道。
  原生 `q.bone_orientation_trs` 依赖游戏已评估的骨骼姿态；
  游戏的动画采样时机、特定附着物的坐标原点与显示模式仍需实机验收。

静止检测不设置“到时强制停住”的期限，也不将模型按纯数学插值拖回静止。
检测的是实际粒子运动；条件不满足就继续模拟。当前没有保证复杂碰撞场景
必定在有限时间内静止，也没有把管子项目的特殊稳定策略泛化到所有软体。

## 当前边界

- 保留原模型和原骨骼。生成骨骼独立输出变换，不反过来参与动画骨骼查询。
- Cloth 只读取所选组的直接方块；子组需单独配置。
- 源方块必须先应用 inflate；目前不支持手动覆盖宽高。
- 盒碰撞体是完整排斥体积；不单独模拟内表面厚度、粘附或单面碰撞。
- 地形标签只能近似完整方块，不能精确表示台阶、门或任意碰撞形状。
- 表面每块是四角最佳拟合平行四边形，不是任意变形的连续三角网格蒙皮。
- 布料与软体可以同时运行，但没有它们之间的互碰，也没有与动态刚体的双向耦合。
- 目前只验证均匀正比例骨骼缩放；非均匀/负比例预览会明确报错。
- 不支持的可启用选项会在模拟/导出前报告，不生成“看起来成功”的空实现。

## 2026-12-09 交互接入

- 持续力场在 `fields.ts` 共用标量公式。风、噪声和阻尼沿用已有披风的
  三角函数/指数衰减操作；点力、漩涡的方向投影与距离截断是插件适配，
  不声称其参数已标定为某一种真实材料。
- `self-collision.ts` 将现有质量加权 PBD 距离修正应用于相互穿入的粒子，
  并加入同组检查、半径上限、持续遍历游标和固定对数预算。这一预算调度
  是本次实现；没有把披风样例描述成现成通用自碰撞引擎。
- 盒、球、胶囊碰撞都在碰撞体局部坐标计算；球/胶囊使用点到球心/轴段
  最近距离。材质阻尼/摩擦和睡眠检测沿用现有柔体流程。
- 混合场景先执行刚体，再将其世界质心/四元数转换为柔体骨骼坐标框架。
  普通后代骨骼保留相对动画，再与模拟祖先组合。这个组合和共享变量
  编译是新增的工程适配；原模型和柔体都不反向驱动刚体。
- 离线用精确重合粒子、预算计数、刚体释放后的直接/间接钉点、
  预览和编译执行一致性验证这些路径。实际帧率、游戏查询时序和视觉质感
  仍以 Blockbench/Minecraft 验收为准。
- Molang 单层 `loop` 计数上限为 1024；预算较大时生成完整页和余数循环，
  离线测试同时检查每层上限及实际检查总数。
  依据：Microsoft Learn 的 Molang Syntax Guide / Loop：
  https://learn.microsoft.com/en-us/minecraft/creator/documents/molang/syntax-guide
