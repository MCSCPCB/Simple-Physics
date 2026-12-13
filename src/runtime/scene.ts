import { createRigidScene, compileRigidScene, simulateRigidScene, type RigidScene, type Geometry } from './rigid';
import { createDeformableScene, type DeformableScene } from './deformable-geometry';
import { compileDeformableScene, simulateDeformableScene } from './deformable';
import type { PhysicsProjectDocument } from '../types/physics';
import type { BoneBinding } from '../state/document';
import { normalizeDocument } from '../state/document';
import { rigidCollisionShapes, physicsBoneOwners } from './collision-shapes';
import { validateColliderBudget } from './surface-collision';
import type { Vec3 } from '../types/physics';
import { createCurveChainScene, compileCurveChainScene, simulateCurveChainScene } from './curve-chain';
import { A, emit } from './ragdoll/core/expression.mjs';
import { minifier, weightedBlocks } from './ragdoll/core/minify.mjs';
import { expressionCompactor } from './expression-compact';
import { splitStatements } from './ragdoll/core/chunks.mjs';
import type { SimulationSnapshot } from './history';

export type PhysicsScene = RigidScene | DeformableScene;
export const isDeformable = (scene:PhysicsScene):scene is DeformableScene => 'kind' in scene && scene.kind==='deformable';
export const isQuasiStaticOnly=(scene:PhysicsScene)=>!isDeformable(scene)&&!!scene.curveOnly;
export function createPhysicsScene(input:PhysicsProjectDocument,geometry:Geometry,bindings:BoneBinding[],client:any={}):PhysicsScene {
  const document=normalizeDocument(input);
  if(!Object.values(document.groups).some(g=>g.curveChain.enabled))return createDynamicScene(document,geometry,bindings,client);
  const curveChains=createCurveChainScene(document,geometry,bindings);
  const dynamic=Object.values(document.groups).some(g=>g.rigidBody.enabled||g.cloth.enabled||g.softBody.enabled);
  if(!dynamic)return {document,geometry:curveChains.geometry,client,config:{},rig:{bodies:[],joints:[],shapePairs:[]},raw:null,curveOnly:true,curveChains};
  const baseDocument=normalizeDocument(document);
  Object.values(baseDocument.groups).forEach(g=>g.curveChain.enabled=false);
  const scene=createDynamicScene(baseDocument,geometry,bindings,client);
  if(curveChains.meshHelpers.length)scene.geometry=structuredClone(scene.geometry);
  for(const helper of curveChains.meshHelpers){
    const source=scene.geometry.bones.find(b=>b.name===helper.source)!;
    source.cubes=[];
    scene.geometry.bones.push(curveChains.geometry.bones.find(b=>b.name===helper.name)!);
  }
  scene.document=document;scene.curveChains=curveChains;
  return scene;
}
function createDynamicScene(document:PhysicsProjectDocument,geometry:Geometry,bindings:BoneBinding[],client:any={}) {
  const groups=Object.values(document.groups);
  const flexible=groups.filter(g=>g.cloth.enabled||g.softBody.enabled);
  if(!flexible.length)return createRigidScene(document,geometry,bindings,client);
  if(!groups.some(g=>g.rigidBody.enabled))return createDeformableScene(document,geometry,bindings,client);
  if(flexible.some(g=>g.rigidBody.enabled))throw new Error('同一个分组不能同时作为刚体和柔体；请使用不同分组。');
  const rigidDocument=normalizeDocument(document),deformDocument=normalizeDocument(document);
  for(const g of Object.values(rigidDocument.groups)){g.cloth.enabled=false;g.softBody.enabled=false;g.collision.enabled=false;}
  rigidDocument.virtualObjects=rigidDocument.virtualObjects.filter(v=>v.kind!=='pin_zone');
  rigidDocument.tracks=rigidDocument.tracks.filter(t=>t.property==='field_strength'||rigidDocument.groups[t.target]?.rigidBody.enabled);
  for(const g of Object.values(deformDocument.groups))g.rigidBody.enabled=false;
  deformDocument.virtualObjects=deformDocument.virtualObjects.filter(v=>v.kind!=='constraint');
  deformDocument.tracks=deformDocument.tracks.filter(t=>t.property==='field_strength'||!deformDocument.groups[t.target]?.rigidBody.enabled);
  const names=new Map(bindings.map(b=>[b.uuid,b.name]));
  const ownership=physicsBoneOwners(document,geometry,bindings);
  const rigidGeometry=structuredClone(geometry);
  for(const bone of rigidGeometry.bones){
    const owner=ownership.get(bone.name);
    if(owner&&!owner.rigidBody.enabled)bone.cubes=[];
  }
  const rigid=createRigidScene(rigidDocument,rigidGeometry,bindings,client);
  const scene=createDeformableScene(deformDocument,geometry,bindings,client,document);
  scene.document=normalizeDocument(document);scene.rigid=rigid;
  const owners=new Set(rigid.rig.bodies.map((b:any)=>b.bone) as string[]);
  rigid.rig.bodies.forEach((body:any)=>{
    const group=groups.find(g=>names.get(g.groupUuid)===body.bone)!;
    if(group.collision.enabled)return;
    const r=group.rigidBody;
    const shapes=rigidCollisionShapes(rigidGeometry,body.bone,owners,r.collisionShape,r.useMargin?r.collisionMargin*16:0,r);
    for(const shape of shapes)scene.colliders.push({
      bone:body.bone,center:shape.center.map((v:number,k:number)=>v-body.pivot[k]) as Vec3,
      half:shape.size.map((v:number)=>v/2) as Vec3,rotation:shape.rotation??[0,0,0],
      friction:r.friction,damping:0,kind:shape.type,groupUuid:group.groupUuid,collections:r.collisionCollections
    });
  });
  const errors:string[]=[];validateColliderBudget(scene,errors);
  if(errors.length)throw new Error(errors.join('\n'));
  return scene;
}
export function compilePhysicsScene(scene:PhysicsScene,id:string,reserved:string[]=[],variablePrefix='',handoff=false):any {
  const base=isQuasiStaticOnly(scene)?undefined:isDeformable(scene)
    ?compileDeformableScene(scene,id,reserved,variablePrefix,handoff):compileRigidScene(scene,id,reserved,variablePrefix,handoff);
  if(!scene.curveChains)return base;
  const curve=compileCurveChainScene(scene.curveChains,id,reserved,variablePrefix);
  if(!base)return curve;
  // Re-namespace the combined AST, not already minified source strings. This
  // prevents variable collisions and retains the existing dynamic carrier order.
  const initial=[...base.initialize,...curve.initialize],all=[...base.frameChunks,...curve.frameChunks];
  const namespace=minifier({frequencyBlocks:weightedBlocks([initial,...all],emit),reservedNames:reserved,
    externalNames:[],variablePrefix});
  const compact=expressionCompactor();
  const source=(nodes:any[],target='molang')=>target==='molang'?namespace(emit(nodes,target,{expression:compact})):emit(nodes,target);
  const splitCache=new Map<any,any[]>();
  const chunks=all.flatMap((nodes,i)=>{
    if(!splitCache.has(nodes))splitCache.set(nodes,splitStatements(nodes,source,{limit:63000,target:60000,prefix:'combined'+i}));
    return splitCache.get(nodes)!;
  });
  const initialized=new Set(initial.filter((n:any)=>n.kind==='set').map((n:any)=>n.name));
  const seen=new Set<any>();
  const initializeCarriers=(ns:any[])=>{
    if(seen.has(ns))return;seen.add(ns);
    for(const n of ns)if(n.kind==='set'&&n.name.startsWith('v.')&&!initialized.has(n.name)){
      initial.push(A(n.name,0));initialized.add(n.name);
    }else if(n.kind==='if'){initializeCarriers(n.yes);initializeCarriers(n.no);}
    else if(n.kind==='loop')initializeCarriers(n.body);
  };
  chunks.forEach(initializeCarriers);
  const initChunks=splitStatements(initial,source,{limit:63000,target:60000,prefix:'combinedinit'});
  const computeAnimations:Record<string,any>={},computeOrder:string[]=[],definitions=new Map<string,string>(),texts=new Map<any,string>();
  const frameSources=chunks.map((nodes:any[],i:number)=>{
    if(!texts.has(nodes))texts.set(nodes,source(nodes)+'return 0;');
    const text=texts.get(nodes)!;
    let name=definitions.get(text);
    if(!name){name=`animation.simple_physics.${id}.combined.${definitions.size}`;definitions.set(text,name);
      computeAnimations[name]={loop:true,animation_length:1,anim_time_update:text};}
    computeOrder.push(name);return text;
  });
  const rawChannels={...(base.rawChannels??base.animation('js').bones),...curve.rawChannels};
  return {initialize:initChunks.flat(),initializeSources:initChunks.map((ns:any[])=>source(ns)),frameChunks:chunks,
    frameSources,preAnimationSources:[],computeAnimations,computeOrder,names:namespace.roots,source,rawChannels,
    animation:(target='molang')=>({loop:true,override_previous_animation:true,bones:Object.fromEntries(Object.entries(rawChannels).map(([bone,c]:[string,any])=>
      [bone,Object.fromEntries(Object.entries(c).map(([key,values])=>[key,(values as any[]).map(v=>typeof v==='string'&&target==='molang'?namespace(v):v)]))]))})};
}

export function simulatePhysicsScene(scene:PhysicsScene,poses:Record<string,any>) {
  const curve=scene.curveChains?simulateCurveChainScene(scene.curveChains,poses):undefined;
  if(isQuasiStaticOnly(scene))return curve!;
  const base=isDeformable(scene)?simulateDeformableScene(scene,poses):simulateRigidScene(scene,poses);
  // Keep the original scope for existing velocity/debug/impulse consumers.
  return {scope:base.scope,inputs:base.inputs,
    step:(dt:number)=>{base.step(dt);curve?.step(dt);},
    setPoses:(next:Record<string,any>)=>{base.setPoses(next);curve?.setPoses(next);},
    transforms:()=>[...base.transforms(),...(curve?.transforms()??[])],
    diagnostics:()=>curve?.diagnostics()??[],
    points:curve?.points,
    snapshot:(compact=false):SimulationSnapshot=>({...base.snapshot(compact),curve:curve?.snapshot(compact)}),
    restore:(saved:SimulationSnapshot)=>{base.restore(saved);if(curve&&saved.curve)curve.restore(saved.curve);}
  };
}
