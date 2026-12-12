import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDefaultProjectDocument,createDefaultGroupPhysics,createForceFieldObject,createPinZoneObject} from '../src/presets/physics-presets';
import {createDeformableScene,cubeFaces,sliceFace,remapFace} from '../src/runtime/deformable-geometry';
import {compileDeformableScene,deformableProgram,simulateDeformableScene} from '../src/runtime/deformable';
import {createPhysicsScene,isDeformable} from '../src/runtime/scene';
import {boneFrames,toWorld,quaternionEuler} from '../src/runtime/ragdoll/rig.js';
import {rotate,modelRotation,add,sub,cross,dot} from '../src/runtime/ragdoll/core/math.mjs';

const near=(a:number,b:number,tol=1e-6)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<=tol,`${a} != ${b}`);
function fixture(soft=false,axis='xy'){
  const document=createDefaultProjectDocument();
  document.world.virtualGround.enabled=false;document.world.useGravity=false;
  const config=createDefaultGroupPhysics('sheet');document.groups.sheet=config;
  if(soft){config.softBody.enabled=true;config.softBody.useGoal=false;}
  else {config.cloth.enabled=true;config.cloth.subdivisionsU=3;config.cloth.subdivisionsV=3;config.cloth.planeAxis=axis as any;}
  const size=soft?[6,6,6]:axis==='xy'?[6,9,.5]:axis==='yz'?[.5,9,6]:[6,.5,9];
  const geometry:any={description:{identifier:'geometry.cloth',texture_width:64,texture_height:64},bones:[
    {name:'body',pivot:[0,18,0]},
    {name:'cloth',parent:'body',pivot:[0,18,0],cubes:[{origin:[-3,9,2],size,uv:[0,0]}]}
  ]};
  const bindings=[{uuid:'body',name:'body',path:'["body"]'},{uuid:'sheet',name:'cloth',path:'["body","cloth"]'}];
  const posesFor=()=>{
    const frames=boneFrames(geometry);
    return Object.fromEntries(geometry.bones.map((bone:any)=>{
      const p=toWorld(frames.get(bone.name),bone.pivot),r=quaternionEuler(frames.get(bone.name).q);
      return [bone.name,{t:{x:p[0],y:p[1],z:p[2]},r:{x:r[0],y:r[1],z:r[2]},s:{x:1,y:1,z:1}}];
    }));
  };
  return {document,config,geometry,bindings,posesFor};
}

