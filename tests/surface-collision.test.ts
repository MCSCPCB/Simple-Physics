import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createDefaultProjectDocument,createDefaultGroupPhysics} from '../src/presets/physics-presets';
import {createDeformableScene, type DeformableScene} from '../src/runtime/deformable-geometry';
import {compileDeformableScene,deformableProgram,simulateDeformableScene} from '../src/runtime/deformable';
import {boneFrames,toWorld,quaternionEuler} from '../src/runtime/ragdoll/rig.js';
import {rotate,modelRotation,add} from '../src/runtime/ragdoll/core/math.mjs';
import {surfaceCollisionProgram} from '../src/runtime/surface-collision';
import {executor} from '../src/runtime/ragdoll/preview/evaluator.js';

function posesFor(geometry:any) {
  const frames=boneFrames(geometry);
  return Object.fromEntries(geometry.bones.map((bone:any)=>{
    const p=toWorld(frames.get(bone.name),bone.pivot),r=quaternionEuler(frames.get(bone.name).q);
    return [bone.name,{t:{x:p[0],y:p[1],z:p[2]},r:{x:r[0],y:r[1],z:r[2]},s:{x:1,y:1,z:1}}];
  }));
}
function fixture() {
  const document=createDefaultProjectDocument();
  document.world.virtualGround.enabled=false;document.world.useGravity=false;
  const cloth=createDefaultGroupPhysics('sheet'),box=createDefaultGroupPhysics('body');
  cloth.cloth.enabled=true;cloth.cloth.subdivisionsU=1;cloth.cloth.subdivisionsV=1;cloth.cloth.edgePins.top=false;
  box.collision.enabled=true;document.groups={sheet:cloth,body:box};
  const geometry:any={description:{identifier:'geometry.surface_test',texture_width:16,texture_height:16},bones:[
    {name:'body',pivot:[0,0,0],cubes:[{origin:[-1,1,-1],size:[2,2,2],uv:[0,0]}]},
    {name:'sheet',pivot:[0,2,0],cubes:[{origin:[-5,0,0],size:[10,4,0],uv:[0,0]}]}
  ]};
  const bindings=['body','sheet'].map(name=>({name,uuid:name,path:JSON.stringify([name])}));
  return {document,cloth,box,geometry,bindings};
}
function contains(sim:any,j:number,model:number[],inset=0) {
  // Default preview actor: world X/Y match model, world Z is reflected.
  const v=sim.scope.v,world=[model[0],model[1],-model[2]];
  return [0,1,2].every(k=>{
    const local=['x','y','z'].reduce((s,a,l)=>s+(world[l]-v[`dct${j}${a}`])*v[`dcr${j}${l}${k}`],0);
    return Math.abs(local)<v[`dch${j}${['x','y','z'][k]}`]-inset-1e-5;
  });
}
function penetrations(scene:DeformableScene,sim:any,collider:number,inset=0) {
  const transforms=new Map(sim.transforms().map((t:any)=>[t.bone,t]));
  let count=0;
  for(const tile of scene.tiles){
    const outer:any=transforms.get(tile.bones[0]),middle:any=transforms.get(tile.bones[1]),inner:any=transforms.get(tile.bones[2]);
    for(let u=0;u<=8;u++)for(let v=0;v<=8;v++)for(const z of tile.cube.size[2]?[0,1]:[.5]){
      const local=[u/8,v/8,z].map((f,k)=>tile.cube.origin[k]+tile.cube.size[k]*f-tile.pivot[k]);
      const a=rotate(modelRotation(inner.rotation),local).map((n:number,k:number)=>n*middle.scale[k]);
      const model=add(add(tile.pivot,outer.position),rotate(modelRotation(outer.rotation),a));
      if(contains(sim,collider,model,inset))count++;
    }
  }
  return count;
}

test('box contact blocks the fitted surface even when every grid point is already outside',()=>{
  const f=fixture(),scene=createDeformableScene(f.document,f.geometry,f.bindings),poses=posesFor(f.geometry);
  const sim=simulateDeformableScene(scene,poses);
  assert.ok(scene.points.every(p=>!contains(sim,0,p.rest)));
  assert.ok(penetrations(scene,sim,0)>0,'fixture must reproduce a face-only collision');
  sim.step(1/40);
  assert.equal(penetrations(scene,sim,0),0);
  assert.ok(scene.points.every((_,i)=>sim.scope.v[`dtouch${i}`]));
});

