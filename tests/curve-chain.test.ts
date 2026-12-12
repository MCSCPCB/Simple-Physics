import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDefaultProjectDocument,createDefaultGroupPhysics,createCurveChainReference} from '../src/presets/physics-presets';
import {normalizeDocument,remapDocument} from '../src/state/document';
import {curveChainFrame,curveFrameFromRotation,curveChainBindPoses,calibrateCurveChain,
  createCurveChainScene,simulateCurveChainScene,compileCurveChainScene,bakeCurveChain,recordCurveChainPose} from '../src/runtime/curve-chain';
import {createPhysicsScene,compilePhysicsScene,simulatePhysicsScene,isQuasiStaticOnly} from '../src/runtime/scene';
import {buildPhysicsFragments,zipPack} from '../src/io/archive';
import {executor,expression} from '../src/runtime/ragdoll/preview/evaluator.js';
import {testMath} from '../src/runtime/ragdoll/core/program.mjs';
import {modelRotation,rotate,multiply,add} from '../src/runtime/ragdoll/core/math.mjs';
import {quaternionEuler} from '../src/runtime/ragdoll/rig.js';
import {PhysicsStore,physicsStore} from '../src/state/store';
import {PhysicsPreview} from '../src/runtime/preview';
import type {Vec3} from '../src/types/physics';

const near=(a:number,b:number,tol=1e-7)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<=tol,`${a} != ${b} (tol ${tol})`);
const vectorNear=(a:number[],b:number[],tol=1e-7)=>a.forEach((v,i)=>near(v,b[i],tol));
const options={targetKind:'entity',targetIdentifier:'test:curve',geometryAlias:'default',
  renderController:'controller.render.default',fileName:'curve'} as const;

function fixture(mode:'chain'|'segments'='segments',two=false) {
  const document=createDefaultProjectDocument(),g=createDefaultGroupPhysics('curve');
  document.groups.curve=g;document.world.virtualGround.enabled=false;
  const points:Vec3[]=[[0,0,0],[0,1,0],[.5,2,0],[1,3,0],[.5,4,0],[0,5,0],[0,6,0]];
  const geometry:any={description:{identifier:'geometry.curve',texture_width:16,texture_height:16},bones:[
    {name:'start',pivot:[0,0,0]},{name:'end',pivot:[0,6,0]},{name:'curve',pivot:[0,0,0]},
    ...points.slice(0,-1).map((p,i)=>({name:'seg'+i,parent:mode==='chain'&&i?'seg'+(i-1):'curve',pivot:p,
      cubes:[{origin:[p[0]-.1,p[1],p[2]-.1],size:[.2,1,.2],uv:[0,0]}]}))
  ]};
  const bindings=geometry.bones.map((b:any)=>({uuid:b.name,name:b.name,path:b.name}));
  const c=g.curveChain;Object.assign(c,{enabled:true,mode,segmentGroupUuids:points.slice(0,-1).map((_,i)=>'seg'+i)});
  c.startEndpoint.parentGroupUuid='start';c.endEndpoint.parentGroupUuid='end';
  for(let i=0;i<(two?2:1);i++){
    const r=createCurveChainReference();r.id='ref'+i;r.name='参考'+i;r.recordedTime=i;
    r.points=points.map((p,j)=>[p[0]+i*(j<2?0:j>4?1:(j-1)/4),p[1],p[2]]);
    r.startFrame=curveChainFrame(r.points[0],[0,1,0],[1,0,0]);r.startParentFrame=structuredClone(r.startFrame);
    r.endFrame=curveChainFrame(r.points.at(-1)!,[0,1,0],[1,0,0]);r.endParentFrame=structuredClone(r.endFrame);
    c.references.push(r);
  }
  g.curveChain=calibrateCurveChain(c).config;
  const scene=createCurveChainScene(document,geometry,bindings),poses=curveChainBindPoses(geometry);
  return {document,g,geometry,bindings,scene,poses,points};
}

/** Parse the actual emitted Molang statement grammar, independently of the AST.
 * Every exported carrier gets a fresh temp scope, as Bedrock expressions do. */