test('automatic subdivision preserves source geometry and produces finite, exact rest-pose helper transforms in every plane',()=>{
  for(const axis of ['xy','yz','xz']){
    const f=fixture(false,axis);f.geometry.bones[0].rotation=[15,35,-12];
    f.geometry.bones[1].cubes[0].rotation=[8,-19,22];f.geometry.bones[1].cubes[0].pivot=[0,12,2];
    const before=JSON.stringify(f.geometry),scene=createDeformableScene(f.document,f.geometry,f.bindings);
    assert.equal(JSON.stringify(f.geometry),before);
    assert.equal(scene.points.length,16);assert.equal(scene.tiles.length,9);
    assert.equal(scene.geometry.bones[1].cubes?.length,0);
    const sim=simulateDeformableScene(scene,f.posesFor()),transforms=new Map(sim.transforms().map((t:any)=>[t.bone,t]));
    for(const tile of scene.tiles){
      const a:any=transforms.get(tile.bones[0]),b:any=transforms.get(tile.bones[1]),c:any=transforms.get(tile.bones[2]);
      [[-1,1],[1,1],[-1,-1],[1,-1]].forEach(([x,y],j)=>{
        const inner=rotate(modelRotation(c.rotation),[x*tile.width/2,y*tile.height/2,0]);
        const scaled=inner.map((n:number,k:number)=>n*b.scale[k]);
        const actual=add(add(tile.pivot,a.position),rotate(modelRotation(a.rotation),scaled));
        scene.points[tile.ids[j]].rest.forEach((n,k)=>near(actual[k],n,1e-5));
      });
    }
  }
});
test('cloth UV subdivision preserves face rectangles, mirrored UVs and rotated per-face textures',()=>{
  const f=fixture(),cube=f.geometry.bones[1].cubes[0];cube.mirror=true;
  const expected=cubeFaces(cube),scene=createDeformableScene(f.document,f.geometry,f.bindings);
  const first=scene.tiles[0].cube.uv;
  near(first.north.uv[0],expected.north.uv[0]);
  near(first.north.uv_size[0],expected.north.uv_size[0]*1.08/3);
  near(first.north.uv[1],expected.north.uv[1]+expected.north.uv_size[1]*1.94/3);
  const face={uv:[10,20],uv_size:[-12,16],uv_rotation:90,material_instance:'fabric'};
  assert.deepEqual(sliceFace(face,[0,0],[.5,.25],[1,1]),{uv:[10,28],uv_size:[-3,8],uv_rotation:90,material_instance:'fabric'});
  assert.deepEqual(cubeFaces({size:[2,3,4],uv:[0,0]}).up,{uv:[4,0],uv_size:[2,4]});
  assert.deepEqual(cubeFaces({size:[2.9,3.8,.5],uv:[4,6]}).north,{uv:[4,6],uv_size:[2,3]});
  const sample=(face:any,[u,v]:number[])=>{
    const rotation=face.uv_rotation??0,q=rotation===90?[v,1-u]:rotation===180?[1-u,1-v]:rotation===270?[1-v,u]:[u,v];
    return q.map((n,k)=>face.uv[k]+n*face.uv_size[k]);
  };
  for(const rotation of [0,90,180,270])for(const sign of [-1,1]){
    const face={uv:[10,20],uv_size:[-12,16],uv_rotation:rotation,material_instance:'fabric'};
    const mapped=[[.2,.6],[.2,.6+sign*.3],[.6,.6],[.6,.6+sign*.3]];
    const result=remapFace(face,mapped,[1,1]);
    [[0,0],[1,0],[0,1],[1,1],[.23,.79]].forEach(([u,v])=>{
      const actual=sample(result,[u,v]),expected=sample(face,[.2+v*.4,.6+u*sign*.3]);
      actual.forEach((a,k)=>near(a,expected[k]));
    });
    assert.equal(result.material_instance,'fabric');
  }
});
test('cloth pins follow animated bones; chunked export and unsplit preview equations agree through motion',()=>{
  const f=fixture();f.document.world.useGravity=true;
  const scene=createDeformableScene(f.document,f.geometry,f.bindings),compiled=compileDeformableScene(scene,'cloth_check',['v.a','v.b']);
  const raw=deformableProgram(scene),poses=f.posesFor();
  const a=simulateDeformableScene(scene,poses,compiled),b=simulateDeformableScene(scene,poses,{...compiled,...raw});
  assert.ok(compiled.frameSources.every((s:string)=>s.length<64000));
  assert.ok(![...compiled.names.values()].includes('v.a'));
  for(let i=0;i<75;i++){
    const pose=structuredClone(poses);pose.body.t.x=3*Math.sin(i/20);pose.cloth.t.x=pose.body.t.x;
    a.setPoses(pose);b.setPoses(pose);a.step(1/60);b.step(1/60);
    scene.points.forEach((p,j)=>['x','y','z'].forEach(k=>{
      near(a.scope.v[`dp${j}${k}`],b.scope.v[`dp${j}${k}`],1e-8);
      if(p.pin>=1&&a.scope.v.dsteps)near(a.scope.v[`dp${j}${k}`],a.scope.v[`da${j}${k}`],1e-7);
    }));
  }
});
test('hard pins render at the animated target on frames without a physics substep',()=>{
  const f=fixture(),scene=createDeformableScene(f.document,f.geometry,f.bindings),poses=f.posesFor();
  const sim=simulateDeformableScene(scene,poses),moved=structuredClone(poses);
  moved.body.t.x+=2;moved.cloth.t.x+=2;sim.setPoses(moved);sim.step(1/144);
  assert.equal(sim.scope.v.dsteps,0);
  scene.points.forEach((point,i)=>{
    if(point.pin>=1)near(sim.scope.v[`dr${i}x`],point.rest[0]+2);
  });
});
test('tension and compression damping respond to strain rather than grid direction',()=>{
  const run=(compression:number,tension:number)=>{
    const f=fixture(),c=f.config.cloth;c.subdivisionsU=1;c.subdivisionsV=1;c.edgePins.top=false;c.airDamping=0;c.collisions.enabled=false;
    c.stiffness={tension:0,compression:0,shear:0,bending:0};c.damping={tension,compression,shear:0,bending:0};
    const scene=createDeformableScene(f.document,f.geometry,f.bindings),sim=simulateDeformableScene(scene,f.posesFor());
    scene.points.forEach((point,i)=>sim.scope.v[`dv${i}x`]=point.rest[0]<0?2:-2);
    sim.step(1/40);return sim.scope.v.dv0x;
  };
  near(run(0,10),2);near(run(10,0),2*Math.exp(-10/40),1e-6);
});
test('unconstrained cloth free fall respects mass-independent gravity, frame rate and simulation speed',()=>{
  const run=(fps:number)=>{
    const f=fixture();f.document.world.useGravity=true;f.document.world.timeScale=.5;
    f.config.cloth.edgePins.top=false;f.config.cloth.airDamping=0;f.config.cloth.collisions.enabled=false;
    const scene=createDeformableScene(f.document,f.geometry,f.bindings),sim=simulateDeformableScene(scene,f.posesFor());
    for(let i=0;i<fps;i++)sim.step(1/fps);
    near(sim.scope.v.dv0y,-9.81*16*.5,1e-5);
    return sim.scope.v.dp0y;
  };
  near(run(30),run(144),1e-5);
});
test('actor model scale changes pixel conversion without changing world-space gravity',()=>{
  const f=fixture();f.document.world.useGravity=true;
  f.config.cloth.edgePins.top=false;f.config.cloth.airDamping=0;f.config.cloth.collisions.enabled=false;
  const scene=createDeformableScene(f.document,f.geometry,f.bindings),sim=simulateDeformableScene(scene,f.posesFor());
  sim.scope.q.model_scale=1/32;sim.step(0);
  for(let i=0;i<60;i++)sim.step(1/60);
  near(sim.scope.v.dv0y/32,-9.81,1e-5);
});
test('volumetric soft body has correctly oriented tetrahedra and maintains volume after deformation',()=>{
  const f=fixture(true);f.document.world.useGravity=false;
  const scene=createDeformableScene(f.document,f.geometry,f.bindings);
  assert.equal(scene.points.length,27);assert.equal(scene.tets.length,48);assert.equal(scene.tiles.length,24);
  near(scene.tets.reduce((v,t)=>v+t.volume,0),216);
  const sim=simulateDeformableScene(scene,f.posesFor());
  for(let i=0;i<30;i++)sim.step(1/60);
  scene.points.forEach((p,i)=>p.rest.forEach((n,k)=>near(sim.scope.v[`dp${i}${'xyz'[k]}`],k===2?-n:n)));
  sim.scope.v.dsleep=0;sim.scope.v.dquiet=0;
  scene.points.forEach((p,i)=>sim.scope.v[`dp${i}y`]=12+(p.rest[1]-12)*.6);
  for(let i=0;i<150;i++)sim.step(1/60);
  let volume=0;
  for(const tet of scene.tets){
    const p=tet.ids.map(i=>['x','y','z'].map(k=>sim.scope.v[`dp${i}${k}`]));
    const v=dot(cross(sub(p[1],p[0]),sub(p[2],p[0])),sub(p[3],p[0]))/6;
    assert.ok(v<0,`inverted tetrahedron in reflected simulation coordinates: ${v}`);volume+=v;
  }
  near(volume,-216,1);
  for(const transform of sim.transforms())for(const v of [...transform.position,...transform.rotation,...transform.scale])assert.ok(Number.isFinite(v));
});
test('pin zones follow explicit target bones and mixed scenes still require rigid collision geometry',()=>{
  const f=fixture();f.config.cloth.edgePins.top=false;
  const zone=createPinZoneObject('pin','top','body');zone.position=[0,-1,2.25];zone.scale=[8,2,2];zone.falloff=0;
  f.document.virtualObjects.push(zone);f.config.cloth.pinZoneIds=['pin'];
  const scene=createDeformableScene(f.document,f.geometry,f.bindings);
  assert.ok(scene.points.some(p=>p.pin===1&&p.bone==='body'));
  const rigid=createDefaultGroupPhysics('body');rigid.rigidBody.enabled=true;f.document.groups.body=rigid;
  assert.throws(()=>createPhysicsScene(f.document,f.geometry,f.bindings),/不包含方块/);
  delete f.document.groups.body;f.config.cloth.collisions.selfCollisions=true;
  assert.doesNotThrow(()=>createPhysicsScene(f.document,f.geometry,f.bindings));
});
test('cloth settles on fractional ground and wakes when support disappears, without a forced freeze timer',()=>{
  const f=fixture(false,'xz');f.config.cloth.edgePins.top=false;f.document.world.useGravity=true;
  f.document.world.virtualGround.enabled=true;f.document.world.virtualGround.heightY=2.5;
  const scene=createDeformableScene(f.document,f.geometry,f.bindings),sim=simulateDeformableScene(scene,f.posesFor());
  for(let i=0;i<600;i++)sim.step(1/60);
  assert.equal(sim.scope.v.dsleep,1);
  const before=sim.scope.v.dp0y;near(before,2.5+scene.points[0].radius,1e-4);
  scene.document.world.virtualGround.enabled=false;
  for(let i=0;i<30;i++)sim.step(1/60);
  assert.equal(sim.scope.v.dsleep,0);assert.ok(sim.scope.v.dp0y<before-1);
});
test('cloth lands on the same centered terrain cell as the viewport at negative model Z',()=>{
  const f=fixture(false,'xz'),g=f.document.world.virtualGround;
  f.config.cloth.edgePins.top=false;f.document.world.useGravity=true;
  Object.assign(g,{enabled:true,mode:'terrain',heightY:-64,bounciness:0});
  Object.assign(g.terrain,{seed:732,amplitude:12,scale:5,roughness:.45});
  // Fit the whole sheet inside model cell (0,-2), whose top is at Y=0.
  f.geometry.bones[1].cubes[0].origin[2]=-36.5;
  const scene=createDeformableScene(f.document,f.geometry,f.bindings),sim=simulateDeformableScene(scene,f.posesFor());
  for(let i=0;i<240;i++)sim.step(1/60);
  near(sim.scope.v.dbasex,.5);near(sim.scope.v.dbasez,.5);
  scene.points.forEach((point,i)=>near(sim.scope.v[`dp${i}y`],point.radius,1e-4));
});
test('animated oriented boxes push cloth and wake an otherwise resting sheet',()=>{
  const f=fixture(false,'xz');f.config.cloth.edgePins.top=false;
  const collision=createDefaultGroupPhysics('body');collision.collision.enabled=true;f.document.groups.body=collision;
  f.geometry.bones[0].cubes=[{origin:[-4,0,1],size:[8,8,11],uv:[0,0]}];
  const scene=createDeformableScene(f.document,f.geometry,f.bindings),poses=f.posesFor(),sim=simulateDeformableScene(scene,poses);
  for(let i=0;i<80;i++)sim.step(1/60);assert.equal(sim.scope.v.dsleep,1);
  const y=sim.scope.v.dp5y;
  for(let i=0;i<30;i++){
    const moved=structuredClone(poses);moved.body.t.y+=i*.08;
    sim.setPoses(moved);sim.step(1/60);
  }
  assert.equal(sim.scope.v.dsleep,0);assert.ok(sim.scope.v.dp5y>y+.5);
});
test('deformable terrain material uses the configured restitution and friction',()=>{
  const run=(bounce:number,friction:number)=>{
    const f=fixture(false,'xz');f.config.cloth.edgePins.top=false;f.config.cloth.airDamping=0;
    f.document.world.virtualGround.enabled=true;f.document.world.virtualGround.bounciness=bounce;f.document.world.virtualGround.friction=friction;
    const scene=createDeformableScene(f.document,f.geometry,f.bindings),sim=simulateDeformableScene(scene,f.posesFor());
    scene.points.forEach((point,i)=>{sim.scope.v[`dp${i}y`]=point.radius+.01;sim.scope.v[`dv${i}y`]=-20;sim.scope.v[`dv${i}x`]=8;});
    sim.step(1/40);
    return [sim.scope.v.dv0x,sim.scope.v.dv0y];
  };
  near(run(0,0)[1],0);near(run(.5,0)[1],10,1e-5);
  assert.ok(run(0,5)[0]<run(0,0)[0]);
});
test('soft-body mass is per group, speed zero suspends simulation, and volume preservation can be disabled',()=>{
  const f=fixture(true);f.geometry.bones[1].cubes.push({...structuredClone(f.geometry.bones[1].cubes[0]),origin:[8,9,2]});
  f.config.softBody.speed=0;f.config.softBody.useGoal=true;f.document.world.useGravity=true;
  const scene=createDeformableScene(f.document,f.geometry,f.bindings),sim=simulateDeformableScene(scene,f.posesFor());
  near(scene.points.reduce((sum,p)=>sum+p.mass,0),f.config.softBody.mass);
  const before=scene.points.map((_,i)=>sim.scope.v[`dp${i}y`]);
  for(let i=0;i<50;i++)sim.step(1/60);
  scene.points.forEach((_,i)=>near(sim.scope.v[`dp${i}y`],before[i]));
  f.config.softBody.speed=1;f.config.softBody.volumeStiffness=0;f.config.softBody.useEdges=false;
  assert.equal(createDeformableScene(f.document,f.geometry,f.bindings).links.length,0);
});
test('cloth and soft bodies can share a program without sharing state or losing their own step settings',()=>{
  const f=fixture();f.config.cloth.edgePins.top=false;f.config.cloth.collisions.enabled=false;
  const soft=createDefaultGroupPhysics('soft');soft.softBody.enabled=true;soft.softBody.useGoal=false;soft.softBody.subdivisions=1;
  soft.softBody.speed=.5;f.document.groups.soft=soft;f.document.world.useGravity=true;
  f.geometry.bones.push({name:'jelly',pivot:[10,15,0],cubes:[{origin:[8,13,-2],size:[4,4,4],uv:[0,0]}]});
  f.bindings.push({uuid:'soft',name:'jelly',path:'["jelly"]'});
  const scene=createDeformableScene(f.document,f.geometry,f.bindings),sim=simulateDeformableScene(scene,f.posesFor());
  for(let i=0;i<60;i++)sim.step(1/60);
  const id=scene.points.findIndex(p=>p.owner===1);
  near(sim.scope.v[`dv${id}y`],-9.81*16*.5,1e-5);
  assert.ok(sim.scope.v.dv0y < sim.scope.v[`dv${id}y`]);
});
test('deformable force fields follow parent bones and enforce a hard maximum range at zero falloff power',()=>{
  const f=fixture(),field=createForceFieldObject('field','field','wind');
  field.parentGroupUuid='body';field.position=[0,0,0];field.strength=8;field.noiseAmount=0;
  f.document.virtualObjects.push(field);
  f.config.cloth.edgePins.top=false;f.config.cloth.collisions.enabled=false;f.config.cloth.airDamping=0;
  const scene=createDeformableScene(f.document,f.geometry,f.bindings),poses=f.posesFor(),sim=simulateDeformableScene(scene,poses);
  const initial=sim.scope.v.dfield0px;
  const moved=structuredClone(poses);moved.body.t.x+=2;moved.cloth.t.x+=2;
  sim.setPoses(moved);sim.step(1/60);
  near(sim.scope.v.dfield0px,initial+2,1e-5);

  const outside=fixture(),bounded=createForceFieldObject('bounded','bounded','wind');
  bounded.position=[0,16,0];bounded.strength=40;bounded.flow=1;bounded.noiseAmount=0;
  bounded.useMaxDistance=true;bounded.maxDistance=.01;bounded.falloffPower=0;
  outside.document.virtualObjects.push(bounded);
  outside.config.cloth.edgePins.top=false;outside.config.cloth.collisions.enabled=false;outside.config.cloth.airDamping=0;
  const boundedScene=createDeformableScene(outside.document,outside.geometry,outside.bindings);
  const boundedSim=simulateDeformableScene(boundedScene,outside.posesFor());
  for(let i=0;i<3;i++)boundedSim.step(1/20);
  boundedScene.points.forEach((_,i)=>{
    for(const axis of 'xyz')near(boundedSim.scope.v[`dv${i}${axis}`],0,1e-9);
  });
});
test('deformable drag uses stable exponential damping at the maximum configured field strength',()=>{
  const f=fixture(),field=createForceFieldObject('drag','drag','drag');
  field.strength=100;field.useMaxDistance=false;
  f.document.virtualObjects.push(field);
  f.config.cloth.edgePins.top=false;f.config.cloth.collisions.enabled=false;f.config.cloth.airDamping=0;
  const scene=createDeformableScene(f.document,f.geometry,f.bindings),sim=simulateDeformableScene(scene,f.posesFor());
  scene.points.forEach((_,i)=>sim.scope.v[`dv${i}x`]=100);
  sim.step(1/20);
  near(sim.scope.v.dv0x,100*Math.exp(-5),1e-5);
  assert.ok(sim.scope.v.dv0x>=0&&sim.scope.v.dv0x<1,`drag should reduce speed without reversing it: ${sim.scope.v.dv0x}`);
});
test('turbulence size changes the deterministic spatial sample without introducing random-state drift',()=>{
  const run=(size:number)=>{
    const f=fixture(),field=createForceFieldObject('turbulence','turbulence','turbulence');
    field.strength=7;field.seed=13;field.turbulenceSize=size;field.useMaxDistance=false;
    f.document.virtualObjects.push(field);
    f.config.cloth.edgePins.top=false;f.config.cloth.collisions.enabled=false;f.config.cloth.airDamping=0;
    const scene=createDeformableScene(f.document,f.geometry,f.bindings),sim=simulateDeformableScene(scene,f.posesFor());
    sim.step(1/20);return ['x','y','z'].map(axis=>sim.scope.v[`dv0${axis}`]);
  };
  const a=run(1),b=run(10),repeat=run(1);
  assert.notDeepEqual(a,b);
  a.forEach((value,i)=>near(value,repeat[i],1e-10));
});
test('small authored cloth and volume fixtures normalize and compile bounded reusable kernels',t=>{
  for(const name of ['cloth','soft_body']){
    const {document,geometry,bindings,config}=fixture(name==='soft_body');
    config.softBody.subdivisions=2;
    const scene=createDeformableScene(document,geometry,bindings),program=compileDeformableScene(scene,'demo_'+name);
    const text=JSON.stringify(program.computeAnimations),unique=Object.keys(program.computeAnimations).length;
    assert.ok(text.length<500000,`unnecessarily large generated program: ${text.length}`);
    assert.ok(program.frameSources.every((s:string)=>s.length<64000));
    assert.ok(unique<program.computeOrder.length/3);
    assert.ok(geometry.bones.flatMap((b:any)=>b.cubes??[]).length<=2);
    t.diagnostic(`${name}: ${scene.points.length} particles, ${scene.tiles.length*3} helpers, ${unique} compute kernels, ${text.length} source characters`);
  }
});
test('enabling cloth on a parent bone includes unconfigured child bones and stitches touching segments',()=>{
  const doc=createDefaultProjectDocument();
  const g=createDefaultGroupPhysics('hair_back');
  g.cloth.enabled=true;g.cloth.subdivisionsU=2;g.cloth.subdivisionsV=2;
  g.cloth.edgePins.top=true;
  doc.groups.hair_back=g;
  const geom={
    description:{identifier:'geometry.hair_chain',texture_width:64,texture_height:64},
    bones:[
      {name:'hair_back',pivot:[0,24,0],cubes:[{origin:[-4,20,0],size:[8,4,0],uv:[0,0]}]},
      {name:'hair_back_bend_0',parent:'hair_back',pivot:[0,20,0],cubes:[{origin:[-4,16,0],size:[8,4,0],uv:[0,4]}]},
      {name:'hair_back_bend_1',parent:'hair_back_bend_0',pivot:[0,16,0],cubes:[{origin:[-4,12,0],size:[8,4,0],uv:[0,8]}]}
    ]
  };
  const bindings=[
    {uuid:'hair_back',name:'hair_back',path:'hair_back'},
    {uuid:'bend_0',name:'hair_back_bend_0',path:'hair_back/hair_back_bend_0'},
    {uuid:'bend_1',name:'hair_back_bend_1',path:'hair_back/hair_back_bend_0/hair_back_bend_1'}
  ];
  const scene=createDeformableScene(doc,geom,bindings);
  assert.ok(scene.hiddenBones.has('hair_back'));
  assert.ok(scene.hiddenBones.has('hair_back_bend_0'));
  assert.ok(scene.hiddenBones.has('hair_back_bend_1'));
  assert.equal(scene.points.length,27);
  // Stitched links keep the bottom chain attached to the top pinned bone under gravity.
  assert.ok(scene.links.some(l=>l.length===0));
  const sim=simulateDeformableScene(scene,{
    hair_back:{t:{x:0,y:24,z:0},r:{x:0,y:0,z:0},s:{x:1,y:1,z:1}},
    hair_back_bend_0:{t:{x:0,y:20,z:0},r:{x:0,y:0,z:0},s:{x:1,y:1,z:1}},
    hair_back_bend_1:{t:{x:0,y:16,z:0},r:{x:0,y:0,z:0},s:{x:1,y:1,z:1}}
  });
  for(let i=0;i<60;i++)sim.step(1/60);
  // Bottom point of hair_back_bend_1 stays suspended near y=12 rather than falling to ground y=0.
  const lowestY=Math.min(...scene.points.map((_,i)=>sim.scope.v[`dr${i}y`]));
  assert.ok(lowestY>8,`expected bottom of hair chain to stay suspended, got ${lowestY}`);
});

