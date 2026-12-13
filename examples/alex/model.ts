import assert from 'node:assert/strict';
import fs from 'node:fs';
import {PNG} from 'pngjs';

export const folder='examples/alex';
export const alias='wardrobe_alex';
export const geometryId='geometry.simple_physics.wardrobe_alex';
const round=(n:number)=>+n.toFixed(6);
const mirror=([x,y,z])=>[-x,y,z].map(round);
const angles=([x,y,z])=>[-x,-y,z].map(round);
const name=(s:string)=>'aw_'+s;
const sides=['north','south','east','west','up','down'];

// Keep the original file intact. The editable Bedrock project is also the
// source of the geometry fed to the standard Simple Physics exporter.
export function character(){
  const bb=JSON.parse(fs.readFileSync(`${folder}/alex.bbmodel`,'utf8'));
  const groups=new Map<string,any>(),cubes=new Map<string,any>(bb.elements.map(c=>[c.uuid,c]));
  function index(g){
    assert(!groups.has(g.name));
    groups.set(g.name,g);
    for(const child of g.children)if(typeof child!=='string')index(child);
  }
  index(bb.outliner[0]);
  const group=(key:string)=>groups.get(key);
  const cube=(key:string,i=0)=>cubes.get(group(key).children.filter(v=>typeof v==='string')[i]);
  const images=bb.textures.map(t=>PNG.sync.read(Buffer.from(t.source.split(',')[1],'base64')));
  const atlas=new PNG({width:128,height:64});
  PNG.bitblt(images[0],atlas,0,0,64,64,0,0);
  // Composite the transparent face decals before export to avoid coplanar
  // depth tests. North faces read from the mirrored Bedrock X axis.
  const head=cube('head');
  const layers=[head,...[...groups].filter(([k])=>/^(whiteye|eye|mouth)/.test(k))
    .flatMap(([,g])=>g.children.filter(c=>typeof c==='string').map(c=>cubes.get(c)))];
  layers.sort((a,b)=>a.from[2]-b.from[2]);
  for(let y=0;y<64;y++)for(let x=0;x<64;x++){
    const px=4-(x+.5)/8,py=31.9-(y+.5)/8;
    let filled=false;
    for(const c of layers){
      const u=(c.to[0]-px)/(c.to[0]-c.from[0]),v=(c.to[1]-py)/(c.to[1]-c.from[1]);
      if(u<0||u>=1||v<0||v>=1)continue;
      const {uv:[l,t,r,b],texture}=c.faces.north,img=images[texture];
      const i=Math.floor((l+(r-l)*u)*img.width/64),j=Math.floor((t+(b-t)*v)*img.height/64);
      if(img.data[4*(j*img.width+i)+3]<128)continue;
      PNG.bitblt(img,atlas,i,j,1,1,x+64,y);filled=true;break;
    }
    assert(filled,`missing face pixel ${x},${y}`);
  }
  head.faces.north.uv=[64,0,128,64];
  group('head').children=group('head').children.filter(c=>c.name!=='face');

  // Repack both sides of the five strips in their original order. One sheet
  // avoids solving duplicate edge particles or drifting UVs at each joint.
  const pieces=['hair_back',...[0,1,2,3].map(i=>`hair_back_bend_${i}`)].map(k=>cube(k));
  const back=pieces[0];
  for(const [side,x] of [['north',0],['south',8]] as const){
    let y=48;
    for(const c of pieces){
      const [u,v,r,b]=c.faces[side].uv;
      assert.equal(r-u,8);
      PNG.bitblt(images[0],atlas,u,v,8,b-v,x,y);
      y+=b-v;
    }
    assert.equal(y,60);
    back.faces[side].uv=[x,48,x+8,y];
  }
  group('hair_back').children=[back.uuid];
  group('hair_back').origin=[0,24.9,3.83];
  back.from=[-4,12.9,3.79];back.to=[4,24.9,3.87];
  const panel=(c,z)=>{
    if(z!==undefined){c.from[2]=round(z-.035);c.to[2]=round(z+.035);}
    for(const side of sides.slice(2))c.faces[side].texture=null;
  };
  panel(back,undefined);
  const fringe=cube('hair_front_right',1);
  group('hair_front_right').children=group('hair_front_right').children.filter(c=>c!==fringe.uuid);
  group('hair_front_right').children.push({name:'fringe',origin:[1.5,34.4,-4.76],
    uuid:'b0a76ec3-7005-46aa-8a23-357450eb6c20',children:[fringe.uuid]});
  panel(fringe,-4.76);panel(cube('hair_front_left'),-4.46);

  // Isolate the head and two torso boxes so collision does not include the
  // fingers, belt or hair. These are real, visible source cubes.
  for(const [i,key] of ['head','upper','lower'].entries()){
    const g=group(key),box=cube(key);
    g.children=g.children.filter(c=>c!==box.uuid);
    g.children.unshift({name:key+'_box',origin:g.origin,
      uuid:`b0a76ec3-7005-46aa-8a23-357450eb6c3${i}`,children:[box.uuid]});
  }
  // The centre of the tunic contained several overlapping paper patches.
  // Retain one each for the top, bottom and front, bound to the soft volume.
  const mid=group('boob_connect_mid'),bridge=cube('boob_connect_left');
  cube('boob_connect_mid').from[2]=-4.75;cube('boob_connect_mid').to[2]=-3.7;
  bridge.from[0]=-.52;bridge.to[0]=.52;bridge.from[2]=bridge.to[2]=-4.76;
  mid.children=[...mid.children.slice(0,2),bridge.uuid];
  group('boob_connect').children=[mid];
  for(const side of ['left','right']){
    const leg=cube(`leg_${side}_0`),belt=cube(`waist_${side}_1`);
    leg.from[2]=-1.56;leg.to[2]=1.56;belt.from[2]=-1.407;belt.to[2]=1.407;
    group('arm_'+side).rotation=[0,0,side==='left'?90:-90];
  }
  const bindings:any[]=[],bones:any[]=[],used=new Set<string>();
  const visit=(g,parent?:string,path:string[]=[])=>{
    g.name=name(g.name);
    const names=[...path,g.name];
    bindings.push({uuid:g.uuid,name:g.name,path:JSON.stringify(names)});
    const bone:any={name:g.name,parent,pivot:mirror(g.origin)};
    if(g.rotation)bone.rotation=angles(g.rotation);
    bones.push(bone);
    for(const child of g.children){
      if(typeof child!=='string'){visit(child,g.name,names);continue;}
      assert(!used.has(child));used.add(child);
      const c=cubes.get(child);
      assert(!c.rotation&&!c.inflate);
      const uv={};
      for(const side of sides){
        const face=c.faces[side];
        if(face.texture==null)continue;
        assert.equal(face.texture,0);assert(!face.rotation);
        let [u,v,r,b]=face.uv;
        if(u===r||v===b){face.texture=null;continue;}
        if(side==='up'||side==='down')[u,v,r,b]=[r,b,u,v];
        uv[side]={uv:[u,v],uv_size:[r-u,b-v]};
      }
      const size=c.to.map((n,k)=>round(n-c.from[k]));
      assert(size.every(n=>n>=0)&&Object.keys(uv).length,g.name);
      (bone.cubes??=[]).push({origin:mirror([c.to[0],c.from[1],c.from[2]]),size,uv});
    }
  };
  visit(bb.outliner[0]);
  const geometry={description:{identifier:geometryId,texture_width:128,texture_height:64,
    visible_bounds_width:4,visible_bounds_height:4,visible_bounds_offset:[0,1,0]},bones};
  bb.elements=bb.elements.filter(c=>used.has(c.uuid));
  bb.meta={format_version:'4.10',model_format:'bedrock',box_uv:false};
  bb.name='Alex Wardrobe';bb.model_identifier=geometryId.slice('geometry.'.length);
  bb.visible_box=[4,4,1];bb.resolution={width:128,height:64};
  const texture=PNG.sync.write(atlas);
  bb.textures=[{...bb.textures[0],name:'wardrobe_alex.png',folder:'entity',
    source:'data:image/png;base64,'+texture.toString('base64')}];
  const animations:any={};
  bb.animations=bb.animations.filter(a=>['walk','run','sit','fist'].includes(a.name));
  assert.equal(bb.animations.length,4);
  for(const a of bb.animations){
    const clip:any={loop:true,animation_length:a.length,bones:{}};
    if(['walk','run'].includes(a.name)){
      const pace=a.name==='run'?'math.clamp(q.ground_speed*0.29,1.15,2.1)':'math.clamp(q.ground_speed*0.42,0.65,2.0)';
      clip.anim_time_update=`q.anim_time+q.delta_time*${pace}`;
    }
    for(const [id,b] of Object.entries<any>(a.animators)){
      if(!b.keyframes.length){delete a.animators[id];continue;}
      const original=b.name;
      b.name=name(original);
      assert(bindings.some(x=>x.uuid===id&&x.name===b.name),original);
      const channels=clip.bones[b.name]={};
      for(const channel of new Set(b.keyframes.map(k=>k.channel))){
        const frames=b.keyframes.filter(k=>k.channel===channel).sort((a,b)=>a.time-b.time);
        const entries=frames.map(k=>{
          assert.equal(k.data_points.length,1);
          const p=k.data_points[0];
          if(channel==='rotation'&&/^arm_(left|right)$/.test(original))p.z=+p.z-group(original).rotation[2];
          const values=['x','y','z'].map(key=>round(+p[key]));
          assert(values.every(Number.isFinite));
          return [String(round(k.time)),frames.length>1&&k.interpolation==='catmullrom'
            ?{post:values,lerp_mode:'catmullrom'}:values];
        });
        channels[channel]=entries.length===1?entries[0][1]:Object.fromEntries(entries);
      }
    }
    animations['animation.aw.'+a.name]=clip;
  }
  return {bb,geometry,texture,animations,bindings,atlas};
}
