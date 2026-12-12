import { test } from 'node:test';
import assert from 'node:assert/strict';
import baseline from './benchmark-before.json';
import { capeFixture, ragdollFixture } from './performance-fixtures';
import { metricProgram, staticMetrics } from './performance-metrics';
import { compileDeformableScene, deformableProgram, simulateDeformableScene } from '../src/runtime/deformable';
import { compileRigidScene, simulateRigidScene } from '../src/runtime/rigid';
import { activeFields } from '../src/runtime/fields';
import { selfCollisionProgram } from '../src/runtime/self-collision';
import { specializeNodes } from '../src/runtime/specialize';
import { A, If, Loop } from '../src/runtime/ragdoll/core/expression.mjs';
import { buildPhysicsFragments } from '../src/io/archive';

test('paged contacts preserve unsplit states, bounded export size and deterministic checkpoint replay',t=>{
  for(const [n,boxes]of [[5,1],[8,1],[5,2],[5,4],[5,0]]){
    const f=capeFixture();
    f.cape.cloth.subdivisionsU=f.cape.cloth.subdivisionsV=n;
    f.body.collision.enabled=boxes>0;
    const scene=f.scene();
    for(let i=1;i<boxes;i++){
      const box=structuredClone(scene.colliders[0]);
      box.center[0]+=i*3;box.center[2]+=.5;scene.colliders.push(box);
    }
    const {program,stats,files}=buildPhysicsFragments(scene,{targetKind:'entity',targetIdentifier:'test:cape',
      geometryAlias:'default',renderController:'controller.render.default',fileName:'cape'});
    t.diagnostic(`${n}x${n} / ${boxes} boxes: ${JSON.stringify(stats)}`);
    assert.equal(stats.jsonBytes,[...files.values()].reduce((a,b)=>a+b.byteLength,0));
    assert.ok(stats.maxExpression<64000);
    assert.ok(stats.calls<(boxes>2?3500:n===8?1500:850),`expanded dispatch: ${stats.calls}`);
    const sim=simulateDeformableScene(scene,f.poses,program);
    const raw=simulateDeformableScene(scene,f.poses,{...program,...deformableProgram(scene)});
    const keys=Object.keys(raw.scope.v).filter(k=>/^d[pv]\d+[xyz]$|^do\d+/.test(k));
    let contact=false;
    for(let i=0;i<36;i++){
      f.poses.body.t.z=Math.sin(i*.135)*3;f.poses.body.r.x=18*Math.sin(i*.06);
      sim.step(1/60);raw.step(1/60);
      contact ||= scene.points.some((_,j)=>sim.scope.v[`dtouch${j}`]===1);
      for(const k of keys)assert.equal(sim.scope.v[k],raw.scope.v[k],`${k} frame ${i}`);
    }
    if(boxes)assert.ok(contact);
    const checkpoint=sim.snapshot(true);
    sim.step(1/30);const next=sim.snapshot();
    sim.restore(checkpoint);sim.step(1/30);
    assert.deepEqual(sim.snapshot(),next);
  }
});

const near=(a:number,b:number,tolerance=1e-8)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<=tolerance,`${a} != ${b}`);
function sleeping(setup?:(fixture:ReturnType<typeof capeFixture>,scene:any)=>void,raw=false) {
  const f=capeFixture();f.document.world.useGravity=false;f.wind.enabled=false;
  const scene=f.scene();
  // Give pins and collider independent frames (coincident at rest).
  scene.points.filter(p=>p.pin>0).forEach(p=>{p.bone='cape';});
  f.document=scene.document;f.cape=scene.document.groups.cape;f.body=scene.document.groups.body;
  f.wind=scene.document.virtualObjects.find(v=>v.id==='wind') as typeof f.wind;
  setup?.(f,scene);
  const compiled=compileDeformableScene(scene,'cache_test');
  const program=raw?{...compiled,...deformableProgram(scene)}:compiled;
  const metrics=metricProgram(program),sim=simulateDeformableScene(scene,f.poses,metrics.program);
  metrics.attach(sim);
  for(let i=0;i<1000&&!sim.scope.v.dsleep;i++)sim.step(1/60);
  assert.equal(sim.scope.v.dsleep,1,'must naturally sleep, not force the sleep flag');
  metrics.reset();return {f,scene,sim,metrics,compiled};
}

