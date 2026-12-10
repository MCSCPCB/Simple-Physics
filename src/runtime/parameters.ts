import type { ParameterTrack, PhysicsProjectDocument } from '../types/physics';
import { A, If } from './ragdoll/core/expression.mjs';
const name=(target:string,property:string)=>'v.sp_'+Array.from(target).map(c=>c.codePointAt(0)!.toString(16)).join('_')+'_'+property;
const effective=(document:PhysicsProjectDocument,t:ParameterTrack)=>{
  if(!t.enabled)return false;
  if(t.property==='field_strength')return document.virtualObjects.some(v=>v.id===t.target&&v.enabled&&v.kind==='force_field');
  const g=document.groups[t.target];if(!g)return false;
  return t.property==='animated'?g.rigidBody.enabled:t.property==='damping'?g.rigidBody.enabled||g.cloth.enabled||g.softBody.enabled:g.cloth.enabled||g.softBody.enabled;
};

/** Piecewise scalar curves; no runtime topology or expression evaluation. */
export function parameter(document:PhysicsProjectDocument,target:string,property:ParameterTrack['property'],fallback:number) {
  const index=document.tracks.findIndex(t=>effective(document,t)&&t.target===target&&t.property===property);
  return index<0?String(fallback):name(target,property);
}
export function hasParameter(document:PhysicsProjectDocument,target:string,property:ParameterTrack['property']) {
  return document.tracks.some(t=>effective(document,t)&&t.target===target&&t.property===property);
}
export function parameterProgram(document:PhysicsProjectDocument) {
  if(!document.tracks.some(t=>effective(document,t)))return [];
  return [
    If('!v.sp_clock_ready',[A('v.sp_clock_start','q.life_time'),A('v.sp_clock_ready',1)]),
    A('t.sp_time','math.max(0,q.life_time-v.sp_clock_start)'),
    document.tracks.map(track=>{
      if(!effective(document,track))return [];
      const frames=track.keyframes,end=frames[frames.length-1].time;
      const time=track.loop&&end>0?`math.mod(t.sp_time,${end})`:'t.sp_time';
      const discrete=track.property==='animated'||track.property==='active';
      let value=String(frames[frames.length-1].value);
      for(let k=frames.length-2;k>=0;k--){
        const a=frames[k],b=frames[k+1];
        const between=discrete?String(a.value):`math.lerp(${a.value},${b.value},math.clamp(((${time})-${a.time})/${b.time-a.time},0,1))`;
        value=`((${time})<${b.time}?${between}:${value})`;
      }
      const variable=name(track.target,track.property),previous=variable+'_prev';
      return [A(variable,value),
        If(`math.abs(${variable}-${previous})>0.000001`,[
          A('v.dsleep',0),A('v.dquiet',0),A('v.sleep',0),A('v.recovery_blocked',0),A('v.watch_valid',0),
          ...Object.values(document.groups).filter(g=>g.rigidBody.enabled).map((_,j)=>A(`v.body_sleep${j}`,0))
        ]),A(previous,variable)];
    })
  ];
}
