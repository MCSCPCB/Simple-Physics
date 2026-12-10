import type { Geometry } from './rigid';
import type { BoneBinding } from '../state/document';
import type { PhysicsProjectDocument, GroupPhysicsData } from '../types/physics';
import { boneFrames, toWorld, toLocal, defaultShapes, shapePosition, quaternionEuler } from './ragdoll/rig.js';
import { add, sub, rotate, conjugate, multiply, modelRotation } from './ragdoll/core/math.mjs';

/** Nearest enabled component owns a branch, including empty grouping bones. */
export function physicsBoneOwners(document:PhysicsProjectDocument,geometry:Geometry,bindings:BoneBinding[]) {
  const names=new Map(bindings.map(b=>[b.uuid,b.name])),bones=new Map(geometry.bones.map(b=>[b.name,b]));
  const explicit=new Map<string,GroupPhysicsData>();
  for(const g of Object.values(document.groups)){
    const name=names.get(g.groupUuid);
    if(name&&(g.rigidBody.enabled||g.cloth.enabled||g.softBody.enabled||g.collision.enabled))explicit.set(name,g);
  }
  const owners=new Map<string,GroupPhysicsData|undefined>();
  const get=(name:string,trail=new Set<string>()):GroupPhysicsData|undefined=>{
    if(owners.has(name))return owners.get(name);
    if(trail.has(name))throw new Error('骨骼层级包含循环。');
    trail.add(name);
    const parent=bones.get(name)?.parent,owner=explicit.get(name)??(parent?get(parent,trail):undefined);
    owners.set(name,owner);return owner;
  };
  geometry.bones.forEach(b=>get(b.name));
  return owners;
}

/** Inherited settings, but one animated frame per source bone. Transform edits
 * are authored in the owner's rest frame, then stored in each child's frame. */
export function animatedCollisionShapes(geometry:Geometry,owner:string,owners:ReturnType<typeof physicsBoneOwners>) {
  const config=owners.get(owner),c=config?.collision;
  if(!config||!c?.enabled)return [];
  const transformed=[...c.colliderPosition,...c.colliderRotation].some(Boolean);
  const frames=transformed?boneFrames(geometry):null,frame=frames?.get(owner);
  const pivot=geometry.bones.find(b=>b.name===owner)?.pivot??[0,0,0];
  return geometry.bones.filter(b=>owners.get(b.name)===config).flatMap(bone=>{
    const source={...geometry,bones:[{...bone,parent:undefined,rotation:[0,0,0]}]};
    let shapes=rigidCollisionShapes(source,bone.name,new Set([bone.name]),c.shape==='auto_cubes'?'compound':c.shape,c.thicknessOuter*16);
    if(transformed){
      const child=frames!.get(bone.name);
      shapes=transformShapes(shapes.map(s=>({...s,
        center:toLocal(frame,toWorld(child,s.center)),
        rotation:quaternionEuler(multiply(multiply(conjugate(frame.q),child.q),modelRotation(s.rotation)))
      })),pivot,c).map(s=>({...s,
        center:toLocal(child,toWorld(frame,s.center)),
        rotation:quaternionEuler(multiply(multiply(conjugate(child.q),frame.q),modelRotation(s.rotation)))
      }));
    }
    return shapes.map(shape=>({...shape,bone:bone.name}));
  });
}

function transformShapes(boxes:any[],pivot:number[],transform:{colliderPosition:number[];colliderRotation:number[]}) {
  const [x,y,z]=transform.colliderPosition,[rx,ry,rz]=transform.colliderRotation,q=modelRotation([-rx,-ry,rz]);
  return boxes.map(b=>({...b,center:add(add(pivot,[-x,y,z]),rotate(q,sub(b.center,pivot))),
    rotation:quaternionEuler(multiply(q,modelRotation(b.rotation)))}));
}

/** The editor and solver use the same bounds, including rotated child cubes. */
export function collisionShapes(geometry: Geometry, owner: string, owners: Set<string>, merge: boolean, margin = 0) {
  const frames = boneFrames(geometry), frame = frames.get(owner);
  const bones = new Map(geometry.bones.map(b => [b.name, b]));
  const belongs = (name: string): boolean => {
    if (owners.has(name)) return name === owner;
    const parent = bones.get(name)?.parent;
    return parent ? belongs(parent) : false;
  };
  const boxes = geometry.bones.filter(b => belongs(b.name)).flatMap(b =>
    (b.cubes??[]).flatMap((cube,sourceCube)=>defaultShapes({cubes:[cube]}).map((shape: any) => ({
      type: 'box',
      sourceBone:b.name,sourceCube,
      center: toLocal(frame, toWorld(frames.get(b.name), shapePosition(shape))),
      size: shape.size.map((n: number) => n + margin * 2),
      rotation: quaternionEuler(multiply(multiply(conjugate(frame.q), frames.get(b.name).q), modelRotation(shape.rotation)))
    }))));
  if (!merge || !boxes.length) return boxes;
  const points = boxes.flatMap((b: any) => Array.from({ length: 8 }, (_, mask) =>
    add(b.center, rotate(modelRotation(b.rotation), b.size.map((s: number, k: number) => s * ((mask >> k & 1) - .5))))));
  const min = [0, 1, 2].map(k => Math.min(...points.map((p: number[]) => p[k])));
  const max = [0, 1, 2].map(k => Math.max(...points.map((p: number[]) => p[k])));
  return [{ type: 'box', center: min.map((v, k) => (v + max[k]) / 2), size: sub(max, min), rotation: [0, 0, 0] }];
}

export function rigidCollisionShapes(geometry:Geometry,owner:string,owners:Set<string>,shape:string,margin=0,transform?:{
  colliderPosition:number[];colliderRotation:number[];compoundShapes?:Array<{bone:string;cube:number;shape:string}>}) {
  let boxes=collisionShapes(geometry,owner,owners,shape!=='compound',margin);
  if(!boxes.length)return boxes;
  if(shape==='compound'&&transform?.compoundShapes?.length){
    if(boxes.length>16)throw new Error('混合复合碰撞体每个刚体最多 16 个子形状。');
    for(const item of transform.compoundShapes)if(!boxes.some((b:any)=>b.sourceBone===item.bone&&b.sourceCube===item.cube))
      throw new Error('复合形状引用的方块已改变，请重新选择子形状。');
    boxes=boxes.map((b:any)=>{
      const type=transform.compoundShapes!.find(s=>s.bone===b.sourceBone&&s.cube===b.sourceCube)?.shape??'box';
      const diameter=type==='sphere'?Math.max(...b.size):Math.max(b.size[0],b.size[2]);
      return {...b,type,size:type==='box'?b.size:[diameter,type==='sphere'?diameter:Math.max(diameter,b.size[1]),diameter]};
    });
  }
  boxes=boxes.map(({sourceBone,sourceCube,...shape}:any)=>shape);
  const box=boxes[0];
  if(shape==='sphere'){
    const diameter=Math.max(...box.size);
    boxes=[{...box,type:'sphere',size:[diameter,diameter,diameter]}];
  }else if(shape==='capsule'){
    const diameter=Math.max(box.size[0],box.size[2]);
    boxes=[{...box,type:'capsule',size:[diameter,Math.max(diameter,box.size[1]),diameter]}];
  }else if(shape!=='box'&&shape!=='compound')throw new Error(`未实现的碰撞形状：${shape}`);
  if(!transform||![...transform.colliderPosition,...transform.colliderRotation].some(Boolean))return boxes;
  const pivot=geometry.bones.find(b=>b.name===owner)?.pivot??[0,0,0];
  return transformShapes(boxes,pivot,transform);
}
