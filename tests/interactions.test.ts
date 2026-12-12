import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDefaultProjectDocument,createDefaultGroupPhysics,createForceFieldObject,createConstraintObject} from '../src/presets/physics-presets';
import {createRigidScene,simulateRigidScene,compileRigidScene} from '../src/runtime/rigid';
import {createDeformableScene} from '../src/runtime/deformable-geometry';
import {sampleFields} from '../src/runtime/fields';
import {executor} from '../src/runtime/ragdoll/preview/evaluator.js';
import {testMath} from '../src/runtime/ragdoll/core/program.mjs';
import {createPhysicsScene,isDeformable} from '../src/runtime/scene';
import {simulateDeformableScene,compileDeformableScene} from '../src/runtime/deformable';
import {rotate as rotateVector} from '../src/runtime/ragdoll/core/math.mjs';
import {rigidCollisionShapes} from '../src/runtime/collision-shapes';
import {selfCollisionProgram} from '../src/runtime/self-collision';

function fixture(kind:'rigid'|'cloth'|'soft'='rigid'){
  const document=createDefaultProjectDocument(),group=createDefaultGroupPhysics('body');
  document.groups.body=group;
  group.rigidBody.enabled=kind==='rigid';
  group.cloth.enabled=kind==='cloth';group.cloth.subdivisionsU=1;group.cloth.subdivisionsV=1;
  group.softBody.enabled=kind==='soft';
  const geometry:any={description:{identifier:'geometry.boundary'},bones:[
    {name:'body',pivot:[0,16,0],cubes:[{origin:[-2,14,-2],size:[4,4,4],uv:[0,0]}]}
  ]};
  const bindings=[{uuid:'body',name:'body',path:'["body"]'}];
  return {document,group,geometry,bindings,build:()=>kind==='rigid'
    ?createRigidScene(document,geometry,bindings):createDeformableScene(document,geometry,bindings)};
}

const poses={body:{t:{x:0,y:16,z:0},r:{x:0,y:0,z:0},s:{x:1,y:1,z:1}}};
const near=(a:number,b:number,tolerance=1e-7)=>assert.ok(Math.abs(a-b)<tolerance,`${a} != ${b}`);

test('persistent wind has identical rigid preview and exported integration',()=>{
  const f=fixture(),wind=createForceFieldObject('wind','wind','wind');
  f.document.world.virtualGround.enabled=false;f.document.world.useGravity=false;
  f.group.rigidBody.dampingTranslation=0;
  wind.strength=8;wind.noiseAmount=0;f.document.virtualObjects.push(wind);
  const scene=createRigidScene(f.document,f.geometry,f.bindings);
  const raw=simulateRigidScene(scene,poses),exported=simulateRigidScene(scene,poses,compileRigidScene(scene,'fields'));
  for(let i=0;i<6;i++){raw.step(1/60);exported.step(1/60);}
  // Flow=1 relaxes toward an air speed of 8 m/s, rather than adding a
  // constant acceleration regardless of the body's current velocity.
  near(raw.scope.v.b0vy,8*(1-Math.exp(-.1)));
  for(const axis of 'xyz'){
    near(raw.scope.v[`b0v${axis}`],exported.scope.v[`b0v${axis}`]);
    near(raw.scope.v[`b0${axis}`],exported.scope.v[`b0${axis}`]);
  }
  for(const kind of ['cloth','soft'] as const){
    const f=fixture(kind),field=createForceFieldObject('wind','test wind');
    f.document.virtualObjects.push(field);
    assert.doesNotThrow(f.build);
  }
});

