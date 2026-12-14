import { PHYSICS_SCHEMA_VERSION } from '../constants';
import type {
  AxisLimit,
  AxisSpring,
  ClothConfig,
  CurveChainConfig,
  CurveChainFrame,
  CurveChainReference,
  CollisionConfig,
  ConstraintType,
  FieldWeights,
  ForceFieldObject,
  ForceFieldType,
  GroupPhysicsData,
  PhysicsProjectDocument,
  PhysicsWorldConfig,
  PinZoneObject,
  PreviewDisplayOptions,
  RigidBodyConfig,
  RigidBodyConstraintObject,
  SoftBodyConfig
} from '../types/physics';

export interface PresetOption<T> {
  id: string;
  label: string;
  description: string;
  values: Partial<T>;
}

export function createDefaultFieldWeights(): FieldWeights {
  return {
    gravity: 1,
    all: 1,
    wind: 1,
    force: 1,
    vortex: 1,
    turbulence: 1,
    magnetic: 1,
    drag: 1,
    harmonic: 1
  };
}

export function createDefaultAxisLimit(lower = -45, upper = 45): AxisLimit {
  return { enabled: false, lower, upper };
}

export function createDefaultAxisSpring(): AxisSpring {
  return { enabled: false, stiffness: 10, damping: 0.5 };
}

// ============================================================================
// 默认配置工厂
// ============================================================================

export function createDefaultRigidBodyConfig(): RigidBodyConfig {
  return {
    enabled: false,
    preset: 'default',
    type: 'active',
    dynamic: true,
    animated: false,
    mass: 1.0,
    collisionShape: 'box',
    colliderPosition:[0,0,0],
    colliderRotation:[0,0,0],
    collisionSource: 'final',
    friction: 0.5,
    bounciness: 0.0,
    useMargin: false,
    collisionMargin: 0.04,
    dampingTranslation: 0.04,
    dampingRotation: 0.1,
    useDeactivation: false,
    startDeactivated: false,
    deactivateLinearVelocity: 0.4,
    deactivateAngularVelocity: 0.5,
    collisionCollections: [1],
    fieldWeights: createDefaultFieldWeights(),
    compoundShapes: []
  };
}

export function createDefaultClothConfig(): ClothConfig {
  return {
    enabled: false,
    preset: 'cotton',
    sizeMode: 'auto_from_group',
    planeAxis: 'auto',
    autoStitch: true,
    manualWidth: 16,
    manualHeight: 16,
    subdivisionsU: 2,
    subdivisionsV: 2,
    qualitySteps: 5,
    vertexMass: 0.3,
    airDamping: 1.0,
    stiffness: {
      tension: 15,
      compression: 15,
      shear: 5,
      bending: 0.5
    },
    damping: {
      tension: 5,
      compression: 5,
      shear: 5,
      bending: 0.5
    },
    edgePins: {
      top: true,
      bottom: false,
      left: false,
      right: false,
      topCorners: false,
      depthRatio: 0.1,
      targetGroupUuid: ''
    },
    pinZoneIds: [],
    pinStiffness: 1.0,
    shrinkFactor: 0.0,
    collisions: {
      enabled: true,
      quality: 2,
      objectCollisions: true,
      distanceMin: 0.015,
      friction: 5.0,
      selfCollisions: false,
      selfBudget: 256,
      selfDistanceMin: 0.015,
      selfFriction: 5.0
    },
    fieldWeights: createDefaultFieldWeights()
  };
}

export function createDefaultSoftBodyConfig(): SoftBodyConfig {
  return {
    enabled: false,
    preset: 'jelly',
    pinZoneIds: [],
    subdivisions: 2,
    volumeStiffness: 1,
    friction: 0.5,
    mass: 1.0,
    speed: 1.0,
    useGoal: true,
    goalStrengthDefault: 0.7,
    goalStrengthMin: 0.0,
    goalStrengthMax: 1.0,
    goalStiffness: 0.5,
    goalDamping: 0.2,
    useEdges: true,
    pull: 0.5,
    push: 0.5,
    damp: 0.5,
    plasticity: 0,
    bending: 0.5,
    length: 0,
    useEdgeCollision: false,
    useFaceCollision: false,
    aerodynamicsType: 'simple',
    aeroFactor: 0,
    useSelfCollision: false,
    selfCollisionBudget: 256,
    ballSize: 0.49,
    ballStiff: 1.0,
    ballDamp: 0.5,
    fieldWeights: createDefaultFieldWeights()
  };
}