function parseMolang(text:string):any[] {
  let p=0;
  const balanced=(open:string,close:string)=>{
    assert.equal(text[p],open);let depth=1,start=++p,quoted=false;
    for(;p<text.length;p++){
      const c=text[p];if(c==="'")quoted=!quoted;
      if(quoted)continue;
      if(c===open)depth++;if(c===close&&!--depth)return text.slice(start,p++);
    }
    throw new Error('unbalanced Molang');
  };
  const nodes:any[]=[];
  while(p<text.length){
    if(/\s|;/.test(text[p])){p++;continue;}
    if(text.startsWith('return ',p)){p=text.indexOf(';',p)+1;continue;}
    if(text.startsWith('loop(',p)){
      p+=4;const content=balanced('(',')');
      const split=content.indexOf(',{');assert.ok(split>=0);
      assert.equal(content.at(-1),'}');
      nodes.push({kind:'loop',count:content.slice(0,split),body:parseMolang(content.slice(split+2,-1))});
    }else if(text[p]==='('){
      const condition=balanced('(',')');assert.equal(text[p++],'?');
      const yes=parseMolang(balanced('{','}'));let no:any[]=[];
      if(text[p]===':'){p++;no=parseMolang(balanced('{','}'));}
      nodes.push({kind:'if',test:condition,yes,no});
    }else{
      const end=text.indexOf(';',p),statement=text.slice(p,end),split=statement.indexOf('=');
      assert.ok(split>0,text.slice(Math.max(0,p-100),p+160));nodes.push({kind:'set',name:statement.slice(0,split),value:statement.slice(split+1)});p=end+1;
    }
  }
  return nodes;
}
function exportedRuntime(program:any,initialPoses:Record<string,any>) {
  let poses=initialPoses;
  const compile=executor(),scope:any={v:{},t:{},q:{life_time:0,delta_time:0,
    position:()=>0,body_y_rotation:0,model_scale:1/16,health:20,max_health:20,is_alive:1,
    death_ticks:0,is_baby:0,frame_alpha:1,relative_block_has_any_tag:()=>0,
    bone_orientation_trs:(name:string)=>poses[name]},math:{...testMath,exp:Math.exp},c:{}};
  const initial=program.initializeSources.map((s:string)=>compile(parseMolang(s)));
  const runners=new Map<string,any>();
  const frames=program.computeOrder.map((id:string)=>{
    if(!runners.has(id))runners.set(id,compile(parseMolang(program.computeAnimations[id].anim_time_update)));
    return runners.get(id);
  });
  const reset=()=>{for(const run of initial){scope.t={};run(scope);}};
  const step=(next=poses,dt=0)=>{poses=next;scope.q.delta_time=dt;scope.q.life_time+=dt;
    for(const run of frames){scope.t={};run(scope);}};
  const transforms=(reverse=false)=>Object.entries(program.animation().bones).map(([bone,c]:[string,any])=>{
    const out:any={bone};const entries=Object.entries(c);if(reverse)entries.reverse();
    for(const [channel,values]of entries){const indices=[0,1,2];if(reverse)indices.reverse();out[channel]=[];
      for(const i of indices){scope.t={};out[channel][i]=expression((values as any[])[i])(scope);}}
    return out;
  });
  reset();step();
  return {scope,step,reset,transforms,read:(name:string)=>scope.v[program.names.get('v.'+name)?.slice(2)]};
}

test('curve: legacy documents default disabled; references validate and remap all segments and sockets',()=>{
  const f=fixture(),legacy:any=structuredClone(f.document);delete legacy.groups.curve.curveChain;
  assert.equal(normalizeDocument(legacy).groups.curve.curveChain.enabled,false);
  const portable=structuredClone(f.document);portable.bindings=Object.fromEntries(f.bindings.map((b:any)=>[b.uuid,{name:b.name,path:b.path}]));
  const remapped=remapDocument(portable,f.bindings.map((b:any)=>({...b,uuid:'new_'+b.uuid})));
  assert.equal(remapped.groups.new_curve.curveChain.endEndpoint.parentGroupUuid,'new_end');
  assert.equal(remapped.groups.new_curve.curveChain.segmentGroupUuids[3],'new_seg3');
  for(const mutate of [
    (d:any)=>d.groups.curve.curveChain.references[0].points[2][1]=NaN,
    (d:any)=>d.groups.curve.curveChain.references[0].startFrame.normal=[0,1,0],
    (d:any)=>d.groups.curve.curveChain.segmentGroupUuids[1]='seg0',
    (d:any)=>d.groups.curve.curveChain.minStretch=2
  ]){const d=structuredClone(f.document);mutate(d);assert.throws(()=>normalizeDocument(d));}
});

test('curve: original reference, four fixed points and terminal cross section reproduce exactly',()=>{
  const f=fixture(),sim=simulateCurveChainScene(f.scene,f.poses);
  sim.points().forEach((p,i)=>vectorNear(p,f.points[i]));
  for(const d of sim.diagnostics()){near(d.lengthResidual,0);near(d.bendResidual,0);assert.equal(d.warnings.length,0);}
  const poses=structuredClone(f.poses);poses.end.r.y=60;
  sim.setPoses(poses);sim.step(0);
  const n=[sim.scope.v.cc0_n5_x,sim.scope.v.cc0_n5_y,sim.scope.v.cc0_n5_z];
  vectorNear(n,rotate(modelRotation([0,60,0]),[1,0,0]));
  [0,1,5,6].forEach(i=>vectorNear(sim.points()[i],f.points[i]));
});

test('curve: original second reference is reproduced; duplicate features produce explicit diagnostics',()=>{
  const f=fixture('segments',true),poses=structuredClone(f.poses);poses.end.t.x=1;
  const sim=simulateCurveChainScene(f.scene,poses);
  near(sim.diagnostics()[0].weight,1);sim.points().forEach((p,i)=>vectorNear(p,f.g.curveChain.references[1].points[i]));
  const c=f.g.curveChain;c.references[1].endParentFrame=structuredClone(c.references[0].endParentFrame);
  c.references[1].endFrame=structuredClone(c.references[0].endFrame);
  f.g.curveChain=calibrateCurveChain(c).config;
  const degenerate=createCurveChainScene(f.document,f.geometry,f.bindings);
  assert.ok(degenerate.warnings.some(w=>/退化/.test(w)));
  assert.equal(simulateCurveChainScene(degenerate,f.poses).diagnostics()[0].degenerateReferences,true);
});

