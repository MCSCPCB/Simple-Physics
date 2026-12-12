# Curve Chain — 阶段 1 核心接口

## 契约与坐标

- 只驱动现有骨骼；不切分立方体、不创建辅助骨骼。目标至少 4 段、最多 64 段。
- `chain` 必须是有序直接父子链；`segments` 必须是同级骨骼。
- 每帧只有当前接口和固定参考参与计算。不积分速度，不读取上一帧中心线，不使用时钟计算权重。
- 输入/录制坐标使用 Bedrock **模型坐标**，不是 Blockbench 镜像后的显示坐标。
- `CurveChainFrame` 是右手正交系：X = `normal`，Y = `tangent`，Z = `binormal = normal × tangent`。
- 端点 `position` 是相对父骨骼 pivot 的绑定空间偏移；`rotation` 是 Bedrock 欧拉角（度），`Rz(-z) Ry(y) Rx(-x)`。
- `fixedLength` 是模型单位。末端切线沿中心线从起点到终点的方向；固定点为 `x0=start`、`x1=start+tangent*fixedLength`、`xN=end`、`xN-1=end-tangent*fixedLength`。
- 自动中心线采样使用各段 pivot 和显式末端接口，要求段 pivot 沿中心线依次分开；不会猜测任意装饰立方体的中心。录制还保存 `segmentFrames`，用于从动画姿态正确还原几何绑定方向和末段长度。
- 接口必须绑定普通动画骨骼，不能绑定任何求解器目标或其后代。与其他求解器重叠的目标/继承层级也拒绝。
- 父子链输出 scale 恒为 `[1,1,1]`。平铺段只在绑定纵轴与某局部轴对齐时做该轴缩放；不引入剪切。轴不对齐的现有段仍以平移/旋转驱动。
- 首版录制要求参与骨骼 scale 为 1；运行时接口/外部父骨骼 scale 不为 1 时给出 `unsupportedScale` 警告，不宣称缩放接口得到正确的材料长度。

## Store（`physicsStore` / `PhysicsStore`）

所有文档修改均先验证、再走现有 `notifyDocumentChanged()` Undo 事务。下面的 gizmo 更新应在拖动提交时调用，避免每个 pointermove 生成一条 Undo。

```ts
setCurveChainEnabled(groupUuid: string, enabled: boolean): boolean
toggleGroupComponent(groupUuid, 'curve_chain'): boolean

extractCurveChainSegments(
  groupUuid = state.selectedGroupUuid, apply = true
): { mode: 'chain' | 'segments'; segmentGroupUuids: string[] }

updateCurveChainConfig(
  groupUuid: string,
  patch: Partial<Omit<CurveChainConfig, 'references' | 'enabled'>>
): void

updateCurveChainEndpoint(
  groupUuid: string, side: 'start' | 'end',
  patch: Partial<CurveChainEndpoint>
): void

recordCurveChainReference(
  groupUuid = state.selectedGroupUuid,
  options?: {
    id?: string; name?: string; recordedTime?: number;
    poses?: Record<string, TRS>; geometry?: Geometry; bindings?: BoneBinding[];
  }
): {
  reference: CurveChainReference; warnings: string[];
  errors: Array<{ id: string } & CurveChainReference['calibration']>;
}

deleteCurveChainReference(groupUuid: string, referenceId: string): { warnings: string[] }
renameCurveChainReference(groupUuid: string, referenceId: string, name: string): void

selectCurveChainEndpoint(endpoint: 'start' | 'end' | null): void
state.selectedCurveEndpoint: 'start' | 'end' | null
getStats().curveChains: number
```

