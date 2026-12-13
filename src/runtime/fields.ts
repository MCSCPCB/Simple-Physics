import type { FieldWeights, ForceFieldObject, PhysicsProjectDocument, GroupPhysicsData } from '../types/physics';
import { parameter, hasParameter } from './parameters';
import { fxPlan } from './fx';
import { A, If, axes, dot, axisRotation, multiply, rotate as rotateExpression, vector } from './ragdoll/core/expression.mjs';
import { modelRotation, rotate } from './ragdoll/core/math.mjs';
import type { Geometry } from './rigid';

const xyz=axes as string[];
export const effectiveField=(field:ForceFieldObject,document?:PhysicsProjectDocument,weights?:FieldWeights,interactions?:GroupPhysicsData['interactions'])=>
  (!weights||weights.all*weights[field.fieldType]!==0)&&
  (!interactions?.filterFields||interactions.fieldIds.includes(field.id))&&
  !!(field.strength||field.fieldType==='drag'&&(field.quadraticDrag||field.fx.quadraticDrag)||field.fieldType==='wind'&&(field.flow||field.fx.flow)||
    field.fieldType==='vortex'&&field.vortexInflow||document&&hasParameter(document,field.id,'field_strength'));
export const activeFields=(document:PhysicsProjectDocument)=>document.virtualObjects.filter(
  (v):v is ForceFieldObject=>v.kind==='force_field'&&v.enabled&&v.affectLocation&&effectiveField(v,document));

/** A uniform wind/plane force/linear drag has no positional dependency. */
export const spatialField=(field:ForceFieldObject,plan?:ReturnType<typeof fxPlan>)=>
  !!(field.side!=='both'||field.fx.weight&&(plan?.compiled.get(field.fx.weight)?.point??true)||
    field.falloffPower||field.useMaxDistance||field.falloffType==='cone'||field.useAxialDistance||
    field.fieldType==='wind'&&field.noiseAmount||field.fieldType==='force'&&field.shape!=='plane'||
    field.fieldType==='vortex'||field.fieldType==='turbulence');

/** Shared scalar field equations. Coordinates and distances are model units;
 * acceleration is m/s², point/line/plane force is N, and drag is s⁻¹.
 * Local +Y is the axis drawn by the viewport. Positive point force repels.
 */