test('curve: joint calibration preserves raw references and records positional/angular disagreement',()=>{
  const f=fixture('segments',true),c=f.g.curveChain,raw=structuredClone(c.references[1].points);
  c.references[1].endFrame=curveFrameFromRotation([1.2,6,0],[0,10,4]);
  const result=calibrateCurveChain(c);
  near(result.config.endEndpoint.position[0],.1);
  assert.deepEqual(result.config.references[1].points,raw);
  near(result.config.references[0].calibration.endError.position,.1);
  assert.ok(result.config.references[1].calibration.endError.tangentAngle>0);
  assert.ok(result.warnings.length>=2);
});

test('curve: common rigid transforms are equivariant; stationary input hits cache and tiny changes invalidate it',()=>{
  const f=fixture('chain'),sim=simulateCurveChainScene(f.scene,f.poses),local=sim.points(),solves=sim.diagnostics()[0].solves;
  sim.step(1/144);assert.equal(sim.diagnostics()[0].cacheHit,true);
  assert.equal(sim.diagnostics()[0].solves,solves);
  const q=modelRotation([27,-48,33]),translation=[4,-9,13],poses=structuredClone(f.poses);
  for(const p of Object.values(poses) as any[]){
    const pos=add(translation,rotate(q,[p.t.x,p.t.y,p.t.z])),r=quaternionEuler(multiply(q,modelRotation([p.r.x,p.r.y,p.r.z])));
    p.t={x:pos[0],y:pos[1],z:pos[2]};p.r={x:r[0],y:r[1],z:r[2]};
  }
  sim.setPoses(poses);sim.step(0);
  assert.equal(sim.diagnostics()[0].cacheHit,true);sim.points().forEach((p,i)=>vectorNear(p,local[i]));
  f.points.slice(0,-1).forEach((p,i)=>vectorNear(['x','y','z'].map(a=>sim.scope.v[`cc0_world${i}_p${a}`]),add(translation,rotate(q,p))));
  poses.end.t.x+=1e-6;sim.setPoses(poses);sim.step(0);
  assert.equal(sim.diagnostics()[0].cacheHit,false);assert.equal(sim.diagnostics()[0].solves,solves+1);
});

test('curve: direct seek equals 30/60/144 FPS paths, clock reset and cold re-equip',()=>{
  const f=fixture('segments',true),target=structuredClone(f.poses);target.end.t.x=.63;target.end.r.y=32;
  const direct=simulateCurveChainScene(f.scene,target);
  for(const fps of [30,60,144]){
    const sim=simulateCurveChainScene(f.scene,f.poses);
    for(let i=0;i<=fps;i++){
      const p=structuredClone(f.poses);p.end.t.x=.63*i/fps;p.end.r.y=32*i/fps;
      sim.setPoses(p);sim.step(1/fps);
    }
    sim.points().forEach((p,i)=>vectorNear(p,direct.points()[i],1e-10));
    sim.scope.q.life_time=0;sim.step(0);
    sim.transforms().forEach((t,i)=>vectorNear(t.rotation,direct.transforms()[i].rotation));
    sim.reset();sim.points().forEach((p,i)=>vectorNear(p,direct.points()[i]));
  }
});

test('curve: actual Molang strings, cleared temporaries, reverse channel reads and bake agree with preview',()=>{
  const f=fixture('chain',true),program=compileCurveChainScene(f.scene,'test',[],'curve_');
  for(const text of [...program.initializeSources,...program.frameSources])assert.ok(text.length<65536);
  const runtime=exportedRuntime(program,f.poses),sim=simulateCurveChainScene(f.scene,f.poses);
  const poseAt=(t:number)=>{const poses=structuredClone(f.poses);poses.end.t.x=t*.7;poses.end.r.y=t*28;return poses;};
  for(const time of [.1,.8,.3,1,0]){
    const poses=poseAt(time);sim.setPoses(poses);sim.step(0);runtime.step(poses);
    const expected=sim.transforms();runtime.transforms(true).forEach((t:any,i:number)=>{
      vectorNear(t.position,expected[i].position);vectorNear(t.rotation,expected[i].rotation);vectorNear(t.scale,expected[i].scale);
    });
  }
  runtime.scope.q.life_time=0;runtime.reset();runtime.step(poseAt(.5));
  sim.setPoses(poseAt(.5));sim.step(0);
  runtime.transforms().forEach((t:any,i:number)=>vectorNear(t.rotation,sim.transforms()[i].rotation));
  const baked=bakeCurveChain(f.scene,poseAt,{duration:1,fps:10,positionError:0,rotationError:0,scaleError:0,loop:false});
  assert.equal(baked.samples,11);
  sim.setPoses(poseAt(1));sim.step(0);
  for(const t of sim.transforms()){
    const channels=baked.animation.bones[t.bone]??{};
    for(const key of ['position','rotation'] as const){
      const values=channels[key];const end=Array.isArray(values)?values:values?.['1.000000']??values?.['1']??(values?Object.values(values).at(-1):[0,0,0]);
      vectorNear(end as number[],t[key],1e-5);
    }
  }
});

