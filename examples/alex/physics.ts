import assert from 'node:assert/strict';
import {createDefaultProjectDocument,createDefaultGroupPhysics,createPinZoneObject,createForceFieldObject}
  from '../../src/presets/physics-presets';
import {createPhysicsScene,isDeformable} from '../../src/runtime/scene';
import {buildPhysicsFragments} from '../../src/io/archive';
import {normalizeDocument} from '../../src/state/document';
import {alias,geometryId} from './model';
import {renderer} from './wardrobe';

const probe='aw_pose';
const probeId=geometryId+'.pose';
const probeRenderer='controller.render.aw.pose';

export function configure(model){
  const doc=createDefaultProjectDocument();
  doc.world.virtualGround.enabled=false;
  doc.world.substepsPerFrame=3;
  doc.world.solverIterations=2;
  doc.world.qualityPreset='custom';
  const uuid=(s:string)=>model.bindings.find(b=>b.name==='aw_'+s).uuid;
  const add=(s:string)=>{
    const id=uuid(s);
    return doc.groups[id]=createDefaultGroupPhysics(id);
  };
  doc.bindings=Object.fromEntries(model.bindings.map(({uuid,name,path})=>[uuid,{name,path}]));
  for(const part of ['head_box','upper_box','lower_box']){
    const g=add(part);
    Object.assign(g.collision,{enabled:true,thicknessOuter:.006,friction:.4});
  }
  const zone=(g,label,follow,weight,keys)=>{
    const z=createPinZoneObject('aw_'+label,label,uuid(follow));
    z.pointKeys=keys;z.weight=weight;
    (g.cloth.enabled?g.cloth:g.softBody).pinZoneIds.push(z.id);
    doc.virtualObjects.push(z);
  };
  const cloth=(part,u,v,drag,pin,wind)=>{
    const g=add(part),c=g.cloth,back=part==='hair_back';
    Object.assign(c,{enabled:true,subdivisionsU:u,subdivisionsV:v,qualitySteps:2,vertexMass:.095,
      airDamping:drag,stiffness:{tension:60,compression:60,shear:38,bending:8},
      damping:{tension:2,compression:2,shear:1.6,bending:1}});
    c.edgePins.targetGroupUuid=uuid('head');
    if(!back)c.edgePins.depthRatio=.5;
    c.collisions.distanceMin=.009;c.collisions.friction=.4;
    c.fieldWeights.wind=wind;
    g.fx.damping='q.is_in_water ? 2.4 : 1';
    g.fx.gravity=back?'q.is_in_water ? -0.28 : 1':'q.is_in_water ? 0.12 : 0.55';
    g.interactions.excludeGroups=(back?['head_box']:['upper_box','lower_box']).map(uuid);
    const keys=Array.from({length:v},(_,y)=>Array.from({length:u+1},(_,x)=>
      `0:${+(x/u).toFixed(8)},${+(y/v).toFixed(8)},0`)).flat();
    zone(g,part,'head',pin,keys);
  };
  cloth('hair_back',2,4,1.65,.008,1);
  cloth('fringe',1,2,3.7,.26,.1);
  cloth('hair_front_left',1,2,3.2,.19,.08);
  const g=add('boob'),s=g.softBody;
  Object.assign(s,{enabled:true,subdivisions:1,mass:1.3,goalStrengthDefault:.67,
    goalStiffness:.52,goalDamping:.45,pull:.69,push:.72,damp:.6,volumeStiffness:.65});
  s.fieldWeights.wind=0;s.fieldWeights.gravity=.48;
  g.interactions.excludeGroups=['head_box','upper_box','lower_box'].map(uuid);
  zone(g,'shirt','boob',1,[0,1].flatMap(i=>[0,1].flatMap(x=>[0,1].map(y=>`${i}:${x},${y},1`))));
  const wind=createForceFieldObject('aw_air','Air','wind');
  Object.assign(wind,{parentGroupUuid:uuid('main'),rotation:[90,0,0],strength:0,flow:0,noiseAmount:0});
  wind.fx.field_strength='q.is_in_water ? 2.2 : math.min(18,0.38*q.ground_speed*q.ground_speed)';
  doc.virtualObjects.push(wind);
  doc.world.previewInputs=[{key:'q.ground_speed',value:0},{key:'q.is_in_water',value:0}];
  const saved=normalizeDocument(JSON.parse(JSON.stringify(doc)));
  assert.deepEqual(saved,doc,'the editor would load a different configuration');
  model.bb.simple_physics=saved;
  const scene=createPhysicsScene(saved,model.geometry,model.bindings);
  assert(isDeformable(scene));
  assert.equal(scene.owners.length,4);
  assert.equal(scene.colliders.length,3);
  const fragments=buildPhysicsFragments(scene,{targetIdentifier:'minecraft:player',targetKind:'entity',
    geometryAlias:probe,renderController:renderer,fileName:'alex_wardrobe'});
  console.log('Physics',fragments.stats,'queries',fragments.program.bones);
  return {scene,...fragments};
}

