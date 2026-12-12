import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDefaultProjectDocument,createDefaultGroupPhysics} from '../src/presets/physics-presets';
import {createDeformableScene} from '../src/runtime/deformable-geometry';
import {createPhysicsScene,isDeformable} from '../src/runtime/scene';
import {compileDeformableScene,deformableProgram,simulateDeformableScene} from '../src/runtime/deformable';
import {animatedCollisionShapes,physicsBoneOwners} from '../src/runtime/collision-shapes';
import {interactsWithCollider,pointCollisionProgram} from '../src/runtime/surface-collision';
import {boneFrames,toWorld,quaternionEuler} from '../src/runtime/ragdoll/rig.js';
import {rotate,modelRotation,add,sub,conjugate} from '../src/runtime/ragdoll/core/math.mjs';
import {executor} from '../src/runtime/ragdoll/preview/evaluator.js';

const xyz=['x','y','z'],near=(a:number,b:number)=>assert.ok(Math.abs(a-b)<1e-6,`${a} != ${b}`);
function fixture(){
  const document=createDefaultProjectDocument();document.world.useGravity=false;document.world.virtualGround.enabled=false;
  const upper=createDefaultGroupPhysics('upper'),hair=createDefaultGroupPhysics('hair');
  upper.collision.enabled=true;
  hair.cloth.enabled=true;hair.cloth.subdivisionsU=1;hair.cloth.subdivisionsV=1;hair.cloth.edgePins.top=false;
  document.groups={upper,hair};
  const cube=(origin:number[],size:number[])=>({origin,size,uv:[0,0]});
  const geometry:any={description:{identifier:'geometry.inherited',texture_width:16,texture_height:16},bones:[
    {name:'upper',pivot:[0,0,0],rotation:[0,13,0]},
    {name:'container',parent:'upper',pivot:[0,2,0]},
    {name:'head',parent:'container',pivot:[0,4,0],rotation:[5,27,12],cubes:[cube([-2,4,-2],[4,4,4])]},
    {name:'trim',parent:'head',pivot:[0,4,0],cubes:[cube([3,5,-1],[1,1,2])]},
    {name:'hair',parent:'head',pivot:[0,8,3],cubes:[cube([-2,4,3],[4,4,0])]},
    {name:'hair_tip',parent:'hair',pivot:[0,4,3],cubes:[cube([-2,2,3],[4,2,.1])]}
  ]};
  const bindings=geometry.bones.map((b:any)=>({uuid:b.name,name:b.name,path:JSON.stringify([b.name])}));
  return {document,upper,hair,geometry,bindings,build:()=>createDeformableScene(document,geometry,bindings)};
}
function posesFor(geometry:any){
  const frames=boneFrames(geometry);
  return Object.fromEntries(geometry.bones.map((b:any)=>{
    const p=toWorld(frames.get(b.name),b.pivot),r=quaternionEuler(frames.get(b.name).q);
    return [b.name,{t:{x:p[0],y:p[1],z:p[2]},r:{x:r[0],y:r[1],z:r[2]},s:{x:1,y:1,z:1}}];
  }));
}

test('empty collision parent covers animated descendants and excludes the entire flexible branch',()=>{
  const f=fixture(),original=structuredClone(f.geometry),scene=f.build();
  assert.deepEqual(scene.colliders.map(c=>c.bone),['head','trim']);
  assert.ok(scene.colliders.every(c=>c.groupUuid==='upper'));
  assert.ok(scene.hiddenBones.has('hair_tip'));
  assert.ok(scene.tiles.length>1);
  assert.deepEqual(f.geometry,original);
  const shapes=animatedCollisionShapes(f.geometry,'upper',physicsBoneOwners(f.document,f.geometry,f.bindings));
  assert.equal(shapes.length,scene.colliders.length);
  for(const [i,s]of shapes.entries()){
    assert.equal(s.bone,scene.colliders[i].bone);
    const pivot=f.geometry.bones.find((b:any)=>b.name===s.bone).pivot;
    s.center.forEach((v:number,k:number)=>near(v-pivot[k],scene.colliders[i].center[k]));
    s.size.forEach((v:number,k:number)=>near(v/2,scene.colliders[i].half[k]));
  }
  const override=createDefaultGroupPhysics('head');override.collision.enabled=true;override.collision.shape='sphere';override.collision.friction=.17;
  f.document.groups.head=override;
  // Give the parent its own geometry so its branch remains meaningful.
  f.geometry.bones[0].cubes=[{origin:[-1,-2,-1],size:[2,2,2],uv:[0,0]}];
  const overridden=f.build();
  assert.equal(overridden.colliders.length,3);
  assert.deepEqual(overridden.colliders.filter(c=>c.groupUuid==='head').map(c=>[c.bone,c.kind,c.friction]),
    [['head','sphere',.17],['trim','sphere',.17]]);
});

