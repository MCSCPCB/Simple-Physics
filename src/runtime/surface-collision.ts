import type { DeformableScene, Tile } from './deformable-geometry';
import { A, If, Loop, axes, cross, dot, dispatch } from './ragdoll/core/expression.mjs';

const xyz=axes as string[], corners=[0,1,2,3];
const number=(v:number|string)=>typeof v==='string'?v:String(Math.round(v*1e10)/1e10);

export function interactsWithCollider(scene:DeformableScene,owner:number,index:number) {
  const config=scene.owners[owner].config,collider=scene.colliders[index],interactions=config.interactions;
  return !(config.cloth.enabled&&(!config.cloth.collisions.enabled||!config.cloth.collisions.objectCollisions))&&
    !interactions.excludeGroups.includes(collider.groupUuid??'')&&
    !interactions.excludeGroups.includes(collider.sourceGroupUuid??'')&&
    !(collider.groupUuid&&scene.document.groups[collider.groupUuid]?.interactions.excludeGroups.includes(config.groupUuid))&&
    interactions.collisionCollections.some(bit=>(collider.collections??[1]).includes(bit));
}

/** Shared kernels remove source multiplication, not runtime work. Keep a
 * separate bound on shape capture and on potential contact visits per pass. */
export function validateColliderBudget(scene:DeformableScene,errors:string[]) {
  if(scene.colliders.length>64)errors.push('柔体最多同时检测 64 个碰撞形状（包含继承的子骨骼与刚体）。请减少碰撞范围或使用盒体近似。');
  const pairs=scene.owners.reduce((total,_,owner)=>{
    const points=scene.points.filter(p=>p.owner===owner&&!p.passive).length;
    const tiles=scene.tiles.filter(t=>t.owner===owner&&t.ids.some(id=>!scene.points[id].passive)).length;
    return total+scene.colliders.reduce((n,c,i)=>n+(interactsWithCollider(scene,owner,i)
      ?points+(c.kind==='sphere'||c.kind==='capsule'?0:tiles):0),0);
  },0);
  if(pairs>8192)errors.push(`柔体接触预算超限（${pairs}/8192 对/轮）。请降低细分或通过碰撞筛选缩小范围。`);
}

/** Same point projection as before, dispatched through one scalar kernel per
 * flexible owner instead of emitting particle × collider copies of it. */