test('surface contacts include seam overlap, thickness, transformed boxes, and preview/export parity',()=>{
  const f=fixture();f.geometry.bones[0].rotation=[17,31,22];f.geometry.bones[1].cubes[0].size[2]=.4;
  f.cloth.cloth.subdivisionsU=2;f.cloth.cloth.subdivisionsV=2;
  const scene=createDeformableScene(f.document,f.geometry,f.bindings),poses=posesFor(f.geometry);
  const compiled=compileDeformableScene(scene,'surface'),raw=deformableProgram(scene);
  const a=simulateDeformableScene(scene,poses,compiled),b=simulateDeformableScene(scene,structuredClone(poses),{...compiled,...raw});
  for(let frame=0;frame<40;frame++){
    poses.body.t.z=Math.sin(frame/25)*1.3;poses.body.r.y=31+frame*.3;
    a.setPoses(poses);b.setPoses(poses);a.step(1/60);b.step(1/60);
    for(let i=0;i<scene.points.length;i++)for(const axis of ['x','y','z'])
      assert.ok(Math.abs(a.scope.v[`dp${i}${axis}`]-b.scope.v[`dp${i}${axis}`])<1e-6);
    if(frame>1)assert.equal(penetrations(scene,a,0,.05),0,`frame ${frame}`);
  }
  assert.ok(compiled.frameSources.every(s=>s.length<64000));
});

test('disabled, filtered, and hidden object colliders do not produce surface response',()=>{
  for(const mode of ['disabled','object','exclude','reverse','mask','hidden']){
    const f=fixture();
    if(mode==='disabled')f.cloth.cloth.collisions.enabled=false;
    if(mode==='object')f.cloth.cloth.collisions.objectCollisions=false;
    if(mode==='exclude')f.cloth.interactions.excludeGroups=['body'];
    if(mode==='reverse')f.box.interactions.excludeGroups=['sheet'];
    if(mode==='mask')f.box.interactions.collisionCollections=[2];
    const scene=createDeformableScene(f.document,f.geometry,f.bindings),poses=posesFor(f.geometry),raw=deformableProgram(scene);
    if(mode==='hidden')poses.body.s={x:0,y:0,z:0};
    else assert.ok(!JSON.stringify(raw.phases.solve).includes('t.stile'),mode);
    const sim=simulateDeformableScene(scene,poses);sim.step(1/40);
    for(let i=0;i<scene.points.length;i++)for(const [j,axis] of ['x','y','z'].entries())
      assert.ok(Math.abs(sim.scope.v[`dr${i}${axis}`]-scene.points[i].rest[j])<1e-6,mode);
  }
});

test('surface projection respects inverse masses, hard pins, and per-particle correction limits',()=>{
  for(const pinned of [false,true])for(const capped of [false,true]){
    const f=fixture();f.cloth.interactions.maxCorrection=capped?.02:0;
    const scene=createDeformableScene(f.document,f.geometry,f.bindings),program=compileDeformableScene(scene,'weights');
    const sim=simulateDeformableScene(scene,posesFor(f.geometry),program),ids=scene.tiles[0].ids;
    // The upper edge is outside the obstacle; the bottom edge can move.
    const mass=scene.points.map((_,i)=>pinned&&ids.slice(0,2).includes(i)?0:1+i*.4);
    const compile=executor(),solve=compile(surfaceCollisionProgram(scene,program.boneIndex,mass).flat(Infinity));
    compile.prepare(sim.scope);
    // Moving the lower edge past y=3.56 at a .02 cap needs >178 passes.
    for(let iteration=0;iteration<320;iteration++){
      const old=scene.points.map((_,i)=>['x','y','z'].map(a=>sim.scope.v[`dp${i}${a}`]));
      compile.resetTemps(sim.scope);solve(sim.scope);
      for(let i=0;i<scene.points.length;i++){
        const distance=Math.hypot(...['x','y','z'].map((a,k)=>sim.scope.v[`dp${i}${a}`]-old[i][k]));
        if(!mass[i])assert.equal(distance,0);
        if(capped)assert.ok(distance<=.080001,`four corner projections, each <= .02; actual ${distance}`);
      }
    }
    // Recompute only the existing output transforms, without integrating again.
    const finish=compile(program.phases.finish);compile.resetTemps(sim.scope);finish(sim.scope);
    assert.equal(penetrations(scene,sim,0,.05),0,`pinned=${pinned}, capped=${capped}`);
  }
});