test('parent collider edits transform inherited shapes in owner space without merging child frames',()=>{
  const f=fixture(),frames=boneFrames(f.geometry),rest=f.build().colliders;
  f.upper.collision.colliderPosition=[2,1,-3];f.upper.collision.colliderRotation=[13,21,8];
  const changed=f.build().colliders,owner=frames.get('upper'),q=modelRotation([-13,-21,8]);
  for(let i=0;i<rest.length;i++){
    const bone=f.geometry.bones.find((b:any)=>b.name===rest[i].bone);
    const local=add(rest[i].center,bone.pivot),world=toWorld(frames.get(bone.name),local);
    const inOwner=rotate(conjugate(owner.q),sub(world,owner.t));
    const target=toWorld(owner,add([-2,1,-3],rotate(q,inOwner)));
    const actual=toWorld(frames.get(bone.name),add(changed[i].center,bone.pivot));
    actual.forEach((v:number,k:number)=>near(v,target[k]));
  }
});

test('child translation, rotation, scale and visibility wake inherited collision; chunked export agrees',()=>{
  const f=fixture(),scene=f.build(),poses=posesFor(f.geometry);
  const compiled=compileDeformableScene(scene,'inherited'),raw=deformableProgram(scene);
  const a=simulateDeformableScene(scene,poses,compiled),b=simulateDeformableScene(scene,structuredClone(poses),{...compiled,...raw});
  const index=scene.colliders.findIndex(c=>c.bone==='head'),frame=raw.boneIndex.get('head');
  for(const change of [
    ()=>{poses.head.t.x+=.5;},
    ()=>{poses.head.r.y+=25;},
    ()=>{poses.head.s={x:1.4,y:1.4,z:1.4};},
    ()=>{poses.head.s.y=0;},
    ()=>{poses.head.s.y=1.4;}
  ]){
    a.scope.v.dsleep=b.scope.v.dsleep=1;
    change();a.setPoses(poses);b.setPoses(poses);a.step(1/40);b.step(1/40);
    assert.equal(a.scope.v.dsleep,0);
    for(let i=0;i<scene.points.length;i++)for(const axis of xyz)near(a.scope.v[`dp${i}${axis}`],b.scope.v[`dp${i}${axis}`]);
  }
  near(a.scope.v[`dch${index}x`],scene.colliders[index].half[0]*1.4);
  assert.equal(a.scope.v[`dfh${frame}`],0);
  assert.ok(compiled.frameSources.every(s=>s.length<64000));
});

test('collision filters can exclude the inherited source bone or its settings owner',()=>{
  const f=fixture();
  for(const excluded of ['upper','head']){
    f.hair.interactions.excludeGroups=[excluded];const scene=f.build();
    assert.equal(interactsWithCollider(scene,0,0),false);
    assert.equal(interactsWithCollider(scene,0,1),excluded!=='upper');
  }
  f.hair.interactions.excludeGroups=[];f.upper.interactions.excludeGroups=['hair'];
  assert.equal(interactsWithCollider(f.build(),0,0),false);
});