export function pointCollisionProgram(scene:DeformableScene,boneIndex:Map<string,number>,mass:Array<string|number>) {
  return scene.owners.map((owner,ownerIndex)=>{
    const points=scene.points.flatMap((p,i)=>p.owner===ownerIndex&&mass[i]!==0?[i]:[]);
    const boxes=scene.colliders.flatMap((_,i)=>interactsWithCollider(scene,ownerIndex,i)?[i]:[]);
    if(!points.length||!boxes.length)return [];
    const scale=`v.dfs${boneIndex.get(owner.bone)}`,limit=owner.config.interactions.maxCorrection;
    const loadPoint=dispatch('t.pcpoint',points,(id:number)=>[
      xyz.map(a=>[A(`t.pcp${a}`,`v.dp${id}${a}`),A(`t.pcv${a}`,`v.dv${id}${a}`)]),
      A('t.pcmass',number(mass[id])),A('t.pcradius',`${number(scene.points[id].radius)}*${scale}`),A('t.pchit',0)
    ]);
    const loadBox=dispatch('t.pcbox',boxes,(j:number)=>[
      A('t.pchidden',`v.dfh${boneIndex.get(scene.colliders[j].bone)}`),
      xyz.map(a=>[A(`t.pcd${a}`,`t.pcp${a}-v.dct${j}${a}`),A(`t.pcb${a}`,`v.dcb${j}${a}+v.dce${j}${a}*t.pcradius`)])
    ]);
    const loadShape=dispatch('t.pcbox',boxes,(j:number)=>[
      xyz.map(a=>A(`t.pch${a}`,`v.dch${j}${a}`)),
      [0,1,2].map(k=>[0,1,2].map(l=>A(`t.pcr${k}${l}`,`v.dcr${j}${k}${l}`))),
      A('t.pckind',scene.colliders[j].kind==='sphere'?1:scene.colliders[j].kind==='capsule'?2:0),
      A('t.pcfriction',scene.colliders[j].friction),A('t.pcdamping',scene.colliders[j].damping)
    ]);
    const save=dispatch('t.pcpoint',points,(id:number)=>[
      xyz.map(a=>[A(`v.dp${id}${a}`,`t.pcp${a}`),A(`v.dcontact${id}${a}`,`t.pcn${a}`)]),
      A(`v.dfriction${id}`,'t.pclastfriction'),A(`v.ddamping${id}`,'t.pclastdamping'),A(`v.drestitution${id}`,0),
      A(`v.dincoming${id}`,dot('t.pcv','t.pcn')),A(`v.dtouch${id}`,1)
    ]);
    return [
      A('t.pcpoint',0),Loop(points.length,[
        loadPoint,If('t.pcmass>0',[
          A('t.pcbox',0),Loop(boxes.length,[
            loadBox,
            If(`!t.pchidden&&${xyz.map(a=>`math.abs(t.pcd${a})<t.pcb${a}`).join('&&')}`,[
              loadShape,
              xyz.map((a,k)=>A(`t.pclocal${a}`,xyz.map((b,l)=>`t.pcd${b}*t.pcr${l}${k}`).join('+'))),
              If('t.pckind',[
                If('t.pckind==2',A('t.pclocaly','t.pclocaly-math.clamp(t.pclocaly,-math.max(0,t.pchy-t.pchx),math.max(0,t.pchy-t.pchx))')),
                A('t.pcdistance',`math.sqrt(${dot('t.pclocal','t.pclocal')})`),
                A('t.pcdepth','t.pchx+t.pcradius-t.pcdistance'),
                xyz.map((a,k)=>A(`t.pcnormal${a}`,`t.pcdistance>0.000001?t.pclocal${a}/t.pcdistance:${k===0?1:0}`))
              ],[
                xyz.map(a=>A(`t.pcpen${a}`,`t.pch${a}+t.pcradius-math.abs(t.pclocal${a})`)),
                A('t.pcaxis','t.pcpenx<t.pcpeny?(t.pcpenx<t.pcpenz?0:2):(t.pcpeny<t.pcpenz?1:2)'),
                xyz.map((a,k)=>A(`t.pcnormal${a}`,`t.pcaxis==${k}?(t.pclocal${a}<0?-1:1):0`)),
                A('t.pcdepth','t.pcaxis==0?t.pcpenx:t.pcaxis==1?t.pcpeny:t.pcpenz')
              ]),
              If('t.pcdepth>0',[
                limit?A('t.pcdepth',`math.min(t.pcdepth,${number(limit)}*${scale})`):[],
                xyz.map((a,k)=>[
                  A(`t.pcn${a}`,xyz.map((b,l)=>`t.pcnormal${b}*t.pcr${k}${l}`).join('+')),
                  A(`t.pcp${a}`,`t.pcp${a}+t.pcn${a}*t.pcdepth`)
                ]),
                A('t.pclastfriction','t.pcfriction'),A('t.pclastdamping','t.pcdamping'),A('t.pchit',1)
              ])
            ]),A('t.pcbox','t.pcbox+1')
          ]),If('t.pchit',save)
        ]),A('t.pcpoint','t.pcpoint+1')
      ])
    ];
  });
}

/** Surface/box SAT followed by position projection, using the *rendered*
 * parallelogram from fitTile (including its asymmetric seam overlap).
 *
 * Cutlass' box SAT supplies the separating-axis construction; cloth links
 * supply inverse-mass projection. The affine corner gradients below are a
 * new adaptation to our four-point SVD renderer, not a sampled point cloud.
 * All topology dispatch is scalar Molang; one narrow-phase kernel per owner.
 */
