import type { DeformableScene, Link, Point, Tet, Tile } from './deformable-geometry';
import { A, If, Loop, emit, axes, cross, dot, sub, normalize, vector, dispatch, rotate as rotateExpression } from './ragdoll/core/expression.mjs';
import { splitStatements } from './ragdoll/core/chunks.mjs';
import { minifier } from './ragdoll/core/minify.mjs';
import { executor } from './ragdoll/preview/evaluator.js';
import { testMath } from './ragdoll/core/program.mjs';
import { modelRotation, rotate } from './ragdoll/core/math.mjs';
import { isTerrainBlockSolid, previewGroundPosition } from './terrain';
import { activeFields, effectiveField, spatialField, sampleFields } from './fields';
import { sleepTerrainWatch, frameTerrainCache } from './deformable-cache';
import { specializeNodes } from './specialize';
import { expressionCompactor } from './expression-compact';
import { compileRigidScene } from './rigid';
import { selfCollisionProgram } from './self-collision';
import { pointCollisionProgram, surfaceCollisionProgram, attachedSurfaceProgram } from './surface-collision';
import { parameter, parameterProgram, hasParameter, impulseProgram, worldGravity } from './parameters';
import { fxPlan, previewFx } from './fx';
import type { SimulationSnapshot } from './history';

const xyz = axes as string[];
const n = (x:number|string) => typeof x==='string'?x:String(Math.round(x*1e10)/1e10);
const p = (i:number,a:string) => `v.dp${i}${a}`;
const velocity = (i:number,a:string) => `v.dv${i}${a}`;
const anchor = (i:number,a:string) => `v.da${i}${a}`;
const oldAnchor = (i:number,a:string) => `v.dl${i}${a}`;
const output = (i:number,a:string) => `v.do${i}${a}`;
const flat = (nodes:any):any[] => [nodes].flat(Infinity);
const length = (s:string) => `math.sqrt(${dot(s,s)})`;
const yawMap=(x:string,y:string,z:string)=>[`v.dcy*(${x})+v.dsy*(${z})`,y,`v.dsy*(${x})-v.dcy*(${z})`];
const solid = "q.relative_block_has_any_tag(t.blockx+0.5-q.position(0),t.blocky+0.5-q.position(1),t.blockz+0.5-q.position(2),'minecraft:is_axe_item_destructible','minecraft:is_hoe_item_destructible','minecraft:is_pickaxe_item_destructible','minecraft:is_shovel_item_destructible','not_feature_replaceable')";
const terrainProbe=(position:string[],radius:string)=>[
  xyz.map((a,k)=>A(`t.block${a}`,`math.floor(${position[k]}/v.dunits+v.dbase${a})`)),frameTerrainCache(solid),
  If(`!t.solid&&(${position[1]}-${radius}-0.0001)/v.dunits+v.dbasey<t.blocky`,[
    A('t.below',`math.floor((${position[1]}-${radius}-0.0001)/v.dunits+v.dbasey)`),
    A('t.blocky','t.below'),frameTerrainCache(solid)
  ])
];

// ClothPhysics euler()/R, Rz(-rz) Ry(ry) Rx(-rx). Query TRS is sampled before
// outputs; generated helpers are never queried, so the previous render cannot feed back.
function frame(bone:string, index:number, scene:DeformableScene, nativeOnly=false):any[] {
  const bodyIndex=nativeOnly?-1:scene.rigid?.rig.bodies.findIndex((b:any)=>b.bone===bone)??-1;
  if(bodyIndex>=0){
    const body=scene.rigid!.rig.bodies[bodyIndex],b=`v.render${bodyIndex}`;
    return [
      A(`v.dfs${index}`,'v.body_to_world*v.dunits'),
      A(`v.dfh${index}`,`v.pose${bodyIndex}hidden`),
      vector('t.dpivot',body.pivot.map((v:number,k:number)=>(v-body.modelCenter[k])*(k===2?-1:1)),'v.body_to_world'),
      rotateExpression('t.dpivot',`${b}q`,'t.dpivot'),
      xyz.map(a=>A(`v.dft${index}${a}`,`(v.o${a}-v.dbase${a}+${b}${a}+t.dpivot${a})*v.dunits`)),
      xyz.map((_,j)=>[
        vector('t.daxis',xyz.map((_,k)=>k===j?(j===2?-1:1):0)),
        rotateExpression('t.daxis',`${b}q`,'t.daxis'),
        xyz.map((a,k)=>A(`v.dfr${index}${k}${j}`,`t.daxis${a}`))
      ])
    ];
  }
  if(!nativeOnly&&scene.rigid){
    const geometry=new Map(scene.sourceGeometry.bones.map(b=>[b.name,b]));
    let parent=geometry.get(bone)?.parent;
    while(parent&&!scene.rigid.rig.bodies.some((b:any)=>b.bone===parent))parent=geometry.get(parent)?.parent;
    if(parent){
      // Cancel the native ancestor transform, retaining the child's authored
      // local animation; reapply it to the freshly simulated ancestor frame.
      const old=10000+index*2,live=old+1;
      return [
        frame(bone,index,scene,true),frame(parent,old,scene,true),frame(parent,live,scene),
        xyz.map(a=>A(`t.child${a}`,`v.dft${index}${a}-v.dft${old}${a}`)),
        xyz.map((a,j)=>A(`t.relative${a}`,`(${xyz.map((k,l)=>`t.child${k}*v.dfr${old}${l}${j}`).join('+')})/math.max(v.dfs${old},0.000001)`)),
        xyz.map((a,k)=>A(`v.dft${index}${a}`,`v.dft${live}${a}+(${xyz.map((b,j)=>`t.relative${b}*v.dfr${live}${k}${j}`).join('+')})*v.dfs${live}`)),
        [0,1,2].map(k=>[0,1,2].map(j=>A(`t.relative${k}${j}`,[0,1,2].map(l=>`v.dfr${old}${l}${k}*v.dfr${index}${l}${j}`).join('+')))),
        [0,1,2].map(k=>[0,1,2].map(j=>A(`v.dfr${index}${k}${j}`,[0,1,2].map(l=>`v.dfr${live}${k}${l}*t.relative${l}${j}`).join('+')))),
        A(`v.dfs${index}`,`v.dfs${index}*v.dfs${live}/math.max(v.dfs${old},0.000001)`),
        A(`v.dfh${index}`,`v.dfh${index}||v.dfh${live}`)
      ];
    }
  }
  const r=[
    ['t.cc*t.cb','t.cc*t.sb*t.sa-t.sc*t.ca','t.cc*t.sb*t.ca+t.sc*t.sa'],
    ['t.sc*t.cb','t.sc*t.sb*t.sa+t.cc*t.ca','t.sc*t.sb*t.ca-t.cc*t.sa'],
    ['-t.sb','t.cb*t.sa','t.cb*t.ca']
  ];
  return [
    A('t.bone',`q.bone_orientation_trs('${bone.toLowerCase()}')`),
    A(`v.dfs${index}`,'math.abs(t.bone.s.x)'),
    A(`v.dfh${index}`,'math.abs(t.bone.s.x)<0.000001||math.abs(t.bone.s.y)<0.000001||math.abs(t.bone.s.z)<0.000001'),
    xyz.map((a,k)=>A(`v.dft${index}${a}`,`v.dorigin${a}+(${yawMap('t.bone.t.x','t.bone.t.y','t.bone.t.z')[k]})`)),
    If(nativeOnly?'1':`!v.dframe${index}ready||v.dframe${index}cy!=v.dcy||v.dframe${index}sy!=v.dsy||`+
      xyz.map(a=>`v.dframe${index}${a}!=t.bone.r.${a}`).join('||'),[
      A('t.ca','math.cos(t.bone.r.x)'),A('t.sa','-math.sin(t.bone.r.x)'),
      A('t.cb','math.cos(t.bone.r.y)'),A('t.sb','math.sin(t.bone.r.y)'),
      A('t.cc','math.cos(t.bone.r.z)'),A('t.sc','-math.sin(t.bone.r.z)'),
      [0,1,2].map(j=>yawMap(r[0][j],r[1][j],r[2][j]).map((value,k)=>A(`v.dfr${index}${k}${j}`,value))),
      xyz.map(a=>A(`v.dframe${index}${a}`,`t.bone.r.${a}`)),
      A(`v.dframe${index}cy`,'v.dcy'),A(`v.dframe${index}sy`,'v.dsy'),A(`v.dframe${index}ready`,1)
    ])
  ];
}
const worldPoint=(index:number,point:number[],k:number)=>`v.dft${index}${xyz[k]}+(${point.map((q,j)=>`${n(q)}*v.dfr${index}${k}${j}`).join('+')})*v.dfs${index}`;

