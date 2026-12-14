import { PHYSICS_SCHEMA_VERSION } from '../constants';
import {
  createDefaultGroupPhysics, createDefaultProjectDocument,
  createConstraintObject, createForceFieldObject, createPinZoneObject, createCurveChainReference, createCurveChainFrame
} from '../presets/physics-presets';
import type { PhysicsProjectDocument } from '../types/physics';
import { fxPlan } from '../runtime/fx';

export const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const object = (value: unknown): value is Record<string, any> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
function fail(path: string, reason: string): never { throw new Error(`物理配置 ${path}：${reason}`); }
const safeKey = (key: string) => key !== '__proto__' && key !== 'constructor' && key !== 'prototype';

// Merge only known fields; never keep references to the imported object.
function merge(template: any, input: any, path: string): any {
  if (input === undefined) return clone(template);
  if (Array.isArray(template)) {
    if (!Array.isArray(input)) return fail(path, '需要数组');
    if (path.endsWith('.points')) return input.map((p,i)=> {
      if(!Array.isArray(p)||p.length!==3||p.some(n=>typeof n!=='number'||!Number.isFinite(n)))
        fail(`${path}[${i}]`,'需要三个有限数值');
      return [...p];
    });
    const entry = path.endsWith('.seams') ? { a: '', b: '', stiffness: 50, damping: 1, length: -1 }
      : path.endsWith('.references') ? createCurveChainReference()
      : path.endsWith('.segmentFrames') ? createCurveChainFrame()
      : path.endsWith('.referencePoints') ? { key:'',position:[0,0,0] }
      : path.endsWith('.compoundShapes') ? { bone: '', cube: 0, shape: 'box' }
      : path === 'tracks' ? { target: '', property: 'pin', enabled: true, loop: false, keyframes: [] }
      : path === 'world.previewInputs' ? { key:'', value:0 }
      : path.endsWith('.keyframes') ? { time: 0, value: 1 } : undefined;
    if (entry) return input.map((v, i) => merge(entry, v, `${path}[${i}]`));
    return input.map((v, i) => {
      if (typeof v !== 'string' && !(typeof v === 'number' && Number.isFinite(v))) {
        return fail(`${path}[${i}]`, '需要字符串或有限数值');
      }
      return v;
    });
  }
  if (object(template)) {
    if (!object(input)) return fail(path, '需要对象');
    return Object.fromEntries(Object.keys(template).map(k => [k, merge(template[k], input[k], `${path}.${k}`)]));
  }
  if (typeof input !== typeof template || typeof input === 'number' && !Number.isFinite(input)) {
    return fail(path, `需要${typeof template === 'number' ? '有限数值' : typeof template}`);
  }
  return input;
}

function bounds(value: number, path: string, min: number, max: number, integer = false): void {
  if (value < min || value > max || integer && !Number.isInteger(value)) {
    fail(path, `范围应为 ${min}–${max}${integer ? '（整数）' : ''}`);
  }
}
function choice(value: string, options: string[], path: string): void {
  if (!options.includes(value)) fail(path, `未知值 ${value}`);
}

