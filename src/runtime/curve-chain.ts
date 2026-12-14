/**
 * Reference-driven, quasi-static curve chains. No velocities, elapsed-time input,
 * previous-frame shape or hidden constraint relaxation. Serial meshes use
 * scale-only children so stretching cannot shear the following joint.
 * The same scalar AST executes in the offline preview and in exported Molang.
 */
import type { CurveChainConfig, CurveChainDiagnostics, CurveChainEndpoint, CurveChainFrame,
  CurveChainReference, PhysicsProjectDocument, Vec3 } from '../types/physics';
import type { BoneBinding } from '../state/document';
import { clone, normalizeDocument } from '../state/document';
import { createCurveChainFrame, createCurveChainReference } from '../presets/physics-presets';
import type { Geometry } from './rigid';
import { boneFrames, toWorld, quaternionEuler } from './ragdoll/rig.js';
import { modelRotation, rotate } from './ragdoll/core/math.mjs';
import { A, If, Loop, emit, cross as crossExpr, dot as dotExpr } from './ragdoll/core/expression.mjs';
import { splitStatements } from './ragdoll/core/chunks.mjs';
import { minifier } from './ragdoll/core/minify.mjs';
import { executor } from './ragdoll/preview/evaluator.js';
import { testMath } from './ragdoll/core/program.mjs';
import type { SimulationSnapshot } from './history';
import { bakeSamples, type BakeOptions } from './bake';
import { specializeNodes } from './specialize';
import { expressionCompactor } from './expression-compact';

const axes=['x','y','z'];
const add=(a:Vec3,b:Vec3):Vec3=>a.map((v,i)=>v+b[i]) as Vec3;
const sub=(a:Vec3,b:Vec3):Vec3=>a.map((v,i)=>v-b[i]) as Vec3;
const mul=(a:Vec3,s:number):Vec3=>a.map(v=>v*s) as Vec3;
const dot=(a:Vec3,b:Vec3)=>a.reduce((s,v,i)=>s+v*b[i],0);
const cross=(a:Vec3,b:Vec3):Vec3=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const unit=(a:Vec3):Vec3=>{const l=Math.hypot(...a);if(l<1e-10)throw new Error('曲线链方向退化，不能构成接口框架');return mul(a,1/l);};
const angle=(a:Vec3,b:Vec3)=>Math.acos(Math.max(-1,Math.min(1,dot(a,b))))*180/Math.PI;
const basis=(f:CurveChainFrame)=>[f.normal,f.tangent,f.binormal];
const localVector=(f:CurveChainFrame,v:Vec3):Vec3=>basis(f).map(a=>dot(a,v)) as Vec3;
const worldVector=(f:CurveChainFrame,v:Vec3):Vec3=>basis(f).reduce((s,a,i)=>add(s,mul(a,v[i])),[0,0,0] as Vec3);
const localPoint=(f:CurveChainFrame,p:Vec3)=>localVector(f,sub(p,f.position));
const worldPoint=(f:CurveChainFrame,p:Vec3)=>add(f.position,worldVector(f,p));
const orthogonal=(t:Vec3,n:Vec3):Vec3=>{
  const p=sub(n,mul(t,dot(t,n)));
  return unit(Math.hypot(...p)>1e-8?p:cross(t,Math.abs(t[0])<.8?[1,0,0]:[0,0,1]));
};
export function curveChainFrame(position:Vec3,tangent:Vec3,normal:Vec3):CurveChainFrame {
  const t=unit(tangent),n=orthogonal(t,normal);
  return {position:[...position],tangent:t,normal:n,binormal:cross(n,t)};
}
export function curveFrameFromRotation(position:Vec3,rotation:Vec3):CurveChainFrame {
  const q=modelRotation(rotation);
  return curveChainFrame(position,rotate(q,[0,1,0]),rotate(q,[1,0,0]));
}
function relativeFrame(parent:CurveChainFrame,f:CurveChainFrame):CurveChainFrame {
  return curveChainFrame(localPoint(parent,f.position),localVector(parent,f.tangent),localVector(parent,f.normal));
}
function composeFrame(parent:CurveChainFrame,f:CurveChainFrame):CurveChainFrame {
  return curveChainFrame(worldPoint(parent,f.position),worldVector(parent,f.tangent),worldVector(parent,f.normal));
}
function frameEuler(f:CurveChainFrame):Vec3 {
  // Inverse Rz(-z) Ry(y) Rx(-x), with a deterministic gimbal branch.
  const m=basis(f),sy=Math.max(-1,Math.min(1,-m[0][2])),k=180/Math.PI;
  return Math.abs(sy)<.9999999
    ?[-Math.atan2(m[1][2],m[2][2])*k,Math.asin(sy)*k,-Math.atan2(m[0][1],m[0][0])*k]
    :[0,Math.asin(sy)*k,-Math.atan2(-m[1][0],m[1][1])*k];
}
function endpointFrame(e:CurveChainEndpoint):CurveChainFrame {return curveFrameFromRotation(e.position,e.rotation);}

export function curveChainFeature(start:CurveChainFrame,end:CurveChainFrame,scale:number):number[] {
  return [...mul(localPoint(start,end.position),1/scale),...basis(end).flatMap(a=>localVector(start,a))];
}
const referenceScale=(c:CurveChainConfig)=>Math.max(1e-6,c.references[0].points.slice(1).reduce((s,p,i)=>
  s+Math.hypot(...sub(p,c.references[0].points[i])),0));
const duplicateFeatures=(features:number[][])=>features.length===2&&
  features[0].reduce((s,v,i)=>s+(v-features[1][i])**2,0)<1e-12;
const referenceFeatures=(c:CurveChainConfig,scale:number)=>c.references.map(r=>
  curveChainFeature(r.calibration.startFrame,r.calibration.endFrame,scale));

/** Short authoring hints. Keep numerical residuals in the diagnostics report. */
export function curveChainAdvice(c:CurveChainConfig,d?:CurveChainDiagnostics):string[] {
  const hints:string[]=[];
  if(d?.unsupportedScale)hints.push('接口及骨骼段的父骨骼缩放需为 1');
  if(d?.degenerateReferences??(c.references.length===2&&duplicateFeatures(referenceFeatures(c,referenceScale(c)))))
    hints.push('参考姿态重复，请调整两端的相对位置或朝向后重新录制');
  const mismatch=c.references.some(r=>[0,r.points.length-2].some(i=>{
    const length=Math.hypot(...sub(r.points[i+1],r.points[i]));
    const fixed=(i===0?c.startEndpoint:c.endEndpoint).fixedLength;
    return fixed<length*c.minStretch-1e-6||fixed>length*c.maxStretch+1e-6;
  }));
  if(mismatch)hints.push('端部超出伸缩范围，请调整固定长');
  else if(d?.unreachable)hints.push(c.lengthMode==='fixed'
    ?'接口不可达，请调整最大伸缩或改用自适应'
    :'接口不可达，请调整固定长或伸缩范围');
  else if(d&&d.lengthResidual>1e-5)hints.push('段长超出限制，请调整伸缩范围或提高解算品质');
  if(d?.extremeFlip)hints.push('截面翻转，请检查两端朝向');
  else if(d&&d.bendResidual>1e-3)hints.push('弯角超出限制，请调整最大弯角');
  return hints;
}

/** Joint calibration is an authoring operation only; runtime never moves bindings.
 * Originals and the two measured errors survive every recalibration unchanged. */
