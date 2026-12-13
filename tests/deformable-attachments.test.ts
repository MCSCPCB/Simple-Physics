import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createDefaultProjectDocument,createDefaultGroupPhysics,createPinZoneObject} from '../src/presets/physics-presets';
import {createDeformableScene,deformableSelectionPoints,FACES,THIN_SURFACE_THICKNESS} from '../src/runtime/deformable-geometry';
import {compileDeformableScene,deformableProgram,simulateDeformableScene} from '../src/runtime/deformable';
import {DeformableMesh} from '../src/runtime/deformable-preview';
import {boneFrames,toWorld,quaternionEuler,defaultShapes} from '../src/runtime/ragdoll/rig.js';
import {rotate,modelRotation,add,sub,cross,dot} from '../src/runtime/ragdoll/core/math.mjs';
import {collisionShapes} from '../src/runtime/collision-shapes';
import {normalizeDocument,remapDocument} from '../src/state/document';
import {createPhysicsScene} from '../src/runtime/scene';
import {PhysicsPreview} from '../src/runtime/preview';
import {applyTransforms} from '../src/runtime/ragdoll/preview/transforms.js';

const near=(a:number,b:number,tol=1e-5)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<=tol,`${a} != ${b}`);
const vec=(a:number[],b:number[],tol=1e-5)=>a.forEach((v,k)=>near(v,b[k],tol));
const posesFor=(geometry:any)=>{
  const frames=boneFrames(geometry);
  return Object.fromEntries(geometry.bones.map((b:any)=>{
    const p=toWorld(frames.get(b.name),b.pivot??[0,0,0]),r=quaternionEuler(frames.get(b.name).q);
    return [b.name,{t:{x:p[0],y:p[1],z:p[2]},r:{x:r[0],y:r[1],z:r[2]},s:{x:1,y:1,z:1}}];
  }));
};
function fixture(cloth=false,size=[2,3,4]){
  const document=createDefaultProjectDocument(),g=createDefaultGroupPhysics('solid');
  document.world.useGravity=false;document.world.virtualGround.enabled=false;document.groups.solid=g;
  g.softBody.enabled=!cloth;g.softBody.subdivisions=1;g.softBody.useGoal=false;
  g.cloth.enabled=cloth;g.cloth.subdivisionsU=1;g.cloth.subdivisionsV=1;g.cloth.edgePins.top=false;
  const geometry:any={description:{identifier:'geometry.skin',texture_width:64,texture_height:64},bones:[
    {name:'parent',pivot:[0,10,0]}, {name:'solid',parent:'parent',pivot:[0,10,0],cubes:[{origin:[0,10,0],size,uv:[4,8]}]}
  ]};
  const bindings=geometry.bones.map((b:any)=>({uuid:b.name,name:b.name,path:JSON.stringify(b.parent?['parent',b.name]:[b.name])}));
  return {document,g,geometry,bindings};
}
function tileVertex(tile:any,sim:any,p:number[]){
  const transforms=new Map(sim.transforms().map((t:any)=>[t.bone,t]));
  const a:any=transforms.get(tile.bones[0]),b:any=transforms.get(tile.bones[1]),c:any=transforms.get(tile.bones[2]);
  return add(add(tile.pivot,a.position),rotate(modelRotation(a.rotation),rotate(modelRotation(c.rotation),sub(p,tile.pivot)).map((v:number,k:number)=>v*b.scale[k])));
}
const uvAt=(face:any,[u,v]:number[])=>{
  const r=face.uv_rotation??0,p=r===90?[v,1-u]:r===180?[1-u,1-v]:r===270?[1-v,u]:[u,v];
  return p.map((q,k)=>face.uv[k]+face.uv_size[k]*q);
};

