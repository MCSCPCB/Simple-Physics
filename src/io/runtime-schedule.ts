import { A, If, axes, copy, dot, emit } from '../runtime/ragdoll/core/expression.mjs';
import { isDeformable, type PhysicsScene } from '../runtime/scene';
import { displayTiles } from '../runtime/deformable-geometry';
import type { Geometry } from '../runtime/rigid';
import { fxPlan } from '../runtime/fx';
import type { PhysicsWorldConfig } from '../types/physics';

// Minified solver names have no second underscore. Keep the scheduler outside
// that namespace: restarting a solver must not reset the frame it just sampled.
const rt = 'v.sp_rt_';
const world = rt+'world', run = rt+'run', valid = rt+'valid', show = rt+'show';
const start = rt+'start', last = rt+'last', clock = rt+'clock', warm = rt+'warm';
const enabled = 'v.sp_enabled';
const xyz = axes as string[];

/** Sample while waiting for a handoff and, optionally, in a short confirmation
 * window. Two position samples smooth tick-stepped movement. */
function motion(names:Map<string,string>, settings:PhysicsWorldConfig['motion'],clientSize?:string) {
  const a=rt+'a', b=rt+'b', units=rt+'units', now='t.pos';
  const seed=xyz.map(k=>names.get('v.handoff_v'+k));
  const scale=names.get('v.handoff_units');
  const late=names.get('v.handoff_late'),armed=rt+'armed',candidate=rt+'candidate',base=rt+'base';
  const rejected='t.distance>8||t.distance>80*t.span';
  const measure=(previous:string)=>[
    A('t.span',`math.max(0.05,q.life_time-${previous}time)`),
    xyz.map(k=>A('t.move'+k,`${now}${k}-${previous}${k}`)),
    A('t.distance',`math.sqrt(${dot('t.move','t.move')})`),
    A('t.factor',`${rejected}?0:${settings.multiplier}/math.max(t.span,t.distance*${settings.multiplier}/${settings.maxSpeed})`)
  ];
  const sample=[
    xyz.map((k,i)=>A(now+k,`q.position(${i})`)),
    If(`!${rt}history`,[
      copy(a,now),copy(b,now),A(a+'time','q.life_time'),A(b+'time','q.life_time'),A(rt+'history',1)
    ]),
    If(start,[
      measure(b),
      xyz.flatMap((k,i)=>seed[i]?[A(seed[i],`t.move${k}*t.factor`)]:[]),
      late?[
        A(armed,'t.factor>0'),A(rt+'since','q.life_time'),copy(a,now),A(a+'time','q.life_time'),
        xyz.map((k,i)=>[A(base+k,seed[i]),A(candidate+k,0)])
      ]:[]
    ]),
    If(`q.life_time-${a}time>=0.049999`,[
      copy(b,a),A(b+'time',a+'time'),copy(a,now),A(a+'time','q.life_time')
    ])
  ];
  // Require two successive, aligned changes. Braking, a single position
  // correction, a teleport or a stale sample cannot trigger a second launch.
  const observe=late?[
    If(`q.life_time-${rt}since>${settings.captureSeconds}+0.000001`,A(armed,0),
      If(`q.life_time-${a}time>=0.049999`,[
        xyz.map((k,i)=>A(now+k,`q.position(${i})`)),measure(a),
        If(rejected,A(armed,0),[
          xyz.map(k=>[A('t.speed'+k,`t.move${k}*t.factor`),A('t.delta'+k,`t.speed${k}-${base}${k}`)]),
          A('t.power',dot('t.delta','t.delta')),
          A('t.alignment',dot('t.delta',candidate)),
          If(`t.power>=1&&(${dot('t.speed','t.delta')})>0.5`,[
            If(`t.alignment>0&&t.alignment*t.alignment>=0.64*t.power*(${dot(candidate,candidate)})`,[
              xyz.map((k,i)=>A(seed[i],`(t.delta${k}+${candidate}${k})*0.5`)),A(late,1),A(armed,0)
            ],copy(candidate,'t.delta'))
          ],xyz.map(k=>A(candidate+k,0)))
        ]),
        copy(a,now),A(a+'time','q.life_time')
      ]))
  ]:[];
  return [
    ...(late?[A(late,0)]:[]),
    If(`!${valid}`,[
      scale?If(start,A(scale,units),[
        A('t.model','q.model_scale'),A('t.model','t.model??0.0625'),A('t.size',clientSize??1),
        A(units,'(t.model>0?t.model:0.0625)*(t.size>0?t.size:1)')
      ]):[],
      seed.some(Boolean)?If(`!${rt}history||${start}||q.life_time-${a}time>=0.049999`,sample):[]
    ],late?If(armed,observe):[])
  ];
}

