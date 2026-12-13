import {PNG} from 'pngjs';
import {GIFEncoder,quantize,applyPalette} from 'gifenc';
import {Vector3,Matrix4,Quaternion} from 'three';
import {modelRotation} from '../../src/runtime/ragdoll/core/math.mjs';
import {FACES} from '../../src/runtime/deformable-geometry';

// Orthographic CPU review of the actual exported cuboids and three-bone
// surface transforms. This is an offline check, not a game screenshot.
export function draw(geometry,channels,atlas,angle:number,icon=false){
  const w=icon?256:340,h=icon?256:460;
  const canvas=new PNG({width:w,height:h}),depth=new Float64Array(w*h).fill(-Infinity);
  const scale=icon?16:11.6,turn=angle*Math.PI/180;
  const front=new Vector3(Math.sin(turn),.135,-Math.cos(turn)).normalize();
  const right=new Vector3(Math.cos(turn),0,Math.sin(turn));
  const up=right.clone().cross(front);
  const light=new Vector3(-.35,.66,-.7).normalize();
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const t=y/h,s=!icon&&((x-w/2)/82)**2+((y-h*.913)/13)**2<1?22:0;
    canvas.data.set(icon?[33+t*37,72+t*62,82+t*50,255]:[220+t*18-s,229+t*12-s,232+t*9-s,255],(y*w+x)*4);
  }
  const byName=new Map(geometry.bones.map(b=>[b.name,b]));
  const cache=new Map<string,Matrix4>();
  const frame=(bone)=>{
    if(cache.has(bone.name))return cache.get(bone.name)!;
    const c=channels[bone.name]??{},p=new Vector3().fromArray(bone.pivot);
    const r=(bone.rotation??[0,0,0]).map((x,k)=>x+(c.rotation?.[k]??0));
    const result=bone.parent?frame(byName.get(bone.parent)).clone():new Matrix4();
    const size=Array.isArray(c.scale)?new Vector3().fromArray(c.scale):new Vector3().setScalar(c.scale??1);
    result.multiply(new Matrix4().compose(p.clone().add(new Vector3().fromArray(c.position??[0,0,0])),
      new Quaternion().fromArray(modelRotation(r)),size))
      .multiply(new Matrix4().makeTranslation(-p.x,-p.y,-p.z));
    cache.set(bone.name,result);
    return result;
  };
  for(const bone of geometry.bones)for(const cube of bone.cubes??[]){
    const transform=frame(bone);
    for(const [side,face] of Object.entries<any>(cube.uv)){
      const [a,b,c]=FACES[side].corners.map(corner=>
        new Vector3().fromArray(corner.map((v,k)=>cube.origin[k]+cube.size[k]*v)).applyMatrix4(transform));
      const du=b.clone().sub(a),dv=c.clone().sub(a),normal=du.clone().cross(dv).normalize();
      if(normal.dot(front)<=0)continue;
      const shade=.8+.2*Math.max(0,normal.dot(light))+.075*normal.y;
      const x0=w/2+right.dot(a)*scale,y0=h/2-(up.dot(a)-(icon?26.5:16.25))*scale;
      const ux=right.dot(du)*scale,vx=right.dot(dv)*scale,uy=-up.dot(du)*scale,vy=-up.dot(dv)*scale;
      const det=ux*vy-uy*vx;
      if(Math.abs(det)<.00001)continue;
      const z=front.dot(a),zu=front.dot(du),zv=front.dot(dv);
      const xmax=Math.min(w,x0+Math.max(0,ux)+Math.max(0,vx)+1),ymax=Math.min(h,y0+Math.max(0,uy)+Math.max(0,vy)+1);
      for(let y=Math.max(0,Math.floor(y0+Math.min(0,uy)+Math.min(0,vy)));y<ymax;y++)
        for(let x=Math.max(0,Math.floor(x0+Math.min(0,ux)+Math.min(0,vx)));x<xmax;x++){
          const dx=x+.5-x0,dy=y+.5-y0,u=(dx*vy-dy*vx)/det,v=(dy*ux-dx*uy)/det;
          if(u<0||v<0||u>=1||v>=1)continue;
          const index=y*w+x,d=z+zu*u+zv*v;
          if(depth[index]>=d)continue;
          const i=Math.floor(face.uv[0]+u*face.uv_size[0]),j=Math.floor(face.uv[1]+v*face.uv_size[1]);
          const from=4*(j*atlas.width+i);
          if(atlas.data[from+3]<128)continue;
          depth[index]=d;
          for(let k=0;k<3;k++)canvas.data[4*index+k]=Math.min(255,Math.round(atlas.data[from+k]*shade));
        }
    }
  }
  return canvas;
}

export function sheet(pairs){
  const result=new PNG({width:pairs.length*340,height:920});
  pairs.forEach((frames,x)=>frames.forEach((img,y)=>PNG.bitblt(img,result,0,0,340,460,340*x,460*y)));
  return PNG.sync.write(result);
}

export function recording(){
  const gif=GIFEncoder(),w=680,h=460;
  const data=new Uint8Array(w*h*4);
  return {
    add(left,right){
      for(let y=0;y<h;y++){
        const start=y*w*2;
        data.set(left.data.subarray(start,start+w*2),start*2);
        data.set(right.data.subarray(start,start+w*2),start*2+w*2);
        data.set([148,169,181,255],start*2+w*2);
      }
      const palette=quantize(data,160);
      gif.writeFrame(applyPalette(data,palette),w,h,{palette,delay:50,repeat:0});
    },
    bytes(){gif.finish();return gif.bytes();}
  };
}
