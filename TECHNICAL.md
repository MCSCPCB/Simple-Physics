# Simple Physics：Minecraft 基岩版 Molang 实时物理

Simple Physics 是适用于 **Blockbench 基岩版实体模型**的物理插件。它把模型上的物理配置转换成基岩版资源包中的 Molang 表达式、动画及必要的模型修改，由游戏在运行时读取骨骼姿态、保存计算状态、计算物理结果，再通过骨骼的位移、旋转和缩放显示结果。

游戏中的实时运算由 **Minecraft 基岩版的 Molang 和资源包动画系统**完成。生成代码时使用的 JavaScript 不会成为游戏中的物理运行时；本项目生成的物理片段不要求附带行为包脚本。导出后的动态效果可以继续响应游戏中的动画和位置输入，不等同于播放一段预先录制的物理动画。

本文记录这一实现所依赖的基岩版知识，以及每项知识的具体文件来源。下文把**官方定义、已有资源包实现和本项目的 Molang 适配**分别说明。项目代码中的预算、容差及缓存策略属于实现约定，不能据此推断为基岩版对所有内容的统一限制。

## 1. 基岩版如何运行这些计算

资源包中的实体定义或附着物定义负责关联模型、动画和渲染控制器。动画中的 Molang 可以执行计算；`variable` 变量保存实体上的运行状态；骨骼动画通道读取计算结果，改变最终显示的模型。

本项目使用以下数据流：

```text
目标实体／附着物的可查询模型
    ↓ q.bone_orientation_trs、位置／时间等 query
有序执行的 Molang 计算动画
    ↓ variable 中的计算结果
输出动画的 position／rotation／scale
    ↓
原骨骼或生成的辅助骨骼
    ↓
模型及其渲染控制器
```

这套机制的边界是**客户端模型表现**。资源包中算出的碰撞体、粒子或关节不会自动成为游戏服务端的实体碰撞箱，也不会自动改变实体移动、伤害、寻路或世界方块。这里的“与身体碰撞”是用查询到的身体骨骼构造计算用碰撞形状，再修改显示骨骼。

已有依据是 Simple-Ragdoll 的计算动画与输出动画、ClothPhysics 的披风模型和动画，以及星战资源包的呼吸管。对应来源：

- [Simple-Ragdoll 的资源包接入](../MC-Star-Wars-A-New-Prospect/.sample/Simple-Ragdoll/src/export.js)。
- [本项目的计算动画生成](src/runtime/ragdoll/core/compute.mjs)：`compilePrograms`、`compileSpecializedPrograms`。
- [本项目的资源包片段生成](src/io/archive.ts)：`buildPhysicsFragments`。
- [本项目的混合 Molang 程序](src/runtime/scene.ts)：`compilePhysicsScene`。

## 2. Molang 的值、变量和表达式

### 2.1 数值及查询返回值

官方将 Molang 数值定义为浮点数。布尔判断中，零为假，非零为真。Molang 还具有字符串、资源引用、实体引用和结构体等值类型，因此不能把“所有数值是浮点数”理解成“所有 query 都只返回一个数”。

本项目将计算用向量、矩阵、粒子和接触状态展开为有固定名称的标量变量。例如，一个点的位置分别保存在三个变量中；矩阵分别保存各分量。生成阶段的数组、对象及动态拓扑不会直接作为同类数据结构进入 Molang。

`q.bone_orientation_trs` 返回的结构体是例外之一：它由游戏提供，可读取 `.t.x`、`.r.y`、`.s.z` 等成员。本项目读取成员后再进入标量计算。

来源：[官方 Molang 语法][M1]；[表达式生成与标量分派](src/runtime/ragdoll/core/expression.mjs)；[骨骼采样](src/runtime/ragdoll/core/program.mjs) 的 `poseCapture`；[柔体 Molang 生成](src/runtime/deformable.ts)。

### 2.2 四种常见前缀

| 写法 | 基岩版含义 | 本项目中的使用约束 |
| --- | --- | --- |
| `variable.x` / `v.x` | 实体上的可写变量 | 保存跨表达式、跨帧使用的状态及输出；不是存档数据 |
| `temp.x` / `t.x` | 当前表达式执行中的临时变量 | 在表达式内部先写后读；不依赖它在下一条动画表达式中继续存在 |
| `query.x` / `q.x` | 游戏提供的查询 | 按各查询的参数、版本及调用上下文读取 |
| `context.x` / `c.x` | 游戏在特定上下文提供的只读值 | 不能当作本项目可随意写入的状态空间 |

`v` 的生命周期也不是永久的：实体卸载、销毁或世界重新加载后，不能指望旧物理状态仍然存在。应通过初始化及运行时就绪标记重新建立状态。

`t` 的可见范围不能靠离线解释器“恰好没清掉变量”来推断。特别是 `scripts.initialize` 数组、多个 `pre_animation` 条目、多个计算动画、控制器的多个 `on_exit` 条目以及不同骨骼通道，均不能约定共享 `t`。

本项目的分块器会分析后续计算段仍要读取的临时量，把必要的 `t` 提升为私有 `v`。不能手工把一段长表达式从中间截成两段，并假定临时量继续有效。

来源：[官方变量生命周期][M1]；[分块器](src/runtime/ragdoll/core/chunks.mjs) 的 `liveBefore`、`replaceTemporaries`、`splitStatements`；[原呼吸管运行时](../MC-Star-Wars-A-New-Prospect/.src/physics/tie-pilot-hose-runtime.mjs) 的分段实现。

### 2.3 语法、返回值及名称

- 单个数值表达式可以直接作为动画通道值；多语句表达式使用分号。需要返回值的复杂表达式应显式 `return`。本项目的计算载体以 `return 0;` 结束，实际结果写入变量。
- Molang 标识符不区分大小写，字符串保留大小写。本项目拒绝仅大小写不同的重复骨骼名。缩短变量名时必须保留引号内的骨骼名、方块标签及资源名。
- 无参数的 query 按属性形式读取，如 `q.delta_time`；带参数的 query 使用调用形式，如 `q.position(0)`。
- `??` 可以为尚未定义的值提供默认值，但不能替代初始化，也不能掩盖错误的骨骼名或模型别名。
- 条件表达式及嵌套三元表达式的括号必须保持原语义。不能为了少几个字符改变运算结合顺序。
- Molang 中存在的语言功能不等于本项目的生成器已经支持所有写法。本项目的表达式解析范围应查 `parseExpression`，不能直接把任意语言代码或任意 Molang 扩展语法塞入生成链路。

来源：[官方 Molang 语法][M1]；[表达式解析](src/runtime/ragdoll/core/parse.mjs)；[变量缩名](src/runtime/ragdoll/core/minify.mjs)；[表达式压缩](src/runtime/expression-compact.ts)。

### 2.4 三角函数、取整与退化输入

Molang 的三角函数使用角度制。本项目的骨骼旋转、`math.sin`、`math.cos` 和反三角结果按这一约定使用；生成阶段使用的数学函数若采用弧度，必须在边界转换。`math.atan2` 的参数顺序为 `y, x`。

用于地形寻址的坐标采用 `math.floor`。负坐标不能用向零截断替代向下取整。`math.mod` 表示余数；缓存槽索引计算后对负值单独修正，不能假定结果总为非负。

归一化前要处理零长度，反三角函数输入要限制到定义域，除法要处理零分母。缺失变量、非法查询或除零可能返回零并记录内容错误；“得到零”不表示计算有效，更不表示物体确实位于原点。

来源：[官方数学函数][M2]、[官方 Molang 错误和值规则][M1]；[旋转和归一化生成](src/runtime/ragdoll/core/expression.mjs)、[骨骼输出转换](src/runtime/ragdoll/core/program.mjs)；[曲线截面处理](src/runtime/curve-chain.ts) 的 `orthogonalNodes`；[地形缓存](src/runtime/deformable-cache.ts) 的 `frameTerrainCache`。

### 2.5 循环与固定拓扑

官方规定单个 `loop` 的最大循环计数是 **1024**。嵌套循环可以完成更多运算，但总成本仍然存在。

本项目自碰撞的预算超过 1024 时，会拆成受限的外层循环、1024 次内层循环和余数循环，不会简单写一个更大的 `loop`。粒子索引及状态选择通过已生成的标量选择、分派表达式完成，不依赖运行时创建可变长度数值数组。