export function sampleFields(
  fields:ForceFieldObject[], framePrefix:string, position:string[], mass:number,
  weights?:FieldWeights, time='q.life_time', out='t.field', coordinateScale='1',
  velocity:string[]=['0','0','0'], interactions?:GroupPhysicsData['interactions'],document?:PhysicsProjectDocument,
  plan?:ReturnType<typeof fxPlan>
) {
  const nodes:any[]=[...xyz.map(a=>A(`${out}a${a}`,0)),A(`${out}drag`,0)];
  fields.forEach((field,f)=>{
    const weight=weights?weights.all*weights[field.fieldType]:1;
    if(!effectiveField(field,document,weights,interactions))return;
    const strength=document?parameter(document,field.id,'field_strength',field.strength):String(field.strength);
    const frame=`${framePrefix}${f}`,d=`${out}d`,r=`${out}r`;
    const metric=field.shape==='plane'?`math.abs(${out}axial)`:
      field.shape==='line'||field.falloffType==='tube'?`${out}radius`:`${out}distance`;
    // A world-height mask needs none of the field-relative vectors. Emit only
    // the distances used by this shape, falloff and local expression.
    const mask=field.fx.weight&&document?(plan??fxPlan(document)).compiled.get(field.fx.weight)!.code:'';
    const falloff=field.falloffPower||field.useMaxDistance;
    const distance=falloff&&metric===out+'distance'||field.fieldType==='force'&&field.shape==='point'||mask.includes('t.distance');
    const radial=falloff&&metric===out+'radius'||field.falloffType==='cone'||field.fieldType==='vortex'||
      field.fieldType==='force'&&field.shape==='line'||mask.includes('t.radius');
    const axial=radial||falloff&&field.shape==='plane'||field.useAxialDistance||field.side!=='both'||mask.includes('t.axial');
    if(distance||axial||field.fieldType==='turbulence'||field.fieldType==='wind'&&field.noiseAmount)
      nodes.push(xyz.map((a,k)=>A(`${d}${a}`,`((${position[k]})-${frame}p${a})/(${coordinateScale})`)));
    if(distance)nodes.push(A(`${out}distance`,`math.sqrt(${dot(d,d)})`));
    if(axial)nodes.push(A(`${out}axial`,dot(d,`${frame}a`)));
    if(radial)nodes.push(
      xyz.map(a=>A(`${r}${a}`,`${d}${a}-${frame}a${a}*${out}axial`)),
      A(`${out}radius`,`math.sqrt(${dot(r,r)})`)
    );
    const minimum=field.useMinDistance?field.minDistance:0;
    let influence=field.falloffPower
      ?field.useMaxDistance
        ?`math.pow(math.clamp((${field.maxDistance}-(${metric}))/${Math.max(1e-6,field.maxDistance-minimum)},0,1),${field.falloffPower})`
        :`math.pow(math.max(1,(${metric})-${minimum}),-${field.falloffPower})`
      :'1';
    if(field.useMaxDistance)influence=`((${metric})>${field.maxDistance}?0:(${influence}))`;
    if(field.falloffType==='cone')influence=`(${out}axial>=0&&${out}radius<=${out}axial*${Math.tan(field.coneAngle*Math.PI/180)}?(${influence}):0)`;
    if(field.useAxialDistance)influence=`(math.abs(${out}axial)<=${field.axialDistance}?(${influence}):0)`;
    if(field.side!=='both')influence=`(${out}axial${field.side==='positive'?'>=':'<='}0?(${influence}):0)`;
    if(mask){
      const weight=mask.replace(/\bt\.(\w+)/g,(_,key:string)=>{
        const axis=xyz.indexOf(key);
        if(axis>=0)return framePrefix==='v.dfield'
          ?`(v.dbase${key}+(${position[axis]})/v.dunits)`
          :`(v.o${key}+(${position[axis]})/16)`;
        if(key.startsWith('v'))return `(${velocity[xyz.indexOf(key.slice(1))]})`;
        return out+key;
      });
      influence=`(${influence})*math.clamp(${weight},0,1)`;
    }
    nodes.push(A(`${out}influence`,`${weight}*(${influence})`));
    let acceleration:string[];
    if(field.fieldType==='drag'){
      const drag=document?parameter(document,field.id,'quadraticDrag',field.quadraticDrag):String(field.quadraticDrag);
      const quadratic=drag!=='0'?`+${drag}*math.sqrt(${velocity.map(v=>`(${v})*(${v})`).join('+')})`:'';
      nodes.push(A(`${out}drag`,`${out}drag+(math.max(0,${strength})${quadratic})*${out}influence`));
      return;
    }else if(field.fieldType==='wind'){
      // Coherent sinusoidal gusts use the same degree-based Molang operations
      // as ClothPhysics.wind(); seed/size are deterministic authoring controls.
      const gust=field.noiseAmount?`${field.noiseAmount}*math.sin((${d}x*12.9898+${d}y*78.233+${d}z*37.719+${field.seed})*17+(${time})*97)`:'0';
      // Flow is a velocity relaxation rate. Together with implicit drag this
      // approaches the requested air speed without reversing at large rates.
      const flow=field.fx.flow&&document?parameter(document,field.id,'flow',field.flow):field.flow;
      const multiplier=typeof flow==='string'?`(${flow}>0?${flow}:1)`:flow||1;
      nodes.push(A(`${out}strength`,`${strength}*(1+${gust})*${multiplier}*${out}influence`));
      if(flow)nodes.push(A(`${out}drag`,`${out}drag+${flow}*${out}influence`));
      acceleration=xyz.map(a=>`${frame}a${a}*${out}strength`);
    }else if(field.fieldType==='force'){
      const direction=field.shape==='plane'?xyz.map(a=>`${frame}a${a}`):
        field.shape==='line'?xyz.map(a=>`${r}${a}/math.max(${out}radius,0.000001)`):
        xyz.map(a=>`${d}${a}/math.max(${out}distance,0.000001)`);
      acceleration=direction.map(a=>`(${a})*(${strength})/${mass}*${out}influence`);
    }else if(field.fieldType==='vortex'){
      acceleration=xyz.map((a,k)=>`((${frame}a${xyz[(k+1)%3]}*${r}${xyz[(k+2)%3]}-${frame}a${xyz[(k+2)%3]}*${r}${xyz[(k+1)%3]})*(${strength})-${r}${a}*${field.vortexInflow})/math.max(${out}radius,0.000001)*${out}influence`);
    }else if(field.fieldType==='turbulence'){
      acceleration=xyz.map((a,k)=>`math.sin(((${d}x*${17.1+k*31.7}+${d}y*${41.3+k*13.9}+${d}z*${29.7+k*23.1})/${field.turbulenceSize}+${field.seed}*19.1)*11+(${time})*${31+k*17})*(${strength})*${out}influence`);
    }else return;
    nodes.push(xyz.map((a,k)=>A(`${out}a${a}`,`${out}a${a}+(${acceleration[k]})`)));
  });
  return {nodes,acceleration:xyz.map(a=>`${out}a${a}`),drag:`${out}drag`};
}