test('offline active-frame traces match the saved pre-optimization cape and six-body joint solver',()=>{
  for(const kind of ['cape','ragdoll'] as const){
    const f=kind==='cape'?capeFixture():ragdollFixture(),scene:any=f.scene();
    const program=kind==='cape'?compileDeformableScene(scene,'trace'):compileRigidScene(scene,'trace');
    const sim=kind==='cape'?simulateDeformableScene(scene,f.poses,program):simulateRigidScene(scene,f.poses,program);
    if(kind==='ragdoll')for(let i=0;i<6;i++)sim.scope.v[`b${i}vx`]=3;
    for(let frame=0;frame<120;frame++){
      sim.step(1/60);
      if(frame%20===19)for(const [key,value] of Object.entries(baseline.cases[kind].traces[Math.floor(frame/20)]))
        near(sim.scope.v[key],value as number);
    }
    if(kind==='cape'){
      const counts=staticMetrics(program);
      assert.ok(counts.assignments<baseline.cases.cape.static.assignments);
      assert.ok(counts.expressionNodes<baseline.cases.cape.static.expressionNodes);
    }
  }
});

test('true sleep polls unique terrain cells but performs no solver, particle or tile refit work',()=>{
  const {sim,scene,metrics}=sleeping();
  for(let i=0;i<60;i++)sim.step(1/60);
  assert.equal(sim.scope.v.dsleep,1);
  assert.equal(metrics.counters.particleRefits,0);
  assert.equal(metrics.counters.tileRefits,0);
  assert.equal(metrics.counters.solverIterations,0);
  assert.equal(metrics.counters.blockQueries,sim.scope.v.dwatchcount*60);
  assert.ok(sim.scope.v.dwatchcount>0&&sim.scope.v.dwatchcount<scene.points.length);
  assert.ok(metrics.counters.assignments/60<baseline.cases.cape.sleep.assignments*.3);
});

test('disabled terrain has an initialized empty watcher and performs zero block queries',()=>{
  const {sim,metrics}=sleeping(f=>{f.cape.cloth.collisions.enabled=false;});
  for(let i=0;i<3;i++)sim.step(1/60);
  assert.equal(sim.scope.v.dwatchvalid,1);assert.equal(sim.scope.v.dwatchcount,0);
  assert.equal(sim.scope.v.dwatchsolid,0);assert.equal(metrics.counters.blockQueries,0);
  assert.equal(metrics.counters.tileRefits,0);
});

test('uniform root-bone translation reuses the deformation, even without a physics substep',()=>{
  const {f,sim,metrics}=sleeping(),before=sim.transforms(),x=sim.scope.v.dp0x,renderX=sim.scope.v.dr0x;
  for(const pose of Object.values(f.poses) as any[])pose.t.x+=.25;
  sim.step(0);
  assert.equal(sim.scope.v.dsleep,1);assert.equal(sim.scope.v.dsteps,0);
  assert.equal(metrics.counters.particleRefits,0);assert.equal(metrics.counters.tileRefits,0);
  assert.equal(metrics.counters.solverIterations,0);near(sim.scope.v.dp0x,x+.25);
  near(sim.scope.v.dr0x,renderX+.25); // debug/picking positions follow the cached bones
  sim.transforms().forEach((value:any,i:number)=>{
    assert.deepEqual(value.rotation,before[i].rotation);assert.deepEqual(value.scale,before[i].scale);
    near(value.position[0],before[i].position[0]+(i%3===0?.25:0));
  });
  metrics.reset();sim.step(1/60);assert.equal(sim.scope.v.dsleep,1);
  assert.equal(metrics.counters.tileRefits,0,'translation must not leave stale cache signatures');
});

