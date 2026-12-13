export type Vec3 = [number, number, number];

// ============================================================================
// 物理组件类型（挂载在 Blockbench 的组 Group 上）
// ============================================================================

export type GroupPhysicsComponentType = 'rigid_body' | 'cloth' | 'soft_body' | 'collision' | 'curve_chain';

/** Model coordinates, right handed: X = normal, Y = tangent, Z = binormal.
 * Endpoint rotations use Bedrock Euler degrees, Rz(-z) Ry(y) Rx(-x). */
export interface CurveChainFrame {
  position: Vec3;
  tangent: Vec3;
  normal: Vec3;
  binormal: Vec3;
}
export interface CurveChainEndpoint {
  parentGroupUuid: string;
  /** Offset from the parent's pivot in its unscaled binding frame. */
  position: Vec3;
  rotation: Vec3;
  fixedLength: number;
}
export interface CurveChainCalibrationError {
  position: number;
  tangentAngle: number;
  normalAngle: number;
}
export interface CurveChainReference {
  id: string;
  name: string;
  recordedTime: number;
  /** Unmodified recorded model-space centerline, segment count + 1 points. */
  points: Vec3[];
  /** Posed target-bone frames at recording, for geometry-to-centerline binding.
   * Empty is allowed for programmatically authored centerline-only references. */
  segmentFrames: CurveChainFrame[];
  startFrame: CurveChainFrame;
  endFrame: CurveChainFrame;
  startParentFrame: CurveChainFrame;
  endParentFrame: CurveChainFrame;
  calibration: {
    startFrame: CurveChainFrame;
    endFrame: CurveChainFrame;
    startError: CurveChainCalibrationError;
    endError: CurveChainCalibrationError;
  };
}
export interface CurveChainConfig {
  enabled: boolean;
  mode: 'chain' | 'segments';
  segmentGroupUuids: string[];
  driveGroup: string;
  startEndpoint: CurveChainEndpoint;
  endEndpoint: CurveChainEndpoint;
  shapeRetention: number;
  minStretch: number;
  maxStretch: number;
  maxBendAngle: number;
  quality: 'low' | 'medium' | 'high';
  references: CurveChainReference[];
  calibrationMode: 'joint' | 'explicit';
}
export interface CurveChainDiagnostics {
  groupUuid: string;
  lengthResidual: number;
  bendResidual: number;
  endpointResidual: number;
  sectionResidual: number;
  unreachable: boolean;
  extremeFlip: boolean;
  degenerateReferences: boolean;
  unsupportedScale: boolean;
  weight: number;
  cacheHit: boolean;
  solves: number;
  warnings: string[];
}

/** 刚体类型（对照 Blender：主动 / 被动） */
export type RigidBodyType = 'active' | 'passive';

/** 刚体碰撞形状（对照 Blender：凸壳 / 网格 / 盒体 / 球体 / 胶囊 / 圆柱 / 圆锥 / 复合父级） */
export type CollisionShape =
  | 'box'
  | 'sphere'
  | 'capsule'
  | 'cylinder'
  | 'cone'
  | 'convex_hull'
  | 'mesh'
  | 'compound';

/** 刚体配置（挂在 Group 上） */
export interface RigidBodyConfig {
  enabled: boolean;
  preset: string;
  /** 主动（动态受力）/ 被动（静态或动画驱动） */
  type: RigidBodyType;
  /** 动态：是否受物理模拟驱动 */
  dynamic: boolean;
  /** 动画：由关键帧/动画驱动位置与旋转 */
  animated: boolean;
  /** 质量 (kg) */
  mass: number;
  /** 碰撞形状 */
  collisionShape: CollisionShape;
  colliderPosition: Vec3;
  colliderRotation: Vec3;
  /** 碰撞来源（最终 / 基础 / 变形） */
  collisionSource: 'base' | 'deform' | 'final';
  /** 表面响应：摩擦力 (0~1) */
  friction: number;
  /** 表面响应：反弹 / 弹性系数 (0~1) */
  bounciness: number;
  /** 敏感度：使用碰撞边距 */
  useMargin: boolean;
  /** 碰撞边距 (m) */
  collisionMargin: number;
  /** 动力学阻尼：平动 (0~1) */
  dampingTranslation: number;
  /** 动力学阻尼：转动 (0~1) */
  dampingRotation: number;
  /** 停用（休眠）设置 */
  useDeactivation: boolean;
  startDeactivated: boolean;
  deactivateLinearVelocity: number;
  deactivateAngularVelocity: number;
  /** 碰撞集合掩码（1~8） */
  collisionCollections: number[];
  fieldWeights: FieldWeights;
  /** Optional primitive overrides for the cubes of a compound body. */
  compoundShapes: Array<{ bone: string; cube: number; shape: 'box' | 'sphere' | 'capsule' }>;
}