分块器中允许处理不超过 4096 次的常量循环，是**生成时展开和分段的条件**，不是把基岩版单次循环限制改成了 4096。

来源：[官方循环限制][M1]；[自碰撞 Molang](src/runtime/self-collision.ts) 的 `boundedLoop`、`selfCollisionProgram`；[分块器](src/runtime/ragdoll/core/chunks.mjs)。

## 3. 浮点精度与大坐标

官方语法页说明数值为浮点数，但该页没有保证每一个内部运算、query、矩阵分解都严格采用相同的舍入流程。本项目采用 float32 条件检查数值敏感性；这是一种面向基岩版数值环境的检查方式，不能称作完整复制了游戏引擎。

尤其需要区分：

1. 仅在变量写回时转为 float32。
2. 同时对算术中间结果和数学函数结果进行 float32 舍入。
3. 游戏真实的查询值、动画混合、矩阵分解和表达式执行。

前两种检查均不自动等同于第三种。只在普通双精度离线运算中成立的微小误差结论，不能直接变成游戏内保证。

本项目避免长期直接在巨大世界绝对坐标上计算短小模型部件。刚体保存相对 `v.o` 的位置；柔体使用 `v.dbase*` 作为重定位基准。这样可以降低“大位置数值相减后求很小距离”的精度损失。重定位时必须一致转换当前点、历史点、锚点和碰撞查询坐标，不能只移动显示输出。

有限精度还影响帧计数和掩码：

- 柔体地形缓存使用有限范围的帧标记；到 65535 时清理旧槽标记后绕回，防止旧帧数据误命中。
- 自碰撞的排除信息按 16 位块编码，然后用 Molang 算术读取；不能任意改成一个更宽的整数位集并假定仍精确。
- 内部收敛余量必须位于用户给定的长度、角度限制以内。把误差容差扩大到外部限制之外，会改变输出约束。
- 压缩表达式可以删除不影响语义的括号，不能擅自降低系数精度或重排加减乘除。

来源：[刚体坐标基准](src/runtime/ragdoll/core/program.mjs) 的 `activate`；[柔体基准和帧标记](src/runtime/deformable.ts)；[自碰撞掩码](src/runtime/self-collision.ts)；[曲线链限制处理](src/runtime/curve-chain.ts) 的 `chainKernel`；[实际表达式数值检查器](tests/reference-expression.mjs)；[原呼吸管数值适配](../MC-Star-Wars-A-New-Prospect/.src/physics/tie-pilot-hose-runtime.mjs)。

## 4. 骨骼查询：查询什么、何时查询

### 4.1 `q.bone_orientation_trs`

查询返回目标骨骼姿态矩阵分解后的结构：

```text
结果.t.x / .t.y / .t.z    平移
结果.r.x / .r.y / .r.z    旋转
结果.s.x / .s.y / .s.z    缩放
```

读取方式来自已有实现，例如：

```molang
t.bone = q.bone_orientation_trs('head');
v.sample_x = t.bone.t.x;
v.sample_rx = t.bone.r.x;
```

它与 `q.bone_origin`、`q.bone_rotation` 不同：后两者读取模型文件中的初始 pivot、初始旋转，不能替代当前动画姿态查询。TRS 查询的平移也不能直接当作世界坐标使用，仍须遵守本项目的模型到世界转换。

官方说明：目标骨骼必须存在于可查询模型中，否则返回单位矩阵并产生内容错误。不能用这种返回结果判断“骨骼在原点且没有旋转”。

**版本条件：**官方 TRS 页面注明，从 **1.20.60** 起无需实验开关，并要求至少 **1.20.60 的格式版本**。使用该查询的宿主内容及目标游戏版本需要满足对应的版本条件；不能仅因为 JSON 可以解析，就认定旧格式可以调用它。不同资源文件各有自己的格式规则，也不能把整个资源包所有文件的 `format_version` 机械改成同一个数字。

来源：[官方 TRS 查询][M3]、[官方查询目录][M4]；[刚体 `poseCapture`](src/runtime/ragdoll/core/program.mjs)；[柔体 `frame`](src/runtime/deformable.ts)；[曲线 `frameNodes`](src/runtime/curve-chain.ts)。

### 4.2 `queryable_geometry` 是模型别名

目标定义中的 `description.queryable_geometry` 指向其 `description.geometry` 中的**别名**，例如 `default`。它不是 `.geo.json` 的磁盘路径，也不应随意填成 `geometry.xxx` 的长标识。

需要同时对应以下名称：

```text
实体／附着物定义中的 geometry.default
    → 模型 description.identifier

实体／附着物定义中的 queryable_geometry: "default"
    → 上面的模型别名

q.bone_orientation_trs('head')
    → 该模型中的骨骼 name
```

目标有多个渲染模型时，不能认为所有模型中同名骨骼都可以被同一个 `queryable_geometry` 同时查询。新增辅助模型或更换模型别名后，必须重新确认查询仍指向提供锚点和碰撞骨骼的模型。

来源：[Simple-Ragdoll 模型别名接入](../MC-Star-Wars-A-New-Prospect/.sample/Simple-Ragdoll/src/export.js)；[Simple-Trail 查询模型接入](../MC-Star-Wars-A-New-Prospect/.sample/Simple-Trail/src/export.js)；[本项目片段定义](src/io/archive.ts) 的 `buildPhysicsFragments`。

### 4.3 查询时序不能从文件书写顺序推测

查询读取的是基岩版已经求值的骨骼姿态。将采样表达式移到另一个阶段，可能读到不同时间的姿态；不能假定任何位置调用 query 都能读到本帧所有动画混合后的最终矩阵。

本项目刚体实现明确按查询到的已求值姿态处理，并保留 `previous_to_world`、`pose_to_world`，避免把上一姿态的骨骼坐标乘上刚更新的模型缩放。原呼吸管和 Simple-Trail 则有通过双状态控制器 `on_exit` 采样的实例。这两套具体调度不能只因“每帧都会执行”而互换。

为了避免把自己的物理输出再当成新动画输入：

- 柔体采样原动画骨骼，不查询其生成的变形辅助骨骼。
- 混合场景先计算刚体，再让柔体直接读取当前刚体计算结果。
- 普通动画后代跟随物理祖先时，要去掉原祖先变换，再应用新的物理祖先变换，避免重复叠加。
- 同一骨骼或冲突层级不能由多个求解器同时写入。

这些是本项目根据已有 Molang 实现建立的调度和坐标约定，不是官方对所有动画控制器组合给出的逐阶段执行承诺。移植到不同实体、附着物或另一个动画栈时，必须保留这些依赖关系。

来源：[刚体采样和祖先补偿](src/runtime/ragdoll/core/program.mjs)；[缩放时间对应](src/runtime/ragdoll/core/space.mjs)；[混合柔体采样](src/runtime/deformable.ts) 的 `frame`；[混合场景](src/runtime/scene.ts)；[原呼吸管接入](../MC-Star-Wars-A-New-Prospect/.src/tools/build-tie-pilot-hoses-reuse.mjs)。

## 5. 模型单位、世界单位和旋转约定

### 5.1 单位转换

本项目当前动态求解的单位约定是普通模型 **16 个模型单位对应 1 个方块长度**。源模型 pivot、cube 尺寸及多数生成骨骼使用模型单位；世界位置和方块查询采用方块坐标。碰撞边距等以方块长度配置的量，在模型计算边界乘以 16，不能再重复乘一次。

必须区分：

| 量 | 当前实现的意义 | 来源 |
| --- | --- | --- |
| `q.position(0/1/2)` | 查询实体世界位置，参与世界基准及方块寻址 | `program.mjs`、`deformable.ts` |
| `q.model_scale` | 游戏提供的实体模型缩放查询 | 官方只概括其用途，具体转换沿用样例及本项目代码 |
| `scripts.scale` | 客户端定义对模型施加的缩放表达式 | `space.mjs` 的 `clientSize` |
| `frame_to_world` | 当前显示姿态的模型到世界转换 | `space.mjs` 的 `worldSpace` |
| `pose_to_world` / `body_to_world` | 被捕获姿态及其刚体所使用的转换 | `poseCapture`、`worldSpace` |
| `v.dunits` | 柔体计算使用的世界到模型尺度，当前由 `1 / q.model_scale` 得到 | `deformable.ts` |