test('signed cloth and soft cubes preserve every face UV and winding in all sign combinations',()=>{
  for(const cloth of [false,true])for(const axis of [0,1,2])for(let mask=0;mask<8;mask++){
    // Soft cubes only need one axis permutation, cloth needs all three planes.
    if(!cloth&&axis!==0)continue;
    const size=[3,4,5].map((n,k)=>(cloth&&k===axis?.5:n)*(mask>>k&1?-1:1));
    const f=fixture(cloth,size),cube=f.geometry.bones[1].cubes[0];
    f.geometry.bones[0].rotation=[13,19,-7];cube.rotation=[-6,11,8];cube.pivot=[0,10,0];
    cube.uv=Object.fromEntries(Object.keys(FACES).map((face,i)=>[face,{uv:[i*3,5],uv_size:[i%2?-2:2,3],uv_rotation:i%4*90}]));
    const before=JSON.stringify(f.geometry),scene=createDeformableScene(f.document,f.geometry,f.bindings);
    assert.equal(JSON.stringify(f.geometry),before);
    // Only render the rest pose; signed rest volume is verified below.
    const sim=simulateDeformableScene(scene,posesFor(f.geometry));
    const frames=boneFrames(f.geometry),world=(p:number[])=>toWorld(frames.get('solid'),add(cube.pivot,rotate(modelRotation(cube.rotation),sub(p,cube.pivot))));
    for(const tile of scene.tiles)for(const [face,source]of Object.entries(tile.source!.faces)){
      const original=FACES[source],origins=original.corners.map(p=>world(p.map((v,k)=>cube.origin[k]+cube.size[k]*v)));
      const actual=FACES[face].corners.map(p=>tileVertex(tile,sim,p.map((v,k)=>tile.cube.origin[k]+tile.cube.size[k]*v)));
      for(let i=0;i<4;i++){
        const uv=uvAt(tile.cube.uv[face],[[0,0],[1,0],[0,1],[1,1]][i]);
        const j=[[0,0],[1,0],[0,1],[1,1]].findIndex(p=>uvAt(cube.uv[source],p).every((v,k)=>Math.abs(v-uv[k])<1e-6));
        assert.ok(j>=0,`${cloth}/${axis}/${mask}/${source}: no matching UV`);
        vec(actual[i],origins[j]);
      }
      const normal=cross(sub(actual[1],actual[0]),sub(actual[2],actual[0]));
      const originalNormal=cross(sub(origins[1],origins[0]),sub(origins[2],origins[0]));
      assert.ok(dot(normal,originalNormal)>0,`${cloth}/${axis}/${mask}/${source}: flipped face`);
    }
  }
});
test('negative volumes stay at rest, retain mass and support collision bounds and cube indices',()=>{
  const f=fixture(false,[-2,3,4]),sheet={origin:[0,10,0],size:[0,2,2],uv:[0,0]};
  const cube=f.geometry.bones[1].cubes[0];cube.inflate=.1;
  const shapes=defaultShapes(f.geometry.bones[1]);
  vec(shapes[0].size,[1.8,3.2,4.2]);vec(shapes[0].center,[-1,11.5,2]);
  cube.inflate=0;
  f.geometry.bones[1].cubes.unshift(sheet);
  const boxes=collisionShapes(f.geometry,'solid',new Set(['solid']),false);
  assert.equal(boxes.length,1);assert.equal(boxes[0].sourceCube,1);vec(boxes[0].size,[2,3,4]);
  const scene=createDeformableScene(f.document,f.geometry,f.bindings),sim=simulateDeformableScene(scene,posesFor(f.geometry));
  assert.ok(scene.tets.every(t=>t.volume<0));
  near(scene.points.reduce((s,p)=>s+p.mass,0),f.g.softBody.mass);
  for(let i=0;i<40;i++)sim.step(1/60);
  scene.points.forEach((p,i)=>vec(['x','y','z'].map(a=>sim.scope.v[`dr${i}${a}`]),p.rest));
  f.g.softBody.enabled=false;f.g.rigidBody.enabled=true;
  const rigid:any=createPhysicsScene(f.document,f.geometry,f.bindings);
  assert.ok(rigid.rig.bodies[0].mass>0);
  assert.ok(rigid.rig.bodies[0].shapes.every((s:any)=>s.half.every((v:number)=>v>0)));
});
test('negative Y top pins follow the visible top; numerical dust produces a passive sheet',()=>{
  const f=fixture(true,[2,-3,0]);f.g.cloth.edgePins.top=true;
  const scene=createDeformableScene(f.document,f.geometry,f.bindings);
  assert.equal(scene.points.filter(p=>p.pin).length,2);
  scene.points.filter(p=>p.pin).forEach(p=>{near(p.rest[1],10);assert.ok(p.top);});
  const s=fixture();s.geometry.bones[1].cubes.push({origin:[0,10,0],size:[2,-3.552713678800501e-15,4],uv:[0,0]});
  const mixed=createDeformableScene(s.document,s.geometry,s.bindings);
  assert.equal(mixed.points.filter(p=>p.passive).length,4);
  assert.equal(deformableSelectionPoints(s.g,s.geometry,s.bindings).length,8);
  s.geometry.bones[1].cubes.shift();
  assert.throws(()=>createDeformableScene(s.document,s.geometry,s.bindings),/只有薄片/);
});
test('passive skin preserves external offsets and affine deformation, with no solver feedback or extra mass',()=>{
  const f=fixture(),before=createDeformableScene(f.document,f.geometry,f.bindings);
  f.geometry.bones[1].cubes.push({origin:[.2,13.4,.1],size:[1.5,0,3.5],uv:[0,0]});
  const scene=createDeformableScene(f.document,f.geometry,f.bindings);
  assert.equal(scene.links.length,before.links.length);assert.equal(scene.tets.length,before.tets.length);
  const sim=simulateDeformableScene(scene,posesFor(f.geometry)),control=simulateDeformableScene(before,posesFor(f.geometry));
  const affine=(p:number[])=>[p[0]+.2*p[1]+2,p[1]+.3*p[2]-1,p[2]+.1*p[0]+3];
  scene.points.forEach((p,i)=>{
    if(p.passive){near(p.attachment!.weights.reduce((s,v)=>s+v,0),1);return;}
    affine(p.rest).forEach((v,k)=>sim.scope.v[`dp${i}${'xyz'[k]}`]=v*(k===2?-1:1));
  });
  sim.step(0);
  scene.points.forEach((p,i)=>vec(['x','y','z'].map(a=>sim.scope.v[`dr${i}${a}`]),affine(p.rest)));
  // Reinitialize and compare identical physical points with/without skin.
  const compare=simulateDeformableScene(scene,posesFor(f.geometry));
  for(let i=0;i<before.points.length;i++){compare.scope.v[`dv${i}x`]=i;control.scope.v[`dv${i}x`]=i;}
  for(let frame=0;frame<30;frame++){
    compare.step(1/60);control.step(1/60);
    before.points.forEach((_,i)=>['x','y','z'].forEach(a=>near(compare.scope.v[`dp${i}${a}`],control.scope.v[`dp${i}${a}`])));
  }
  const snapshot=scene.points.map((p,i)=>({key:p.key,position:['x','y','z'].map(a=>compare.scope.v[`dr${i}${a}`]) as any}));
  f.g.referencePoints=snapshot;
  const referenced=createDeformableScene(f.document,f.geometry,f.bindings);
  assert.equal(referenced.points.length,scene.points.length);
  referenced.points.forEach((p,i)=>vec(p.rest,snapshot[i].position));
});
test('flat cloth and passive sheets separate opposite faces in every signed plane without moving the simulated surface',()=>{
  for(const cloth of [false,true])for(let axis=0;axis<3;axis++)for(let mask=0;mask<8;mask++){
    const f=fixture(cloth),size=[3,4,5].map((n,k)=>k===axis?-3.5e-15:n*(mask>>k&1?-1:1));
    const cube={origin:[.3,12.4,-.7],size,uv:[4,8],pivot:[1,11,0],rotation:[-12,7,5]};
    const sourceIndex=cloth?0:1;
    if(cloth)f.geometry.bones[1].cubes=[cube];else f.geometry.bones[1].cubes.push(cube);
    f.geometry.bones[0].rotation=[17,-23,11];
    f.g.cloth.subdivisionsU=2;f.g.cloth.subdivisionsV=2;
    f.g.softBody.subdivisions=2;
    const original=JSON.stringify(f.geometry),scene=createDeformableScene(f.document,f.geometry,f.bindings);
    const sim=simulateDeformableScene(scene,posesFor(f.geometry));
    const tiles=scene.tiles.filter(t=>t.source!.cube===sourceIndex);
    assert.equal(tiles.length,4);assert.equal(JSON.stringify(f.geometry),original);
    for(const tile of tiles){
      assert.deepEqual(Object.keys(tile.cube.uv).sort(),['north','south']);
      near(Math.abs(tile.cube.size[2]),THIN_SURFACE_THICKNESS,1e-12);
      const centers=[0,1].map(z=>tileVertex(tile,sim,[tile.pivot[0],tile.pivot[1],tile.cube.origin[2]+z*tile.cube.size[2]]));
      near(Math.hypot(...sub(centers[1],centers[0])),THIN_SURFACE_THICKNESS,1e-7);
      vec(centers[0].map((v,k)=>(v+centers[1][k])/2),tile.pivot);
      // Separation has no in-plane component, including mirrored source axes.
      const corners=tile.ids.map(id=>scene.points[id].rest);
      const offset=sub(centers[1],centers[0]);
      near(dot(offset,sub(corners[1],corners[0])),0);
      near(dot(offset,sub(corners[2],corners[0])),0);
    }
  }
});
test('single-sided surfaces stay on their authored plane and nonzero thickness stays unchanged',()=>{
  const f=fixture(true,[3,4,0]),cube=f.geometry.bones[1].cubes[0];
  cube.uv={north:{uv:[3,5],uv_size:[3,4]}};
  let scene=createDeformableScene(f.document,f.geometry,f.bindings);
  assert.equal(scene.tiles.length,1);assert.equal(scene.tiles[0].cube.size[2],0);
  assert.deepEqual(Object.keys(scene.tiles[0].cube.uv),['north']);
  cube.uv=[4,8];
  for(const thickness of [.00001,-.00001,.4,-.4]){
    cube.size[2]=thickness;scene=createDeformableScene(f.document,f.geometry,f.bindings);
    near(scene.tiles[0].cube.size[2],thickness,1e-12);
    assert.equal(Object.keys(scene.tiles[0].cube.uv).length,6);
  }
});
test('render separation does not add particles, constraints, helpers or per-frame Molang',()=>{
  const f=fixture(),cube={origin:[.2,13.4,.1],size:[1.5,0,3.5],uv:{up:{uv:[1,2],uv_size:[2,3]}} as any};
  f.geometry.bones[1].cubes.push(cube);
  const single=createDeformableScene(f.document,f.geometry,f.bindings);
  cube.uv.down={uv:[5,6],uv_size:[2,3]};
  const double=createDeformableScene(f.document,f.geometry,f.bindings);
  assert.deepEqual(double.points,single.points);assert.deepEqual(double.links,single.links);assert.deepEqual(double.tets,single.tets);
  assert.equal(double.geometry.bones.length,single.geometry.bones.length);
  assert.deepEqual(deformableProgram(double).frameChunks,deformableProgram(single).frameChunks);
  const sim=simulateDeformableScene(double,posesFor(f.geometry));
  const affine=(p:number[])=>[p[0]+.2*p[1]+2,p[1]+.3*p[2]-1,p[2]+.1*p[0]+3];
  double.points.forEach((p,i)=>{if(!p.passive)affine(p.rest).forEach((v,k)=>sim.scope.v[`dp${i}${'xyz'[k]}`]=v*(k===2?-1:1));});
  sim.step(0);
  const tile=double.tiles.find(t=>t.ids.every(id=>double.points[id].passive))!;
  const centers=[0,1].map(z=>tileVertex(tile,sim,[tile.pivot[0],tile.pivot[1],tile.cube.origin[2]+z*tile.cube.size[2]]));
  near(Math.hypot(...sub(centers[1],centers[0])),THIN_SURFACE_THICKNESS);
  vec(centers[0].map((v,k)=>(v+centers[1][k])/2),affine(tile.pivot));
});
function attached(){
  const f=fixture(),cloth=createDefaultGroupPhysics('cloth');
  cloth.cloth.enabled=true;cloth.cloth.subdivisionsU=1;cloth.cloth.subdivisionsV=1;cloth.cloth.edgePins.top=false;
  // Intentionally insert dependent before source.
  f.document.groups={cloth,solid:f.g};
  f.geometry.bones.push({name:'cloth',parent:'parent',pivot:[0,10,0],cubes:[{origin:[0,12,0],size:[2,3,0],uv:[0,0]}]});
  f.bindings.push({uuid:'cloth',name:'cloth',path:'["parent","cloth"]'});
  const pin=createPinZoneObject('bind','bind','solid');pin.followMode='soft_body';
  pin.pointKeys=['0:0,1,0','0:1,1,0'];cloth.cloth.pinZoneIds.push(pin.id);f.document.virtualObjects.push(pin);
  return {...f,cloth,pin};
}
test('cloth reads live soft positions in dependency order and does not feed forces back into the source',()=>{
  const f=attached(),scene=createDeformableScene(f.document,f.geometry,f.bindings);
  assert.deepEqual(scene.ownerOrder,[1,0]);
  const standalone=structuredClone(f.document);delete standalone.groups.cloth;standalone.virtualObjects=[];
  const base=createDeformableScene(standalone,f.geometry,f.bindings);
  const sim=simulateDeformableScene(scene,posesFor(f.geometry)),control=simulateDeformableScene(base,posesFor(f.geometry));
  const source=scene.points.flatMap((p,i)=>p.owner===1?[i]:[]);
  source.forEach((id,i)=>{sim.scope.v[`dv${id}y`]=i+3;control.scope.v[`dv${i}y`]=i+3;});
  for(let frame=0;frame<40;frame++){
    sim.step(1/60);control.step(1/60);
    source.forEach((id,i)=>['x','y','z'].forEach(a=>near(sim.scope.v[`dp${id}${a}`],control.scope.v[`dp${i}${a}`])));
    scene.points.forEach((point,i)=>{
      if(!point.attachment)return;
      for(const a of ['x','y','z']){
        const target=point.attachment.ids.reduce((sum,id,k)=>sum+sim.scope.v[`dr${id}${a}`]*point.attachment!.weights[k],0);
        near(sim.scope.v[`dr${i}${a}`],target);
      }
    });
  }
});
test('soft attachment follows high-FPS hard pins immediately, releases dynamically, and matches split export',()=>{
  const f=attached(),pin=createPinZoneObject('anchor','anchor','parent');
  pin.scale=[1000,1000,1000];pin.position=[0,0,0];f.g.softBody.pinZoneIds.push(pin.id);f.document.virtualObjects.push(pin);
  f.document.tracks.push({target:'cloth',property:'pin',enabled:true,loop:false,keyframes:[{time:0,value:1},{time:.1,value:1},{time:.12,value:0}]});
  const scene=createDeformableScene(f.document,f.geometry,f.bindings),poses=posesFor(f.geometry);
  const chunked=compileDeformableScene(scene,'attachment'),a=simulateDeformableScene(scene,poses,chunked),b=simulateDeformableScene(scene,poses,{...chunked,...deformableProgram(scene)});
  poses.parent.t.x+=3;poses.solid.t.x+=3;
  a.setPoses(poses);b.setPoses(poses);a.step(1/1000);b.step(1/1000);
  assert.equal(a.scope.v.dsteps,0);
  scene.points.forEach((p,i)=>{if(p.attachment)near(a.scope.v[`dr${i}x`],p.rest[0]+3);});
  for(let frame=0;frame<20;frame++){
    a.step(1/60);b.step(1/60);
    scene.points.forEach((_,i)=>['x','y','z'].forEach(k=>near(a.scope.v[`dr${i}${k}`],b.scope.v[`dr${i}${k}`])));
  }
  scene.points.forEach((p,i)=>{if(p.attachment)assert.ok(a.scope.v[`dmass${i}`]>0);});
  assert.ok(chunked.frameSources.every(s=>s.length<64000));
});
test('soft attachment mode persists and remaps, with actionable cycle and non-soft target errors',()=>{
  const f=attached(),saved=normalizeDocument(f.document);
  assert.equal((saved.virtualObjects[0] as any).followMode,'soft_body');
  delete (f.document.virtualObjects[0] as any).followMode;
  assert.equal((normalizeDocument(f.document).virtualObjects[0] as any).followMode,'bone');
  saved.bindings=Object.fromEntries(f.bindings.map(b=>[b.uuid,{name:b.name,path:b.path}]));
  const mapped=remapDocument(saved,f.bindings.map(b=>({...b,uuid:'new_'+b.uuid})));
  assert.equal((mapped.virtualObjects[0] as any).followGroupUuid,'new_solid');
  assert.equal((mapped.virtualObjects[0] as any).followMode,'soft_body');
  f.pin.followMode='soft_body';f.pin.followGroupUuid='parent';
  assert.throws(()=>createDeformableScene(f.document,f.geometry,f.bindings),/目标必须/);
  f.pin.followGroupUuid='solid';
  const self=createPinZoneObject('self','self','solid');self.followMode='soft_body';self.pointKeys=['0:0,0,0'];
  f.document.virtualObjects.push(self);f.g.softBody.pinZoneIds.push(self.id);
  assert.throws(()=>createDeformableScene(f.document,f.geometry,f.bindings),/自身或形成循环/);
});
test('point authoring honors nested component ownership and ignores passive sheets for impulses',()=>{
  const f=attached();
  // A child cloth component must not be silently gathered into its soft parent
  // when the point-weight editor temporarily strips pin regions.
  f.geometry.bones[2].parent='solid';
  const points=deformableSelectionPoints(f.g,f.geometry,f.bindings,f.document);
  assert.equal(points.length,8);assert.ok(points.every(p=>p.key.startsWith('0:')));
  f.geometry.bones[1].cubes.push({origin:[.2,13.4,.1],size:[1.5,0,3.5],uv:[0,0]});
  const scene=createDeformableScene(f.document,f.geometry,f.bindings),sim=simulateDeformableScene(scene,posesFor(f.geometry));
  const preview=new PhysicsPreview() as any;preview.state={scene,simulation:sim};
  preview.applyImpulse('shake');
  assert.ok(Object.values(sim.scope.v).every(v=>typeof v!=='number'||Number.isFinite(v)));
  assert.ok(scene.points.filter(p=>p.passive).length>0);
});

