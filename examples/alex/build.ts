// From the project root: node scripts/test.mjs examples/alex/build.ts
import fs from 'node:fs';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {PNG} from 'pngjs';
import {character,folder} from './model';
import {wardrobe,checkWardrobe} from './wardrobe';
import {configure,install} from './physics';
import {draw,sheet,recording} from './review';
import {fragmentRuntime} from '../../tests/fragment-runtime';
import {curveChainBindPoses} from '../../src/runtime/curve-chain';
import {expression} from '../../src/runtime/ragdoll/preview/evaluator.js';

function sample(values,t:number){
  if(Array.isArray(values))return values;
  const frames=Object.entries<any>(values).sort(([a],[b])=>+a-+b);
  const point=i=>{const v=frames[Math.max(0,Math.min(i,frames.length-1))][1];return v.post??v;};
  const i=frames.findIndex(([time])=>+time>t);
  if(i<=0)return point(i<0?frames.length-1:0);
  const u=(t-+frames[i-1][0])/(+frames[i][0]-+frames[i-1][0]);
  return point(i-1).map((b,k)=>{
    const a=point(i-2)[k],c=point(i)[k],d=point(i+1)[k];
    if(!frames[i-1][1].lerp_mode)return b+(c-b)*u;
    return b+.5*u*(c-a+u*(2*a-5*b+4*c-d+u*(3*(b-c)+d-a)));
  });
}

function pose(model,clip,t,head=[0,0,0]){
  const channels:any={};
  for(const [name,bone] of Object.entries<any>(clip?.bones??{})){
    channels[name]=Object.fromEntries(Object.entries(bone).map(([k,v])=>[k,sample(v,t%clip.animation_length)]));
  }
  channels.aw_head={rotation:head};
  const animated={...model.geometry,bones:model.geometry.bones.map(b=>{
    const c=channels[b.name];
    return c?{...b,rotation:(b.rotation??[0,0,0]).map((r,k)=>r+(c.rotation?.[k]??0))}:b;
  })};
  const poses=curveChainBindPoses(animated);
  const shift=channels.aw_main?.position??[0,0,0];
  for(const p of Object.values<any>(poses)){
    for(const [i,k] of ['x','y','z'].entries())p.t[k]+=shift[i];
  }
  return {channels,poses};
}