当前刚体转换沿用来源实现，以 `q.model_scale` 的普通样本值 `0.0625` 处理，并单独考虑 `scripts.scale`。**`0.0625` 是本实现及样例的转换约定；官方 `query.model_scale` 页面没有把它定义为所有实体、所有上下文的恒定返回值。**

柔体及曲线链的坐标路径并不与刚体完全相同。不能因为刚体能处理某个 `scripts.scale` 表达式，就认定另两条路径对任意动态实体缩放、非均匀父缩放也已经等价。资源包片段生成不读取整个目标包，目标中的额外缩放需要在接入时对应。

来源：[官方模型缩放查询][M8]；[刚体缩放边界](src/runtime/ragdoll/core/space.mjs) 的 `clientSize`、`worldSpace`、`worldRig`；[柔体坐标转换](src/runtime/deformable.ts)；[曲线接口变换](src/runtime/curve-chain.ts) 的 `endpointNodes`；[ClothPhysics 模型到世界变换](../MC-Star-Wars-A-New-Prospect/.sample/ClothPhysics/tools/cloth.mjs) 的 `origin`、`frame`。

### 5.2 轴向、旋转和 pivot

官方动画说明中，骨骼旋转采用角度制，默认按 X、Y、Z 顺序应用。把该旋转转换到本项目的物理坐标时，已有实现使用 `Rz(-rz) · Ry(ry) · Rx(-rx)`，并在模型与物理空间之间处理 Z 轴翻转。

这里的符号和矩阵次序属于一整套坐标对应关系，不能只从其中摘出一个负号改动。四元数到动画欧拉角、cube 局部旋转、骨骼初始旋转以及父骨骼变换也必须使用同一约定。

骨骼 `pivot` 是旋转与缩放的中心，不等于 cube 的几何中心。cube 可以有自己的 pivot 和 rotation。求碰撞形状、端点及输出骨骼时，必须包括 cube 变换和完整祖先链，不能把所有 cube 当作直接位于 root 下。

人物样例中涉及的眼部、脚底、披风附着位置等偏移属于该模型的约定。不能把某个人物的固定高度偏移无条件加入任意实体或附着物。

来源：[官方动画变换][M5]、[官方模型结构][M6]；[基岩版骨骼层级转换](src/runtime/ragdoll/rig.js) 的 `boneFrames`、`toWorld`、`toLocal`；[基岩版旋转转换](src/runtime/ragdoll/core/math.mjs) 的 `modelRotation`；[ClothPhysics 的 `euler`、`R`、`frame`](../MC-Star-Wars-A-New-Prospect/.sample/ClothPhysics/tools/cloth.mjs)。

### 5.3 缩放退化

零缩放常用于隐藏模型部件，但零缩放矩阵不能提供可靠的旋转分解。刚体采样先检测各缩放轴，隐藏姿态通过已有父层级和绑定姿态恢复所需信息，不直接读取奇异矩阵旋转。

负 cube 尺寸与负骨骼缩放不是同一问题。支持前者不等于任意镜像层级、非均匀缩放或剪切都已得到同样支持。尤其是已旋转的子骨骼继承非均匀父缩放，结果不能总用单层 rotation/scale 无损表达。

来源：[隐藏姿态处理](src/runtime/ragdoll/core/program.mjs) 的 `poseCapture`、`hiddenPoseFallback`；[曲线缩放诊断与局部输出](src/runtime/curve-chain.ts)；[柔体分层输出](src/runtime/deformable.ts) 的 `fitTile`。

## 6. 动画时间与物理时间

`q.delta_time` 返回前一帧到当前帧的秒数；`q.frame_alpha` 表示当前渲染帧在 AI tick 之间的位置。它们不是同一个量，也不能把渲染帧数当作物理时间。

已有刚体和披风实现按 20 Hz 的位置节奏保存前后位置，并用 `frame_alpha` 插值。本项目继承这一处理，避免把逐 tick 的位置跳变直接转换成逐渲染帧的冲击。骨骼动画仍按各自实际采样姿态处理，不能只修正实体位置而忽略骨骼动画更新。

本项目生成的动态 Molang 使用累计时间与固定子步：

- 当前动态基础步长由 `1 / (20 × substepsPerFrame)` 得到。
- 刚体每次渲染求值最多补 3 个物理子步。
- 柔体每次渲染求值最多补 6 个物理子步，累计时对单帧 `delta_time` 另有上限。
- 没有足够时间执行子步时，仍可能需要更新活动钉固点、动画碰撞体及显示输出。
- 曲线链根据当前接口姿态求形状，不通过历史速度积分；不能给它套上动态求解器的时间回放依赖。

这些数量是当前生成程序的工作量控制，不是基岩版动画引擎的统一子步规则。

`q.life_time` 在本项目中被用于运行时钟及 tick 标记；官方当前查询页面将它描述为动画上下文中的秒数。不能把它当作跨卸载、跨重新装备永不归零的绝对世界时钟，也不能随意替换为会受 `anim_time_update` 控制的动画播放时间。

输入时间回退、较大帧间隔、传送、较大位置偏移或尺度改变时，现有程序会重置有关状态，避免把跳变计算成普通速度。各阈值应以对应生成文件为准，不能把它们泛化为引擎对传送的定义。

来源：[官方时间查询][M4]、[官方 `query.life_time`][M9]；[刚体 `anchorPrograms`、`createProgram`](src/runtime/ragdoll/core/program.mjs)；[柔体 `deformableProgram`](src/runtime/deformable.ts)；[原披风位置采样](../MC-Star-Wars-A-New-Prospect/.sample/ClothPhysics/tools/cloth.mjs)；[曲线链当前姿态输入](src/runtime/curve-chain.ts)。

## 7. 骨骼层级、空骨骼与变形模型

### 7.1 parent、root 与物理绑定

基岩版通过骨骼的 `parent` 字段建立层级；没有 `parent` 的骨骼处在模型顶层。名为 `root` 的骨骼不会仅凭名字自动成为所有骨骼的父级。要真正挂在它下面，需要写明 `"parent": "root"`。

骨骼继承的是父级显示变换。把一个软体分组放进 head 或 upper 下面，不会自动生成固定粒子的物理约束。需要把选定点绑定到查询到的目标骨骼坐标，或者使用目标形状权重。否则自由点仍按自己的动态状态运动。

同样，启用父组的碰撞是否包含后代，由本项目对模型层级和物理所有者的遍历决定，不是引擎自动把一个骨骼名变成整棵子树的碰撞形状。子树内存在独立物理所有者时，也不能重复收集同一几何。

来源：[官方 `bones.parent`][M6]；[碰撞几何归属](src/runtime/collision-shapes.ts) 的 `physicsBoneOwners`、`rigidCollisionShapes`；[柔体点的骨骼绑定](src/runtime/deformable-geometry.ts)；[绑定后的采样](src/runtime/deformable.ts)。

### 7.2 空骨骼可以参与变换，但不是免费资源

没有 cubes 的骨骼仍可承担父子变换、旋转中心和动画通道。因此可以用空骨骼承载计算结果，把可见 cube 放到后代骨骼上。

空骨骼不增加对应 cube 的表面，却仍可能增加模型节点、动画通道、层级矩阵更新及 JSON 内容。不能用“模型没有新增可见块”推断运行成本没有增加，也不能把粒子数量、骨骼数量、cube 数量和文件大小混为一项。

本项目没有依据宣称“所有基岩版渲染路径都允许无限骨骼”，也没有在本文采用一个未经核实的全平台通用骨骼硬上限。生成预算与目标游戏、材质、设备上的实际可承受规模需要分别看待。

来源：[官方模型骨骼结构][M6]；[ClothPhysics 辅助骨骼模型生成](../MC-Star-Wars-A-New-Prospect/.sample/ClothPhysics/tools/cloth.mjs) 的 `geometry`；[本项目 `makeTile`](src/runtime/deformable-geometry.ts)；[曲线可见网格子骨骼生成](src/runtime/curve-chain.ts)。

### 7.3 布料和软体如何用基岩版骨骼表达

本项目没有向资源包导出一个可以任意改顶点的脚本网格。布料和软体使用生成阶段确定的网格点，运行时计算这些点的位置，再用小块模型和骨骼变换拟合表面。

