import {test} from 'node:test';
import assert from 'node:assert/strict';
import {addAnimation, writeToCurrentAnimation} from '../src/ui/bake-actions';
import {prepareBakedGeometry} from '../src/runtime/baked-geometry';
import {currentGeometry} from '../src/runtime/blockbench';
import {createDefaultProjectDocument, createDefaultGroupPhysics,createConstraintObject,createPinZoneObject} from '../src/presets/physics-presets';
import {createDeformableScene} from '../src/runtime/deformable-geometry';
import {physicsStore} from '../src/state/store';
import {PhysicsStore} from '../src/state/store';
import {bakeSamples} from '../src/runtime/bake';
import {applyTransforms} from '../src/runtime/ragdoll/preview/transforms.js';
import {createPhysicsScene} from '../src/runtime/scene';
import {simulateDeformableScene} from '../src/runtime/deformable';
import {getPhysicsPreviewHook,setPhysicsPreviewHook,defaultPhysicsPreviewHook} from '../src/hooks/preview';
import * as THREE from './three-surface.js';

const bakeOptions={duration:1,fps:20,positionError:0,rotationError:0,scaleError:0,loop:false};
function sceneBake(scene:any){
  const names=scene.geometry.bones.filter((b:any)=>!scene.sourceGeometry.bones.some((s:any)=>s.name===b.name)).map((b:any)=>b.name);
  return {...bakeSamples(scene.geometry,[{time:0,bones:names.map((bone:string)=>({
    bone,position:[1,2,3],rotation:[7,11,13],scale:[1.1,1.2,1.3]
  }))}],bakeOptions),sourceGeometry:scene.sourceGeometry,physicsBones:names,
    cubeSources:Object.fromEntries(scene.tiles.filter((t:any)=>t.source).map((t:any)=>[t.bones.at(-1),t.source]))};
}

