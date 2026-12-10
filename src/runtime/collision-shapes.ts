import type { Geometry } from './rigid';
import { boneFrames, toWorld, toLocal, defaultShapes, shapePosition, quaternionEuler } from './ragdoll/rig.js';
import { add, sub, rotate, conjugate, multiply, modelRotation } from './ragdoll/core/math.mjs';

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
    defaultShapes(b).map((shape: any) => ({
      type: 'box',
      center: toLocal(frame, toWorld(frames.get(b.name), shapePosition(shape))),
      size: shape.size.map((n: number) => n + margin * 2),
      rotation: quaternionEuler(multiply(multiply(conjugate(frame.q), frames.get(b.name).q), modelRotation(shape.rotation)))
    })));
  if (!merge || !boxes.length) return boxes;
  const points = boxes.flatMap((b: any) => Array.from({ length: 8 }, (_, mask) =>
    add(b.center, rotate(modelRotation(b.rotation), b.size.map((s: number, k: number) => s * ((mask >> k & 1) - .5))))));
  const min = [0, 1, 2].map(k => Math.min(...points.map((p: number[]) => p[k])));
  const max = [0, 1, 2].map(k => Math.max(...points.map((p: number[]) => p[k])));
  return [{ type: 'box', center: min.map((v, k) => (v + max[k]) / 2), size: sub(max, min), rotation: [0, 0, 0] }];
}

export function rigidCollisionShapes(geometry:Geometry,owner:string,owners:Set<string>,shape:string,margin=0,transform?:{colliderPosition:number[];colliderRotation:number[]}) {
  let boxes=collisionShapes(geometry,owner,owners,shape!=='compound',margin);
  if(!boxes.length)return boxes;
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
  const [x,y,z]=transform.colliderPosition,[rx,ry,rz]=transform.colliderRotation;
  const q=modelRotation([-rx,-ry,rz]);
  return boxes.map(b=>({...b,center:add(add(pivot,[-x,y,z]),rotate(q,sub(b.center,pivot))),
    rotation:quaternionEuler(multiply(q,modelRotation(b.rotation)))}));
}