test('curve: both existing hierarchies use local transforms, serial chains never receive nonuniform scale',()=>{
  for(const mode of ['chain','segments'] as const){
    const f=fixture(mode),scene=createPhysicsScene(f.document,f.geometry,f.bindings);
    assert.equal(isQuasiStaticOnly(scene),true);
    const poses=structuredClone(f.poses);poses.end.t.x=.5;
    const sim=simulatePhysicsScene(scene,poses),transforms=sim.transforms().filter(t=>t.bone.startsWith('seg')&&!t.bone.includes('_physics_mesh'));
    assert.equal(transforms.length,6);
    if(mode==='chain')transforms.forEach(t=>assert.deepEqual(t.scale,[1,1,1]));
    const world=new Map<string,any>();
    const boneMap=new Map(f.geometry.bones.map((b:any)=>[b.name,b]));
    for(const t of transforms){
      const bone:any=boneMap.get(t.bone),parent=world.get(bone.parent),parentBone:any=boneMap.get(bone.parent);
      const local=add(bone.pivot.map((v:number,i:number)=>v-(parentBone?.pivot?.[i]??0)),t.position);
      const q=modelRotation(t.rotation),position=parent?add(parent.position,rotate(parent.q,local)):local;
      world.set(t.bone,{position,q:parent?multiply(parent.q,q):q});
    }
    near(world.get('seg0').position[1],0);near(world.get('seg5').position[0],.5);near(world.get('seg5').position[1],5);
  }
});

test('curve: serial meshes stretch on isolated children, preserve source geometry, and export only necessary geometry changes',()=>{
  const f=fixture('chain');
  for(const bone of f.geometry.bones)if(bone.name.startsWith('seg')){bone.pivot[0]=0;bone.cubes[0].origin[0]=-.1;}
  f.g.curveChain.references.forEach(r=>r.points.forEach(p=>p[0]=0));
  const before=structuredClone(f.geometry),scene=createPhysicsScene(f.document,f.geometry,f.bindings);
  assert.deepEqual(f.geometry,before);
  assert.equal(scene.curveChains!.meshHelpers.length,6);
  const poses=structuredClone(f.poses);poses.end.t.y+=.3;
  const sim=simulatePhysicsScene(scene,poses),transforms=sim.transforms();
  const byName=new Map(scene.geometry.bones.map(b=>[b.name,b]));
  for(let i=0;i<6;i++){
    const joint=transforms.find(t=>t.bone==='seg'+i)!;
    const mesh=transforms.find(t=>t.bone===`seg${i}_physics_mesh`)!;
    assert.deepEqual(joint.scale,[1,1,1]);
    assert.deepEqual(byName.get('seg'+i)!.cubes,[]);
    assert.equal(byName.get(mesh.bone)!.parent,joint.bone);
    assert.deepEqual(byName.get(mesh.bone)!.cubes,before.bones.find((b:any)=>b.name===joint.bone).cubes);
    const chain=scene.curveChains!.chains[0],v=sim.scope.v;
    near(mesh.scale[1],v[`cc0_actual${i}`]/chain.bindLengths[i]);
  }
  const fragments=buildPhysicsFragments(scene,options);
  assert.throws(()=>buildPhysicsFragments(scene,{...options,renderController:'invalid'}),/控制器/);
  assert.equal(fragments.stats.helpers,scene.curveChains!.meshHelpers.length);
  const files=fragments.files??fragments;
  assert.ok([...files.keys()].some((name:string)=>name.startsWith('models/')));
  // An imported already-split model reuses its mesh children.
  const reused=createCurveChainScene(f.document,scene.geometry,f.bindings);
  assert.equal(reused.meshHelpers.length,0);
  assert.equal(reused.chains[0].meshBones.flat().length,6);
  const baked=bakeCurveChain(scene.curveChains!,()=>poses,{duration:.1,fps:20,positionError:0,rotationError:0,scaleError:0,loop:false});
  assert.equal(baked.sourceGeometry,f.geometry);
  for(const helper of scene.curveChains!.meshHelpers){
    assert.ok(baked.physicsBones?.includes(helper.name),'mesh scale must remain part of the baked result');
    assert.ok(baked.geometry.bones.some(b=>b.name===helper.name));
  }
});

test('curve: driveGroup uses one canonical 12D weight, never the follower endpoints',()=>{
  const f=fixture('segments',true),other=structuredClone(f.g);other.groupUuid='other';
  other.curveChain.segmentGroupUuids=other.curveChain.segmentGroupUuids.map(id=>'b_'+id);
  other.curveChain.endEndpoint.parentGroupUuid='b_end';
  f.g.curveChain.driveGroup=other.curveChain.driveGroup='shared';
  f.document.groups.other=other;
  f.geometry.bones.push({name:'other'},...f.geometry.bones.filter((b:any)=>b.name.startsWith('seg')).map((b:any)=>({...b,name:'b_'+b.name,parent:'other'})),
    {name:'b_end',pivot:[0,6,0]});
  f.bindings.push(...f.geometry.bones.filter((b:any)=>b.name==='other'||b.name.startsWith('b_')).map((b:any)=>({uuid:b.name,name:b.name,path:b.name})));
  const scene=createCurveChainScene(f.document,f.geometry,f.bindings),poses=curveChainBindPoses(f.geometry);
  poses.end.t.x=.75;poses.b_end.t.x=.1;
  const sim=simulateCurveChainScene(scene,poses),d=sim.diagnostics();
  near(d[0].weight,d[1].weight);assert.ok(d[1].weight>.5);
  poses.end.t.x=.2;sim.setPoses(poses);sim.step(0);
  assert.equal(sim.diagnostics()[1].cacheHit,false);
});