test('field geometry, mass, falloff and zero weights remain finite and bounded',()=>{
  const field=createForceFieldObject('force','force','force');field.strength=12;
  const sample=(position:number[],mass=1,weights?:any)=>{
    const ast=sampleFields([field],'v.f',position.map(String),mass,weights,'0');
    const compile=executor({indexed:true}),run=compile(ast.nodes.flat(Infinity));
    const scope:any={v:{f0px:0,f0py:0,f0pz:0,f0ax:0,f0ay:1,f0az:0},t:{},q:{},math:testMath};
    compile.prepare(scope);run(scope);
    return ['x','y','z'].map(a=>scope.t[`fielda${a}`]);
  };
  assert.deepEqual(sample([0,0,0]),[0,0,0]);
  near(sample([2,0,0])[0],12);near(sample([2,0,0],3)[0],4);
  field.shape='line';assert.deepEqual(sample([0,20,0]),[0,0,0]);near(sample([2,20,0])[0],12);
  field.shape='plane';assert.deepEqual(sample([8,3,9]),[0,12,0]);
  field.shape='point';field.useMaxDistance=true;field.maxDistance=10;
  near(sample([11,0,0])[0],0);near(sample([9,0,0])[0],12);
  field.falloffPower=1;field.useMinDistance=true;field.minDistance=4;
  near(sample([2,0,0])[0],12);near(sample([7,0,0])[0],6);near(sample([10,0,0])[0],0);
  near(sample([2,0,0],1,{all:1,force:0})[0],0);
});

test('rigid drag never reverses motion and animated parent fields wake sleepers',()=>{
  const f=fixture(),drag=createForceFieldObject('drag','drag','drag');
  f.document.world.virtualGround.enabled=false;f.document.world.useGravity=false;
  f.group.rigidBody.dampingTranslation=0;drag.strength=100;f.document.virtualObjects.push(drag);
  const scene=createRigidScene(f.document,f.geometry,f.bindings),sim=simulateRigidScene(scene,poses);
  sim.scope.v.b0vx=4;sim.step(1/20);
  near(sim.scope.v.b0vx,4*Math.exp(-5));

  const wind=createForceFieldObject('wind','wind','wind');
  wind.parentGroupUuid='source';wind.position=[0,0,0];wind.strength=8;wind.noiseAmount=0;wind.useMaxDistance=true;wind.maxDistance=2;
  f.document.virtualObjects=[wind];
  f.geometry.bones.push({name:'source',pivot:[100,16,0]});
  f.bindings.push({uuid:'source',name:'source',path:'["source"]'});
  const moving=createRigidScene(f.document,f.geometry,f.bindings);
  const far={...poses,source:{...poses.body,t:{x:100,y:16,z:0}}};
  const s=simulateRigidScene(moving,far);
  s.step(1/60);s.scope.v.sleep=30;s.scope.v.body_sleep0=30;s.scope.v.b0vy=0;
  s.setPoses({...poses,source:poses.body});s.step(1/60);
  assert.ok(s.scope.v.sleep<30,JSON.stringify(Object.fromEntries(Object.entries(s.scope.v).filter(([k])=>/^(sleep|rfield|rlastforce|b0[xyz]|steps|tick)/.test(k)))));assert.ok(s.scope.v.b0vy>0);
  near(s.scope.v.rfield0px,0);
});

test('self collision separates coincident free particles with a fixed pair budget',()=>{
  const f=fixture('cloth');f.document.world.useGravity=false;f.document.world.virtualGround.enabled=false;
  const c=f.group.cloth;c.edgePins.top=false;c.edgePins.topCorners=false;
  c.collisions.selfCollisions=true;c.collisions.selfBudget=6;c.collisions.objectCollisions=false;
  Object.keys(c.stiffness).forEach(k=>(c.stiffness as any)[k]=0);
  Object.keys(c.damping).forEach(k=>(c.damping as any)[k]=0);
  const scene=createDeformableScene(f.document,f.geometry,f.bindings),sim=simulateDeformableScene(scene,poses);
  for(const axis of 'xyz')sim.scope.v[`dp3${axis}`]=sim.scope.v[`dp0${axis}`];
  sim.step(1/40);
  const distance=Math.hypot(...[...'xyz'].map(a=>sim.scope.v[`dp3${a}`]-sim.scope.v[`dp0${a}`]));
  assert.ok(distance>=c.collisions.selfDistanceMin*32-.001);
  assert.equal(sim.scope.v.dself0checks,6);
  const soft=fixture('soft');soft.group.softBody.useSelfCollision=true;
  assert.doesNotThrow(soft.build);
});

