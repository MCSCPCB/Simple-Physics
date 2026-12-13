import { normalizeDocument } from '../state/document';
import type { BoneBinding } from '../state/document';
import type { PhysicsProjectDocument, RigidBodyConstraintObject } from '../types/physics';
import { outputModel } from './ragdoll/core/output.mjs';
import { createProgram, testMath } from './ragdoll/core/program.mjs';
import { compilePrograms } from './ragdoll/core/compute.mjs';
import { A, If, axes } from './ragdoll/core/expression.mjs';
import { BP_API_METHODS } from './ragdoll/core/api.mjs';
import { executor } from './ragdoll/preview/evaluator.js';
import { boneFrames, toWorld, toLocal, defaultShapes, shapePosition, quaternionEuler, displayVector, displayRotation } from './ragdoll/rig.js';
import { add, sub, rotate, conjugate, multiply, modelRotation } from './ragdoll/core/math.mjs';
import { rigidCollisionShapes } from './collision-shapes';
import { isTerrainBlockSolid, previewGroundPosition } from './terrain';
import { rigidFieldProgram, validateFields } from './fields';
import { kinematicProgram } from './kinematic';
import { parameter, parameterProgram, hasParameter, impulseProgram, worldGravity } from './parameters';
import { previewFx } from './fx';
import type { SimulationSnapshot } from './history';

export interface Geometry {
  description: { identifier: string; texture_width?: number; texture_height?: number; [key: string]: any };
  bones: Array<{ name: string; parent?: string; pivot?: number[]; rotation?: number[]; cubes?: any[]; [key: string]: any }>;
}
export interface RigidScene {
  curveChains?: import('./curve-chain').CurveChainScene;
  curveOnly?: boolean;
  document: PhysicsProjectDocument;
  geometry: Geometry;
  config: any;
  rig: any;
  raw: any;
  client: any;
}

export const SUPPORTED_RUNTIME = '';

