import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import JSZip from 'jszip';
import {createDefaultProjectDocument,createDefaultGroupPhysics,createPinZoneObject} from '../src/presets/physics-presets';
import {createPhysicsScene,isDeformable} from '../src/runtime/scene';
import {curveChainBindPoses} from '../src/runtime/curve-chain';
import {fragmentRuntime} from './fragment-runtime';
import {buildPhysicsFragments,buildBakedFragments,geometryFragment,exportFileName,safePath,zipPack,validateExportOptions} from '../src/io/archive';
import {PackageRuntime} from '../src/io/package-runtime';
import {openNativeModel,openPhysicsExportDialog,exportOptions,exportTargetFields,defaultPhysicsFileName} from '../src/ui/package-dialogs';
import {physicsStore,PhysicsStore} from '../src/state/store';
import {setPackageIOHook,defaultPackageIOHook} from '../src/hooks/package-io';
import {minifier,weightedBlocks} from '../src/runtime/ragdoll/core/minify.mjs';
import type {ExportPhysicsOptions} from '../src/types/physics';
import type {Geometry} from '../src/runtime/rigid';

const options:ExportPhysicsOptions={
  targetKind:'entity',targetIdentifier:'test:subject',geometryAlias:'default',
  renderController:'controller.render.subject',fileName:'subject_physics'
};
test('blank export targets and filenames fall back while nonempty invalid targets still fail',()=>{
  (globalThis as any).Project={name:'  cape:cloth?  '};
  try{
    for(const empty of [undefined,'','   ']){
      const result=exportOptions({target_identifier:empty,geometry_alias:empty,render_controller:empty,file_name:empty});
      assert.equal(result.targetIdentifier,'minecraft:armor_stand');
      assert.equal(result.geometryAlias,'default');
      assert.equal(result.renderController,'controller.render.default');
      assert.equal(result.fileName,'cape_cloth__physics');
      assert.doesNotThrow(()=>validateExportOptions(result,true));
    }
    assert.throws(()=>validateExportOptions(exportOptions({target_identifier:' invalid '}),true));
    assert.throws(()=>validateExportOptions(exportOptions({render_controller:'invalid'}),true));
    for(const flexible of [true,false]){
      const fields=exportTargetFields(flexible);
      assert.equal(fields.target_identifier.value,'minecraft:armor_stand');
      assert.equal(fields.render_controller.value,'controller.render.default');
      assert.ok(Object.values(fields).every(field=>!field.description));
    }
    (globalThis as any).Project={model_identifier:'geometry.example'};
    assert.equal(defaultPhysicsFileName(),'geometry.example_physics');
    delete (globalThis as any).Project;
    assert.equal(defaultPhysicsFileName(),'simple_physics_physics');
  }finally{delete (globalThis as any).Project;}
});

test('physics ZIP dialog accepts completely blank export fields without weakening validation',async({mock})=>{
  const requests:any[]=[],errors:any[]=[];let dialog:any;
  const project={uuid:'blank-export',name:'blank'};
  const restore={Project:(globalThis as any).Project,Dialog:(globalThis as any).Dialog,Blockbench:(globalThis as any).Blockbench};
  mock.method(physicsStore,'getStats',()=>({cloths:1,softBodies:0}) as any);
  mock.method(physicsStore,'getDocumentSnapshot',()=>createDefaultProjectDocument());
  Object.assign(globalThis,{Project:project,Dialog:class {constructor(options:any){dialog=options;}show(){}},
    Blockbench:{showMessageBox:(e:any)=>errors.push(e)}});
  setPackageIOHook({async exportPhysicsArchive(request){requests.push(request);return {success:true};}});
  try{
    openPhysicsExportDialog();
    dialog.onConfirm({target_identifier:' ',geometry_alias:'',render_controller:' ',file_name:'  '});
    await Promise.resolve();
    assert.equal(errors.length,0);assert.equal(requests.length,1);
    assert.equal(requests[0].options.targetIdentifier,'minecraft:armor_stand');
    assert.equal(requests[0].options.renderController,'controller.render.default');
    assert.equal(requests[0].options.fileName,'blank_physics');
  }finally{
    setPackageIOHook(defaultPackageIOHook);
    for(const[key,value]of Object.entries(restore))if(value===undefined)delete (globalThis as any)[key];else (globalThis as any)[key]=value;
  }
});