test('curve: unreachable and angular constraints report actual residuals without relaxing fixed points; exports remain allowed',async()=>{
  const f=fixture();f.g.curveChain.maxStretch=1.01;f.g.curveChain.maxBendAngle=10;
  const scene=createCurveChainScene(f.document,f.geometry,f.bindings),poses=structuredClone(f.poses);poses.end.t.y=30;poses.end.r.z=180;
  const sim=simulateCurveChainScene(scene,poses),d=sim.diagnostics()[0];
  assert.equal(d.unreachable,true);assert.ok(d.lengthResidual>1);assert.ok(d.bendResidual>0);assert.ok(d.warnings.length>=2);
  vectorNear(sim.points()[0],[0,0,0]);vectorNear(sim.points()[1],[0,1,0]);vectorNear(sim.points().at(-1)!,[0,30,0]);
  vectorNear(sim.points().at(-2)!,[0,31,0]);
  f.geometry.bones.find((b:any)=>b.name==='end').pivot=[0,30,0];
  const exported=buildPhysicsFragments(createPhysicsScene(f.document,f.geometry,f.bindings),options);
  assert.ok(exported.warnings.some(w=>/不可达/.test(w)));assert.ok(exported.diagnostics[0].lengthResidual>0);
  assert.ok((await zipPack(exported.files)).byteLength>100);
});

test('curve: target-wide solver exclusivity and animated-only sockets are enforced; disjoint rigid bodies coexist',()=>{
  for(const component of ['rigidBody','cloth','softBody'] as const){
    const f=fixture(),g=createDefaultGroupPhysics('seg3');g[component].enabled=true;f.document.groups.seg3=g;
    assert.throws(()=>normalizeDocument(f.document),/同骨骼/);
  }
  const f=fixture(),rigid=createDefaultGroupPhysics('body');rigid.rigidBody.enabled=true;f.document.groups.body=rigid;
  f.geometry.bones.push({name:'body',pivot:[8,8,0],cubes:[{origin:[7,7,-1],size:[2,2,2],uv:[0,0]}]});
  f.bindings.push({uuid:'body',name:'body',path:'body'});
  const scene=createPhysicsScene(f.document,f.geometry,f.bindings),poses=curveChainBindPoses(f.geometry);
  const sim=simulatePhysicsScene(scene,poses);assert.equal(sim.transforms().length,7);sim.step(1/60);
  const compiled=compilePhysicsScene(scene,'mixed',[],'mix_'),exported=exportedRuntime(compiled,poses);
  exported.step(poses,1/60);
  const byName=new Map(sim.transforms().map(t=>[t.bone,t]));
  exported.transforms().filter((t:any)=>t.bone.startsWith('seg')).forEach((t:any)=>vectorNear(t.rotation,byName.get(t.bone)!.rotation));
  f.g.curveChain.endEndpoint.parentGroupUuid='body';
  assert.throws(()=>createPhysicsScene(f.document,f.geometry,f.bindings),/普通动画骨骼/);
});

test('curve: current-pose recording preserves originals and full endpoint orthonormal frames',()=>{
  const f=fixture(),r=recordCurveChainPose(f.g.curveChain,f.geometry,f.bindings,f.poses,{id:'recorded',name:'录制',recordedTime:3});
  assert.deepEqual(r.points,f.points);vectorNear(r.endFrame.tangent,[0,1,0]);vectorNear(r.endFrame.normal,[1,0,0]);
  assert.equal(r.recordedTime,3);
});

test('curve: first reference recorded in an animated bent pose restores geometry orientation, not bind rotations',()=>{
  const f=fixture();
  f.geometry.bones.filter((b:any)=>b.name.startsWith('seg')).forEach((b:any,i:number)=>b.pivot=[0,i,0]);
  const poses=curveChainBindPoses(f.geometry);
  f.points.slice(0,-1).forEach((p,i)=>{
    poses['seg'+i].t={x:p[0],y:p[1],z:p[2]};
    poses['seg'+i].r.z=Math.atan2(f.points[i+1][0]-p[0],f.points[i+1][1]-p[1])*180/Math.PI;
  });
  const c=f.g.curveChain;
  c.references=[recordCurveChainPose(c,f.geometry,f.bindings,poses,{id:'animated',name:'动画弯曲',recordedTime:4})];
  f.g.curveChain=calibrateCurveChain(c).config;
  const scene=createCurveChainScene(f.document,f.geometry,f.bindings),sim=simulateCurveChainScene(scene,poses);
  sim.transforms().forEach(t=>vectorNear(t.rotation,[0,0,poses[t.bone].r.z]));
  sim.points().forEach((p,i)=>vectorNear(p,f.points[i]));
});