/** 布料初始平面轴向 */
export type ClothPlaneAxis = 'auto' | 'xy' | 'yz' | 'xz';

/** 布料快捷选边钉固 */
export interface ClothEdgePins {
  top: boolean;
  bottom: boolean;
  left: boolean;
  right: boolean;
  topCorners: boolean;
  /** 选边钉固向内延伸的比例 (0.01~0.5) */
  depthRatio: number;
  /** 钉固归属的父级/目标组 UUID（空字符串表示自动归属当前组的父级） */
  targetGroupUuid: string;
}

/** 布料配置（方式 A：参数生成型，挂在 Group 上） */
export interface ClothConfig {
  enabled: boolean;
  preset: string;
  /** 几何来源：自动读取组内方块包围尺寸，或手动覆盖宽高 */
  sizeMode: 'auto_from_group' | 'manual';
  planeAxis: ClothPlaneAxis;
  autoStitch: boolean;
  manualWidth: number;
  manualHeight: number;
  /** 细分段数（横向 U / 纵向 V） */
  subdivisionsU: number;
  subdivisionsV: number;
  /** 品质步数 */
  qualitySteps: number;
  /** 物理属性：顶点质量 (kg) */
  vertexMass: number;
  /** 空气粘度 */
  airDamping: number;
  /** 刚度 */
  stiffness: {
    tension: number;
    compression: number;
    shear: number;
    bending: number;
  };
  /** 阻尼 */
  damping: {
    tension: number;
    compression: number;
    shear: number;
    bending: number;
  };
  /** 形状 / 钉固（快捷选边 + 可附加自定义钉固区域虚拟对象） */
  edgePins: ClothEdgePins;
  /** 关联的自定义“钉固区域”虚拟对象 ID 列表 */
  pinZoneIds: string[];
  /** 钉固刚度 */
  pinStiffness: number;
  /** 收缩因子 */
  shrinkFactor: number;
  /** 碰撞 */
  collisions: {
    enabled: boolean;
    quality: number;
    objectCollisions: boolean;
    distanceMin: number;
    friction: number;
    selfCollisions: boolean;
    selfDistanceMin: number;
    selfFriction: number;
    /** 每子步最多检查的粒子对数；仅在同一柔体组内检测。 */
    selfBudget: number;
  };
  /** 力场权重 */
  fieldWeights: FieldWeights;
}

/** 软体配置（对照 Blender 软体：目标 / 边 / 碰撞 / 场权重，挂在 Group 上） */
export interface SoftBodyConfig {
  enabled: boolean;
  preset: string;
  pinZoneIds: string[];
  /** 导出时每条方块边的细分数；源模型保持不变。 */
  subdivisions: number;
  /** 四面体体积保持刚度，0 表示关闭。 */
  volumeStiffness: number;
  /** 物体：摩擦与质量 */
  friction: number;
  mass: number;
  /** 模拟速度 */
  speed: number;
  /** 目标（Goal，类似弹簧回归原姿势） */
  useGoal: boolean;
  goalStrengthDefault: number;
  goalStrengthMin: number;
  goalStrengthMax: number;
  goalStiffness: number;
  goalDamping: number;
  /** 边（Edges，形变与回弹） */
  useEdges: boolean;
  pull: number;
  push: number;
  damp: number;
  plasticity: number;
  bending: number;
  length: number;
  useEdgeCollision: boolean;
  useFaceCollision: boolean;
  /** 空气动力学 */
  aerodynamicsType: 'simple' | 'lift_force';
  aeroFactor: number;
  /** 刚度 / 自碰撞 */
  useSelfCollision: boolean;
  selfCollisionBudget: number;
  ballSize: number;
  ballStiff: number;
  ballDamp: number;
  /** 场权重 */
  fieldWeights: FieldWeights;
}