function exercise(model,pack,physics,fps:number){
  const dt=1/fps,capture=fps===60&&!process.env.AW_TEST_ONLY;
  const {scene,program}=physics;
  const poses=curveChainBindPoses(model.geometry);
  const {scope,frame}=fragmentRuntime(physics.files,poses,'v.aw_live');
  const {v,q}=scope;
  const get=(key:string)=>v[program.names.get('v.'+key).slice(2)];
  const world=[0,0,0];
  q.position=k=>world[k];q.is_in_water=0;q.ground_speed=0;
  v.aw_live=0;
  for(let i=0;i<9;i++)assert.equal(frame((i-10)*dt,dt).queries.length,0);
  const classic=frame(-dt,dt);
  assert.equal(classic.queries.length,0);
  v.aw_live=1;
  const shots=new Map([[52,19],[168,110],[202,152],[229,63],[343,127]]);
  const pairs:any[]=[];
  const animation=capture?recording():null;
  const values:any[]=[];
  const owners=scene.owners.map(o=>o.bone);
  const tips=owners.map((_,o)=>{
    const points=scene.points.flatMap((p,j)=>p.owner===o&&!p.passive&&p.pin<1?[j]:[]);
    return points.reduce((a,b)=>scene.points[a].rest[1]<scene.points[b].rest[1]?a:b);
  });
  const clock=Object.fromEntries(['run','walk'].map(k=>[k,expression(pack.clips['animation.aw.'+k].anim_time_update)]));
  let t=0,prev='';
  for(let step=0;step<=9*fps;step++){
    // Event times are expressed in 60 Hz ticks, independent of solver cadence.
    const i=step*60/fps;
    const motion=i<60?'':i<120?'walk':i<222?'run':'';
    const speed=motion==='run'?5.6:motion==='walk'?3.5:0;
    q.is_in_water=+(i>=292&&i<357);
    q.ground_speed=speed;
    q.anim_time=motion===prev?t:0;
    prev=motion;t=motion?clock[motion](scope):0;
    world[2]+=speed*dt;
    const look=(i>235&&i<289)?Math.sin((i-235)*Math.PI/27):0;
    const f=pose(model,pack.clips['animation.aw.'+motion],t,[12*look,42*look,0]);
    Object.assign(poses,f.poses);
    const result=frame(step*dt,dt);
    if(i===8){
      assert.equal(result.queries.length,program.bones.length);
      assert.equal(frame(step*dt,dt).queries.length,0);
      q.is_in_ui=1;assert.equal(frame(step*dt,dt).queries.length,0);q.is_in_ui=0;
    }
    if(i<10)continue;
    assert.equal(v.sp_rt_show,1);
    for(const bone of Object.values<any>(result.outputs))
      for(const value of Object.values(bone))assert([value].flat().every(Number.isFinite));
    const offsets=tips.map(tip=>{
      const delta=['x','y','z'].map((axis,k)=>get('dr'+tip+axis)-scene.points[tip].rest[k]);
      assert(delta.every(Number.isFinite));
      return delta;
    });
    values[step]=offsets;
    if(animation&&i>=30&&i<=420&&i%3===0){
      const angle=20+99*Math.sin(Math.PI*(i-30)/390);
      animation.add(draw(pack.geo,{...f.channels,...classic.outputs},model.atlas,angle),
        draw(pack.geo,{...f.channels,...result.outputs},model.atlas,angle));
    }
    if(fps===60&&shots.has(i)){
      const angle=shots.get(i)!;
      const original=draw(model.geometry,f.channels,model.atlas,angle);
      const off=draw(pack.geo,{...f.channels,...classic.outputs},model.atlas,angle);
      assert(off.data.equals(original.data),`disabled physics changed the model at ${i}`);
      pairs.push([off,
        draw(pack.geo,{...f.channels,...result.outputs},model.atlas,angle)]);
      console.log(i,offsets.map(d=>d.map(x=>+x.toFixed(2))));
    }
  }
  const at=tick=>Math.round(tick*fps/60);
  const trail=values[at(202)][0][2],water=values[at(343)][0][2],rest=Math.hypot(...values.at(-1)[0]);
  console.log(`${fps} FPS: rear hair trail ${trail.toFixed(2)}, in water ${water.toFixed(2)}, rest ${rest.toFixed(2)}`);
  assert(trail>4,'rear hair did not trail');
  assert(water>1,'water had no effect');
  assert(rest<1,'hair did not settle');
  for(const [i,name] of owners.entries()){
    const span=Math.max(...[0,1,2].map(k=>{
      const samples=values.slice(at(223),at(235)).map(row=>row[i][k]);
      return Math.max(...samples)-Math.min(...samples);
    }));
    console.log('braking',name,span.toFixed(3));
    assert(span>.01,name);
  }
  v.aw_live=0;
  const disabled=frame(9+dt,dt);
  assert.equal(disabled.queries.length,0);
  assert.deepEqual(disabled.outputs,classic.outputs);
  assert.equal(v.sp_rt_show,0);
  return animation?{image:sheet(pairs),gif:animation.bytes()}:null;
}

async function build(){
  const model=character(),pack=wardrobe(model);
  checkWardrobe(pack);
  const physics=configure(model);
  const animationPath=install(pack,physics);
  pack.files.set('pack_icon.png',PNG.sync.write(draw(model.geometry,{},model.atlas,18,true)));
  for(const fps of [30,120])exercise(model,pack,physics,fps);
  const comparison=exercise(model,pack,physics,60);
  if(!comparison)return;
  const zip=new JSZip();
  for(const [name,file] of pack.files){
    const body=typeof file==='string'||Buffer.isBuffer(file)?file:JSON.stringify(file);
    zip.file(name,body,{createFolders:false});
  }
  const bytes=await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE',compressionOptions:{level:8}});
  const check=await JSZip.loadAsync(bytes,{checkCRC32:true});
  assert.deepEqual(Object.keys(check.files).filter(k=>k.endsWith('manifest.json')),['manifest.json']);
  for(const path of Object.keys(check.files).filter(k=>k.endsWith('.json'))){
    const json=JSON.parse(await check.file(path)!.async('string'));
    if(path===animationPath){
      const raw=JSON.parse(new TextDecoder().decode(physics.files.get(path)));
      assert.deepEqual(json.animations,raw.animations);
    }
  }
  fs.writeFileSync(`${folder}/alex_wardrobe.bbmodel`,JSON.stringify(model.bb));
  fs.writeFileSync(`${folder}/comparison.png`,comparison.image);
  fs.writeFileSync(`${folder}/comparison.gif`,comparison.gif);
  fs.writeFileSync(`${folder}/Alex-Wardrobe.mcpack`,bytes);
  console.log(`Alex-Wardrobe.mcpack (${bytes.length} bytes), ${Object.keys(check.files).length} entries.`);
}
build().catch(error=>{console.error(error);process.exitCode=1;});
