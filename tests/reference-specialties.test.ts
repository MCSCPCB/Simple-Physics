import {test} from 'node:test';
import assert from 'node:assert/strict';
import {capeFixture,posesFor} from './performance-fixtures';
import {compileDeformableScene,simulateDeformableScene} from '../src/runtime/deformable';
import {attachedSurfaceProgram} from '../src/runtime/surface-collision';
import {frameTerrainCache} from '../src/runtime/deformable-cache';
import {executor} from '../src/runtime/ragdoll/preview/evaluator.js';
import {testMath} from '../src/runtime/ragdoll/core/program.mjs';
import {rotate,modelRotation,add} from '../src/runtime/ragdoll/core/math.mjs';
import {createDefaultGroupPhysics} from '../src/presets/physics-presets';
import {expressionCompactor} from '../src/runtime/expression-compact';
import {parseExpression} from '../src/runtime/ragdoll/core/parse.mjs';

test('reference expression compaction preserves grouping, branches and full coefficient precision',()=>{
  const compact=expressionCompactor();
  for(const value of ['v.a+(v.b+v.c)','(v.a-v.b)-(-v.c)','v.a/(v.b/v.c)',
    '(v.a?v.b:v.c)?v.d:v.e','(v.a??0)+(v.b??1)','0.12345678901234*(v.a+v.b)',
    "q.bone_orientation_trs('bone--name')"]){
    assert.deepEqual(parseExpression(compact(value)),parseExpression(value));
  }
});

function attachedCape() {
  const f=capeFixture();
  f.document.world.substepsPerFrame=3;f.document.world.solverIterations=2;
  f.wind.enabled=false;f.body.collision.thicknessOuter=0;
  Object.assign(f.cape.cloth,{qualitySteps:2,airDamping:2});
  Object.assign(f.cape.cloth.stiffness,{tension:10000,compression:10000,shear:0,bending:0});
  Object.assign(f.cape.cloth.damping,{tension:0,compression:0,shear:0,bending:0});
  f.cape.cloth.collisions.distanceMin=.5/16;
  f.geometry.bones[0].cubes[0]={origin:[-4,12,-2],size:[8,12,4],uv:[0,0]};
  f.geometry.bones[1].cubes[0]={origin:[-5,8,2],size:[10,16,1],uv:[0,0]};
  return f;
}
function penetration(scene:any,sim:any) {
  const transforms=new Map(sim.transforms().map((t:any)=>[t.bone,t])),v=sim.scope.v;
  let count=0;
  for(const tile of scene.tiles){
    const [a,b,c]:any[]=tile.bones.map((n:string)=>transforms.get(n));
    for(const u of [0,.25,.5,.75,1])for(const w of [0,.25,.5,.75,1])for(const z of [0,1]){
      const local=[u,w,z].map((f,k)=>tile.cube.origin[k]+tile.cube.size[k]*f-tile.pivot[k]);
      const scaled=rotate(modelRotation(c.rotation),local).map((n:number,k:number)=>n*b.scale[k]);
      const model=add(add(tile.pivot,a.position),rotate(modelRotation(a.rotation),scaled));
      const world=[model[0],model[1],-model[2]];
      if([0,1,2].every(k=>Math.abs(['x','y','z'].reduce((s,axis,r)=>
        s+(world[r]-v[`dct0${axis}`])*v[`dcr0${r}${k}`],0))<v[`dch0${['x','y','z'][k]}`]-.015))count++;
    }
  }
  return count;
}

test('attached cloth keeps hard pins and fitted surfaces outside the torso during motion',()=>{
  const f=attachedCape(),scene=f.scene(),program=compileDeformableScene(scene,'attached');
  const masses=scene.points.map(p=>p.pin>=1?0:1/p.mass);
  assert.ok(attachedSurfaceProgram(scene,new Map([['body',0],['cape',1]]),masses)[0]);
  const poses=posesFor(f.geometry),sim=simulateDeformableScene(scene,poses,program);
  for(let frame=0;frame<150;frame++){
    poses.body.r.x=Math.sin(frame*.04)*30;
    sim.setPoses(poses);sim.step(1/60);
    for(const [i,p] of scene.points.entries())if(p.pin>=1)for(const axis of ['x','y','z'])
      assert.ok(Math.abs(sim.scope.v[`dp${i}${axis}`]-sim.scope.v[`da${i}${axis}`])<1e-8);
    if(frame%5===0)assert.equal(penetration(scene,sim),0,`frame ${frame}`);
  }
});

