import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDefaultProjectDocument,createDefaultGroupPhysics,createForceFieldObject} from '../src/presets/physics-presets';
import {createPhysicsScene,simulatePhysicsScene,isDeformable} from '../src/runtime/scene';
import {curveChainBindPoses} from '../src/runtime/curve-chain';
import {fxPlan} from '../src/runtime/fx';
import {normalizeDocument} from '../src/state/document';
import {buildPhysicsFragments} from '../src/io/archive';
import {fragmentRuntime} from './fragment-runtime';

const geometry={description:{identifier:'geometry.subject',texture_width:64,texture_height:64},bones:[
  {name:'body',pivot:[0,20,0],cubes:[{origin:[-2,18,-2],size:[4,4,4],uv:[0,0]}]},
  {name:'cape',pivot:[0,20,0],cubes:[{origin:[-2,12,6],size:[4,8,.5],uv:[0,0]}]}
]};
const bindings=geometry.bones.map(b=>({uuid:b.name,name:b.name,path:JSON.stringify([b.name])}));
function fixture(kind:'rigid'|'cloth'|'mixed'='rigid'){
  const doc=createDefaultProjectDocument(),body=createDefaultGroupPhysics('body'),cape=createDefaultGroupPhysics('cape');
  doc.world.virtualGround.enabled=false;doc.world.useGravity=false;
  body.rigidBody.enabled=kind!=='cloth';body.rigidBody.dampingTranslation=0;
  cape.cloth.enabled=kind!=='rigid';cape.cloth.subdivisionsU=1;cape.cloth.subdivisionsV=2;
  cape.cloth.airDamping=0;
  doc.groups={body,cape};
  const poses=curveChainBindPoses(geometry);
  const scene=()=>createPhysicsScene(doc,geometry,bindings);
  const preview=()=>simulatePhysicsScene(scene(),poses) as any;
  const live=()=>{
    const {program,files}=buildPhysicsFragments(scene(),{targetKind:'entity',targetIdentifier:'test:demo',
      geometryAlias:'default',renderController:'controller.render.demo',fileName:'demo'});
    const runtime=fragmentRuntime(files,poses,'v.on');
    const {scope,frame}=runtime;
    scope.v.on=1;
    const read=(key:string)=>scope.v[program.names.get('v.'+key).slice(2)];
    const warm=()=>{frame(0);frame(.05);return frame(.1);};
    return {...runtime,read,warm};
  };
  return {doc,body,cape,scene,preview,live};
}
const close=(a:number,b:number,tolerance=1e-5)=>assert.ok(Math.abs(a-b)<tolerance,`${a} != ${b}`);

test('fx validation, defaults, external keys and exclusive keyframe ownership',()=>{
  const {doc,body}=fixture();
  assert.equal(normalizeDocument({world:{}}).world.motion.maxSpeed,24);
  for(const bad of ['v.x=0;','return 1;','t.y','v.sp_a','v.a.b','math.sin(1,2)','q.property(1);v.a=0']){
    body.fx.damping=bad;assert.throws(()=>normalizeDocument(doc),/fx.damping/);
  }
  body.fx.damping="query.property('demo:release') ? variable.drag : math.abs(q.life_time)";
  assert.deepEqual([...fxPlan(doc).keys],["q.property('demo:release')",'v.drag']);
  doc.tracks.push({property:'damping',target:'body',enabled:true,loop:false,keyframes:[{time:0,value:2}]});
  assert.throws(()=>normalizeDocument(doc),/轨道/);
  doc.tracks[0].enabled=false;
  assert.equal(normalizeDocument(doc).groups.body.fx.damping,body.fx.damping);
});

test('mixed export samples shared host inputs once, preserves original names and wakes both solvers',()=>{
  const {doc,body,cape,preview,live}=fixture('mixed');
  doc.world.useGravity=true;
  body.rigidBody.useDeactivation=true;
  cape.cloth.edgePins.top=false;
  doc.world.fx.gravity="q.property('demo:g')?v.gravity:0";
  body.fx.damping=cape.fx.damping='v.drag';
  doc.world.previewInputs=[{key:"q.property('demo:g')",value:0},{key:'v.gravity',value:-1}];
  const p=preview(),r=live();let calls=0,on=0;
  r.scope.q.property=(key:string)=>{assert.equal(key,'demo:g');calls++;return on;};
  Object.assign(r.scope.v,{gravity:-1,drag:0});
  r.warm();assert.equal(calls,1);
  r.frame(.1);assert.equal(calls,1);
  for(let i=1;i<=36;i++){p.step(1/60);r.frame(.1+i/60,1/60);}
  assert.equal(r.read('dsleep'),1);assert.ok(r.read('sleep')>0);
  on=1;p.inputs.set("q.property('demo:g')",1);
  r.frame(.75);p.step(.05);
  assert.equal(calls,38);assert.equal(r.read('dsleep'),0);assert.equal(r.read('sleep'),0);
  for(const key of ['b0vy','dv0y']){
    assert.ok(r.read(key)>0,key);
    close(r.read(key),p.scope.v[key]);
  }
});