export function calibrateCurveChain(config:CurveChainConfig) {
  const c=clone(config),warnings:string[]=[];
  if(!c.references.length)return {config:c,warnings,errors:[]};
  for(const side of ['start','end'] as const){
    const endpoint=c[`${side}Endpoint`];
    const locals=c.references.map(r=>relativeFrame(r[`${side}ParentFrame`],r[`${side}Frame`]));
    if(c.calibrationMode==='joint'){
      const average=(key:'position'|'tangent'|'normal')=>mul(locals.reduce((s,f)=>add(s,f[key]),[0,0,0] as Vec3),1/locals.length);
      if(Math.hypot(...average('tangent'))<1e-6)throw new Error('曲线链参考接口方向相反，无法联合校准；请使用显式接口');
      const f=curveChainFrame(average('position'),average('tangent'),average('normal'));
      endpoint.position=f.position;endpoint.rotation=frameEuler(f);
    }
    for(const r of c.references){
      const f=composeFrame(r[`${side}ParentFrame`],endpointFrame(endpoint)),raw=r[`${side}Frame`];
      r.calibration[`${side}Frame`]=f;
      const error={position:Math.hypot(...sub(f.position,raw.position)),tangentAngle:angle(f.tangent,raw.tangent),normalAngle:angle(f.normal,raw.normal)};
      r.calibration[`${side}Error`]=error;
      if(error.position>1e-4||error.tangentAngle>.1||error.normalAngle>.1)warnings.push(`${r.name} ${side}：接口校准偏差 ${error.position.toFixed(4)}，切线 ${error.tangentAngle.toFixed(2)}°，截面 ${error.normalAngle.toFixed(2)}°`);
    }
  }
  return {config:c,warnings,errors:c.references.map(r=>({id:r.id,...clone(r.calibration)}))};
}

/** Query poses are model-space TRS at the bone pivot (the existing preview contract). */
export function curveChainBindPoses(geometry:Geometry):Record<string,any> {
  const frames=boneFrames(geometry);
  return Object.fromEntries(geometry.bones.map(b=>{
    const f=frames.get(b.name),p=toWorld(f,b.pivot??[0,0,0]),r=quaternionEuler(f.q);
    return [b.name,{t:Object.fromEntries(axes.map((a,i)=>[a,p[i]])),r:Object.fromEntries(axes.map((a,i)=>[a,r[i]])),s:{x:1,y:1,z:1}}];
  }));
}
function poseFrame(p:any):CurveChainFrame {
  if(!p)throw new Error('曲线链接口骨骼当前姿态不存在');
  if(axes.some(a=>!Number.isFinite(p.t?.[a])||!Number.isFinite(p.r?.[a])||!Number.isFinite(p.s?.[a])))
    throw new Error('曲线链接口姿态必须为有限 TRS');
  // Recording unscaled data is unambiguous; runtime reports animated scale violations.
  if(axes.some(a=>Math.abs(p.s[a]-1)>1e-5))throw new Error('录制曲线链参考时请将骨骼缩放恢复为 1');
  return curveFrameFromRotation(axes.map(a=>p.t[a]) as Vec3,axes.map(a=>p.r[a]) as Vec3);
}

/** Record pivots of existing segments, plus the explicit terminal socket position.
 * The raw terminal tangents/normal come from the posed segment frames, not from
 * already calibrated sockets, so interface discrepancies remain measurable. */
export function recordCurveChainPose(c:CurveChainConfig,geometry:Geometry,bindings:BoneBinding[],poses:Record<string,any>,
  options:{id:string;name:string;recordedTime:number}):CurveChainReference {
  const names=new Map(bindings.map(b=>[b.uuid,b.name]));
  const get=(id:string)=>poseFrame(poses[names.get(id)??'']);
  if(c.segmentGroupUuids.length<4)throw new Error('曲线链至少需要四个已分段骨骼');
  const frames=c.segmentGroupUuids.map(get),startParent=get(c.startEndpoint.parentGroupUuid),endParent=get(c.endEndpoint.parentGroupUuid);
  const end=composeFrame(endParent,endpointFrame(c.endEndpoint));
  const points=frames.map(f=>f.position).concat([end.position]);
  const ref=createCurveChainReference();
  Object.assign(ref,options,{points,segmentFrames:clone(frames),startParentFrame:startParent,endParentFrame:endParent,
    startFrame:curveChainFrame(points[0],sub(points[1],points[0]),frames[0].normal),
    endFrame:curveChainFrame(points[points.length-1],sub(points[points.length-1],points[points.length-2]),frames[frames.length-1].normal)});
  ref.calibration.startFrame=clone(ref.startFrame);ref.calibration.endFrame=clone(ref.endFrame);
  return ref;
}

export interface CurveChainEntry {
  groupUuid:string; config:CurveChainConfig; bones:string[]; parents:(string|undefined)[];
  startParent:string;endParent:string;scale:number;features:number[][];
  localPoints:Vec3[][];lengths:number[][];bindLengths:number[];offsets:number[][][];driver:number;meshBones:string[][];
  twistPreferences:number[];longAxes:number[];
}
export interface CurveChainScene {
  document:PhysicsProjectDocument;sourceGeometry:Geometry;geometry:Geometry;bindings:BoneBinding[];
  chains:CurveChainEntry[];warnings:string[];
  meshHelpers:Array<{name:string;source:string}>;
}

/** Bishop transport and the signed end-normal rotation, in radians. */
function transportedSections(points:Vec3[],start:CurveChainFrame,end:CurveChainFrame) {
  const tangents=points.slice(1).map((p,i)=>unit(sub(p,points[i]))),normals:Vec3[]=[];
  let n=orthogonal(tangents[0],start.normal);
  tangents.forEach((t,i)=>{
    if(i){
      const v=cross(tangents[i-1],t),d=dot(tangents[i-1],t);
      if(d>-.999999)n=add(add(n,cross(v,n)),mul(cross(v,cross(v,n)),1/(1+d)));
      n=orthogonal(t,n);
    }
    normals.push(n);
  });
  const last=tangents.length-1,target=orthogonal(tangents[last],end.normal);
  const twist=Math.atan2(dot(tangents[last],cross(normals[last],target)),dot(normals[last],target));
  return {tangents,normals,twist};
}
/** Uniform material twist uses rest edge-centre distances (DER §5.1), as in
 * tie-pilot-hose-model.twistWeights; stretching does not redistribute roll. */
function twistWeights(lengths:number[]) {
  const distances=[0];for(let i=1;i<lengths.length;i++)distances[i]=distances[i-1]+(lengths[i-1]+lengths[i])/2;
  return distances.map(d=>d/Math.max(1e-9,distances[distances.length-1]));
}
function sectionFrames(points:Vec3[],start:CurveChainFrame,end:CurveChainFrame):CurveChainFrame[] {
  const {tangents,normals,twist}=transportedSections(points,start,end);
  const weights=twistWeights(points.slice(1).map((p,i)=>Math.hypot(...sub(p,points[i]))));
  return tangents.map((t,i)=>{
    const a=twist*weights[i];
    return curveChainFrame(points[i],t,add(mul(normals[i],Math.cos(a)),mul(cross(t,normals[i]),Math.sin(a))));
  });
}

