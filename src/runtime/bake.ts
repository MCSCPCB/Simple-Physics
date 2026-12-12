import type { Geometry } from './rigid';
export interface BoneSample {bone:string;position:number[];rotation:number[];scale:number[]}
export interface BakeSample {time:number;bones:BoneSample[]}
export interface BakeOptions {duration:number;fps:number;positionError:number;rotationError:number;scaleError:number;loop:boolean}
export interface BakedAnimation {
  diagnostics?:import('../types/physics').CurveChainDiagnostics[];
  geometry:Geometry;animation:any;samples:number;keyframes:number;
  /** Kept in memory so fragment exports can omit source animation and geometry. */
  sourceGeometry?:Geometry;
  /** Bones whose full TRS is physics-owned, including omitted identity curves.
   * Preview supplies this explicitly when samples also contain source animation. */
  physicsBones?:string[];
  /** Generated bone -> source cube/face material bindings (editor-only). */
  cubeSources?:Record<string,{bone:string;cube:number;faces:Record<string,string>}>;
}

/** Error is measured against linear interpolation at every sampled time.
 * Endpoints are always retained, so bounded simplification cannot move seams. */
export function simplifyCurve(times:number[],values:number[][],tolerance:number) {
  if(!times.length)return {};
  const keep=new Set([0,times.length-1]),stack=[[0,times.length-1]];
  while(stack.length){
    const [a,b]=stack.pop()!;let worst=tolerance,index=-1;
    for(let i=a+1;i<b;i++){
      const t=(times[i]-times[a])/(times[b]-times[a]);
      const error=Math.max(...values[i].map((v,k)=>Math.abs(v-(values[a][k]+(values[b][k]-values[a][k])*t))));
      if(error>worst){worst=error;index=i;}
    }
    if(index>=0){keep.add(index);stack.push([a,index],[index,b]);}
  }
  if(values.every(v=>v.every((x,k)=>Math.abs(x-values[0][k])<=tolerance)))return values[0].map(n=>Number(n.toFixed(7)));
  return Object.fromEntries([...keep].sort((a,b)=>a-b).map(i=>[Number(times[i].toFixed(6)).toString(),values[i].map(n=>Number(n.toFixed(7)))]));
}
export function bakeSamples(geometry:Geometry,samples:BakeSample[],options:BakeOptions):BakedAnimation {
  const times=samples.map(s=>s.time),names=new Set(samples.flatMap(s=>s.bones.map(b=>b.bone)));
  const maps=samples.map(s=>new Map(s.bones.map(b=>[b.bone,b])));
  const bones:Record<string,any>={};let keyframes=0;
  for(const name of names){
    const channels:Record<string,any>={};
    for(const channel of ['position','rotation','scale'] as const){
      const values=maps.map(m=>{
        const value=m.get(name)?.[channel];
        if(!value||value.some(n=>!Number.isFinite(n)))throw new Error(`无法烘焙 ${name}：变换缺失或数值无效。`);
        return value.slice();
      });
      if(channel==='rotation')for(let i=1;i<values.length;i++)for(let k=0;k<3;k++)
        values[i][k]-=360*Math.floor((values[i][k]-values[i-1][k]+180)/360);
      const tolerance=channel==='position'?options.positionError:channel==='rotation'?options.rotationError:options.scaleError;
      const curve=simplifyCurve(times,values,tolerance);
      const defaults=channel==='scale'?1:0;
      if(Array.isArray(curve)&&curve.every(n=>n===defaults))continue;
      channels[channel]=curve;keyframes+=Array.isArray(curve)?1:Object.keys(curve).length;
    }
    if(Object.keys(channels).length)bones[name]=channels;
  }
  return {geometry,physicsBones:[...names],animation:{loop:options.loop?true:'hold_on_last_frame',override_previous_animation:true,
    animation_length:Math.max(1/60,times[times.length-1]??0),bones},samples:samples.length,keyframes};
}