export function normalizeDocument(input: unknown): PhysicsProjectDocument {
  if (!object(input)) return fail('', '需要 JSON 对象');
  if (input.schemaVersion !== undefined && input.schemaVersion !== PHYSICS_SCHEMA_VERSION) {
    return fail('schemaVersion', `不支持版本 ${input.schemaVersion}`);
  }
  const result = createDefaultProjectDocument();
  result.tracks = merge([], input.tracks, 'tracks');
  if(result.tracks.length>32)fail('tracks','最多 32 条参数轨道');
  const trackKeys=new Set<string>();
  for(const track of result.tracks){
    const key=`${track.target}/${track.property}`;
    if(trackKeys.has(key))fail('tracks','同一个参数只能有一条轨道');
    trackKeys.add(key);
    choice(track.property,['field_strength','pin','goal','damping','active','animated'],key);
    if(!track.keyframes.length||track.keyframes.length>64)fail(key,'每条轨道需要 1–64 个关键帧');
    let previous=-1;
    for(const frame of track.keyframes){
      bounds(frame.time,key,0,600);
      bounds(frame.value,key,track.property==='field_strength'?-100:0,
        track.property==='field_strength'||track.property==='damping'?100:1);
      if(frame.time<=previous)fail(key,'关键帧时间必须递增且不重复');
      previous=frame.time;
    }
  }
  result.world = merge(result.world, input.world, 'world');
  const w = result.world;
  bounds(w.motion.multiplier,'运动继承倍率',0,10);
  bounds(w.motion.maxSpeed,'最大继承速度',.01,80);
  bounds(w.motion.captureSeconds,'运动捕获时间',0,.25);
  if(w.previewInputs.length>512||new Set(w.previewInputs.map(i=>i.key)).size!==w.previewInputs.length)
    fail('world.previewInputs','预览输入过多或重复');
  bounds(w.unitsPerMeter, 'world.unitsPerMeter', 0.001, 100000);
  bounds(w.timeScale, 'world.timeScale', 0, 10);
  choice(w.virtualGround.mode, ['plane', 'terrain'], 'world.virtualGround.mode');
  bounds(w.virtualGround.friction, 'world.virtualGround.friction', 0, 10);
  bounds(w.virtualGround.bounciness, 'world.virtualGround.bounciness', 0, 1);
  bounds(w.virtualGround.terrain.seed, 'world.virtualGround.terrain.seed', 0, 1000000, true);
  bounds(w.virtualGround.terrain.amplitude, 'world.virtualGround.terrain.amplitude', 0, 128);
  bounds(w.virtualGround.terrain.scale, 'world.virtualGround.terrain.scale', 1, 256);
  bounds(w.virtualGround.terrain.roughness, 'world.virtualGround.terrain.roughness', 0, 1);
  bounds(w.substepsPerFrame, 'world.substepsPerFrame', 1, 20, true);
  bounds(w.solverIterations, 'world.solverIterations', 1, 20, true);
  if (!Array.isArray(w.gravity) || w.gravity.length !== 3 || w.gravity.some(n => !Number.isFinite(n))) {
    fail('world.gravity', '需要三个有限数值');
  }
  if (input.groups !== undefined && !object(input.groups)) fail('groups', '需要对象');
  for (const [id, raw] of Object.entries(input.groups ?? {})) {
    if (!safeKey(id)) fail('groups', '非法组标识');
    const g = merge(createDefaultGroupPhysics(id), raw, `groups.${id}`);
    g.groupUuid = id;
    if(g.impulse.length!==3||g.impulse.some((v:unknown)=>typeof v!=='number'||Math.abs(v)>100))
      fail(id,'瞬时速度需要三个 -100 至 100 的数值');
    validateCurveChain(g.curveChain,id);
    const references=new Set<string>();
    for(const point of g.referencePoints){
      if(references.has(point.key)||point.position.length!==3||point.position.some((n:unknown)=>typeof n!=='number'))
        fail(id,'参考形状包含重复点或无效坐标');
      references.add(point.key);
    }
    if(g.referencePoints.length>256)fail(id,'参考形状超过 256 个点');
    for(const seam of g.seams){
      if(!seam.a||!seam.b||seam.a===seam.b)fail(id,'连接需要两个不同的生成点');
      bounds(seam.stiffness,id,0,10000);bounds(seam.damping,id,0,10000);bounds(seam.length,id,-1,10000);
    }
    if(g.seams.length>128)fail(id,'每组最多 128 条手动连接');
    for(const shape of g.rigidBody.compoundShapes){
      choice(shape.shape,['box','sphere','capsule'],id);bounds(shape.cube,id,0,10000,true);
    }
    bounds(g.interactions.maxCorrection,id,0,10000);
    if(g.interactions.collisionCollections.some((n:number)=>!Number.isInteger(n)||n<1||n>8))fail(id,'碰撞集合应为 1–8');
    for(const list of [g.interactions.excludeGroups,g.interactions.fieldIds,g.cloth.pinZoneIds,g.softBody.pinZoneIds])
      if(list.some((n:unknown)=>typeof n!=='string'))fail(id,'引用列表需要字符串');
    for(const collider of [g.rigidBody,g.collision])for(const key of ['colliderPosition','colliderRotation']){
      if(collider[key].length!==3)fail(id,`${key} 需要三个分量`);
    }
    choice(g.rigidBody.type, ['active', 'passive'], `${id}.type`);
    choice(g.rigidBody.collisionShape, ['box', 'sphere', 'capsule', 'cylinder', 'cone', 'convex_hull', 'mesh', 'compound'], `${id}.collisionShape`);
    bounds(g.rigidBody.mass, `${id}.mass`, 0.000001, 1e9);
    for (const k of ['friction', 'bounciness', 'dampingTranslation', 'dampingRotation']) bounds(g.rigidBody[k], `${id}.${k}`, 0, 1);
    for (const k of ['collisionMargin', 'deactivateLinearVelocity', 'deactivateAngularVelocity']) bounds(g.rigidBody[k], `${id}.${k}`, 0, 1e6);
    if (g.rigidBody.collisionCollections.some((n: number) => !Number.isInteger(n) || n < 1 || n > 8)) fail(id, '碰撞集合应为 1–8');
    for (const k of ['subdivisionsU', 'subdivisionsV']) bounds(g.cloth[k], `${id}.cloth.${k}`, 1, 64, true);
    for (const k of ['manualWidth', 'manualHeight', 'vertexMass']) bounds(g.cloth[k], `${id}.cloth.${k}`, 0.000001, 1e9);
    bounds(g.softBody.subdivisions, `${id}.softBody.subdivisions`, 1, 4, true);
    bounds(g.softBody.volumeStiffness, `${id}.softBody.volumeStiffness`, 0, 1);
    bounds(g.softBody.mass, `${id}.softBody.mass`, 0.000001, 1e9);
    bounds(g.softBody.speed, `${id}.softBody.speed`, 0, 2);
    for (const k of ['goalStrengthDefault','goalStrengthMin','goalStrengthMax','goalStiffness','goalDamping','pull','push','damp','bending']) {
      bounds(g.softBody[k], `${id}.softBody.${k}`, 0, 1);
    }
    if (g.softBody.goalStrengthMin > g.softBody.goalStrengthMax) fail(id, '目标强度下限不能超过上限');
    bounds(g.cloth.pinStiffness, `${id}.cloth.pinStiffness`, 0, 1);
    bounds(g.cloth.shrinkFactor, `${id}.cloth.shrinkFactor`, -0.5, 0.9);
    bounds(g.cloth.airDamping, `${id}.cloth.airDamping`, 0, 100);
    bounds(g.cloth.qualitySteps, `${id}.cloth.qualitySteps`, 1, 32, true);
    bounds(g.cloth.collisions.quality, `${id}.cloth.collisions.quality`, 1, 12, true);
    bounds(g.cloth.collisions.selfBudget, `${id}.cloth.collisions.selfBudget`, 1, 2048, true);
    bounds(g.softBody.selfCollisionBudget, `${id}.softBody.selfCollisionBudget`, 1, 2048, true);
    for (const n of Object.values(g.cloth.stiffness)) bounds(n as number, `${id}.cloth.stiffness`, 0, 10000);
    for (const n of Object.values(g.cloth.damping)) bounds(n as number, `${id}.cloth.damping`, 0, 10000);
    choice(g.cloth.planeAxis, ['auto','xy','yz','xz'], `${id}.cloth.planeAxis`);
    bounds(g.cloth.edgePins.depthRatio, `${id}.cloth.edgePins.depthRatio`, .01, .5);
    for (const k of ['distanceMin','friction','selfDistanceMin','selfFriction']) bounds(g.cloth.collisions[k], `${id}.cloth.collisions.${k}`, 0, 100);
    for (const k of ['friction','aeroFactor']) bounds(g.softBody[k], `${id}.softBody.${k}`, 0, 100);
    bounds(g.softBody.length, `${id}.softBody.length`, -90, 1000);
    for(const k of ['ballSize','ballStiff','ballDamp'])bounds(g.softBody[k],`${id}.softBody.${k}`,0,k==='ballSize'?10:1);
    for(const w of [g.rigidBody.fieldWeights,g.cloth.fieldWeights,g.softBody.fieldWeights])
      for(const [key,value]of Object.entries(w))bounds(value as number,`${id}.fieldWeights.${key}`,0,100);
    for (const k of ['thicknessOuter','thicknessInner','friction','damping','stickiness','fieldAbsorption']) bounds(g.collision[k], `${id}.collision.${k}`, 0, 100);
    if ([g.rigidBody.enabled, g.cloth.enabled, g.softBody.enabled].filter(Boolean).length > 1) {
      fail(id, '同一组只能由一种模拟组件驱动');
    }
    result.groups[id] = g;
  }
  if (input.virtualObjects !== undefined && !Array.isArray(input.virtualObjects)) fail('virtualObjects', '需要数组');
  const ids = new Set<string>();
  result.virtualObjects = (input.virtualObjects ?? []).map((raw: any, index: number) => {
    if (!object(raw) || typeof raw.id !== 'string' || !safeKey(raw.id) || ids.has(raw.id)) fail(`virtualObjects[${index}]`, '无效或重复标识');
    ids.add(raw.id);
    const template = raw.kind === 'constraint' ? createConstraintObject(raw.id, '', 'hinge', '', '')
      : raw.kind === 'force_field' ? createForceFieldObject(raw.id, '', 'wind')
      : raw.kind === 'pin_zone' ? createPinZoneObject(raw.id, '', '') : fail(`virtualObjects[${index}]`, '未知对象类型');
    const value = merge(template, raw, `virtualObjects[${index}]`);
    for (const key of ['position', 'rotation', 'scale']) {
      if (value[key].length !== 3 || value[key].some((n: unknown) => typeof n !== 'number' || !Number.isFinite(n))) fail(raw.id, `${key} 需要三个有限数值`);
    }
    if(value.kind==='pin_zone'){
      choice(value.followMode,['bone','soft_body'],`${raw.id}.followMode`);
      choice(value.channel,['pin','goal','mass','stiffness','damping'],`${raw.id}.channel`);
      bounds(value.value,`${raw.id}.value`,0,100);
      if(value.channel==='mass'&&value.value<=0)fail(raw.id,'质量倍率必须大于 0');
      if(value.pointKeys.some((k:unknown)=>typeof k!=='string'))fail(raw.id,'点选择需要字符串');
      choice(value.shape,['box','sphere','capsule'],`${raw.id}.shape`);
      bounds(value.radius,`${raw.id}.radius`,0,10000);bounds(value.weight,`${raw.id}.weight`,0,1);
      bounds(value.falloff,`${raw.id}.falloff`,0,10000);
      value.scale.forEach((n:number)=>bounds(n,`${raw.id}.scale`,.000001,10000));
    }
    if(value.kind==='force_field'){
      choice(value.side,['both','positive','negative'],`${raw.id}.side`);
      bounds(value.quadraticDrag,raw.id,0,100);
      bounds(value.coneAngle,raw.id,.1,89.9);
      bounds(value.axialDistance,raw.id,0,100000);
      choice(value.fieldType,['wind','force','vortex','turbulence','magnetic','drag','harmonic'],`${raw.id}.fieldType`);
      choice(value.shape,['point','plane','line'],`${raw.id}.shape`);
      choice(value.falloffType,['sphere','tube','cone'],`${raw.id}.falloffType`);
      bounds(value.strength,`${raw.id}.strength`,-100,100);
      for(const key of ['flow','noiseAmount','falloffPower','vortexInflow'])bounds(value[key],`${raw.id}.${key}`,0,100);
      for(const key of ['minDistance','maxDistance'])bounds(value[key],`${raw.id}.${key}`,0,100000);
      bounds(value.turbulenceSize,`${raw.id}.turbulenceSize`,.001,10000);
      bounds(value.seed,`${raw.id}.seed`,0,1000000,true);
      value.scale.forEach((n:number)=>bounds(n,`${raw.id}.scale`,.000001,10000));
      if(value.useMinDistance&&value.useMaxDistance&&value.minDistance>value.maxDistance)fail(raw.id,'力场最小距离不能超过最大距离');
    }
    if(value.kind==='constraint'){
      choice(value.constraintType,['fixed','point','hinge','slider','piston','generic','generic_spring','motor'],`${raw.id}.constraintType`);
      for(const axes of [value.linearLimits,value.angularLimits])for(const limit of Object.values(axes) as any[]){
        if(limit.enabled&&limit.lower>limit.upper)fail(raw.id,'约束下限不能超过上限');
      }
      for(const axes of [value.linearSprings,value.angularSprings])for(const spring of Object.values(axes) as any[]){
        bounds(spring.stiffness,`${raw.id}.stiffness`,0,1e6);bounds(spring.damping,`${raw.id}.damping`,0,1e6);
      }
    }
    return value;
  });
  validateCurveChainOwnership(result);
  fxPlan(result);
  for(const track of result.tracks){
    const group=result.groups[track.target];
    const field=result.virtualObjects.find(v=>v.id===track.target);
    if(track.enabled&&(track.property==='field_strength'?field?.kind==='force_field'&&field.fx.field_strength:group?.fx[track.property]))
      fail(track.target,'同一参数不能同时使用表达式和已启用的关键帧轨道，请先关闭其中一个');
    if(track.property==='field_strength'){
      if(!result.virtualObjects.some(v=>v.id===track.target&&v.kind==='force_field'))fail(track.target,'轨道引用的力场不存在');
    }else if(!group)fail(track.target,'轨道引用的分组不存在');
  }
  if (input.bindings !== undefined) {
    if (!object(input.bindings)) fail('bindings', '需要对象');
    result.bindings = {};
    for (const [id, b] of Object.entries(input.bindings)) {
      if (!safeKey(id) || !object(b) || typeof b.name !== 'string' || typeof b.path !== 'string') fail('bindings', '无效骨骼绑定');
      result.bindings[id] = { name: b.name, path: b.path };
    }
  }
  return result;
}