test('animated pin release restores surface contact without relocating a hard pin beforehand',()=>{
  const f=fixture();f.cloth.cloth.edgePins.top=true;
  // Top edge inside the box, bottom edge outside: deliberately conflicting binding.
  f.geometry.bones[1].cubes[0]={origin:[-.5,-2,0],size:[1,4,0],uv:[0,0]};
  f.document.tracks.push({target:'sheet',property:'pin',enabled:true,loop:false,
    keyframes:[{time:0,value:1},{time:.2,value:1},{time:.225,value:0}]});
  const scene=createDeformableScene(f.document,f.geometry,f.bindings),sim=simulateDeformableScene(scene,posesFor(f.geometry));
  const pins=scene.points.flatMap((p,i)=>p.pin>=1?[i]:[]);
  for(let step=0;step<6;step++){
    sim.step(1/40);
    for(const i of pins)for(const a of ['x','y','z'])assert.equal(sim.scope.v[`dp${i}${a}`],sim.scope.v[`da${i}${a}`]);
  }
  for(let step=0;step<30;step++)sim.step(1/40);
  assert.ok(pins.every(i=>sim.scope.v[`dmass${i}`]>0));
  assert.equal(penetrations(scene,sim,0,.05),0);
});

function alex(collisionBones=['head','upper']) {
  const model=JSON.parse(fs.readFileSync('examples/alex/alex.bbmodel','utf8'));
  const elements=new Map<string,any>(model.elements.map((c:any)=>[c.uuid,c]));
  const geometry:any={description:{identifier:'geometry.alex',texture_width:64,texture_height:64},bones:[]},bindings:any[]=[];
  const walk=(group:any,parent?:string,path:string[]=[])=>{
    const names=[...path,group.name];bindings.push({uuid:group.uuid,name:group.name,path:JSON.stringify(names)});
    const rotation=(r:number[]=[0,0,0])=>[r[0],r[1],-r[2]];
    geometry.bones.push({name:group.name,parent,pivot:[-group.origin[0],group.origin[1],group.origin[2]],rotation:rotation(group.rotation),
      cubes:group.children.filter((c:any)=>typeof c==='string').map((id:string)=>{
        const c=elements.get(id)!;
        return {origin:[-c.to[0],c.from[1],c.from[2]],size:c.to.map((n:number,k:number)=>n-c.from[k]),uv:[0,0],
          pivot:[-c.origin[0],c.origin[1],c.origin[2]],rotation:rotation(c.rotation)};
      })});
    group.children.filter((c:any)=>typeof c!=='string').forEach((c:any)=>walk(c,group.name,names));
  };
  model.outliner.forEach((g:any)=>walk(g));
  const document=createDefaultProjectDocument();document.world.virtualGround.enabled=false;
  const id=(name:string)=>bindings.find(b=>b.name===name)!.uuid;
  const hair=createDefaultGroupPhysics(id('hair_back'));document.groups[hair.groupUuid]=hair;
  hair.cloth.enabled=true;hair.cloth.subdivisionsU=2;hair.cloth.subdivisionsV=2;hair.cloth.edgePins.targetGroupUuid=id('head');
  for(const name of collisionBones){
    const c=createDefaultGroupPhysics(id(name));c.collision.enabled=true;document.groups[c.groupUuid]=c;
  }
  return {document,geometry,bindings,hair};
}