function prepare(scene:PhysicsScene,names:Map<string,string>) {
  const rigid=isDeformable(scene)?scene.rigid:scene.curveOnly?undefined:scene;
  const sample=names.has('v.handoff_units')||names.has('v.handoff_vx')
    ?motion(names,scene.document.world.motion,rigid?.rig.clientSize):[];
  const reset=[
    A(valid,0),A(rt+'history',0),
    ...['v.active','v.compute_ready','v.dready','v.ccframeReady','v.sp_clock_ready']
      .flatMap(key=>names.has(key)?[A(names.get(key),0)]:[])
  ];
  const body=emit([
    A(run,0),A(start,0),A(show,0),
    If(world,[
      If(`!(${rt}seen??0)||q.anim_time<${clock}||q.life_time<${last}||q.life_time-${last}>0.25`,[
        reset,A(rt+'seen',1),A(last,-1),A(warm,0)
      ]),
      A(clock,'q.anim_time'),
      If(`q.life_time!=${last}`,[
        A(last,'q.life_time'),
        If(`!${enabled}&&${valid}`,reset),
        // Do not sample bones until ordinary animation has supplied a pose.
        // A disabled but visible actor warms up too, so a short trigger later
        // can take over on the very first enabled frame.
        If(`${warm}<0.1`,A(warm,`math.min(0.1,${warm}+math.clamp(q.delta_time,0,0.05))`),[
          A(run,`${enabled}!=0`),A(start,`${run}&&!${valid}`)
        ]),
        sample
      ]),
      A(show,valid)
    ])
  ]);
  return body+'return math.min(q.anim_time+math.max(0,q.delta_time),0.5);';
}

/** Tile roots are in model space, not children of their animated source.
 * While offline, hide the whole simulated mesh and draw the original cubes
 * under their own bones. Never scale a queried source bone to hide its mesh. */
function display(scene:PhysicsScene) {
  if(!isDeformable(scene))return {geometry:scene.geometry};
  const taken=new Set(scene.geometry.bones.map(b=>b.name.toLowerCase()));
  let serial=0;
  const helper=()=>{
    let name:string;
    do { name=`sp_display_${serial++}`; } while(taken.has(name));
    taken.add(name);
    return name;
  };
  const mesh=helper(),roots=new Set(displayTiles(scene).map(t=>t.bones[0]));
  const bones:Geometry['bones']=[{name:mesh,pivot:[0,0,0]},
    ...scene.geometry.bones.map(b=>roots.has(b.name)?{...b,parent:mesh}:b)];
  const visibility:Record<string,{scale:string}>={[mesh]:{scale:show}};
  for(const b of scene.sourceGeometry.bones){
    if(!scene.hiddenBones.has(b.name)||!b.cubes?.length)continue;
    const name=helper();
    bones.push({name,parent:b.name,pivot:b.pivot??[0,0,0],cubes:b.cubes,
      ...(b.material!=null?{material:b.material}:{}),...(b.mirror!=null?{mirror:b.mirror}:{})});
    visibility[name]={scale:`!${show}`};
  }
  return {geometry:{...scene.geometry,bones},visibility:{loop:true,bones:visibility}};
}

function guardedOutput(animation:any) {
  // A zero-weight animation must not read an uninitialized solver channel.
  // Keep the weight guard too: a neutral override would erase the host pose.
  for(const channels of Object.values<any>(animation.bones)){
    for(const [key,values] of Object.entries<any>(channels)){
      const neutral=key==='scale'?1:0;
      channels[key]=values.map((v:number|string)=>v===neutral?v:`${show}?(${v}):${neutral}`);
    }
  }
  return animation;
}

// Match the slot of this instance. A second copy in the other hand must not
// keep the outgoing attachable alive during a swap.
function equippedItem(item:string) {
  const match=(slot:string)=>`q.is_item_name_any('slot.${slot}','${item}')`;
  const slots=[
    ['main_hand','weapon.mainhand'],['off_hand','weapon.offhand'],
    ['head','armor.head'],['torso','armor.chest']
  ].map(([context,slot])=>`c.item_slot=='${context}'&&${match(slot)}`);
  // Leggings and boots can both arrive with an empty item_slot.
  for(const slot of ['legs','feet'])
    slots.push(`(c.item_slot==''||c.item_slot=='${slot}')&&${match('armor.'+slot)}`);
  return `q.is_attached&&(${slots.join('||')})`;
}