test('passive and animated bodies have zero response mass and retain their prescribed poses',()=>{
  for(const patch of [{type:'passive' as const},{dynamic:false},{animated:true}]){
    const f=fixture();Object.assign(f.group.rigidBody,patch);
    const scene=createRigidScene(f.document,f.geometry,f.bindings),s=simulateRigidScene(scene,poses);
    assert.equal(scene.rig.bodies[0].inverseMass,0);
    for(let i=0;i<30;i++)s.step(1/20);
    near(s.scope.v.b0y,1);
    if('animated' in patch){
      s.setPoses({body:{...poses.body,t:{x:4,y:20,z:2},r:{x:0,y:45,z:0}}});s.step(1/20);
      near(s.scope.v.b0x,.25);near(s.scope.v.b0y,1.25);near(s.scope.v.b0z,-.125);
      assert.ok(Math.abs(s.scope.v.b0wy)>0);
      assert.equal(s.transforms().length,0);
      const compiled=compileRigidScene(scene,'kinematic');
      assert.equal(compiled.animation().bones.body,undefined);
    }
  }
});

test('a passive platform supports a sleeping body; animated motion wakes it and transmits friction',()=>{
  const run=(friction:number)=>{
    const f=fixture();f.document.world.virtualGround.enabled=false;
    f.group.rigidBody.friction=friction;f.group.rigidBody.bounciness=0;f.group.rigidBody.useDeactivation=true;
    f.geometry.bones[0].pivot=[0,6,0];f.geometry.bones[0].cubes[0].origin=[-2,4,-2];
    const platform=createDefaultGroupPhysics('platform');platform.rigidBody.enabled=true;
    platform.rigidBody.type='passive';platform.rigidBody.animated=true;
    platform.rigidBody.friction=friction;platform.rigidBody.bounciness=0;platform.rigidBody.useDeactivation=true;
    f.document.groups.platform=platform;
    f.geometry.bones.push({name:'platform',pivot:[0,0,0],cubes:[{origin:[-16,-2,-16],size:[32,4,32],uv:[0,0]}]});
    f.bindings.push({uuid:'platform',name:'platform',path:'["platform"]'});
    const source={body:{...poses.body,t:{x:0,y:6,z:0}},platform:{...poses.body,t:{x:0,y:0,z:0}}};
    const scene=createRigidScene(f.document,f.geometry,f.bindings),s=simulateRigidScene(scene,source);
    for(let i=0;i<160;i++)s.step(1/20);
    assert.ok(s.scope.v.sleep>=scene.rig.simulation.sleep.seconds*scene.rig.simulation.frequency,
      JSON.stringify(Object.fromEntries(Object.entries(s.scope.v).filter(([k])=>/^(sleep|support|b[01](?:[xyz]|v[xyz]|w[xyz]))$/.test(k)))));
    near(s.scope.v.b1y,0);assert.ok(s.scope.v.b0y>.20&&s.scope.v.b0y<.3);
    for(let i=1;i<=20;i++){
      s.setPoses({...source,platform:{...source.platform,t:{x:i*.2,y:0,z:0}}});
      s.step(1/20);
    }
    assert.ok(s.scope.v.sleep<20);near(s.scope.v.b1x,.25);
    const x=s.scope.v.b0x;
    if(friction){
      for(let i=0;i<80;i++)s.step(1/20);
      const height=s.scope.v.b0y;assert.ok(s.scope.v.body_sleep0>=20);
      s.setPoses({...source,platform:{...source.platform,t:{x:100,y:0,z:0}}});
      for(let i=0;i<12;i++)s.step(1/20);
      assert.ok(s.scope.v.b0y<height-.1);
    }
    return x;
  };
  assert.ok(run(1)>run(0)+.03);
});