/** 碰撞配置（纯碰撞体，供布料/软体/粒子交互，挂在 Group 上） */
export interface CollisionConfig {
  enabled: boolean;
  preset: string;
  /** 碰撞体几何近似形状 */
  shape: 'auto_cubes' | 'box' | 'sphere' | 'capsule';
  colliderPosition: Vec3;
  colliderRotation: Vec3;
  /** 阻尼（柔体与布料） */
  damping: number;
  /** 外表面厚度 */
  thicknessOuter: number;
  /** 内表面厚度 */
  thicknessInner: number;
  /** 摩擦力 */
  friction: number;
  /** 粘性（仅布料） */
  stickiness: number;
  /** 单面碰撞 */
  useSingleSided: boolean;
  /** 覆盖法线 */
  overrideNormals: boolean;
  /** 力场吸收率 (0~1) */
  fieldAbsorption: number;
}

/** 力场权重（对照 Blender 场权重） */
export interface FieldWeights {
  gravity: number;
  all: number;
  wind: number;
  force: number;
  vortex: number;
  turbulence: number;
  magnetic: number;
  drag: number;
  harmonic: number;
}

/** 单个 Group（骨骼组）挂载的全部物理组件集合 */
export interface GroupPhysicsData {
  groupUuid: string;
  fx: Record<'gravity'|'damping'|'pin'|'goal'|'active'|'animated'|'impulse'|'vx'|'vy'|'vz',string>;
  /** World-space velocity change, in blocks/s. Without a trigger, applied at activation. */
  impulse: Vec3;
  curveChain: CurveChainConfig;
  rigidBody: RigidBodyConfig;
  cloth: ClothConfig;
  softBody: SoftBodyConfig;
  collision: CollisionConfig;
  interactions: {
    collisionCollections: number[];
    excludeGroups: string[];
    filterFields: boolean;
    fieldIds: string[];
    /** Maximum contact correction per solver pass, in model units; 0 = unlimited. */
    maxCorrection: number;
    excludeLinked: boolean;
  };
  /** Explicit connections between generated points of this group. */
  seams: Array<{ a: string; b: string; stiffness: number; damping: number; length: number }>;
  referencePoints: Array<{ key: string; position: Vec3 }>;
}

// ============================================================================
// 独立虚拟对象（不污染原生模型大纲树，独立维护）
// ============================================================================

export type VirtualObjectKind = 'force_field' | 'constraint' | 'pin_zone';

export interface VirtualObjectBase {
  id: string;
  name: string;
  kind: VirtualObjectKind;
  enabled: boolean;
  visible: boolean;
  /** 可选绑定的父级组 UUID（空字符串表示世界空间） */
  parentGroupUuid: string;
  /** 局部/世界位置（Blockbench 坐标单位） */
  position: Vec3;
  /** 欧拉旋转（度） */
  rotation: Vec3;
  /** 尺寸/缩放 */
  scale: Vec3;
}

/** 力场类型（对照 Blender 力场） */
export type ForceFieldType = 'wind' | 'force' | 'vortex' | 'turbulence' | 'magnetic' | 'drag' | 'harmonic';
export type ForceFieldShape = 'point' | 'plane' | 'line';
export type ForceFieldFalloff = 'sphere' | 'tube' | 'cone';