export function createDefaultCollisionConfig(): CollisionConfig {
  return {
    enabled: false,
    preset: 'standard',
    shape: 'auto_cubes',
    colliderPosition:[0,0,0],
    colliderRotation:[0,0,0],
    damping: 0.1,
    thicknessOuter: 0.02,
    thicknessInner: 0.2,
    friction: 5.0,
    stickiness: 0.0,
    useSingleSided: false,
    overrideNormals: false,
    fieldAbsorption: 0.0
  };
}

export const createCurveChainFrame = ():CurveChainFrame => ({
  position:[0,0,0],normal:[1,0,0],tangent:[0,1,0],binormal:[0,0,1]
});
export function createCurveChainReference():CurveChainReference {
  return {id:'',name:'参考姿态',recordedTime:0,points:[],segmentFrames:[],startFrame:createCurveChainFrame(),
    endFrame:createCurveChainFrame(),startParentFrame:createCurveChainFrame(),endParentFrame:createCurveChainFrame(),
    calibration:{startFrame:createCurveChainFrame(),endFrame:createCurveChainFrame(),
      startError:{position:0,tangentAngle:0,normalAngle:0},endError:{position:0,tangentAngle:0,normalAngle:0}}};
}
export function createDefaultCurveChainConfig():CurveChainConfig {
  const endpoint=()=>({parentGroupUuid:'',position:[0,0,0] as [number,number,number],
    rotation:[0,0,0] as [number,number,number],fixedLength:1});
  return {enabled:false,mode:'chain',lengthMode:'fixed',extensionDistance:0,segmentGroupUuids:[],driveGroup:'',startEndpoint:endpoint(),
    endEndpoint:endpoint(),shapeRetention:.85,minStretch:.85,maxStretch:1.15,maxBendAngle:100,
    quality:'medium',references:[],calibrationMode:'joint'};
}
export const CURVE_CHAIN_PRESETS:PresetOption<CurveChainConfig>[] = [
  {id:'hose',label:'柔韧',description:'较大伸缩余量与弯角，保留参考弧线',values:{shapeRetention:.9,minStretch:.85,maxStretch:1.15,maxBendAngle:100}},
  {id:'cable',label:'定长',description:'极低伸缩、平滑弯折',values:{shapeRetention:.7,minStretch:.97,maxStretch:1.03,maxBendAngle:75}},
  {id:'neck',label:'硬挺',description:'强形状保持与较小弯角限制',values:{shapeRetention:1,minStretch:.95,maxStretch:1.05,maxBendAngle:45}}
];

export function createDefaultGroupPhysics(groupUuid: string): GroupPhysicsData {
  return {
    groupUuid,
    fx: {gravity:'',damping:'',pin:'',goal:'',active:'',animated:'',impulse:'',vx:'',vy:'',vz:''},
    impulse: [0,0,0],
    curveChain: createDefaultCurveChainConfig(),
    rigidBody: createDefaultRigidBodyConfig(),
    cloth: createDefaultClothConfig(),
    softBody: createDefaultSoftBodyConfig(),
    collision: createDefaultCollisionConfig(),
    interactions: { collisionCollections: [1], excludeGroups: [], filterFields: false, fieldIds: [],
      maxCorrection: 0, excludeLinked: false },
    seams: [],
    referencePoints: []
  };
}

export function createDefaultPhysicsWorld(): PhysicsWorldConfig {
  return {
    fx: {gravity:''},
    motion: {inherit:true,multiplier:1,maxSpeed:24,captureSeconds:0},
    previewInputs: [],
    useGravity: true,
    gravity: [0, -9.81, 0],
    virtualGround: {
      enabled: true,
      mode: 'plane',
      heightY: 0,
      friction: 0.6,
      bounciness: 0.1,
      terrain: {
        seed: 63, // The center block starts at Y=0.
        amplitude: 8,
        scale: 24,
        roughness: 0.5
      }
    },
    timeScale: 1.0,
    substepsPerFrame: 2,
    solverIterations: 6,
    useSplitImpulse: false,
    unitsPerMeter: 16,
    qualityPreset: 'standard'
  };
}