export function surfaceCollisionProgram(scene:DeformableScene,boneIndex:Map<string,number>,mass:Array<string|number>) {
  return scene.owners.map((owner,ownerIndex)=>{
    const tiles=scene.tiles.filter(tile=>tile.owner===ownerIndex&&tile.ids.some(id=>mass[id]!==0));
    const boxes=scene.colliders.flatMap((c,i)=>c.kind!=='sphere'&&c.kind!=='capsule'&&interactsWithCollider(scene,ownerIndex,i)?[i]:[]);
    if(!tiles.length||!boxes.length)return [];
    const scale=`v.dfs${boneIndex.get(owner.bone)}`,limit=owner.config.interactions.maxCorrection;
    const loadTile=dispatch('t.stile',tiles,(tile:Tile)=>[
      tile.ids.map((id:number,i:number)=>[
        xyz.map(a=>A(`t.sw${i}${a}`,`v.dp${id}${a}`)),A(`t.sm${i}`,number(mass[id]))
      ]),
      A('t.sradius',`${number(Math.max(...tile.ids.map((id:number)=>scene.points[id].radius),Math.abs(tile.cube.size[2])/2))}*${scale}`),
      A('t.sumin',number((tile.cube.origin[0]-tile.pivot[0])/tile.width)),
      A('t.sumax',number((tile.cube.origin[0]+tile.cube.size[0]-tile.pivot[0])/tile.width)),
      A('t.svmin',number((tile.cube.origin[1]-tile.pivot[1])/tile.height)),
      A('t.svmax',number((tile.cube.origin[1]+tile.cube.size[1]-tile.pivot[1])/tile.height))
    ]);
    const loadBox=dispatch('t.sbox',boxes,(j:number)=>[
      A('t.shidden',`v.dfh${boneIndex.get(scene.colliders[j].bone)}`),
      xyz.map(a=>[A(`t.sct${a}`,`v.dct${j}${a}`),A(`t.sbound${a}`,`v.dcb${j}${a}+v.dce${j}${a}*t.sradius`)])
    ]);
    const loadShape=dispatch('t.sbox',boxes,(j:number)=>[
      xyz.map(a=>A(`t.sh${a}`,`v.dch${j}${a}+t.sradius`)),
      [0,1,2].map(k=>[0,1,2].map(l=>A(`t.sr${k}${l}`,`v.dcr${j}${k}${l}`))),
      A('t.sfriction',scene.colliders[j].friction),A('t.sdamping',scene.colliders[j].damping)
    ]);
    const tileBounds=xyz.map(a=>[
      A(`t.sbu${a}`,`(t.sw1${a}-t.sw0${a}+t.sw3${a}-t.sw2${a})*.5`),
      A(`t.sbv${a}`,`(t.sw0${a}-t.sw2${a}+t.sw1${a}-t.sw3${a})*.5`),
      A(`t.sbc${a}`,`(t.sw0${a}+t.sw1${a}+t.sw2${a}+t.sw3${a})*.25+t.sbu${a}*(t.sumin+t.sumax)*.5+t.sbv${a}*(t.svmin+t.svmax)*.5`),
      A(`t.sbh${a}`,`math.abs(t.sbu${a})*(t.sumax-t.sumin)*.5+math.abs(t.sbv${a})*(t.svmax-t.svmin)*.5`)
    ]);
    const axisVectors=[
      ...xyz.map((_,i)=>xyz.map((_,j)=>Number(i===j))),
      xyz.map(a=>`t.sface${a}`),
      ...['t.shalfu','t.shalfv'].flatMap(edge=>xyz.map((_,j)=>xyz.map((a,i)=>i===j?0:
        i===(j+1)%3?`${edge}${xyz[(j+2)%3]}`:`-${edge}${xyz[(j+1)%3]}`)))
    ];
    const support=xyz.map(a=>`math.abs(t.sn${a})*t.sh${a}`).join('+');
    const pinnedSide=(sign:number)=>corners.map(i=>
      `(t.sm${i}>0||(${dot(`t.sl${i}`,'t.sn')})*${sign}>=t.ssupport-0.00001*${scale})`).join('&&');
    const candidate=(sign:number)=>[
      A('t.sdepth',`t.ssupport+t.sextent-(${dot('t.scenter','t.sn')})*${sign}`),
      If(`(!t.sfound||t.sdepth<t.sbest)&&${pinnedSide(sign)}`,[
        A('t.sfound',1),A('t.sbest','t.sdepth'),A('t.splane','t.ssupport'),
        xyz.map(a=>A(`t.snormal${a}`,`t.sn${a}*${sign}`))
      ])
    ];
    const projectCorner=[
      A('t.su','math.mod(t.scorner,2)?t.sumax:t.sumin'),A('t.sv','t.scorner<2?t.svmax:t.svmin'),
      A('t.sg0','.25-.5*t.su+.5*t.sv'),A('t.sg1','.25+.5*t.su+.5*t.sv'),
      A('t.sg2','.25-.5*t.su-.5*t.sv'),A('t.sg3','.25+.5*t.su-.5*t.sv'),
      A('t.sgap',`t.splane+0.00001*${scale}-(${corners.map(i=>`t.sg${i}*(${dot(`t.sl${i}`,'t.snormal')})`).join('+')})`),
      A('t.sweight',corners.map(i=>`t.sm${i}*t.sg${i}*t.sg${i}`).join('+')),
      If('t.sgap>0&&t.sweight>0.000000001',[
        A('t.slambda','t.sgap/t.sweight'),
        // maxCorrection limits each particle displacement, including negative
        // fit weights, rather than only limiting the constraint's scalar gap.
        limit?A('t.slambda',`math.min(t.slambda,${number(limit)}*${scale}/math.max(0.000001,math.max(math.max(math.abs(t.sm0*t.sg0),math.abs(t.sm1*t.sg1)),math.max(math.abs(t.sm2*t.sg2),math.abs(t.sm3*t.sg3)))))`):[],
        corners.map(i=>If(`t.sm${i}>0&&math.abs(t.sg${i})>0.000000001`,[
          xyz.map(a=>A(`t.sl${i}${a}`,`t.sl${i}${a}+t.snormal${a}*t.slambda*t.sm${i}*t.sg${i}`)),
          A(`t.shit${i}`,1)
        ]))
      ]),
      A('t.scorner','t.scorner+1')
    ];
    const save=dispatch('t.stile',tiles,(tile:Tile)=>tile.ids.map((id:number,i:number)=>If(`t.shit${i}`,[
      xyz.map((a,k)=>[
        A(`t.sw${i}${a}`,`t.sct${a}+(${xyz.map((b,l)=>`t.sl${i}${b}*t.sr${k}${l}`).join('+')})`),
        A(`v.dp${id}${a}`,`t.sw${i}${a}`),
        A(`v.dcontact${id}${a}`,xyz.map((b,l)=>`t.snormal${b}*t.sr${k}${l}`).join('+'))
      ]),
      A(`v.dfriction${id}`,'t.sfriction'),A(`v.ddamping${id}`,'t.sdamping'),A(`v.drestitution${id}`,0),
      A(`v.dincoming${id}`,xyz.map(a=>`v.dv${id}${a}*v.dcontact${id}${a}`).join('+')),A(`v.dtouch${id}`,1)
    ])));
    return If(`v.dh${ownerIndex}>0`,[
      A('t.stile',0),Loop(tiles.length,[
        loadTile,tileBounds,A('t.sbox',0),Loop(boxes.length,[
          loadBox,If(`!t.shidden&&${xyz.map(a=>`math.abs(t.sbc${a}-t.sct${a})<t.sbh${a}+t.sbound${a}`).join('&&')}`,[
            loadShape,
            corners.map(i=>[
              xyz.map(a=>A(`t.sdelta${a}`,`t.sw${i}${a}-t.sct${a}`)),
              xyz.map((a,k)=>A(`t.sl${i}${a}`,xyz.map((b,l)=>`t.sdelta${b}*t.sr${l}${k}`).join('+'))),
              A(`t.shit${i}`,0)
            ]),
            // Identical affine surface to fitTile, expressed in box space.
            xyz.map(a=>[
              A(`t.su${a}`,`(t.sl1${a}-t.sl0${a}+t.sl3${a}-t.sl2${a})*.5`),
              A(`t.sv${a}`,`(t.sl0${a}-t.sl2${a}+t.sl1${a}-t.sl3${a})*.5`),
              A(`t.scenter${a}`,`(t.sl0${a}+t.sl1${a}+t.sl2${a}+t.sl3${a})*.25+t.su${a}*(t.sumin+t.sumax)*.5+t.sv${a}*(t.svmin+t.svmax)*.5`),
              A(`t.shalfu${a}`,`t.su${a}*(t.sumax-t.sumin)*.5`),
              A(`t.shalfv${a}`,`t.sv${a}*(t.svmax-t.svmin)*.5`)
            ]),
            // Three box faces reject remote tiles before the remaining axes.
            If(xyz.map(a=>`math.abs(t.scenter${a})<t.sh${a}+math.abs(t.shalfu${a})+math.abs(t.shalfv${a})`).join('&&'),[
              cross('t.sface','t.shalfu','t.shalfv'),
              A('t.soverlap',1),A('t.sfound',0),A('t.sbest',0),A('t.saxis',0),
              Loop(10,[
                If('t.soverlap',[
                  dispatch('t.saxis',axisVectors,(values:any[])=>xyz.map((a,k)=>A(`t.sn${a}`,values[k]))),
                  A('t.snorm',`math.sqrt(${dot('t.sn','t.sn')})`),
                  If('t.snorm>0.000001',[
                    xyz.map(a=>A(`t.sn${a}`,`t.sn${a}/t.snorm`)),
                    A('t.ssupport',support),A('t.sextent',`math.abs(${dot('t.shalfu','t.sn')})+math.abs(${dot('t.shalfv','t.sn')})`),
                    If(`math.abs(${dot('t.scenter','t.sn')})>=t.ssupport+t.sextent`,A('t.soverlap',0),[
                      candidate(1),candidate(-1)
                    ])
                  ])
                ]),A('t.saxis','t.saxis+1')
              ]),
              // No feasible plane when an authored hard pin is inside the
              // obstacle. Preserve it; do not shift/hide the rendered root.
              If('t.soverlap&&t.sfound',[
                If('t.sm0>0&&t.sm0==t.sm1&&t.sm0==t.sm2&&t.sm0==t.sm3',[
                  // Equal free masses: translating the tile preserves its
                  // shape and clears all four fitted corners in one step.
                  A('t.smove',limit?`math.min(t.sbest+0.00001*${scale},${number(limit)}*${scale})`:`t.sbest+0.00001*${scale}`),
                  corners.map(i=>[
                    xyz.map(a=>A(`t.sl${i}${a}`,`t.sl${i}${a}+t.snormal${a}*t.smove`)),A(`t.shit${i}`,1)
                  ])
                ],[
                  // Unequal masses or hard pins: project the four linear
                  // corner inequalities with inverse-mass weighted gradients.
                  A('t.scorner',0),Loop(4,projectCorner)
                ]),
                save,tileBounds
              ])
            ])
          ]),A('t.sbox','t.sbox+1')
        ]),A('t.stile','t.stile+1')
      ])
    ]);
  });
}