export function validateFields(document:PhysicsProjectDocument,names:Map<string,string>,errors:string[]) {
  const fields=document.virtualObjects.filter((v):v is ForceFieldObject=>v.enabled&&v.kind==='force_field');
  for(const group of Object.values(document.groups))if(group.interactions.filterFields)
    for(const id of group.interactions.fieldIds)if(!document.virtualObjects.some(v=>v.kind==='force_field'&&v.id===id))
      errors.push(`${names.get(group.groupUuid)}：所选力场不存在。`);
  if(fields.length>8)errors.push('同一模型最多支持 8 个持续力场。');
  for(const field of fields){
    if(!['wind','force','vortex','turbulence','drag'].includes(field.fieldType))errors.push(`${field.name}：磁力和谐振场尚未接通。`);
    if(field.parentGroupUuid&&!names.has(field.parentGroupUuid))errors.push(`${field.name}：父骨骼不存在。`);
    if(field.fieldType==='drag'&&field.strength<0&&!field.fx.field_strength)errors.push(`${field.name}：阻力强度不能为负。`);
  }
}

/** The rigid solver stores positions in blocks relative to v.o. Field samples
 * use the same model-unit scale as authoring and deformable samples. */
export function rigidFieldProgram(document:PhysicsProjectDocument,names:Map<string,string>,rig:any,geometry:Geometry) {
  const fields=activeFields(document);
  if(!fields.length)return {frame:[],step:[]};
  const plan=fields.some(f=>f.fx.weight)?fxPlan(document):undefined;
  const yaw=(x:string,y:string,z:string)=>[
    `math.cos(q.body_y_rotation)*(${x})+math.sin(q.body_y_rotation)*(${z})`,y,
    `math.sin(q.body_y_rotation)*(${x})-math.cos(q.body_y_rotation)*(${z})`
  ];
  const frames=fields.map((field,i)=>{
    const position=[-field.position[0],field.position[1],field.position[2]];
    const direction=rotate(modelRotation([-field.rotation[0],-field.rotation[1],field.rotation[2]]),[0,1,0]) as number[];
    const bone=names.get(field.parentGroupUuid);
    const body=rig.bodies.findIndex((b:any)=>b.bone===bone),prefix=`v.rfield${i}`;
    if(body>=0){
      const b=rig.bodies[body],offset=position.map((v,k)=>v+b.pivot[k]-b.modelCenter[k]);
      return [
        vector('t.fieldlocal',offset.map((v,k)=>v*(k===2?-1:1)),'v.body_units'),
        rotateExpression('t.fieldpoint',`v.b${body}q`,'t.fieldlocal'),
        xyz.map(a=>A(`${prefix}p${a}`,`v.b${body}${a}*16+t.fieldpoint${a}`)),
        vector('t.fieldaxis',direction.map((v,k)=>v*(k===2?-1:1))),
        rotateExpression(`${prefix}a`,`v.b${body}q`,'t.fieldaxis')
      ];
    }
    const pose=bone?[
      A('t.fieldbone',`q.bone_orientation_trs('${bone.toLowerCase()}')`),
      axisRotation('t.fieldqx','x','-t.fieldbone.r.x'),
      axisRotation('t.fieldqy','y','t.fieldbone.r.y'),
      axisRotation('t.fieldqz','z','-t.fieldbone.r.z'),
      multiply('t.fieldq','t.fieldqy','t.fieldqx'),multiply('t.fieldq','t.fieldqz','t.fieldq'),
      vector('t.fieldlocal',position.map((v,k)=>`${v}*t.fieldbone.s.${xyz[k]}`)),
      rotateExpression('t.fieldpoint','t.fieldq','t.fieldlocal'),
      xyz.map(a=>A(`t.fieldpoint${a}`,`t.fieldpoint${a}+t.fieldbone.t.${a}`)),
      vector('t.fieldlocal',direction),rotateExpression('t.fieldaxis','t.fieldq','t.fieldlocal')
    ]:[vector('t.fieldpoint',position),vector('t.fieldaxis',direction)];
    let ancestor=bone?geometry.bones.find(b=>b.name===bone)?.parent:undefined;
    while(ancestor&&!rig.bodies.some((b:any)=>b.bone===ancestor))ancestor=geometry.bones.find(b=>b.name===ancestor)?.parent;
    if(ancestor){
      const parentIndex=rig.bodies.findIndex((b:any)=>b.bone===ancestor),parent=rig.bodies[parentIndex];
      return [pose,
        A('t.fieldparent',`q.bone_orientation_trs('${ancestor.toLowerCase()}')`),
        axisRotation('t.fieldqx','x','-t.fieldparent.r.x'),axisRotation('t.fieldqy','y','t.fieldparent.r.y'),axisRotation('t.fieldqz','z','-t.fieldparent.r.z'),
        multiply('t.fieldq','t.fieldqy','t.fieldqx'),multiply('t.fieldq','t.fieldqz','t.fieldq'),
        xyz.map(a=>A(`t.fieldq${a}`,`-t.fieldq${a}`)),
        xyz.map(a=>A(`t.fieldpoint${a}`,`t.fieldpoint${a}-t.fieldparent.t.${a}`)),
        rotateExpression('t.fieldpoint','t.fieldq','t.fieldpoint'),rotateExpression('t.fieldaxis','t.fieldq','t.fieldaxis'),
        xyz.map((a,k)=>[
          A(`t.fieldpoint${a}`,`(t.fieldpoint${a}/math.max(0.000001,math.abs(t.fieldparent.s.x))+${parent.pivot[k]-parent.modelCenter[k]})*v.body_units*${k===2?-1:1}`),
          A(`t.fieldaxis${a}`,`t.fieldaxis${a}*${k===2?-1:1}`)
        ]),
        rotateExpression('t.fieldpoint',`v.b${parentIndex}q`,'t.fieldpoint'),
        xyz.map(a=>A(`${prefix}p${a}`,`v.b${parentIndex}${a}*16+t.fieldpoint${a}`)),
        rotateExpression(`${prefix}a`,`v.b${parentIndex}q`,'t.fieldaxis')
      ];
    }
    return [pose,
      xyz.map((a,k)=>A(`${prefix}p${a}`,`(v.anchor_r${a}-v.o${a})*16+(${yaw('t.fieldpointx','t.fieldpointy','t.fieldpointz')[k]})*v.frame_to_world*16`)),
      xyz.map((a,k)=>A(`${prefix}a${a}`,yaw('t.fieldaxisx','t.fieldaxisy','t.fieldaxisz')[k]))
    ];
  });
  const sleepTicks=Math.max(1,Math.round(rig.simulation.sleep.seconds*rig.simulation.frequency));
  const dt=1/rig.simulation.frequency;
  const step=rig.bodies.map((body:any,i:number)=>{
    if(body.kinematic)return [];
    const group=Object.values(document.groups).find(g=>names.get(g.groupUuid)===body.bone)!;
    const force=sampleFields(fields,'v.rfield',xyz.map(a=>`v.b${i}${a}*16`),body.mass,group.rigidBody.fieldWeights,
      'q.life_time','t.field','v.frame_to_world*16',xyz.map(a=>`v.b${i}v${a}`),group.interactions,document,plan);
    const nodes=[force.nodes,
      If(xyz.map((a,k)=>`math.abs(${force.acceleration[k]}-v.rlastforce${i}${a})>0.001`).join('||'),[
        A('v.sleep',0),A(`v.body_sleep${i}`,0),A('v.recovery_blocked',0),A('v.watch_valid',0)
      ]),
      xyz.map((a,k)=>A(`v.rlastforce${i}${a}`,force.acceleration[k])),
      A('t.field_decay',`math.pow(2.718281828459045,-${force.drag}*${dt})`),
      A('t.field_dt',`${force.drag}>0.000001?(1-t.field_decay)/${force.drag}:${dt}`),
      If(rig.simulation.sleep.individual?`v.body_sleep${i}<${sleepTicks}`:`v.sleep<${sleepTicks}`,xyz.map((a,k)=>A(`v.b${i}v${a}`,`v.b${i}v${a}*t.field_decay+${force.acceleration[k]}*t.field_dt`)))
    ];
    return body.driven?If(`!(${body.driven})`,nodes):nodes;
  });
  return {frame:[],step:[frames,step]};
}