test('actor translation preserves model-space output without refitting a pinned sleeping cape',()=>{
  const {sim,metrics}=sleeping(),before=sim.transforms();
  const position=sim.scope.q.position;
  sim.scope.q.position=(axis:number)=>position(axis)+(axis===0?.125:0);
  sim.step(0);
  assert.equal(sim.scope.v.dsleep,1);assert.equal(metrics.counters.tileRefits,0);
  sim.transforms().forEach((value:any,i:number)=>{
    value.position.forEach((v:number,k:number)=>near(v,before[i].position[k]));
    assert.deepEqual(value.rotation,before[i].rotation);
  });
});

test('an unpinned sleeping object remains world-locked when the actor translates',()=>{
  const {sim,metrics}=sleeping((_f,scene)=>{
    scene.points.forEach((p:any)=>{p.pin=0;});scene.colliders=[];
  });
  const worldX=sim.scope.v.dp0x,renderX=sim.scope.v.dr0x,position=sim.scope.q.position;
  sim.scope.q.position=(axis:number)=>position(axis)+(axis===0?.125:0);
  sim.step(0);
  assert.equal(sim.scope.v.dsleep,1);near(sim.scope.v.dp0x,worldX);near(sim.scope.v.dr0x,renderX-2);
  assert.equal(metrics.counters.tileRefits,0);
});

test('small relative pin motion wakes on the same zero-substep frame',()=>{
  const {f,scene,sim,metrics}=sleeping((_f,scene)=>{
    const pin=scene.points.find((p:any)=>p.pin>=1);pin.bone='body';
  });
  f.poses.body.t.x+=.0002;
  sim.step(0);
  assert.equal(sim.scope.v.dsleep,0);
  const changed=scene.points.findIndex(p=>p.pin>=1&&p.bone==='body');
  assert.equal(metrics.counters.tileRefits,scene.tiles.filter(tile=>tile.ids.includes(changed)).length);
  assert.equal(metrics.counters.particleRefits,36);
  const cached=sim.transforms();
  sim.scope.v.dfitready=0;sim.step(0);
  assert.deepEqual(sim.transforms(),cached,'partial fits must equal a forced full refit');
});

test('collider motion and internal velocity/displacement invalidate sleep immediately',()=>{
  for(const change of [
    ({f}:any)=>{f.poses.body.t.z+=.2;},
    ({sim,scene}:any)=>{sim.scope.v[`dv${scene.points.findIndex((p:any)=>p.pin<1)}x`]=.1;},
    ({sim,scene}:any)=>{sim.scope.v[`dp${scene.points.findIndex((p:any)=>p.pin<1)}x`]+=.1;}
  ]){
    const state=sleeping();change(state);state.sim.step(0);
    assert.equal(state.sim.scope.v.dsleep,0);
    const cached=state.sim.transforms();
    state.sim.scope.v.dfitready=0;state.sim.step(0);
    assert.deepEqual(state.sim.transforms(),cached,'unchanged output may reuse its fit after waking');
    state.metrics.reset();
    // The standard solver runs at 40 Hz, so a 60 Hz preview frame can wake
    // immediately without having accumulated a full physics step yet.
    for(let frame=0;frame<3;frame++){
      state.sim.step(1/60);
      if(state.sim.scope.v.dsteps>0)break;
      assert.equal(state.sim.scope.v.dsleep,0);
      assert.equal(state.metrics.counters.solverIterations,0);
    }
    assert.ok(state.sim.scope.v.dsteps>0);
    assert.ok(state.metrics.counters.solverIterations>0,'waking must still run physics on the next substep');
  }
});

test('a newly occupied watched terrain cell wakes before the current frame solves',()=>{
  const {sim,metrics}=sleeping();
  sim.scope.q.relative_block_has_any_tag=()=>1;
  sim.step(1/20);
  assert.equal(sim.scope.v.dsleep,0);
  assert.ok(metrics.counters.solverIterations>0);assert.equal(metrics.counters.tileRefits,25);
});

