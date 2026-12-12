import { createDefaultProjectDocument, createDefaultGroupPhysics, createForceFieldObject, createConstraintObject } from '../src/presets/physics-presets';
import { createDeformableScene } from '../src/runtime/deformable-geometry';
import { createRigidScene } from '../src/runtime/rigid';
import { boneFrames, toWorld, quaternionEuler } from '../src/runtime/ragdoll/rig.js';

export function posesFor(geometry:any) {
  const frames=boneFrames(geometry);
  return Object.fromEntries(geometry.bones.map((bone:any)=>{
    const p=toWorld(frames.get(bone.name),bone.pivot),r=quaternionEuler(frames.get(bone.name).q);
    return [bone.name,{t:{x:p[0],y:p[1],z:p[2]},r:{x:r[0],y:r[1],z:r[2]},s:{x:1,y:1,z:1}}];
  }));
}

/** Fixed topology, fixed seed, no renderer, network, clock or Blockbench dependency. */
export function capeFixture() {
  const document=createDefaultProjectDocument(),cape=createDefaultGroupPhysics('cape'),body=createDefaultGroupPhysics('body');
  document.groups={cape,body};
  document.world.virtualGround.enabled=true;
  cape.cloth.enabled=true;cape.cloth.subdivisionsU=5;cape.cloth.subdivisionsV=5;
  body.collision.enabled=true;
  const wind=createForceFieldObject('wind','Benchmark wind','wind');
  wind.strength=.15;wind.noiseAmount=0;wind.rotation=[90,0,0];
  document.virtualObjects.push(wind);
  const geometry:any={description:{identifier:'geometry.benchmark_cape',texture_width:64,texture_height:64},bones:[
    {name:'body',pivot:[0,24,0],cubes:[{origin:[-4,10,-2],size:[8,14,4],uv:[0,0]}]},
    {name:'cape',parent:'body',pivot:[0,24,0],cubes:[{origin:[-5,8,3],size:[10,16,.5],uv:[0,0]}]}
  ]};
  const bindings=geometry.bones.map((b:any)=>({uuid:b.name,name:b.name,path:JSON.stringify(b.parent?[b.parent,b.name]:[b.name])}));
  return {document,cape,body,wind,geometry,bindings,poses:posesFor(geometry),
    scene:()=>createDeformableScene(document,geometry,bindings)};
}

export function ragdollFixture() {
  const document=createDefaultProjectDocument();
  document.world.virtualGround.enabled=true;
  // A zero-gravity rigid control isolates joint/terrain/sleep cost from the
  // pre-existing resting-contact jitter of a six-body ground-contact island.
  document.world.useGravity=false;
  const boxes=[
    ['torso',[-3,160,-4],[6,4,8],[0,162,-4]],
    ['head',[-3,160,-10],[6,4,6],[0,162,-4]],
    ['left_arm',[-6,160,-4],[3,4,8],[-3,162,-4]],
    ['right_arm',[3,160,-4],[3,4,8],[3,162,-4]],
    ['left_leg',[-3,160,4],[3,4,10],[-1.5,162,4]],
    ['right_leg',[0,160,4],[3,4,10],[1.5,162,4]]
  ] as const;
  const geometry:any={description:{identifier:'geometry.benchmark_ragdoll',texture_width:64,texture_height:64},
    bones:boxes.map(([name,origin,size,pivot],i)=>({name,...(i?{parent:'torso'}:{}),pivot:[...pivot],cubes:[{origin:[...origin],size:[...size],uv:[0,0]}]}))};
  for(const [i,[name,,,pivot]] of boxes.entries()){
    const group=createDefaultGroupPhysics(name);group.rigidBody.enabled=true;group.rigidBody.useDeactivation=true;document.groups[name]=group;
    if(i){
      const joint=createConstraintObject(`joint${i}`,`Joint ${i}`,'point','torso',name);
      joint.position=[-pivot[0],pivot[1],pivot[2]];document.virtualObjects.push(joint);
    }
  }
  const bindings=geometry.bones.map((b:any)=>({uuid:b.name,name:b.name,path:JSON.stringify(b.parent?[b.parent,b.name]:[b.name])}));
  return {document,geometry,bindings,poses:posesFor(geometry),scene:()=>createRigidScene(document,geometry,bindings)};
}