export function createDefaultPreviewDisplay(): PreviewDisplayOptions {
  return {
    showModelMesh: true,
    showClothSubdivision: true,
    showColliders: true,
    showConstraints: true,
    showForceFields: true,
    showPinZones: true,
    showVirtualGround: true,
    showDebugVectors: false
  };
}

export function createDefaultProjectDocument(): PhysicsProjectDocument {
  return {
    schemaVersion: PHYSICS_SCHEMA_VERSION,
    world: createDefaultPhysicsWorld(),
    groups: {},
    virtualObjects: [],
    tracks: []
  };
}

// ============================================================================
// 虚拟对象工厂
// ============================================================================

export function createForceFieldObject(
  id: string,
  name: string,
  fieldType: ForceFieldType = 'wind'
): ForceFieldObject {
  return {
    id,
    name,
    kind: 'force_field',
    fx: {field_strength:'',quadraticDrag:'',flow:'',weight:''},
    side: 'both',
    enabled: true,
    visible: true,
    parentGroupUuid: '',
    position: [0, 16, 0],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
    fieldType,
    shape: 'point',
    strength: fieldType === 'wind' ? 3.0 : 5.0,
    flow: fieldType === 'wind' ? 1.0 : 0.0,
    noiseAmount: fieldType === 'wind' ? 0.25 : 0.0,
    seed: 1,
    affectLocation: true,
    affectRotation: true,
    falloffType: 'sphere',
    falloffPower: 0.0,
    useMinDistance: false,
    minDistance: 0.0,
    useMaxDistance: false,
    maxDistance: 64.0,
    turbulenceSize: 1.0,
    vortexInflow: 0.0,
    quadraticDrag: 0,
    coneAngle: 45,
    useAxialDistance: false,
    axialDistance: 64
  };
}

export function createConstraintObject(
  id: string,
  name: string,
  constraintType: ConstraintType = 'hinge',
  objectAUuid = '',
  objectBUuid = ''
): RigidBodyConstraintObject {
  return {
    id,
    name,
    kind: 'constraint',
    enabled: true,
    visible: true,
    parentGroupUuid: '',
    position: [0, 8, 0],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
    constraintType,
    objectAUuid,
    objectBUuid,
    disableCollisions: true,
    breakable: false,
    breakThreshold: 10.0,
    overrideIterations: false,
    solverIterations: 10,
    linearLimits: {
      x: createDefaultAxisLimit(-8, 8),
      y: createDefaultAxisLimit(-8, 8),
      z: createDefaultAxisLimit(-8, 8)
    },
    angularLimits: {
      x: createDefaultAxisLimit(-45, 45),
      y: createDefaultAxisLimit(-45, 45),
      z: createDefaultAxisLimit(-45, 45)
    },
    linearSprings: {
      x: createDefaultAxisSpring(),
      y: createDefaultAxisSpring(),
      z: createDefaultAxisSpring()
    },
    angularSprings: {
      x: createDefaultAxisSpring(),
      y: createDefaultAxisSpring(),
      z: createDefaultAxisSpring()
    },
    motor: {
      angularEnabled: false,
      angularTargetVelocity: 1.0,
      angularMaxImpulse: 1.0,
      linearEnabled: false,
      linearTargetVelocity: 1.0,
      linearMaxImpulse: 1.0
    }
  };
}

export function createPinZoneObject(
  id: string,
  name: string,
  followGroupUuid = ''
): PinZoneObject {
  return {
    id,
    name,
    kind: 'pin_zone',
    enabled: true,
    visible: true,
    parentGroupUuid: followGroupUuid,
    position: [0, 12, 0],
    rotation: [0, 0, 0],
    scale: [4, 4, 4],
    shape: 'box',
    radius: 4,
    weight: 1.0,
    falloff: 1.0,
    followGroupUuid,
    followMode: 'bone',
    channel: 'pin',
    value: 1,
    pointKeys: []
  };
}

// ============================================================================
// Blender 风格材质预设库（单一真实材质命名）
// ============================================================================