// Same merge as the manual: no modification of the program, channels or
// simulation order. Only the project-specific enable expression changes.
export function install(pack,physics){
  const {d,files,geo,geometries,renderers}=pack;
  const fragment=(folder:string)=>{
    const [path,data]=[...physics.files].find(([name])=>name.startsWith(folder+'/'));
    return [path,JSON.parse(new TextDecoder().decode(data))];
  };
  const [,entity]=fragment('entity'),[animationFile,animation]=fragment('animations');
  const [,patch]=fragment('models'),[,render]=fragment('render_controllers');
  const desc=entity['minecraft:client_entity'].description;
  assert.equal(desc.queryable_geometry,probe);
  // A dedicated, cube-free copy of only the sampled bones and ancestors.
  // It is present before the visible pass and never owns a player locator.
  const lookup=new Map(geo.bones.map(b=>[b.name,b]));
  const needs=new Set<string>();
  for(const {anim_time_update:code} of Object.values<any>(animation.animations)){
    for(const [,name] of (code??'').matchAll(/(?:q|query)\.bone_orientation_trs\('([^']+)'\)/g)){
      assert(lookup.has(name),name);
      for(let bone=lookup.get(name);bone;bone=lookup.get(bone.parent))needs.add(bone.name);
    }
  }
  assert(needs.size>0);
  geometries.push({description:{...geo.description,identifier:probeId},
    bones:geo.bones.filter(b=>needs.has(b.name)).map(({name,parent,pivot,rotation})=>({name,parent,pivot,rotation}))});
  d.geometry[probe]=probeId;
  d.queryable_geometry=probe;
  renderers[probeRenderer]={geometry:'Geometry.'+probe,textures:['Texture.'+alias],
    materials:[{'*':'Material.default'}],rebuild_animation_matrices:false};
  d.render_controllers.unshift(probeRenderer);
  const delta=patch['minecraft:geometry'][0];
  assert.equal(delta.description.identifier,geo.description.identifier);
  for(const b of delta.bones){
    if(lookup.has(b.name))Object.assign(lookup.get(b.name),b);
    else geo.bones.push(b);
  }
  Object.assign(renderers[renderer],render.render_controllers[renderer]);
  for(const [alias,id] of Object.entries(desc.animations)){
    assert(!(alias in d.animations));
    d.animations[alias]=id;
  }
  const scripts=desc.scripts;
  d.scripts.initialize.push(...scripts.initialize);
  d.scripts.pre_animation.push(...scripts.pre_animation.map(s=>s.replace('v.sp_enabled=1;','v.sp_enabled=v.aw_live;')));
  d.scripts.animate.push(...scripts.animate);
  d.scripts.should_update_bones_and_effects_offscreen=scripts.should_update_bones_and_effects_offscreen;
  files.set(animationFile,{format_version:'1.20.60',...animation});
  assert(d.scripts.pre_animation.some(s=>s.includes('v.sp_enabled=v.aw_live;')));
  assert.deepEqual(d.scripts.animate.slice(-scripts.animate.length),scripts.animate);
  const names=new Set(geo.bones.map(b=>b.name));
  assert.equal(names.size,geo.bones.length);
  for(const b of geo.bones)assert(!b.parent||names.has(b.parent),b.name);
  for(const clip of Object.values<any>(animation.animations)){
    for(const name of Object.keys(clip.bones??{}))assert(names.has(name),name);
  }
  return animationFile;
}