export function createRigidScene(input: PhysicsProjectDocument, geometry: Geometry, bindings: BoneBinding[], client: any = {}): RigidScene {
  const document = normalizeDocument(input), world = document.world;
  const errors: string[] = [];
  const names = new Map(bindings.map(b => [b.uuid, b.name]));
  const bones = new Map(geometry.bones.map(b => [b.name, b]));
  if (new Set(geometry.bones.map(b => b.name.toLowerCase())).size !== geometry.bones.length) throw new Error('骨骼名称不能重复（包括仅大小写不同的名称）。');
  const frames = boneFrames(geometry);
  const active = Object.values(document.groups).filter(g => g.rigidBody.enabled);
  const sleeper=active[0]?.rigidBody;
  if (active.length > 32) errors.push('同一实体最多支持 32 个刚体。');
  if (!active.length) errors.push('请先为至少一个分组启用刚体。');
  if (world.substepsPerFrame > 3) errors.push('子步数须为 1–3。');
  if (world.solverIterations > 12) errors.push('求解器迭代须为 1–12。');
  if (world.unitsPerMeter !== 16) errors.push('单位比例须为 16。');
  if (world.timeScale > 2) errors.push('速率须在 0–2 之间。');
  if (world.useGravity && Math.hypot(...world.gravity) > 100) errors.push('重力大小不能超过 100 m/s²。');
  const ids = new Map(active.map((g, i) => [g.groupUuid, `body_${i}`]));
  for (const [uuid, g] of Object.entries(document.groups)) {
    const name = names.get(uuid) ?? uuid;
    if (!names.has(uuid)) { errors.push(`${name}：骨骼已不存在。`); continue; }
    if (g.cloth.enabled) errors.push(`${name}：暂不支持与刚体同时启用布料。`);
    if (g.softBody.enabled) errors.push(`${name}：暂不支持与刚体同时启用软体。`);
    if (g.collision.enabled) errors.push(`${name}：暂不支持在刚体场景中启用独立碰撞体。`);
    if (!g.rigidBody.enabled) continue;
    for(const id of g.interactions.excludeGroups)if(!names.has(id))errors.push(`${name}：排除的碰撞骨骼不存在。`);
    const r = g.rigidBody;
    if (!['box', 'compound','sphere','capsule'].includes(r.collisionShape)) errors.push(`${name}：请选择盒体、复合盒体、球体或胶囊体。`);
    if (r.collisionSource !== 'final') errors.push(`${name}：碰撞来源须为最终结果。`);
  }
  validateFields(document,names,errors);
  for (const v of document.virtualObjects.filter(v => v.enabled)) {
    if(v.kind==='force_field')continue;
    if (v.kind !== 'constraint') { errors.push(`${v.name}：钉固区域仅适用于柔体。`); continue; }
    if (!['fixed', 'point', 'hinge','slider','generic_spring'].includes(v.constraintType)) errors.push(`${v.name}：请选择固定、点、铰链、滑块或线性弹簧约束。`);
    if (!ids.has(v.objectAUuid) || !ids.has(v.objectBUuid) || v.objectAUuid === v.objectBUuid) errors.push(`${v.name}：需要两个不同的刚体。`);
    if (v.breakable || v.overrideIterations) errors.push(`${v.name}：暂不支持可断裂或单独迭代次数。`);
    if (v.scale.some(n => n !== 1)) errors.push(`${v.name}：约束缩放须为 1。`);
    if (v.parentGroupUuid && !names.has(v.parentGroupUuid)) errors.push(`${v.name}：父骨骼不存在。`);
    if (v.motor.angularEnabled || v.motor.linearEnabled) errors.push(`${v.name}：暂不支持马达。`);
    if(Object.values(v.angularSprings).some(s=>s.enabled)&&!['point','hinge','generic_spring'].includes(v.constraintType))
      errors.push(`${v.name}：角度弹簧用于点约束、铰链或弹簧约束。`);
    if(v.constraintType==='hinge'&&(v.angularSprings.x.enabled||v.angularSprings.z.enabled))
      errors.push(`${v.name}：铰链的角度弹簧沿自身 Y 轴。`);
    if(v.constraintType!=='generic_spring'&&Object.values(v.linearSprings).some(s=>s.enabled))errors.push(`${v.name}：线性弹簧参数仅用于弹簧约束。`);
    if(!['slider','generic_spring'].includes(v.constraintType)&&Object.values(v.linearLimits).some(l=>l.enabled))errors.push(`${v.name}：线性限位仅用于滑块或弹簧。`);
    for(const limit of Object.values(v.linearLimits))if(limit.enabled&&limit.lower>limit.upper)errors.push(`${v.name}：位移下限大于上限。`);
    if(v.constraintType==='slider'&&(v.linearLimits.x.enabled||v.linearLimits.z.enabled))errors.push(`${v.name}：滑块沿自身 Y 轴移动，使用 Y 位移限位。`);
    if (v.constraintType === 'hinge') {
      if (v.angularLimits.x.enabled || v.angularLimits.z.enabled) errors.push(`${v.name}：铰链沿自身 Y 轴旋转，使用 Y 角度限位。`);
      if (v.angularLimits.y.lower > v.angularLimits.y.upper) errors.push(`${v.name}：角度下限大于上限。`);
    } else if(v.constraintType==='point'){
      if(v.angularLimits.z.enabled)errors.push(`${v.name}：点约束使用 X 摆角与 Y 扭转范围。`);
      for(const limit of [v.angularLimits.x,v.angularLimits.y])if(limit.enabled&&limit.lower!==-limit.upper)errors.push(`${v.name}：点约束的摆角/扭转限位须关于零对称。`);
    }else if (Object.values(v.angularLimits).some(l => l.enabled)) errors.push(`${v.name}：该约束不使用额外角度限位。`);
  }
  if (errors.length) throw new Error(errors.join('\n'));

  const owners = new Set(active.map(g => names.get(g.groupUuid)!));
  const bodies: Record<string, any> = {};
  for (const g of active) {
    const id = ids.get(g.groupUuid)!, name = names.get(g.groupUuid)!;
    const r = g.rigidBody;
    const shapes = rigidCollisionShapes(geometry, name, owners, r.collisionShape, r.useMargin ? r.collisionMargin * 16 : 0,r);
    if (!shapes.length) throw new Error(`${name}：分组中不包含方块。`);
    bodies[id] = { bone: name, mass: r.mass, friction: r.friction, restitution: r.bounciness,
      linearDamping: Math.min(r.dampingTranslation, 0.999999), angularDamping: Math.min(r.dampingRotation, 0.999999), shapes };
  }
  const config: any = {
    formatVersion: 1, trigger: '1', release: '0',
    bodies, joints: {}, collisionPairs: [],
    variants: [{ geometry: geometry.description.identifier }],
    simulation: {
      frequency: 20 * world.substepsPerFrame, iterations: world.solverIterations,
      gravity: world.useGravity ? Math.min(100, Math.hypot(...world.gravity)) : 0,
      initialVelocity: [0, 0, 0], initialSpin: 0,
      terrain: { friction: world.virtualGround.friction, restitution: world.virtualGround.bounciness },
      sleep: { speed: Math.max(0.001, sleeper.deactivateLinearVelocity), seconds: 0.5, checkInterval: 0.5 }
    },
    api: Object.fromEntries(BP_API_METHODS.map((method: string) => [method, false]))
  };
  const resources = { geometries: new Map([[geometry.description.identifier, geometry]]) };
  const normalizedClient = { ...client, geometry: { ...client.geometry, default: geometry.description.identifier } };
  const initialRig = outputModel(config, resources, normalizedClient);
  const constraints = document.virtualObjects.filter((v): v is RigidBodyConstraintObject => v.kind === 'constraint' && v.enabled);
  for (const [index, v] of constraints.entries()) {
    const a = ids.get(v.objectAUuid)!, b = ids.get(v.objectBUuid)!;
    let point = displayVector(v.position), rotation = modelRotation(displayRotation(v.rotation));
    if (v.parentGroupUuid) {
      const parentName = names.get(v.parentGroupUuid)!, parent = bones.get(parentName)!;
      const frame = frames.get(parentName);
      point = toWorld(frame, add(parent.pivot ?? [0, 0, 0], point));
      rotation = multiply(frame.q, rotation);
    }
    const body = (id: string) => initialRig.bodies.find((body: any) => body.id === id);
    const side = (id: string) => {
      const target = body(id), frame = frames.get(target.bone);
      return {
        anchor: sub(toLocal(frame, point), target.modelCenter),
        axis: rotate(conjugate(frame.q), rotate(rotation, [0, 1, 0])),
        twist: rotate(conjugate(frame.q), rotate(rotation, [-1, 0, 0]))
      };
    };
    const sa = side(a), sb = side(b);
    config.joints[`joint_${index}`] = { type: v.constraintType === 'hinge'||v.constraintType==='slider' ? 'hinge' : 'coneTwist', a, b,
      anchorA: sa.anchor, anchorB: sb.anchor, axisA: sa.axis, axisB: sb.axis, twistAxisA: sa.twist, twistAxisB: sb.twist,
      ...(v.constraintType==='slider'?{minAngle:0,maxAngle:0}:v.constraintType === 'hinge' ? { minAngle: v.angularLimits.y.enabled ? v.angularLimits.y.lower : -180,
        maxAngle: v.angularLimits.y.enabled ? v.angularLimits.y.upper : 180 }
        : { swing: v.constraintType === 'fixed' ? 0 : v.constraintType==='point'&&v.angularLimits.x.enabled?v.angularLimits.x.upper:180,
          twist: v.constraintType === 'fixed' ? 0 : v.constraintType==='point'&&v.angularLimits.y.enabled?v.angularLimits.y.upper:180 })
    };
  }
  for (let i = 0; i < active.length; i++) for (let j = i + 1; j < active.length; j++) {
    const a = active[i], b = active[j];
    if(a.interactions.excludeGroups.includes(b.groupUuid)||b.interactions.excludeGroups.includes(a.groupUuid))continue;
    if (!hasParameter(document,a.groupUuid,'animated')&&!hasParameter(document,b.groupUuid,'animated')&&
        (a.rigidBody.type==='passive'||!a.rigidBody.dynamic||a.rigidBody.animated) &&
        (b.rigidBody.type==='passive'||!b.rigidBody.dynamic||b.rigidBody.animated)) continue;
    if (!a.rigidBody.collisionCollections.some(c => b.rigidBody.collisionCollections.includes(c))) continue;
    if (constraints.some(c => c.disableCollisions &&
      [c.objectAUuid, c.objectBUuid].includes(a.groupUuid) && [c.objectAUuid, c.objectBUuid].includes(b.groupUuid))) continue;
    config.collisionPairs.push([ids.get(a.groupUuid), ids.get(b.groupUuid)]);
  }
  const rig = outputModel(config, resources, normalizedClient);
  rig.joints.forEach((joint:any,i:number)=>{
    const v=constraints[i];
    joint.linearMode=v.constraintType==='slider'?1:v.constraintType==='generic_spring'?2:0;
    joint.linearLimits=['x','y','z'].map(a=>v.linearLimits[a as keyof typeof v.linearLimits]);
    joint.linearSprings=['x','y','z'].map(a=>v.linearSprings[a as keyof typeof v.linearSprings]);
    joint.angularSprings=['x','y','z'].map(a=>v.angularSprings[a as keyof typeof v.angularSprings]);
  });
  rig.bodies.forEach((body:any,i:number)=>{
    const r=active[i].rigidBody;
    body.switchable=hasParameter(document,active[i].groupUuid,'animated');
    body.driven=body.switchable?`(${parameter(document,active[i].groupUuid,'animated',Number(r.animated))}>=0.5)`:undefined;
    body.kinematic=!body.switchable&&(r.type==='passive'||!r.dynamic||r.animated);
    body.animated=r.animated||body.switchable;
    body.gravityWeight=active[i].fx.gravity?parameter(document,active[i].groupUuid,'gravity',1):r.fieldWeights.gravity;
    body.dampingMultiplier=parameter(document,active[i].groupUuid,'damping',1);
    body.maxContactCorrection=active[i].interactions.maxCorrection;
    body.sleepSettings={enabled:r.useDeactivation,start:r.startDeactivated,linear:r.deactivateLinearVelocity,angular:r.deactivateAngularVelocity};
    const parentName=bones.get(body.bone)?.parent;
    if(parentName&&!owners.has(parentName))body.liveParent={bone:parentName,pivot:bones.get(parentName)?.pivot??[0,0,0]};
    if(body.kinematic){body.inverseMass=0;body.inverseInertia=[0,0,0];}
  });
  rig.simulation.sleep.enabled = sleeper.useDeactivation;
  rig.simulation.sleep.angularSpeed = sleeper.deactivateAngularVelocity;
  rig.simulation.sleep.individual=true;
  rig.simulation.splitImpulse=world.useSplitImpulse;
  const gravity = world.useGravity ? world.gravity : [0, 0, 0];
  const fields=rigidFieldProgram(document,names,rig,geometry),kinematics=kinematicProgram(rig);
  const scaleGravity=world.useGravity&&world.fx.gravity?[
    A('v.gravity_pixels',`v.gravity_pixels*math.abs(${worldGravity})`),
    axes.map((a:string)=>A(`v.gravity_step_${a}`,`v.gravity_step_${a}*${worldGravity}`))
  ]:[];
  const impulses=active.map((group,i)=>{
    const body=rig.bodies[i];
    if(body.kinematic)return [];
    return impulseProgram(group,'v.activated',delta=>[
      A(`v.body_sleep${i}`,0),A('v.sleep',0),A('v.recovery_blocked',0),A('v.watch_valid',0),
      axes.map((a:string,k:number)=>A(`v.b${i}v${a}`,`v.b${i}v${a}+(${delta[k]})`))
    ]).map(node=>If(`v.active${body.driven?`&&!${body.driven}`:''}`,node));
  });
  const raw = createProgram(rig, { preview: true, extensions:{
    frame:[parameterProgram(document,true),scaleGravity,kinematics.frame,fields.frame,impulses],step:[kinematics.step,fields.step]
  }, parameters: {
    'v.ragdoll_simulation_time_scale': world.timeScale,
    'v.ragdoll_simulation_gravity_vector': 1,
    'v.ragdoll_simulation_gx': gravity[0], 'v.ragdoll_simulation_gy': gravity[1], 'v.ragdoll_simulation_gz': gravity[2]
  } });
  return { document, geometry, config, rig, raw, client: normalizedClient };
}