test('mixed scenes retain rigid ownership and exclude flexible descendants from rigid shape bounds',()=>{
  const f=fixture(),rigid=createDefaultGroupPhysics('head');
  rigid.rigidBody.enabled=true;f.document.groups.head=rigid;
  f.geometry.bones[0].cubes=[{origin:[-1,-2,-1],size:[2,2,2],uv:[0,0]}];
  f.geometry.bones.find((b:any)=>b.name==='hair_tip').cubes[0]={origin:[90,0,0],size:[2,2,.1],uv:[0,0]};
  const scene=createPhysicsScene(f.document,f.geometry,f.bindings);
  assert.ok(isDeformable(scene));if(!isDeformable(scene))return;
  assert.deepEqual(scene.colliders.map(c=>[c.bone,c.groupUuid]),[['upper','upper'],['head','head']]);
  const shape=scene.rigid!.config.bodies.body_0.shapes[0];
  assert.ok(shape.size[0]<20,'distant flexible child must not enlarge the rigid collider');
  const sim=simulateDeformableScene(scene,posesFor(f.geometry));sim.step(1/40);
  assert.ok(scene.points.every((_,i)=>xyz.every(a=>Number.isFinite(sim.scope.v[`dp${i}${a}`]))));
});

test('collider capture and contact visits have separate explicit budgets',()=>{
  const f=fixture();
  for(let i=0;i<65;i++){
    const name=`detail${i}`;
    f.geometry.bones.push({name,parent:'upper',pivot:[0,0,0],cubes:[{origin:[i*2,20,0],size:[1,1,1],uv:[0,0]}]});
    f.bindings.push({uuid:name,name,path:'[]'});
  }
  assert.throws(f.build,/64/);
  f.geometry.bones.splice(-20);f.bindings.splice(-20);
  f.hair.cloth.subdivisionsU=8;f.hair.cloth.subdivisionsV=8;
  assert.throws(f.build,/8192/);
});

test('shared point kernel preserves box/sphere/capsule projection including rotated margins',()=>{
  const f=fixture();
  f.geometry.bones=f.geometry.bones.filter((b:any)=>b.name!=='trim');
  for(const shape of ['box','sphere','capsule'] as const){
    f.upper.collision.shape=shape;f.upper.collision.colliderRotation=[17,25,9];
    const scene=f.build(),poses=posesFor(f.geometry),raw=deformableProgram(scene),sim=simulateDeformableScene(scene,poses);
    const v=sim.scope.v,c=scene.colliders[0],half=xyz.map(a=>v[`dch0${a}`]),radius=scene.points[0].radius;
    const compile=executor({indexed:true}),run=compile(pointCollisionProgram(scene,raw.boneIndex,scene.points.map(()=>1)).flat(Infinity));compile.prepare(sim.scope);
    const transform=(local:number[])=>xyz.map((a,k)=>v[`dct0${a}`]+xyz.reduce((sum,_,l)=>sum+v[`dcr0${k}${l}`]*local[l],0));
    const samples=[[0,0,0],[half[0]+radius*.4,half[1]+radius*.3,0],[.1,.2,-.3],[40,0,0]];
    for(const local of samples){
      const start=transform(local),expected=local.slice();
      if(shape==='box'){
        const pen=half.map((h,k)=>h+radius-Math.abs(local[k])),axis=pen[0]<pen[1]?(pen[0]<pen[2]?0:2):(pen[1]<pen[2]?1:2);
        if(pen[axis]>0)expected[axis]+=(local[axis]<0?-1:1)*pen[axis];
      }else{
        const delta=local.slice(),length=Math.max(0,half[1]-half[0]);
        if(shape==='capsule')delta[1]-=Math.max(-length,Math.min(length,delta[1]));
        const distance=Math.hypot(...delta),depth=half[0]+radius-distance;
        if(depth>0)delta.forEach((d,k)=>expected[k]+=(distance>1e-6?d/distance:k===0?1:0)*depth);
      }
      xyz.forEach((a,k)=>v[`dp0${a}`]=start[k]);run(sim.scope);
      transform(expected).forEach((value,k)=>near(v[`dp0${xyz[k]}`],value));
    }
  }
});