test('preview removes absent faces and resolves per-source textures, rotations and animated UV dimensions',()=>{
  const THREE=require('three'),f=fixture();
  const globals=Object.fromEntries(['THREE','Group','Cube','Texture','Format'].map(k=>[k,(globalThis as any)[k]]));
  const disposed=[0,0],materials=[0,1].map(i=>{const m=new THREE.MeshBasicMaterial();m.addEventListener('dispose',()=>disposed[i]++);return m;});
  const textures=materials.map((m,i)=>({getMaterial:()=>m,getUVWidth:()=>32*(i+1),getUVHeight:()=>64*(i+1),frameCount:i?2:1,currentFrame:0}));
  class Cube {
    export=true;faces:any={};
    constructor(){Object.keys(FACES).forEach((f,i)=>this.faces[f]={texture:i%2,getTexture:()=>textures[i%2]});}
  }
  class Group {
    static all:any[]=[];uuid='solid';name='solid';children=[new Cube()];
  }
  Object.assign(globalThis,{THREE,Cube,Group,Texture:{getDefault:()=>textures[0]},Format:{per_texture_uv_size:true}});
  Group.all=[new Group()];
  f.geometry.bones[1].cubes[0].uv=Object.fromEntries(Object.keys(FACES).map((face,i)=>[face,{uv:[4,6],uv_size:[-2,3],uv_rotation:i%4*90}]));
  try{
    const scene=createDeformableScene(f.document,f.geometry,f.bindings),preview=new DeformableMesh(scene,new THREE.Group());
    const meshes:any[]=[];preview.container.traverse((m:any)=>{if(m.isMesh)meshes.push(m);});
    assert.equal(meshes.length,6);
    meshes.forEach((mesh,i)=>{
      assert.equal(mesh.geometry.getIndex().count,6);
      const tile=scene.tiles[i],source=tile.source!.faces.south;
      const material=materials[Object.keys(FACES).indexOf(source)%2];
      assert.equal(mesh.material[0],material);
      const tex=textures[Object.keys(FACES).indexOf(source)%2],uv=tile.cube.uv.south;
      const actual=mesh.geometry.getAttribute('uv'),face=4;
      for(let j=0;j<4;j++){
        const expected=uvAt(uv,[[0,0],[1,0],[0,1],[1,1]][j]);
        near(actual.getX(face*4+j),expected[0]/tex.getUVWidth());
        near(actual.getY(face*4+j),1-expected[1]/tex.getUVHeight()/tex.frameCount);
      }
    });
    textures[1].currentFrame=1;preview.updateDebug(scene,{});
    meshes.forEach((mesh,i)=>{
      if(mesh.material[0]!==materials[1])return;
      const uv=uvAt(scene.tiles[i].cube.uv.south,[0,0]);
      near(mesh.geometry.getAttribute('uv').getY(16),1-(uv[1]/128+1)/2);
    });
    preview.dispose();assert.deepEqual(disposed,[0,0]);
  }finally{for(const [key,value]of Object.entries(globals)){if(value===undefined)delete(globalThis as any)[key];else(globalThis as any)[key]=value;}}
});
test('preview chooses each source cube material through nested groups and skips nonexported cubes',()=>{
  const THREE=require('three'),f=fixture();
  const globals=Object.fromEntries(['THREE','Group','Cube','Texture','Format'].map(k=>[k,(globalThis as any)[k]]));
  const materials=[new THREE.MeshBasicMaterial(),new THREE.MeshBasicMaterial()];
  const textures=materials.map(m=>({getMaterial:()=>m}));
  class Cube {
    faces:any={};export:boolean;
    constructor(i:number,enabled=true){this.export=enabled;for(const name of Object.keys(FACES))this.faces[name]={texture:i,getTexture:()=>textures[i]};}
  }
  class Group {
    static all:any[]=[];
    constructor(public uuid:string,public name:string,public children:any[]){}
  }
  Group.all=[new Group('solid','solid',[new Cube(1,false),new Cube(0)]),new Group('child','child',[new Cube(1)])];
  Object.assign(globalThis,{THREE,Cube,Group,Texture:{getDefault:()=>textures[0]},Format:{per_texture_uv_size:false}});
  f.geometry.bones.push({name:'child',parent:'solid',pivot:[0,10,0],cubes:[{origin:[3,10,0],size:[2,3,4],uv:[8,8]}]});
  f.bindings.push({uuid:'child',name:'child',path:'["parent","solid","child"]'});
  try{
    const scene=createDeformableScene(f.document,f.geometry,f.bindings),preview=new DeformableMesh(scene,new THREE.Group());
    const meshes:any[]=[];preview.container.traverse((m:any)=>{if(m.isMesh)meshes.push(m);});
    meshes.forEach((m,i)=>assert.equal(m.material[0],materials[scene.tiles[i].source!.bone==='child'?1:0]));
    preview.dispose();
  }finally{for(const [key,value]of Object.entries(globals)){if(value===undefined)delete(globalThis as any)[key];else(globalThis as any)[key]=value;}}
});
test('real Three geometry keeps two flat-face textures at distinct depths without adding side walls',()=>{
  const THREE=require('three');
  const globals=Object.fromEntries(['THREE','Group','Cube','Texture','Format'].map(k=>[k,(globalThis as any)[k]]));
  const material=new THREE.MeshBasicMaterial({side:THREE.DoubleSide}),texture={getMaterial:()=>material};
  let disposed=0;material.addEventListener('dispose',()=>disposed++);
  class Cube {export=true;faces=Object.fromEntries(Object.keys(FACES).map(name=>[name,{texture:0,getTexture:()=>texture}]));}
  class Group {static all=[{uuid:'solid',name:'solid',children:[new Cube()]}];}
  Object.assign(globalThis,{THREE,Cube,Group,Texture:{getDefault:()=>texture},Format:{per_texture_uv_size:false}});
  try{
    for(let axis=0;axis<3;axis++){
      const f=fixture(true,[3,-4,5].map((n,k)=>k===axis?0:n));
      f.geometry.bones[0].rotation=[-17,23,9];
      const scene=createDeformableScene(f.document,f.geometry,f.bindings);
      const root=new THREE.Group(),preview=new DeformableMesh(scene,root);
      applyTransforms(preview.groups,simulateDeformableScene(scene,posesFor(f.geometry)).transforms());
      root.updateMatrixWorld(true);
      let mesh:any;preview.container.traverse((o:any)=>{if(o.isMesh)mesh=o;});
      assert.equal(mesh.geometry.getIndex().count,12);
      assert.equal(mesh.geometry.groups.length,2);
      assert.ok(mesh.material.every((m:any)=>m===material));
      const origin=mesh.localToWorld(new THREE.Vector3(.17,.23,1));
      const direction=new THREE.Vector3(0,0,-1).transformDirection(mesh.matrixWorld);
      const hits=new THREE.Raycaster(origin,direction).intersectObject(mesh,false);
      const depths=[...new Set(hits.map((h:any)=>Number(h.distance.toFixed(7))))] as number[];
      assert.equal(depths.length,2);near(Math.abs(depths[1]-depths[0]),THIN_SURFACE_THICKNESS,2e-7);
      preview.dispose();
    }
    assert.equal(disposed,0);
  }finally{for(const [key,value]of Object.entries(globals)){if(value===undefined)delete(globalThis as any)[key];else(globalThis as any)[key]=value;}}
});