// The live scheduler has already observed the preceding ordinary animation.
// Seed the capture before worldSpace.frame shifts the scale history. The
// handoff inputs are read-only, so kernel initialization cannot erase them.
function liveFrameChunks(scene:RigidScene) {
  const [begin,...rest]=scene.raw.frameChunks;
  const motion=scene.rig.bodies.flatMap((body:any,i:number)=>{
    if(body.kinematic||body.sleepSettings.start)return [];
    const velocity=axes.map((a:string)=>A(`v.b${i}v${a}`,`v.b${i}v${a}+v.handoff_v${a}`));
    return body.driven?If(`!(${body.driven})`,velocity):velocity;
  });
  return [[
    If('!v.active',[A('v.frames',1),A('v.frame_to_world','v.handoff_units')]),
    ...begin,...(motion.length&&scene.document.world.motion.inherit?
      [If(scene.document.world.motion.captureSeconds?'v.activated||v.handoff_late':'v.activated',motion)]:[])
  ],...rest];
}

export function compileRigidScene(scene: RigidScene, id: string, reservedNames: string[] = [], variablePrefix = '', handoff=false): any {
  const frameChunks=handoff?liveFrameChunks(scene):scene.raw.frameChunks;
  const program=compilePrograms([{ name: id, rig: scene.rig, ...scene.raw, frameChunks }], { reservedNames, variablePrefix })[0];
  const animation=program.animation;
  program.animation=(...args:any[])=>{
    const result=animation(...args);
    for(const body of scene.rig.bodies)if(body.animated&&!body.switchable)delete result.bones[body.bone];
    return result;
  };
  return program;
}