test('mixed scenes solve rigid motion once and use it for cloth pins and colliders',()=>{
  const f=fixture();
  f.document.world.virtualGround.enabled=false;
  const cloth=createDefaultGroupPhysics('cloth');cloth.cloth.enabled=true;
  cloth.cloth.subdivisionsU=1;cloth.cloth.subdivisionsV=1;cloth.cloth.edgePins.targetGroupUuid='body';
  f.document.groups.cloth=cloth;
  f.geometry.bones.push({name:'cloth',parent:'body',pivot:[0,16,0],cubes:[{origin:[-2,8,3],size:[4,6,.2],uv:[0,0]}]});
  f.bindings.push({uuid:'cloth',name:'cloth',path:'["body","cloth"]'});
  const scene=createPhysicsScene(f.document,f.geometry,f.bindings);
  assert.ok(isDeformable(scene)&&scene.rigid);
  if(!isDeformable(scene)||!scene.rigid)return;
  assert.equal(scene.colliders.length,1);
  assert.deepEqual(scene.rigid.rig.bodies[0].shapes[0].half,[2,2,2]);
  const program=compileDeformableScene(scene,'mixed'),sim=simulateDeformableScene(scene,{...poses,cloth:poses.body},program);
  const standalone=simulateRigidScene(scene.rigid,poses),start=sim.scope.v.b0y;
  const initial=new Map(scene.points.map((p,i)=>[i,sim.scope.v[`da${i}y`]]));
  for(let i=0;i<12;i++){sim.step(1/60);standalone.step(1/60);}
  near(sim.scope.v.b0y,standalone.scope.v.b0y);
  const renderDelta=(sim.scope.v.render0y-start)*16;
  for(const [i,p]of scene.points.entries())if(p.pin>=1)near(sim.scope.v[`da${i}y`]-initial.get(i)!,renderDelta,1e-5);
  assert.ok(sim.transforms().some(t=>t.bone==='body'));
  assert.ok(sim.transforms().some(t=>t.bone.startsWith('sp_deform_')));
  for(const chunk of Object.values(program.computeAnimations) as any[])assert.ok(chunk.anim_time_update.length<64000);
  f.geometry.bones.push({name:'marker',parent:'body',pivot:[0,18,0]});
  f.bindings.push({uuid:'marker',name:'marker',path:'["body","marker"]'});
  cloth.cloth.edgePins.targetGroupUuid='marker';
  const withMarker=createPhysicsScene(f.document,f.geometry,f.bindings);
  assert.ok(isDeformable(withMarker));if(!isDeformable(withMarker))return;
  const follower=simulateDeformableScene(withMarker,{...poses,cloth:poses.body,marker:{...poses.body,t:{x:0,y:18,z:0}}});
  const pinned=withMarker.points.findIndex(p=>p.pin>=1),initialY=follower.scope.v[`da${pinned}y`];
  for(let i=0;i<12;i++)follower.step(1/60);
  near(follower.scope.v[`da${pinned}y`]-initialY,(follower.scope.v.render0y-1)*16,1e-5);
});

