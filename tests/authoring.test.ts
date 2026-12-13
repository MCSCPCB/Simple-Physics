import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDefaultProjectDocument,createDefaultGroupPhysics,createPinZoneObject,createConstraintObject,createForceFieldObject} from '../src/presets/physics-presets';
import {normalizeDocument,remapDocument} from '../src/state/document';
import {createDeformableScene} from '../src/runtime/deformable-geometry';
import {simulateDeformableScene,deformableProgram,compileDeformableScene} from '../src/runtime/deformable';
import {createRigidScene,simulateRigidScene,compileRigidScene} from '../src/runtime/rigid';
import {createPhysicsScene,isDeformable} from '../src/runtime/scene';
import {rigidCollisionShapes} from '../src/runtime/collision-shapes';
import {PreviewHistory} from '../src/runtime/history';
import {bakeSamples,simplifyCurve} from '../src/runtime/bake';
import {emit} from '../src/runtime/ragdoll/core/expression.mjs';
import {boneFrames,toWorld,quaternionEuler} from '../src/runtime/ragdoll/rig.js';
import {parameter} from '../src/runtime/parameters';

const near=(a:number,b:number,tolerance=1e-5)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<=tolerance,`${a} != ${b}`);
function fixture(kind:'soft'|'cloth'|'rigid'='soft'){
  const document=createDefaultProjectDocument(),g=createDefaultGroupPhysics('body');
  document.world.virtualGround.enabled=false;document.world.useGravity=false;
  document.groups.body=g;g.softBody.enabled=kind==='soft';g.softBody.subdivisions=1;g.softBody.useGoal=false;
  g.cloth.enabled=kind==='cloth';g.cloth.subdivisionsU=1;g.cloth.subdivisionsV=1;
  g.rigidBody.enabled=kind==='rigid';g.rigidBody.dampingTranslation=0;g.rigidBody.dampingRotation=0;
  const geometry:any={description:{identifier:'geometry.authoring'},bones:[
    {name:'parent',pivot:[0,16,0]},
    {name:'body',parent:'parent',pivot:[0,16,0],cubes:[{origin:[-2,12,-2],size:[4,4,4],uv:[0,0]}]}
  ]};
  const bindings=[{uuid:'parent',name:'parent',path:'["parent"]'},{uuid:'body',name:'body',path:'["parent","body"]'}];
  const poses=()=>{
    const frames=boneFrames(geometry);
    return Object.fromEntries(geometry.bones.map((b:any)=>{
      const p=toWorld(frames.get(b.name),b.pivot),r=quaternionEuler(frames.get(b.name).q);
      return [b.name,{t:{x:p[0],y:p[1],z:p[2]},r:{x:r[0],y:r[1],z:r[2]},s:{x:1,y:1,z:1}}];
    }));
  };
  return {document,g,geometry,bindings,poses};
}
test('soft-body point pins follow an animated parent while unpinned vertices remain dynamic',()=>{
  const f=fixture(),pin=createPinZoneObject('pin','top','parent');
  pin.pointKeys=['0:0,1,0','0:1,1,0','0:0,1,1','0:1,1,1'];
  f.g.softBody.pinZoneIds.push(pin.id);f.document.virtualObjects.push(pin);
  f.document.world.useGravity=true;
  const scene=createDeformableScene(f.document,f.geometry,f.bindings),sim=simulateDeformableScene(scene,f.poses());
  assert.equal(scene.points.filter(p=>p.pin===1).length,4);
  scene.points.forEach((p,i)=>{if(p.pin===0)sim.scope.v[`dv${i}x`]=16;});
  const poses=f.poses();
  let maxFreeOffset=0;
  for(let frame=1;frame<=90;frame++){
    poses.parent.t.x=Math.sin(frame/30)*3;poses.body.t.x=poses.parent.t.x;
    sim.setPoses(poses);sim.step(1/60);
    scene.points.forEach((p,i)=>{if(p.pin===1)near(sim.scope.v[`dr${i}x`],p.rest[0]+poses.parent.t.x);});
    scene.points.forEach((p,i)=>{
      if(p.pin===0)maxFreeOffset=Math.max(maxFreeOffset,Math.hypot(
        sim.scope.v[`dr${i}x`]-p.rest[0]-poses.parent.t.x,
        sim.scope.v[`dr${i}y`]-p.rest[1],sim.scope.v[`dr${i}z`]-p.rest[2]));
    });
  }
  assert.ok(maxFreeOffset>.01&&maxFreeOffset<8,`free points' maximum displacement: ${maxFreeOffset}`);
  assert.ok(sim.transforms().every(t=>[...t.position,...t.rotation,...t.scale].every(Number.isFinite)));
});
test('point material weights and seams are baked into topology with total soft mass preserved',()=>{
  const f=fixture();f.geometry.bones[1].cubes.push({origin:[2,12,-2],size:[4,4,4],uv:[0,0]});
  for(const [channel,value]of [['mass',4],['stiffness',0],['goal',0]] as const){
    const zone=createPinZoneObject(channel,channel);zone.channel=channel;zone.value=value;zone.pointKeys=['0:0,0,0'];
    f.document.virtualObjects.push(zone);f.g.softBody.pinZoneIds.push(zone.id);
  }
  f.g.seams.push({a:'0:1,0,0',b:'1:0,0,0',length:0,stiffness:50,damping:1});
  const before=JSON.stringify(f.geometry),scene=createDeformableScene(f.document,f.geometry,f.bindings);
  near(scene.points.reduce((sum,p)=>sum+p.mass,0),f.g.softBody.mass);
  const heavy=scene.points.find(p=>p.key==='0:0,0,0')!,plain=scene.points.find(p=>p.key==='0:1,0,0')!;
  near(heavy.mass/plain.mass,4);assert.equal(heavy.goal,0);
  assert.equal(scene.links.at(-1)!.length,0);
  assert.equal(JSON.stringify(f.geometry),before);
  f.g.softBody.subdivisions=2;
  const refined=createDeformableScene(f.document,f.geometry,f.bindings);
  near(refined.points.find(p=>p.key==='0:0,0,0')!.mass/refined.points.find(p=>p.key==='0:1,0,0')!.mass,4);
  f.g.seams[0].b='9:0,0,0';
  assert.throws(()=>createDeformableScene(f.document,f.geometry,f.bindings),/连接端点/);
});
test('reference shapes retain the source model and invalidate stale selections explicitly',()=>{
  const f=fixture(),base=createDeformableScene(f.document,f.geometry,f.bindings);
  f.g.referencePoints=base.points.map(p=>({key:p.key,position:[p.rest[0]+1,p.rest[1],p.rest[2]]}));
  const scene=createDeformableScene(f.document,f.geometry,f.bindings),sim=simulateDeformableScene(scene,f.poses());
  scene.points.forEach((p,i)=>near(sim.scope.v[`dr${i}x`],p.rest[0]));
  assert.equal(f.geometry.bones[1].cubes[0].origin[0],-2);
  f.g.referencePoints[0].key='9:9,9,9';
  assert.throws(()=>createDeformableScene(f.document,f.geometry,f.bindings),/参考形状/);
});
test('animated pin release remains finite and exported execution matches the preview through release',()=>{
  const f=fixture(),pin=createPinZoneObject('pin','pin','parent');pin.pointKeys=['0:0,1,0'];
  f.document.virtualObjects.push(pin);f.g.softBody.pinZoneIds.push(pin.id);
  f.document.tracks.push({target:'body',property:'pin',enabled:true,loop:false,
    keyframes:[{time:0,value:1},{time:.3,value:1},{time:.31,value:0}]});
  const scene=createDeformableScene(f.document,f.geometry,f.bindings);
  const raw=deformableProgram(scene),compiled=compileDeformableScene(scene,'pin_release');
  const a=simulateDeformableScene(scene,f.poses(),{...compiled,...raw,rawChannels:compiled.rawChannels}),
    b=simulateDeformableScene(scene,f.poses(),compiled),poses=f.poses();
  for(let frame=0;frame<90;frame++){
    poses.parent.t.x=frame/30;poses.body.t.x=frame/30;
    a.setPoses(poses);b.setPoses(poses);a.step(1/60);b.step(1/60);
    scene.points.forEach((_,i)=>{for(const k of 'xyz')near(a.scope.v[`dp${i}${k}`],b.scope.v[`dp${i}${k}`]);});
  }
  const id=scene.points.findIndex(p=>p.pin===1);
  assert.ok(a.scope.v[`dmass${id}`]>0);
});
test('unused parameter tracks emit no additional solver code',()=>{
  const f=fixture(),before=emit(deformableProgram(createDeformableScene(f.document,f.geometry,f.bindings)).frameChunks);
  f.document.tracks.push({target:'body',property:'pin',enabled:false,loop:false,keyframes:[{time:0,value:1}]});
  const after=emit(deformableProgram(createDeformableScene(f.document,f.geometry,f.bindings)).frameChunks);
  assert.equal(after,before);
});
test('collision exclusions remove flexible contacts without changing other object contacts',()=>{
  const f=fixture(),obstacle=createDefaultGroupPhysics('obstacle');
  obstacle.collision.enabled=true;obstacle.collision.shape='sphere';f.document.groups.obstacle=obstacle;
  f.geometry.bones.push({name:'obstacle',pivot:[0,14,0],cubes:[{origin:[-5,9,-5],size:[10,10,10],uv:[0,0]}]});
  f.bindings.push({uuid:'obstacle',name:'obstacle',path:'["obstacle"]'});
  const movement=()=>{
    const scene=createDeformableScene(f.document,f.geometry,f.bindings),sim=simulateDeformableScene(scene,f.poses());
    for(let i=0;i<12;i++)sim.step(1/60);
    return Math.max(...scene.points.map((p,i)=>Math.hypot(...['x','y','z'].map((a,k)=>sim.scope.v[`dr${i}${a}`]-p.rest[k]))));
  };
  assert.ok(movement()>.1);
  f.g.interactions.excludeGroups=['obstacle'];
  near(movement(),0);
});
test('mixed rigid and flexible parameter tracks retain independent values through compiled execution',()=>{
  const f=fixture('rigid'),flex=createDefaultGroupPhysics('flex');
  flex.cloth.enabled=true;flex.cloth.subdivisionsU=1;flex.cloth.subdivisionsV=1;
  f.document.groups.flex=flex;
  f.geometry.bones.push({name:'flex',parent:'body',pivot:[0,16,0],cubes:[{origin:[4,12,0],size:[4,4,0],uv:[0,0]}]});
  f.bindings.push({uuid:'flex',name:'flex',path:'["parent","body","flex"]'});
  for(const[target,value]of [['body',.2],['flex',.8]] as const)
    f.document.tracks.push({target,property:'damping',enabled:true,loop:false,keyframes:[{time:0,value}]});
  const scene=createPhysicsScene(f.document,f.geometry,f.bindings);
  assert.ok(isDeformable(scene)&&scene.rigid);
  const compiled=compileDeformableScene(scene,'mixed_parameters'),sim=simulateDeformableScene(scene,f.poses(),compiled);
  for(let i=0;i<10;i++)sim.step(1/60);
  for(const[target,value]of [['body',.2],['flex',.8]] as const)
    near(sim.scope.v[parameter(f.document,target,'damping',1).slice(2)],value);
  const transforms=sim.transforms();
  assert.ok(transforms.some(b=>b.bone==='body'));
  assert.ok(transforms.some(b=>b.bone.startsWith('sp_deform_')));
  assert.ok(transforms.every(b=>[...b.position,...b.rotation,...b.scale].every(Number.isFinite)));
});
test('rigid field weights, gravity weights and static source filters affect both compiled and raw solvers',()=>{
  const f=fixture('rigid'),wind=createForceFieldObject('wind','wind');
  wind.noiseAmount=0;wind.strength=8;f.document.virtualObjects.push(wind);
  f.document.world.useGravity=true;f.g.rigidBody.fieldWeights.gravity=0;
  f.g.interactions.filterFields=true;
  const scene=createRigidScene(f.document,f.geometry,f.bindings),sim=simulateRigidScene(scene,f.poses());
  for(let i=0;i<30;i++)sim.step(1/60);
  near(sim.scope.v.b0vy,0);
  f.g.interactions.fieldIds=['wind'];f.g.rigidBody.fieldWeights.wind=.5;
  const enabled=createRigidScene(f.document,f.geometry,f.bindings);
  const a=simulateRigidScene(enabled,f.poses()),b=simulateRigidScene(enabled,f.poses(),compileRigidScene(enabled,'weighted'));
  for(let i=0;i<30;i++){a.step(1/60);b.step(1/60);}
  assert.ok(a.scope.v.b0vy>0);near(a.scope.v.b0vy,b.scope.v.b0vy);
});
test('animated rigid handoff inherits prescribed velocity and resumes simulation',()=>{
  const f=fixture('rigid');f.document.tracks.push({target:'body',property:'animated',enabled:true,loop:false,
    keyframes:[{time:0,value:1},{time:.25,value:0},{time:.75,value:1}]});
  const scene=createRigidScene(f.document,f.geometry,f.bindings),poses=f.poses();
  const a=simulateRigidScene(scene,poses),b=simulateRigidScene(scene,poses,compileRigidScene(scene,'handoff'));
  for(let i=1;i<=30;i++){
    poses.body.t.x=i/10;a.setPoses(poses);b.setPoses(poses);a.step(1/60);b.step(1/60);
    near(a.scope.v.b0x,b.scope.v.b0x);near(a.scope.v.b0vx,b.scope.v.b0vx);
  }
  assert.ok(Math.abs(a.scope.v.b0vx)>.1,'release must preserve movement');
  assert.equal(a.transforms().length,1,'switchable body remains in rendered output');
  for(let i=0;i<60;i++){a.step(1/60);b.step(1/60);}
  near(a.scope.v.b0x,b.scope.v.b0x);
  near(a.scope.v.b0vx,0);
});
test('angular springs dissipate twist through the existing implicit joint solver',()=>{
  const f=fixture('rigid'),second=createDefaultGroupPhysics('child');second.rigidBody.enabled=true;
  second.rigidBody.dampingTranslation=0;second.rigidBody.dampingRotation=0;f.document.groups.child=second;
  f.g.rigidBody.type='passive';
  f.geometry.bones.push({name:'child',pivot:[0,12,0],cubes:[{origin:[-1,8,-1],size:[2,4,2],uv:[0,0]}]});
  f.bindings.push({uuid:'child',name:'child',path:'["child"]'});
  const joint=createConstraintObject('joint','joint','point','body','child');
  joint.position=[0,12,0];joint.angularSprings.y={enabled:true,stiffness:10,damping:.5};f.document.virtualObjects.push(joint);
  const scene=createRigidScene(f.document,f.geometry,f.bindings),a=simulateRigidScene(scene,f.poses()),
    b=simulateRigidScene(scene,f.poses(),compileRigidScene(scene,'angular'));
  for(const sim of [a,b]){sim.scope.v.b1qy=Math.sin(Math.PI/6);sim.scope.v.b1qw=Math.cos(Math.PI/6);}
  for(let i=0;i<180;i++){a.step(1/60);b.step(1/60);}
  assert.ok(Math.abs(a.scope.v.b1qy)<.1,`remaining twist ${a.scope.v.b1qy}`);
  for(const k of ['qx','qy','qz','qw','wx','wy','wz'])near(a.scope.v['b1'+k],b.scope.v['b1'+k]);
});
test('mixed compound bodies retain primitive types and reject stale cube references',()=>{
  const f=fixture('rigid');
  f.geometry.bones[1].cubes.push({origin:[3,8,-1],size:[2,8,2],uv:[0,0]});
  f.g.rigidBody.collisionShape='compound';
  f.g.rigidBody.compoundShapes=[{bone:'body',cube:0,shape:'sphere'},{bone:'body',cube:1,shape:'capsule'}];
  const shapes=rigidCollisionShapes(f.geometry,'body',new Set(['body']),'compound',0,f.g.rigidBody);
  assert.deepEqual(shapes.map(s=>s.type),['sphere','capsule']);
  assert.doesNotThrow(()=>createRigidScene(f.document,f.geometry,f.bindings));
  f.g.rigidBody.compoundShapes[1].cube=8;
  assert.throws(()=>rigidCollisionShapes(f.geometry,'body',new Set(['body']),'compound',0,f.g.rigidBody),/方块/);
});
test('checkpoint restore reproduces subsequent solver states and retains frame zero under eviction',()=>{
  for(const kind of ['soft','rigid'] as const){
    const f=fixture(kind);f.document.world.useGravity=true;
    const scene=createPhysicsScene(f.document,f.geometry,f.bindings);
    const sim=isDeformable(scene)?simulateDeformableScene(scene,f.poses()):simulateRigidScene(scene,f.poses());
    for(let i=0;i<30;i++)sim.step(1/60);
    const saved=sim.snapshot();
    for(let i=0;i<30;i++)sim.step(1/60);
    const expected=sim.transforms();
    sim.restore(saved);
    for(let i=0;i<30;i++)sim.step(1/60);
    assert.deepEqual(sim.transforms(),expected);
  }
  const cache=new PreviewHistory(400);
  for(let frame=0;frame<10;frame++)cache.put(frame,{variables:{x:frame},time:frame/60});
  assert.equal(cache.at(0)?.frame,0);assert.equal(cache.at(9)?.frame,9);
  assert.ok(cache.sizeBytes<=cache.budget);
  cache.put(10,{variables:{oversized:'x'.repeat(500)},time:10/60});
  assert.ok(cache.sizeBytes<=cache.budget);assert.equal(cache.at(10)?.frame,9);
  cache.truncate(5);assert.ok(cache.at(9)!.frame<=5);
});
test('baked curves respect sample error, rotation continuity, and avoid a runtime solver',()=>{
  const values=Array.from({length:31},(_,i)=>[Math.sin(i/10),0,0]),times=values.map((_,i)=>i/30);
  const curve=simplifyCurve(times,values,.01) as Record<string,number[]>;
  const keys=Object.keys(curve).map(Number).sort((a,b)=>a-b);
  for(let i=0;i<times.length;i++){
    let a=keys[0],b=keys[keys.length-1];
    for(const key of keys){if(key<=times[i])a=key;if(key>=times[i]){b=key;break;}}
    const va=curve[String(a)][0],vb=curve[String(b)][0],v=a===b?va:va+(vb-va)*(times[i]-a)/(b-a);
    near(v,values[i][0],.01001);
  }
  const result=bakeSamples({description:{identifier:'geometry.baked'},bones:[]} as any,
    [{time:0,bones:[{bone:'body',position:[0,0,0],rotation:[0,179,0],scale:[1,1,1]}]},
      {time:1,bones:[{bone:'body',position:[0,0,0],rotation:[0,-179,0],scale:[1,1,1]}]}],
    {duration:1,fps:20,positionError:.01,rotationError:.1,scaleError:.001,loop:false});
  assert.deepEqual(result.animation.bones.body.rotation['1'],[0,181,0]);
  assert.equal(result.animation.bones.body.position,undefined);
  assert.equal(result.animation.anim_time_update,undefined);
});
test('new references and parameter curves round-trip and remap with configuration bindings',()=>{
  const f=fixture();
  f.g.interactions.excludeGroups=['parent'];
  f.g.fx.damping='v.drag';
  f.document.world.previewInputs=[{key:'v.drag',value:2}];
  f.document.world.motion.captureSeconds=.2;
  const pin=createPinZoneObject('pin','pin','parent');f.document.virtualObjects=[pin];f.g.softBody.pinZoneIds=['pin'];
  f.document.tracks=[{target:'body',property:'goal',enabled:true,loop:false,keyframes:[{time:0,value:0},{time:1,value:1}]}];
  f.document.bindings=Object.fromEntries(f.bindings.map(b=>[b.uuid,{name:b.name,path:b.path}]));
  const normalized=normalizeDocument(JSON.parse(JSON.stringify(f.document)));
  const remapped=remapDocument(normalized,f.bindings.map(b=>({...b,uuid:'new_'+b.uuid})));
  assert.deepEqual(remapped.groups.new_body.interactions.excludeGroups,['new_parent']);
  assert.equal(remapped.groups.new_body.fx.damping,'v.drag');
  assert.deepEqual(remapped.world.previewInputs,[{key:'v.drag',value:2}]);
  assert.equal(remapped.world.motion.captureSeconds,.2);
  assert.equal(remapped.tracks[0].target,'new_body');
  assert.equal((remapped.virtualObjects[0] as any).followGroupUuid,'new_parent');
  normalized.tracks[0].keyframes[1].time=0;
  assert.throws(()=>normalizeDocument(normalized),/递增/);
});