/** Wrap the final, possibly re-namespaced program. Keep a separate alias for
 * every execution slot, even when many slots share the same carrier. */
export function runtimeSchedule(scene:PhysicsScene,program:any,id:string,prefix:string,item?:string) {
  const {geometry,visibility}=display(scene);
  const aliases:Record<string,string>={}, animations:Record<string,any>={};
  const animate:Array<string|Record<string,string>>=[];
  const call=(suffix:string,name:string,condition?:string)=>{
    const alias=prefix+suffix;
    aliases[alias]=name;
    animate.push(condition?{[alias]:condition}:alias);
  };
  const carrier=(suffix:string,source:string,condition?:string)=>{
    const name=`${id}.${suffix}`;
    animations[name]={loop:true,animation_length:1,anim_time_update:source};
    call(suffix,name,condition);
  };
  const guard=(condition:string,body:string)=>`(${condition})?{${body}};return 0;`;
  const initialize=[`${rt}seen=0;${valid}=0;${world}=0;${run}=0;${start}=0;${show}=0;`];
  const equipped=item?equippedItem(item):undefined;
  const pre_animation=[
    `${world}=${equipped?equipped+'&&':''}!q.is_in_ui&&!(v.is_paperdoll??0);${run}=0;${start}=0;${show}=0;`,
    `(${world})?{${enabled}=1;};`
  ];
  carrier('prepare',prepare(scene,program.names));
  // Whole initialization expressions can span many chunks. Execute them
  // exactly once per activation, with fresh temporaries for each chunk.
  program.initializeSources.forEach((s:string,i:number)=>carrier(`init_${i}`,guard(start,s),start));
  // Read authored variables outside the private minifier namespace, once per
  // accepted world frame, including when a sleeping solver has no substeps.
  let inputs='',batch=0;
  for(const [source,slot] of fxPlan(scene.document).inputs){
    const target=program.names.get(slot);
    if(!target)continue;
    if(inputs.length>60000){carrier(`inputs_${batch++}`,guard(run,inputs),run);inputs='';}
    inputs+=`${target}=${source};`;
  }
  if(inputs)carrier(`inputs_${batch}`,guard(run,inputs),run);
  program.preAnimationSources.forEach((s:string,i:number)=>carrier(`begin_${i}`,guard(run,s),run));
  for(const [name,definition] of Object.entries<any>(program.computeAnimations)){
    const text=definition.anim_time_update;
    if(!text.endsWith('return 0;'))throw new Error(`计算动画缺少结束语句：${name}`);
    animations[name]={...definition,anim_time_update:guard(run,text.slice(0,-'return 0;'.length))};
  }
  program.computeOrder.forEach((name:string,i:number)=>call(`compute_${i}`,name,run));
  const ready=['v.active','v.dready','v.ccframeReady'].map(k=>program.names.get(k)).filter(Boolean);
  carrier('finish',guard(run,`${valid}=${ready.join('&&')||1};${show}=${valid};${run}=0;${start}=0;`),run);
  const calls=animate.length, definitions=Object.keys(animations).length;
  if(visibility){
    animations[id+'.display']=visibility;
    call('display',id+'.display');
  }
  animations[id]=guardedOutput(program.animation());
  call('physics',id,show);
  const scripts={initialize,pre_animation,animate,should_update_bones_and_effects_offscreen:true};
  // Only the outer weight is evaluated on an outgoing item. Keep every
  // solver call in its original slot, including repeated carriers.
  const controllers:Record<string,unknown>={};
  if(equipped){
    const main=`controller.${id}.main`,alias=prefix+'main';
    aliases[alias]=main;
    controllers[main]={initial_state:'default',states:{default:{animations:animate}}};
    scripts.animate=[{[alias]:equipped}];
  }
  const maxExpression=Math.max(...[...initialize,...pre_animation,...Object.values(animations)
    .map(a=>a.anim_time_update??'')].map(s=>s.length));
  if(maxExpression>=64000)throw new Error(`计算表达式过长（${maxExpression} 字符），请减少物理细分或碰撞体。`);
  return {geometry,aliases,animations,controllers,scripts,calls,definitions,maxExpression};
}