test('sphere and capsule contacts settle on terrain and retain finite rounded pair response',()=>{
  for(const shape of ['sphere','capsule'] as const){
    const f=fixture();f.group.rigidBody.collisionShape=shape;
    f.group.rigidBody.useDeactivation=true;
    if(shape==='capsule'){f.geometry.bones[0].cubes[0].size=[4,8,4];f.geometry.bones[0].cubes[0].origin=[-2,12,-2];}
    const scene=createRigidScene(f.document,f.geometry,f.bindings),s=simulateRigidScene(scene,poses);
    for(let i=0;i<160;i++)s.step(1/20);
    near(s.scope.v.b0y,shape==='sphere'?.125:.25,.012);
    assert.ok(s.scope.v.sleep>=20);
  }
  const f=fixture();f.document.world.useGravity=false;f.document.world.virtualGround.enabled=false;
  f.group.rigidBody.collisionShape='sphere';
  const other=createDefaultGroupPhysics('other');other.rigidBody.enabled=true;other.rigidBody.type='passive';other.rigidBody.collisionShape='capsule';
  f.document.groups.other=other;
  f.geometry.bones.push({name:'other',pivot:[6,16,0],cubes:[{origin:[4,12,-2],size:[4,8,4],uv:[0,0]}]});
  f.bindings.push({uuid:'other',name:'other',path:'["other"]'});
  const scene=createRigidScene(f.document,f.geometry,f.bindings);
  const p={...poses,other:{...poses.body,t:{x:6,y:16,z:0}}},s=simulateRigidScene(scene,p);
  s.scope.v.b0vx=1;
  for(let i=0;i<20;i++)s.step(1/20);
  assert.ok(s.scope.v.b0x<.18&&s.scope.v.b0vx<=0,JSON.stringify({x:s.scope.v.b0x,vx:s.scope.v.b0vx,y:s.scope.v.b0y,z:s.scope.v.b0z}));
  near(s.scope.v.b1x,6/16);
});

test('rotated sliders constrain only transverse motion and linear springs dissipate an impulse',()=>{
  const run=(type:'slider'|'generic_spring')=>{
    const f=fixture();f.document.world.useGravity=false;f.document.world.virtualGround.enabled=false;
    f.group.rigidBody.type='passive';
    const other=createDefaultGroupPhysics('other');other.rigidBody.enabled=true;f.document.groups.other=other;
    f.geometry.bones.push({name:'other',pivot:[0,16,0],cubes:[{origin:[-2,14,-2],size:[4,4,4],uv:[0,0]}]});
    f.bindings.push({uuid:'other',name:'other',path:'["other"]'});
    const joint=createConstraintObject('joint','joint',type,'body','other');joint.position=[0,16,0];
    joint.rotation=[0,0,90];joint.disableCollisions=true;
    if(type==='slider')joint.linearLimits.y={enabled:true,lower:-2,upper:2};
    else for(const axis of ['x','y','z'] as const)joint.linearSprings[axis]={enabled:true,stiffness:30,damping:10};
    f.document.virtualObjects.push(joint);
    const scene=createRigidScene(f.document,f.geometry,f.bindings),s=simulateRigidScene(scene,{...poses,other:poses.body});
    s.scope.v.b1vx=.5;s.scope.v.b1vy=.3;
    for(let i=0;i<120;i++)s.step(1/20);
    if(type==='slider'){near(s.scope.v.b1y,1,.005);assert.ok(Math.abs(s.scope.v.b1x)<.14);}
    else {near(s.scope.v.b1x,0,.005);near(s.scope.v.b1y,1,.005);near(s.scope.v.b1vx,0,.005);}
  };
  run('slider');run('generic_spring');
});

test('independent sleepers ignore unrelated moving bodies and wake when their terrain support disappears',()=>{
  const f=fixture();f.group.rigidBody.useDeactivation=true;
  const other=createDefaultGroupPhysics('other');other.rigidBody.enabled=true;other.rigidBody.useDeactivation=false;
  f.document.groups.other=other;
  f.geometry.bones.push({name:'other',pivot:[64,16,0],cubes:[{origin:[62,14,-2],size:[4,4,4],uv:[0,0]}]});
  f.bindings.push({uuid:'other',name:'other',path:'["other"]'});
  const scene=createRigidScene(f.document,f.geometry,f.bindings),s=simulateRigidScene(scene,{...poses,other:{...poses.body,t:{x:64,y:16,z:0}}});
  for(let i=0;i<150;i++)s.step(1/20);
  assert.ok(s.scope.v.body_sleep0>=20);assert.equal(s.scope.v.body_sleep1,0);
  const y=s.scope.v.b0y;
  for(let i=0;i<25;i++){s.scope.v.b1vx=5;s.step(1/20);assert.ok(s.scope.v.body_sleep0>=20);}
  scene.document.world.virtualGround.enabled=false;
  for(let i=0;i<20;i++)s.step(1/20);
  assert.ok(s.scope.v.b0y<y-.1);assert.equal(s.scope.v.body_sleep0,0);
});