test('curve: measured length/stretch and bend residuals match independent geometry, including compressed inputs',()=>{
  const f=fixture();Object.assign(f.g.curveChain,{quality:'high',minStretch:.9,maxStretch:1.1,maxBendAngle:40});
  const scene=createCurveChainScene(f.document,f.geometry,f.bindings);
  for(const y of [6,5,2,0]){
    const poses=structuredClone(f.poses);poses.end.t.y=y;
    const sim=simulateCurveChainScene(scene,poses),points=sim.points(),lengths=points.slice(1).map((p,i)=>Math.hypot(...p.map((v,k)=>v-points[i][k])));
    let lengthResidual=0,bendResidual=0;
    lengths.forEach((l,i)=>lengthResidual=Math.max(lengthResidual,scene.chains[0].lengths[0][i]*.9-l,l-scene.chains[0].lengths[0][i]*1.1));
    for(let i=1;i<points.length-1;i++){
      const u=points[i].map((v,k)=>v-points[i-1][k]),v=points[i+1].map((v,k)=>v-points[i][k]);
      const cosine=u.reduce((s,n,k)=>s+n*v[k],0)/Math.max(1e-24,lengths[i-1]*lengths[i]);
      bendResidual=Math.max(bendResidual,Math.acos(Math.max(-1,Math.min(1,cosine)))*180/Math.PI-40);
    }
    near(sim.diagnostics()[0].lengthResidual,lengthResidual);
    near(sim.diagnostics()[0].bendResidual,bendResidual,1e-5);
    assert.ok(points.flat().every(Number.isFinite));
    if(y===6){assert.ok(lengthResidual<1e-5);assert.ok(bendResidual<.01);}
  }
});

test('curve: long-chain carriers are bounded, deduplicated and safe with empty temp scopes',()=>{
  const f=fixture('chain'),N=64;
  f.geometry.bones=f.geometry.bones.filter((b:any)=>!b.name.startsWith('seg'));
  f.geometry.bones.find((b:any)=>b.name==='end').pivot=[0,N,0];
  f.geometry.bones.push(...Array.from({length:N},(_,i)=>({name:'seg'+i,parent:i?'seg'+(i-1):'curve',pivot:[0,i,0]})));
  f.bindings=f.geometry.bones.map((b:any)=>({uuid:b.name,name:b.name,path:b.name}));
  const c=f.g.curveChain;c.segmentGroupUuids=Array.from({length:N},(_,i)=>'seg'+i);
  c.references[0].points=Array.from({length:N+1},(_,i)=>[0,i,0]);
  c.references[0].endFrame=c.references[0].endParentFrame=curveChainFrame([0,N,0],[0,1,0],[1,0,0]);
  f.g.curveChain=calibrateCurveChain(c).config;
  const scene=createCurveChainScene(f.document,f.geometry,f.bindings),poses=curveChainBindPoses(f.geometry);
  const program=compileCurveChainScene(scene,'long',[],'long_curve_namespace_');
  assert.ok(program.frameSources.every((s:string)=>s.length<65536));
  assert.ok(Object.keys(program.computeAnimations).length<program.computeOrder.length);
  const exported=exportedRuntime(program,poses),sim=simulateCurveChainScene(scene,poses,program);
  poses.end.t.x=.25;exported.step(poses);sim.setPoses(poses);sim.step(0);
  exported.transforms(true).forEach((t:any,i:number)=>vectorNear(t.rotation,sim.transforms()[i].rotation));
  exported.scope.q.life_time=-1;exported.reset();exported.step(poses);
  exported.transforms().forEach((t:any,i:number)=>vectorNear(t.position,sim.transforms()[i].position));
});

test('curve: disjoint cloth and soft bodies keep their geometry and share the exported namespace safely',()=>{
  for(const component of ['cloth','softBody'] as const){
    const f=fixture(),g=createDefaultGroupPhysics('flex');g[component].enabled=true;
    if(component==='cloth'){g.cloth.subdivisionsU=1;g.cloth.subdivisionsV=1;g.cloth.planeAxis='xy';}
    else {g.softBody.subdivisions=1;g.softBody.useGoal=true;}
    f.document.groups.flex=g;
    f.geometry.bones.push({name:'flex',pivot:[12,12,0],cubes:[{origin:[10,10,0],size:component==='cloth'?[4,4,.2]:[2,2,2],uv:[0,0]}]});
    f.bindings.push({uuid:'flex',name:'flex',path:'flex'});
    const scene=createPhysicsScene(f.document,f.geometry,f.bindings),poses=curveChainBindPoses(f.geometry);
    const sim=simulatePhysicsScene(scene,poses),program=compilePhysicsScene(scene,'flex_'+component,[],'flex_'),exported=exportedRuntime(program,poses);
    poses.end.t.x=.3;sim.setPoses(poses);sim.step(1/60);exported.step(poses,1/60);
    const byName=new Map(sim.transforms().map(t=>[t.bone,t]));
    for(const t of exported.transforms()){
      assert.ok(byName.has(t.bone));vectorNear(t.position??[0,0,0],byName.get(t.bone)!.position,1e-5);
      vectorNear(t.rotation??[0,0,0],byName.get(t.bone)!.rotation,1e-4);
    }
    assert.ok(scene.geometry.bones.some(b=>b.name==='seg3'&&b.cubes?.length===1));
  }
});