export const RIGID_BODY_PRESETS: PresetOption<RigidBodyConfig>[] = [
  {
    id: 'default',
    label: '默认',
    description: '标准主动刚体参数',
    values: { type: 'active', dynamic: true, animated: false, mass: 1.0, friction: 0.5, bounciness: 0.0, dampingTranslation: 0.04, dampingRotation: 0.1 }
  },
  {
    id: 'wood',
    label: '木材',
    description: '中等质量与表面摩擦，轻微反弹',
    values: { type: 'active', dynamic: true, animated: false, mass: 2.5, friction: 0.65, bounciness: 0.15, dampingTranslation: 0.06, dampingRotation: 0.12 }
  },
  {
    id: 'metal',
    label: '金属',
    description: '较重、低阻尼',
    values: { type: 'active', dynamic: true, animated: false, mass: 8.0, friction: 0.35, bounciness: 0.25, dampingTranslation: 0.02, dampingRotation: 0.05 }
  },
  {
    id: 'rubber',
    label: '橡胶',
    description: '高弹性、高摩擦',
    values: { type: 'active', dynamic: true, animated: false, mass: 0.8, friction: 0.85, bounciness: 0.8, dampingTranslation: 0.03, dampingRotation: 0.08 }
  },
  {
    id: 'light_debris',
    label: '软木',
    description: '较轻、较强运动阻尼',
    values: { type: 'active', dynamic: true, animated: false, mass: 0.25, friction: 0.55, bounciness: 0.2, dampingTranslation: 0.18, dampingRotation: 0.22 }
  },
  {
    id: 'kinematic_driver',
    label: '动画驱动',
    description: '由动画控制的被动刚体',
    values: { type: 'passive', dynamic: false, animated: true, mass: 5.0, friction: 0.5, bounciness: 0.1 }
  },
  {
    id: 'static_obstacle',
    label: '静止',
    description: '固定不动的被动刚体',
    values: { type: 'passive', dynamic: false, animated: false, mass: 1.0, friction: 0.7, bounciness: 0.0 }
  }
];

export const CLOTH_PRESETS: PresetOption<ClothConfig>[] = [
  {
    id: 'cotton',
    label: '棉布',
    description: '均衡的常规织物参数',
    values: {
      vertexMass: 0.3,
      airDamping: 1.0,
      qualitySteps: 5,
      stiffness: { tension: 15, compression: 15, shear: 5, bending: 0.5 },
      damping: { tension: 5, compression: 5, shear: 5, bending: 0.5 }
    }
  },
  {
    id: 'silk',
    label: '丝绸',
    description: '轻质、极低弯曲刚度',
    values: {
      vertexMass: 0.15,
      airDamping: 1.2,
      qualitySteps: 5,
      stiffness: { tension: 5, compression: 5, shear: 5, bending: 0.05 },
      damping: { tension: 2, compression: 2, shear: 2, bending: 0.1 }
    }
  },
  {
    id: 'cape',
    label: '毛呢',
    description: '较高垂坠感与空气阻尼',
    values: {
      vertexMass: 0.45,
      airDamping: 1.5,
      qualitySteps: 6,
      stiffness: { tension: 22, compression: 22, shear: 10, bending: 1.2 },
      damping: { tension: 8, compression: 8, shear: 8, bending: 1.0 }
    }
  },
  {
    id: 'leather',
    label: '皮革',
    description: '高刚度、高弯曲阻尼',
    values: {
      vertexMass: 0.6,
      airDamping: 1.0,
      qualitySteps: 8,
      stiffness: { tension: 80, compression: 80, shear: 40, bending: 15 },
      damping: { tension: 25, compression: 25, shear: 25, bending: 5 }
    }
  },
  {
    id: 'denim',
    label: '牛仔布',
    description: '中高刚度与中等质量',
    values: {
      vertexMass: 0.5,
      airDamping: 1.1,
      qualitySteps: 7,
      stiffness: { tension: 40, compression: 40, shear: 20, bending: 5 },
      damping: { tension: 15, compression: 15, shear: 15, bending: 2 }
    }
  },
  {
    id: 'rubber_sheet',
    label: '橡胶',
    description: '高弹性、低内部阻尼',
    values: {
      vertexMass: 1.0,
      airDamping: 0.8,
      qualitySteps: 7,
      stiffness: { tension: 15, compression: 15, shear: 15, bending: 10 },
      damping: { tension: 1, compression: 1, shear: 1, bending: 0.5 }
    }
  }
];