test('support-face selection is geometric and retains other colliders and animated pins',()=>{
  const f=attachedCape(),scene=f.scene(),index=new Map([['body',0],['cape',1]]);
  const masses=scene.points.map(p=>p.pin>=1?0:1/p.mass);
  assert.ok(attachedSurfaceProgram(scene,index,masses)[0]);
  assert.equal(attachedSurfaceProgram(scene,index,masses.map((m,i)=>m===0?`v.mass${i}`:m))[0],undefined);
  const obstruction=createDefaultGroupPhysics('obstacle');obstruction.collision.enabled=true;
  f.document.groups.obstacle=obstruction;
  f.geometry.bones.push({name:'obstacle',pivot:[0,0,0],cubes:[{origin:[-3,10,2],size:[6,2,3],uv:[0,0]}]});
  f.bindings.push({uuid:'obstacle',name:'obstacle',path:'obstacle'});
  const withObstacle=f.scene();
  assert.equal(withObstacle.colliders.length,2);
  const support=attachedSurfaceProgram(withObstacle,index,masses)[0];
  assert.ok(support);assert.equal(support.exclusive,false);
  assert.equal(withObstacle.colliders[support.collider].bone,'body');
});

test('elapsed-time translation wakes settled cloth and produces inertia instead of carrying a frozen shape',()=>{
  const f=attachedCape();f.document.world.useGravity=false;
  const scene=f.scene(),poses=posesFor(f.geometry),sim=simulateDeformableScene(scene,poses);
  for(let i=0;i<180&&!sim.scope.v.dsleep;i++)sim.step(1/60);
  assert.equal(sim.scope.v.dsleep,1);
  const before=scene.points.map((_,i)=>sim.scope.v[`dp${i}x`]);
  poses.body.t.x+=1;poses.cape.t.x+=1;sim.setPoses(poses);sim.step(1/60);
  assert.equal(sim.scope.v.dsleep,0);
  assert.ok(scene.points.some((p,i)=>p.pin===0&&Math.abs(sim.scope.v[`dp${i}x`]-before[i]-1)>.01));
});

test('terrain cache checks full coordinates, negative hashes, frame changes and replaced cells',()=>{
  let queries=0;
  const cells=new Map<string,number>(),v:any={dcellstamp:1};
  for(let i=0;i<8;i++)v[`dcell${i}stamp`]=0;
  const scope:any={v,t:{},q:{solid:(x:number,y:number,z:number)=>{queries++;return cells.get(`${x},${y},${z}`)??0;}},c:{},math:testMath};
  const run=executor()(frameTerrainCache('q.solid(t.blockx,t.blocky,t.blockz)'));
  const sample=(x:number,y:number,z:number)=>{scope.t={blockx:x,blocky:y,blockz:z};run(scope);return scope.t.solid;};
  cells.set('-1,0,0',1);assert.equal(sample(-1,0,0),1);assert.equal(sample(-1,0,0),1);assert.equal(queries,1);
  assert.equal(sample(7,0,0),0);assert.equal(sample(-1,0,0),1);assert.equal(queries,3);
  cells.delete('-1,0,0');v.dcellstamp++;assert.equal(sample(-1,0,0),0);assert.equal(queries,4);
  cells.set('-1,0,0',1);v.dcellstamp++;assert.equal(sample(-1,0,0),1);
});

test('terrain stamp wrap cannot revive old cached occupancy',()=>{
  const f=attachedCape(),scene=f.scene(),sim=simulateDeformableScene(scene,posesFor(f.geometry));
  sim.scope.v.dcellstamp=65535;
  for(let i=0;i<8;i++){sim.scope.v[`dcell${i}stamp`]=1;sim.scope.v[`dcell${i}s`]=1;}
  sim.step(0);
  assert.equal(sim.scope.v.dcellstamp,1);
  for(let i=0;i<8;i++)assert.equal(sim.scope.v[`dcell${i}stamp`],0);
});

test('zero-substep cloth output reuses only unchanged tile fits and still updates animated pins',()=>{
  const f=attachedCape(),scene=f.scene(),poses=posesFor(f.geometry),sim=simulateDeformableScene(scene,poses);
  sim.step(1/60);const before=sim.transforms();
  poses.body.t.x+=.2;poses.cape.t.x+=.2;sim.setPoses(poses);sim.step(0);
  assert.equal(sim.scope.v.dsteps,0);assert.equal(sim.scope.v.dfitall,0);
  const after=sim.transforms(),pins=new Set(scene.points.flatMap((p,i)=>p.pin>=1?[i]:[]));
  scene.tiles.forEach((tile,i)=>{
    const index=before.findIndex(t=>t.bone===tile.bones[0]);
    if(!tile.ids.some(id=>pins.has(id)))assert.deepEqual(after[index],before[index]);
    else assert.notDeepEqual(after[index].position,before[index].position);
  });
});
