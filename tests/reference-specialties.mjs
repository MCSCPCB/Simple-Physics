// Reproducible, offline comparison against the user's original resource packs.
// No checkout, generated pack, source model or reference file is modified.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Module from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {build} from 'esbuild';
import {createHash} from 'node:crypto';
import {expressionMapper,mapNodes,roundValue,floatVariables} from './reference-expression.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const referenceRoot=path.resolve(process.env.SP_REFERENCE_ROOT??path.join(root,'../MC-Star-Wars-A-New-Prospect'));
const bundle=await build({stdin:{contents:`
  export * from './src/runtime/curve-chain';
  export * from './src/runtime/deformable';
  export * from './src/runtime/deformable-geometry';
  export * from './src/presets/physics-presets';
  export * from './src/runtime/ragdoll/core/program.mjs';
  export * from './src/runtime/ragdoll/core/expression.mjs';
  export * from './src/runtime/ragdoll/preview/evaluator.js';
  export * from './src/runtime/ragdoll/core/parse.mjs';
  export * from './src/runtime/ragdoll/core/minify.mjs';
  export {modelRotation,rotate,multiply} from './src/runtime/ragdoll/core/math.mjs';
  export * from './tests/performance-metrics';
  export * from './tests/performance-fixtures';
`,resolveDir:root,loader:'ts'},bundle:true,platform:'node',format:'cjs',write:false,logLevel:'silent',
  plugins:process.env.SP_SPECIALTY_BASELINE?[{name:'baseline',setup(b){
    b.onLoad({filter:/[/\\]src[/\\]runtime[/\\]/},args=>({
      contents:execFileSync('git',['show',`${process.env.SP_SPECIALTY_BASELINE}:${path.relative(root,args.path).replaceAll('\\','/')}`],{cwd:root,encoding:'utf8'}),
      loader:args.path.endsWith('.ts')?'ts':args.path.endsWith('.json')?'json':'js'
    }));
  }}]:[]});
const compiled=new Module(path.join(root,'tests/reference-specialties.cjs'));
compiled.filename=compiled.id;compiled.paths=Module._nodeModulePaths(root);
compiled._compile(bundle.outputFiles[0].text,compiled.filename);
const api=compiled.exports;
const ref=relative=>import(pathToFileURL(path.join(referenceRoot,relative)).href);

// The original inspection generator predates mesh-only scale children. Fold
// verified identity children back onto joints for its read, preserving the
// current root hierarchy and authored poses. Nothing on disk is rewritten.
const geometryRelative='StarWars-阿卡林天行者-R/models/entity/skin/tie_fighter_pilot.geo.json';
const restored=JSON.parse(fs.readFileSync(path.join(referenceRoot,geometryRelative),'utf8'));
const restoredBones=restored['minecraft:geometry'][0].bones;
for(const bone of restoredBones.filter(b=>/_hose(?:\d+)?$/.test(b.name))){
  const mesh=restoredBones.find(b=>b.name===bone.name+'_mesh');
  assert(mesh&&mesh.parent===bone.name&&!mesh.rotation&&JSON.stringify(mesh.pivot)===JSON.stringify(bone.pivot));
  bone.cubes=structuredClone(mesh.cubes);
}
restored['minecraft:geometry'][0].bones=restoredBones.filter(b=>!/_hose(?:\d+)?_mesh$/.test(b.name));
const originalSource=JSON.stringify(restored);
const readFile=fs.readFileSync;
let original,model,hose,reuse,shape,molang,cloth,player;
try{
  fs.readFileSync=function(file,...args){
    if(typeof file==='string'&&path.resolve(file)===path.join(referenceRoot,geometryRelative))return originalSource;
    return readFile.call(this,file,...args);
  };
  original=await ref('.src/tools/inspect-tie-pilot-hoses.mjs');
  model=await ref('.src/physics/tie-pilot-hose-model.mjs');
  hose=await ref('.src/physics/tie-pilot-hose-runtime.mjs');
  reuse=await ref('.src/physics/tie-pilot-hose-reuse.mjs');
  shape=await ref('.src/physics/tie-pilot-hose-shape.mjs');
  molang=await ref('.sample/ClothPhysics/tools/molang.mjs');
  const previous=Object.fromEntries(['WIND','FLUTTER','AIR'].map(k=>[k,process.env[k]]));
  try{
    // Common baseline: gravity/drag and wearer motion only. Environmental
    // forces belong to the caller, not to either compared collision solver.
    for(const k of Object.keys(previous))process.env[k]='0';
    cloth=await ref('.sample/ClothPhysics/tools/cloth.mjs');
  }finally{for(const [k,v] of Object.entries(previous))if(v===undefined)delete process.env[k];else process.env[k]=v;}
  player=await ref('.sample/ClothPhysics/tools/test-player.mjs');
}finally{fs.readFileSync=readFile;}