每个当前生成的表面小块有三层辅助骨骼：外层旋转、中层缩放、内层旋转及可见 cube。组合变换用于表示该小块的变形。这个表示来自 ClothPhysics 的 `cell`、`geometry`、`channels`；本项目对应 `fitTile` 和 `makeTile`。

因此：

- 增加细分会同时增加点、连接、表面小块、辅助骨骼和表达式。
- 只验证粒子位置不够；最终拟合出的可见表面也可能与障碍相交。
- 相邻小块需要正确的边缘覆盖及 UV 延伸，不能通过整块重复贴图掩盖接缝。
- 三层骨骼表达的是本项目生成的小块表面，不等于基岩版因此获得了任意连续蒙皮或任意网格软体能力。

来源：[原披风模型与通道生成](../MC-Star-Wars-A-New-Prospect/.sample/ClothPhysics/tools/cloth.mjs)；[几何生成](src/runtime/deformable-geometry.ts) 的 `makeTile`；[表面到骨骼拟合](src/runtime/deformable.ts) 的 `fitTile`；[拟合表面碰撞](src/runtime/surface-collision.ts) 的 `surfaceCollisionProgram`。

### 7.4 串联呼吸管为什么需要独立的可见网格子骨骼

在真正的父子链上，把每段关节沿管长缩放，会让后续关节继承前段缩放。链越长，重复缩放越容易造成端点错误和扭曲。

当前表示把关节和可见部分分开：

```text
段关节骨骼                    负责局部位置和旋转，保持单位缩放
├─ 该段可见网格子骨骼         沿段轴表达允许的伸长
└─ 下一段关节骨骼             继续连接
```

已有同 pivot、无自身旋转、无后代且包含 cubes 的可见子骨骼可以复用。需要生成子骨骼时，原关节的 cubes 被搬到子骨骼中；原处的 `cubes: []` 是必须执行的替换，否则同一段会显示两份。

同级独立段则需要按共同父级计算各自的局部输出，不能直接使用串联链的局部旋转。曲线链还必须计算截面朝向；只给每段一个中心线方向，不能保证原 cube 的贴图和表面沿整根管连续。

来源：[原呼吸管模型复用](../MC-Star-Wars-A-New-Prospect/.src/physics/tie-pilot-hose-reuse.mjs) 的 `animatedBonesReuse`；[原接入生成文件](../MC-Star-Wars-A-New-Prospect/.src/tools/build-tie-pilot-hoses-reuse.mjs)；[本项目曲线层级与输出](src/runtime/curve-chain.ts) 的 `createCurveChainScene`、`chainKernel`；[几何差异导出](src/io/archive.ts) 的 `geometryFragment`。

## 8. Cube、薄片、负尺寸与 UV

源模型中的 cube `origin`、`size`、`pivot`、`rotation`、`inflate`、`mirror` 和 UV 都影响生成结果，不能只复制位置与绝对尺寸。

- **带符号尺寸：**计算中心需要保留作者给出的端点关系；物理范围与可见朝向要分别处理。本项目刚体形状范围使用已有转换中的 `abs(size + 2 × inflate)`，不能把它随意改写成 `abs(size) + 2 × inflate`。
- **薄片：**一个轴为零或接近零的 cube 可以作为表面。零体积表面不能被当作正常体积单元参与体积计算。本项目以 `THIN_SURFACE_THICKNESS = 0.001` 模型单位区分相应表面处理，这是实现阈值。
- **连接薄片：**混合在体积软体模型中的薄片可以由附近体积点的变形驱动，不能通过给它凭空补质量和厚度来等同于实体块。对应关系在生成时建立，再展开为运行时标量权重。
- **UV：**基岩版 cube 的盒式 UV 与逐面 UV 是不同表示；切分时必须重新计算每个子面的 UV 范围。`uv_size` 可以有符号，镜像、上下表面朝向和 `uv_rotation` 也必须保留。
- **小数尺寸：**模型几何尺寸与盒式 UV 展开采用的取整约定不同，不能为了贴图把几何尺寸也统一取整。
- **面继承：**新小块只应获得原来对应面的纹理，不能因遗漏 face 或 UV 信息，让部分小块错误采样整张贴图。
- **渲染属性：**材质和可见性规则也可能依赖骨骼名、继承关系或通配符。把 cubes 移入新骨骼后，要确认目标资源包对新名字的规则仍符合原外观。

这些知识用于把基岩版模型转换成仍然由基岩版 cubes 和骨骼显示的模型，不代表运行时支持改变模型拓扑。

来源：[模型和碰撞尺寸](src/runtime/ragdoll/rig.js)、[刚体模型归一化](src/runtime/ragdoll/core/model.mjs)；[表面、UV 和细分](src/runtime/deformable-geometry.ts) 的 `cubeFaces`、`sliceFace`、`remapFace`；[变形附着](src/runtime/deformable-attachments.ts)；[原披风的 `meshVariants`、`geometry`](../MC-Star-Wars-A-New-Prospect/.sample/ClothPhysics/tools/cloth.mjs)。

## 9. 计算动画、控制器与输出顺序

### 9.1 动画别名和调用列表

实体或附着物的 `description.animations` 把短别名映射到完整动画标识，`scripts.animate` 决定播放哪些动画及其顺序。官方说明，每帧从模型的默认姿态开始，动画依次影响通道，然后形成变换。

本项目把较长的 Molang 计算放到多个动画的 `anim_time_update` 中。计算载体使用 `loop: true`，表达式负责更新变量并返回零；独立的 `prepare` 返回上限为 0.5 秒的动画时钟，用于识别时钟回退。最终输出动画的骨骼通道只读取结果。

同一计算动画定义可以在调用列表中出现多次，以重复完成子步或约束迭代。**定义去重不等于执行次数去重。** 即使两个别名指向相同动画，仍要保留每个执行槽位及原顺序。

来源：[官方动画别名和顺序][M5]；[计算载体](src/runtime/ragdoll/core/compute.mjs)；[柔体载体调度](src/runtime/deformable.ts) 的 `compileDeformableScene`；[曲线载体调度](src/runtime/curve-chain.ts) 的 `compileCurveChainScene`；[导出调用列表](src/io/archive.ts)。

### 9.2 初始化、采样、计算和输出各有职责

标准实时片段通过 [runtime-schedule.ts](src/io/runtime-schedule.ts) 编排最终缩名后的程序，编辑器预览、烘焙不经过这层。管理变量用 `v.sp_rt_*`，开发者只需修改 `pre_animation` 中 `v.sp_enabled=1;` 的右值。它是持续条件，不缓存短事件，不规定业务状态的来源或持续时间。

1. `scripts.initialize` 建立管理状态。`pre_animation` 重置本次调用的标志，在非 UI 且未置 `v.is_paperdoll` 的上下文才求业务条件。界面不清空世界模拟。
2. `prepare` 用 `q.life_time` 区分世界更新；同一时间戳复用已完成输出。首次加载、动画时钟或实体时间回退、世界更新间隔超过 0.25 秒时丢弃旧状态，先让普通动画运行约 0.1 秒（每次最多计 0.05 秒）。这是根据已有项目选择的预热策略，不是模型就绪查询，也不能修复缺失骨骼。
3. 等待启用期间不查询骨骼、不执行求解。动态场景按需保存实体位置，刚体另存前一帧的单位换算。用近期位移估算世界线速度，时间窗口最短 0.05 秒；位移超过 8 格或速度超过 80 格/秒时丢弃，其他速度乘以继承倍率后限制向量长度（默认 24 格/秒）。可选延迟捕获在启动后最多观察 0.25 秒，两次连续采样的速度差足够大且方向接近时，只补一次相对启动速度的增量。它无法识别业务原因，不等于真实伤害冲量。
4. 预热完成后，首次启用先按块初始化求解器，再从最近已求值姿态接管。动态刚体和自由粒子继承估算的线速度，柔体换算为模型单位；不把启动前的帧时长再积分一次。准静态曲线链直接求当前端点，不注入速度。混合程序按最终变量映射检查各部分是否就绪。
5. `finish` 在全部计算完成后才允许输出。关闭时停止物理输出并作废就绪标志；下次启用重建模拟和参数时间轴。柔体在实时模型补丁中额外使用一个变形网格父骨骼，以及每个有方块的源骨骼下的原形子骨骼。独立显示动画在两者之间切换，不缩放被查询的骨骼本身。