test('physics exports use distinct icons and share actions in native export and the final physics menu group',()=>{
  const source=fs.readFileSync('src/index.ts','utf8');
  assert.match(source,/new Action\('simple_physics_export_package',\s*\{\s*name: '导出物理资源包\.\.\.',\s*description: '[^']*',\s*icon: 'science'/);
  assert.match(source,/new Action\('simple_physics_export_config',\s*\{\s*name: '导出物理配置\.\.\.',\s*icon: 'hub'/);
  for(const action of ['actionExportPackage','actionExportConfig']){
    assert.ok(source.includes(`MenuBar.addAction(${action}, 'file.export')`));
  }
  const menu=source.slice(source.indexOf("'simple_physics_menu'"),source.indexOf('MenuBar.addMenu(physicsBarMenu'));
  assert.match(menu,/\},\s*'_',\s*actionExportPackage,\s*actionExportConfig\s*\],\s*\{\s*name: '物理'/);
});

test('bake menu retains only native animation and pose actions without a baked ZIP dialog',()=>{
  const source=fs.readFileSync('src/index.ts','utf8'),bake=fs.readFileSync('src/ui/bake-actions.ts','utf8');
  assert.match(source,/name: '烘焙',\s*icon: 'local_fire_department',\s*children: \[actionBakeAnimation, actionBakePose\]/);
  for(const text of [source,bake]){
    assert.doesNotMatch(text,/openBaked(?:Pack)?ExportDialog|simple_physics_export_baked_zip|actionExportBakedZip|导出烘焙片段/);
  }
  assert.doesNotMatch(bake,/function exportBaked\b|hasFlexibleBodies/);
});
function fixture(kind:'rigid'|'cloth'|'soft'|'mixed'='rigid'){
  const document=createDefaultProjectDocument();
  document.world.virtualGround.enabled=false;
  const body=createDefaultGroupPhysics('body'),cloth=createDefaultGroupPhysics('cloth');
  body.rigidBody.enabled=kind==='rigid'||kind==='mixed';
  cloth.cloth.enabled=kind==='cloth'||kind==='mixed';
  cloth.cloth.subdivisionsU=1;cloth.cloth.subdivisionsV=1;
  cloth.softBody.enabled=kind==='soft';
  cloth.softBody.subdivisions=1;
  document.groups={body,cloth};
  const geometry:Geometry={description:{identifier:'geometry.subject',texture_width:64,texture_height:64,visible_bounds_width:6},bones:[
    {name:'body',pivot:[0,20,0],cubes:[{origin:[-2,18,-2],size:[4,4,4],uv:[0,0]}]},
    {name:'cloth',parent:'body',pivot:[0,20,0],cubes:[{origin:[-2,14,3],size:[4,6,kind==='soft'?4:.5],uv:[0,0]}]},
    {name:'untouched',parent:'body',pivot:[3,20,0],cubes:[{origin:[3,18,0],size:[1,2,1],uv:[32,32]}]}
  ]};
  const bindings=geometry.bones.map(b=>({uuid:b.name,name:b.name,path:JSON.stringify(b.parent?[b.parent,b.name]:[b.name])}));
  return {document,geometry,bindings,scene:createPhysicsScene(document,geometry,bindings)};
}
function jsonFiles(files:Map<string,Uint8Array>){
  return new Map([...files].map(([path,bytes])=>[path,JSON.parse(new TextDecoder().decode(bytes))]));
}
function fileUnder(files:Map<string,any>,directory:string){
  const matches=[...files].filter(([path])=>path.startsWith(directory+'/'));
  assert.equal(matches.length,1, directory);
  return matches[0][1];
}
function verifyAnimationReferences(files:Map<string,any>,kind='minecraft:client_entity'){
  const definition=fileUnder(files,kind==='minecraft:attachable'?'attachables':'entity')[kind].description;
  const animations=fileUnder(files,'animations').animations;
  for(const id of Object.values(definition.animations) as string[])assert.ok(animations[id],id);
  for(const row of definition.scripts.animate){
    const alias=typeof row==='string'?row:Object.keys(row)[0];
    assert.ok(definition.animations[alias],alias);
  }
  return definition;
}

test('model open delegates to Blockbench native action without a package picker',()=>{
  let calls=0;
  (globalThis as any).BarItems={open_model:{trigger(){calls++;}}};
  try{openNativeModel();assert.equal(calls,1);}
  finally{delete (globalThis as any).BarItems;}
});

test('rigid fragment ZIP contains only its runtime animation and required integration fields',async()=>{
  const f=fixture(),before=JSON.stringify([f.document,f.geometry]);
  const {files,program}=buildPhysicsFragments(f.scene,options);
  const zip=await JSZip.loadAsync(await zipPack(files));
  const entries=Object.values(zip.files).filter(entry=>!entry.dir);
  assert.equal(entries.length,2);
  const parsed=new Map<string,any>();
  for(const entry of entries){
    assert.ok(entry.name.endsWith('.json'));
    const text=await entry.async('text');
    assert.ok(!text.includes('format_version'));
    assert.ok(!text.includes('texture_width'));
    parsed.set(entry.name,JSON.parse(text));
  }
  const description=verifyAnimationReferences(parsed);
  assert.deepEqual(Object.keys(description).sort(),['animations','queryable_geometry','scripts']);
  assert.equal(description.queryable_geometry,'default');
  const order=description.scripts.animate.map((a:any)=>typeof a==='string'?a:Object.keys(a)[0]);
  assert.deepEqual(order.filter((a:string)=>a.includes('_compute_')).map((a:string)=>description.animations[a]),program.computeOrder);
  assert.equal(new Set(order).size,order.length);
  assert.equal(Object.keys(description.animations).length,order.length);
  assert.match(order[0],/_prepare$/);assert.match(order.at(-2),/_finish$/);
  assert.equal(Object.values(description.scripts.animate.at(-1))[0],'v.sp_rt_show');
  assert.ok(description.scripts.pre_animation.some((s:string)=>s.includes('v.sp_enabled=1;')));
  const runtime=fragmentRuntime(files,curveChainBindPoses(f.geometry));
  assert.deepEqual(runtime.frame(0).outputs,{});runtime.frame(.05);
  assert.ok(runtime.frame(.1).outputs.body);
  assert.equal(JSON.stringify([f.document,f.geometry]),before);
  assert.deepEqual([...buildPhysicsFragments(f.scene,options).files], [...files]);
});

test('attachable export uses its description and existing geometry alias without replacing its renderer',()=>{
  const f=fixture(),{files}=buildPhysicsFragments(f.scene,{...options,targetKind:'attachable',geometryAlias:'armor'});
  const d=verifyAnimationReferences(jsonFiles(files),'minecraft:attachable');
  assert.equal(d.queryable_geometry,'armor');
  for(const key of ['identifier','materials','textures','geometry','render_controllers','min_engine_version'])
    assert.equal(d[key],undefined,key);
  assert.equal(files.size,2);
});

test('cloth, soft body and mixed model fragments reconstruct only the generated geometry changes',()=>{
  for(const kind of ['cloth','soft','mixed'] as const){
    const f=fixture(kind),before=JSON.stringify([f.geometry,f.document]),{files,program}=buildPhysicsFragments(f.scene,options);
    assert.ok(isDeformable(f.scene));
    const parsed=jsonFiles(files),geometry=fileUnder(parsed,'models/entity')['minecraft:geometry'][0];
    assert.deepEqual(geometry.description,{identifier:'geometry.subject'});
    assert.equal(geometry.bones.find((b:any)=>b.name==='body'),undefined);
    assert.equal(geometry.bones.find((b:any)=>b.name==='untouched'),undefined);
    assert.deepEqual(geometry.bones.find((b:any)=>b.name==='cloth'),{name:'cloth',cubes:[]});
    const merged=structuredClone(f.geometry);
    for(const edit of geometry.bones){
      const existing=merged.bones.find(b=>b.name===edit.name);
      if(existing)Object.assign(existing,edit);
      else merged.bones.push(edit);
    }
    const tileRoots=f.scene.tiles.map(t=>t.bones[0]);
    const mesh=merged.bones.find(b=>b.name===tileRoots[0])!.parent;
    assert.ok(mesh&&merged.bones.some(b=>b.name===mesh));
    const rest=merged.bones.find(b=>b.parent==='cloth'&&b.cubes?.length);
    assert.deepEqual(rest?.cubes,f.geometry.bones[1].cubes);
    merged.bones=merged.bones.filter(b=>b.name!==mesh&&b!==rest);
    for(const b of merged.bones)if(tileRoots.includes(b.name)){
      assert.equal(b.parent,mesh);delete b.parent;
    }
    assert.deepEqual(merged,f.scene.geometry);
    assert.deepEqual(fileUnder(parsed,'render_controllers'),{
      render_controllers:{'controller.render.subject':{rebuild_animation_matrices:true}}
    });
    const d=verifyAnimationReferences(parsed);
    const output=fileUnder(parsed,'animations').animations[d.animations[Object.keys(d.scripts.animate.at(-1))[0]]];
    assert.ok(output.bones[f.scene.tiles[0].bones[0]]);
    assert.equal(Boolean(output.bones.body),kind==='mixed');
    assert.equal(files.size,4);
    for(const value of parsed.values())assert.ok(!JSON.stringify(value).includes('format_version'));
    const largest=Math.max(...[...program.initializeSources,...program.frameSources].map((s:string)=>s.length));
    assert.ok(largest<65536,`${kind}: ${largest} characters`);
    assert.equal(JSON.stringify([f.geometry,f.document]),before);
  }
});

for(const kind of ['rigid','cloth','soft','mixed'] as const){
  test(`live JSON: ${kind} takes over, deduplicates, isolates UI, releases and restarts`,()=>{
    const f=fixture(kind),poses=curveChainBindPoses(f.geometry);
    const {files,program,stats}=buildPhysicsFragments(f.scene,{...options,targetKind:kind==='cloth'?'attachable':'entity'});
    const {scope,frame,clocks}=fragmentRuntime(files,poses,"q.property('demo:active')==2");
    const read=(name:string)=>scope.v[program.names.get('v.'+name).slice(2)];
    const rigid=kind==='rigid'||kind==='mixed',flex=kind!=='rigid';
    const output=rigid?'body':(f.scene as any).tiles[0].bones[0];
    let x=0,requested=0;
    scope.q.property=(key:string)=>{
      assert.equal(key,'demo:active');assert.ok(!scope.q.is_in_ui&&!scope.v.is_paperdoll);
      return requested;
    };
    scope.q.position=(i:number)=>i===0?x:0;
    const off=(result:ReturnType<typeof frame>)=>{
      assert.equal(result.queries.length,0);assert.ok(!result.outputs[output]);
      assert.ok(!result.calls.some(alias=>/_compute_|_physics$|_init_/.test(alias)));
      if(flex){
        assert.equal(result.outputs.sp_display_0.scale,0);
        assert.equal(result.outputs.sp_display_1.scale,1);
      }
    };
    off(frame(0,.05,true));x=.1;off(frame(.05));x=.2;off(frame(.1));
    requested=2;x=.3;poses.body.t.x=4;
    const first=frame(.15);
    assert.ok(first.outputs[output]);assert.ok(first.queries.length);
    assert.equal(first.calls.length,stats.calls+(flex?2:1));
    if(rigid){
      assert.equal(read('tick'),0);assert.equal(read('pose0tx'),4);
      assert.ok(Math.abs(read('b0vx')-2)<1e-5);
    }
    if(flex){
      assert.equal(first.outputs.sp_display_0.scale,1);
      assert.equal(first.outputs.sp_display_1.scale,0);
      assert.equal(read('dcellstamp'),1);assert.equal(read('dsteps'),0);
      assert.ok(Math.abs(read('dv0x')-32)<1e-5);
    }
    const next=frame(.2);
    assert.ok(!next.calls.some(alias=>alias.includes('_init_')));
    if(rigid)assert.ok(read('tick')>0);
    if(flex)assert.equal(read('dcellstamp'),2);
    const before=structuredClone(scope.v);
    scope.q.is_in_ui=1;off(frame(10,.05,true));scope.q.is_in_ui=0;
    scope.v.is_paperdoll=1;off(frame(.01));scope.v.is_paperdoll=0;
    const duplicate=frame(.2,.05,true);
    assert.deepEqual(duplicate.outputs,next.outputs);
    assert.equal(duplicate.queries.length,0);
    for(const key of program.names.values())assert.deepEqual(scope.v[key.slice(2)],before[key.slice(2)],key);
    requested=0;off(frame(.25,.05,true));
    if(rigid)assert.equal(read('active'),0);
    if(flex)assert.equal(read('dready'),0);
    requested=2;x=100;poses.body.t.x=-3;poses.cloth.t.x=-3;
    const again=frame(.3);
    assert.ok(again.outputs[output]);assert.ok(again.queries.length);
    if(rigid){assert.equal(read('pose0tx'),-3);assert.equal(read('tick'),0);assert.equal(read('b0vx'),0);}
    if(flex){assert.equal(read('dcellstamp'),1);assert.equal(read('dv0x'),0);}
    clocks.clear();off(frame(.35));off(frame(.4));assert.ok(frame(.45).outputs[output]);
    off(frame(1));off(frame(1.05));assert.ok(frame(1.1).outputs[output]);
    off(frame(0));off(frame(.05));assert.ok(frame(.1).outputs[output]);
  });
}

test('live JSON: scale belongs to the sampled pose, tracks restart and inherited speed is bounded',()=>{
  const f=fixture();
  f.document.tracks.push({target:'body',property:'damping',enabled:true,loop:false,
    keyframes:[{time:0,value:1},{time:1,value:.5}]});
  const scene=createPhysicsScene(f.document,f.geometry,f.bindings);
  const {files,program}=buildPhysicsFragments(scene,options);
  const {scope,frame}=fragmentRuntime(files,curveChainBindPoses(f.geometry),'v.requested');
  const read=(name:string)=>scope.v[program.names.get('v.'+name).slice(2)];
  scope.v.requested=0;
  let position=0;
  scope.q.position=(i:number)=>i===1?0:position;
  frame(0);position=1;frame(.05);
  scope.v.requested=1;scope.q.model_scale=1/8;position=2;
  const takeover=frame(.1);
  assert.deepEqual(takeover.outputs.body.scale,[.5,.5,.5]);
  assert.equal(read('body_to_world'),1/16);
  assert.equal(read('sp_clock_start'),.1);
  assert.ok(Math.abs(Math.hypot(read('b0vx'),read('b0vz'))-24)<1e-6);
  scope.v.requested=0;
  assert.deepEqual(frame(.15).outputs,{});
  scope.v.requested=1;
  assert.deepEqual(frame(.2).outputs.body.scale,[1,1,1]);
  assert.equal(read('sp_clock_start'),.2);
  assert.equal(read('b0vx'),0);
});

test('exported persistent variables use a compact plugin prefix while quoted bone names stay literal',()=>{
  const f=fixture();
  const first=buildPhysicsFragments(f.scene,options).program;
  const second=buildPhysicsFragments(f.scene,{...options,targetIdentifier:'test:other'}).program;
  const firstNames=new Set(first.names.values());
  assert.ok(firstNames.size>0);
  assert.ok([...firstNames].every(n=>/^v\.sp_[a-z0-9]+$/.test(String(n))));
  for(const program of [first,second]){
    const text=JSON.stringify([program.initializeSources,program.computeAnimations,program.animation()]);
    const names=[...text.matchAll(/\bv\.\w+/g)].map(m=>m[0]);
    assert.ok(names.every(n=>/^v\.sp_/.test(n)),names.find(n=>!/^v\.sp_/.test(n)));
    assert.ok(program.frameSources.every((s:string)=>s.length<65536));
  }
  const encode=minifier({variablePrefix:'sp_test_',frequencyText:'v.active+v.ragdoll_active+v.position'});
  assert.ok(encode("q.bone_orientation_trs('v.position').t.x+v.position").includes("('v.position')"));
});

test('baked fragment exports only physical channels, with the same optional geometry patches',async()=>{
  for(const kind of ['rigid','cloth'] as const){
    const f=fixture(kind),bone=isDeformable(f.scene)?f.scene.tiles[0].bones[0]:'body';
    const result={geometry:f.scene.geometry,samples:2,keyframes:2,physicsBones:[bone],animation:{
      loop:true,animation_length:1,override_previous_animation:true,
      bones:{[bone]:{position:[0,1,0]},untouched:{rotation:[0,30,0]}}
    }};
    const before=JSON.stringify(result),files=buildBakedFragments(f.geometry,result,options),parsed=jsonFiles(files);
    const d=verifyAnimationReferences(parsed),animation=fileUnder(parsed,'animations').animations[d.animations[d.scripts.animate[0]]];
    assert.deepEqual(Object.keys(animation.bones),[bone]);
    assert.deepEqual(Object.keys(d).sort(),['animations','scripts']);
    assert.equal(d.scripts.initialize,undefined);
    assert.equal(files.size,kind==='rigid'?2:4);
    const zip=await JSZip.loadAsync(await zipPack(files));
    for(const entry of Object.values(zip.files).filter(e=>!e.dir)){
      const text=await entry.async('text');JSON.parse(text);
      assert.ok(!/format_version|anim_time_update|untouched/.test(text));
    }
    assert.equal(JSON.stringify(result),before);
  }
});

test('geometry fragment omits unchanged bones and archives reject unsafe output paths',async()=>{
  const f=fixture();
  assert.equal(geometryFragment(f.geometry,structuredClone(f.geometry)),undefined);
  const empty:Geometry={description:{identifier:'geometry.empty'},bones:[{name:'container'}]};
  assert.equal(geometryFragment(empty,{...empty,bones:[{name:'container',cubes:[]}]}),undefined);
  for(const path of ['../outside.json','/outside.json','C:/outside.json','models\\outside.json'])
    assert.throws(()=>safePath(path),/路径/);
  await assert.rejects(()=>zipPack(new Map([['../outside.json',new Uint8Array()]])),/路径/);
  assert.equal(exportFileName('  管子.zip  '),'管子');
  for(const name of ['../bad','bad/name','CON','bad.',''])assert.throws(()=>exportFileName(name),/文件名/);
  validateExportOptions({...options,renderController:''},false);
  assert.throws(()=>validateExportOptions({...options,renderController:''},true),/控制器/);
  assert.throws(()=>validateExportOptions({...options,targetIdentifier:'bad'},false),/标识/);
});

test('export runtime needs neither a resource pack nor any texture and cancels if its project closes',async()=>{
  const f=fixture(),project={uuid:'export_test'},calls:any[]=[];
  const reset=physicsStore.resetPreview,bindings=physicsStore.getBoneBindings;
  physicsStore.resetPreview=()=>assert.fail('export must preserve the preview');
  physicsStore.getBoneBindings=()=>f.bindings;
  Object.assign(globalThis,{Project:project,ModelProject:{all:[project]},
    Codecs:{bedrock:{compile:()=>({'minecraft:geometry':[structuredClone(f.geometry)]})}},
    Blockbench:{export:(value:any)=>calls.push(value)}});
  Object.defineProperty(globalThis,'Texture',{configurable:true,get(){throw new Error('Textures must not be read');}});
  try{
    const runtime=new PackageRuntime();
    const cancelled=await runtime.exportPhysicsArchive({document:f.document,options,confirm:async stats=>{
      assert.ok(stats.jsonBytes>0&&stats.calls>0&&stats.maxExpression<64000);return false;
    }});
    assert.ok(cancelled.cancelled);assert.equal(calls.length,0);
    const result=await runtime.exportPhysicsArchive({document:f.document,options:{...options,fileName:'physics.zip'}});
    assert.equal(result.outputLabel,'physics.zip');
    assert.equal(calls.length,1);assert.deepEqual(calls[0].extensions,['zip']);assert.equal(calls[0].name,'physics');
    const zip=await JSZip.loadAsync(calls[0].content);
    assert.ok(!zip.file('manifest.json'));
    const closing=runtime.exportPhysicsArchive({document:f.document,options});
    (globalThis as any).ModelProject.all=[];
    await assert.rejects(closing,/关闭/);
    assert.equal(calls.length,1);
  }finally{
    physicsStore.resetPreview=reset;physicsStore.getBoneBindings=bindings;
    for(const key of ['Project','ModelProject','Codecs','Blockbench','Texture'])delete (globalThis as any)[key];
  }
});

test('export dialog uses the requested name, retains invalid input and rejects project switches',async()=>{
  let dialog:any;const errors:any[]=[],requests:any[]=[];
  const project={uuid:'dialog_test',name:'model'};
  const stats=physicsStore.getStats,snapshot=physicsStore.getDocumentSnapshot;
  physicsStore.getStats=()=>({rigidBodies:1,cloths:0,softBodies:0}) as any;
  physicsStore.getDocumentSnapshot=()=>createDefaultProjectDocument();
  Object.assign(globalThis,{Project:project,Dialog:class {constructor(options:any){dialog=options;}show(){}},
    Blockbench:{showMessageBox:(value:any)=>errors.push(value)}});
  setPackageIOHook({async exportPhysicsArchive(request){requests.push(request);return {success:true};}});
  try{
    openPhysicsExportDialog();assert.equal(dialog.title,'导出物理资源包');
    assert.deepEqual(dialog.buttons,['预检片段','取消']);assert.equal(dialog.confirmIndex,0);
    assert.ok(Object.values(dialog.form).every((field:any)=>!('description' in field)));
    for(const key of ['format','include_config','overwrite_existing','mode_info'])assert.equal(dialog.form[key],undefined);
    const input={target_kind:'entity',target_identifier:'invalid',geometry_alias:'default',file_name:'export'};
    assert.equal(dialog.onConfirm(input),false);assert.equal(requests.length,0);
    assert.equal(errors.at(-1).title,'导出物理资源包');
    input.target_identifier='test:entity';
    dialog.onConfirm(input);await Promise.resolve();
    assert.equal(requests.length,1);assert.equal(requests[0].packageContext,undefined);
    (globalThis as any).Project={uuid:'other'};
    assert.equal(dialog.onConfirm(input),false);assert.equal(requests.length,1);
    assert.match(errors.at(-1).message,/切换/);
  }finally{
    physicsStore.getStats=stats;physicsStore.getDocumentSnapshot=snapshot;setPackageIOHook(defaultPackageIOHook);
    for(const key of ['Project','Dialog','Blockbench'])delete (globalThis as any)[key];
  }
});

test('successful curve pack export surfaces residual and unreachable warnings after completion without blocking',async()=>{
  const keys=['Project','Dialog','Blockbench','Group'],saved=new Map(keys.map(k=>[k,(globalThis as any)[k]]));
  const previousState=physicsStore.state,events:string[]=[],messages:any[]=[];let dialog:any,complete:any;
  physicsStore.state=new PhysicsStore().state;
  const group=createDefaultGroupPhysics('curve');group.curveChain.enabled=true;
  physicsStore.state.document.groups.curve=group;
  Object.assign(globalThis,{Group:class {static all=[{uuid:'curve',name:'curve',parent:'root'}];},
    Project:{uuid:'curve_export_warnings',name:'curve'},Dialog:class{constructor(options:any){dialog=options;}show(){}},
    Blockbench:{showMessageBox:(message:any)=>{events.push('warning');messages.push(message);}}});
  setPackageIOHook({exportPhysicsArchive:async()=>{
    events.push('export');await new Promise(resolve=>{complete=resolve;});events.push('saved');
    return {success:true,warnings:['曲线链接口不可达','最大长度残差 2.25','曲线链接口不可达']};
  }});
  try{
    openPhysicsExportDialog();
    assert.notEqual(dialog.onConfirm({target_identifier:'test:curve',file_name:'curve_physics'}),false);
    assert.deepEqual(events,['export']);assert.equal(messages.length,0);
    complete();await Promise.resolve();await Promise.resolve();await Promise.resolve();
    assert.deepEqual(events,['export','saved','warning']);assert.equal(messages.length,1);
    assert.match(messages[0].title,/已导出/);assert.equal(messages[0].icon,'warning');
    assert.match(messages[0].message,/导出成功.*2 项警告/);
    assert.match(messages[0].message,/不可达/);assert.match(messages[0].message,/2\.25/);
  }finally{
    physicsStore.state=previousState;setPackageIOHook(defaultPackageIOHook);
    for(const [k,v]of saved)if(v===undefined)delete (globalThis as any)[k];else (globalThis as any)[k]=v;
  }
});

test('Alex soft and hair fragment exports retain bounded Molang without unrelated source bones',t=>{
  const model=JSON.parse(fs.readFileSync('examples/alex/alex.bbmodel','utf8'));
  const elements=new Map<string,any>(model.elements.map((c:any)=>[c.uuid,c]));
  const geometry:Geometry={description:{identifier:'geometry.alex',texture_width:model.resolution.width,texture_height:model.resolution.height},bones:[]};
  const bindings:any[]=[],rotation=(r:number[]=[0,0,0])=>[-r[0],-r[1],r[2]];
  const walk=(group:any,parent?:string,path:string[]=[])=>{
    const names=[...path,group.name];
    bindings.push({uuid:group.uuid,name:group.name,path:JSON.stringify(names)});
    geometry.bones.push({name:group.name,parent,pivot:[-group.origin[0],group.origin[1],group.origin[2]],rotation:rotation(group.rotation),
      cubes:group.children.filter((c:any)=>typeof c==='string').map((id:string)=>{
        const c=elements.get(id),uv:any={};
        for(const [name,face] of Object.entries(c.faces) as any){
          if(face.texture===null)continue;
          const start=face.uv.slice(0,2),size=face.uv.slice(2).map((v:number,k:number)=>v-start[k]);
          if(name==='up'||name==='down')start.forEach((_:number,k:number)=>{start[k]+=size[k];size[k]*=-1;});
          uv[name]={uv:start,uv_size:size,...(face.rotation?{uv_rotation:face.rotation}:{})};
        }
        return {origin:[-c.to[0],c.from[1],c.from[2]],size:c.to.map((n:number,k:number)=>n-c.from[k]),
          uv:c.box_uv?c.uv_offset:uv,mirror:c.mirror_uv,pivot:[-c.origin[0],c.origin[1],c.origin[2]],rotation:rotation(c.rotation)};
      })});
    group.children.filter((c:any)=>typeof c!=='string').forEach((c:any)=>walk(c,group.name,names));
  };
  model.outliner.forEach((g:any)=>walk(g));
  for(const bone of ['boob','hair_back']){
    const doc=createDefaultProjectDocument();doc.world.virtualGround.enabled=false;
    const id=(name:string)=>bindings.find(b=>b.name===name).uuid;
    const flex=createDefaultGroupPhysics(id(bone)),torso=createDefaultGroupPhysics(id('upper'));
    if(bone==='boob')flex.softBody.enabled=true;
    else {flex.cloth.enabled=true;flex.cloth.subdivisionsU=2;flex.cloth.subdivisionsV=2;}
    torso.collision.enabled=true;torso.collision.shape='box';
    doc.groups={[flex.groupUuid]:flex,[torso.groupUuid]:torso};
    if(bone==='boob'){
      const rest=createPhysicsScene(doc,geometry,bindings);
      assert.ok(isDeformable(rest));
      const rear=createPinZoneObject('rear','rear',id('upper'));
      rear.pointKeys=rest.points.filter(p=>!p.passive&&p.key.split(':')[1].split(',')[2]==='1').map(p=>p.key);
      flex.softBody.pinZoneIds.push(rear.id);doc.virtualObjects.push(rear);
    }
    const scene=createPhysicsScene(doc,geometry,bindings),{files,program}=buildPhysicsFragments(scene,options);
    const sizes=[...program.initializeSources,...program.frameSources].map((s:string)=>s.length);
    const largest=sizes.reduce((a:number,b:number)=>Math.max(a,b),0);
    assert.ok(largest<64000);
    assert.ok(program.computeOrder.length<(bone==='boob'?1200:500),
      `surface dispatch expanded the carrier schedule: ${program.computeOrder.length}`);
    const parsed=jsonFiles(files),patch=fileUnder(parsed,'models/entity')['minecraft:geometry'][0];
    assert.ok(!patch.bones.some((b:any)=>b.name==='upper'||b.name==='head'));
    assert.equal(files.size,4);
    t.diagnostic(`${bone}: ${JSON.stringify(program.computeAnimations).length} compute characters, largest expression ${largest}, ordered calls ${program.computeOrder.length}`);
  }
});

test('weighted namespaces visit repeated blocks once and preserve frequencies, ties and quoted names',()=>{
  const a=['v.a=v.b;'],b=["v.c=v.c;'v.quoted';"],chunks=[a,b,b,a,b];
  let visits=0;
  const compact=minifier({frequencyBlocks:weightedBlocks(chunks,(chunk:string[])=>{visits++;return chunk[0];})});
  const expanded=minifier({frequencyText:chunks.flat().join('')});
  assert.deepEqual([...compact.roots],[...expanded.roots]);
  assert.equal(visits,2);assert.equal(compact.roots.has('v.quoted'),false);
});