const axes=['x','y','z'],add=(a,b)=>a.map((v,i)=>v+b[i]),sub=(a,b)=>a.map((v,i)=>v-b[i]);
const unit=a=>a.map(v=>v/Math.hypot(...a));
const world=(frame,p)=>add(frame.position,axes.map((_,i)=>
  frame.normal[i]*p[0]+frame.tangent[i]*p[1]+frame.binormal[i]*p[2]));
function frameAt(transform,bone,pivot=original.geometry.bones.find(b=>b.name===bone).pivot??[0,0,0]){
  const p=transform(bone,pivot);
  const x=unit(sub(transform(bone,add(pivot,[1,0,0])),p)),y=unit(sub(transform(bone,add(pivot,[0,1,0])),p));
  return api.curveChainFrame(p,y,x);
}
function posesAt(bones={}){
  const transform=original.transforms({bones});
  return Object.fromEntries(original.geometry.bones.map(b=>{
    const f=frameAt(transform,b.name),r=model.frameEuler([f.normal,f.tangent,f.binormal]);
    return [b.name,{t:Object.fromEntries(axes.map((a,i)=>[a,f.position[i]])),
      r:Object.fromEntries(axes.map((a,i)=>[a,r[i]])),s:{x:1,y:1,z:1}}];
  }));
}
function hoseFixture(){
  const document=api.createDefaultProjectDocument(),geometry=structuredClone(original.geometry);
  const bindings=geometry.bones.map(b=>({uuid:b.name,name:b.name,path:b.name}));
  // Use the same skeleton, segments and two measured poses. Canonical shared
  // driver is the right hose in both implementations.
  for(const [index,side] of model.SIDES.entries()){
    const owner=`benchmark_hose${index}`;geometry.bones.push({name:owner,pivot:[0,0,0]});
    bindings.push({uuid:owner,name:owner,path:owner});
    const group=api.createDefaultGroupPhysics(owner);document.groups[owner]=group;
    const c=group.curveChain,h=model.hoses[side];
    Object.assign(c,{enabled:true,mode:'chain',segmentGroupUuids:h.bones.map(b=>b.name),driveGroup:'pilot',
      minStretch:hose.settings.minStretch,maxStretch:hose.settings.maxStretch,
      maxBendAngle:model.referenceMaximumBend,shapeRetention:1,quality:'high'});
    c.startEndpoint.parentGroupUuid='skin_body';c.endEndpoint.parentGroupUuid='skin_head';
    c.startEndpoint.fixedLength=h.lengths[0];c.endEndpoint.fixedLength=h.endOffset;
    for(const [i,name] of ['new3','new2'].entries()){
      const t=original.transforms(original.animations[`animation.tie_fighter_pilot.${name}`]);
      const r=api.createCurveChainReference();r.id=name;r.name=name;r.recordedTime=i;
      r.points=h.bones.map(b=>t(b.name,b.pivot));
      r.points.push(t(h.bones.at(-1).name,add(h.bones.at(-1).pivot,[0,h.endOffset,0])));
      r.segmentFrames=h.bones.map(b=>frameAt(t,b.name));
      r.startFrame=api.curveChainFrame(r.points[0],sub(r.points[1],r.points[0]),r.segmentFrames[0].normal);
      r.endFrame=api.curveChainFrame(r.points.at(-1),sub(r.points.at(-1),r.points.at(-2)),r.segmentFrames.at(-1).normal);
      r.startParentFrame=frameAt(t,'skin_body');r.endParentFrame=frameAt(t,'skin_head');
      c.references.push(r);
    }
    group.curveChain=api.calibrateCurveChain(c).config;
  }
  return {document,geometry,bindings,scene:api.createCurveChainScene(document,geometry,bindings)};
}
const expensiveMath=new Set(['sqrt','sin','cos','tan','asin','acos','atan','atan2','exp','ln','pow']);
const countedExpression=expressionMapper(api.parseExpression);
const empty=()=>({assignments:0,statementNodes:0,scalarOperators:0,mathCalls:0,nonlinearMath:0,blockQueries:0,boneQueries:0});
function originalProgram(initial,chunks,channels){
  const counters=empty(),instrument=nodes=>nodes.flat(Infinity).flatMap(n=>[
    {kind:'set',name:'t.spbench',expr:`q.sp_benchmark(${+(n.kind==='set')})`},
    n.kind==='if'?{...n,yes:instrument(n.yes),no:instrument(n.no)}:n.kind==='loop'?{...n,body:instrument(n.body)}:n
  ]);
  const v={},q={sp_benchmark:set=>{counters.assignments+=set;counters.statementNodes++;return 0;},
    sp_op:value=>{counters.scalarOperators++;return value;}};
  Object.defineProperty(v,'__opt',{value:key=>v[key]});
  const math=Object.fromEntries(Object.entries(molang.MATH).map(([k,fn])=>[k,(...args)=>{counters.mathCalls++;if(expensiveMath.has(k))counters.nonlinearMath++;return fn(...args);}]));
  const compile=ns=>new Function('v','q','M',`const t={__opt:n=>t[n]};${molang.toJs(ns)}`);
  const init=compile(initial),steps=chunks.map(ns=>compile(instrument(mapNodes(ns,countedExpression,true))));
  const out=channels.map(c=>new Function('v','q','M',`const t={__opt:n=>t[n]};${molang.toJs(instrument(mapNodes(c.nodes??[],countedExpression,true)))}${molang.jsReturn(countedExpression(c.value))}`));
  return {v,q,counters,resetCounts:()=>Object.assign(counters,empty()),init:()=>init(v,q,math),
    step:()=>{steps.forEach(fn=>fn(v,q,math));out.forEach(fn=>fn(v,q,math));}};
}
function originalHose(){
  const channels=Object.values(reuse.animatedBonesReuse()).flatMap(b=>Object.values(b).flat().map(value=>({value})));
  const runtime=originalProgram(reuse.initializeReuse(),reuse.captureChunksReuse(),channels);
  let time=0,bones={},dt=1/60;
  Object.assign(runtime.q,{life_time:()=>time,anim_time:()=>time,delta_time:()=>dt,frame_alpha:()=>1,
    is_in_ui:()=>0,is_riding:()=>0,position:i=>i===1?64:0,body_y_rotation:()=>0,head_y_rotation:()=>0,target_y_rotation:()=>0,
    bone_orientation_trs:name=>{
      runtime.counters.boneQueries++;
      const match=/tfp_socket_(r|l)_(\w+)/.exec(name),s=match[1],key=match[2];
      const t=original.transforms({bones}),p=t(key[0]==='a'?'skin_body':'skin_head',model.hoses[s].markers[key]);
      return {t:Object.fromEntries(axes.map((a,i)=>[a,p[i]]))};
    }});
  runtime.init();Object.assign(runtime.v,{tfp_active:1,tfp_visible:1,tfp_units:.9375/16});
  return {...runtime,tick:(next={},seconds=1/60)=>{bones=next;dt=seconds;time+=dt;runtime.step();},
    points:side=>Array.from({length:17},(_,i)=>axes.map(a=>runtime.v[`tfp_${side}p${i}${a}`]))};
}
function originalCape(){
  const runtime=originalProgram([], [cloth.program()],cloth.channels());
  let time=0,position=[.5,64,.3],rotation=[0,0,0],dt=1/60,frameAlpha=1,overrides={};
  const bones=()=>({body:{t:{x:0,y:24,z:0},r:Object.fromEntries(axes.map((a,i)=>[a,rotation[i]]))},
    rightleg:{t:{x:-1.9,y:12,z:0},r:{x:0,y:0,z:0}},leftleg:{t:{x:1.9,y:12,z:0},r:{x:0,y:0,z:0}}});
  Object.assign(runtime.q,{anim_time:()=>Math.min(time,.5),life_time:()=>time,delta_time:()=>dt,frame_alpha:()=>frameAlpha,
    position:i=>position[i]+(i===1?1.62:0),body_y_rotation:()=>0,is_riding:()=>0,
    bone_orientation_trs:name=>{runtime.counters.boneQueries++;return overrides[name]??bones()[name]??player.upperBone(name);},
    get_root_locator_offset:()=>0,has_armor_slot:()=>0,has_cape:()=>1,is_in_ui:()=>0,is_spectator:()=>0,is_item_name_any:()=>0,
    is_on_ground:()=>1,is_on_fire:()=>0,time_stamp:()=>5000+Math.floor(time*20+.001),
    is_in_water:()=>0,is_in_contact_with_water:()=>0,is_in_lava:()=>0,is_in_water_or_rain:()=>0,
    entity_biome_has_any_tags:()=>0,time_of_day:()=>.25,cape_flap_amount:()=>0,is_local_player:()=>1,
    distance_from_camera:()=>50,rotation_to_camera:i=>i?180:-10,
    block_has_any_tag:(x,y,z,...tags)=>{runtime.counters.blockQueries++;return +(y<64&&tags.includes('minecraft:is_pickaxe_item_destructible'));},
    block_has_all_tags:(x,y,z,...tags)=>{runtime.counters.blockQueries++;return +(y<64&&tags.every(t=>t==='minecraft:is_pickaxe_item_destructible'));}
  });
  runtime.init();
  return {...runtime,tick:(next={},seconds=1/60)=>{dt=seconds;time+=dt;position=next.position??position;rotation=next.rotation??rotation;frameAlpha=next.frameAlpha??1;overrides=next.poses??{};runtime.step();},
    points:()=>Array.from({length:36},(_,i)=>axes.map(a=>runtime.v[`cp${i.toString(36)}${a}`]))};
}
function measuredPlugin(scene,kind,poses){
  const program=kind==='hose'?api.compileCurveChainScene(scene,'benchmark'):api.compileDeformableScene(scene,'benchmark');
  const mapped=new Map(),map=ns=>{
    if(!mapped.has(ns))mapped.set(ns,mapNodes(ns,text=>typeof text==='string'?`q.spops_enabled?(${countedExpression(text)}):(${text})`:text));
    return mapped.get(ns);
  };
  const rawChannels=Object.fromEntries(Object.entries(program.rawChannels).map(([bone,channels])=>[bone,
    Object.fromEntries(Object.entries(channels).map(([channel,values])=>[channel,values.map(countedExpression)]))]));
  const metrics=api.metricProgram({...program,frameChunks:program.frameChunks.map(map),rawChannels}),profile={},profiled=new Map();
  const instrument=ns=>ns.map(n=>n.kind==='set'?[
    n,api.A('t.sp_profile',`q.sp_profile_enabled?q.sp_profile('${n.name}',${/^v\.dsupport.*fallback$/.test(n.name)?n.name:0}):0`)
  ]:n.kind==='if'?{...n,yes:instrument(n.yes),no:instrument(n.no)}:{...n,body:instrument(n.body)}).flat(Infinity);
  if(process.env.SP_PROFILE)metrics.program.frameChunks=metrics.program.frameChunks.map(ns=>{
    if(!profiled.has(ns))profiled.set(ns,instrument(ns));return profiled.get(ns);
  });
  const sim=kind==='hose'?api.simulateCurveChainScene(scene,poses,metrics.program):api.simulateDeformableScene(scene,poses,metrics.program);
  sim.scope.q.sp_profile_enabled=1;sim.scope.q.sp_profile=(name,value)=>{
    if(/^v\.dsupport.*fallback$/.test(name))profile['fallback:'+value]=(profile['fallback:'+value]??0)+1;
    if(['t.saxis','t.sfast','t.spossible','t.pchit','t.scorner','t.shit0','t.ownerNear'].includes(name))profile['count:'+name]=(profile['count:'+name]??0)+1;
    const key=/^t\.pc/.test(name)?'pointContact':/^t\.s|^t\.owner/.test(name)?'surfaceContact':
      /^t\.terrain|^t\.block|^t\.dcell/.test(name)?'terrain':name;
    profile[key]=(profile[key]??0)+1;return 0;
  };
  metrics.attach(sim);const extra={mathCalls:0,nonlinearMath:0,boneQueries:0,scalarOperators:0};
  sim.scope.q.spops_enabled=1;sim.scope.q.sp_op=value=>{extra.scalarOperators++;return value;};
  const originalMath=sim.scope.math;
  sim.scope.math=Object.fromEntries(Object.entries(originalMath).map(([k,fn])=>[k,(...args)=>{extra.mathCalls++;if(expensiveMath.has(k))extra.nonlinearMath++;return fn(...args);}]));
  const query=sim.scope.q.bone_orientation_trs;
  sim.scope.q.bone_orientation_trs=(...args)=>{extra.boneQueries++;return query(...args);};
  return {sim,program,profile,resetCounts:()=>{metrics.reset();for(const k of Object.keys(extra))extra[k]=0;for(const k of Object.keys(profile))delete profile[k];},
    counters:()=>({...metrics.counters,...extra}),step:(dt=1/60)=>{sim.step(dt);sim.transforms();}};
}
const boneExpressions=bones=>Object.values(bones).flatMap(b=>Object.values(b).flat()).map(String);
function expressionSize(texts){
  const compact=api.minifier({frequencyText:texts.join('')});
  const normalized=texts.map(compact);
  return {expressionBytes:Buffer.byteLength(texts.join('')),
    normalizedExpressionBytes:Buffer.byteLength(normalized.join('')),
    maxExpressionBytes:Math.max(...texts.map(s=>Buffer.byteLength(s)))};
}
const size=program=>({...expressionSize([...program.initializeSources,...Object.values(program.computeAnimations).map(a=>a.anim_time_update),
    ...boneExpressions(program.animation().bones)]),
  jsonBytes:Buffer.byteLength(JSON.stringify({initialize:program.initializeSources,animations:program.computeAnimations,output:program.animation()})),
  carriers:Object.keys(program.computeAnimations).length});