export const SOFT_BODY_PRESETS: PresetOption<SoftBodyConfig>[] = [
  {
    id: 'jelly',
    label: '凝胶',
    description: '柔和弹性与较低阻尼',
    values: {
      friction: 0.4,
      mass: 1.0,
      speed: 1.0,
      useGoal: true,
      goalStrengthDefault: 0.45,
      goalStiffness: 0.35,
      goalDamping: 0.15,
      useEdges: true,
      pull: 0.4,
      push: 0.4,
      damp: 0.2,
      bending: 0.35
    }
  },
  {
    id: 'jiggle_bone',
    label: '硅胶',
    description: '高目标强度与快速回弹',
    values: {
      friction: 0.6,
      mass: 0.6,
      speed: 1.1,
      useGoal: true,
      goalStrengthDefault: 0.78,
      goalStiffness: 0.65,
      goalDamping: 0.35,
      useEdges: true,
      pull: 0.7,
      push: 0.7,
      damp: 0.45,
      bending: 0.6
    }
  },
  {
    id: 'cushion',
    label: '海绵',
    description: '易形变、高阻尼、低回弹',
    values: {
      friction: 0.8,
      mass: 0.9,
      speed: 0.9,
      useGoal: true,
      goalStrengthDefault: 0.55,
      goalStiffness: 0.25,
      goalDamping: 0.7,
      useEdges: true,
      pull: 0.3,
      push: 0.25,
      damp: 0.8,
      bending: 0.2
    }
  },
  {
    id: 'firm_rubber',
    label: '硬橡胶',
    description: '高刚度与轻微弹性形变',
    values: {
      friction: 0.7,
      mass: 1.5,
      speed: 1.0,
      useGoal: true,
      goalStrengthDefault: 0.88,
      goalStiffness: 0.85,
      goalDamping: 0.25,
      useEdges: true,
      pull: 0.9,
      push: 0.9,
      damp: 0.3,
      bending: 0.85
    }
  }
];

export const COLLISION_PRESETS: PresetOption<CollisionConfig>[] = [
  {
    id: 'standard',
    label: '默认',
    description: '标准表面碰撞参数',
    values: { shape: 'auto_cubes', damping: 0.15, thicknessOuter: 0.04, thicknessInner: 0.2, friction: 5.0, stickiness: 0.0 }
  },
  {
    id: 'slippery',
    label: '光滑',
    description: '低摩擦与低阻尼表面',
    values: { shape: 'auto_cubes', damping: 0.05, thicknessOuter: 0.03, thicknessInner: 0.2, friction: 1.0, stickiness: 0.0 }
  },
  {
    id: 'rough',
    label: '粗糙',
    description: '高摩擦与高阻尼表面',
    values: { shape: 'auto_cubes', damping: 0.4, thicknessOuter: 0.05, thicknessInner: 0.2, friction: 18.0, stickiness: 0 }
  }
];

// ============================================================================
// 中文枚举文案表（严格遵循 Blender 中文版术语）
// ============================================================================

export const COLLISION_SHAPE_LABELS: Partial<Record<RigidBodyConfig['collisionShape'], string>> = {
  box: '盒体',
  sphere: '球体',
  capsule: '胶囊',
  compound: '复合碰撞体'
};

export const FORCE_FIELD_TYPE_LABELS: Partial<Record<ForceFieldType, string>> = {
  wind: '风力',
  force: '力',
  vortex: '漩涡',
  turbulence: '湍流',
  drag: '阻力'
};

export const CONSTRAINT_TYPE_LABELS: Partial<Record<ConstraintType, string>> = {
  fixed: '固定',
  point: '点',
  hinge: '铰链',
  slider: '滑块',
  generic_spring: '线性弹簧'
};

export const VIRTUAL_OBJECT_KIND_LABELS = {
  force_field: '力场',
  constraint: '刚体约束',
  pin_zone: '钉固区域'
} as const;

export const PREVIEW_LAYER_LABELS: Record<keyof PreviewDisplayOptions, { label: string; icon: string }> = {
  showModelMesh: { label: '模型', icon: 'view_in_ar' },
  showClothSubdivision: { label: '柔体网格', icon: 'grid_on' },
  showColliders: { label: '碰撞体', icon: 'check_box_outline_blank' },
  showConstraints: { label: '刚体约束', icon: 'link' },
  showForceFields: { label: '力场', icon: 'air' },
  showPinZones: { label: '钉固区域', icon: 'push_pin' },
  showVirtualGround: { label: '地面', icon: 'layers' },
  showDebugVectors: { label: '速度矢量', icon: 'north_east' }
};