test('Alex parent-only upper/lower collision includes signed cubes within source budget',t=>{
  const f=alex(['upper','lower']),scene=createDeformableScene(f.document,f.geometry,f.bindings);
  // Two deliberately negative-depth cubes now participate in collision too.
  assert.equal(scene.colliders.length,48);
  for(const bone of ['head','upper','lower','waist_wear','waist_left_0','waist_right_1','leg_left_0','leg_right_bend'])
    assert.ok(scene.colliders.some(c=>c.bone===bone),`missing ${bone}`);
  assert.ok(!scene.colliders.some(c=>c.bone.startsWith('hair_back')));
  const program=compileDeformableScene(scene,'alex_inherited'),sim=simulateDeformableScene(scene,posesFor(f.geometry),program);
  assert.equal(scene.points.length,45);assert.equal(scene.tiles.length*3,60);
  for(let frame=0;frame<30;frame++){
    const animated=structuredClone(f.geometry);
    animated.bones.find((b:any)=>b.name==='lower').rotation=[0,frame*.5,0];
    const poses=posesFor(animated);sim.setPoses(poses);sim.step(1/60);
    const frames=boneFrames(animated);
    for(let j=0;j<scene.colliders.length;j++){
      const c=scene.colliders[j],bone=animated.bones.find((b:any)=>b.name===c.bone);
      const center=toWorld(frames.get(c.bone),add(bone.pivot,c.center));
      for(const [k,a]of ['x','y','z'].entries())
        assert.ok(Math.abs(sim.scope.v[`dct${j}${a}`]-center[k]*(k===2?-1:1))<1e-6,`${c.bone} frame ${frame}`);
    }
    scene.points.forEach((p,i)=>{
      for(const a of ['x','y','z']){
        assert.ok(Number.isFinite(sim.scope.v[`dp${i}${a}`]));
        if(p.pin>=1)assert.ok(Math.abs(sim.scope.v[`dp${i}${a}`]-sim.scope.v[`da${i}${a}`])<1e-6);
      }
    });
  }
  const source=JSON.stringify(program.computeAnimations).length;
  assert.ok(source<600000,`source budget ${source}`);
  assert.ok(program.frameSources.every(s=>s.length<64000));
  t.diagnostic(`Alex upper+lower: ${scene.colliders.length} colliders, ${scene.points.length} particles, ${scene.tiles.length*3} helpers, ${source} compute source characters`);
});

test('Alex 2x2 hair resists a moving torso without adding particles or moving embedded hard pins',t=>{
  const f=alex(),scene=createDeformableScene(f.document,f.geometry,f.bindings),poses=posesFor(f.geometry);
  const program=compileDeformableScene(scene,'alex_surface'),sim=simulateDeformableScene(scene,poses,program);
  const torso=scene.colliders.findIndex(c=>c.bone==='upper'),head=scene.colliders.findIndex(c=>c.bone==='head');
  assert.equal(scene.points.length,45);assert.equal(scene.tiles.length,20);
  const pins=scene.points.flatMap((p,i)=>p.pin>=1?[i]:[]);
  assert.equal(pins.length,3);assert.ok(pins.every(i=>contains(sim,head,scene.points[i].rest)));
  let worst=0;
  for(let frame=0;frame<150;frame++){
    poses.upper.t.z=3*Math.sin(frame/150*Math.PI);
    poses.upper.r.y=12*Math.sin(frame/150*Math.PI);
    sim.setPoses(poses);sim.step(1/60);
    worst=Math.max(worst,penetrations(scene,sim,torso,.32));
    for(const i of pins)for(const a of ['x','y','z'])
      assert.ok(Math.abs(sim.scope.v[`dp${i}${a}`]-sim.scope.v[`da${i}${a}`])<1e-6);
  }
  assert.equal(worst,0,`rendered torso penetrations: ${worst}`);
  assert.ok(program.frameSources.every(s=>s.length<64000));
  const source=JSON.stringify(program.computeAnimations).length;
  assert.ok(source<500000,`source budget ${source}`);
  t.diagnostic(`Alex: ${scene.points.length} particles, ${scene.tiles.length*3} helpers, ${source} compute source characters`);
});

test('Alex hair surface blocks the torso under an inward impulse and animated vertical motion',()=>{
  const f=alex(),scene=createDeformableScene(f.document,f.geometry,f.bindings),program=compileDeformableScene(scene,'alex_motion');
  const torso=scene.colliders.findIndex(c=>c.bone==='upper'),rest=posesFor(f.geometry);
  for(const mode of ['impulse','motion']){
    const poses=structuredClone(rest),sim=simulateDeformableScene(scene,poses,program);
    if(mode==='impulse')scene.points.forEach((p,i)=>{if(p.pin<1)sim.scope.v[`dv${i}z`]=35;});
    let worst=0;
    for(let frame=0;frame<150;frame++){
      if(mode==='motion'){
        const time=frame/60;
        for(const name of Object.keys(poses)){
          poses[name].t.y=rest[name].t.y+1.1*Math.cos(time*2*Math.PI/.3);
          poses[name].t.z=rest[name].t.z+Math.sin(time*2*Math.PI/.9);
        }
      }
      sim.setPoses(poses);sim.step(1/60);
      worst=Math.max(worst,penetrations(scene,sim,torso,.32));
    }
    assert.equal(worst,0,`${mode}: ${worst} penetrating render samples`);
  }
});