export function deformableProgram(scene:DeformableScene,handoff=false) {
  const {points,links,tets,tiles,owners,document}=scene;
  const weights=(owner:number)=>owners[owner].config.cloth.enabled?owners[owner].config.cloth.fieldWeights:owners[owner].config.softBody.fieldWeights;
  const fields=activeFields(document).filter(field=>owners.some((owner,i)=>effectiveField(field,document,weights(i),owner.config.interactions)));
  const plan=fields.some(f=>f.fx.weight)?fxPlan(document):undefined;
  const inherit=handoff&&document.world.motion.inherit;
  const groupNames=new Map(scene.bindings.map(b=>[b.uuid,b.name]));
  const fieldBones=fields.map(field=>field.parentGroupUuid?groupNames.get(field.parentGroupUuid):undefined);
  const bones=[...new Set([...points.map(p=>p.bone),...owners.map(o=>o.bone),...scene.colliders.map(c=>c.bone),...fieldBones.filter((b):b is string=>!!b)])];
  const boneIndex=new Map(bones.map((b,i)=>[b,i]));
  const control=(owner:number,key:'pin'|'goal'|'damping'|'active')=>parameter(document,owners[owner].config.groupUuid,key,1);
  const dynamicPins=owners.map(o=>hasParameter(document,o.config.groupUuid,'pin'));
  const fixed=(point:Point)=>!!point.passive||point.pin>=1&&!dynamicPins[point.owner];
  const dt=1/(20*document.world.substepsPerFrame), invMass=points.map((point,i)=>
    dynamicPins[point.owner]&&point.pin>0?`v.dmass${i}`:fixed(point)?0:1/point.mass);
  const hardPin=(point:Point)=>dynamicPins[point.owner]&&point.pin>0?`${n(point.pin)}*${control(point.owner,'pin')}>=1`:fixed(point)?'1':'0';
  const ownerOrder=scene.ownerOrder??owners.map((_,i)=>i);
  const weighted=(point:Point,read:(id:number)=>string)=>point.attachment!.ids
    .map((id,k)=>`(${read(id)})*${n(point.attachment!.weights[k])}`).join('+');
  const attachedAnchors=(owner:number,live=false)=>points.flatMap((point,i)=>
    point.owner===owner&&!point.passive&&point.attachment?xyz.map(a=>A(anchor(i,a),weighted(point,id=>
      live?`(${hardPin(points[id])})?${anchor(id,a)}:${p(id,a)}`:p(id,a)))):[]);
  const attachPins=(owner:number)=>points.flatMap((point,i)=>point.owner===owner&&!point.passive&&point.attachment
    ?[If(hardPin(point),xyz.map(a=>A(p(i,a),anchor(i,a))))]:[]);
  const stepTarget=(point:Point,i:number,a:string)=>point.attachment?anchor(i,a)
    :`math.lerp(${oldAnchor(i,a)},${anchor(i,a)},(v.dstep+1)/v.dsteps)`;
  const ownerScale=(owner:number)=>`v.dfs${boneIndex.get(owners[owner].bone)}`;
  const terrainPoints=points.flatMap((point,i)=>fixed(point)||owners[point.owner].config.cloth.enabled&&!owners[point.owner].config.cloth.collisions.enabled?[]:[i]);
  const terrainInput=(ids:number[])=>dispatch('t.terrainindex',ids,(i:number)=>[
    xyz.map(a=>A('t.terrainp'+a,p(i,a))),
    A('t.terrainradius',`${n(points[i].radius)}*${ownerScale(points[i].owner)}`),
    A('t.terrainmass',n(invMass[i]))
  ]);
  const watch=sleepTerrainWatch(terrainPoints.map(i=>({position:xyz.map(a=>p(i,a)),radius:`${n(points[i].radius)}*${ownerScale(points[i].owner)}`})),solid);
  const driven=(point:Point)=>!point.passive&&(point.pin>0||owners[point.owner].config.softBody.enabled&&owners[point.owner].config.softBody.useGoal);
  const translationAnchor=points.findIndex(point=>driven(point)&&!point.attachment);
  const translationControl=translationAnchor<0?'0':(()=>{
    const point=points[translationAnchor],s=owners[point.owner].config.softBody;
    return point.pin>0?`${n(point.pin)}*${control(point.owner,'pin')}>0`:
      `${n(Math.min(s.goalStrengthMax,Math.max(s.goalStrengthMin,s.goalStrengthDefault*point.goal))*s.goalStiffness)}*${control(point.owner,'goal')}>0`;
  })();
  // Constants depending only on frame parameters, never on a solver iterate.
  const constants:any[]=[];
  const sharedConstants=new Map<string,string>();
  const shared=(value:string)=>{
    if(!sharedConstants.has(value)){
      const name=`v.dconstant${sharedConstants.size}`;sharedConstants.set(value,name);constants.push(A(name,value));
    }
    return sharedConstants.get(value)!;
  };
  const uniformForces=new Map<string,ReturnType<typeof sampleFields>>();
  const fieldCapture=fields.map((field,i)=>{
    const parentBone=fieldBones[i],parent=parentBone===undefined?undefined:boneIndex.get(parentBone);
    const position=[-field.position[0],field.position[1],field.position[2]];
    const q=modelRotation([-field.rotation[0],-field.rotation[1],field.rotation[2]]);
    const axis=rotate(q,[0,1,0]),prefix=`v.dfield${i}`;
    const worldPosition=yawMap(n(position[0]),n(position[1]),n(position[2]));
    const worldAxis=yawMap(n(axis[0]),n(axis[1]),n(axis[2]));
    return [
      xyz.map((a,k)=>A(`${prefix}p${a}`,parent===undefined
        ?`v.dorigin${a}+(${worldPosition[k]})`
        :worldPoint(parent,position,k))),
      xyz.map((a,k)=>A(`${prefix}a${a}`,parent===undefined
        ?worldAxis[k]
        :axis.map((component:number,j:number)=>`${component}*v.dfr${parent}${k}${j}`).join('+')))
    ];
  });
  const fieldAcceleration=(point:Point,i:number)=>{
    const owner=owners[point.owner];
    const applicable=fields.filter(field=>effectiveField(field,document,weights(point.owner),owner.config.interactions));
    if(applicable.length&&applicable.every(field=>!spatialField(field,plan)&&!(field.fieldType==='drag'&&(field.quadraticDrag||field.fx.quadraticDrag)))){
      const key=`${point.owner}:${point.mass}`;
      if(!uniformForces.has(key)){
        const force=sampleFields(fields,'v.dfield',['0','0','0'],point.mass,weights(point.owner),'q.life_time',
          `v.duniform${uniformForces.size}`,'1',['0','0','0'],owner.config.interactions,document,plan);
        constants.push(force.nodes);uniformForces.set(key,{...force,nodes:[]});
      }
      return uniformForces.get(key)!;
    }
    return sampleFields(fields,'v.dfield',xyz.map(a=>p(i,a)),point.mass,weights(point.owner),'q.life_time','t.field','1',
      xyz.map(a=>`${velocity(i,a)}/v.dunits`),owner.config.interactions,document,plan);
  };
  const kick=(delta:string[],owner?:number)=>[
    A('v.dsleep',0),A('v.dquiet',0),
    points.map((point,i)=>fixed(point)||owner!==undefined&&point.owner!==owner?[]:
      If(`!(${hardPin(point)})`,xyz.map((a,k)=>A(velocity(i,a),`${velocity(i,a)}+(${delta[k]})*v.dunits`))))
  ];
  const capture=[
    parameterProgram(document),
    // Bounded frame counter remains exactly representable in float32.
    If('v.dcellstamp>=65535',Array.from({length:8},(_,i)=>A(`v.dcell${i}stamp`,0))),
    A('v.dcellstamp','math.mod(v.dcellstamp,65535)+1'),
    points.map((point,i)=>typeof invMass[i]==='string'?A(n(invMass[i]),`(${hardPin(point)})?0:${n(1/point.mass)}`):[]),
    A('v.dcy','math.cos(q.body_y_rotation)'),A('v.dsy','math.sin(q.body_y_rotation)'),
    A('v.dunits','1/math.max(q.model_scale,0.000001)'),
    A('v.dreset','!v.dready||q.delta_time>0.25||math.abs(v.dunits-v.dlastunits)>0.00001'),
    A('v.dlastunits','v.dunits'),
    xyz.map((a,k)=>[A(`t.raw${a}`,`q.position(${k})`),
      If(`math.abs(t.raw${a}-v.draw${a})>8||math.abs(t.raw${a}-v.dbase${a})>4096`,A('v.dreset',1))]),
    A('t.tick','math.floor(q.life_time*20+0.001)'),
    If('v.dreset||t.tick<v.dtick||t.tick-v.dtick>1',xyz.map(a=>A(`v.dprev${a}`,`t.raw${a}`)),
      If('t.tick!=v.dtick',xyz.map(a=>A(`v.dprev${a}`,`v.draw${a}`)))),
    xyz.map(a=>[A(`v.draw${a}`,`t.raw${a}`),A(`v.dnow${a}`,`math.lerp(v.dprev${a},v.draw${a},math.clamp(q.frame_alpha,0,1))`)]),
    A('v.dtick','t.tick'),
    If('v.dreset',xyz.map(a=>A(`v.dbase${a}`,`v.dnow${a}`))),
    xyz.map(a=>A(`v.dorigin${a}`,`(v.dnow${a}-v.dbase${a})*v.dunits`)),
    bones.map((bone,i)=>frame(bone,i,scene)),
    fieldCapture,
    // Only pins/goals need a live animation target. Free particles consume
    // their binding pose on reset; recapturing it during sleep wasted most of
    // the stationary cloth work. Scale changes must precede that reset gate.
    owners.map((_,i)=>[If(`math.abs(${ownerScale(i)}-v.dscale${i})>0.00001`,A('v.dreset',1)),A(`v.dscale${i}`,ownerScale(i))]),
    points.map((point,i)=>{
      if(point.passive)return [];
      const capture=xyz.map((a,k)=>A(anchor(i,a),worldPoint(boneIndex.get(point.bone)!,point.local,k)));
      return driven(point)?capture:If('v.dreset',capture);
    }),
    scene.colliders.map((c,i)=>{
      const f=boneIndex.get(c.bone)!, q=modelRotation(c.rotation);
      return [xyz.map((a,k)=>A(`v.dct${i}${a}`,worldPoint(f,c.center,k))),
        [0,1,2].map(j=>{
          const column=rotate(q,[0,1,2].map(k=>Number(j===k)));
          return [0,1,2].map(k=>A(`v.dcr${i}${k}${j}`,column.map((v:number,l:number)=>`${n(v)}*v.dfr${f}${k}${l}`).join('+')));
        }),
        xyz.map((a,k)=>A(`v.dch${i}${a}`,`${n(c.half[k])}*v.dfs${f}`)),
        xyz.map((a,k)=>[
          A(`v.dcb${i}${a}`,xyz.map((b,l)=>`math.abs(v.dcr${i}${k}${l})*v.dch${i}${b}`).join('+')),
          A(`v.dce${i}${a}`,[0,1,2].map(l=>`math.abs(v.dcr${i}${k}${l})`).join('+'))
        ])];
    }),
    owners.some(o=>o.config.impulse.some(Boolean)||o.config.fx.vx||o.config.fx.vy||o.config.fx.vz)
      ?A('t.dfirst','!v.dready'):[],
    If('v.dreset',[
      // Free particles start with the actor's velocity in model units/s.
      // A later scale change or teleport must never replay the launch speed.
      inherit?xyz.map(a=>A(`t.seed${a}`,`v.dready?0:(v.handoff_v${a}??0)*v.dunits`)):[],
      points.map((point,i)=>point.passive?[]:xyz.map(a=>[A(p(i,a),anchor(i,a)),A(`v.dq${i}${a}`,anchor(i,a)),A(oldAnchor(i,a),anchor(i,a)),
        A(velocity(i,a),inherit&&invMass[i]?(typeof invMass[i]==='string'?`(${hardPin(point)})?0:t.seed${a}`:`t.seed${a}`):0)])),
      A('v.dacc',0),A('v.dquiet',0),A('v.dsleep',0),A('v.dready',1)
    ]),
    inherit&&document.world.motion.captureSeconds?If('!v.dreset&&v.handoff_late',kick(xyz.map(a=>`v.handoff_v${a}`))):[],
    owners.map((o,i)=>impulseProgram(o.config,'t.dfirst',delta=>kick(delta,i))),
    ownerOrder.map(i=>attachedAnchors(i,true)),
    xyz.map(a=>A(`v.dcarry${a}`,translationAnchor<0?0:
      `v.dsleep&&(${translationControl})?${anchor(translationAnchor,a)}-${oldAnchor(translationAnchor,a)}:0`)),
    // Compare animated pin/goal targets and colliders, not the simulated positions.
    A('v.dchanged',0),
    points.map((point,i)=>driven(point)
      ?xyz.map(a=>A('v.dchanged',`math.max(v.dchanged,math.abs(${anchor(i,a)}-${oldAnchor(i,a)}-v.dcarry${a}))`)):[]),
    scene.colliders.map((c,i)=>[
      If(`v.dfh${boneIndex.get(c.bone)}!=v.dlasthidden${i}`,A('v.dchanged',1)),
      A(`v.dlasthidden${i}`,`v.dfh${boneIndex.get(c.bone)}`),
      [...xyz.flatMap(a=>[`t${i}${a}`,`h${i}${a}`]),...[0,1,2].flatMap(k=>[0,1,2].map(j=>`r${i}${k}${j}`))].map(k=>[
      A('v.dchanged',`math.max(v.dchanged,math.abs(v.dc${k}-v.dlastc${k}${k[0]==='t'?`-v.dcarry${k.slice(-1)}`:''}))`),A(`v.dlastc${k}`,`v.dc${k}`)])
    ]),
    // Awake particles already query terrain in the contact pass. Record its
    // first-iteration result there instead of running a duplicate full scan.
    // Sleeping grids still poll every watched cell before deciding to wake.
    // Field dependency signatures avoid re-sampling every sleeping particle.
    // Uniform fields ignore translation; spatial fields compare relative
    // translation. Time-varying fields are never treated as constant.
    fields.map((field,i)=>[
      field.fieldType==='turbulence'||field.fieldType==='wind'&&field.noiseAmount
        ?If('v.dsleep&&q.life_time!=v.dfieldtime',A('v.dchanged',1)):[],
      [...xyz.map(a=>'a'+a),...(spatialField(field,plan)?xyz.map(a=>'p'+a):[])].map(key=>[
        If(`v.dsleep&&math.abs(v.dfield${i}${key}-v.dlastfield${i}${key}${key[0]==='p'?`-v.dcarry${key[1]}`:''})>0.0000001`,A('v.dchanged',1)),
        A(`v.dlastfield${i}${key}`,`v.dfield${i}${key}`)
      ])
    ]),
    fields.some(field=>field.fieldType==='turbulence'||field.fieldType==='wind'&&field.noiseAmount)
      ?A('v.dfieldtime','q.life_time'):[],
    If('v.dsleep',[
      // A common translation over elapsed time is wearer motion: it must
      // excite cloth inertia/air drag. Only zero-time re-positioning can carry
      // a sleeping shape without integration.
      If('q.delta_time>0&&(v.dcarryx!=0||v.dcarryy!=0||v.dcarryz!=0)',A('v.dchanged',1)),
      // An injected velocity or particle displacement is an external impulse,
      // not an unchanged sleeping pose.
      points.map((point,i)=>point.passive?[]:If(xyz.map(a=>
        `${velocity(i,a)}*${velocity(i,a)}>0.00000000000001||(${p(i,a)}-v.dcachedp${i}${a})*(${p(i,a)}-v.dcachedp${i}${a})>0.00000000000001`).join('||'),A('v.dchanged',1))),
      If('v.dchanged>0.0000001',A('v.dchanged',1)),
      If('v.dwatchvalid',watch.check),
      If('math.abs(v.dcarryx)+math.abs(v.dcarryy)+math.abs(v.dcarryz)>0',[
        // A translated grid that touches world terrain must solve contacts.
        // Empty-space translation can keep its exact settled deformation.
        If('v.dwatchsolid',A('v.dchanged',1),[
          watch.build,If('v.dwatchsolid',A('v.dchanged',1))
        ])
      ])
    ]),
    If('v.dchanged>0.001',[A('v.dsleep',0),A('v.dquiet',0)]),
    If('v.dsleep',[
      If('math.abs(v.dcarryx)+math.abs(v.dcarryy)+math.abs(v.dcarryz)>0',
        points.map((point,i)=>point.passive?[]:xyz.map(a=>[
          A(p(i,a),`${p(i,a)}+v.dcarry${a}`),A(`v.dq${i}${a}`,`v.dq${i}${a}+v.dcarry${a}`),
          A(oldAnchor(i,a),`${oldAnchor(i,a)}+v.dcarry${a}`),A(`v.dcachedp${i}${a}`,p(i,a))
        ])))
    ],[xyz.map(a=>A(`v.dcarry${a}`,0)),A('v.dwatchvalid',0),A('v.dcachevalid',0)]),
    A('v.drenderdirty','!v.dsleep||!v.dcachevalid||v.dcy!=v.drendercy||v.dsy!=v.drendersy'),
    A('v.dacc',`${handoff?'v.dreset?0:':''}math.min(v.dacc+math.clamp(q.delta_time,0,0.1)*${n(document.world.timeScale)},${n(dt*6)})`),
    A('v.dsteps',`math.min(6,math.floor((v.dacc+0.00000001)/${n(dt)}))`),
    A('v.dacc',`v.dacc-v.dsteps*${n(dt)}`),A('v.dstep',0),
    owners.map((o,i)=>A(`v.dh${i}`,`${dt*(o.config.softBody.enabled?o.config.softBody.speed:1)}*(${control(i,'active')}>=0.5)`)),
    // Filled below while constructing kernels, and flattened after all shared
    // expressions have been registered.
    constants
  ];
  const integrate=points.map((point,i)=>{
    if(point.passive)return [];
    const owner=owners[point.owner],cloth=owner.config.cloth.enabled,c=owner.config.cloth,s=owner.config.softBody;
    const h=`v.dh${point.owner}`, gravity=document.world.useGravity?document.world.gravity:[0,0,0],weight=(cloth?c.fieldWeights:s.fieldWeights).gravity;
    const acceleration=gravity.map(g=>{
      if(!g||!owner.config.fx.gravity&&!document.world.fx.gravity)return n(g*weight);
      return shared(`${n(g)}*${parameter(document,owner.config.groupUuid,'gravity',weight)}${document.world.fx.gravity?'*'+worldGravity:''}`);
    });
    const drag=`${n((cloth?c.airDamping:s.aeroFactor)*point.damping)}*${control(point.owner,'damping')}`;
    const force=fieldAcceleration(point,i);
    const dragTotal=`(${drag})+${fields.length?force.drag:'0'}`;
    const uniform=!fields.length||force.nodes.length===0;
    const dragValue=uniform?shared(dragTotal):'t.drag';
    const decay=uniform?shared(`math.exp(-${dragValue}*${h})`):'t.decay';
    const forceDt=uniform?shared(`${dragValue}>0.000001?(1-${decay})/${dragValue}:${h}`):'t.force_dt';
    return [
      xyz.map(a=>A(`v.dq${i}${a}`,p(i,a))),
      If(hardPin(point),xyz.map(a=>[
        A(p(i,a),stepTarget(point,i,a)),
        A(velocity(i,a),dynamicPins[point.owner]?`(${anchor(i,a)}-${oldAnchor(i,a)})/math.max(v.dsteps*${h},0.000001)`:0)
      ]),If(`${h}>0`,[
        // Evaluate each field's shared geometry/noise once per point, not once
        // for each coordinate. Drag is exponential damping, so large valid
        // coefficients cannot reverse or explode particle speed.
        fields.length?force.nodes:[],
        uniform?[]:[A('t.drag',dragTotal),A('t.decay',`math.exp(-t.drag*${h})`),
          A('t.force_dt',`t.drag>0.000001?(1-t.decay)/t.drag:${h}`)],
        xyz.map((a,k)=>[
        A(velocity(i,a),`${velocity(i,a)}*${decay}+(${acceleration[k]}+${fields.length?force.acceleration[k]:'0'})*v.dunits*${forceDt}`),
        A(p(i,a),`${p(i,a)}+${velocity(i,a)}*${h}`)
      ])]))
    ];
  });
  const linkConstraint=(link:Link)=>{
    const {a,b,owner}=link, wa=invMass[a],wb=invMass[b];
    if(!wa&&!wb||!link.pull&&!link.push||a===b)return [];
    const rest=shared(`${n(link.length)}*${ownerScale(owner)}`);
    const alpha=(k:number)=>k?shared(`v.dh${owner}>0?1/(${n(k)}*100*v.dh${owner}*v.dh${owner}):0`):'0';
    const pull=alpha(link.pull),push=alpha(link.push);
    // Sum the same emitted operands; do not round the sum a second time.
    const mass=typeof wa==='number'&&typeof wb==='number'?String(Number(n(wa))+Number(n(wb))):`${n(wa)}+${n(wb)}`;
    return [
      xyz.map(k=>A(`t.d${k}`,`${p(b,k)}-${p(a,k)}`)),
      A('t.len',`math.max(${length('t.d')},0.000001)`),
      If(`${link.pull&&link.push?'1':link.pull?`t.len>${rest}`:`t.len<=${rest}`}&&(${mass})>0`,[
        A('t.correction',`(t.len-${rest})/(t.len*(${mass}+(${pull===push?pull:`t.len>${rest}?${pull}:${push}`})))`),
        xyz.map(k=>[wa?A(p(a,k),`${p(a,k)}+t.d${k}*t.correction*${n(wa)}`):[],
          wb?A(p(b,k),`${p(b,k)}-t.d${k}*t.correction*${n(wb)}`):[]])
      ])
    ];
  };
  // A stitch is a vector constraint P - sum(w_i Q_i) = 0. Unlike several
  // independent springs this leaves the target edge/face free to deform.
  const stitches=scene.stitches.map(({owner,point,targets,stiffness})=>{
    const terms=[{id:point,weight:1},...targets.map(({id,weight})=>({id,weight:-weight}))];
    const movable=terms.filter(t=>invMass[t.id]!==0);
    if(!movable.length)return [];
    const mass=movable.map(t=>`${n(invMass[t.id])}*${n(t.weight*t.weight)}`).join('+');
    const h=`v.dh${owner}`;
    const factor=shared(`${h}>0?1/(${mass}+1/(${n(stiffness*100)}*${h}*${h})):0`);
    return xyz.map(k=>[
      A('t.stitch',`(${terms.map(t=>`${p(t.id,k)}*(${n(t.weight)})`).join('+')})*${factor}`),
      movable.map(t=>A(p(t.id,k),`${p(t.id,k)}-t.stitch*${n(invMass[t.id])}*(${n(t.weight)})`))
    ]);
  });
  // Matthias Müller's Ten Minute Physics #10: oriented tet volume gradients.
  // This is the scalar Molang adaptation; the reference algorithm is not a cape feature.
  const volumeConstraint=(tet:Tet)=>{
    const stiffness=Math.min(1,owners[tet.owner].config.softBody.volumeStiffness*tet.ids.reduce((sum,i)=>sum+points[i].stiffness,0)/4);
    if(!stiffness||tet.ids.every(id=>invMass[id]===0))return [];
    const order=[[1,3,2],[0,2,3],[0,3,1],[0,1,2]],h=`v.dh${tet.owner}`;
    const rest=shared(`(${n(-tet.volume)})*math.pow(${ownerScale(tet.owner)},3)`);
    const compliance=stiffness===1?'0':shared(`${h}>0?${n((1-stiffness)/stiffness*Math.abs(tet.volume)*.01)}/(${h}*${h}):0`);
    return [
      order.map(([a,b,c],j)=>[
        xyz.map(k=>A(`t.a${k}`,`${p(tet.ids[b],k)}-${p(tet.ids[a],k)}`)),
        xyz.map(k=>A(`t.b${k}`,`${p(tet.ids[c],k)}-${p(tet.ids[a],k)}`)),
        cross(`t.g${j}`,'t.a','t.b'),xyz.map(k=>A(`t.g${j}${k}`,`t.g${j}${k}/6`))
      ]),
      A('t.weight',tet.ids.map((id,j)=>`(${dot(`t.g${j}`,`t.g${j}`)})*${n(invMass[id])}`).join('+')),
      xyz.map(k=>A(`t.d${k}`,`${p(tet.ids[3],k)}-${p(tet.ids[0],k)}`)),
      A('t.volume',dot('t.g3','t.d')),
      If(`t.weight>0.00000001&&${h}>0`,[
        // yawMap includes a Z reflection (determinant -1), so the oriented
        // rest volume changes sign at the model -> simulation boundary.
        A('t.correction',`-(t.volume-${rest})/(t.weight+${compliance})`),
        tet.ids.map((id,j)=>invMass[id]===0?[]:xyz.map(k=>A(p(id,k),`${p(id,k)}+t.g${j}${k}*t.correction*${n(invMass[id])}`)))
      ])
    ];
  };
  const goals=points.map((point,i)=>{
    if(fixed(point))return [];
    const s=owners[point.owner].config.softBody,goal=s.enabled&&s.useGoal?Math.min(s.goalStrengthMax,Math.max(s.goalStrengthMin,s.goalStrengthDefault*point.goal))*s.goalStiffness:0;
    if(!point.pin&&!goal)return [];
    const stiffness=point.pin>0?`${n(point.pin)}*${control(point.owner,'pin')}`:`${n(goal)}*${control(point.owner,'goal')}`;
    const factor=shared(`(${stiffness})>=1?1:1-math.exp(-(${stiffness})*v.dh${point.owner}*12)`);
    return xyz.map(a=>A(p(i,a),`${p(i,a)}+(${stepTarget(point,i,a)}-${p(i,a)})*${factor}`));
  });
  const contacts=owners.map((owner,ownerIndex)=>{
    const cloth=owner.config.cloth.enabled,c=owner.config.cloth;
    const ids=terrainPoints.filter(i=>points[i].owner===ownerIndex);
    if(!ids.length)return [];
    const radius='t.terrainradius';
    const interactions=owner.config.interactions;
    return [A('t.terrainindex',0),Loop(ids.length,[
      terrainInput(ids),If('t.terrainmass>0',[
      // Same block-tag approximation used by the supplied physics samples.
      // It approximates solid blocks as unit boxes; it does not query voxel shapes.
      terrainProbe(xyz.map(a=>'t.terrainp'+a),radius),
      If('v.diteration==0',dispatch('t.terrainindex',ids,(i:number)=>[
        If(`t.solid!=v.dterrain${i}`,A('v.dchanged',1)),A(`v.dterrain${i}`,'t.solid')
      ])),
      If('t.solid',[
        xyz.map(a=>A(`t.local${a}`,`t.terrainp${a}-(t.block${a}+0.5-v.dbase${a})*v.dunits`)),
        xyz.map(a=>A(`t.pen${a}`,`v.dunits*0.5+${radius}-math.abs(t.local${a})`)),
        If('t.penx>=0&&t.peny>=0&&t.penz>=0',[
          A('t.axis','t.penx<t.peny?(t.penx<t.penz?0:2):(t.peny<t.penz?1:2)'),
          dispatch('t.terrainindex',ids,(i:number)=>[
          xyz.map((a,k)=>[
            A(`v.dcontact${i}${a}`,`t.axis==${k}?(t.local${a}<0?-1:1):0`),
            A(p(i,a),`${p(i,a)}+v.dcontact${i}${a}*${interactions.maxCorrection?`math.min(t.pen${a},${interactions.maxCorrection}*${ownerScale(ownerIndex)})`:`t.pen${a}`}`)
          ]),
          A(`v.dfriction${i}`,Math.sqrt((cloth?c.collisions.friction:owner.config.softBody.friction)*document.world.virtualGround.friction)),
          A(`v.ddamping${i}`,0),A(`v.drestitution${i}`,document.world.virtualGround.bounciness),
          A(`v.dincoming${i}`,xyz.map(a=>`${velocity(i,a)}*v.dcontact${i}${a}`).join('+')),A(`v.dtouch${i}`,1)])
        ])
      ])
    ]),A('t.terrainindex','t.terrainindex+1')])];
  });
  const iterations=Math.max(...owners.map(o=>o.iterations));
  const attachedSurfaces=attachedSurfaceProgram(scene,boneIndex,invMass);
  const objects=pointCollisionProgram(scene,boneIndex,invMass,attachedSurfaces.map(s=>!!s));
  const surfaces=surfaceCollisionProgram(scene,boneIndex,invMass,attachedSurfaces);
  const solve=ownerOrder.map(i=>[attachedAnchors(i),attachPins(i),If(`v.diteration<${owners[i].iterations}&&v.dh${i}>0`,[
    links.filter(l=>l.owner===i).map(linkConstraint),stitches.filter((_,j)=>scene.stitches[j].owner===i),
    tets.filter(t=>t.owner===i).map(volumeConstraint),
    points.map((point,j)=>point.owner===i?goals[j]:[]),
    objects[i],
    contacts[i],
    attachedSurfaces[i]?[attachedSurfaces[i]!.nodes,attachedSurfaces[i]!.exclusive
      ?If(attachedSurfaces[i]!.fallback,surfaces[i]):surfaces[i]]:surfaces[i]
  ])]);
  const velocities=points.map((point,i)=>{
    if(fixed(point))return [];
    const h=`v.dh${point.owner}`,s=owners[point.owner].config.softBody,
      goalDamp=s.enabled&&s.useGoal?s.goalDamping*12*point.goal*point.damping:0;
    return If(`${h}>0&&${n(invMass[i])}>0`,[
      xyz.map(a=>A(velocity(i,a),`(${p(i,a)}-v.dq${i}${a})/${h}`)),
      goalDamp?xyz.map(a=>A(velocity(i,a),`math.lerp((${anchor(i,a)}-${oldAnchor(i,a)})/math.max(v.dsteps*${h},0.000001),${velocity(i,a)},math.exp(-${n(goalDamp)}*${control(point.owner,'damping')}*${h}))`)):[],
      If(`v.dtouch${i}`,[
        A('t.vn',xyz.map(a=>`${velocity(i,a)}*v.dcontact${i}${a}`).join('+')),
        A('t.bounce',`math.max(0,-v.dincoming${i})*v.drestitution${i}`),
        xyz.map(a=>A(velocity(i,a),`((${velocity(i,a)}-v.dcontact${i}${a}*t.vn)*math.exp(-v.dfriction${i}*${h})+v.dcontact${i}${a}*math.max(t.vn,t.bounce))*math.exp(-v.ddamping${i}*${h})`))
      ])
    ]);
  });
  const dampLinks=links.filter(l=>l.damping>0||l.compressionDamping>0).map(l=>{
    const a=l.a,b=l.b,wa=invMass[a],wb=invMass[b];if(!wa&&!wb||a===b)return [];
    const factor=(coefficient:number)=>shared(`1-math.exp(-${l.damping===l.compressionDamping?String(coefficient):n(coefficient)}*${control(l.owner,'damping')}*v.dh${l.owner})`);
    const pull=factor(l.damping),push=factor(l.compressionDamping);
    const amount=pull===push?pull:`t.norm>${shared(`${n(l.length)}*${ownerScale(l.owner)}`)}?${pull}:${push}`;
    return [
      xyz.map(k=>A(`t.d${k}`,`${p(b,k)}-${p(a,k)}`)),normalize('t.d'),
      A('t.speed',xyz.map(k=>`(${velocity(b,k)}-${velocity(a,k)})*t.d${k}`).join('+')),
      A('t.damp',`t.speed*(${amount})/math.max(${n(wa)}+${n(wb)},0.000001)`),
      xyz.map(k=>[wa?A(velocity(a,k),`${velocity(a,k)}+t.d${k}*t.damp*${n(wa)}`):[],
        wb?A(velocity(b,k),`${velocity(b,k)}-t.d${k}*t.damp*${n(wb)}`):[]])
    ];
  });
  const integrateStage=specializeNodes([points.map((point,i)=>point.passive?[]:A(`v.dtouch${i}`,0)),
    ownerOrder.map(owner=>[attachedAnchors(owner),points.map((point,i)=>point.owner===owner?integrate[i]:[])]),
    A('v.diteration',0)]);
  const solveStage=specializeNodes([solve,A('v.diteration','v.diteration+1')]);
  const endStage=specializeNodes([selfCollisionProgram(scene,boneIndex,invMass),
      ownerOrder.map(i=>[attachedAnchors(i),attachPins(i)]),velocities,dampLinks,
      A('t.motion',0),
      points.map((point,i)=>fixed(point)?[]:xyz.map(a=>A('t.motion',`math.max(t.motion,math.abs(${p(i,a)}-v.dq${i}${a}))`))),
      A('v.dquiet',`t.motion<0.00002&&v.dchanged<0.001?v.dquiet+${n(dt)}:0`),
      If('v.dquiet>0.5',[A('v.dsleep',1),points.map((point,i)=>point.passive?[]:xyz.map(a=>A(velocity(i,a),0)))])
  ]);
  const step=[
    If('!v.dsleep',[integrateStage,Loop(iterations,solveStage),endStage]),
    A('v.dstep','v.dstep+1')
  ];
  const renderPoint=(point:Point,i:number)=>{
    if(point.passive)return xyz.map(a=>A(`v.dr${i}${a}`,weighted(point,id=>`v.dr${id}${a}`)));
    return [
      // Ordinary hard pins use live bone targets, including high-FPS frames
      // without a substep. Deformable targets are read in dependency order.
      xyz.map(a=>A(`t.d${a}`,`((${hardPin(point)})?${anchor(i,a)}:${p(i,a)})-v.dorigin${a}`)),
      point.attachment?[]:If('!v.dfitall',A(`v.dpointdirty${i}`,
        ['v.dcy*t.dx+v.dsy*t.dz','t.dy','v.dsy*t.dx-v.dcy*t.dz'].map((value,k)=>
          `(${value})!=v.dr${i}${xyz[k]}+t.renderShift${xyz[k]}`).join('||'))),
      A(`v.dr${i}x`,'v.dcy*t.dx+v.dsy*t.dz'),A(`v.dr${i}y`,'t.dy'),A(`v.dr${i}z`,'v.dsy*t.dx-v.dcy*t.dz'),
      point.attachment?If(hardPin(point),xyz.map(a=>A(`v.dr${i}${a}`,weighted(point,id=>`v.dr${id}${a}`)))):[]
    ];
  };
  const cachedRenderPoint=(point:Point,i:number)=>!point.passive&&!point.attachment?renderPoint(point,i):[
    If('!v.dfitall',xyz.map(a=>A('t.previous'+a,`v.dr${i}${a}`))),
    renderPoint(point,i),
    If('!v.dfitall',A(`v.dpointdirty${i}`,xyz.map(a=>`v.dr${i}${a}!=t.previous${a}+t.renderShift${a}`).join('||')))
  ];
  const finish=[
    If('v.drenderdirty',[
    A('v.dfitall','v.dsteps>0||v.dreset||!v.dfitready||v.dcy!=v.drendercy||v.dsy!=v.drendersy'),
    If('!v.dfitall',[
      xyz.map(a=>A('t.renderDelta'+a,`v.drenderorigin${a}-v.dorigin${a}`)),
      A('t.renderShiftx','v.dcy*t.renderDeltax+v.dsy*t.renderDeltaz'),A('t.renderShifty','t.renderDeltay'),
      A('t.renderShiftz','v.dsy*t.renderDeltax-v.dcy*t.renderDeltaz')
    ]),
    // Convert world-space simulated points back into this actor's model frame.
    ownerOrder.map(owner=>[
      points.map((point,i)=>point.owner===owner&&!point.passive?cachedRenderPoint(point,i):[]),
      points.map((point,i)=>point.owner===owner&&point.passive?cachedRenderPoint(point,i):[])
    ]),
    // Between physics substeps, only tiles touched by a live pin or another
    // changed point need a new SVD. Translation is still updated for all tiles.
    tiles.map((tile,i)=>fitTile(tile,i,`v.dfitall||${tile.ids.map(id=>`v.dpointdirty${id}`).join('||')}`)),
    A('v.dfitready',1),
    ],[
      // Rigid translation changes only the output translation, not the SVD.
      xyz.map(a=>A(`t.d${a}`,`v.dcarry${a}-(v.dorigin${a}-v.drenderorigin${a})`)),
      If('math.abs(t.dx)+math.abs(t.dy)+math.abs(t.dz)>0',[
        A('t.shiftx','v.dcy*t.dx+v.dsy*t.dz'),A('t.shifty','t.dy'),A('t.shiftz','v.dsy*t.dx-v.dcy*t.dz'),
        // Debug picking and attachment consumers also read render points.
        // Translate their cached coordinates; do not recompute the fit.
        points.map((_,i)=>xyz.map(a=>A(`v.dr${i}${a}`,`v.dr${i}${a}+t.shift${a}`))),
        tiles.map((_,i)=>xyz.map(a=>A(output(i,'p'+a),`${output(i,'p'+a)}+t.shift${a}`)))
      ])
    ]),
    xyz.map(a=>A(`v.drenderorigin${a}`,`v.dorigin${a}`)),A('v.drendercy','v.dcy'),A('v.drendersy','v.dsy'),
    If('v.dsteps>0&&v.drenderdirty',points.map((point,i)=>driven(point)?xyz.map(a=>A(oldAnchor(i,a),anchor(i,a))):[])),
    If('v.dsleep&&!v.dcachevalid',[
      points.map((point,i)=>point.passive?[]:xyz.map(a=>A(`v.dcachedp${i}${a}`,p(i,a)))),A('v.dcachevalid',1)
    ]),
    If('v.dsleep&&!v.dwatchvalid',[xyz.map(a=>A(`v.dcarry${a}`,0)),watch.build])
  ];
  // If() eagerly flattens its body, so guard the completed constants only now.
  capture[capture.length-1]=If('!v.dsleep',constants);
  const captureStage=specializeNodes(capture),finishStage=specializeNodes(finish);
  const nodes=flat([captureStage,Loop(6,[If('v.dstep<v.dsteps',step)]),finishStage]);
  const written=new Set<string>();
  const visit=(nodes:any[])=>nodes.forEach(node=>{if(node.kind==='set'&&node.name.startsWith('v.'))written.add(node.name);else if(node.kind==='if'){visit(node.yes);visit(node.no);}else if(node.kind==='loop')visit(node.body);});
  visit(nodes);
  return {initialize:[...written].map(name=>A(name,0)),frameChunks:[nodes],bones,boneIndex,
    phases:{capture:captureStage,integrate:integrateStage,solve:solveStage,end:endStage,finish:finishStage,iterations}};
}