test('world-space local mask lifts only submerged points and follows a changing surface',()=>{
  const {doc,cape,scene,preview,live}=fixture('cloth');
  cape.cloth.edgePins.top=false;
  Object.assign(cape.cloth.stiffness,{tension:0,compression:0,shear:0,bending:0});
  const wind=createForceFieldObject('lift','Lift','wind');
  Object.assign(wind,{flow:0,noiseAmount:0,strength:0,shape:'plane'});
  wind.fx.field_strength='v.lift';wind.fx.weight='t.y<v.level?1:0';
  doc.virtualObjects.push(wind);
  doc.world.previewInputs=[{key:'v.level',value:1},{key:'v.lift',value:10}];
  const s=scene();assert.ok(isDeformable(s));
  const lo=s.points.findIndex(p=>p.rest[1]===12),hi=s.points.findIndex(p=>p.rest[1]===20);
  const p=preview(),r=live();
  Object.assign(r.scope.v,{level:1,lift:10});r.warm();
  p.step(.05);r.frame(.15);
  assert.ok(r.read(`dv${lo}y`)>r.read(`dv${hi}y`));
  for(const i of [lo,hi])close(p.scope.v[`dv${i}y`],r.read(`dv${i}y`));
  p.inputs.set('v.level',2);r.scope.v.level=2;
  p.step(.05);r.frame(.2);
  assert.ok(r.read(`dv${hi}y`)>0);
  for(const i of [lo,hi])close(p.scope.v[`dv${i}y`],r.read(`dv${i}y`));
});

test('a pinned edge releases before an impulse, held input does not repeat, dynamic quadratic drag slows it',()=>{
  const {doc,cape,live,scene}=fixture('cloth');
  const air=createForceFieldObject('air','Air','drag');
  air.strength=0;air.fx.quadraticDrag='v.drag';doc.virtualObjects.push(air);
  cape.fx.pin="q.property('demo:free') ? 0 : 1";cape.fx.impulse='v.pulse';cape.impulse=[0,0,4];
  const s=scene();assert.ok(isDeformable(s));
  const key=`dv${s.points.findIndex(p=>p.pin===1)}z`;
  const r=live();r.scope.q.property=()=>r.scope.v.pulse;Object.assign(r.scope.v,{pulse:0,drag:0});
  r.warm();close(r.read(key),0);
  r.scope.v.pulse=1;r.frame(.15);close(r.read(key),64);
  r.frame(.2);close(r.read(key),64);
  r.scope.v.drag=2;r.frame(.25);assert.ok(r.read(key)>0&&r.read(key)<60);
});

test('half-space uses signed field axis and local velocity in world blocks/s',()=>{
  const {doc,cape,live,scene}=fixture('cloth');
  cape.cloth.edgePins.top=false;
  Object.assign(cape.cloth.stiffness,{tension:0,compression:0,shear:0,bending:0});
  Object.assign(cape.cloth.damping,{tension:0,compression:0,shear:0,bending:0});
  const force=createForceFieldObject('jet','Jet','wind');
  Object.assign(force,{strength:8,flow:0,noiseAmount:0,shape:'plane',side:'negative'});
  force.fx.weight='t.vy < 1 ? 1 : 0';doc.virtualObjects.push(force);
  const s=scene();assert.ok(isDeformable(s));
  const lo=s.points.findIndex(p=>p.rest[1]===12),hi=s.points.findIndex(p=>p.rest[1]===20);
  const r=live();r.warm();r.frame(.15);
  close(r.read(`dv${lo}y`),.4*16);close(r.read(`dv${hi}y`),0);
  r.frame(.2);r.frame(.25);r.frame(.3);
  assert.ok(r.read(`dv${lo}y`)>=16-1e-5&&r.read(`dv${lo}y`)<=1.2*16+1e-5);
});

test('disabled inheritance retains the authored velocity but omits the late-motion observer',()=>{
  const {doc,cape,live}=fixture('cloth');
  doc.world.motion.inherit=false;doc.world.motion.captureSeconds=.2;
  cape.impulse=[1,0,0];const r=live();
  r.scope.q.position=(k:number)=>k===0?r.scope.q.life_time*3:0;
  r.warm();close(r.read('dv0x'),16);
  assert.equal(r.scope.v.sp_rt_armed,undefined);
});

test('rigid release updates rendered output and applies only rising-edge velocity changes',()=>{
  const {body,live}=fixture();
  body.fx.animated='v.held';body.fx.impulse='v.launch';body.fx.vx='v.power';
  const r=live();Object.assign(r.scope.v,{held:1,launch:0,power:3});
  const before=r.warm().outputs.body.position[0];
  Object.assign(r.scope.v,{held:0,launch:1});r.frame(.15);
  close(r.read('b0vx'),3);
  const result=r.frame(.2);close(r.read('b0vx'),3);
  assert.notEqual(result.outputs.body.position[0],before);
  r.scope.v.launch=0;r.frame(.25);r.scope.v.launch=1;r.frame(.3);
  close(r.read('b0vx'),6);
});

test('late capture confirms once, rejects teleports, expires and resets across activation',()=>{
  const {doc,body,live}=fixture();
  doc.world.motion.captureSeconds=.2;doc.world.motion.multiplier=2;doc.world.motion.maxSpeed=5;
  body.impulse=[0,2,0];
  const r=live();let x=0;
  r.scope.q.position=(i:number)=>i?0:x;
  r.warm();close(r.read('b0vy'),2);
  x=.2;r.frame(.15);close(r.read('b0vx'),0);
  x=.4;r.frame(.2);close(r.read('b0vx'),5);
  x=.6;r.frame(.25);close(r.read('b0vx'),5);
  r.scope.v.on=0;r.frame(.3);r.scope.v.on=1;r.frame(.35);
  x=90;r.frame(.4);x=90.2;r.frame(.45);x=90.4;r.frame(.5);
  close(r.read('b0vx'),0);
  r.scope.v.on=0;r.frame(.55);r.scope.v.on=1;r.frame(.6);
  for(let i=1;i<=5;i++)r.frame(.6+i*.05);
  x+=.2;r.frame(.9);x+=.2;r.frame(.95);close(r.read('b0vx'),0);
});