function referenceSize(kind){
  if(kind==='hose'){
    const texts=[molang.toMolang(reuse.initializeReuse()),...reuse.captureChunksReuse().map(molang.toMolang),
      ...boneExpressions(reuse.animatedBonesReuse())];
    return expressionSize(texts);
  }
  return expressionSize([molang.toMolang(cloth.program()),...cloth.channels().map(c=>molang.toMolang(c.nodes)+'return '+c.value+';')]);
}
function floatRuntime(program,poses){
  const map=expressionMapper(api.parseExpression,'float32'),compile=api.executor(),cache=new Map();
  const compileNodes=ns=>{
    if(!cache.has(ns))cache.set(ns,compile(mapNodes(ns,map)));
    return cache.get(ns);
  };
  const scope={v:floatVariables(),t:floatVariables(),q:{life_time:0,delta_time:0,sp_round:roundValue,
    bone_orientation_trs:name=>roundValue(poses[name])},c:{},math:api.testMath};
  const init=compileNodes(program.initialize),steps=program.frameChunks.map(compileNodes);
  init(scope);
  return {scope,step(next){
    poses=next;scope.q.life_time=Math.fround(scope.q.life_time+1/60);
    for(const run of steps){scope.t=floatVariables();run(scope);}
  }};
}
const sourceFiles=['.src/physics/tie-pilot-hose-runtime.mjs','.src/physics/tie-pilot-hose-shape.mjs',
  '.src/physics/tie-pilot-hose-model.mjs','.src/physics/tie-pilot-hose-reuse.mjs',
  '.src/physics/tie-pilot-hose-rod.mjs','.src/tools/inspect-tie-pilot-hoses.mjs',
  '.sample/ClothPhysics/tools/cloth.mjs','.sample/ClothPhysics/tools/grid.mjs',
  '.sample/ClothPhysics/tools/molang.mjs',geometryRelative,
  geometryRelative.replace('models/entity/skin/','animations/skin/').replace('.geo.json','.animation.json')];