/** ClothPhysics cell(): closed-form 2×2 SVD, split rotation / scale / rotation.
 * Four corners determine one least-squares parallelogram; no JS-only deformation.
 */
function fitTile(tile:Tile,i:number,changed='1') {
  const [a,b,c,d]=tile.ids,v=(id:number,k:string)=>`v.dr${id}${k}`,out=(s:string)=>output(i,s);
  return [
    xyz.map(k=>A('t.m'+k,`(${v(a,k)}+${v(b,k)}+${v(c,k)}+${v(d,k)})*.25`)),
    If(changed,[
    xyz.map(k=>A('t.h'+k,`(${v(b,k)}-${v(a,k)}+${v(d,k)}-${v(c,k)})*${n(1/(2*tile.width))}`)),
    xyz.map(k=>A('t.i'+k,`(${v(a,k)}-${v(c,k)}+${v(b,k)}-${v(d,k)})*${n(1/(2*tile.height))}`)),
    A('t.la',`math.max(${length('t.h')},0.000001)`),xyz.map(k=>A('t.f'+k,`t.h${k}/t.la`)),
    A('t.lb',dot('t.i','t.f')),xyz.map(k=>A('t.i'+k,`t.i${k}-t.lb*t.f${k}`)),
    A('t.ld',`math.max(${length('t.i')},0.000001)`),xyz.map(k=>A('t.k'+k,`t.i${k}/t.ld`)),
    A('t.se','(t.la+t.ld)*.5'),A('t.sf','(t.la-t.ld)*.5'),A('t.sg','t.lb*.5'),
    A('t.sq','math.sqrt(t.se*t.se+t.sg*t.sg)'),A('t.sw','math.sqrt(t.sf*t.sf+t.sg*t.sg)'),
    A('t.a1','math.atan2(t.sg,t.sf)'),A('t.a2','math.atan2(-t.sg,t.se)'),
    A('t.ph','(t.a2+t.a1)*.5'),A('t.cp','math.cos(t.ph)'),A('t.sp','math.sin(t.ph)'),
    A('t.u0','t.cp*t.fx+t.sp*t.kx'),A('t.u1','t.cp*t.fy+t.sp*t.ky'),A('t.u2','t.cp*t.fz+t.sp*t.kz'),
    A('t.u3','t.cp*t.kz-t.sp*t.fz'),A('t.u4','t.fx*t.ky-t.fy*t.kx'),
    A(out('rx'),'-math.atan2(t.u3,t.u4)'),A(out('ry'),'math.asin(math.clamp(-t.u2,-1,1))'),A(out('rz'),'-math.atan2(t.u1,t.u0)'),
    A(out('sx'),'t.sq+t.sw'),A(out('sy'),'math.max(t.sq-t.sw,0.000001)'),A(out('iz'),'(t.a1-t.a2)*.5')
    ]),
    xyz.map((k,j)=>A(out('p'+k),`t.m${k}-${n(tile.pivot[j])}`))
  ];
}