- `selectedCurveEndpoint` 不写入文档、Group 属性、Undo 或导出。
- 提取平铺段时使用大纲顺序；不猜测空间顺序。有分支时抛错，调用方可提供明确 UUID 列表。
- 启用链会关闭该配置拥有者及所有目标段上的刚体/布料/软体，并关闭重叠链。反向启用这些组件会关闭包含该目标的链。
- 修改段拓扑或重新绑定接口父骨骼会清空不再适用的参考。V/R 调整进入 `explicit` 校准模式，防止下一次联合平均覆盖手工接口。
- 默认录制读取当前原生动画/模型姿态。若物理预览正在运行，先停止预览并重新采样当前原生动画时间，避免录制物理输出反馈。
- 预设导出为 `CURVE_CHAIN_PRESETS`（柔韧/定长/硬挺）；阶段 2 可将选中的 `values` 传给 `updateCurveChainConfig`。
- 参考保存原始中心线、目标骨骼框架、原始起止框架、当时两个父骨骼框架，以及校准后框架和位置/切线/截面误差。原始数据不被联合校准覆盖。
- `calibrateCurveChain(config)` 是纯作者态函数，返回 `{ config, warnings, errors }`。联合校准取父绑定空间位置均值，方向归一化，截面轴正交化；反向切线无法平均时要求显式接口。
- 允许配置处于尚未录制的编辑中间态；创建运行时场景要求完整链和 1–2 条参考。

## 求解和诊断

`createCurveChainScene(document, geometry, bindings)` 验证拓扑和所有权，创建只读求解输入。

`compileCurveChainScene(scene, id, reservedNames?, variablePrefix?)` 生成与现有编译器同形的 AST、初始化/计算字符串、计算动画顺序、骨骼通道和 `names` 映射。

`simulateCurveChainScene(scene, poses, compiled?)` 返回：

```ts
{
  step(dt?: number): void; // dt 仅模拟宿主时钟，不参与曲线计算
  setPoses(poses): void;
  reset(): void;
  transforms(): BoneSample[]; // 相对于几何绑定姿态的原生局部 TRS
  points(chainIndex = 0): Vec3[]; // 起始接口框架内的中心线
  diagnostics(): CurveChainDiagnostics[];
  snapshot(): SimulationSnapshot;
  restore(snapshot): void;
  scope;
}
```

诊断包含 `groupUuid`、`lengthResidual`（模型单位最大长度越界）、`bendResidual`（度）、`endpointResidual`、`sectionResidual`（度）、`unreachable`、`extremeFlip`、`degenerateReferences`、`unsupportedScale`、`weight`、`cacheHit`、`solves`、`warnings`。

求解步骤：

1. 起端坐标下的终端相对位置（除以第一参考总弧长）和终端三根方向轴构成 12 维特征。
2. 单参考权重为 0；双参考采用 `d0/(d0+d1)`。重复/退化特征确定性选第一参考并警告。
3. `driveGroup` 为空时独立求权重；非空组采用 UUID 按码点升序的首条链为唯一驱动。同组参考数量和录制时间顺序必须一致。跟随链接口只控制自身固定点，不另算权重。
4. 在当前起端框架中混合原始参考；最小化端部修正能量 `||δ||² + 4*shapeRetention*||Dδ||²`。按参考弧长构造相邻切向差算子，作者侧预解自由点对四边界点的响应。
5. 固定四点，交替投影每段伸缩区间与三点弯角。品质映射为 24/64/128 轮；不提高用户上限、不冻结不可达输入。最后直接测量实际输出残差。
6. 使用 Bishop 平行输运，按弧长分配终端剩余截面扭角。反平行退化采用确定性分支并报告；不继承上一帧绕圈数。
7. 缓存只保存相同相对特征及共享权重下的解。键差平方阈值 `1e-20` 只吸收浮点舍入；共同刚体变换复用局部形状但重建世界/局部骨骼输出。

编译器使用持久私有变量跨表达式传递数据；分块器提升必要的临时量。初始化清空所有计算载体，骨骼通道只有变量读，可以反序求值。每个字符串小于 64 KiB；重复迭代载体去重，但执行顺序保留。

## 场景、预览、烘焙、导出