export interface ForceFieldObject extends VirtualObjectBase {
  kind: 'force_field';
  fx: Record<'field_strength'|'quadraticDrag'|'flow'|'weight',string>;
  side: 'both'|'positive'|'negative';
  fieldType: ForceFieldType;
  shape: ForceFieldShape;
  strength: number;
  flow: number;
  noiseAmount: number;
  seed: number;
  affectLocation: boolean;
  affectRotation: boolean;
  falloffType: ForceFieldFalloff;
  falloffPower: number;
  useMinDistance: boolean;
  minDistance: number;
  useMaxDistance: boolean;
  maxDistance: number;
  /** 湍流专用：尺寸 */
  turbulenceSize: number;
  /** 漩涡专用：向内流入 */
  vortexInflow: number;
  quadraticDrag: number;
  coneAngle: number;
  useAxialDistance: boolean;
  axialDistance: number;
}

/** 刚体约束类型（对照 Blender 刚体约束） */
export type ConstraintType =
  | 'fixed'
  | 'point'
  | 'hinge'
  | 'slider'
  | 'piston'
  | 'generic'
  | 'generic_spring'
  | 'motor';

export interface AxisLimit {
  enabled: boolean;
  lower: number;
  upper: number;
}

export interface AxisSpring {
  enabled: boolean;
  stiffness: number;
  damping: number;
}

export interface RigidBodyConstraintObject extends VirtualObjectBase {
  kind: 'constraint';
  constraintType: ConstraintType;
  /** 约束连接的对象 A（组 UUID） */
  objectAUuid: string;
  /** 约束连接的对象 B（组 UUID） */
  objectBUuid: string;
  /** 禁用连接体之间的碰撞 */
  disableCollisions: boolean;
  /** 可断裂 */
  breakable: boolean;
  breakThreshold: number;
  /** 覆盖求解器迭代次数 */
  overrideIterations: boolean;
  solverIterations: number;
  /** 线位移限制 (X/Y/Z) */
  linearLimits: { x: AxisLimit; y: AxisLimit; z: AxisLimit };
  /** 角旋转限制 (X/Y/Z，单位：度) */
  angularLimits: { x: AxisLimit; y: AxisLimit; z: AxisLimit };
  /** 通用弹簧参数 */
  linearSprings: { x: AxisSpring; y: AxisSpring; z: AxisSpring };
  angularSprings: { x: AxisSpring; y: AxisSpring; z: AxisSpring };
  /** 马达参数 */
  motor: {
    angularEnabled: boolean;
    angularTargetVelocity: number;
    angularMaxImpulse: number;
    linearEnabled: boolean;
    linearTargetVelocity: number;
    linearMaxImpulse: number;
  };
}

/** 钉固区域虚拟对象（供参数化布料高级钉固） */
export type PinZoneShape = 'box' | 'sphere' | 'capsule';

export interface PinZoneObject extends VirtualObjectBase {
  kind: 'pin_zone';
  shape: PinZoneShape;
  /** 尺寸半径或半边长 */
  radius: number;
  /** 钉固权重 (0~1) */
  weight: number;
  /** 衰减距离 */
  falloff: number;
  /** 钉固跟随的目标骨骼组 UUID */
  followGroupUuid: string;
  /** Bone TRS or a one-way attachment to the target's deformed tetrahedra. */
  followMode: 'bone' | 'soft_body';
  channel: 'pin' | 'goal' | 'mass' | 'stiffness' | 'damping';
  /** Material multiplier (pin uses weight). */
  value: number;
  /** Empty selects by region; otherwise stable cube/lattice keys select points. */
  pointKeys: string[];
}

export type VirtualPhysicsObject =
  | ForceFieldObject
  | RigidBodyConstraintObject
  | PinZoneObject;

// ============================================================================
// 物理世界（全局设置，对照 Blender 场景属性 -> 刚体世界 / 重力）
// ============================================================================