export interface BoneBinding { uuid: string; name: string; path: string }

// UUIDs survive bbmodel saves. Geometry imports get new UUIDs, so match unique
// hierarchy paths, then unique names. Ambiguity is an error, never a guess.
export function remapDocument(document: PhysicsProjectDocument, bones: BoneBinding[]): PhysicsProjectDocument {
  const result = clone(document);
  const map = new Map<string, string>();
  for (const id of Object.keys(result.groups)) {
    if (bones.some(b => b.uuid === id)) { map.set(id, id); continue; }
    const binding = result.bindings?.[id];
    if (!binding) fail(id, '找不到原组，也没有可用于重新绑定的骨骼名称');
    let candidates = bones.filter(b => b.path === binding.path);
    if (candidates.length !== 1) candidates = bones.filter(b => b.name === binding.name);
    if (candidates.length !== 1) fail(binding.name, '无法唯一匹配骨骼');
    if ([...map.values()].includes(candidates[0].uuid)) fail(binding.name, '多个配置指向同一骨骼');
    map.set(id, candidates[0].uuid);
  }
  // References can point to groups without an enabled physics component.
  for (const [id, binding] of Object.entries(result.bindings ?? {})) {
    if (map.has(id)) continue;
    const exact = bones.filter(b => b.uuid === id || b.path === binding.path);
    if (exact.length === 1) map.set(id, exact[0].uuid);
    else {
      const byName = bones.filter(b => b.name === binding.name);
      if (byName.length === 1) map.set(id, byName[0].uuid);
    }
  }
  const ref = (id: string) => !id ? '' : map.get(id) ?? (bones.some(b => b.uuid === id) ? id : fail(id, '引用的骨骼不存在'));
  result.groups = Object.fromEntries(Object.entries(result.groups).map(([id, g]) => {
    g.groupUuid = ref(id);
    g.cloth.edgePins.targetGroupUuid = ref(g.cloth.edgePins.targetGroupUuid);
    g.curveChain.segmentGroupUuids=g.curveChain.segmentGroupUuids.map(ref);
    g.curveChain.startEndpoint.parentGroupUuid=ref(g.curveChain.startEndpoint.parentGroupUuid);
    g.curveChain.endEndpoint.parentGroupUuid=ref(g.curveChain.endEndpoint.parentGroupUuid);
    g.interactions.excludeGroups=g.interactions.excludeGroups.map(ref);
    return [g.groupUuid, g];
  }));
  result.tracks.forEach(t=>{if(t.property!=='field_strength')t.target=ref(t.target);});
  for (const v of result.virtualObjects) {
    v.parentGroupUuid = ref(v.parentGroupUuid);
    if (v.kind === 'constraint') { v.objectAUuid = ref(v.objectAUuid); v.objectBUuid = ref(v.objectBUuid); }
    if (v.kind === 'pin_zone') v.followGroupUuid = ref(v.followGroupUuid);
  }
  result.bindings = Object.fromEntries(bones.map(b => [b.uuid, { name: b.name, path: b.path }]));
  return result;
}