输出通道采用变量读取，还能避免依赖骨骼 X、Y、Z 通道之间的求值次序。新增通道时，不应假定“先读 position.x，再读 rotation.y”是引擎保证。

原呼吸管的双状态采样控制器是另一种已使用的调度实例：两个状态交替，在 `on_exit` 中运行采样条目。它不意味着所有物理效果都必须新增动画控制器，也不意味着把表达式放进任意控制器事件就能获得同样结果。本项目主要使用有序计算动画。

来源：[官方实体脚本阶段][M10]；[Simple-Trail 控制器实例](../MC-Star-Wars-A-New-Prospect/.sample/Simple-Trail/src/export.js)；[原呼吸管控制器实例](../MC-Star-Wars-A-New-Prospect/.src/tools/build-tie-pilot-hoses-reuse.mjs)；[本项目输出动画](src/runtime/ragdoll/core/compute.mjs)、[本项目曲线输出](src/runtime/curve-chain.ts)。

### 9.3 动画混合和单一写入者

基岩版动画可以对同一骨骼的通道累计或按相应规则覆盖。本项目输出动画使用 `override_previous_animation`，但它并不意味着其他动画、其他控制器或更后面的动画无法再影响该骨骼。

合并物理片段时，需要明确原动画负责哪些驱动骨骼，物理输出负责哪些骨骼。不能把物理输出的局部角度再次叠加到原来的同一动作角度上，也不能用关闭全部原动画来代替正确区分输入和输出。

刚体与柔体共存时，柔体读取刚体已经计算的姿态，构成单向驱动；不是等渲染完再查询一次刚体，也不是由柔体反向推动刚体。当前曲线链接口限定为普通动画骨骼；“混合场景可同时存在曲线链”不表示接口已能跟随任意物理骨骼及其后代。

来源：[官方动画混合说明][M5]；[混合场景合并](src/runtime/scene.ts)；[柔体物理祖先转换](src/runtime/deformable.ts) 的 `frame`；[曲线层级校验](src/runtime/curve-chain.ts) 的 `createCurveChainScene`。

## 10. 渲染控制器及画面外更新

模型变形依赖运行时骨骼矩阵。ClothPhysics 和原呼吸管接入都使用 `rebuild_animation_matrices: true`；本项目在导出必要模型差异时，为指定的现有渲染控制器输出这一字段的补丁。

这不是更换材质或贴图的理由。`geometry`、`materials`、`textures`、`part_visibility`、颜色和其他已有渲染规则仍然有各自作用，合并补丁时必须保留。

若同一个渲染控制器被多个实体或附着物共享，修改该控制器会影响所有引用者；控制器文件名和控制器内部标识也不是同一个东西。是否复用或另建控制器要由实际引用关系决定。

本项目还输出 `scripts.should_update_bones_and_effects_offscreen: true`，沿用 Simple-Ragdoll 的接入方式，保持画面外有关骨骼和效果的更新需求。它会影响画面外成本，不能同时假定“不可见时完全没有运算”。

模型的 `visible_bounds_width`、`visible_bounds_height`、`visible_bounds_offset` 则与显示包围范围有关。物理部件可能越出原来的静态范围；画面裁剪和物理睡眠是不同问题。当前最小几何差异不能被理解成已经自动计算了所有动态极限姿态的显示边界。

来源：[官方渲染控制器字段][M7]、[官方模型 description][M6]；[原披风渲染控制器](../MC-Star-Wars-A-New-Prospect/.sample/ClothPhysics/tools/cloth.mjs) 的 `renderController`；[原呼吸管渲染接入](../MC-Star-Wars-A-New-Prospect/.src/tools/build-tie-pilot-hoses-reuse.mjs)；[Simple-Ragdoll 画面外更新](../MC-Star-Wars-A-New-Prospect/.sample/Simple-Ragdoll/src/export.js)；[本项目渲染补丁](src/io/archive.ts) 的 `addGeometryFragments`。

## 11. 资源包内的碰撞和地形查询

### 11.1 身体碰撞由查询骨骼构造

可见 cube 不会自动阻挡另一段 Molang 物理。必须从模型及当前骨骼姿态构造计算用盒体、球体、胶囊体或复合形状，显式执行接触计算。

形状的位置需要跟随完整骨骼姿态，旋转、尺寸、边距、父子归属和隐藏状态都影响结果。只拿模型绑定姿态的包围盒检测，会使动画中的头、上身或四肢与碰撞形状错位。

布片不仅可能在顶点处碰撞；两个点均在盒体外时，连接它们的可见表面仍可能穿过盒体。当前实现有粒子接触和最终拟合表面接触两层。附着面的专用路径依赖实际几何条件，不通过骨骼叫不叫 cape 判断。

来源：[碰撞形状收集](src/runtime/collision-shapes.ts)；[姿态和碰撞体转换](src/runtime/deformable.ts)；[点及表面碰撞](src/runtime/surface-collision.ts) 的 `pointCollisionProgram`、`surfaceCollisionProgram`、`attachedSurfaceProgram`；[原披风身体接触](../MC-Star-Wars-A-New-Prospect/.sample/ClothPhysics/tools/cloth.mjs)。

### 11.2 方块标签只能提供近似信息

`q.relative_block_has_any_tag` 接收相对于实体的位置以及一个或多个标签，返回对应方块是否具有任一标签。当前柔体查询以整方块格子中心为采样位置，将世界格子坐标减去实体位置后传入 query。

当前使用的标签包括：

```text
minecraft:is_axe_item_destructible
minecraft:is_hoe_item_destructible
minecraft:is_pickaxe_item_destructible
minecraft:is_shovel_item_destructible
not_feature_replaceable
```

这是本项目继承和采用的“视为实体方块”近似。标签不是精确碰撞箱；台阶、楼梯、栅栏、特殊方块以及自定义标签内容，不会因为一次标签查询就得到准确形状。也不能把未命中这些标签等同于游戏所有逻辑中的空气。

本项目没有通过这条路径取得任意世界网格、其他实体的精确碰撞体或服务端物理反馈。预览中的地形按同样的整方块判定思路构造，但预览地形种子不会自动改变游戏世界。

来源：[官方相对方块标签查询][M4]；[原披风地形接触](../MC-Star-Wars-A-New-Prospect/.sample/ClothPhysics/tools/cloth.mjs) 的 `contacts`；[本项目 `solid`、`terrainProbe`](src/runtime/deformable.ts)；[整方块地形约定](src/runtime/terrain.ts) 的 `terrainSurfaceBlock`、`isTerrainBlockSolid`。

### 11.3 自碰撞的运行时边界

当前自碰撞在每个物理所有者的粒子集合内，轮转检查有限数量的候选对。链接相邻点可以按已有连接信息排除。它不等同于完整三角面连续碰撞，也不等同于不同软体之间已经有双向接触。

运行时只检查有限预算意味着：更高细分、更快运动或更大的候选范围可能需要更多帧才能覆盖。不能只凭“有自碰撞开关”承诺任意速度和细分都不穿插。曲线链当前也不能因为形状外鼓就被描述为已执行身体碰撞或自碰撞。

来源：[自碰撞标量程序](src/runtime/self-collision.ts)；[碰撞预算](src/runtime/surface-collision.ts) 的 `validateColliderBudget`；[曲线链生成程序](src/runtime/curve-chain.ts)。

## 12. 休眠、缓存与 Molang 开销

基岩版没有因为某个自定义变量叫 `sleep` 就替插件停止计算。休眠是生成的 Molang 主动跳过部分计算；唤醒监测、动画采样和必要输出仍有成本。

哪些信息可以复用，取决于结果依赖什么：

| 缓存内容 | 至少需要关注的变化 | 当前来源 |
| --- | --- | --- |
| 骨骼旋转矩阵 | 查询旋转、实体朝向及相应空间约定 | `deformable.ts` 的 `frame` |
| 同帧地形占用 | 完整整数坐标、帧标记；哈希冲突必须重查 | `deformable-cache.ts` 的 `frameTerrainCache` |
| 休眠柔体 | 钉固／目标、碰撞体姿态与隐藏、地形、速度、位移及有效力场 | `deformable.ts`、`deformable-cache.ts` |
| 表面拟合结果 | 相关点、子步、重置及输出坐标系变化 | `deformable.ts` 的 finish 阶段 |
| 曲线局部形状 | 两端相对特征、参考权重及尺度 | `curve-chain.ts` 的 `curveChainProgram` |
| 单个刚体休眠 | 接触、关节依赖、外力、动画驱动及支撑地形 | `ragdoll/core/body-sleep.mjs` |