export function compileDeformableScene(scene:DeformableScene,id:string,reservedNames:string[]=[],variablePrefix='',handoff=false) {
  const raw=deformableProgram(scene,handoff);
  const rigid=scene.rigid?compileRigidScene(scene.rigid,id+'_rigid',reservedNames,'',handoff):undefined;
  const initial=[...(rigid?.initialize??[]),...raw.initialize];
  const namespace=minifier({frequencyText:emit([initial,rigid?.frameChunks??[],raw.frameChunks]),reservedNames,variablePrefix});
  const compact=expressionCompactor();
  const source=(nodes:any[])=>namespace(emit(nodes,'molang',{expression:compact}));
  const split=(nodes:any[],suffix:string)=>splitStatements(nodes,source,{limit:63000,target:60000,prefix:`d_${suffix}`});
  // Compile each kernel once, then repeat ordered animation references. This is
  // the same carrier-animation technique as Simple-Ragdoll/core/compute.mjs.
  // Expanding the entire nested substep/iteration loop makes many identical
  // blocks with different guard names and needlessly slows Minecraft loading.
  const phases=raw.phases;
  const begin=split(phases.capture,'capture'),integrate=split([If('v.drun',phases.integrate)],'integrate');
  const solve=split([If('v.drun',phases.solve)],'solve'),end=split([If('v.drun',phases.end)],'end');
  const stepStart=[[A('v.drun','v.dstep<v.dsteps&&!v.dsleep')]];
  const stepEnd=[[If('v.dstep<v.dsteps',A('v.dstep','v.dstep+1'))]];
  const oneStep=[...stepStart,...integrate,...Array.from({length:phases.iterations},()=>solve).flat(),...end,...stepEnd];
  const deformChunks=[...begin,...Array.from({length:6},()=>oneStep).flat(),...split(phases.finish,'finish')];
  const guarded=new Map<any,any>();
  // Mixed scenes emit both solvers in this final namespace. Recheck rigid
  // carriers here because their first compilation may use shorter names.
  const rigidChunks=new Map<any,any[]>();
  const frameChunks=[...(rigid?.frameChunks??[]).flatMap((nodes:any[])=>{
    if(!rigidChunks.has(nodes))rigidChunks.set(nodes,split(nodes,'rigid'));
    return rigidChunks.get(nodes)!;
  }),...deformChunks.map(nodes=>{
    if(!rigid)return nodes;
    if(!guarded.has(nodes))guarded.set(nodes,[If('v.active',nodes)]);
    return guarded.get(nodes);
  })];
  // splitStatements may introduce persistent carriers; initialize those too.
  const initialized=new Set(initial.map((s:any)=>s.name)),visited=new Set<any>();
  const initializeCarriers=(nodes:any[])=>{
    if(visited.has(nodes))return;visited.add(nodes);
    for(const node of nodes){
      if(node.kind==='set'&&node.name.startsWith('v.')&&!initialized.has(node.name)){
        initial.push(A(node.name,0));initialized.add(node.name);
      }else if(node.kind==='if'){initializeCarriers(node.yes);initializeCarriers(node.no);}
      else if(node.kind==='loop')initializeCarriers(node.body);
    }
  };
  frameChunks.forEach(initializeCarriers);
  const initializeChunks=split(initial,'init');
  const computeAnimations:Record<string,any>={},computeOrder:string[]=[],dedup=new Map<string,string>(),texts=new Map<any,string>();
  for(const nodes of frameChunks){
    if(!texts.has(nodes))texts.set(nodes,source(nodes)+'return 0;');
    const text=texts.get(nodes)!;
    let name=dedup.get(text);
    if(!name){name=`animation.simple_physics.${id}.deform.${dedup.size}`;dedup.set(text,name);
      computeAnimations[name]={loop:true,animation_length:1,anim_time_update:text};}
    computeOrder.push(name);
  }
  const rigidChannels=rigid?.animation('js').bones??{};
  const channels=(encode:(s:string)=>string)=>({...Object.fromEntries(Object.entries(rigidChannels).map(([bone,c]:[string,any])=>[
    bone,Object.fromEntries(Object.entries(c).map(([channel,values]:[string,any])=>[channel,values.map((v:any)=>typeof v==='string'?encode(v):v)]))
  ])),...Object.fromEntries(scene.tiles.flatMap((tile,i)=>{
    const scale=`v.dfs${raw.boneIndex.get(scene.owners[tile.owner].bone)}`;
    const show=`1-v.dfh${raw.boneIndex.get(scene.owners[tile.owner].bone)}`;
    return [
      [tile.bones[0],{position:xyz.map(a=>encode(output(i,'p'+a))),rotation:xyz.map(a=>encode(output(i,'r'+a))),scale:[show,show,show].map(encode)}],
      [tile.bones[1],{scale:[output(i,'sx'),output(i,'sy'),scale].map(encode)}],
      [tile.bones[2],{rotation:[0,0,encode(output(i,'iz'))]}]
    ];
  }))});
  return {...raw,initialize:initializeChunks.flat(),frameChunks,source,names:namespace.roots,
    initializeSources:initializeChunks.map(source),preAnimationSources:[],frameSources:frameChunks.map(nodes=>texts.get(nodes)!),computeOrder,computeAnimations,
    animation:()=>({loop:true,...(rigid?{override_previous_animation:true}:{}),bones:channels(namespace)}),rawChannels:channels(s=>s)};
}