function validateCurveChain(c:import('../types/physics').CurveChainConfig,id:string):void {
  choice(c.mode,['chain','segments'],id);
  choice(c.lengthMode,['fixed','adaptive'],id);
  bounds(c.extensionDistance,id,0,1e6);
  choice(c.quality,['low','medium','high'],id);
  choice(c.calibrationMode,['joint','explicit'],id);
  bounds(c.shapeRetention,id,0,1);bounds(c.minStretch,id,.01,10);bounds(c.maxStretch,id,.01,10);
  bounds(c.maxBendAngle,id,1,180);
  if(c.minStretch>c.maxStretch)fail(id,'曲线链伸缩下限不能超过上限');
  if(c.segmentGroupUuids.some(s=>typeof s!=='string'||!s)||new Set(c.segmentGroupUuids).size!==c.segmentGroupUuids.length)
    fail(id,'曲线链段骨骼必须非空且不重复');
  if(c.segmentGroupUuids.length>64)fail(id,'曲线链最多 64 段');
  const vec=(v:number[])=>{if(v.length!==3||v.some(n=>typeof n!=='number'||!Number.isFinite(n)))fail(id,'曲线链需要三个有限数值');};
  const frame=(f:import('../types/physics').CurveChainFrame)=>{
    [f.position,f.normal,f.tangent,f.binormal].forEach(vec);
    const dot=(a:number[],b:number[])=>a.reduce((s,n,i)=>s+n*b[i],0);
    const [x,y,z]=[f.normal,f.tangent,f.binormal];
    if([x,y,z].some(a=>Math.abs(dot(a,a)-1)>1e-4)||Math.abs(dot(x,y))+Math.abs(dot(x,z))+Math.abs(dot(y,z))>1e-4||
      dot([x[1]*y[2]-x[2]*y[1],x[2]*y[0]-x[0]*y[2],x[0]*y[1]-x[1]*y[0]],z)<.9999)
      fail(id,'曲线链接口必须是右手正交单位框架');
  };
  for(const e of [c.startEndpoint,c.endEndpoint]){vec(e.position);vec(e.rotation);bounds(e.fixedLength,id,.000001,1e6);}
  if(c.references.length>2)fail(id,'首版曲线链最多两个参考姿态');
  const ids=new Set<string>();
  for(const r of c.references){
    if(!r.id||ids.has(r.id))fail(id,'曲线链参考 ID 不能为空或重复');
    ids.add(r.id);bounds(r.recordedTime,id,0,1e9);
    if(r.points.length!==c.segmentGroupUuids.length+1||r.points.length<5)fail(id,'曲线链参考需要至少四段且点数须等于段数加一');
    r.points.forEach(vec);
    if(r.segmentFrames.length&&r.segmentFrames.length!==c.segmentGroupUuids.length)fail(id,'曲线链参考骨骼框架数量须等于段数');
    r.segmentFrames.forEach(frame);
    for(let i=1;i<r.points.length;i++)if(Math.hypot(...r.points[i].map((n,k)=>n-r.points[i-1][k]))<1e-6)fail(id,'曲线链参考包含零长度段');
    [r.startFrame,r.endFrame,r.startParentFrame,r.endParentFrame,r.calibration.startFrame,r.calibration.endFrame].forEach(frame);
    for(const error of [r.calibration.startError,r.calibration.endError])for(const n of Object.values(error))bounds(n,id,0,1e9);
  }
}

/** Includes every explicitly driven segment, not just the configuration owner. */
export function validateCurveChainOwnership(document:PhysicsProjectDocument):void {
  const writers=new Map<string,string>();
  const claim=(id:string,owner:string)=>{if(writers.has(id))fail(id,`禁止同骨骼多求解器写入：${writers.get(id)} / ${owner}`);writers.set(id,owner);};
  for(const g of Object.values(document.groups)){
    const c=g.curveChain;
    if(!c?.enabled)continue;
    if(g.rigidBody.enabled||g.cloth.enabled||g.softBody.enabled)fail(g.groupUuid,'曲线链与刚体/布料/软体互斥');
    for(const id of c.segmentGroupUuids)claim(id,`曲线链 ${g.groupUuid}`);
  }
  for(const g of Object.values(document.groups))if(g.rigidBody.enabled||g.cloth.enabled||g.softBody.enabled){
    if(writers.has(g.groupUuid))fail(g.groupUuid,'禁止同骨骼多求解器写入');
  }
}