export function createCurveChainScene(input:PhysicsProjectDocument,geometry:Geometry,bindings:BoneBinding[]):CurveChainScene {
  const document=normalizeDocument(input),names=new Map(bindings.map(b=>[b.uuid,b.name]));
  const bones=new Map(geometry.bones.map(b=>[b.name,b])),byName=new Map(bindings.map(b=>[b.name,b.uuid]));
  if(new Set(geometry.bones.map(b=>b.name.toLowerCase())).size!==geometry.bones.length)throw new Error('骨骼名称不能重复');
  if(geometry.bones.some(b=>/['\\\r\n]/.test(b.name)))throw new Error('曲线链查询骨骼名称不能包含引号、反斜杠或换行');
  const frames=boneFrames(geometry),bindPoses=curveChainBindPoses(geometry),warnings:string[]=[];
  const groups=Object.values(document.groups).filter(g=>g.curveChain.enabled).sort((a,b)=>a.groupUuid<b.groupUuid?-1:a.groupUuid>b.groupUuid?1:0);
  const targets=new Set(groups.flatMap(g=>g.curveChain.segmentGroupUuids));
  const physicsAncestor=(name:string|undefined):boolean=>{
    while(name){const id=byName.get(name)??'',g=document.groups[id];
      if(targets.has(id)||g&&(g.rigidBody.enabled||g.cloth.enabled||g.softBody.enabled))return true;
      name=bones.get(name)?.parent;
    }return false;
  };
  const chains:CurveChainEntry[]=groups.map(g=>{
    // Bindings are authoritative, including edits made by external callers.
    // Refresh summaries without ever running joint calibration at runtime.
    const calibrated=calibrateCurveChain({...g.curveChain,calibrationMode:'explicit'});
    const c=calibrated.config;c.calibrationMode=g.curveChain.calibrationMode;
    const label=names.get(g.groupUuid)??'曲线链';
    if(calibrated.warnings.length)warnings.push(`${label}：接口校准偏差较大，请检查参考姿态`);
    if(c.segmentGroupUuids.length<4||!c.references.length)throw new Error(`${label}：曲线链需要至少四段和 1–2 个参考姿态`);
    const getName=(id:string)=>{const name=names.get(id);if(!name||!bones.has(name))throw new Error(`${id}：曲线链骨骼不存在`);return name;};
    getName(g.groupUuid);
    const targetBones=c.segmentGroupUuids.map(getName),parents=targetBones.map(n=>bones.get(n)?.parent);
    const startParent=getName(c.startEndpoint.parentGroupUuid),endParent=getName(c.endEndpoint.parentGroupUuid);
    if(physicsAncestor(startParent)||physicsAncestor(endParent))throw new Error('曲线链接口仅支持普通动画骨骼，不能跟随物理骨骼或其后代');
    if(c.mode==='chain'&&parents.slice(1).some((p,i)=>p!==targetBones[i]))throw new Error('chain 模式必须是有序直接父子链');
    if(c.mode==='segments'&&parents.some(p=>p!==parents[0]))throw new Error('segments 模式必须是同级独立段');
    for(let i=0;i<targetBones.length;i++){
      if(i===0||c.mode==='segments')if(physicsAncestor(parents[i]))throw new Error('曲线链目标不能位于其他物理求解器控制的层级下');
      // A rigid/deformable descendant is also driven by the target's inherited transform.
      for(const other of Object.values(document.groups))if(other.rigidBody.enabled||other.cloth.enabled||other.softBody.enabled){
        let p=names.get(other.groupUuid);while(p){if(p===targetBones[i])throw new Error('曲线链目标与其他物理求解器层级重叠');p=bones.get(p)?.parent;}
      }
    }
    const scale=referenceScale(c),features=referenceFeatures(c,scale);
    // The reference lives in the calibrated socket frame. Using the original
    // segment frame here applies socket calibration twice to the whole curve.
    const localPoints=c.references.map(r=>r.points.map(p=>localPoint(r.calibration.startFrame,p)));
    const lengths=c.references.map(r=>r.points.slice(1).map((p,i)=>Math.hypot(...sub(p,r.points[i]))));
    // Geometry-to-section offsets belong to the *binding* shape, never to the
    // first animated reference. Otherwise recording a posed/bent chain would
    // restore its centers but incorrectly render every segment in bind rotation.
    let bindStart=composeFrame(poseFrame(bindPoses[startParent]),endpointFrame(c.startEndpoint));
    let bindEnd=composeFrame(poseFrame(bindPoses[endParent]),endpointFrame(c.endEndpoint));
    const recorded=c.references[0];
    if(recorded.segmentFrames.length){
      const first=poseFrame(bindPoses[targetBones[0]]),last=poseFrame(bindPoses[targetBones[targetBones.length-1]]);
      bindStart=composeFrame(first,relativeFrame(recorded.segmentFrames[0],recorded.startFrame));
      bindEnd=composeFrame(last,relativeFrame(recorded.segmentFrames[recorded.segmentFrames.length-1],recorded.endFrame));
    }
    const bindPoints=targetBones.map(name=>toWorld(frames.get(name),bones.get(name)?.pivot??[0,0,0]) as Vec3).concat([bindEnd.position]);
    const bindLengths=bindPoints.slice(1).map((p,i)=>Math.hypot(...sub(p,bindPoints[i])));
    if(bindLengths.some(l=>l<1e-6))throw new Error('曲线链绑定姿态的段 pivot 必须沿中心线有序分开，末端接口不能与末段 pivot 重合');
    const sections=sectionFrames(bindPoints,bindStart,bindEnd);
    const offsets=targetBones.map((name,i)=>{
      const q=frames.get(name).q;
      return [[1,0,0],[0,1,0],[0,0,1]].map(a=>localVector(sections[i],rotate(q,a)));
    });
    const correction=correctionMatrix(lengths[0],c.shapeRetention),last=targetBones.length;
    const twistPreferences=c.references.map((r,ri)=>{
      const start=curveChainFrame([0,0,0],[0,1,0],[1,0,0]),end=relativeFrame(r.calibration.startFrame,r.calibration.endFrame);
      const targets=[start.position,[0,c.startEndpoint.fixedLength,0] as Vec3,
        sub(end.position,mul(end.tangent,c.endEndpoint.fixedLength)),end.position];
      const deltas=[0,1,last-1,last].map((id,j)=>sub(targets[j],localPoints[ri][id]));
      const corrected=localPoints[ri].map((p,i)=>p.map((v,k)=>v+correction[i].reduce((s,w,j)=>s+w*deltas[j][k],0)) as Vec3);
      return transportedSections(corrected,start,end).twist*180/Math.PI;
    });
    const longAxes=offsets.map(cols=>cols.findIndex(col=>Math.abs(col[1])>.999999));
    const unaligned=targetBones.filter((_,i)=>longAxes[i]<0);
    if(unaligned.length){
      const segments=unaligned.length>2?`${unaligned[0]} 等 ${unaligned.length} 段`:unaligned.join('、');
      warnings.push(`${label}：${segments} 无法伸缩，请将段方向对齐骨骼局部轴`);
    }
    return {groupUuid:g.groupUuid,config:c,bones:targetBones,parents,startParent,endParent,scale,features,localPoints,lengths,bindLengths,offsets,longAxes,driver:0,
      meshBones:targetBones.map(()=>[]),twistPreferences};
  });
  const drivers=new Map<string,number>();
  chains.forEach((chain,i)=>{
    const key=chain.config.driveGroup;
    if(key&&!drivers.has(key))drivers.set(key,i);
    chain.driver=key?drivers.get(key)!:i;
    const driver=chains[chain.driver];
    if(chain.driver===i)warnings.push(...curveChainAdvice(chain.config).map(w=>`${names.get(chain.groupUuid)}：${w}`));
    if(driver.config.references.length!==chain.config.references.length||
      driver.config.references.some((r,j)=>Math.abs(r.recordedTime-chain.config.references[j].recordedTime)>1e-6))
      throw new Error(`driveGroup ${key} 的参考数量/录制时间必须按相同姿态顺序对齐`);
  });
  const generated=clone(geometry),meshHelpers:CurveChainScene['meshHelpers']=[];
  const used=new Set(generated.bones.map(b=>b.name.toLowerCase()));
  for(const chain of chains)if(chain.config.mode==='chain')chain.bones.forEach((name,i)=>{
    if(chain.longAxes[i]<0)return;
    const bone=generated.bones.find(b=>b.name===name)!;
    // Reuse original mesh-only children when available (the pilot pack uses
    // this layout already). Never scale the joint itself or the next segment.
    chain.meshBones[i]=generated.bones.filter(child=>child.parent===name&&child.cubes?.length&&
      !generated.bones.some(b=>b.parent===child.name)&&
      (child.rotation??[0,0,0]).every(v=>v===0)&&
      JSON.stringify(child.pivot??[0,0,0])===JSON.stringify(bone.pivot??[0,0,0])).map(b=>b.name);
    if(!bone.cubes?.length)return;
    let helper=name+'_physics_mesh',suffix=1;
    while(used.has(helper.toLowerCase()))helper=name+'_physics_mesh'+suffix++;
    used.add(helper.toLowerCase());
    generated.bones.push({name:helper,parent:name,pivot:clone(bone.pivot??[0,0,0]),cubes:bone.cubes,
      ...(bone.material?{material:bone.material}:{}),...(bone.inflate?{inflate:bone.inflate}:{}),
      ...(bone.mirror!==undefined?{mirror:bone.mirror}:{})});
    bone.cubes=[];
    meshHelpers.push({name:helper,source:name});chain.meshBones[i].push(helper);
  });
  return {document,sourceGeometry:geometry,geometry:generated,bindings,chains,warnings,meshHelpers};
}

// Dense authoring-time inverse of I + k D'D. Only its boundary-to-free response
// is emitted, so runtime correction is O(N), not an iterative temporal filter.
function bendingMatrix(lengths:number[]):number[][] {
  const count=lengths.length+1;
  const m=Array.from({length:count},()=>Array<number>(count).fill(0));
  for(let i=1;i<count-1;i++){
    const row=[1/lengths[i-1],-1/lengths[i-1]-1/lengths[i],1/lengths[i]];
    for(let a=0;a<3;a++)for(let b=0;b<3;b++)m[i-1+a][i-1+b]+=row[a]*row[b];
  }
  return m;
}
function correctionMatrix(lengths:number[],retention:number):number[][] {
  const count=lengths.length+1,fixed=[0,1,count-2,count-1],free=Array.from({length:count-4},(_,i)=>i+2);
  const m=bendingMatrix(lengths).map((row,i)=>row.map((v,j)=>4*retention*v+Number(i===j)));
  const a=free.map(i=>[...free.map(j=>m[i][j]),...fixed.map(j=>-m[i][j])]);
  for(let i=0;i<free.length;i++){
    const d=a[i][i];a[i]=a[i].map(v=>v/d);
    for(let j=0;j<free.length;j++)if(i!==j){const v=a[j][i];a[j]=a[j].map((n,k)=>n-v*a[i][k]);}
  }
  return Array.from({length:count},(_,i)=>fixed.includes(i)?fixed.map(j=>+(i===j)):a[i-2].slice(free.length));
}

/** Original shapeBending: banded LDL factorization is author-time work;
 * runtime performs two O(N) substitutions around the preferred curve. */
function shapeProximal(chain:CurveChainEntry,b:string,free:number[]) {
  const K=bendingMatrix(chain.lengths[0]),L=free.map(()=>free.map(()=>0)),D:number[]=[];
  for(let i=0;i<free.length;i++){
    L[i][i]=1;
    for(let j=Math.max(0,i-2);j<i;j++)L[i][j]=
      (1.5*chain.config.shapeRetention*K[free[i]][free[j]]-D.slice(0,j).reduce((s,d,k)=>s+L[i][k]*L[j][k]*d,0))/D[j];
    D[i]=1+1.5*chain.config.shapeRetention*K[free[i]][free[i]]-D.reduce((s,d,k)=>s+L[i][k]*L[i][k]*d,0);
  }
  return [
    free.map((id,i)=>setVec(`t.cshape${i}_`,axes.map(a=>`${b}p${id}_${a}-${b}preferred${id}_${a}`+
      free.slice(Math.max(0,i-2),i).map((_,j)=>{const k=Math.max(0,i-2)+j;return `-(${num(L[i][k])})*t.cshape${k}_${a}`;}).join('')))),
    [...free].reverse().map(id=>{
      const i=id-2;
      return setVec(`t.cshape${i}_`,axes.map(a=>`t.cshape${i}_${a}/${num(D[i])}`+
        free.slice(i+1,i+3).map((_,j)=>`-(${num(L[i+j+1][i])})*t.cshape${i+j+1}_${a}`).join('')));
    }),
    free.map((id,i)=>setVec(`${b}p${id}_`,axes.map(a=>`${b}preferred${id}_${a}+t.cshape${i}_${a}`)))
  ];
}

const num=(n:number)=>String(Math.abs(n)<1e-14?0:Number(n.toPrecision(14)));
const flatten=(nodes:any):any[]=>[nodes].flat(Infinity);
const setVec=(p:string,v:(number|string)[])=>axes.map((a,i)=>A(p+a,v[i]));
const copyVec=(p:string,q:string)=>setVec(p,axes.map(a=>q+a));
const diff=(p:string,a:string,b:string)=>setVec(p,axes.map(k=>`${a}${k}-${b}${k}`));
const norm=(p:string)=>`math.sqrt(${dotExpr(p,p)})`;
const unitExpr=(p:string)=>[A('t.ccnorm',`math.max(${norm(p)},0.000000000001)`),setVec(p,axes.map(a=>`${p}${a}/t.ccnorm`))];
const mget=(p:string,row:number,col:number)=>`${p}m${row}${col}`;
const transform=(out:string,m:string,v:string,transpose=false)=>setVec(out,axes.map((_,i)=>
  axes.map((a,j)=>`${mget(m,transpose?j:i,transpose?i:j)}*${v}${a}`).join('+')));
function frameNodes(name:string,p:string) {
  const changed=['t','r','s'].flatMap(channel=>axes.map(a=>
    `t.cb.${channel}.${a}!=${p}${channel==='t'?'p':channel}${a}`)).join('||');
  return [A('t.cb',`q.bone_orientation_trs('${name.toLowerCase()}')`),
    If(`!v.ccframeReady||${changed}`,[
    A('v.ccinputChanged',1),setVec(p+'r',axes.map(a=>`t.cb.r.${a}`)),
    setVec(p+'p',axes.map(a=>`t.cb.t.${a}`)),setVec(p+'s',axes.map(a=>`t.cb.s.${a}`)),
    A('t.ca','math.cos(t.cb.r.x)'),A('t.sa','-math.sin(t.cb.r.x)'),
    A('t.cc','math.cos(t.cb.r.z)'),A('t.sc','-math.sin(t.cb.r.z)'),
    A('t.sb','math.sin(t.cb.r.y)'),A('t.cy','math.cos(t.cb.r.y)'),
    [['t.cc*t.cy','t.cc*t.sb*t.sa-t.sc*t.ca','t.cc*t.sb*t.ca+t.sc*t.sa'],
      ['t.sc*t.cy','t.sc*t.sb*t.sa+t.cc*t.ca','t.sc*t.sb*t.ca-t.cc*t.sa'],
      ['-t.sb','t.cy*t.sa','t.cy*t.ca']].map((r,i)=>r.map((v,j)=>A(mget(p,i,j),v)))])];
}
function endpointNodes(e:CurveChainEndpoint,parent:string,p:string) {
  const frame=endpointFrame(e);
  return [setVec('t.ep',e.position.map((v,i)=>`${num(v)}*${parent}s${axes[i]}`)),transform(p+'p',parent,'t.ep'),
    setVec(p+'p',axes.map(a=>`${p}p${a}+${parent}p${a}`)),
    basis(frame).map((axis,j)=>[setVec('t.ea',axis.map(num)),transform('t.eo',parent,'t.ea'),
      axes.map((a,i)=>A(mget(p,i,j),'t.eo'+a))])];
}
function orthogonalNodes(out:string,t:string,n:string):any[] {
  return [A('t.cdot',dotExpr(t,n)),setVec(out,axes.map(a=>`${n}${a}-${t}${a}*t.cdot`)),
    If(`${dotExpr(out,out)}<0.000000000001`,[
      setVec('t.fallback',[`math.abs(${t}x)<0.8?1:0`,0,`math.abs(${t}x)<0.8?0:1`]),crossExpr(out,t,'t.fallback')]),
    unitExpr(out)];
}

// Solve at a recorded span, keeping the real distance in the cache key. A
// coincident pair uses the nearest reference direction and zero output length.
function adaptiveSpan(chain:CurveChainEntry,b:string) {
  const spans=chain.features.map(f=>Math.hypot(...f.slice(0,3))*chain.scale);
  const low=Math.min(...spans),high=Math.max(...spans),distance=chain.config.extensionDistance;
  const fallback=chain.features[spans.indexOf(low)].slice(0,3);
  const target=distance>0&&high>low
    ?`math.lerp(${num(low)},${num(high)},math.clamp(t.cdistance/${num(distance)},0,1))`
    :`math.clamp(t.cdistance,${num(low)},${num(high)})`;
  return [
    setVec('t.craw',axes.map((_,j)=>`${b}f${j}*${num(chain.scale)}`)),
    A('t.cdistance',norm('t.craw')),A('t.ctarget',target),
    // Closed reference curves have no useful longitudinal axis.
    If('t.ctarget<0.000001',A('t.ctarget','t.cdistance')),
    A(b+'ratio','t.ctarget>0?t.cdistance/t.ctarget:1'),
    axes.map((a,j)=>A(b+'f'+j,`t.cdistance>0?t.craw${a}/t.cdistance*t.ctarget/${num(chain.scale)}:${num(fallback[j])}`))
  ];
}

// Extend along the chord between the two stubs. The stubs keep their tangent
// directions and the transverse deflection never grows with the extension.
function extendCurve(b:string,point:(i:number)=>string,N:number) {
  return If(`${b}ratio>1`,[
    diff('t.caxis',point(N-1),point(1)),unitExpr('t.caxis'),
    Array.from({length:N-3},(_,k)=>{
      const p=point(k+2);
      return [diff('t.crel',p,point(1)),A('t.cproj',dotExpr('t.crel','t.caxis')),
        setVec(p,axes.map(a=>`${p}${a}+(${b}ratio-1)*(${point(1)}${a}+t.caxis${a}*t.cproj)`))];
    }),
    [1,N-1,N].map(i=>setVec(point(i),axes.map(a=>`${point(i)}${a}*${b}ratio`)))
  ]);
}

function chainKernel(chain:CurveChainEntry,index:number) {
  const c=chain.config,b=`v.cc${index}_`,d=`v.cc${chain.driver}_`,N=chain.bones.length,point=(i:number)=>`${b}p${i}_`;
  const nodes:any[]=[];
  const adaptive=c.lengthMode==='adaptive';
  if(adaptive)nodes.push(adaptiveSpan(chain,b));
  const features=chain.features,degenerate=duplicateFeatures(features);
  if(chain.driver===index){
    if(features.length===1||degenerate)nodes.push(A(b+'weight',0));
    else{
      for(let r=0;r<2;r++)nodes.push(A(b+'distance'+r,features[r].map((v,j)=>`(${b}f${j}-(${num(v)}))*(${b}f${j}-(${num(v)}))`).join('+')));
      nodes.push(A(b+'weight',`${b}distance0/math.max(${b}distance0+${b}distance1,0.000000000001)`));
    }
  }else nodes.push(A(b+'weight',d+'weight'));
  // Relative features, not clocks, control reuse. Very small changes are not
  // swallowed by a visual-motion threshold. Weight is part of follower keys.
  const changed=Array.from({length:12},(_,j)=>`(${b}f${j}-${b}old${j})*(${b}f${j}-${b}old${j})`).join('+');
  nodes.push(A(b+'hit',`${b}ready&&(${changed})<0.00000000000000000001&&${b}weight==${b}oldweight`+
    (adaptive?`&&${b}ratio==${b}oldratio`:'')));
  const solve:any[]=[A(b+'solves',`${b}solves+1`),A(b+'ready',1),A(b+'oldweight',b+'weight'),
    Array.from({length:12},(_,j)=>A(b+'old'+j,b+'f'+j)),A(b+'flip',0)];
  const blend=(a:number,bv:number)=>`math.lerp(${num(a)},${num(bv)},${b}weight)`;
  for(let i=0;i<=N;i++)solve.push(setVec(point(i),axes.map((_,j)=>blend(chain.localPoints[0][i][j],(chain.localPoints[1]??chain.localPoints[0])[i][j]))));
  for(let i=0;i<N;i++)solve.push(A(b+'len'+i,blend(chain.lengths[0][i],(chain.lengths[1]??chain.lengths[0])[i])));
  const fixed=[0,1,N-1,N],targets=[['0','0','0'],['0',num(c.startEndpoint.fixedLength),'0'],
    axes.map((_,j)=>`${b}f${j}*${num(chain.scale)}-${b}f${6+j}*${num(c.endEndpoint.fixedLength)}`),
    axes.map((_,j)=>`${b}f${j}*${num(chain.scale)}`)];
  fixed.forEach((id,k)=>solve.push(setVec(`${b}delta${k}_`,axes.map((a,j)=>`(${targets[k][j]})-${point(id)}${a}`))));
  const correction=correctionMatrix(chain.lengths[0],c.shapeRetention);
  for(let i=0;i<=N;i++)solve.push(setVec(point(i),axes.map(a=>`${point(i)}${a}+(${correction[i].map((v,k)=>`${num(v)}*${b}delta${k}_${a}`).join('+')})`)));
  // Assign boundaries exactly after the correction, including zero-retention.
  fixed.forEach((id,k)=>solve.push(setVec(point(id),targets[k])));
  const movable=(i:number)=>fixed.includes(i)?0:1;
  // Work inside the user's limits, as the original's stretch/angle margins do.
  // This permits a finite convergence tolerance without relaxing a limit.
  const margin=Math.min(.01,(c.maxStretch-c.minStretch)/4);
  const lo=c.minStretch+margin,hi=c.maxStretch-margin;
  // The fixed socket stub may be much shorter than the flexible segments.
  // It never receives a correction and must not shrink every solver step.
  const movableLength=Math.min(...chain.bindLengths.slice(1,-1));
  // Converge well inside the reserved length margin. The user's outer
  // interval is unchanged and independently measured on the final output.
  const lengthTolerance=margin?movableLength*margin*.1:1e-8;
  // Original hose fitLengths(safety): solve contiguous violated edges as a
  // tridiagonal system. Local edge-by-edge projection propagates a pull only
  // one joint per pass and is both slower and less accurate for long hoses.
  const edges=Array.from({length:N-2},(_,i)=>i+1),free=Array.from({length:N-3},(_,i)=>i+2);
  if(adaptive)solve.push(A(b+'oldratio',b+'ratio'),
    // A turn away from the sockets can make the inner chord longer even
    // at a constant overall span. Distribute that pull over the free edges.
    diff('t.cinner',point(N-1),point(1)),
    A('t.cgrow',`math.max(1,${norm('t.cinner')}/(${edges.map(i=>b+'len'+i).join('+')}))`),
    edges.map(i=>A(b+'len'+i,`${b}len${i}*t.cgrow`)));
  const fitLengths=(safety:boolean)=>{
  const lengths:any[]=[A('t.clengthChanged',0)];
  for(const i of edges)lengths.push(
    diff(`t.cu${i}_`,point(i+1),point(i)),A('t.cl2',dotExpr(`t.cu${i}_`,`t.cu${i}_`)),
    A(`t.cactive${i}`,0),A(`t.crhs${i}`,0),
    If(safety?`t.cl2<(${b}len${i}*${num(lo)})*(${b}len${i}*${num(lo)})||t.cl2>(${b}len${i}*${num(hi)})*(${b}len${i}*${num(hi)})`:'1',[
      A('t.clengthChanged',1),A(`t.cactive${i}`,1),A('t.cl','math.sqrt(t.cl2)'),
      If('t.cl<0.000000001',[setVec(`t.cu${i}_`,[0,1e-9,0]),A('t.cl',1e-9)]),
      A(`t.crhs${i}`,safety?`t.cl-math.clamp(t.cl,${b}len${i}*${num(lo)},${b}len${i}*${num(hi)})`:`t.cl-${b}len${i}-0.0054*${b}multiplier${i}`),
      safety?If(`math.abs(t.crhs${i})>${num(lengthTolerance)}`,A(b+'correct',1)):[],
      setVec(`t.cu${i}_`,axes.map(a=>`t.cu${i}_${a}/t.cl`))
    ]));
  const maxMove=num(movableLength*.625);
  lengths.push(If('t.clengthChanged',[
    edges.slice(0,-1).map(i=>A(`t.ccoupling${i}`,`t.cactive${i}&&t.cactive${i+1}?-(${dotExpr(`t.cu${i}_`,`t.cu${i+1}_`)}):0`)),
    edges.map(i=>[
      A('t.cdiag',`(t.cactive${i}?${movable(i)+movable(i+1)}+${safety?'0.000001':'0.0054'}:1)${i>1?`-t.ccoupling${i-1}*t.cg${i-1}`:''}`),
      i<N-2?A(`t.cg${i}`,`t.ccoupling${i}/t.cdiag`):[],
      A(`t.crhs${i}`,`(t.crhs${i}${i>1?`-t.ccoupling${i-1}*t.crhs${i-1}`:''})/t.cdiag`)
    ]),
    edges.slice(0,-1).reverse().map(i=>A(`t.crhs${i}`,`t.crhs${i}-t.cg${i}*t.crhs${i+1}`)),
    A('t.cmaxMove',0),
    free.map(i=>[setVec(`t.cm${i}_`,axes.map(a=>`t.cu${i}_${a}*t.crhs${i}-t.cu${i-1}_${a}*t.crhs${i-1}`)),
      A('t.cmaxMove',`math.max(t.cmaxMove,${dotExpr(`t.cm${i}_`,`t.cm${i}_`)})`)]),
    A('t.crelax',`t.cmaxMove>${maxMove}*${maxMove}?${maxMove}/math.sqrt(t.cmaxMove):1`),
    safety?[]:edges.map(i=>A(b+'multiplier'+i,`${b}multiplier${i}+t.crhs${i}*t.crelax`)),
    free.map(i=>setVec(point(i),axes.map(a=>`${point(i)}${a}+t.cm${i}_${a}*t.crelax`)))
  ]));
  return lengths;
  };
  const bends:any[]=[];
  const bendLimit=c.maxBendAngle-Math.min(.25,c.maxBendAngle*.01);
  const cosine=num(Math.cos(bendLimit*Math.PI/180));
  const bendTolerance=num(Math.min(.0001,(Number(cosine)-Math.cos(c.maxBendAngle*Math.PI/180))*.1));
  for(let i=1;i<N;i++){
    const ids=[i-1,i,i+1],w=ids.map(movable);
    bends.push(diff('t.cu',point(i),point(i-1)),diff('t.cv',point(i+1),point(i)),
      // The original hose skips normalization for an obtuse limit when the
      // raw dot product is nonnegative. Acute limits still take the full test.
      If(bendLimit>=90?`${dotExpr('t.cu','t.cv')}<0`:'1',[
      A('t.cul',`math.max(${norm('t.cu')},0.000000001)`),A('t.cvl',`math.max(${norm('t.cv')},0.000000001)`),
      setVec('t.cu',axes.map(a=>`t.cu${a}/t.cul`)),setVec('t.cv',axes.map(a=>`t.cv${a}/t.cvl`)),
      A('t.cos',`math.clamp(${dotExpr('t.cu','t.cv')},-1,1)`),
      If(`t.cos<${cosine}`,[
        If(`t.cos<${cosine}-${bendTolerance}`,A(b+'correct',1)),
        setVec('t.ga',axes.map(a=>`-(t.cv${a}-t.cu${a}*t.cos)/t.cul`)),
        setVec('t.gc',axes.map(a=>`(t.cu${a}-t.cv${a}*t.cos)/t.cvl`)),
        setVec('t.gb',axes.map(a=>`-t.ga${a}-t.gc${a}`)),
        A('t.den',`${w[0]}*(${dotExpr('t.ga','t.ga')})+${w[1]}*(${dotExpr('t.gb','t.gb')})+${w[2]}*(${dotExpr('t.gc','t.gc')})`),
        If('t.den>0.000000000001',[
          A('t.lambda',`math.min((${cosine}-t.cos)/t.den,${num(movableLength*.25)}/math.sqrt(t.den))`),
          ids.map((id,k)=>w[k]?setVec(point(id),axes.map(a=>`${point(id)}${a}+t.g${['a','b','c'][k]}${a}*t.lambda`)):[])
        ],[A(b+'flip',1),w[1]?A(point(i)+'x',`${point(i)}x+0.000001`):[]])
      ])]));
  }
  const iterations={low:24,medium:64,high:160}[c.quality];
  // Same convergence gate as tie-pilot-hose-runtime.solveShape. A complete
  // pass without corrections proves all constraints were checked together.
  solve.push(free.map(i=>copyVec(`${b}preferred${i}_`,point(i))),edges.map(i=>A(b+'multiplier'+i,0)),
    A(b+'correct',1),A(b+'iterations',0),
    Loop(Math.ceil(iterations/8),[If(`${b}iterations<4||${b}correct`,Loop(8,[If(`${b}iterations<4||${b}correct`,[
      A(b+'correct',0),
      If(`${b}iterations<4`,[shapeProximal(chain,b,free),fitLengths(false)]),
      fitLengths(true),bends,A(b+'iterations',b+'iterations+1')
    ])]))]));
  // Stretch limits apply in reference units, before intentional extension.
  solve.push(A(b+'lengthResidual',0),A(b+'bendResidual',0));
  for(let i=0;i<N;i++){
    solve.push(diff(`${b}t${i}_`,point(i+1),point(i)),A(b+'actual'+i,norm(`${b}t${i}_`)),
      A(b+'lengthResidual',`math.max(${b}lengthResidual,math.max(${b}len${i}*${num(c.minStretch)}-${b}actual${i},${b}actual${i}-${b}len${i}*${num(c.maxStretch)}))`));
  }
  solve.push(diff('t.cspan',point(N-1),point(1)),
    A(b+'unreachable',[
      `math.sqrt(${[0,1,2].map(j=>`${b}f${j}*${b}f${j}`).join('+')})*${num(chain.scale)}>(${Array.from({length:N},(_,i)=>b+'len'+i).join('+')})*${num(c.maxStretch)}+0.000001`,
      `${norm('t.cspan')}>(${Array.from({length:N-2},(_,i)=>b+'len'+(i+1)).join('+')})*${num(c.maxStretch)}+0.000001`,
      ...[0,N-1].flatMap(i=>[`${b}actual${i}<${b}len${i}*${num(c.minStretch)}-0.000001`,`${b}actual${i}>${b}len${i}*${num(c.maxStretch)}+0.000001`])
    ].join('||')));
  solve.push(A(b+'endpointResidual',0));
  fixed.forEach((id,k)=>solve.push(setVec('t.cerror',axes.map((a,j)=>`${point(id)}${a}-(${targets[k][j]})`)),
    A(b+'endpointResidual',`math.max(${b}endpointResidual,${norm('t.cerror')})`)));
  if(adaptive)solve.push(extendCurve(b,point,N),If(`${b}ratio>1`,Array.from({length:N},(_,i)=>[
    diff(`${b}t${i}_`,point(i+1),point(i)),A(b+'actual'+i,norm(`${b}t${i}_`))])));
  for(let i=0;i<N;i++){
    solve.push(A('t.ccnorm',`math.max(${b}actual${i},0.000000000001)`),
      setVec(`${b}t${i}_`,axes.map(a=>`${b}t${i}_${a}/t.ccnorm`)));
    if(i)solve.push(If(`${dotExpr(`${b}t${i-1}_`,`${b}t${i}_`)}<${num(Math.cos(c.maxBendAngle*Math.PI/180))}`,[
      A('t.cangle',`math.acos(math.clamp(${dotExpr(`${b}t${i-1}_`,`${b}t${i}_`)},-1,1))`),
      A(b+'bendResidual',`math.max(${b}bendResidual,t.cangle-${num(c.maxBendAngle)})`),
      If('t.cangle>179.9',A(b+'flip',1))]));
  }
  // Contract only after normalizing the directions, including at zero span.
  if(adaptive)solve.push(If(`${b}ratio<1`,Array.from({length:N},(_,i)=>[
    A(b+'actual'+i,`${b}actual${i}*${b}ratio`),
    setVec(point(i+1),axes.map(a=>`${point(i+1)}${a}*${b}ratio`))])));
  // Parallel transport in the start frame, with deterministic antiparallel branch.
  solve.push(setVec('t.cn',[1,0,0]),orthogonalNodes(`${b}n0_`,`${b}t0_`,'t.cn'));
  for(let i=1;i<N;i++){
    const prev=`${b}t${i-1}_`,t=`${b}t${i}_`,normal=`${b}n${i}_`,old=`${b}n${i-1}_`;
    solve.push(A('t.ccos',dotExpr(prev,t)),
      If('t.ccos> -0.999999',[
        A('t.ctransport',`(${dotExpr(old,t)})/(1+t.ccos)`),
        setVec(normal,axes.map(a=>`${old}${a}-t.ctransport*(${prev}${a}+${t}${a})`)),unitExpr(normal)
      ],[A(b+'flip',1),orthogonalNodes(normal,t,old)]));
  }
  solve.push(setVec('t.cend',[3,4,5].map(j=>b+'f'+j)),orthogonalNodes('t.cend',`${b}t${N-1}_`,'t.cend'),
    crossExpr('t.ctwist',`${b}n${N-1}_`,'t.cend'),
    A('t.croll',`math.atan2(${dotExpr(`${b}t${N-1}_`,'t.ctwist')},${dotExpr(`${b}n${N-1}_`,'t.cend')})`),
    A('t.cpreference',blend(chain.twistPreferences[0],chain.twistPreferences[1]??chain.twistPreferences[0])),
    A(b+'twist','t.croll-360*math.floor((t.croll-t.cpreference+180)/360)'),
    If(`math.abs(${b}twist-t.cpreference)>179.9`,A(b+'flip',1)));
  const rollWeights=twistWeights(chain.bindLengths);
  for(let i=0;i<N;i++){
    const t=`${b}t${i}_`,n=`${b}n${i}_`;
    solve.push(A('t.cangle',`${b}twist*${num(rollWeights[i])}`),A('t.ccos','math.cos(t.cangle)'),A('t.csin','math.sin(t.cangle)'),
      crossExpr('t.ctn',t,n),setVec(n,axes.map(a=>`${n}${a}*t.ccos+t.ctn${a}*t.csin`)),
      crossExpr(`${b}z${i}_`,n,t));
  }
  solve.push(A(b+'sectionResidual',`math.max(math.acos(math.clamp(${b}n0_x,-1,1)),math.acos(math.clamp(${dotExpr(`${b}n${N-1}_`,'t.cend')},-1,1)))`),
    If(`${b}f7< -0.999999`,A(b+'flip',1)));
  nodes.push(If('!'+b+'hit',solve));
  return nodes;
}

/** AST is split into bounded carriers; cross-carrier values are always v.*.
 * Bone channel reads are pure variable reads and can occur in any order. */
export function compileCurveChainScene(scene:CurveChainScene,id:string,reservedNames:string[]=[],variablePrefix='') {
  const nodes:any[]=[],channels:Record<string,any>={},bones=new Map(scene.geometry.bones.map(b=>[b.name,b]));
  const queryNames=[...new Set(scene.chains.flatMap(c=>[c.startParent,c.endParent,...c.parents.filter((p):p is string=>!!p&&!c.bones.includes(p))]))];
  const query=new Map(queryNames.map((n,i)=>[n,`v.ccquery${i}_`]));
  const capture=[A('v.ccinputChanged',0),queryNames.map(name=>frameNodes(name,query.get(name)!))];
  scene.chains.forEach((chain,i)=>{
    const b=`v.cc${i}_`,c=chain.config;
    nodes.push(endpointNodes(c.startEndpoint,query.get(chain.startParent)!,b+'start'),
      endpointNodes(c.endEndpoint,query.get(chain.endParent)!,b+'end'),
      diff('t.cdiff',b+'endp',b+'startp'),transform('t.crel',b+'start','t.cdiff',true),
      axes.map((a,j)=>A(b+'f'+j,`t.crel${a}/${num(chain.scale)}`)));
    for(let k=0;k<3;k++)nodes.push(setVec('t.caxis',axes.map((_,j)=>mget(b+'end',j,k))),transform('t.crel',b+'start','t.caxis',true),
      axes.map((a,j)=>A(b+'f'+(3+k*3+j),'t.crel'+a)));
    nodes.push(A(b+'scaleError',[chain.startParent,chain.endParent,...chain.parents.filter((p):p is string=>!!p&&query.has(p))]
      .flatMap(p=>axes.map(a=>`math.abs(${query.get(p)}s${a}-1)>0.00001`)).join('||')));
  });
  scene.chains.forEach((chain,i)=>nodes.push(chainKernel(chain,i)));
  scene.chains.forEach((chain,index)=>{
    const b=`v.cc${index}_`,N=chain.bones.length;
    for(let i=0;i<N;i++){
      const out=`${b}out${i}_`,world=`${b}world${i}_`,bone=bones.get(chain.bones[i])!;
      nodes.push(transform(world+'p',b+'start',`${b}p${i}_`),setVec(world+'p',axes.map(a=>`${world}p${a}+${b}startp${a}`)));
      for(let col=0;col<3;col++){
        nodes.push(setVec('t.clocal',axes.map(a=>[`${b}n${i}_`,`${b}t${i}_`,`${b}z${i}_`].map((v,j)=>`${v}${a}*${num(chain.offsets[i][col][j])}`).join('+'))),
          transform('t.cworld',b+'start','t.clocal'),axes.map((a,j)=>A(mget(world,j,col),'t.cworld'+a)));
      }
      const parentName=chain.parents[i],parentIndex=parentName?chain.bones.indexOf(parentName):-1;
      const parent=parentIndex>=0?`${b}world${parentIndex}_`:parentName?query.get(parentName):undefined;
      if(parent){
        nodes.push(diff('t.cdiff',world+'p',parent+'p'),transform(out+'p',parent,'t.cdiff',true));
        // External scale is reported; still make the best attainable local TRS.
        if(parentIndex<0)nodes.push(setVec(out+'p',axes.map(a=>`${out}p${a}/math.max(math.abs(${parent}s${a}),0.000001)`)));
        const pivot=bones.get(parentName!)?.pivot??[0,0,0];
        nodes.push(setVec(out+'p',axes.map((a,j)=>`${out}p${a}-(${num((bone.pivot??[0,0,0])[j]-pivot[j])})`)));
        for(let col=0;col<3;col++)nodes.push(setVec('t.caxis',axes.map((_,j)=>mget(world,j,col))),
          transform('t.clocal',parent,'t.caxis',true),axes.map((a,j)=>A(mget(out,j,col),'t.clocal'+a)));
      }else nodes.push(setVec(out+'p',axes.map((a,j)=>`${world}p${a}-(${num((bone.pivot??[0,0,0])[j])})`)),
        axes.map((_,r)=>axes.map((_,col)=>A(mget(out,r,col),mget(world,r,col)))));
      nodes.push(A(out+'ry',`math.asin(math.clamp(-${mget(out,2,0)},-1,1))`),
        If(`math.abs(${mget(out,2,0)})<0.9999999`,[
          A(out+'rx',`-math.atan2(${mget(out,2,1)},${mget(out,2,2)})`),
          A(out+'rz',`-math.atan2(${mget(out,1,0)},${mget(out,0,0)})`)
        ],[A(out+'rx',0),A(out+'rz',`-math.atan2(-${mget(out,0,1)},${mget(out,1,1)})`)]),
        setVec(out+'r',axes.map((a,j)=>`${out}r${a}-(${num((bone.rotation??[0,0,0])[j])})`)));
      // A serial chain never receives non-uniform scale. Flat pieces may scale
      // only on their longitudinal local axis if that axis is unambiguous.
      const longAxis=chain.longAxes[i];
      const scales=axes.map((_,j)=>chain.config.mode==='segments'&&longAxis===j
        ?`${b}actual${i}/${num(chain.bindLengths[i])}`:1);
      channels[bone.name]={position:axes.map(a=>out+'p'+a),rotation:axes.map(a=>out+'r'+a),scale:scales};
      for(const mesh of chain.meshBones[i])channels[mesh]={position:[0,0,0],rotation:[0,0,0],scale:axes.map((_,j)=>
        longAxis===j?`${b}actual${i}/${num(chain.bindLengths[i])}`:1)};
    }
  });
  // Cache the complete material/bone output, not just the centerline. Compare
  // every sampled TRS component exactly; even tiny edits invalidate the gate.
  const flat=specializeNodes(flatten([capture,If('v.ccinputChanged',[
    nodes,A('v.ccframeReady',1)
  ],scene.chains.map((_,i)=>A(`v.cc${i}_hit`,1)))])),written=new Set<string>();
  const visit=(ns:any[])=>ns.forEach(n=>{if(n.kind==='set'&&n.name.startsWith('v.'))written.add(n.name);
    else if(n.kind==='if'){visit(n.yes);visit(n.no);}else if(n.kind==='loop')visit(n.body);});
  visit(flat);
  const namespace=minifier({frequencyText:emit(flat),reservedNames,externalNames:[],variablePrefix});
  const compact=expressionCompactor();
  const source=(ns:any[],target='molang')=>target==='molang'?namespace(emit(ns,'molang',{expression:compact})):emit(ns,target);
  const chunks=splitStatements(flat,source,{limit:63000,target:60000,prefix:'curve'});
  chunks.forEach(visit);
  const initial=[...written].map(name=>A(name,0));
  const initializeChunks=splitStatements(initial,source,{limit:63000,target:60000,prefix:'curveinit'});
  const computeAnimations:Record<string,any>={},computeOrder:string[]=[],definitions=new Map<string,string>(),texts=new Map<any,string>();
  const frameSources=chunks.map((chunk:any[],i:number)=>{
    if(!texts.has(chunk))texts.set(chunk,source(chunk)+'return 0;');
    const text=texts.get(chunk)!;
    let name=definitions.get(text);
    if(!name){name=`animation.simple_physics.${id}.curve.${definitions.size}`;definitions.set(text,name);
      computeAnimations[name]={loop:true,animation_length:1,anim_time_update:text};}
    computeOrder.push(name);return text;
  });
  const animation=(target='molang')=>({loop:true,override_previous_animation:true,bones:Object.fromEntries(Object.entries(channels).map(([name,c])=>
    [name,Object.fromEntries(Object.entries(c).map(([channel,v])=>[channel,(v as any[]).map(value=>typeof value==='string'&&target==='molang'?namespace(value):value)]))]))});
  return {initialize:initializeChunks.flat(),initializeSources:initializeChunks.map((n:any[])=>source(n)),frameChunks:chunks,
    frameSources,preAnimationSources:[],computeAnimations,computeOrder,animation,rawChannels:channels,names:namespace.roots,source};
}

export function simulateCurveChainScene(scene:CurveChainScene,poses:Record<string,any>,program=compileCurveChainScene(scene,'preview')) {
  const compile=executor({indexed:true}),byName=new Map<string,any>();
  const setPoses=(next:Record<string,any>)=>{byName.clear();for(const [name,pose]of Object.entries(next))byName.set(name.toLowerCase(),pose);};
  setPoses(poses);
  const scope={v:{} as Record<string,any>,t:{},q:{life_time:0,delta_time:0,bone_orientation_trs:(name:string)=>byName.get(name)},c:{},math:testMath};
  const init=compile(program.initialize),runners=new Map<any,any>();
  const steps=program.frameChunks.map((ns:any[])=>{
    if(!runners.has(ns))runners.set(ns,compile(ns));
    return runners.get(ns);
  });
  const channels=Object.entries(program.rawChannels).map(([bone,c]:[string,any])=>({bone,
    channels:Object.fromEntries(Object.entries(c).map(([key,values])=>[key,(values as any[]).map(v=>compile([A('v.ccread',v)]))]))}));
  compile.prepare(scope);
  const step=(dt=0)=>{scope.q.delta_time=dt;scope.q.life_time+=dt;for(const run of steps){compile.resetTemps(scope);run(scope);}};
  const reset=()=>{compile.resetTemps(scope);init(scope);scope.q.life_time=0;step(0);};
  const diagnostics=():CurveChainDiagnostics[]=>scene.chains.map((chain,i)=>{
    const b=`cc${i}_`,v=scope.v,warnings:string[]=[];
    const lengthResidual=v[b+'lengthResidual'],bendResidual=v[b+'bendResidual'],extremeFlip=!!v[b+'flip'];
    const driver=scene.chains[chain.driver];
    const degenerateReferences=duplicateFeatures(driver.features);
    if(lengthResidual>1e-5)warnings.push(`长度约束残差 ${lengthResidual.toFixed(6)} 模型单位`);
    if(bendResidual>1e-3)warnings.push(`弯角约束残差 ${bendResidual.toFixed(4)}°`);
    if(v[b+'unreachable'])warnings.push('固定端部与长度范围不相容：不可达，保留固定接口并报告残差');
    if(extremeFlip)warnings.push('极端翻转：截面角可能发生分支切换');
    if(degenerateReferences)warnings.push('双参考特征退化/重复：使用第一参考');
    if(v[b+'scaleError'])warnings.push('接口及骨骼段的父骨骼缩放需为 1');
    return {groupUuid:chain.groupUuid,lengthResidual,bendResidual,endpointResidual:v[b+'endpointResidual'],sectionResidual:v[b+'sectionResidual'],
      unreachable:!!v[b+'unreachable'],extremeFlip,degenerateReferences,unsupportedScale:!!v[b+'scaleError'],
      weight:v[b+'weight'],cacheHit:!!v[b+'hit'],solves:v[b+'solves'],warnings};
  });
  reset();
  return {scope,step,setPoses,reset,diagnostics,
    points:(index=0):Vec3[]=>Array.from({length:scene.chains[index].bones.length+1},(_,i)=>axes.map(a=>scope.v[`cc${index}_p${i}_${a}`]) as Vec3),
    transforms:()=>channels.map(({bone,channels})=>({bone,...Object.fromEntries(Object.entries(channels).map(([key,runs])=>[key,
      (runs as any[]).map(run=>{compile.resetTemps(scope);run(scope);return scope.v.ccread;})]))})) as Array<{bone:string;position:number[];rotation:number[];scale:number[]}>,
    snapshot:(compact=false):SimulationSnapshot=>compact
      ?{variables:{},slots:compile.checkpoint(scope),time:scope.q.life_time}
      :{variables:structuredClone({...scope.v}),time:scope.q.life_time},
    restore:(saved:SimulationSnapshot)=>{
      if(saved.slots)compile.restoreCheckpoint(scope,saved.slots);
      else for(const key of Object.keys(scope.v))scope.v[key]=saved.variables[key]??0;
      scope.q.life_time=saved.time;scope.q.delta_time=0;compile.resetTemps(scope);}
  };
}

/** Pure arbitrary-time sampling: no integration from zero and no frame-rate state. */
export function bakeCurveChain(scene:CurveChainScene,poseAt:(time:number)=>Record<string,any>,options:BakeOptions) {
  const simulation=simulateCurveChainScene(scene,poseAt(0)),samples=[],diagnostics:CurveChainDiagnostics[]=[];
  const count=Math.ceil(options.duration*options.fps);
  for(let i=0;i<=count;i++){
    const time=Math.min(options.duration,i/options.fps);
    simulation.setPoses(poseAt(time));simulation.step(0);
    samples.push({time,bones:simulation.transforms()});diagnostics.push(...simulation.diagnostics());
  }
  return {...bakeSamples(scene.geometry,samples,options),sourceGeometry:scene.sourceGeometry,diagnostics};
}