test('start-deactivated bodies remain still until an impulse or persistent force wakes them',()=>{
  const f=fixture();f.document.world.virtualGround.enabled=false;
  f.group.rigidBody.startDeactivated=true;
  const scene=createRigidScene(f.document,f.geometry,f.bindings),s=simulateRigidScene(scene,poses);
  for(let i=0;i<30;i++)s.step(1/20);
  near(s.scope.v.b0y,1);
  s.scope.v.b0vx=.5;s.step(1/20);
  assert.ok(s.scope.v.b0y<1);assert.equal(s.scope.v.body_sleep0,0);
});

test('split impulse removes penetration without creating separating kinetic velocity and matches compiled execution',()=>{
  const f=fixture();f.document.world.virtualGround.enabled=false;f.document.world.useGravity=false;f.document.world.useSplitImpulse=true;
  const other=createDefaultGroupPhysics('other');other.rigidBody.enabled=true;other.rigidBody.type='passive';
  f.document.groups.other=other;
  f.geometry.bones.push({name:'other',pivot:[3,16,0],cubes:[{origin:[1,14,-2],size:[4,4,4],uv:[0,0]}]});
  f.bindings.push({uuid:'other',name:'other',path:'["other"]'});
  const scene=createRigidScene(f.document,f.geometry,f.bindings),p={...poses,other:{...poses.body,t:{x:3,y:16,z:0}}};
  const raw=simulateRigidScene(scene,p),compiled=simulateRigidScene(scene,p,compileRigidScene(scene,'split'));
  for(let i=0;i<20;i++){raw.step(1/20);compiled.step(1/20);}
  assert.ok(raw.scope.v.b0x<-.05);near(raw.scope.v.b0vx,0,.001);
  near(raw.scope.v.b0x,compiled.scope.v.b0x);
});

test('ordinary animated ancestors remain animated without dragging a simulated rigid body twice',()=>{
  const f=fixture();f.document.world.useGravity=false;f.document.world.virtualGround.enabled=false;
  f.geometry.bones[0].parent='root';f.geometry.bones.push({name:'root',pivot:[0,0,0]});
  f.bindings.push({uuid:'root',name:'root',path:'["root"]'});
  const scene=createRigidScene(f.document,f.geometry,f.bindings);
  const root={...poses.body,t:{x:0,y:0,z:0}},s=simulateRigidScene(scene,{...poses,root});
  s.setPoses({body:{...poses.body,t:{x:5,y:16,z:0}},root:{...root,t:{x:5,y:0,z:0}}});s.step(0);
  near(s.scope.v.b0x,0);near(s.transforms()[0].position[0],-5);
});