test('curve: Store extraction, enable exclusivity, reference CRUD, endpoint Undo and transient selection',()=>{
  const f=fixture(),keys=['Group','Cube','Project','ModelProject','Blockbench','Undo'];
  const previous=new Map(keys.map(k=>[k,(globalThis as any)[k]]));
  class MockCube {from=[0,0,0];to=[1,1,1];}
  class MockGroup {
    static all:any[]=[];static first_selected:any=null;
    children:any[]=[];parent:any='root';name:string;simple_physics:any;
    constructor(public uuid:string){this.name=uuid;}
    select(){MockGroup.first_selected=this;}
  }
  const project={uuid:'curve-store',saved:true,format:{id:'bedrock'}};
  const groups=new Map(f.geometry.bones.map((b:any)=>[b.name,new MockGroup(b.name)]));
  f.geometry.bones.forEach((b:any)=>{
    const g:any=groups.get(b.name);if(b.parent){g.parent=groups.get(b.parent);g.parent.children.push(g);}
    if(b.name.startsWith('seg'))g.children.push(new MockCube());
  });
  MockGroup.all=[...groups.values()];
  Object.assign(globalThis,{Group:MockGroup,Cube:MockCube,Project:project,ModelProject:{all:[project]},
    Blockbench:{showMessageBox:(e:any)=>{throw new Error(e.message);}}});
  const store=new PhysicsStore(),edits:any[]=[];
  try{
    store.syncFromBlockbenchProject();store.restoreDocument(f.document);
    assert.deepEqual(store.getInheritedOwnerInfo('seg3'),{
      ownerUuid:'curve',ownerName:'curve',component:'curve_chain',componentLabel:'曲线链'
    });
    assert.equal(store.getInheritedOwnerInfo('curve'),null);
    // Flat segment ownership is explicit, not restricted to ancestor walking.
    const oldParent=(groups.get('seg3') as any).parent;
    (groups.get('seg3') as any).parent='root';
    assert.equal(store.getInheritedOwnerInfo('seg3')?.ownerUuid,'curve');
    (groups.get('seg3') as any).parent=oldParent;
    Object.assign(globalThis,{Undo:{initEdit:()=>edits.push({before:store.getUndoSnapshot()}),finishEdit:()=>{edits.at(-1).after=store.getUndoSnapshot();}}});
    assert.deepEqual(store.extractCurveChainSegments('curve',false),{mode:'segments',segmentGroupUuids:f.g.curveChain.segmentGroupUuids});
    store.selectCurveChainEndpoint('end');assert.equal(edits.length,0);
    assert.equal('selectedCurveEndpoint' in store.getDocumentSnapshot(),false);
    store.updateCurveChainEndpoint('curve','end',{position:[.2,0,0],rotation:[0,20,0]});
    assert.equal(edits.length,1);assert.deepEqual(edits[0].before.groups.curve.curveChain.endEndpoint.position,[0,0,0]);
    assert.deepEqual(edits[0].after.groups.curve.curveChain.endEndpoint.position,[.2,0,0]);
    store.restoreDocument(edits[0].before);
    store.renameCurveChainReference('curve','ref0','改名');
    assert.equal(store.state.document.groups.curve.curveChain.references[0].name,'改名');
    store.deleteCurveChainReference('curve','ref0');
    assert.equal(store.state.document.groups.curve.curveChain.references.length,0);
    const recorded=store.recordCurveChainReference('curve',{id:'recorded',name:'录制',recordedTime:2,geometry:f.geometry,bindings:f.bindings,poses:f.poses});
    assert.equal(recorded.reference.recordedTime,2);assert.deepEqual(recorded.reference.points,f.points);
    const saved=JSON.stringify(store.getDocumentSnapshot()),count=edits.length;
    assert.throws(()=>store.updateCurveChainEndpoint('curve','end',{position:[NaN,0,0]}));
    assert.equal(JSON.stringify(store.getDocumentSnapshot()),saved);assert.equal(edits.length,count);
    store.toggleGroupComponent('seg2','rigid_body');
    assert.equal(store.state.document.groups.curve.curveChain.enabled,false);
    store.setCurveChainEnabled('curve',true);
    assert.equal(store.state.document.groups.seg2.rigidBody.enabled,false);
    assert.equal(store.getStats().curveChains,1);
    // The same extractor follows direct parent-child segments without helpers.
    const segments=f.g.curveChain.segmentGroupUuids.map(id=>groups.get(id) as any);
    (groups.get('curve') as any).children=[segments[0]];
    segments.forEach((g,i)=>{g.children=g.children.filter((c:any)=>c instanceof MockCube);if(i+1<segments.length){g.children.push(segments[i+1]);segments[i+1].parent=g;}});
    assert.deepEqual(store.extractCurveChainSegments('curve',false),{mode:'chain',segmentGroupUuids:f.g.curveChain.segmentGroupUuids});
  }finally{store.dispose();for(const [key,value]of previous)if(value===undefined)delete (globalThis as any)[key];else (globalThis as any)[key]=value;}
});