export function simulateRigidScene(scene: RigidScene, poses: Record<string, any>, compiled?: any) {
  const program = compiled ?? scene.raw, compile = executor({ indexed: true });
  const queryPoses = new Map(Object.entries(poses).map(([name, pose]) => [name.toLowerCase(), pose]));
  const ground = scene.document.world.virtualGround;
  const position = previewGroundPosition(ground), groundOffset = position(1);
  const q = { health: 20, max_health: 20, is_alive: 1, death_ticks: 0, is_baby: 0, body_y_rotation: 0,
    delta_time: 0, life_time: 0, frame_alpha: 1, model_scale: 1 / 16,
    position,
    bone_orientation_trs: (name: string) => queryPoses.get(name.toLowerCase()),
    relative_block_has_any_tag: (x: number, y: number, z: number, ...tags: string[]) =>
      Number((ground.mode === 'terrain'
        ? isTerrainBlockSolid(ground, x, y, z, groundOffset, q.position(0), q.position(2))
        : ground.enabled && y + Math.floor(groundOffset) < 0) && !tags.some(t => t === 'water' || t === 'lava')) };
  let seed = 12345;
  const scope = { v: {} as Record<string, any>, t: {}, q, c: {}, math: { ...testMath,
    random: (a: number, b: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return a + (b - a) * seed / 4294967296; } } };
  const initialize = compile(program.initialize), steps = program.frameChunks.map(compile);
  const roots = compiled ? [] : scene.rig.bodies.map((body: any, i: number) => body.parent < 0 ? compile(program.rootOutputs[i]) : null);
  compile.prepare(scope);
  const fx=previewFx(scene.document,scope);
  const step = (dt: number) => {
    q.delta_time = dt; q.life_time += dt;
    fx.update();
    for (const run of steps) { compile.resetTemps(scope); run(scope); }
    for (const run of roots) if (run) { compile.resetTemps(scope); run(scope); }
  };
  initialize(scope); step(0); step(0);
  return { scope, step, inputs:fx.inputs,
    snapshot:(compact=false):SimulationSnapshot=>compact
      ?{variables:{},slots:compile.checkpoint(scope),time:q.life_time,seed}
      :{variables:structuredClone({...scope.v}),time:q.life_time,seed},
    restore:(saved:SimulationSnapshot)=>{
      if(saved.slots)compile.restoreCheckpoint(scope,saved.slots);
      else for(const key of Object.keys(scope.v))scope.v[key]=structuredClone(saved.variables[key]);
      q.life_time=saved.time;q.delta_time=0;seed=saved.seed??12345;compile.resetTemps(scope);
    },
    setPoses:(poses:Record<string,any>)=>{queryPoses.clear();for(const[name,pose]of Object.entries(poses))queryPoses.set(name.toLowerCase(),pose);},
    transforms: () => scene.rig.bodies.map((body: any, i: number) => ({
    bone: body.bone, position: ['x', 'y', 'z'].map(k => scope.v[`out${i}p${k}`]),
    rotation: ['x', 'y', 'z'].map(k => scope.v[`out${i}r${k}`]), scale: [1, 1, 1].map(() => (1 - scope.v[`pose${i}hidden`])*(body.liveParent?scope.v[`out${i}s`]:1))
  })).filter((_:any,i:number)=>!scene.rig.bodies[i].animated||scene.rig.bodies[i].switchable) };
}
