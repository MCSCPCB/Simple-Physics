import {A,If,axes,quat,dot,vector,copy} from './expression.mjs';

export const sleepTicks=rig=>Math.max(1,Math.round(rig.simulation.sleep.seconds*rig.simulation.frequency));
export const sleeping=(rig,i)=>rig.bodies[i].kinematic?'1':`(${rig.bodies[i].driven?`${rig.bodies[i].driven}||`:''}v.body_sleep${i}>=${sleepTicks(rig)})`;
export const wakeBodies=rig=>rig.bodies.flatMap((body,i)=>body.kinematic?[]:[A(`v.body_sleep${i}`,0)]);
export const allSleeping=rig=>rig.bodies.flatMap((body,i)=>body.kinematic?[]:[`(${sleeping(rig,i)})`]).join('&&')||'1';
const islands=rig=>{
  const groups=rig.bodies.map((body,i)=>body.kinematic?[]:[i]);
  for(const j of rig.joints){
    if(rig.bodies[j.a].kinematic||rig.bodies[j.b].kinematic)continue;
    const a=groups.find(g=>g.includes(j.a)),b=groups.find(g=>g.includes(j.b));
    if(a!==b){a.push(...b);b.length=0;}
  }
  return groups.filter(g=>g.length>1);
};

export function sleepFrame(rig){
  return If('v.activated',rig.bodies.map((body,i)=>A(`v.body_sleep${i}`,body.sleepSettings?.start?sleepTicks(rig):0)));
}
export function sleepStep(rig){
  const moving=i=>`(${dot(`v.b${i}v`,`v.b${i}v`)})>0.00000001||(${dot(`v.b${i}w`,`v.b${i}w`)})>0.00000001`;
  const movingKinematic=rig.bodies.flatMap((body,i)=>body.kinematic||body.driven?[`(${body.driven??1})&&(${moving(i)})`]:[]).join('||')||'0';
  return [
    rig.bodies.map((body,i)=>body.kinematic?[]:If(
      `(${dot(`v.b${i}v`,`v.b${i}v`)})>0.00000001||(${dot(`v.b${i}w`,`v.b${i}w`)})>0.00000001`,
      If(sleeping(rig,i),A(`v.body_sleep${i}`,0))
    )),
    // A joint is one coupled island. Wake through the graph before preparing
    // solver masses; unrelated bodies retain their independent sleep states.
    rig.joints.map(j=>[
      rig.bodies[j.a].kinematic&&!rig.bodies[j.b].kinematic?If(moving(j.a),A(`v.body_sleep${j.b}`,0))
        :rig.bodies[j.b].kinematic&&!rig.bodies[j.a].kinematic?If(moving(j.b),A(`v.body_sleep${j.a}`,0)):[]
    ]),
    islands(rig).map(group=>If(
      '('+group.map(i=>`(${sleeping(rig,i)})`).join('||')+')&&('+group.map(i=>`!(${sleeping(rig,i)})`).join('||')+')',
      group.map(i=>A(`v.body_sleep${i}`,0))
    )),
    A('v.sleep',`(${allSleeping(rig)})&&!(${movingKinematic})?${sleepTicks(rig)}:0`)
  ];
}
export function sleepFinish(rig){
  const ticks=sleepTicks(rig),keys=[...axes,...quat.map(k=>'q'+k)],groups=islands(rig);
  // As in the original whole-rig sleep test, joints transmit support. Apply
  // that rule per connected island so a raised limb can rest on its supported
  // torso without borrowing support from an unrelated object.
  const supported=i=>{
    const group=groups.find(g=>g.includes(i))??[i];
    if(rig.joints.some(j=>group.includes(j.a)&&rig.bodies[j.b].kinematic||
      group.includes(j.b)&&rig.bodies[j.a].kinematic))return '1';
    return group.map(j=>`v.body_support${j}${rig.bodies[j].driven?`||(${rig.bodies[j].driven})`:''}`).join('||');
  };
  return [rig.bodies.map((body,i)=>{
    if(body.kinematic)return [];
    const b=`v.b${i}`,config=body.sleepSettings;
    const motion=axes.map(k=>`(${b}${k}-${b}prev${k})*(${b}${k}-${b}prev${k})`).join('+');
    const update=If(`v.body_sleep${i}<${ticks}`,[
      A(`v.body_sleep${i}`,config.enabled
        ?`!v.recovery_hold&&((${supported(i)})||v.gravity_pixels==0)&&(${dot(b+'v',b+'v')})<=${config.linear**2}&&(${motion})<=${(config.linear/rig.simulation.frequency)**2}&&(${dot(b+'w',b+'w')})<=${config.angular**2}?v.body_sleep${i}+1:0`:0)
    ]);
    return body.driven?If(body.driven,A(`v.body_sleep${i}`,ticks),update):update;
  }),groups.map(group=>[
    A('t.island_sleep',group.map(i=>`v.body_sleep${i}`).reduce((a,b)=>`math.min(${a},${b})`)),
    group.map(i=>A(`v.body_sleep${i}`,'t.island_sleep'))
  ]),rig.bodies.map((body,i)=>body.kinematic?[]:If(`${body.driven?`!(${body.driven})&&`:''}(${sleeping(rig,i)})`,[
    vector(`v.b${i}v`,[0,0,0]),vector(`v.b${i}w`,[0,0,0]),copy(`v.b${i}prev`,`v.b${i}`,keys)
  ])),A('v.sleep',`(${allSleeping(rig)})?${ticks}:0`)];
}