test('curve: PhysicsPreview seeks directly to fractional target time without restoring or replaying dynamics',async()=>{
  const f=fixture(),scene=createPhysicsScene(f.document,f.geometry,f.bindings);
  const keys=['Project','Timeline','THREE'],previous=new Map(keys.map(k=>[k,(globalThis as any)[k]]));
  const project={uuid:'seek'},calls:any[]=[];
  Object.assign(globalThis,{Project:project,Timeline:{time:0,setTime(t:number){this.time=t;}},
    THREE:{Matrix4:class {copy(){return this;}invert(){return this;}}}});
  try{
    const preview:any=new PhysicsPreview();
    preview.state={project,scene,groups:[],root:{updateMatrixWorld(){}},animationTime:0,simulation:{
      setPoses:()=>calls.push('poses'),step:(dt:number)=>calls.push(dt),snapshot:()=>({variables:{},time:0}),
      restore:()=>assert.fail('quasi-static seek must not restore a history checkpoint'),diagnostics:()=>[]
    }};
    preview.ensureSimulation=()=>{};preview.sampleAnimation=(time:number)=>calls.push(time);preview.draw=()=>calls.push('draw');
    await preview.onSeek(12.345);
    assert.deepEqual(calls,[12.345,'poses',0,'draw']);
    near(preview.state.animationTime,12.345);
  }finally{for(const [key,value]of previous)if(value===undefined)delete (globalThis as any)[key];else (globalThis as any)[key]=value;}
});

test('curve: preview publishes solved centerlines for both pure and mixed simulations without changing solver state',()=>{
  const revision=physicsStore.state.revision;
  try{
    for(const mixed of [false,true]){
      const f=fixture();
      if(mixed){
        const rigid=createDefaultGroupPhysics('body');rigid.rigidBody.enabled=true;
        f.document.groups.body=rigid;
        f.geometry.bones.push({name:'body',pivot:[12,12,0],cubes:[{origin:[11,11,-1],size:[2,2,2]}]});
        f.bindings.push({uuid:'body',name:'body',path:'body'});
      }
      const scene=createPhysicsScene(f.document,f.geometry,f.bindings),poses=curveChainBindPoses(f.geometry);
      poses.end.t.x=.7;
      const simulation=simulatePhysicsScene(scene,poses),snapshot=simulation.snapshot();
      const expected=simulateCurveChainScene(scene.curveChains!,poses).points();
      const preview:any=new PhysicsPreview();let published:Map<string,Vec3[]>|undefined;
      preview.state={scene,simulation};
      preview.editor={setCurveChainPoints:(points:Map<string,Vec3[]>)=>published=points};
      const checkpoint=simulation.snapshot(true);
      simulation.step(1/60);simulation.restore(checkpoint);
      const takeSnapshot=simulation.snapshot;
      simulation.snapshot=()=>assert.fail('drawing curves must not copy the dynamic state');
      preview.updateCurveHelpers();
      simulation.snapshot=takeSnapshot;
      assert.equal(published!.size,1);
      published!.get('curve')!.forEach((point,i)=>vectorNear(point,expected[i]));
      assert.deepEqual(simulation.snapshot(),snapshot);
    }
  }finally{physicsStore.state.revision=revision;}
});

test('curve: exported JSON carrier order executes exactly, and live warnings survive export without blocking it',()=>{
  const f=fixture('segments',true),scene=createPhysicsScene(f.document,f.geometry,f.bindings);
  const poses=structuredClone(f.poses);poses.end.t.y=25;
  const live=simulatePhysicsScene(scene,poses),result=buildPhysicsFragments(scene,options,live.diagnostics());
  const files=[...result.files].map(([path,bytes])=>({path,json:JSON.parse(new TextDecoder().decode(bytes))}));
  const animations=files.find(f=>f.path.startsWith('animations/'))!.json.animations;
  const description=files.find(f=>f.json['minecraft:client_entity'])!.json['minecraft:client_entity'].description;
  const order=description.scripts.animate;
  assert.equal(typeof order.at(-1),'string','quasi-static output must not depend on a dynamic active/sleep flag');
  const program={initializeSources:description.scripts.initialize,computeOrder:order.slice(0,-1).map((alias:string)=>description.animations[alias]),
    computeAnimations:animations,animation:()=>animations[description.animations[order.at(-1)]],names:result.program.names};
  const runtime=exportedRuntime(program,poses),expected=live.transforms();
  runtime.transforms(true).forEach((t:any,i:number)=>{vectorNear(t.position,expected[i].position);vectorNear(t.rotation,expected[i].rotation);});
  assert.ok(result.warnings.some(w=>/不可达/.test(w)));
  const report=files.find(f=>f.path.endsWith('curve_chain_diagnostics.json'))!.json;
  assert.ok(report.suppliedPreview[0].unreachable);
  assert.ok(report.runtimeVariables.curve.lengthResidual.startsWith('v.'));
});
