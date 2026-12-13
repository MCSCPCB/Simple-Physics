import type { GroupPhysicsData, ParameterTrack, PhysicsProjectDocument } from '../types/physics';
import { A, If } from './ragdoll/core/expression.mjs';
import { fxPlan } from './fx';
const name=(target:string,property:string)=>'v.sp_'+Array.from(target).map(c=>c.codePointAt(0)!.toString(16)).join('_')+'_'+property;
const effective=(document:PhysicsProjectDocument,t:ParameterTrack)=>{
  if(!t.enabled)return false;
  if(t.property==='field_strength')return document.virtualObjects.some(v=>v.id===t.target&&v.enabled&&v.kind==='force_field');
  const g=document.groups[t.target];if(!g)return false;
  return t.property==='animated'?g.rigidBody.enabled:t.property==='damping'?g.rigidBody.enabled||g.cloth.enabled||g.softBody.enabled:g.cloth.enabled||g.softBody.enabled;
};

/** Piecewise scalar curves; no runtime topology or expression evaluation. */
type Property=ParameterTrack['property']|'gravity'|'flow'|'quadraticDrag';
export function parameter(document:PhysicsProjectDocument,target:string,property:Property,fallback:number) {
  return hasParameter(document,target,property)?name(target,property):String(fallback);
}
export function hasParameter(document:PhysicsProjectDocument,target:string,property:Property) {
  if(document.tracks.some(t=>effective(document,t)&&t.target===target&&t.property===property))return true;
  if(property==='field_strength'||property==='quadraticDrag'||property==='flow')
    return document.virtualObjects.some(v=>v.kind==='force_field'&&v.id===target&&!!v.fx[property]);
  return !!document.groups[target]?.fx[property];
}
export const worldGravity='v.fxgravity';
export function impulseProgram(group:GroupPhysicsData,ready:string,apply:(delta:string[])=>any[]) {
  const {fx,groupUuid:id}=group;
  if(!group.impulse.some(Boolean)&&!fx.vx&&!fx.vy&&!fx.vz)return [];
  const delta=(['vx','vy','vz'] as const).map((key,k)=>fx[key]?name(id,key):String(group.impulse[k]));
  if(!fx.impulse)return [If(ready,apply(delta))];
  const trigger=name(id,'impulse'),held=trigger+'_held';
  return [If(`${trigger}>=0.5&&!${held}`,apply(delta)),A(held,`${trigger}>=0.5`)];
}

function expressions(document:PhysicsProjectDocument,rigid:boolean) {
  const plan=fxPlan(document),assignments:any[]=[],watched=new Set<string>();
  const bind=(variable:string,source:string,min:number,max:number,watch=true)=>{
    if(!source)return;
    const {code}=plan.compiled.get(source)!;
    assignments.push(A(variable,`math.clamp(${code},${min},${max})`));
    if(watch)watched.add(variable);
  };
  if(document.world.useGravity)bind(worldGravity,document.world.fx.gravity,-10,10);
  for(const g of Object.values(document.groups)){
    if(rigid?!g.rigidBody.enabled:!g.cloth.enabled&&!g.softBody.enabled)continue;
    const slot=(key:string)=>name(g.groupUuid,key);
    bind(slot('gravity'),g.fx.gravity,-100,100);
    bind(slot('damping'),g.fx.damping,0,100);
    if(rigid)bind(slot('animated'),g.fx.animated,0,1);
    else for(const key of ['pin','goal','active'] as const)bind(slot(key),g.fx[key],0,1);
    bind(slot('impulse'),g.fx.impulse,0,1,false);
    for(const key of ['vx','vy','vz'] as const)bind(slot(key),g.fx[key],-100,100,false);
  }
  for(const field of document.virtualObjects){
    if(field.kind!=='force_field'||!field.enabled||!field.affectLocation)continue;
    const {fx,id,fieldType}=field;
    bind(name(id,'field_strength'),fx.field_strength,fieldType==='drag'?0:-100,100);
    if(fieldType==='drag')bind(name(id,'quadraticDrag'),fx.quadraticDrag,0,100);
    if(fieldType==='wind')bind(name(id,'flow'),fx.flow,0,100);
    if(fx.weight)for(const key of plan.compiled.get(fx.weight)!.dependencies)watched.add(key);
  }
  if(!watched.size)return assignments;
  const wake=rigid?[A('v.sleep',0),A('v.recovery_blocked',0),A('v.watch_valid',0),
    ...Object.values(document.groups).filter(g=>g.rigidBody.enabled).map((_,i)=>A(`v.body_sleep${i}`,0))]
    :[A('v.dsleep',0),A('v.dquiet',0)];
  const prev=rigid?'v.fxrigid':'v.fxsoft';
  return [assignments,A('t.fxchanged',0),[...watched].map((key,i)=>[
    If(`${key}!=${prev}${i}`,A('t.fxchanged',1)),A(prev+i,key)
  ]),If(`t.fxchanged&&${rigid?'v.active&&!v.activated':'v.dready'}`,wake)];
}
export function parameterProgram(document:PhysicsProjectDocument,rigid=false) {
  const fx=expressions(document,rigid);
  if(!document.tracks.some(t=>effective(document,t)))return fx;
  return [
    fx,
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