export function simulateDeformableScene(scene:DeformableScene,poses:Record<string,any>,program=compileDeformableScene(scene,'preview')) {
  const compile=executor({indexed:true}),byName=new Map(Object.entries(poses).map(([name,pose])=>[name.toLowerCase(),pose]));
  const ground=scene.document.world.virtualGround,position=previewGroundPosition(ground),groundOffset=position(1);
  const q={delta_time:0,life_time:0,frame_alpha:1,body_y_rotation:0,model_scale:1/16,
    health:20,max_health:20,is_alive:1,death_ticks:0,is_baby:0,
    position,
    bone_orientation_trs:(name:string)=>byName.get(name.toLowerCase()),
    relative_block_has_any_tag:(x:number,y:number,z:number,...tags:string[])=>Number(!tags.some(t=>t==='water'||t==='lava')&&isTerrainBlockSolid(ground,x,y,z,groundOffset,q.position(0),q.position(2)))};
  let seed=12345;
  const scope={v:{} as Record<string,any>,t:{},q,c:{},math:{...testMath,exp:Math.exp,
    random:(a:number,b:number)=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return a+(b-a)*seed/4294967296;}}};
  const initialize=compile(program.initialize),executors=new Map<any,any>();
  const steps=program.frameChunks.map((nodes:any)=>{
    if(!executors.has(nodes))executors.set(nodes,compile(nodes));
    return executors.get(nodes);
  });
  const channelPrograms=Object.entries(program.rawChannels).map(([bone,c]:[string,any])=>{
    const result:any={bone};
    for(const [channel,values] of Object.entries(c))result[channel]=(values as any[]).map((value:any)=>compile([A('v.dvalue',value)]));
    return result;
  });
  compile.prepare(scope);
  const fx=previewFx(scene.document,scope);
  const step=(dt:number)=>{q.delta_time=dt;q.life_time+=dt;fx.update();for(const run of steps){compile.resetTemps(scope);run(scope);}};
  initialize(scope);step(0);if(scene.rigid)step(0);
  return {scope,step,inputs:fx.inputs,
    snapshot:(compact=false):SimulationSnapshot=>compact
      ?{variables:{},slots:compile.checkpoint(scope),time:q.life_time,seed}
      :{variables:structuredClone({...scope.v}),time:q.life_time,seed},
    restore:(saved:SimulationSnapshot)=>{
      if(saved.slots)compile.restoreCheckpoint(scope,saved.slots);
      else for(const key of Object.keys(scope.v))scope.v[key]=structuredClone(saved.variables[key]);
      q.life_time=saved.time;q.delta_time=0;seed=saved.seed??12345;compile.resetTemps(scope);
    },
    setPoses:(poses:Record<string,any>)=>{byName.clear();for(const [name,pose]of Object.entries(poses))byName.set(name.toLowerCase(),pose);},
    transforms:()=>channelPrograms.map(c=>{
      const result:any={bone:c.bone,position:[0,0,0],rotation:[0,0,0],scale:[1,1,1]};
      for(const channel of ['position','rotation','scale'])if(c[channel])result[channel]=c[channel].map((run:any)=>{compile.resetTemps(scope);run(scope);return scope.v.dvalue;});
      return result;
    })};
}
