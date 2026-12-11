import { createRigidScene, compileRigidScene, type RigidScene, type Geometry } from './rigid';
import { createDeformableScene, type DeformableScene } from './deformable-geometry';
import { compileDeformableScene } from './deformable';
import type { PhysicsProjectDocument } from '../types/physics';
import type { BoneBinding } from '../state/document';
import { normalizeDocument } from '../state/document';
import { rigidCollisionShapes, physicsBoneOwners } from './collision-shapes';
import { validateColliderBudget } from './surface-collision';
import type { Vec3 } from '../types/physics';

export type PhysicsScene = RigidScene | DeformableScene;
export const isDeformable = (scene:PhysicsScene):scene is DeformableScene => 'kind' in scene && scene.kind==='deformable';
export function createPhysicsScene(document:PhysicsProjectDocument,geometry:Geometry,bindings:BoneBinding[],client:any={}) {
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
export const compilePhysicsScene=(scene:PhysicsScene,id:string,reserved:string[]=[],variablePrefix='')=>isDeformable(scene)
  ?compileDeformableScene(scene,id,reserved,variablePrefix):compileRigidScene(scene,id,reserved,variablePrefix);