完整坐标校验不能省成“哈希相同就命中”。同帧缓存也不能跨帧保留为真实地形的永久答案：玩家可以移除支撑方块或新放障碍。

Molang 的这条资源包实现没有接收世界地形变更通知的接口，因此休眠状态仍需查询有关格子。空间相关力场需要关注相对位置，随时间变化的力场不能当作静态常量缓存。

动态物体在正常时间推进中的整体平移可能产生惯性；把休眠形状始终直接搬到新位置会抹去这种输入。当前实现把这种情况与零时间的姿态编辑分开处理。曲线链则仅依赖当前姿态，共同刚体变换下复用局部形状有不同的依据。

这些规则说明怎样保留正确的 Molang 输入依赖，不构成“任意场景都会自动稳定、永不抖动”的保证。

来源：[柔体运行程序](src/runtime/deformable.ts)；[地形缓存和休眠查询](src/runtime/deformable-cache.ts)；[刚体休眠](src/runtime/ragdoll/core/body-sleep.mjs)；[曲线缓存](src/runtime/curve-chain.ts)；[原披风 `wake`、`step`](../MC-Star-Wars-A-New-Prospect/.sample/ClothPhysics/tools/cloth.mjs)。

## 13. Molang 长度、文件大小与计算预算

### 13.1 分别计量的对象

| 项目 | 含义 | 不能用它替代的指标 |
| --- | --- | --- |
| 单条 Molang 表达式长度 | 一个 JSON 字符串解码后，实际交给 Molang 的表达式长度 | 整个动画文件大小 |
| 动画定义总长度 | 所有去重后计算载体和输出动画的代码规模 | 每帧执行次数 |
| 有序载体调用数 | `scripts.animate` 中实际安排的执行槽位 | 唯一动画定义数 |
| JSON UTF-8 字节数 | 文件中的键名、标点、缩进和转义等全部字节 | ZIP 压缩后体积 |
| ZIP 体积 | 文件压缩后的传输／存储大小 | 游戏解析、变量或骨骼计算成本 |
| 点、骨骼、cube 和接触预算 | 不同种类的运行对象或计算规模 | 单一的“模型大小” |

缩进主要影响 JSON 文件体积；变量缩名会改变表达式长度；表达式去重减少重复定义；减少真实调用次数才直接改变相应执行量。这几种操作不能混称为同一种优化。

### 13.2 当前表达式预算的准确来源

| 生成路径 | 分块上限参数 | 目标分块长度 | 具体依据 |
| --- | ---: | ---: | --- |
| 通用分块器默认值 | 64000 | 62000 | `ragdoll/core/chunks.mjs` |
| 刚体计算载体 | 63900 | 61500 | `ragdoll/core/compute.mjs` |
| 柔体计算载体 | 63000 | 60000 | `deformable.ts` |
| 曲线链计算载体 | 63000 | 60000 | `curve-chain.ts` |
| 原披风及原呼吸管表达式检查 | 61500 | 按各生成文件执行 | `ClothPhysics/tools/export-pack.mjs`、`tie-pilot-hose-runtime.mjs` |

这些是**生成器的字符串预算与余量**。载体还可能追加 `return 0;`，所以检查对象必须是最终字符串。现有导出检查也使用 `< 65536` 等门槛；这不等于已经从官方文档得到一个对所有宿主、游戏版本、编码方式都相同的“64 KiB 通用规范”。

已查阅的官方 Molang 页面没有给出可直接据此推广的统一表达式字节上限。应保留现有样例和本项目的保守分块，不把表达式长度问题改写成“每个 JSON 文件必须小于 64 KB”。

当前分块器使用字符串 `.length`。生成的算术、私有变量通常为 ASCII，此时字符数与 UTF-8 字节数一致；引用非 ASCII 名称时，两者可能不同。JSON 中的转义字符也不能直接按磁盘字符数当作解码后的表达式长度。

**变更顺序很重要：**必须在最终命名空间和变量缩名确定后测量、分块。给全部变量增加前缀会放大每次引用的长度，不能先分好块再不加检查地整体改名。

来源：[分块器](src/runtime/ragdoll/core/chunks.mjs)；[刚体计算动画](src/runtime/ragdoll/core/compute.mjs)；[柔体编译](src/runtime/deformable.ts)；[曲线编译](src/runtime/curve-chain.ts)；[混合程序最终命名空间](src/runtime/scene.ts)；[原披风限制](../MC-Star-Wars-A-New-Prospect/.sample/ClothPhysics/tools/export-pack.mjs)；[原呼吸管限制](../MC-Star-Wars-A-New-Prospect/.src/physics/tie-pilot-hose-runtime.mjs)。

### 13.3 分块不能改变物理程序

一个条件分支拆成多个表达式后，如果每块重新判断原条件，前一块的赋值可能改变后一块是否执行。当前分块器会先把分支结果保存成持久标记，再执行各子块。

同理，跨段中间值要提升为 `v`；循环展开后的顺序要保留；初始化必须覆盖生成的新变量。变量名压缩只处理相应 token，不应修改字符串里的骨骼名。

混合刚体、柔体和曲线程序需要统一生成最终命名空间。分别缩名后直接拼接，会让不同程序的短变量名相撞。

当前片段使用 `v.sp_*` 私有前缀，动画和别名另有目标标识派生的名称。**不同目标名称的动画不代表变量必然隔离。** 将多个独立导出的片段接到同一个执行上下文时，应联合编译或使用明确不同的变量命名空间；不同实体上的 `v` 与同一实体内不同动画的 `v` 也不是同一种隔离。

来源：[跨段存活和分支处理](src/runtime/ragdoll/core/chunks.mjs)；[缩名](src/runtime/ragdoll/core/minify.mjs)；[混合编译](src/runtime/scene.ts)；[实际导出前缀](src/io/archive.ts) 的 `buildPhysicsFragments`。

### 13.4 当前生成规模约束

以下数字用于限制本项目生成的 Molang 和辅助几何，**均不是 Minecraft 基岩版对所有模型的官方数量上限**。

| 对象 | 当前生成约束 | 来源 |
| --- | --- | --- |
| 刚体 | 每个实体最多 32 个 | `rigid.ts` 的 `createRigidScene` |
| 带显式子形状的混合复合刚体 | 每个刚体最多 16 个子形状 | `collision-shapes.ts` |
| 柔体网格点 | 每个模型最多 256 个，含连接薄片的点 | `deformable-geometry.ts` |
| 柔体接触形状 | 最多 64 个，包含继承形状和混合刚体 | `surface-collision.ts` |
| 柔体接触候选 | 每轮最多 8192 对预算 | `surface-collision.ts` 的 `validateColliderBudget` |
| 布料／软体自碰撞 | 配置预算上限为 2048，对应受限循环生成 | `state/document.ts`、`self-collision.ts` |
| 持续力场 | 同一模型最多 8 个 | `fields.ts` 的 `validateFields` |
| 曲线链 | 每条 4–64 段，1–2 个参考姿态 | `state/document.ts`、`curve-chain.ts` |
| 曲线约束循环 | 品质对应最多 24／64／160 轮，收敛后跳过后续计算 | `curve-chain.ts` 的 `chainKernel` |
| 动态子步配置 | 1–3，基础求解迭代不超过 12 | `rigid.ts`、`deformable-geometry.ts` |
| 参数动画 | 最多 32 条轨道，每条 1–64 个关键帧 | `state/document.ts`、`parameters.ts` |

配置能保存某个数值，不代表对应生成器接受它；应以生成时的更严格校验为准。多个预算同时取最大值也不代表该组合已经具有合理的游戏开销。

这些限制没有给出整个 ZIP、整个资源包或整个动画 JSON 的统一最大字节数。本项目也没有依据把粒子上限换算成一个固定的总骨骼上限。最终体积和运行规模必须从生成产物计算。

### 13.5 基岩版性能判断

比较 Molang 开销时，至少分别统计实际执行语句、标量运算、非线性数学、query、载体调用及骨骼输出。条件未进入时，条件判断本身可能仍被调用；同一个动画定义重复引用仍会执行多次。

