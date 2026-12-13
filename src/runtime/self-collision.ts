import type {DeformableScene} from './deformable-geometry';
import {A,If,Loop,axes,choose,dispatch,dot} from './ragdoll/core/expression.mjs';

// Molang caps a single loop at 1024; preserve the requested budget by nesting
// full pages and emitting a remainder, rather than relying on engine clamping.
const boundedLoop=(count:number,body:any[])=>count<=1024?Loop(count,body):[
  Loop(Math.floor(count/1024),[Loop(1024,body)]),
  count%1024?Loop(count%1024,body):[]
];
/** The same inverse-mass weighted PBD distance projection as cloth links,
 * applied only to penetrating particle pairs. A persistent pair cursor bounds
 * work without generating O(n²) Molang. Each group is a separate collision set.
 */
export function selfCollisionProgram(scene:DeformableScene,boneIndex:Map<string,number>,inverseMass?:Array<string|number>) {
  const xyz=axes as string[];
  return scene.owners.flatMap((owner,ownerIndex)=>{
    const cloth=owner.config.cloth.enabled,c=owner.config.cloth.collisions,s=owner.config.softBody;
    if(!(cloth?c.enabled&&c.selfCollisions:s.useSelfCollision))return [];
    if(!cloth&&s.ballStiff===0)return [];
    const ids=scene.points.flatMap((p,i)=>p.owner===ownerIndex&&!p.passive?[i]:[]);
    if(ids.length<2)return [];
    const count=ids.length,budget=Math.min(count*(count-1)/2,cloth?c.selfBudget:s.selfCollisionBudget);
    const cursor=`v.dself${ownerIndex}`,scale=`v.dfs${boneIndex.get(owner.bone)}`;
    const radius=ids.map(i=>{
      const edges=scene.links.filter(l=>(l.a===i||l.b===i)&&l.length>0).map(l=>l.length);
      const spacing=edges.length?Math.min(...edges):1;
      return cloth?Math.min(c.selfDistanceMin*16,spacing*.45):Math.min(.49,s.ballSize)*spacing;
    });
    const mass=ids.map(i=>inverseMass?.[i]??(scene.points[i].pin>=1?0:1/scene.points[i].mass));
    if(mass.every(m=>m===0)||radius.every(r=>r===0)||budget===0)return [];
    // Sixteen-bit masks are exactly representable by Molang floats. Constant
    // zero blocks collapse in choose(); no per-pair constraint code is emitted.
    const blocks=Math.ceil(count/16),local=new Map(ids.map((id,i)=>[id,i]));
    const masks=Array.from({length:count},()=>Array(blocks).fill(0));
    const exclude=(first:number,second:number)=>{
      const a=local.get(first),b=local.get(second);if(a===undefined||b===undefined)return;
      masks[a][Math.floor(b/16)]|=1<<(b%16);masks[b][Math.floor(a/16)]|=1<<(a%16);
    };
    // Both copies of a stitched boundary represent the same material. Keep
    // normal springs and manual links under the user's exclusion setting.
    for(const link of scene.links)if(link.autoStitch||owner.config.interactions.excludeLinked)exclude(link.a,link.b);
    for(const stitch of scene.stitches)for(const target of stitch.targets)exclude(stitch.point,target.id);
    const excluded=masks.some(row=>row.some(Boolean))
      ?`math.mod(math.floor((${choose(`${cursor}a`,masks.map(row=>choose('math.floor('+cursor+'b/16)',row)))})/math.pow(2,math.mod(${cursor}b,16))),2)`
      :'0';
    const pick=(side:string,values:any[])=>choose(`${cursor}${side}`,values);
    const load=(side:string)=>[
      xyz.map(a=>[
        A(`t.self${side}${a}`,pick(side,ids.map(i=>`v.dp${i}${a}`))),
        A(`t.self${side}old${a}`,pick(side,ids.map(i=>`v.dq${i}${a}`))),
        A(`t.self${side}rest${a}`,pick(side,ids.map(i=>`v.da${i}${a}`)))
      ]),
      A(`t.self${side}mass`,pick(side,mass)),A(`t.self${side}radius`,`${pick(side,radius)}*${scale}`)
    ];
    return [If(`v.dh${ownerIndex}>0`,[If(`${cursor}b<=${cursor}a||${cursor}b>=${count}`,[A(`${cursor}a`,0),A(`${cursor}b`,1)]),
      A(`${cursor}checks`,0),
      boundedLoop(budget,[
        load('a'),load('b'),
        A('t.selfmass','t.selfamass+t.selfbmass'),
        xyz.map(a=>A(`t.selfd${a}`,`t.selfb${a}-t.selfa${a}`)),
        A('t.selfdistance',`math.sqrt(${dot('t.selfd','t.selfd')})`),
        A('t.selfradius','t.selfaradius+t.selfbradius'),
        If(`t.selfmass>0&&t.selfdistance<t.selfradius&&!(${excluded})`,[
          If('t.selfdistance<0.000001',[
            xyz.map(a=>A(`t.selfd${a}`,`t.selfbrest${a}-t.selfarest${a}`)),
            A('t.selfnorm',`math.sqrt(${dot('t.selfd','t.selfd')})`),
            If('t.selfnorm<0.000001',[A('t.selfdx',1),A('t.selfdy',0),A('t.selfdz',0),A('t.selfnorm',1)])
          ],A('t.selfnorm','t.selfdistance')),
          xyz.map(a=>A(`t.selfn${a}`,`t.selfd${a}/t.selfnorm`)),
          A('t.selfdepth',owner.config.interactions.maxCorrection
            ?`math.min((t.selfradius-t.selfdistance)*${cloth?1:s.ballStiff},${owner.config.interactions.maxCorrection}*${scale})`
            :`(t.selfradius-t.selfdistance)*${cloth?1:s.ballStiff}`),
          xyz.map(a=>A(`t.selfslide${a}`,`(t.selfb${a}-t.selfbold${a})-(t.selfa${a}-t.selfaold${a})`)),
          A('t.selfnormal',dot('t.selfslide','t.selfn')),
          xyz.map(a=>A(`t.selfslide${a}`,`t.selfslide${a}-t.selfn${a}*t.selfnormal`)),
          A('t.selfslide',`math.sqrt(${dot('t.selfslide','t.selfslide')})`),
          A('t.selffriction',`math.min(1,t.selfdepth*${cloth?c.selfFriction:s.ballDamp}/math.max(t.selfslide,0.000001))`),
          xyz.map(a=>A(`t.selfmove${a}`,`(t.selfn${a}*t.selfdepth-t.selfslide${a}*t.selffriction)/t.selfmass`)),
          dispatch(`${cursor}a`,ids,(i:number)=>xyz.map(a=>A(`v.dp${i}${a}`,`v.dp${i}${a}-t.selfmove${a}*t.selfamass`))),
          dispatch(`${cursor}b`,ids,(i:number)=>xyz.map(a=>A(`v.dp${i}${a}`,`v.dp${i}${a}+t.selfmove${a}*t.selfbmass`)))
        ]),
        A(`${cursor}checks`,`${cursor}checks+1`),
        A(`${cursor}b`,`${cursor}b+1`),
        If(`${cursor}b>=${count}`,[
          A(`${cursor}a`,`${cursor}a+1`),
          If(`${cursor}a>=${count-1}`,A(`${cursor}a`,0)),
          A(`${cursor}b`,`${cursor}a+1`)
        ])
      ])
    ])];
  });
}