- `createPhysicsScene` 支持纯曲线链，以及与不重叠刚体/布料/软体的混合场景。
- `compilePhysicsScene` 重新统一混合 AST 的私有变量命名，避免两个求解器 minify 后撞名。
- `simulatePhysicsScene` 保留现有动态调试 scope，同时汇总所有变换和 `diagnostics()`。
- `isQuasiStaticOnly(scene)` 为真时，`PhysicsPreview.onSeek(time)` 直接采样目标时间并执行一次零 dt 解算，保留任意小数时间。混合场景仍回放有惯性的求解器。
- `getPhysicsPreviewHook().getCurveChainDiagnostics?.()` 供阶段 2 面板显示实时诊断。
- `bakeCurveChain(scene, poseAt, options)` 可对任意 FPS 独立采样；原生预览烘焙也已合并曲线骨骼并携带 `BakedAnimation.diagnostics`。
- `buildPhysicsFragments(scene, options, previewDiagnostics?)` 返回 `{ files, program, diagnostics, warnings }`。绑定姿态和所提供当前预览的警告都保留，不因残差阻断导出。
- ZIP 中 `simple_physics/curve_chain_diagnostics.json` 包含绑定/当前预览诊断和每条链对应的真实 Molang 私有变量名。烘焙片段也携带采样诊断。
- `PackageRuntime` 在重置预览前取得当前诊断，透传到 `PackageExportResult.warnings/diagnostics`。阶段 2 UI 负责“警告但允许继续”的展示流程。

## 验证和边界

```powershell
node node_modules/typescript/bin/tsc --noEmit
node esbuild.config.mjs
node scripts/test.mjs tests/curve-chain.test.ts
node scripts/test.mjs tests/runtime.test.ts
node scripts/test.mjs tests/export.test.ts
node scripts/test.mjs tests/preview-ui.test.ts
node scripts/test.mjs tests/deformable.test.ts
node scripts/test.mjs tests/interactions.test.ts
```

曲线测试包含原始参考误差、四固定点、截面、独立重算残差、共同刚体等变、不同路径和 30/60/144 FPS、微动作缓存、时钟重置、冷初始化、实际输出 Molang 字符串/JSON 解析执行、每表达式清空 temp、反序读通道、64 段分块、烘焙一致性、共享权重、两种骨骼层级、Store Undo、原生直接跳帧、三类求解器共存/冲突、不可达继续导出。

数学规格只读参考：
`D:/MINECRAFT/Project/MC-Star-Wars-A-New-Prospect/.src/docs/tie-pilot-hose-quasistatic.md`。
本实现借用的是该规格的准静态契约/约束结构，不修改外部仓库，也未复制其工具代码。

未宣称：真实弹性材料识别、全局最优/全姿态可达、碰撞/自碰撞、所有旋转路径全局连续，或真实 Bedrock 的性能验证。游戏内 query 采样时序、重装备和低端设备成本仍需实机验收。

本阶段不接 UI 面板、原生时间线启用判定或视口 gizmo。`src/ui/authoring-tools.ts` 仅为新增组件联合类型加旧对话框拒绝分支；`src/runtime/viewport.ts` 与 `src/index.ts` 未修改。

### 本次离线验收记录

2026-12-12，Node v24.14.0：

| 入口 | 结果 |
| --- | --- |
| `tsc --noEmit` | 0 错误 |
| `node esbuild.config.mjs` | 成功，退出码 0 |
| `tests/curve-chain.test.ts` | 19 / 19 |
| `tests/runtime.test.ts` | 197 / 197 |
| `tests/export.test.ts` | 14 / 14 |
| `tests/preview-ui.test.ts` | 53 / 53 |
| `tests/deformable.test.ts` | 19 / 19 |
| `tests/interactions.test.ts` | 17 / 17 |

`runtime` 入口包含其他测试，以上数量不应简单相加。
本地证据：`tests/curve-chain-validation.json`（时间、计数、源文件/产物 SHA-256）
及 `tests/curve-chain-validation-*.log`。日志/构建产物继续遵循仓库忽略规则；
`.gitignore` 只额外放行本次新增曲线测试和修改的 runtime 测试入口。