模型静止、持续运动、转头、弯腰、低帧率补步以及画面外更新的成本可能不同。只看静止休眠帧、未压缩变量名的体积或 ZIP 大小，都不能推出整体更快。

离线统计可以说明生成结构和大致成本，但不能给出基岩版引擎的确定毫秒数、加载时间或低端设备帧率。相同标量语句数量也不保证相同 query 与渲染矩阵开销。

来源：[实际载体执行顺序](src/runtime/ragdoll/core/compute.mjs)、[柔体生成](src/runtime/deformable.ts)、[曲线生成](src/runtime/curve-chain.ts)；[原披风 Molang 成本统计](../MC-Star-Wars-A-New-Prospect/.sample/ClothPhysics/tools/perf.mjs)；[实际导出表达式执行统计](tests/reference-expression.mjs)、[同源场景统计](tests/reference-specialties.mjs)。

## 14. 基岩版文件关系与导出片段

### 14.1 需要区分的文件

| 文件或内容 | 基岩版职责 | 本项目相关来源 |
| --- | --- | --- |
| `entity/*.entity.json` | `minecraft:client_entity` 客户端定义，关联模型、动画、脚本和渲染 | `archive.ts` 的 `fragmentTarget`、`buildPhysicsFragments` |
| `attachables/*.attachable.json` | `minecraft:attachable` 附着物定义 | 同上 |
| `animations/*.animation.json` | 计算载体和最终骨骼动画 | `compute.mjs`、`deformable.ts`、`curve-chain.ts` |
| `animation_controllers/*.json` | 动画状态、转移及相关事件；原呼吸管用来安排采样 | 原项目 `build-tie-pilot-hoses-reuse.mjs` |
| `models/entity/*.geo.json` | 模型标识、骨骼层级、pivot、cube、UV 和显示边界 | `deformable-geometry.ts`、`curve-chain.ts` |
| `render_controllers/*.json` | 选模型、材质、贴图、可见规则及矩阵更新选项 | `archive.ts` 的 `addGeometryFragments` |
| `simple_physics/curve_chain_diagnostics.json` | 导出附带的说明数据，列出残差和真实运行变量名 | `archive.ts`；不是引擎自动执行的物理资源 |

文件路径、文件名、资源内部标识和别名是四个不同概念。移动一个文件不等于改变内部动画名；修改内部标识则需要同时修改引用。

实体和附着物也不是完全可互换的执行上下文。某个 query 在实体样例中可用，不足以证明所有装备槽、第一人称与第三人称附着物上下文中的含义都相同。原飞行员附着物接入应查其具体定义及采样控制器。

来源：[官方动画资源关联][M5]；[本项目实际文件路径](src/io/archive.ts)；[原飞行员接入文件生成](../MC-Star-Wars-A-New-Prospect/.src/tools/build-tie-pilot-hoses-reuse.mjs)。

### 14.2 “导出资源包”产生可合并的 JSON 片段

导出的 ZIP 按资源目录与文件名组织，但内容只包含新增或需要替换的字段。它不包含完整资源包骨架，不自动补 `manifest.json`、`format_version`、完整实体定义、原贴图或原材质。

这些文件能被 JSON 解析，不代表单独放入游戏就已构成完整可加载的资源包。最终资源仍要具有宿主格式要求的结构、版本与引用。需要在原资源中合并片段，而不是用片段覆盖整份原文件。

合并时，各种数据具有不同语义：

- `animations` 按内部动画标识增加定义；目标 `description.animations` 按别名增加映射。
- `scripts.initialize`、`scripts.pre_animation`、`scripts.animate` 分别追加到同名数组，`animate` 放在驱动动画之后。不要用外层条件跳过管理动画，否则无法观察关闭或持续取得起步样本。
- 模型依据 `description.identifier` 定位，骨骼依据 `name` 定位。已有骨骼只应用修改字段；新辅助骨骼加入 `bones`。
- `cubes: []` 明确清空旧骨骼上的可见块；不能将空数组当作“没有改动”，也不能把替换数组简单追加。
- 渲染控制器补丁以内部控制器标识合并，保留其他渲染属性。
- 重复合并同一套载体调用会重复计算；动画定义去重并不会自动去掉调用数组中的重复执行。

以上合并语义直接决定基岩版是否重复显示模型、重复推进物理、丢失原动画或查错骨骼。

来源：[完整片段生成逻辑](src/io/archive.ts) 的 `geometryFragment`、`buildPhysicsFragments`、`addGeometryFragments`、`zipPack`。

### 14.3 实时片段和关键帧结果

实时片段保留 Molang 状态及查询，每帧由游戏计算。关键帧结果则把采样后的位移、旋转、缩放写成普通基岩版动画；它只能播放已记录的运动，不能继续对新的地形或新的端点输入重新求解。

即使采用关键帧，三层变形骨骼或网格子骨骼仍可能是表达该动画的必要模型结构。删除 Molang 计算代码不等于可以同时删除生成几何。

来源：[基岩版关键帧与通道格式][M5]；[本项目关键帧输出](src/runtime/bake.ts)；[关键帧几何对应](src/runtime/baked-geometry.ts)；[关键帧片段](src/io/archive.ts) 的 `buildBakedFragments`。

## 15. 技术参考文件索引

### 15.1 基岩版官方资料

以下资料用于确认语言、查询、动画及模型字段。页面对字段的说明范围与本项目实例验证的范围应分开阅读，不能给未说明的行为补上“官方保证”。

| 编号 | 官方资料 | 本文使用的知识 |
| --- | --- | --- |
| M1 | [Molang Syntax Guide][M1] | 值类型、变量生命周期、作用域、返回、条件、循环及大小写 |
| M2 | [Molang Math Functions][M2] | 度数三角、`atan2`、取整、余数及数学函数 |
| M3 | [query.bone_orientation_trs][M3] | 骨骼 TRS 结构、缺失骨骼行为、1.20.60 版本条件 |
| M4 | [Molang Query Functions][M4] | 时间、位置、初始骨骼属性、相对方块标签等查询 |
| M5 | [Animations Overview][M5] | 动画别名、调用顺序、通道混合、角度及关键帧 |
| M6 | [minecraft:geometry.v1.12.0][M6] | 模型 description、骨骼层级及模型结构 |
| M7 | [render_controller.v1.8.0][M7] | 渲染控制器结构和 `rebuild_animation_matrices` 字段 |
| M8 | [query.model_scale][M8] | 查询用途；没有在此页规定所有上下文的固定数值 |
| M9 | [query.life_time][M9] | 当前官方页面的时钟上下文描述 |
| M10 | [Client Entity Documentation Introduction][M10] | 客户端资源引用、`pre_animation` 与 `scripts.scale` |

### 15.2 已有基岩版资源包实例

下面的相对路径指向同级星战项目中保存的实例；它们是技术来源，不是导出资源包的运行依赖。