test('arbitrarily rotated hinges retain their axis and point constraints expose symmetric cone and twist limits',()=>{
  const f=fixture();f.document.world.useGravity=false;f.document.world.virtualGround.enabled=false;
  f.group.rigidBody.type='passive';
  const other=createDefaultGroupPhysics('other');other.rigidBody.enabled=true;f.document.groups.other=other;
  f.geometry.bones.push({name:'other',pivot:[0,16,0],cubes:[{origin:[-2,14,-2],size:[4,4,4],uv:[0,0]}]});
  f.bindings.push({uuid:'other',name:'other',path:'["other"]'});
  const joint=createConstraintObject('joint','joint','hinge','body','other');
  joint.position=[0,16,0];joint.rotation=[35,20,60];joint.disableCollisions=true;
  joint.angularLimits.y={enabled:true,lower:-30,upper:30};f.document.virtualObjects.push(joint);
  const scene=createRigidScene(f.document,f.geometry,f.bindings),s=simulateRigidScene(scene,{...poses,other:poses.body});
  s.scope.v.b1wx=1;s.scope.v.b1wy=1.5;s.scope.v.b1wz=-2;
  for(let i=0;i<120;i++)s.step(1/40);
  const a=scene.rig.joints[0].axisA,b=rotateVector(['x','y','z','w'].map(k=>s.scope.v['b1q'+k]),scene.rig.joints[0].axisB);
  assert.ok(a.reduce((sum:number,v:number,k:number)=>sum+v*b[k],0)>.995);
  assert.ok(Math.abs(s.scope.v.j0hinge_angle)<=31);
  joint.constraintType='point';joint.angularLimits.x={enabled:true,lower:-25,upper:25};
  const point=createRigidScene(f.document,f.geometry,f.bindings);
  assert.equal(point.rig.joints[0].swing,25);assert.equal(point.rig.joints[0].twist,30);
});

test('collider gizmo translation and rotation change collision geometry in the same authored coordinate convention',()=>{
  const f=fixture(),r=f.group.rigidBody;r.colliderPosition=[3,2,1];r.colliderRotation=[0,0,90];
  const shapes=rigidCollisionShapes(f.geometry,'body',new Set(['body']),'box',.5,r);
  near(shapes[0].center[0],-3);near(shapes[0].center[1],18);near(shapes[0].center[2],1);
  assert.deepEqual(shapes[0].size,[5,5,5]);near(shapes[0].rotation[2],90,1e-6);
});

test('self collision budgets above 1024 preserve the exact count without exceeding Molang loop limits',()=>{
  const f=fixture('cloth'),c=f.group.cloth;c.subdivisionsU=8;c.subdivisionsV=8;
  c.collisions.selfCollisions=true;c.collisions.selfBudget=2048;
  const scene=createDeformableScene(f.document,f.geometry,f.bindings);
  const nodes=selfCollisionProgram(scene,new Map([['body',0]])).flat(Infinity);
  const check=(nodes:any[])=>nodes.forEach(n=>{
    if(n.kind==='loop'){assert.ok(n.count<=1024);check(n.body);}
    if(n.kind==='if'){check(n.yes);check(n.no);}
  });
  check(nodes);
  const compile=executor({indexed:true}),run=compile(nodes);
  const scope:any={v:{dfs0:1,dh0:1/40,dself0a:0,dself0b:1},t:{},q:{},math:testMath};
  scene.points.forEach((p,i)=>[...'xyz'].forEach((a,k)=>{
    for(const prefix of ['dp','dq','da'])scope.v[`${prefix}${i}${a}`]=p.rest[k];
  }));
  compile.prepare(scope);run(scope);assert.equal(scope.v.dself0checks,2048);
});

test('a force field on an ordinary descendant follows the simulated ancestor and preserves its local animated offset',()=>{
  const f=fixture();f.document.world.virtualGround.enabled=false;
  f.geometry.bones.push({name:'marker',parent:'body',pivot:[0,18,0]});
  f.bindings.push({uuid:'marker',name:'marker',path:'["body","marker"]'});
  const field=createForceFieldObject('field','field','wind');
  field.parentGroupUuid='marker';field.position=[1,0,0];field.strength=0;f.document.virtualObjects.push(field);
  const scene=createRigidScene(f.document,f.geometry,f.bindings);
  const s=simulateRigidScene(scene,{...poses,marker:{...poses.body,t:{x:0,y:18,z:0}}});
  for(let i=0;i<12;i++)s.step(1/40);
  near(s.scope.v.rfield0px,s.scope.v.b0x*16-1);
  // Field capture occurs before this substep's body integration.
  near(s.scope.v.rfield0py,s.scope.v.b0prevy*16+2);
});