const mean=(counts,frames)=>Object.fromEntries(Object.entries(counts).map(([k,v])=>[k,v/frames]));
const report={method:'Executed scalar assignments, statement visits, math and query calls, including bone channels. No renderer or wall-clock timing.',
  sizeMethod:'Unique compute expressions plus initialization and every output channel. normalizedExpressionBytes applies the same scalar-name minifier to both projects; excludes JSON routing and geometry. Reference cape includes its environmental code.',
  referenceRevision:execFileSync('git',['rev-parse','HEAD'],{cwd:referenceRoot,encoding:'utf8'}).trim(),
  clothRevision:execFileSync('git',['rev-parse','HEAD'],{cwd:path.join(referenceRoot,'.sample/ClothPhysics'),encoding:'utf8'}).trim(),
  referenceHashes:Object.fromEntries(sourceFiles.map(file=>[file,createHash('sha256').update(fs.readFileSync(path.join(referenceRoot,file))).digest('hex')])),
  referenceRoot,referenceGeometry:'Current formal model, identity mesh children folded back for original inspection only',hoses:{},cape:{}};

if(!process.argv.includes('--cape')){
  const fixture=hoseFixture(),p=measuredPlugin(fixture.scene,'hose',posesAt()),r=originalHose();
  report.hoses.size=size(p.program);
  report.hoses.calibration=fixture.scene.chains.map((chain,j)=>({side:model.SIDES[j],
    minBindingSegment:Math.min(...chain.bindLengths.slice(1,-1)),
    minReferenceSegment:Math.min(...chain.lengths[0].slice(1,-1)),twistPreferences:chain.twistPreferences,
    originalTwist:['new3','new2'].map(n=>shape.references[n].sides[model.SIDES[j]].twist)}));
  report.hoses.originalSize=referenceSize('hose');
  report.hoses.referenceFit={};
  for(const name of ['new3','new2']){
    const bones=original.animations[`animation.tie_fighter_pilot.${name}`].bones;
    p.sim.setPoses(posesAt(bones));p.step();for(let i=0;i<10;i++)r.tick(bones);
    report.hoses.referenceFit[name]=model.SIDES.map((side,index)=>{
      const reference=shape.references[name].sides[side].points;
      const start=p.sim.scope.v,frame=api.curveChainFrame(
        axes.map(a=>start[`cc${index}_startp${a}`]),
        axes.map((_,j)=>start[`cc${index}_startm${j}1`]),axes.map((_,j)=>start[`cc${index}_startm${j}0`]));
      const errors=points=>points.map((v,i)=>Math.hypot(...sub(v,reference[i])));
      const summarize=e=>({rms:Math.sqrt(e.reduce((s,x)=>s+x*x,0)/e.length),max:Math.max(...e)});
      return {side,original:summarize(errors(r.points(side))),plugin:summarize(errors(p.sim.points(index).map(pt=>world(frame,pt)))),
        diagnostics:p.sim.diagnostics()[index],iterations:start[`cc${index}_iterations`]};
    });
  }
  report.hoses.cases={};
  const cases={stationary:()=>({}),turn:t=>({head:{rotation:[Math.sin(t*1.6)*40,Math.sin(t*1.1)*75,Math.sin(t*.9)*12]}}),
    commonTranslation:t=>({root:{position:[t*3,0,0]}})};
  for(const [name,poseAt] of Object.entries(cases)){
    let highestLength=0,highestBend=0,maxIterations=0;
    for(let i=0;i<120;i++){
      if(i===60){p.resetCounts();r.resetCounts();}
      const bones=poseAt(i/60);p.sim.setPoses(posesAt(bones));p.step();r.tick(bones);
      for(const d of p.sim.diagnostics()){highestLength=Math.max(highestLength,d.lengthResidual);highestBend=Math.max(highestBend,d.bendResidual);}
      maxIterations=Math.max(maxIterations,...model.SIDES.map((_,j)=>p.sim.scope.v[`cc${j}_iterations`]??0));
    }
    report.hoses.cases[name]={original:mean(r.counters,60),plugin:mean(p.counters(),60),highestLength,highestBend,maxIterations};
  }
  const sine=(t,f,a)=>Math.sin(t*f)*a;
  const motions={
    turn:cases.turn,
    runJump:t=>({root:{position:[t*3,Math.max(0,sine(t,4,1)),sine(t,1,1)]},
      body:{rotation:[sine(t,2,18),0,sine(t,4,8)]},head:{rotation:[sine(t,1.4,30),sine(t,1.7,50),0]}}),
    crouch:t=>({body:{rotation:[(1+Math.sin(t*2))*15,0,0],position:[0,-(1+Math.sin(t*2))*1.5,0]},
      head:{rotation:[sine(t,1.2,30),sine(t,1.7,60),0]}}),
    allAxes:t=>({head:{rotation:[sine(t,1.9,90),sine(t,2.3,180),sine(t,1.3,90)]}}),
    sudden:t=>t<1?{}:t<2?{head:{rotation:[70,135,45]}}:{head:{rotation:[-60,-150,-40]}}
  };
  const single=floatRuntime(p.program,posesAt()),stressPoses=[
    ...['new3','new2'].map(n=>original.animations[`animation.tie_fighter_pilot.${n}`].bones),
    ...Object.values(motions).flatMap(poseAt=>Array.from({length:13},(_,i)=>poseAt(i/4)))
  ];
  const precision={samples:stressPoses.length,maxPointDifference:0,length:0,bend:0,endpoint:0,section:0};
  for(const bones of stressPoses){
    const poses=posesAt(bones);single.step(poses);p.sim.setPoses(poses);p.sim.step(0);
    fixture.scene.chains.forEach((chain,j)=>{
      const v=single.scope.v,b=`cc${j}_`;
      const points=Array.from({length:chain.bones.length+1},(_,i)=>axes.map(a=>v[b+`p${i}_${a}`]));
      for(const [i,point] of points.entries()){
        assert.ok(point.every(Number.isFinite),'float32 positions must stay finite');
        precision.maxPointDifference=Math.max(precision.maxPointDifference,Math.hypot(...sub(point,p.sim.points(j)[i])));
      }
      for(const key of ['length','bend','endpoint','section'])precision[key]=Math.max(precision[key],v[b+key+'Residual']);
    });
  }
  report.hoses.float32=precision;
  report.hoses.sweep={};
  for(const fps of process.argv.includes('--quick')?[]:[20,60,120])for(const [name,poseAt] of Object.entries(motions)){
    p.resetCounts();r.resetCounts();
    const quality={endpoint:0,length:0,bend:0,section:0,originalLength:0,originalBend:0,pointDifference:0,weightDifference:0,iterations:0,originalIterations:0,iterationTotal:0,originalIterationTotal:0,unreachable:0};
    const frames=fps*3;
    for(let i=0;i<frames;i++){
      const bones=poseAt(i/fps);p.sim.setPoses(posesAt(bones));p.step(1/fps);r.tick(bones,1/fps);
      p.sim.diagnostics().forEach((d,j)=>{
        const side=model.SIDES[j],v=p.sim.scope.v,prefix=`cc${j}_`;
        quality.endpoint=Math.max(quality.endpoint,d.endpointResidual);quality.section=Math.max(quality.section,d.sectionResidual);
        quality.length=Math.max(quality.length,d.lengthResidual);quality.bend=Math.max(quality.bend,d.bendResidual);
        quality.unreachable+=+d.unreachable;quality.iterations=Math.max(quality.iterations,v[prefix+'iterations']);
        quality.weightDifference=Math.max(quality.weightDifference,Math.abs(d.weight-r.v.tfp_pose_weight));
        quality.originalIterations=Math.max(quality.originalIterations,r.v[`tfp_${side}iterations`]);
        quality.iterationTotal+=v[prefix+'iterations'];quality.originalIterationTotal+=r.v[`tfp_${side}iterations`];
        const old=r.points(side),frame=api.curveChainFrame(axes.map(a=>v[prefix+'startp'+a]),
          axes.map((_,k)=>v[prefix+`startm${k}1`]),axes.map((_,k)=>v[prefix+`startm${k}0`]));
        p.sim.points(j).forEach((pt,k)=>quality.pointDifference=Math.max(quality.pointDifference,Math.hypot(...sub(world(frame,pt),old[k]))));
        const directions=old.slice(1).map((p,k)=>sub(p,old[k]));
        directions.forEach((edge,k)=>{
          const rest=model.hoses[side].lengths[k],len=Math.hypot(...edge);
          quality.originalLength=Math.max(quality.originalLength,rest*hose.settings.minStretch-len,len-rest*hose.settings.maxStretch);
          if(k)quality.originalBend=Math.max(quality.originalBend,
            Math.acos(Math.max(-1,Math.min(1,unit(edge).reduce((s,v,a)=>s+v*unit(directions[k-1])[a],0))))*180/Math.PI-model.referenceMaximumBend);
        });
      });
    }
    report.hoses.sweep[`${name}@${fps}`]={...quality,original:mean(r.counters,frames),plugin:mean(p.counters(),frames)};
  }
}
if(!process.argv.includes('--hose')){
  const fixture=api.capeFixture();
  fixture.document.world.substepsPerFrame=3;fixture.document.world.solverIterations=2;
  Object.assign(fixture.cape.cloth,{qualitySteps:2,airDamping:2});
  Object.assign(fixture.cape.cloth.stiffness,{tension:10000,compression:10000,shear:0,bending:0});
  Object.assign(fixture.cape.cloth.damping,{tension:0,compression:0,shear:0,bending:0});
  fixture.cape.cloth.collisions.distanceMin=.5/16;
  fixture.wind.enabled=false;fixture.body.collision.thicknessOuter=0;fixture.body.collision.friction=0;
  fixture.geometry.bones[0].cubes[0]={origin:[-4,12,-2],size:[8,12,4],uv:[0,0]};
  fixture.geometry.bones[1].cubes[0]={origin:[-5,8,2],size:[10,16,1],uv:[0,0]};
  fixture.cape.referencePoints=Array.from({length:36},(_,i)=>{
    const x=i%6,y=Math.floor(i/6);
    return {key:`0:${x/5},${y/5},0`,position:[-5+x*2,[8,11,14,17,20,24][y],2.5]};
  });
  fixture.document.world.gravity=[0,-16,0];
  if(process.env.SP_CAPE_FULL){
    for(const [name,pivot,origin,size] of [
      ['rightarm',[-5,22,0],[-8,12,-2],[4,12,4]],
      ['leftarm',[5,22,0],[4,12,-2],[4,12,4]],
      ['rightleg',[-1.9,12,0],[-3.9,0,-2],[4,12,4]],
      ['leftleg',[1.9,12,0],[-.1,0,-2],[4,12,4]]
    ]){
      const config=api.createDefaultGroupPhysics(name);config.collision.enabled=true;
      config.collision.thicknessOuter=0;config.collision.friction=0;
      fixture.document.groups[name]=config;
      fixture.geometry.bones.push({name,pivot,cubes:[{origin,size,uv:[0,0]}]});
      fixture.bindings.push({uuid:name,name,path:name});
      fixture.poses[name]={t:Object.fromEntries(axes.map((a,i)=>[a,pivot[i]])),r:{x:0,y:0,z:0},s:{x:1,y:1,z:1}};
    }
  }
  const scene=fixture.scene(),p=measuredPlugin(scene,'cape',fixture.poses),r=originalCape();
  let position=[.5,64,.3];
  p.sim.scope.q.position=i=>position[i];p.sim.scope.q.model_scale=.9375/16;
  p.sim.scope.q.relative_block_has_any_tag=(x,y,z)=>{p.extraBlockQueries=(p.extraBlockQueries??0)+1;return +(y+position[1]<64);};
  const sample=(t,kind,dt=1/60)=>{
    const stepped=Math.floor(t*20+.001)/20;
    position=kind==='running'?[.5,64,.3+stepped*5.6]:[.5,64,.3];
    const rotation=kind==='bending'?[Math.sin(t*2)*30,0,0]:[0,0,0];
    const poses=structuredClone(fixture.poses);poses.body.r=Object.fromEntries(axes.map((a,i)=>[a,rotation[i]]));
    for(const name of ['rightarm','leftarm'])if(poses[name]){
      const rest=fixture.poses[name],position=add([0,24,0],api.rotate(api.modelRotation(rotation),[rest.t.x,rest.t.y-24,rest.t.z]));
      poses[name].t=Object.fromEntries(axes.map((a,i)=>[a,position[i]]));poses[name].r={...poses.body.r};
    }
    const frameAlpha=Math.max(0,t*20-Math.floor(t*20+.001));
    p.sim.scope.q.frame_alpha=frameAlpha;
    p.sim.setPoses(poses);p.step(dt);r.tick({position,rotation,frameAlpha,poses},dt);
  };
  report.cape.size=size(p.program);report.cape.topology={particles:scene.points.length,tiles:scene.tiles.length,links:scene.links.length};
  report.cape.originalSize=referenceSize('cape');
  report.cape.cases={};
  for(const fps of [20,60,120])for(const name of ['stationary','running','bending']){
    for(let f=0;f<11*fps;f++){
      if(f===10*fps){p.resetCounts();r.resetCounts();p.extraBlockQueries=0;}
      sample((f+1)/fps,name,1/fps);
    }
    const points=r.points(),originalHem=points.slice(30).reduce((sum,pt)=>sum+pt[1],0)/6;
    const pluginHem=scene.points.flatMap((pt,i)=>pt.rest[1]===8?[p.sim.scope.v[`dp${i}y`]]:[]).reduce((s,x)=>s+x,0)/6;
    const key=`${name}@${fps}`;
    report.cape.cases[key]={original:mean(r.counters,fps),plugin:mean({...p.counters(),blockQueries:p.extraBlockQueries},fps),
      pluginSleeping:!!p.sim.scope.v.dsleep,originalSleeping:r.v.cwqt>=30,hemHeight:{original:originalHem,plugin:pluginHem}};
    if(process.env.SP_PROFILE)report.cape.cases[key].profile={...Object.fromEntries(Object.entries(p.profile).sort((a,b)=>b[1]-a[1]).slice(0,20)),
      ...Object.fromEntries(Object.entries(p.profile).filter(([k])=>k.startsWith('fallback:')))};
  }
}
console.log(JSON.stringify(report,null,2));
if(process.argv.includes('--write'))fs.writeFileSync(path.join(root,'tests/reference-specialties-results.json'),JSON.stringify(report,null,2)+'\n');