| 实例及具体文件 | 从该文件得到的基岩版实现知识 |
| --- | --- |
| [ClothPhysics `tools/cloth.mjs`](../MC-Star-Wars-A-New-Prospect/.sample/ClothPhysics/tools/cloth.mjs) | 骨骼 TRS 转换、人物朝向与位置采样、标量粒子程序、身体／地形接触、三层骨骼输出、矩阵重建 |
| [ClothPhysics `tools/grid.mjs`](../MC-Star-Wars-A-New-Prospect/.sample/ClothPhysics/tools/grid.mjs) | 在生成阶段固定披风网格及其连接数据 |
| [ClothPhysics `tools/molang.mjs`](../MC-Star-Wars-A-New-Prospect/.sample/ClothPhysics/tools/molang.mjs) | 将计算展开为 Molang 语句、受限循环与离线求值对应 |
| [ClothPhysics `tools/export/syntax.mjs`](../MC-Star-Wars-A-New-Prospect/.sample/ClothPhysics/tools/export/syntax.mjs) | 保持运算语义的表达式分析和压缩 |
| [ClothPhysics `tools/export/minify.mjs`](../MC-Star-Wars-A-New-Prospect/.sample/ClothPhysics/tools/export/minify.mjs) | Molang 变量缩名与字符串保留 |
| [ClothPhysics `tools/export-pack.mjs`](../MC-Star-Wars-A-New-Prospect/.sample/ClothPhysics/tools/export-pack.mjs) | 61500 表达式预算及资源输出组织 |
| [Simple-Ragdoll `src/core/program.mjs`](../MC-Star-Wars-A-New-Prospect/.sample/Simple-Ragdoll/src/core/program.mjs) | 姿态捕获、位置插值、物理状态、骨骼输出 |
| [Simple-Ragdoll `src/core/compute.mjs`](../MC-Star-Wars-A-New-Prospect/.sample/Simple-Ragdoll/src/core/compute.mjs) | 有序计算动画、共享定义和重复执行 |
| [Simple-Ragdoll `src/core/chunks.mjs`](../MC-Star-Wars-A-New-Prospect/.sample/Simple-Ragdoll/src/core/chunks.mjs) | 长表达式分段、跨段变量提升及分支保存 |
| [Simple-Ragdoll `src/export.js`](../MC-Star-Wars-A-New-Prospect/.sample/Simple-Ragdoll/src/export.js) | 查询模型别名、动画接入及画面外更新 |
| [Simple-Trail `src/export.js`](../MC-Star-Wars-A-New-Prospect/.sample/Simple-Trail/src/export.js) | 双状态 `on_exit` 采样、查询几何及独立显示模型 |
| [呼吸管 `.src/physics/tie-pilot-hose-runtime.mjs`](../MC-Star-Wars-A-New-Prospect/.src/physics/tie-pilot-hose-runtime.mjs) | 接口 TRS 到 Molang 标量、分段、截面与骨骼输出 |
| [呼吸管 `.src/physics/tie-pilot-hose-reuse.mjs`](../MC-Star-Wars-A-New-Prospect/.src/physics/tie-pilot-hose-reuse.mjs) | 保留模型父层级、可见网格子骨骼及局部变换 |
| [呼吸管 `.src/tools/build-tie-pilot-hoses-reuse.mjs`](../MC-Star-Wars-A-New-Prospect/.src/tools/build-tie-pilot-hoses-reuse.mjs) | 正式附着物、原模型、原动画、采样控制器和渲染控制器接入 |
| [飞行员正式模型](../MC-Star-Wars-A-New-Prospect/StarWars-阿卡林天行者-R/models/entity/skin/tie_fighter_pilot.geo.json) | 实际 root、段关节、可见子骨骼及 cube 结构 |
| [飞行员正式动画](../MC-Star-Wars-A-New-Prospect/StarWars-阿卡林天行者-R/animations/skin/tie_fighter_pilot.animation.json) | 参考姿态及现有模型上的动画通道 |

ClothPhysics 的来源版本为 `22d93df4566c87aac43d643b8eed31341bf90fb2`；本项目内复制的 Simple-Ragdoll 核心来源版本为 `0204dbeeea159a2d33eafe94d7e6852dcc16345c`。邻接样例目录后续可以变化，核对原始技术依据时应同时核对版本。

### 15.3 本项目中的基岩版适配位置

| 文件 | 需要在这里核对的基岩版知识 |
| --- | --- |
| [ragdoll/core/program.mjs](src/runtime/ragdoll/core/program.mjs) | query、采样时序、初始化、时间、隐藏姿态和骨骼输出 |
| [ragdoll/core/space.mjs](src/runtime/ragdoll/core/space.mjs) | 世界／模型单位、客户端缩放和捕获尺度 |
| [ragdoll/rig.js](src/runtime/ragdoll/rig.js) | 模型父层级、pivot、cube 变换及输出局部坐标 |
| [ragdoll/core/expression.mjs](src/runtime/ragdoll/core/expression.mjs) | 标量 Molang、分支、循环、矩阵和向量展开 |
| [ragdoll/core/parse.mjs](src/runtime/ragdoll/core/parse.mjs) | 当前可解析的表达式语法 |
| [ragdoll/core/chunks.mjs](src/runtime/ragdoll/core/chunks.mjs) | 最终表达式长度、临时变量存活及分段语义 |
| [ragdoll/core/compute.mjs](src/runtime/ragdoll/core/compute.mjs) | 初始化载体、计算载体和重复调用顺序 |
| [ragdoll/core/minify.mjs](src/runtime/ragdoll/core/minify.mjs) | 私有变量命名空间及保留字符串 |
| [expression-compact.ts](src/runtime/expression-compact.ts) | 柔体／曲线表达式压缩，保持系数和运算顺序 |
| [rigid.ts](src/runtime/rigid.ts) | 刚体生成范围、单位约束及脚本 API 裁剪入口 |
| [ragdoll/core/api-specialize.mjs](src/runtime/ragdoll/core/api-specialize.mjs) | 将不使用的可选脚本接口分支从生成程序中裁掉 |
| [deformable-geometry.ts](src/runtime/deformable-geometry.ts) | cube 切分、薄片、UV、辅助骨骼与生成规模 |
| [deformable-attachments.ts](src/runtime/deformable-attachments.ts) | 将连接表面的变形关系转换为固定标量权重 |
| [deformable.ts](src/runtime/deformable.ts) | 柔体状态、动画骨骼采样、固定子步与骨骼表面输出 |
| [deformable-cache.ts](src/runtime/deformable-cache.ts) | 同帧地形缓存、完整坐标校验及休眠地形查询 |
| [surface-collision.ts](src/runtime/surface-collision.ts) | 计算用身体碰撞和最终拟合表面检测 |
| [self-collision.ts](src/runtime/self-collision.ts) | Molang 循环预算、标量索引、排除掩码及有限候选检查 |
| [curve-chain.ts](src/runtime/curve-chain.ts) | 接口 query、参考数据标量化、截面输出、父子链缩放隔离及诊断 |
| [scene.ts](src/runtime/scene.ts) | 多种 Molang 程序的执行顺序、共享变换及统一命名空间 |
| [fields.ts](src/runtime/fields.ts) | 将骨骼跟随力场和空间／时间输入展开为 Molang |
| [parameters.ts](src/runtime/parameters.ts)、[fx.ts](src/runtime/fx.ts) | 参数轨道、数值表达式、逐点上下文、宿主帧输入、预览模拟及唤醒依赖 |
| [io/archive.ts](src/io/archive.ts)、[io/runtime-schedule.ts](src/io/runtime-schedule.ts) | 实时片段、运行管理、交接采样、调用顺序及几何补丁 |

这些适配中，通用体积软体、连接薄片、多形状碰撞、混合求解、有限预算自碰撞以及当前曲线链的通用层级处理，不能仅凭“用了披风或布娃娃的 Molang 技术”就声称原样例已经包含同一功能。可确认的依据是：原样例提供了相应的基岩版执行方式；具体组合及生成结果以本项目对应文件为准。

[M1]: https://learn.microsoft.com/en-us/minecraft/creator/documents/molang/syntax-guide?view=minecraft-bedrock-stable
[M2]: https://learn.microsoft.com/en-us/minecraft/creator/reference/content/molangreference/examples/molangconcepts/mathfunctions?view=minecraft-bedrock-stable
[M3]: https://learn.microsoft.com/en-us/minecraft/creator/reference/content/molangreference/examples/molangconcepts/queryfunctions/query_bone_orientation_trs?view=minecraft-bedrock-stable
[M4]: https://learn.microsoft.com/en-us/minecraft/creator/reference/content/molangreference/examples/molangconcepts/queryfunctions?view=minecraft-bedrock-stable
[M5]: https://learn.microsoft.com/en-us/minecraft/creator/documents/animations/animationsoverview?view=minecraft-bedrock-stable
[M6]: https://learn.microsoft.com/en-us/minecraft/creator/reference/content/visualreference/geometry.v1.12.0?view=minecraft-bedrock-stable
[M7]: https://learn.microsoft.com/en-us/minecraft/creator/reference/content/visualreference/render_controller.v1.8.0?view=minecraft-bedrock-stable
[M8]: https://learn.microsoft.com/en-us/minecraft/creator/reference/content/molangreference/examples/molangconcepts/queryfunctions/query_model_scale?view=minecraft-bedrock-stable
[M9]: https://learn.microsoft.com/en-us/minecraft/creator/reference/content/molangreference/examples/molangconcepts/queryfunctions/query_life_time?view=minecraft-bedrock-stable
[M10]: https://learn.microsoft.com/en-us/minecraft/creator/reference/content/entityreference/examples/cliententitydocumentation/cliententitydocumentationintroduction?view=minecraft-bedrock-stable