export interface PhysicsWorldConfig {
  fx: { gravity: string };
  motion: { inherit: boolean; multiplier: number; maxSpeed: number; captureSeconds: number };
  previewInputs: Array<{ key: string; value: number }>;
  /** 启用重力 */
  useGravity: boolean;
  /** 重力向量 (m/s^2)，默认 [0, -9.81, 0] */
  gravity: Vec3;
  /** 地面模式：完整平面 / 真实地形（按游戏内地形计算，预览时使用噪声地形模拟） */
  virtualGround: {
    enabled: boolean;
    mode: 'plane' | 'terrain';
    heightY: number;
    friction: number;
    bounciness: number;
    terrain: {
      seed: number;
      amplitude: number;
      scale: number;
      roughness: number;
    };
  };
  /** 时间倍率（速率） */
  timeScale: number;
  /** 每游戏刻（1/20 秒）的子步数；1/2/3 分别对应 20/40/60 Hz。 */
  substepsPerFrame: number;
  /** 求解器迭代次数 */
  solverIterations: number;
  /** 分离冲量 */
  useSplitImpulse: boolean;
  /** 比例换算提示（Blockbench 像素单位 / 米，默认 16 = 1 米） */
  unitsPerMeter: number;
  /** 质量档位预设标识 */
  qualityPreset: 'draft' | 'standard' | 'high' | 'custom';
}

// ============================================================================
// 预览视图规范（规定空预览窗口与视口应支持展示的图层及状态）
// ============================================================================

export interface PreviewDisplayOptions {
  /** 显示实体模型网格 */
  showModelMesh: boolean;
  /** 显示布料参数生成后的细分网格/小块 */
  showClothSubdivision: boolean;
  /** 显示刚体与碰撞体线框 */
  showColliders: boolean;
  /** 显示刚体约束关节与限位扇形 */
  showConstraints: boolean;
  /** 显示力场位置与作用方向箭头 */
  showForceFields: boolean;
  /** 显示布料钉固边与钉固区域 */
  showPinZones: boolean;
  /** 显示虚拟地面参考网格 */
  showVirtualGround: boolean;
  /** 显示质心与速度/受力矢量 */
  showDebugVectors: boolean;
}

export type PreviewPlaybackState = 'stopped' | 'playing' | 'paused';

export interface PreviewSessionState {
  playback: PreviewPlaybackState;
  /** 当前模拟时钟（秒） */
  elapsedTime: number;
  /** 当前帧号 */
  frame: number;
  /** 预览倍速 */
  playbackSpeed: number;
  /** 联动播放 Blockbench 当前选中的动画 */
  syncWithAnimation: boolean;
  /** 预览窗口是否已打开 */
  windowOpen: boolean;
  display: PreviewDisplayOptions;
}

// ============================================================================
// 资源包代码片段导出配置（模型使用 Blockbench 原生打开流程）
// ============================================================================

export interface ExportPhysicsOptions {
  /** 用于命名文件和物理动画，不复制目标的原有定义。 */
  targetIdentifier: string;
  targetKind: 'entity' | 'attachable';
  /** 目标实体或附着物中已经绑定的模型别名。 */
  geometryAlias: string;
  /** 柔体需要修改的现有渲染控制器。 */
  renderController: string;
  /** 导出文件名（不含扩展名） */
  fileName: string;
}

// ============================================================================
// 完整项目物理配置快照（随 .bbmodel 附带保存与独立配置文件的统一结构）
// ============================================================================

export interface PhysicsProjectDocument {
  schemaVersion: number;
  world: PhysicsWorldConfig;
  /** 以 Group UUID 为键 */
  groups: Record<string, GroupPhysicsData>;
  /** 独立虚拟对象列表 */
  virtualObjects: VirtualPhysicsObject[];
  tracks: ParameterTrack[];
  /** Portable binding metadata for importing a config into a reloaded geometry. */
  bindings?: Record<string, { name: string; path: string }>;
}

export interface ParameterTrack {
  target: string;
  property: 'field_strength' | 'pin' | 'goal' | 'damping' | 'active' | 'animated';
  enabled: boolean;
  loop: boolean;
  keyframes: Array<{ time: number; value: number }>;
}
