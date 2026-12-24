import {A,If,axes,quat,vector,rotate,multiply,axisRotation,normalize,dot,copy} from './ragdoll/core/expression.mjs';

/** Reuses ragdoll poseCapture/activate's TRS -> world-space conversion.
 * Prescribed bodies have zero inverse mass/inertia (Cutlass KINEMATIC), but
 * their measured linear/angular velocities still enter the contact equations.
 */
export function kinematicProgram(rig:any) {
  const xyz=axes as string[],qs=quat as string[],dt=1/rig.simulation.frequency;
  const wake=[A('v.sleep',0),A('v.recovery_blocked',0),A('v.watch_valid',0)];
  const frame:any[]=[A('v.kin_step',0)],step:any[]=[];
  rig.bodies.forEach((body:any,i:number)=>{
    if(!body.animated)return;
    const b=`v.b${i}`,target=`v.kin${i}`;
    const wakeSupported=rig.bodies.flatMap((other:any,j:number)=>other.kinematic?[]:
      [If(`v.touchkin${j}_${i}`,A(`v.body_sleep${j}`,0))]);
    const frameNodes=[
      A('t.bone',`q.bone_orientation_trs('${body.bone.toLowerCase()}')`),
      axisRotation('t.kqx','x','-t.bone.r.x'),axisRotation('t.kqy','y','t.bone.r.y'),axisRotation('t.kqz','z','-t.bone.r.z'),
      multiply('t.kq','t.kqy','t.kqx'),multiply('t.kq','t.kqz','t.kq'),
      vector('t.kcenter',body.modelCenter.map((v:number,k:number)=>`(${v-body.pivot[k]})*t.bone.s.${xyz[k]}`)),
      rotate('t.kcenter','t.kq','t.kcenter'),
      xyz.map(a=>A(`t.kcenter${a}`,`(t.kcenter${a}+t.bone.t.${a})*v.frame_to_world*${a==='z'?-1:1}`)),
      axisRotation('t.kyaw','y','-q.body_y_rotation'),rotate(target,'t.kyaw','t.kcenter'),
      xyz.map(a=>A(`${target}${a}`,`${target}${a}+v.anchor_r${a}-v.o${a}`)),
      A('t.kqx','-t.kqx'),A('t.kqy','-t.kqy'),multiply(`${target}q`,'t.kyaw','t.kq'),
      If(xyz.map(a=>`math.abs(${target}${a}-${b}${a})>0.00001`).join('||')+
        `||math.abs(${dot(`${target}q`,`${b}q`,qs)})<0.999999`,[wake,wakeSupported]),
      // A zero-delta seek places the collider at the chosen animation pose.
      If('q.delta_time<=0',[
        copy(b,target,[...xyz,...qs.map(a=>'q'+a)]),
        vector(`${b}v`,[0,0,0]),vector(`${b}w`,[0,0,0])
      ])
    ];
    const stepNodes=[
      // The live pose is alpha * dt ahead of the last complete tick. Reaching
      // it early alternates the velocity of a uniformly moving constraint.
      A('t.kfraction','1/math.max(1,v.steps-v.kin_step+v.alpha)'),
      xyz.map(a=>[
        A(`${b}v${a}`,`(${target}${a}-${b}${a})*t.kfraction/${dt}`),
        A(`${b}${a}`,`${b}${a}+${b}v${a}*${dt}`)
      ]),
      A('t.ksign',`(${dot(`${b}q`,`${target}q`,qs)})<0?-1:1`),
      qs.map(a=>A(`t.knew${a}`,`math.lerp(${b}q${a},${target}q${a}*t.ksign,t.kfraction)`)),normalize('t.knew',qs),
      xyz.map(a=>A(`t.kinverse${a}`,`-${b}q${a}`)),A('t.kinversew',`${b}qw`),
      multiply('t.kdelta','t.knew','t.kinverse'),
      A('t.ksine',`math.sqrt(${dot('t.kdelta','t.kdelta')})`),
      A('t.kangle',`2*math.atan2(t.ksine,math.max(0,t.kdeltaw))*0.017453292519943295/${dt}/math.max(t.ksine,0.000001)`),
      xyz.map(a=>A(`${b}w${a}`,`t.kdelta${a}*t.kangle`)),
      copy(`${b}q`,'t.knew',qs)
    ];
    frame.push(body.driven?If(body.driven,frameNodes):frameNodes);
    step.push(body.driven?If(body.driven,stepNodes):stepNodes);
  });
  if(!step.length)return {frame:[],step:[]};
  step.push(A('v.kin_step','v.kin_step+1'));
  return {frame,step};
}