test('empty-space translation entering new terrain cells cannot keep a cached sleeping pose',()=>{
  const {f,sim}=sleeping();
  const query=sim.scope.q.relative_block_has_any_tag;
  sim.scope.q.relative_block_has_any_tag=(x:number,y:number,z:number,...tags:string[])=>x>=1?1:query(x,y,z,...tags);
  for(const pose of Object.values(f.poses) as any[])pose.t.x+=32;
  sim.step(0);assert.equal(sim.scope.v.dsleep,0);
});

test('removing fractional-height ground wakes and falls on the first available substep',()=>{
  const f=capeFixture();f.wind.enabled=false;f.body.collision.enabled=false;
  f.cape.cloth.edgePins.top=false;f.cape.cloth.planeAxis='xz';
  f.geometry.bones[1].cubes[0].size=[10,.5,16];f.geometry.bones[1].cubes[0].origin=[-5,4,3];
  f.document.world.virtualGround.heightY=2.5;
  const scene=f.scene(),sim=simulateDeformableScene(scene,f.poses);
  for(let i=0;i<1000&&!sim.scope.v.dsleep;i++)sim.step(1/60);
  assert.equal(sim.scope.v.dsleep,1);assert.equal(sim.scope.v.dwatchsolid,1);
  const before=sim.scope.v.dp0y;
  scene.document.world.virtualGround.enabled=false;sim.step(1/20);
  assert.equal(sim.scope.v.dsleep,0);assert.ok(sim.scope.v.dp0y<before-.01);
});

test('soft-body goal translation reuses the settled volume and surface fits',()=>{
  const f=capeFixture();f.document.world.useGravity=false;f.wind.enabled=false;f.body.collision.enabled=false;
  f.cape.cloth.enabled=false;f.cape.softBody.enabled=true;
  f.geometry.bones[1].cubes[0].size=[6,6,6];f.geometry.bones[1].cubes[0].origin=[-3,9,3];
  const scene=f.scene(),program=compileDeformableScene(scene,'soft_cache'),metrics=metricProgram(program);
  const sim=simulateDeformableScene(scene,f.poses,metrics.program);metrics.attach(sim);
  for(let i=0;i<1000&&!sim.scope.v.dsleep;i++)sim.step(1/60);
  assert.equal(sim.scope.v.dsleep,1);
  const before=sim.scope.v.dp0x;
  for(const pose of Object.values(f.poses) as any[])pose.t.x+=.2;
  metrics.reset();sim.step(0);
  assert.equal(sim.scope.v.dsleep,1);near(sim.scope.v.dp0x,before+.2);
  assert.equal(metrics.counters.particleRefits,0);assert.equal(metrics.counters.tileRefits,0);
  assert.equal(metrics.counters.solverIterations,0);
});

test('field-strength and damping parameter animation wake a sleeping solver in the same frame',()=>{
  for(const property of ['field_strength','damping'] as const){
    const {sim,metrics}=sleeping((f)=>{
      f.wind.enabled=true;f.wind.strength=0;f.wind.flow=0;
      f.document.tracks.push({target:property==='field_strength'?'wind':'cape',property,enabled:true,loop:false,
        keyframes:[{time:0,value:property==='field_strength'?0:1},{time:1,value:property==='field_strength'?0:1},{time:1.01,value:2}]});
    });
    sim.scope.q.life_time=1;metrics.reset();sim.step(.05);
    assert.equal(sim.scope.v.dsleep,0);assert.equal(metrics.counters.tileRefits,25);
    if(property==='field_strength')assert.ok(Math.abs(sim.scope.v.dv0z)>0||Object.entries(sim.scope.v).some(([key,v])=>/^dv\d+z$/.test(key)&&Math.abs(v)>0));
  }
});

test('turning a constant wind frame wakes; time-varying gusts are never cached as static',()=>{
  const f=capeFixture();f.body.collision.enabled=false;f.wind.parentGroupUuid='body';
  const scene=f.scene();scene.points.filter(p=>p.pin>0).forEach(p=>{p.bone='cape';});
  const sim=simulateDeformableScene(scene,f.poses);
  for(let i=0;i<1600&&!sim.scope.v.dsleep;i++)sim.step(1/60);
  assert.equal(sim.scope.v.dsleep,1);
  f.poses.body.r.y+=15;sim.step(0);assert.equal(sim.scope.v.dsleep,0);
  const gust=capeFixture();gust.wind.noiseAmount=.25;
  const g=simulateDeformableScene(gust.scene(),gust.poses);
  for(let i=0;i<40;i++)g.step(1/60);
  g.scope.v.dsleep=1;g.step(1/60);assert.equal(g.scope.v.dsleep,0);
});