function alex(){
  const model=JSON.parse(fs.readFileSync('examples/alex/alex.bbmodel','utf8')),elements=new Map<string,any>(model.elements.map((c:any)=>[c.uuid,c]));
  const geometry:any={description:{identifier:'geometry.alex',texture_width:model.resolution.width,texture_height:model.resolution.height},bones:[]},bindings:any[]=[];
  const rotation=(r:number[]=[0,0,0])=>[-r[0],-r[1],r[2]];
  const walk=(g:any,parent?:string,path:string[]=[])=>{
    const names=[...path,g.name];bindings.push({uuid:g.uuid,name:g.name,path:JSON.stringify(names)});
    geometry.bones.push({name:g.name,parent,pivot:[-g.origin[0],g.origin[1],g.origin[2]],rotation:rotation(g.rotation),cubes:g.children.filter((c:any)=>typeof c==='string').map((id:string)=>{
      const c=elements.get(id),uv:any={};
      for(const [name,face] of Object.entries(c.faces) as any){
        if(face.texture===null)continue;
        const start=face.uv.slice(0,2),size=face.uv.slice(2).map((v:number,k:number)=>v-start[k]);
        if(name==='up'||name==='down'){start.forEach((_:number,k:number)=>{start[k]+=size[k];size[k]*=-1;});}
        uv[name]={uv:start,uv_size:size,...(face.rotation?{uv_rotation:face.rotation}:{})};
      }
      return {origin:[-c.to[0],c.from[1],c.from[2]],size:c.to.map((n:number,k:number)=>n-c.from[k]),uv:c.box_uv?c.uv_offset:uv,
        mirror:c.mirror_uv,pivot:[-c.origin[0],c.origin[1],c.origin[2]],rotation:rotation(c.rotation)};
    })});
    g.children.filter((c:any)=>typeof c!=='string').forEach((c:any)=>walk(c,g.name,names));
  };
  model.outliner.forEach((g:any)=>walk(g));
  const document=createDefaultProjectDocument();document.world.virtualGround.enabled=false;
  const id=(name:string)=>bindings.find(b=>b.name===name).uuid;
  const g=createDefaultGroupPhysics(id('boob'));g.softBody.enabled=true;document.groups[g.groupUuid]=g;
  return {model,document,g,geometry,bindings,id};
}
test('Alex whole soft group includes all seven connector sheets without changing authored data or exceeding budgets',t=>{
  const f=alex(),before=JSON.stringify(f.geometry);
  const plain=createDeformableScene(f.document,f.geometry,f.bindings);
  assert.equal(plain.points.filter(p=>!p.passive).length,54);assert.equal(plain.points.filter(p=>p.passive).length,63);
  assert.equal(plain.tiles.length,76);
  // Attach the rear lattice face to the torso, leaving the front free.
  const pin=createPinZoneObject('rear','rear',f.id('upper'));
  pin.pointKeys=plain.points.filter(p=>!p.passive&&p.key.split(':')[1].split(',')[2]==='1').map(p=>p.key);
  f.g.softBody.pinZoneIds.push(pin.id);f.document.virtualObjects.push(pin);
  const torso=createDefaultGroupPhysics(f.id('upper'));torso.collision.enabled=true;torso.collision.shape='box';
  f.document.groups[torso.groupUuid]=torso;
  const scene=createDeformableScene(f.document,f.geometry,f.bindings);
  assert.equal(JSON.stringify(f.geometry),before);
  assert.ok(!scene.colliders.some(c=>c.bone.startsWith('boob')));
  const program=compileDeformableScene(scene,'alex_soft'),sim=simulateDeformableScene(scene,posesFor(f.geometry),program);
  let deviation=0;
  for(let frame=0;frame<90;frame++){
    const poses=posesFor(f.geometry),shift=frame<45?Math.sin(frame*.24)*.7:0;
    Object.values(poses).forEach((p:any)=>p.t.y+=shift);
    sim.setPoses(poses);sim.step(1/60);
    scene.points.forEach((p,i)=>{
      const position=['x','y','z'].map(a=>sim.scope.v[`dr${i}${a}`]);assert.ok(position.every(Number.isFinite));
      assert.ok(Math.hypot(...sub(position,p.rest))<20);
      if(p.pin>=1)vec(position,add(p.rest,[0,shift,0]));
      if(!p.passive&&!p.pin)deviation=Math.max(deviation,Math.abs(position[1]-p.rest[1]-shift));
    });
  }
  assert.ok(deviation>.001);
  assert.ok(sim.transforms().every(t=>[...t.position,...t.rotation,...t.scale].every(Number.isFinite)));
  assert.ok(program.frameSources.every(s=>s.length<64000));
  const bytes=JSON.stringify(program.computeAnimations).length;assert.ok(bytes<1000000,`${bytes} source chars`);
  t.diagnostic(`Alex: ${scene.points.filter(p=>!p.passive).length} solved + ${scene.points.filter(p=>p.passive).length} skinned points, ${scene.tiles.length*3} helper bones, ${scene.colliders.length} colliders, ${bytes} compute characters, maximum response ${deviation}`);
});