function nativeEditor() {
  let serial=0, editing=false;
  const transactions:any[]=[],animations:any[]=[];
  class Group {
    static all:Group[]=[];
    static first_selected:Group|undefined;
    uuid=`group-${serial++}`;name='';children:any[]=[];parent:any='root';
    origin=[0,0,0];rotation=[0,0,0];simple_physics_baked=false;
    constructor(data:any){Object.assign(this,data);}
    addTo(parent:any){
      if(this.parent instanceof Group)this.parent.children=this.parent.children.filter(child=>child!==this);
      this.parent=parent;if(parent!=='root')parent.children.push(this);return this;
    }
    init(){if(this.simple_physics_baked)assert.ok(editing);Group.all.push(this);return this;}
    select(){Group.first_selected=this;}
    remove(undo:boolean){
      assert.equal(undo,false);assert.ok(editing);
      for(const child of [...this.children])child.remove(false);
      if(this.parent instanceof Group)this.parent.children=this.parent.children.filter(child=>child!==this);
      Group.all=Group.all.filter(group=>group!==this);
      for(const animation of Animation.all)delete animation.animators[this.uuid];
    }
  }
  class Cube {
    static all:Cube[]=[];
    uuid=`cube-${serial++}`;name='source';parent:any;visibility=true;export=true;simple_physics_source=false;
    from=[-2,0,0];to=[2,4,1];origin=[0,0,0];rotation=[0,0,0];
    simple_physics_source_state:any={};
    faces:any=Object.fromEntries(['north','south','east','west','up','down'].map(key=>[key,{
      texture:`texture-${key}`,material_name:`material-${key}`,extend(data:any){Object.assign(this,data);}
    }]));
    constructor(data:any){Object.assign(this,data);}
    addTo(parent:any){this.parent=parent;parent.children.push(this);return this;}
    init(){Cube.all.push(this);return this;}
    remove(){
      assert.ok(editing);this.parent.children=this.parent.children.filter((child:any)=>child!==this);
      Cube.all=Cube.all.filter(cube=>cube!==this);
    }
  }
  class Animator {
    keyframes:any[]=[];
    constructor(public uuid:string,public animation:any,public name:string){}
    addKeyframe(data:any){
      const owner=this,frame={...data,remove(){owner.keyframes=owner.keyframes.filter(f=>f!==frame);}};
      this.keyframes.push(frame);return frame;
    }
  }
  class Animation {
    static get all(){return [selected,...animations];}
    animators:any={};length=1;name='walk';snapping=20;loop='hold';
    constructor(data:any){Object.assign(this,data);}
    createUniqueName(){}
    add(){assert.ok(editing);animations.push(this);}
    select(){(globalThis as any).Animator.selected=this;}
  }
  const root=new Group({name:'source'}).init(), original=new Cube({}).addTo(root).init();
  const selected=new Animation({});
  const capture=()=>({
    groups:[...Group.all],cubes:[...Cube.all],animations:[...animations],
    nodes:[...Group.all,...Cube.all].map(node=>[node,{...node,
      ...('children' in node?{children:[...node.children]}:{}),
      ...('simple_physics_source_state' in node?{simple_physics_source_state:structuredClone(node.simple_physics_source_state)}:{})}]),
    tracks:Animation.all.map(animation=>[animation,{...animation,animators:{...animation.animators}},
      Object.values(animation.animators).map((animator:any)=>[animator,[...animator.keyframes]])])
  });
  const restore=(snapshot:any)=>{
    Group.all=[...snapshot.groups];Cube.all=[...snapshot.cubes];animations.splice(0,animations.length,...snapshot.animations);
    for(const[node,data]of snapshot.nodes)Object.assign(node,data,'children' in data?{children:[...data.children]}:{});
    for(const[animation,data,tracks]of snapshot.tracks){
      Object.assign(animation,data,{animators:{...data.animators}});
      for(const[animator,frames]of tracks)animator.keyframes=[...frames];
    }
  };
  const globals:any={Group,Cube,Animation,BoneAnimator:Animator,Animator:{selected},
    Canvas:{updateAll(){assert.ok(editing);}},Texture:{getDefault:()=>({uuid:'default-texture'})},
    Undo:{
      initEdit(aspects:any){
        assert.equal(editing,false);editing=true;
        transactions.push({before:capture(),start:{...aspects,elements:[...(aspects.elements??[])],groups:[...(aspects.groups??[])]},
          live:aspects,groups:[...Group.all],cubes:[...Cube.all],animations:[...animations],
          children:Group.all.map(g=>[g,[...g.children]]),
          source:{visibility:original.visibility,export:original.export,source:original.simple_physics_source}});
      },
      finishEdit(label:string,aspects:any){
        assert.ok(editing);editing=false;transactions.at(-1).end={...aspects,elements:[...(aspects.elements??[])],groups:[...(aspects.groups??[])]};
        transactions.at(-1).after=capture();
      },
      cancelEdit(revert:boolean){
        assert.equal(revert,true);
        const transaction=transactions.at(-1);transaction.cancelled=true;
        for(const animation of animations)if(!transaction.animations.includes(animation))
          assert.ok(transaction.live.animations.includes(animation),'cancel must track a partially added animation');
        for(const cube of Cube.all)if(!transaction.cubes.includes(cube))
          assert.ok(transaction.live.elements.includes(cube),'cancel must track newly added cubes');
        restore(transaction.before);editing=false;
      },
      undo(){restore(transactions.at(-1).before);},
      redo(){restore(transactions.at(-1).after);}
    },
    Blockbench:{showQuickMessage(){}}
  };
  const previous=new Map(Object.keys(globals).map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  Object.assign(globalThis,globals);
  return {Group,Cube,root,original,selected,transactions,animations,undo:globals.Undo.undo,redo:globals.Undo.redo,cleanup(){
    for(const [key,value] of previous)if(value)Object.defineProperty(globalThis,key,value);else delete (globalThis as any)[key];
  }};
}

for(const kind of ['cloth','soft'] as const)test(`${kind} native bake creates hierarchical helpers, textured cubes and keyframes in one Undo edit, then reuses them`,({mock})=>{
  const f=nativeEditor();
  mock.method(physicsStore,'resetPreview',()=>{});
  try{
    const document=createDefaultProjectDocument(),config=createDefaultGroupPhysics(f.root.uuid);
    config.cloth.enabled=kind==='cloth';config.softBody.enabled=kind==='soft';config.softBody.subdivisions=1;
    assert.equal(config.cloth.subdivisionsU,2);assert.equal(config.cloth.subdivisionsV,2);
    document.groups={[f.root.uuid]:config};
    const source:any={description:{identifier:'geometry.native',texture_width:64,texture_height:64},bones:[
      {name:'source',pivot:[3,10,2],cubes:[{origin:[1,4,2],size:[4,6,kind==='cloth'?.1:4],uv:[0,0]}]}
    ]};
    const scene=createDeformableScene(document,source,[{uuid:f.root.uuid,name:'source',path:'["source"]'}]);
    const helpers=scene.geometry.bones.filter(b=>b.name!=='source');
    const result:any={geometry:{...scene.geometry,bones:[...scene.geometry.bones].reverse()},sourceGeometry:source,
      cubeSources:Object.fromEntries(scene.tiles.map(t=>[t.bones.at(-1),t.source])),
      physicsBones:helpers.map(b=>b.name),
      animation:{animation_length:1,loop:true,bones:Object.fromEntries(helpers.map(b=>[b.name,{
        position:{'0':[0,0,0],'1':[1,2,3]},rotation:[3,4,5]
      }]))}};
    addAnimation(result,'native_bake',20);
    assert.equal(f.transactions.length,1);assert.equal(f.transactions[0].start.outliner,true);
    assert.equal(f.transactions[0].source.visibility,true);assert.equal(f.transactions[0].source.export,true);
    assert.ok(f.transactions[0].start.elements.includes(f.original));
    assert.equal(f.original.visibility,false);assert.equal(f.original.export,false);
    assert.equal(f.original.simple_physics_source,true);assert.ok(f.root.children.includes(f.original));
    assert.equal(f.Group.all.length,helpers.length+1);
    assert.equal(f.Cube.all.length,scene.tiles.length+1);
    for(const bone of helpers){
      const native=f.Group.all.find(g=>g.name===bone.name)!;
      assert.deepEqual(native.origin,[-bone.pivot[0],bone.pivot[1],bone.pivot[2]]);
      assert.equal(native.parent,bone.parent?f.Group.all.find(g=>g.name===bone.parent):'root');
      assert.equal(f.animations[0].animators[native.uuid].keyframes.length,3);
      if(!bone.cubes?.length)continue;
      const cube:any=native.children[0],data:any=bone.cubes[0],binding=result.cubeSources[bone.name];
      assert.deepEqual(cube.from,[-data.origin[0]-data.size[0],data.origin[1],data.origin[2]]);
      assert.deepEqual(cube.to,cube.from.map((n:number,i:number)=>n+data.size[i]));
      assert.equal(cube.box_uv,false);
      for(const [face,uv] of Object.entries(data.uv) as any){
        assert.equal(cube.faces[face].texture,f.original.faces[binding.faces[face]].texture);
        const [u,v]=uv.uv,[w,h]=uv.uv_size;
        assert.deepEqual(cube.faces[face].uv,['up','down'].includes(face)?[u+w,v+h,u,v]:[u,v,u+w,v+h]);
      }
    }
    const counts=[f.Group.all.length,f.Cube.all.length];
    writeToCurrentAnimation(result,30);
    assert.deepEqual([f.Group.all.length,f.Cube.all.length],counts);
    for(const animator of Object.values(f.animations[0].animators) as any[])assert.equal(animator.keyframes.length,3);
    assert.equal(f.transactions.length,2);assert.equal(f.animations[0].snapping,30);
    writeToCurrentAnimation({...result,animation:{...result.animation,bones:{}}},20);
    assert.deepEqual([f.Group.all.length,f.Cube.all.length],counts);
    for(const animator of Object.values(f.animations[0].animators) as any[])assert.equal(animator.keyframes.length,0,
      'identity channels omitted by bakeSamples must clear previously animated helper motion');

    // A second physics run must see original cubes, not subdivide baked helper cubes again.
    const before=(globalThis as any).Codecs;
    (globalThis as any).Codecs={bedrock:{compile(){
      assert.equal(f.original.export,true);
      return {'minecraft:geometry':[{...source,bones:[...source.bones,...helpers]}]};
    }}};
    try{
      assert.deepEqual(currentGeometry(),source);
      assert.equal(f.original.export,false);
      (globalThis as any).Codecs.bedrock.compile=()=>{throw new Error('codec failure');};
      assert.throws(()=>currentGeometry(),/codec failure/);
      assert.equal(f.original.export,false);
    }finally{if(before)(globalThis as any).Codecs=before;else delete (globalThis as any).Codecs;}
  }finally{f.cleanup();}
});

test('native helper conversion handles box UV, rotations, pivot, omitted faces and rejects broken hierarchy before editing',({mock})=>{
  const f=nativeEditor();mock.method(physicsStore,'resetPreview',()=>{});
  try{
    const result:any={geometry:{bones:[
      {name:'child',parent:'parent',pivot:[2,3,4],rotation:[10,20,30],cubes:[
        {origin:[1,2,3],size:[4,5,6],pivot:[7,8,9],rotation:[11,22,33],uv:[12,13],mirror:true,inflate:.2},
        {origin:[0,0,0],size:[1,2,3],uv:{up:{uv:[4,5],uv_size:[-2,3],uv_rotation:90}}}]},
      {name:'parent',parent:'source',pivot:[1,2,3]}
    ]},animation:{animation_length:1,bones:{child:{rotation:[1,2,3]}}}};
    addAnimation(result,'bake',20);
    const group=f.Group.all.find(g=>g.name==='child')!,[box,face]=group.children;
    assert.deepEqual(group.origin,[-2,3,4]);assert.deepEqual(group.rotation,[-10,-20,30]);
    assert.deepEqual(box.origin,[-7,8,9]);assert.deepEqual(box.rotation,[-11,-22,33]);
    assert.deepEqual(box.uv_offset,[12,13]);assert.equal(box.box_uv,true);assert.equal(box.mirror_uv,true);
    assert.deepEqual(face.faces.up.uv,[2,8,4,5]);assert.equal(face.faces.up.rotation,90);
    assert.equal(face.faces.north.texture,null);
    const transactions=f.transactions.length;
    assert.throws(()=>prepareBakedGeometry({geometry:{bones:[]},animation:{bones:{missing:{}}}} as any),/缺少几何/);
    assert.throws(()=>prepareBakedGeometry({geometry:{bones:[{name:'a',parent:'b'},{name:'b',parent:'a'}]},animation:{bones:{}}} as any),/循环父级/);
    assert.throws(()=>prepareBakedGeometry({sourceGeometry:{bones:[{name:'deleted_source'}]},
      geometry:{bones:[{name:'deleted_source'}]},animation:{bones:{}}} as any),/找不到.*源骨骼/);
    assert.throws(()=>prepareBakedGeometry({sourceGeometry:{bones:[]},
      geometry:{bones:[{name:'source'}]},animation:{bones:{}}} as any),/重名/);
    assert.equal(f.transactions.length,transactions);
  }finally{f.cleanup();}
});

test('a native keyframe error cancels helper geometry, source hiding and the new animation together',({mock})=>{
  const f=nativeEditor();mock.method(physicsStore,'resetPreview',()=>{});
  try{
    const result:any={geometry:{bones:[
      {name:'source',cubes:[]},
      {name:'helper',parent:'source',cubes:[{origin:[0,0,0],size:[1,1,1],uv:[0,0]}]}
    ]},animation:{animation_length:1,bones:{helper:{rotation:{'0':null}}}}};
    assert.throws(()=>addAnimation(result,'bad_bake',20));
    assert.equal(f.transactions.length,1);assert.equal(f.transactions[0].cancelled,true);
    assert.equal(f.transactions[0].end,undefined);
    assert.deepEqual(f.Group.all,[f.root]);assert.deepEqual(f.Cube.all,[f.original]);
    assert.equal(f.animations.length,0);assert.equal(f.original.visibility,true);assert.equal(f.original.export,true);
    assert.equal(f.original.simple_physics_source,false);
  }finally{f.cleanup();}
});

test('native TRS playback matrices match preview for rigid, helper and copied source bones without changing Bedrock curves',({mock})=>{
  const f=nativeEditor();mock.method(physicsStore,'resetPreview',()=>{});
  try{
    const rigid=new f.Group({name:'rigid'}).addTo(f.root).init();
    const geometry:any={bones:[
      {name:'source',pivot:[3,4,5],rotation:[12,-18,8]},
      {name:'rigid',parent:'source',pivot:[-4,7,2],rotation:[-9,13,16]},
      {name:'sp_deform_2',parent:'rigid',pivot:[5,8,-2],rotation:[6,-12,22]}
    ]};
    const samples=[0,1].map(time=>({time,bones:geometry.bones.map((b:any,i:number)=>({
      bone:b.name,position:[2+i+time,-3+time*2,4-i],
      rotation:[17+i*3+time*5,-23+i-time*7,31-i*2+time*11],scale:[1.1+time*.2,1.2+i*.1,1.3-time*.1]
    }))}));
    const result={...bakeSamples(geometry,samples,bakeOptions),
      sourceGeometry:{bones:geometry.bones.slice(0,2)},physicsBones:['rigid','sp_deform_2']};
    const unchanged=JSON.stringify(result);
    addAnimation(result,'matrix_bake',20);
    const animation=f.animations[0];
    const buildMeshes=()=>{
      const groups=new Map<string,any>();
      for(const bone of geometry.bones){
        const parent=geometry.bones.find((b:any)=>b.name===bone.parent);
        const mesh=new THREE.Object3D();
        mesh.position.set(-(bone.pivot[0]-(parent?.pivot[0]??0)),bone.pivot[1]-(parent?.pivot[1]??0),bone.pivot[2]-(parent?.pivot[2]??0));
        mesh.rotation.set(-bone.rotation[0]*Math.PI/180,-bone.rotation[1]*Math.PI/180,bone.rotation[2]*Math.PI/180,'ZYX');
        mesh.fix_position=mesh.position.clone();mesh.fix_rotation=mesh.rotation.clone();
        if(parent)groups.get(parent.name).mesh.add(mesh);
        groups.set(bone.name,{name:bone.name,mesh});
      }
      return groups;
    };
    for(const time of [0,.37,1]){
      const preview=buildMeshes(),native=buildMeshes();
      const poses=samples[0].bones.map((first:any,i:number)=>{
        const second=samples[1].bones[i],pose:any={bone:first.bone};
        for(const channel of ['position','rotation','scale'])pose[channel]=first[channel].map((v:number,k:number)=>v+(second[channel][k]-v)*time);
        return pose;
      });
      applyTransforms([...preview.values()],poses);
      for(const [name,{mesh}]of native){
        const group=f.Group.all.find(g=>g.name===name)!;
        const animator=animation.animators[group.uuid];
        for(const channel of ['position','rotation','scale']){
          const keys=animator.keyframes.filter((k:any)=>k.channel===channel).sort((a:any,b:any)=>a.time-b.time);
          const first=keys[0],last=keys.at(-1),ratio=last.time===first.time?0:(time-first.time)/(last.time-first.time);
          const value=['x','y','z'].map(axis=>first.data_points[0][axis]+(last.data_points[0][axis]-first.data_points[0][axis])*ratio);
          // Native BoneAnimator adds editor-space translation/angles, not Bedrock signs.
          if(channel==='position')mesh.position.add(new THREE.Vector3(...value));
          else if(channel==='rotation'){mesh.rotation.x+=value[0]*Math.PI/180;mesh.rotation.y+=value[1]*Math.PI/180;mesh.rotation.z+=value[2]*Math.PI/180;}
          else mesh.scale.fromArray(value);
        }
        mesh.updateMatrix();
      }
      preview.get('source').mesh.updateMatrixWorld(true);native.get('source').mesh.updateMatrixWorld(true);
      for(const name of native.keys()){
        const actual=native.get(name).mesh.matrixWorld.elements,expected=preview.get(name).mesh.matrixWorld.elements;
        actual.forEach((value:number,k:number)=>assert.ok(Math.abs(value-expected[k])<1e-10,`${name} at ${time}, matrix[${k}]`));
      }
    }
    // The current-animation entry point must use the same conversion and preserve source tracks.
    const sourceFrames=[...animation.animators[f.root.uuid].keyframes];
    writeToCurrentAnimation(result,30);
    assert.deepEqual(animation.animators[f.root.uuid].keyframes,sourceFrames);
    assert.deepEqual(animation.animators[rigid.uuid].keyframes.find((k:any)=>k.channel==='position').data_points,[{x:-3,y:-3,z:3}]);
    assert.deepEqual(animation.animators[rigid.uuid].keyframes.find((k:any)=>k.channel==='rotation').data_points,[{x:-20,y:22,z:29}]);
    for(const bone of result.physicsBones){
      const group=f.Group.all.find(g=>g.name===bone)!,sample=samples[0].bones.find((b:any)=>b.bone===bone)!;
      for(const channel of ['position','rotation','scale'] as const){
        const value=sample[channel],data=animation.animators[group.uuid].keyframes.find((k:any)=>k.channel===channel).data_points[0];
        assert.deepEqual(data,{x:channel==='scale'?value[0]:-value[0],y:channel==='rotation'?-value[1]:value[1],z:value[2]});
      }
    }
    assert.equal(JSON.stringify(result),unchanged,'native conversion must not mutate Bedrock export data');
  }finally{f.cleanup();}
});

test('all-identity rigid samples retain ownership and clear only owned TRS, including scale',({mock})=>{
  const f=nativeEditor();mock.method(physicsStore,'resetPreview',()=>{});
  try{
    const other=new f.Group({name:'unowned'}).init();
    const owned:any=new (globalThis as any).BoneAnimator(f.root.uuid,f.selected,'source');
    const unowned:any=new (globalThis as any).BoneAnimator(other.uuid,f.selected,'unowned');
    f.selected.animators={[f.root.uuid]:owned,[other.uuid]:unowned};
    for(const channel of ['position','rotation','scale'])owned.addKeyframe({channel,time:0,data_points:[{x:8,y:9,z:10}]});
    const custom=owned.addKeyframe({channel:'custom',time:0,data_points:[{x:1}]});
    const original=unowned.addKeyframe({channel:'position',time:0,data_points:[{x:7}]});
    const result=bakeSamples({bones:[{name:'source'},{name:'unowned'}]},[{time:0,bones:[
      {bone:'source',position:[0,0,0],rotation:[0,0,0],scale:[1,1,1]}
    ]}],bakeOptions);
    assert.deepEqual(result.animation.bones,{});assert.deepEqual(result.physicsBones,['source']);
    writeToCurrentAnimation(result,20);
    assert.deepEqual(owned.keyframes,[custom]);assert.deepEqual(unowned.keyframes,[original]);
    assert.equal(f.transactions[0].start.keyframes.length,3);
    f.undo();assert.equal(owned.keyframes.length,4);
    f.redo();assert.deepEqual(owned.keyframes,[custom]);
  }finally{f.cleanup();}
});

test('rebaking changed subdivision, source geometry and UV rebuilds helpers, cleans obsolete bindings and undoes/redoes atomically',({mock})=>{
  const f=nativeEditor();mock.method(physicsStore,'resetPreview',()=>{});
  try{
    const document=createDefaultProjectDocument(),config=createDefaultGroupPhysics(f.root.uuid);
    document.groups[f.root.uuid]=config;config.cloth.enabled=true;
    config.cloth.subdivisionsU=3;config.cloth.subdivisionsV=2;
    const source:any={bones:[{name:'source',pivot:[0,4,0],cubes:[{origin:[-2,0,0],size:[4,4,.5],uv:[0,0]}]}]};
    const bindings=[{uuid:f.root.uuid,name:'source',path:'["source"]'}];
    const first=sceneBake(createDeformableScene(document,source,bindings));
    f.original.visibility=false; // Original visibility must survive baking and subsequent restoration.
    const excluded=new f.Cube({name:'not_exported',export:false,visibility:true}).addTo(f.root).init();
    addAnimation(first,'first',20);
    const oldGroups=[...f.Group.all],oldCubes=[...f.Cube.all];
    const ids=new Map(f.Group.all.map(g=>[g.name,g.uuid]));
    config.cloth.subdivisionsU=1;config.cloth.subdivisionsV=1;
    source.bones[0].cubes[0].origin=[-5,1,2];source.bones[0].cubes[0].size=[10,6,.5];source.bones[0].cubes[0].uv=[19,23];
    f.original.faces.south.texture='changed-texture';
    const second=sceneBake(createDeformableScene(document,source,bindings));
    writeToCurrentAnimation(second,30);
    const desired=new Map(second.geometry.bones.filter((b:any)=>b.name!=='source').map((b:any)=>[b.name,b]));
    assert.equal(f.Group.all.length,desired.size+1);
    assert.equal(f.Cube.all.length,2+[...desired.values()].reduce((sum:number,b:any)=>sum+(b.cubes?.length??0),0));
    for(const [name,bone]of desired as Map<string,any>){
      const group=f.Group.all.find(g=>g.name===name)!;
      assert.equal(group.uuid,ids.get(name),'retained helpers keep native animation UUIDs');
      assert.deepEqual(group.origin,[-bone.pivot[0],bone.pivot[1],bone.pivot[2]]);
      assert.equal(group.children.filter(c=>c instanceof f.Cube).length,bone.cubes?.length??0);
      if(bone.cubes?.length){
        const cube=group.children.find(c=>c instanceof f.Cube),data=bone.cubes[0];
        assert.ok(!oldCubes.includes(cube));
        assert.deepEqual(cube.from,[-data.origin[0]-data.size[0],data.origin[1],data.origin[2]]);
        assert.equal(cube.faces.south.texture,'changed-texture');
        const [u,v]=data.uv.south.uv,[w,h]=data.uv.south.uv_size;
        assert.deepEqual(cube.faces.south.uv,[u,v,u+w,v+h]);
      }
    }
    const stale=oldGroups.filter(g=>g!==f.root&&!desired.has(g.name));
    assert.ok(stale.length);
    for(const group of stale)assert.equal(f.animations[0].animators[group.uuid],undefined);
    assert.equal(excluded.visibility,true);assert.equal(excluded.export,false);
    const transaction=f.transactions.at(-1);
    assert.ok(transaction.start.elements.includes(oldCubes[2]));
    assert.ok(transaction.start.groups.some((g:any)=>stale.includes(g)));
    assert.ok(transaction.end.groups.every((g:any)=>!stale.includes(g)));
    f.undo();assert.deepEqual(f.Group.all,oldGroups);assert.deepEqual(f.Cube.all,oldCubes);
    for(const group of stale)assert.ok(f.animations[0].animators[group.uuid]);
    f.redo();assert.equal(f.Group.all.length,desired.size+1);
    // Removing all flexible owners restores sources and removes output from every animation.
    addAnimation({geometry:source,sourceGeometry:source,physicsBones:[],animation:{animation_length:1,bones:{}},samples:1,keyframes:0},'no_flex',20);
    assert.deepEqual(f.Group.all,[f.root]);assert.deepEqual(f.Cube.all,[f.original,excluded]);
    assert.equal(f.original.visibility,false);assert.equal(f.original.export,true);assert.equal(f.original.simple_physics_source,false);
    assert.deepEqual(f.animations[0].animators,{});
    f.undo();assert.equal(f.original.export,false);assert.equal(f.Group.all.length,desired.size+1);
    f.redo();assert.equal(f.original.export,true);assert.equal(f.original.visibility,false);
  }finally{f.cleanup();}
});

test('failed rebake restores updated helper pivots, removed cubes, obsolete animation bindings and source flags together',({mock})=>{
  const f=nativeEditor();mock.method(physicsStore,'resetPreview',()=>{});
  try{
    const source:any={bones:[{name:'source',cubes:[{origin:[0,0,0],size:[4,4,1],uv:[0,0]}]}]};
    const first:any={geometry:{bones:[{name:'source',cubes:[]},
      {name:'sp_deform_1',parent:'source',pivot:[1,2,3],cubes:[{origin:[0,0,0],size:[2,3,1],uv:[0,0]}]},
      {name:'sp_deform_2',parent:'sp_deform_1',pivot:[2,3,4]}]},
      sourceGeometry:source,animation:{animation_length:1,bones:{sp_deform_1:{position:[1,2,3]},sp_deform_2:{rotation:[3,4,5]}}}};
    addAnimation(first,'valid',20);
    const before={groups:[...f.Group.all],cubes:[...f.Cube.all],tracks:{...f.animations[0].animators}};
    const bad:any={...first,geometry:{bones:[{name:'source',cubes:[]},
      {name:'sp_deform_1',parent:'source',pivot:[7,8,9],cubes:[{origin:[2,2,2],size:[6,7,8],uv:[10,20]}]}]},
      animation:{animation_length:1,bones:{sp_deform_1:{rotation:{'0':null}}}}};
    assert.throws(()=>writeToCurrentAnimation(bad,20));
    assert.deepEqual(f.Group.all,before.groups);assert.deepEqual(f.Cube.all,before.cubes);
    assert.deepEqual(f.animations[0].animators,before.tracks);
    assert.deepEqual(f.Group.all.find(g=>g.name==='sp_deform_1')!.origin,[-1,2,3]);
    assert.equal(f.original.export,false);assert.equal(f.original.visibility,false);
    assert.equal(f.original.simple_physics_source,true);
    assert.deepEqual(f.original.simple_physics_source_state,{visibility:true,export:true});
    assert.equal(f.transactions.at(-1).cancelled,true);
  }finally{f.cleanup();}
});

test('hair_back cloth bake -> helper selected -> boob soft body playback keeps helpers out of the physics document and simulation',({mock})=>{
  const f=nativeEditor(),store=new PhysicsStore(),hook=getPhysicsPreviewHook();
  mock.method(physicsStore,'resetPreview',()=>{});
  const messages:string[]=[],globals:any={
    Format:{id:'bedrock'},Project:{uuid:'hair-boob',saved:true},Timeline:{time:0,playing:false,pause(){}},
    requestAnimationFrame:()=>1,cancelAnimationFrame(){},
    Codecs:{bedrock:{compile(){
      assert.equal(f.original.export,true,'source cube is temporarily restored for the Bedrock codec');
      return {'minecraft:geometry':[{...source,bones:[...source.bones,
        ...f.Group.all.filter(g=>g.simple_physics_baked).map(g=>({name:g.name}))]}]};
    }}}
  };
  const previous=new Map(Object.keys(globals).map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  f.root.name='hair_back';
  const boob=new f.Group({name:'boob'}).init();
  new f.Cube({name:'boob_cube',from:[4,0,0],to:[8,4,4]}).addTo(boob).init();
  const source:any={bones:[
    {name:'hair_back',pivot:[0,4,0],cubes:[{origin:[-2,0,0],size:[4,4,.5],uv:[0,0]}]},
    {name:'boob',pivot:[-6,2,2],cubes:[{origin:[-8,0,0],size:[4,4,4],uv:[0,0]}]}
  ]};
  Object.assign(globalThis,globals);
  (globalThis as any).Blockbench.showMessageBox=({message}:any)=>messages.push(message);
  try{
    const hair=store.ensureGroupConfig(f.root.uuid);hair.cloth.enabled=true;
    hair.cloth.subdivisionsU=1;hair.cloth.subdivisionsV=1;
    const initial=createDeformableScene(store.getDocumentSnapshot(),source,store.getBoneBindings());
    addAnimation(sceneBake(initial),'hair_bake',20);
    const helper=f.Group.all.find(g=>g.simple_physics_baked)!;
    // Reproduce a saved default config from the previous buggy panel.
    store.state.document.groups[helper.uuid]=createDefaultGroupPhysics(helper.uuid);
    helper.select();store.refreshGroupsAndSelection();
    assert.equal(store.state.selectedGroupUuid,'');assert.equal(store.getSelectedGroupConfig(),null);
    assert.equal(store.state.document.groups[helper.uuid],undefined);
    store.state.selectedGroupUuid=helper.uuid;assert.equal(store.getSelectedGroupConfig(),null);
    assert.throws(()=>store.ensureGroupConfig(helper.uuid),/辅助骨骼/);
    assert.ok(!store.state.document.groups[helper.uuid]);
    assert.ok(store.state.groupsList.every(g=>!g.name.startsWith('sp_deform_')));
    assert.ok(store.getBoneBindings().every(g=>!g.name.startsWith('sp_deform_')));
    assert.ok(!store.getDocumentSnapshot().bindings[helper.uuid]);
    assert.ok(f.Group.all.includes(helper),'helper remains editable in the native outliner');
    assert.ok(f.animations[0].animators[helper.uuid],'native animation still has the helper track');
    boob.select();store.refreshGroupsAndSelection();
    const soft=store.getSelectedGroupConfig()!;soft.softBody.enabled=true;soft.softBody.subdivisions=1;
    let played=false;
    setPhysicsPreviewHook({...defaultPhysicsPreviewHook,onPlaybackChange(state){
      if(state!=='playing')return;
      const scene:any=createPhysicsScene(store.getDocumentSnapshot(),currentGeometry(),store.getBoneBindings());
      assert.deepEqual(scene.owners.map((o:any)=>o.bone).sort(),['boob','hair_back']);
      const poses=Object.fromEntries(source.bones.map((b:any)=>[b.name,{
        t:{x:b.pivot[0],y:b.pivot[1],z:b.pivot[2]},r:{x:0,y:0,z:0},s:{x:1,y:1,z:1}
      }]));
      const simulation=simulateDeformableScene(scene,poses);
      simulation.step(poses);
      assert.ok(simulation.transforms().every((t:any)=>[...t.position,...t.rotation,...t.scale].every(Number.isFinite)));
      played=true;
    }});
    store.setPlayback('playing');
    assert.equal(played,true);assert.equal(store.state.preview.playback,'playing');assert.deepEqual(messages,[]);
    assert.equal(f.original.export,false);
    // A source named like a helper must never be migrated by prefix.
    const prefixedSource=new f.Group({name:'sp_deform_user_source'}).init();
    const config=store.ensureGroupConfig(prefixedSource.uuid);
    store.refreshGroupsAndSelection();
    assert.equal(store.state.document.groups[prefixedSource.uuid],config);
    assert.ok(store.getBoneBindings().some(b=>b.uuid===prefixedSource.uuid));
  }finally{
    store.setPlayback('paused');setPhysicsPreviewHook(hook);
    for(const[key,value]of previous)if(value)Object.defineProperty(globalThis,key,value);else delete (globalThis as any)[key];
    f.cleanup();
  }
});

test('missing dormant configs are ignored but enabled, pinned, constrained and tracked configs report name and UUID',()=>{
  const source:any={bones:[{name:'hair_back',cubes:[{origin:[0,0,0],size:[4,4,.5],uv:[0,0]}]}]};
  const bindings=[{uuid:'hair',name:'hair_back',path:'["hair_back"]'}];
  const base=createDefaultProjectDocument(),hair=createDefaultGroupPhysics('hair');
  base.groups.hair=hair;hair.cloth.enabled=true;hair.cloth.subdivisionsU=1;hair.cloth.subdivisionsV=1;
  base.groups.missing=createDefaultGroupPhysics('missing');
  base.bindings={missing:{name:'lost_source',path:'["lost_source"]'}};
  assert.doesNotThrow(()=>createDeformableScene(base,source,bindings));
  const activate=[
    (doc:any)=>{doc.groups.missing.softBody.enabled=true;},
    (doc:any)=>{doc.groups.missing.collision.enabled=true;},
    (doc:any)=>{doc.virtualObjects.push(createConstraintObject('link','link','fixed','hair','missing'));},
    (doc:any)=>{const zone=createPinZoneObject('zone','zone','hair');zone.followGroupUuid='missing';doc.virtualObjects.push(zone);},
    (doc:any)=>{doc.groups.hair.cloth.edgePins.targetGroupUuid='missing';},
    (doc:any)=>{doc.tracks.push({target:'missing',property:'pin',enabled:true,loop:false,keyframes:[{time:0,value:1}]});}
  ];
  for(const change of activate){
    const doc=structuredClone(base);change(doc);
    assert.throws(()=>createDeformableScene(doc,source,bindings),/找不到配置对应的骨骼：lost_source（missing）/);
    assert.throws(()=>createDeformableScene(doc,source,[...bindings,{uuid:'missing',name:'bound_but_not_exported',path:'[]'}]),
      /找不到配置对应的骨骼：bound_but_not_exported（missing）/);
  }
});

test('snapshots migrate only inert helper configs and retain errors for active missing source configs',()=>{
  const f=nativeEditor(),store=new PhysicsStore();
  try{
    const helper=new f.Group({name:'sp_deform_saved'}).init();helper.simple_physics_baked=true;
    store.state.document.groups[helper.uuid]=createDefaultGroupPhysics(helper.uuid);
    assert.equal(store.getDocumentSnapshot().groups[helper.uuid],undefined);
    store.state.document.groups[helper.uuid].softBody.enabled=true;
    assert.throws(()=>store.getDocumentSnapshot(),new RegExp(`sp_deform_saved.*${helper.uuid}`));
    assert.ok(store.state.document.groups[helper.uuid],'active helper data must not be silently deleted');
    store.state.document.groups[helper.uuid].softBody.enabled=false;
    const pin=createPinZoneObject('pin','pin',f.root.uuid);pin.followGroupUuid=helper.uuid;
    store.state.document.virtualObjects.push(pin);
    assert.throws(()=>store.getDocumentSnapshot(),/辅助骨骼/);
    store.state.document.virtualObjects=[];
    store.state.document.groups.deleted=createDefaultGroupPhysics('deleted');
    store.state.document.groups.deleted.cloth.enabled=true;
    store.state.document.bindings={deleted:{name:'missing_hair',path:'["missing_hair"]'}};
    const snapshot=store.getDocumentSnapshot();
    assert.ok(snapshot.groups.deleted);assert.equal(snapshot.bindings.deleted.name,'missing_hair');
    assert.throws(()=>createDeformableScene(snapshot,{bones:[{name:'source'}]},store.getBoneBindings()),
      /找不到配置对应的骨骼：missing_hair（deleted）/);
  }finally{f.cleanup();}
});