test('raw and split carriers agree through sleep, translation, wake, and snapshot replay',()=>{
  const a=sleeping(undefined,false),b=sleeping(undefined,true);
  const compare=()=>a.sim.transforms().forEach((t:any,i:number)=>{
    for(const key of ['position','rotation','scale'])t[key].forEach((v:number,k:number)=>near(v,b.sim.transforms()[i][key][k]));
  });
  compare();
  for(const state of [a,b]){
    for(const pose of Object.values(state.f.poses) as any[])pose.t.x+=.5;
    state.sim.step(0);
  }
  compare();
  const saved=a.sim.snapshot();
  a.sim.step(1/60);const expected=a.sim.snapshot();a.sim.restore(saved);a.sim.step(1/60);
  assert.deepEqual(a.sim.snapshot(),expected);
  b.sim.step(1/60);
  for(const state of [a,b]){state.sim.scope.v.dv0x=1;state.sim.step(1/60);}
  compare();
});

test('zero-stiffness links are pruned, while damping-only links retain their velocity response',()=>{
  const f=capeFixture();f.document.world.useGravity=false;f.wind.enabled=false;f.body.collision.enabled=false;
  const c=f.cape.cloth;c.subdivisionsU=1;c.subdivisionsV=1;c.edgePins.top=false;c.collisions.enabled=false;c.airDamping=0;
  c.stiffness={tension:0,compression:0,shear:0,bending:0};c.damping={tension:0,compression:0,shear:0,bending:0};
  const scene=f.scene(),withLinks=deformableProgram(scene),withoutLinks=deformableProgram({...scene,links:[]});
  assert.deepEqual(withLinks.phases.solve,withoutLinks.phases.solve);
  assert.deepEqual(withLinks.phases.end,withoutLinks.phases.end);
  for(const link of scene.links){link.damping=10;link.compressionDamping=10;}
  const sim=simulateDeformableScene(scene,f.poses);
  scene.points.forEach((p,i)=>{sim.scope.v[`dv${i}x`]=p.rest[0]<0?-2:2;});
  sim.step(1/40);assert.ok(Math.abs(sim.scope.v.dv0x)<2&&Math.abs(sim.scope.v.dv0x)>0);
});

test('ineffective fields and self-collision kernels disappear, but animated zero-strength fields remain',()=>{
  const f=capeFixture();f.wind.strength=0;f.wind.flow=0;f.wind.noiseAmount=0;
  assert.equal(activeFields(f.document).length,0);
  assert.ok(!JSON.stringify(deformableProgram(f.scene())).includes('v.dfield'));
  f.document.tracks.push({target:'wind',property:'field_strength',enabled:true,loop:false,keyframes:[{time:0,value:0},{time:1,value:1}]});
  assert.equal(activeFields(f.document).length,1);
  f.cape.interactions.filterFields=true;f.cape.interactions.fieldIds=[];
  assert.ok(!JSON.stringify(deformableProgram(f.scene())).includes('v.dfield'));
  f.cape.cloth.enabled=false;f.cape.softBody.enabled=true;f.cape.softBody.useSelfCollision=true;f.cape.softBody.ballStiff=0;
  const scene=f.scene();
  assert.deepEqual(selfCollisionProgram(scene,new Map([['cape',0]])),[]);
});

test('literal branch specialization preserves dynamic reads, queries and source ordering',()=>{
  const dynamic=If('v.dynamic',[A('v.keep','0*q.life_time')]);
  const nodes=[If(0,A('v.dead',1)),If('1&&(2+2)>0',[A('v.first',1),dynamic]),Loop(0,[A('v.dead',2)])];
  assert.deepEqual(specializeNodes(nodes),[A('v.first',1),dynamic]);
});
