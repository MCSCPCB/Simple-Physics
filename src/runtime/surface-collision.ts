import type { DeformableScene, Tile } from './deformable-geometry';
import { A, If, Loop, axes, cross, dot, dispatch } from './ragdoll/core/expression.mjs';

const xyz=axes as string[], corners=[0,1,2,3];
const number=(v:number|string)=>typeof v==='string'?v:String(Math.round(v*1e10)/1e10);
// Keep scalar dispatch inside a Molang loop. If its body crosses the expression
// limit the chunker must otherwise repeat every carrier for every item.
function pages<T>(items:T[],size:number) {
  return Array.from({length:Math.ceil(items.length/size)},(_,i)=>items.slice(i*size,(i+1)*size));
}
const reduceBounds=(values:string[],fn:string):string=>values.length===1?values[0]:
  `math.${fn}(${reduceBounds(values.slice(0,Math.ceil(values.length/2)),fn)},${reduceBounds(values.slice(Math.ceil(values.length/2)),fn)})`;
function affineOvershoot(tiles:Tile[]) {
  return Math.max(0,...tiles.flatMap(tile=>corners.map(c=>{
    const u=(tile.cube.origin[0]+(c%2?tile.cube.size[0]:0)-tile.pivot[0])/tile.width;
    const v=(tile.cube.origin[1]+(c<2?tile.cube.size[1]:0)-tile.pivot[1])/tile.height;
    return [.25-.5*u+.5*v,.25+.5*u+.5*v,.25-.5*u-.5*v,.25+.5*u-.5*v].reduce((s,w)=>s+Math.max(0,-w),0);
  })));
}

/** Conservative owner bounds pay off when several obstacles share an owner.
 * Affine fitted corners can exceed their four particles: include their negative
 * weights, not just the particle AABB. Any contact invalidates the coarse flags
 * for the remainder of this pass, so a correction cannot hide another contact. */
function ownerBounds(scene:DeformableScene,owner:number,boxes:number[],boneIndex:Map<string,number>,tiles?:Tile[]) {
  if(boxes.length<3||boxes.length>8)return;
  const ids=scene.points.flatMap((p,i)=>p.owner===owner?[i]:[]);
  const scale=`v.dfs${boneIndex.get(scene.owners[owner].bone)}`;
  const radius=Math.max(...ids.map(i=>scene.points[i].radius),...(tiles??[]).map(t=>Math.abs(t.cube.size[2])/2));
  const overshoot=affineOvershoot(tiles??[]);
  const flag=(j:number)=>`t.ownerNear${j}`;
  return {flag,nodes:[
    A('t.ownerBoundsValid',1),
    xyz.map(a=>[
      A('t.ownerLo'+a,reduceBounds(ids.map(i=>`v.dp${i}${a}`),'min')),
      A('t.ownerHi'+a,reduceBounds(ids.map(i=>`v.dp${i}${a}`),'max')),
      A('t.ownerCenter'+a,`(t.ownerLo${a}+t.ownerHi${a})*.5`),
      A('t.ownerHalf'+a,`(t.ownerHi${a}-t.ownerLo${a})*${number(.5+overshoot)}`)
    ]),
    boxes.map(j=>A(flag(j),`!v.dfh${boneIndex.get(scene.colliders[j].bone)}&&`+xyz.map(a=>
      `math.abs(t.ownerCenter${a}-v.dct${j}${a})<t.ownerHalf${a}+v.dcb${j}${a}+v.dce${j}${a}*${number(radius)}*${scale}-0.0000001*${scale}`
    ).join('&&')))
  ],any:boxes.map(flag).join('||')};
}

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
  const pairs=colliderPairBudget(scene);
  if(pairs>8192)errors.push(`柔体接触预算超限（${pairs}/8192 对/轮）。请降低细分或通过碰撞筛选缩小范围。`);
}

export function colliderPairBudget(scene:DeformableScene) {
  return scene.owners.reduce((total,_,owner)=>{
    const points=scene.points.filter(p=>p.owner===owner&&!p.passive).length;
    const tiles=scene.tiles.filter(t=>t.owner===owner&&t.ids.some(id=>!scene.points[id].passive)).length;
    return total+scene.colliders.reduce((n,c,i)=>n+(interactsWithCollider(scene,owner,i)
      ?points+(c.kind==='sphere'||c.kind==='capsule'?0:tiles):0),0);
  },0);
}

/** ClothPhysics's attached support-face contact, generalized to any box axis.
 * Particle coordinates are shared by all adjacent patches. An eligible patch
 * is projected against the attachment face; other configurations continue
 * through the full box/SAT solver. No model names or cape dimensions appear. */
export function attachedSurfaceProgram(scene:DeformableScene,boneIndex:Map<string,number>,mass:Array<string|number>) {
  return scene.owners.map((owner,oi)=>{
    if(!owner.config.cloth.enabled||owner.config.interactions.maxCorrection)return;
    const boxes=scene.colliders.flatMap((c,j)=>interactsWithCollider(scene,oi,j)?[j]:[]);
    const ids=scene.points.flatMap((p,i)=>p.owner===oi?[i]:[]),tiles=scene.tiles.filter(t=>t.owner===oi);
    const pins=ids.filter(i=>mass[i]===0);
    if(!pins.length||ids.some(i=>typeof mass[i]!=='number'||scene.points[i].attachment))return;
    const attachmentRadius=Math.max(...ids.map(i=>scene.points[i].radius),...tiles.map(t=>Math.abs(t.cube.size[2])/2));
    const candidates=boxes.filter(j=>{
      const box=scene.colliders[j],k=box.half.indexOf(Math.min(...box.half));
      return box.kind!=='sphere'&&box.kind!=='capsule'&&!box.rotation.some(v=>v!==0)&&
        pins.every(i=>scene.points[i].bone===box.bone&&
          Math.abs(Math.abs(scene.points[i].local[k]-box.center[k])-box.half[k]-attachmentRadius)<1e-5);
    });
    if(candidates.length!==1)return;
    const j=candidates[0],box=scene.colliders[j];
    const k=box.half.indexOf(Math.min(...box.half)),axis=xyz[k],other=xyz.filter(a=>a!==axis);
    const sign=pins.every(i=>scene.points[i].local[k]-box.center[k]>=box.half[k]-.00001)?1:
      pins.every(i=>scene.points[i].local[k]-box.center[k]<=-box.half[k]+.00001)?-1:0;
    if(!sign)return;
    if(pins.some(i=>Math.abs((scene.points[i].local[k]-box.center[k])*sign-box.half[k]-attachmentRadius)>1e-5))return;
    const scale=`v.dfs${boneIndex.get(owner.bone)}`,local=(i:number,a:string)=>`v.dsupport${oi}_${i}${a}`;
    const touched=(i:number)=>`v.dsupport${oi}_${i}hit`,fallback=`v.dsupport${oi}fallback`;
    const radius=(tile:Tile)=>number(Math.max(...tile.ids.map(i=>scene.points[i].radius),Math.abs(tile.cube.size[2])/2));
    const radii=[...new Set(tiles.map(radius))];
    const pinInside=(i:number,rad:string)=>`v.dsupport${oi}pin${i}_${radii.indexOf(rad)}`;
    const changed=new Set<number>(),pending=new Map<Tile,string>();
    const prepare=ids.map(i=>[
      A(local(i,axis),xyz.map((b,r)=>`(v.dp${i}${b}-v.dct${j}${b})*v.dcr${j}${r}${k}`).join('+')),
      A(local(i,'old'),local(i,axis)),
      A(touched(i),0)
    ]);
    const checkPins=radii.map(rad=>pins.map(i=>A(pinInside(i,rad),
      [axis,...other].map(a=>{
        const coordinate=a===axis?local(i,a):`(${xyz.map((b,r)=>`(v.dp${i}${b}-v.dct${j}${b})*v.dcr${j}${r}${xyz.indexOf(a)}`).join('+')})`;
        return `math.abs(${coordinate})<v.dch${j}${a}+${rad}*${scale}-0.00001*${scale}`;
      }).join('&&'))));
    // At a pinned edge lying exactly on the support plane, the two fitted
    // top corners are on opposite sides unless the free edge has equal
    // normal coordinates. Adjacent patches share that equality. Project the
    // whole connected free edge once (its mean is the least-squares solution)
    // instead of making neighbouring corner projections undo one another.
    const edgeGroups:Array<{free:Set<number>;pins:Set<number>;radius:string}>=[];
    for(const tile of tiles){
      const fixed=tile.ids.filter(i=>mass[i]===0),free=tile.ids.filter(i=>Number(mass[i])>0);
      if(fixed.length!==2||free.length!==2||mass[free[0]]!==mass[free[1]])continue;
      const fi=fixed.map(i=>tile.ids.indexOf(i));
      if(![[0,1],[0,2],[1,3],[2,3]].some(edge=>edge.every(i=>fi.includes(i))))continue;
      const rad=radius(tile);
      if(fixed.some(i=>Math.abs((scene.points[i].local[k]-box.center[k])*sign-box.half[k]-Number(rad))>1e-5))continue;
      if(other.some(a=>{
        const c=xyz.indexOf(a),v=fixed.map(i=>scene.points[i].local[c]-box.center[c]);
        return Math.min(...v)>box.half[c]||Math.max(...v)<-box.half[c];
      }))continue;
      // Only an authored edge, not a seam overhanging the pinned side.
      const pinnedU=fi.every(i=>i%2===fi[0]%2),bound=pinnedU
        ?(fi[0]%2?tile.cube.origin[0]+tile.cube.size[0]-tile.pivot[0]:tile.cube.origin[0]-tile.pivot[0])/tile.width
        :(fi[0]<2?tile.cube.origin[1]+tile.cube.size[1]-tile.pivot[1]:tile.cube.origin[1]-tile.pivot[1])/tile.height;
      if(Math.abs(Math.abs(bound)-.5)>1e-9)continue;
      const group={free:new Set(free),pins:new Set(fixed),radius:rad};
      for(let i=edgeGroups.length-1;i>=0;i--)if(edgeGroups[i].radius===rad&&[...edgeGroups[i].free].some(p=>group.free.has(p))){
        edgeGroups[i].free.forEach(p=>group.free.add(p));edgeGroups[i].pins.forEach(p=>group.pins.add(p));edgeGroups.splice(i,1);
      }
      edgeGroups.push(group);
    }
    const edges=edgeGroups.map(group=>{
      const free=[...group.free],pins=[...group.pins],plane=`v.dch${j}${axis}+${group.radius}*${scale}`;
      free.forEach(i=>changed.add(i));
      return If(pins.map(i=>`math.abs(${local(i,axis)}*${sign}-(${plane}))<0.00001*${scale}`).concat(
        free.map(i=>`${local(i,axis)}*${sign}>v.dch${j}${axis}-${group.radius}*${scale}`)).join('&&'),[
        A('t.supportEdge',`math.max((${free.map(i=>local(i,axis)).join('+')})*${sign}/${free.length},${plane}+0.00001*${scale})*${sign}`),
        free.map(i=>If(`${local(i,axis)}!=t.supportEdge`,[A(local(i,axis),'t.supportEdge'),A(touched(i),1)]))
      ]);
    });
    const patch=(tile:Tile,index:number)=>{
      const flag=`v.dsupport${oi}tile${index}`;
      pending.set(tile,flag);
      const defer=[A(flag,1),A(fallback,1)];
      const id=tile.ids,weights=corners.map(c=>{
        const u=(tile.cube.origin[0]+(c%2?tile.cube.size[0]:0)-tile.pivot[0])/tile.width;
        const v=(tile.cube.origin[1]+(c<2?tile.cube.size[1]:0)-tile.pivot[1])/tile.height;
        return [.25-.5*u+.5*v,.25+.5*u+.5*v,.25-.5*u-.5*v,.25+.5*u-.5*v];
      });
      const coeff=(a:string,w:number[])=>w.flatMap((v,c)=>v?[v===1?local(id[c],a):`${number(v)}*${local(id[c],a)}`]:[]).join('+')||'0';
      const center=(a:string)=>coeff(a,weights[0].map((_,c)=>weights.reduce((sum,w)=>sum+w[c],0)/4));
      const half=(a:string,i:number)=>coeff(a,weights[i].map((v,c)=>(v-weights[0][c])/2));
      const free=id.filter(i=>Number(mass[i])>0),equal=free.length>0&&free.every(i=>mass[i]===mass[free[0]]);
      if(!free.length)return [];
      if(!equal)return defer;
      free.forEach(i=>changed.add(i));
      const fraction=weights.map(w=>id.reduce((sum,i,c)=>sum+(Number(mass[i])>0?w[c]:0),0));
      const extent=`math.abs(${half(axis,1)})+math.abs(${half(axis,2)})`;
      const pad=`${radius(tile)}*${scale}`;
      return [A(flag,0),If(id.filter(i=>mass[i]===0).map(i=>`!${pinInside(i,radius(tile))}`).join('&&')||'1',[
        // A hard pin strictly inside the inflated box cannot satisfy any
        // separating plane. The generic SAT already rejects every candidate
        // in that case; detect the identical no-response case before SAT.
        A('t.supportDepth',`v.dch${j}${axis}+${pad}+${extent}-(${center(axis)})*${sign}`),
        If(`t.supportDepth>0.000001*${scale}&&(${center(axis)})*${sign}+${extent}>-v.dch${j}${axis}-${pad}`,[
          // Must still overlap the finite box footprint. Far-side/folded
          // patches go to SAT instead of being dragged through the support.
          other.map(a=>[
            id.map(i=>A(local(i,a),xyz.map((b,r)=>`(v.dp${i}${b}-v.dct${j}${b})*v.dcr${j}${r}${xyz.indexOf(a)}`).join('+'))),
            A(`t.supportC${a}`,center(a)),A(`t.supportE${a}`,`math.abs(${half(a,1)})+math.abs(${half(a,2)})`)
          ]),
          If(other.map(a=>`math.abs(t.supportC${a})<v.dch${j}${a}+${pad}+t.supportE${a}`).join('&&'),[
          A('t.supportInside',other.map(a=>`math.abs(t.supportC${a})<=v.dch${j}${a}`).join('&&')),
          If(`t.supportInside&&t.supportDepth<=(${pad})*2`,[
            A('t.supportMove',0),A('t.supportMax',1e10),A('t.supportFeasible',1),
            corners.map(c=>{
              const gap=`v.dch${j}${axis}+${pad}+0.00001*${scale}-(${coeff(axis,weights[c])})*${sign}`;
              return fraction[c]>1e-9?A('t.supportMove',`math.max(t.supportMove,(${gap})/${number(fraction[c])})`):
                fraction[c]<-1e-9?A('t.supportMax',`math.min(t.supportMax,(${gap})/${number(fraction[c])})`):
                  If(`(${gap})>0.00002*${scale}`,A('t.supportFeasible',0));
            }),
            If('t.supportFeasible&&t.supportMove<=t.supportMax',free.map(i=>[
              A(local(i,axis),`${local(i,axis)}+t.supportMove*${sign}`),A(touched(i),1)
            ]),defer)
          ],defer)])
        ])
      ])];
    };
    const patches=tiles.map(patch);
    // One conservative fitted-surface slab can reject several limbs together.
    // It is computed from the final shared particles, including affine corner
    // overshoot, after every correction; it is never a cached contact result.
    const normalMin=`v.dsupport${oi}min`;
    const slab=boxes.length>1?A(normalMin,reduceBounds(tiles.map(tile=>{
      const id=tile.ids,u=(tile.cube.origin[0]-tile.pivot[0]+tile.cube.size[0]/2)/tile.width,
        v=(tile.cube.origin[1]-tile.pivot[1]+tile.cube.size[1]/2)/tile.height;
      const du=`(${local(id[1],axis)}-${local(id[0],axis)}+${local(id[3],axis)}-${local(id[2],axis)})*.5`;
      const dv=`(${local(id[0],axis)}-${local(id[2],axis)}+${local(id[1],axis)}-${local(id[3],axis)})*.5`;
      return `((${id.map(i=>local(i,axis)).join('+')})*.25+(${du})*${number(u)}+(${dv})*${number(v)})*${sign}`+
        `-math.abs(${du})*${number(Math.abs(tile.cube.size[0]/tile.width)/2)}-math.abs(${dv})*${number(Math.abs(tile.cube.size[1]/tile.height)/2)}`;
    }),'min')):[];
    const save=[...changed].map(i=>If(touched(i),[
      xyz.map((a,r)=>[
        A(`v.dp${i}${a}`,`v.dp${i}${a}+(${local(i,axis)}-${local(i,'old')})*v.dcr${j}${r}${k}`),
        A(`v.dcontact${i}${a}`,`v.dcr${j}${r}${k}*${sign}`)
      ]),
      A(`v.dtouch${i}`,1),A(`v.dfriction${i}`,box.friction),A(`v.ddamping${i}`,box.damping),A(`v.drestitution${i}`,0),
      A(`v.dincoming${i}`,xyz.map(a=>`v.dv${i}${a}*v.dcontact${i}${a}`).join('+'))
    ]));
    const plane=planarContact(scene,boneIndex,mass,oi,j,k,sign,boxes,ids,tiles,edgeGroups);
    return {plane,nodes:[A(fallback,0),If(`!v.dfh${boneIndex.get(box.bone)}`,[
      prepare,checkPins,edges,patches,save,slab
    ])],fallback,pending,collider:j,axis:k,sign,normalMin,exclusive:boxes.length===1};
  });
}

// A strip pinned flush to a box commonly meets several adjacent, coplanar
// faces. In that case solve just the outward scalar; the two tangent
// coordinates are invariant. Use the *live* box frames, not the bind pose.
// No point is written until the test succeeds. A protruding obstacle, a
// deep fold or a different material goes through the ordinary box kernels.
function planarContact(scene:DeformableScene,bones:Map<string,number>,mass:(number|string)[],
  owner:number,box:number,axis:number,sign:number,boxes:number[],ids:number[],tiles:Tile[],
  edges:{free:Set<number>;pins:Set<number>;radius:string}[]) {
  const root=scene.colliders[box],free=ids.filter(i=>mass[i]!==0);
  const radius=scene.points[ids[0]].radius;
  if(free.length<6||!edges.length||!radius||ids.length>64||boxes.length>8||
    tiles.some(t=>t.split||Math.abs(t.cube.size[2])/2>radius)||
    ids.some(i=>scene.points[i].radius!==radius||mass[i]&&mass[i]!==mass[free[0]])||
    boxes.some(j=>['capsule','sphere'].includes(scene.colliders[j].kind??'')))return;
  const [u,v]=[0,1,2].filter(i=>i!==axis);
  const a=xyz[axis],x=xyz[u],y=xyz[v],base=`v.dplane${owner}_`;
  const live=(j:number)=>`!v.dfh${bones.get(scene.colliders[j].bone)}`;
  const scale=`v.dfs${bones.get(scene.owners[owner].bone)}`;
  const coord=(r:number,k:number)=>`v.dcr${box}${r}${k}`;
  const project=(fn:(a:string)=>string,k:number)=>xyz.map((a,r)=>`(${fn(a)}-v.dct${box}${a})*${coord(r,k)}`).join('+');
  const tangent=(i:number,k:number)=>project(a=>`v.dp${i}${a}`,k);
  const normal=(i:number)=>`${base}n${i}`,saved=(i:number)=>`${base}p${i}`;
  const ok=base+'ok',obstacle=base+'obstacle',pad=base+'pad',front=base+'face';
  const lo=base+'lo',hi=base+'hi',side=base+'side',eps=`0.00001*${scale}`;
  const columns=boxes.filter(j=>j!==box).map(j=>{
    const c=scene.colliders[j],center=(k:number)=>project(a=>`v.dct${j}${a}`,k);
    const extent=xyz.map((k,d)=>`math.abs(${xyz.map((_,r)=>`${coord(r,axis)}*v.dcr${j}${r}${d}`).join('+')})*(v.dch${j}${k}+${pad})`).join('+');
    // Only union rectangular faces with matching extents along the second
    // tangent and a connected interval on the first. A distant coplanar box
    // must not create an invisible wall across the intervening gap.
    const compatible=c.friction===root.friction&&c.damping===root.damping;
    const flush=compatible?[
      `math.abs(t.faceDepth)<${eps}`,
      ...xyz.flatMap((_,r)=>[axis,v].map(d=>`math.abs(${coord(r,d)}-v.dcr${j}${r}${d})<0.0000001`)),
      `math.abs(${center(v)})+math.abs(v.dch${j}${y}-v.dch${box}${y})<${eps}`,
      `t.faceX-v.dch${j}${x}<=${hi}+${eps}`,`t.faceX+v.dch${j}${x}>=${lo}-${eps}`
    ].join('&&'):'0';
    return If(live(j),[
      A('t.faceDepth',`(${center(axis)})*${sign}+${extent}-${front}`),
      compatible?A('t.faceX',center(u)):[],
      If(flush,[A(lo,`math.min(${lo},t.faceX-v.dch${j}${x})`),A(hi,`math.max(${hi},t.faceX+v.dch${j}${x})`)],
        A(obstacle,`math.max(${obstacle},t.faceDepth)`))
    ]);
  });
  const setup=[A(pad,`${number(radius)}*${scale}`),A(front,`v.dch${box}${a}+${pad}`),
    A(lo,`-v.dch${box}${x}`),A(hi,`v.dch${box}${x}`),A(side,`v.dch${box}${y}+${pad}`),
    A(obstacle,-1e10),columns,A(lo,`${lo}-${pad}`),A(hi,`${hi}+${pad}`)];
  const edgeTiles=new Set<Tile>();
  for(const t of tiles){
    const pins=t.ids.filter(i=>!mass[i]).length;
    if(!pins)continue;
    if(pins!==2)return;
    if(!edges.some(g=>t.ids.every(i=>mass[i]?g.free.has(i):g.pins.has(i))))return;
    edgeTiles.add(t);
  }
  const outside=(i:number)=>[
    A('t.faceX',tangent(i,u)),
    If(`t.faceX>${lo}&&t.faceX<${hi}&&math.abs(${tangent(i,v)})<${side}`,
      If(`${normal(i)}< -${pad}*2`,A(ok,0),A(normal(i),0)))
  ];
  // Minimum of the actual fitted rectangle on an axis, including authored
  // UV overlap. Do not test the particle AABB as a proxy for this rectangle.
  const range=(tile:Tile,val:(i:number)=>string)=>{
    const [a,b,c,d]=tile.ids.map(val);
    const center=[tile.width,tile.height].map((s,i)=>number((tile.cube.origin[i]+tile.cube.size[i]/2-tile.pivot[i])/s));
    const size=[tile.width,tile.height].map((s,i)=>number(tile.cube.size[i]/(2*s)));
    return [
      A('t.faceU',`(${b}-${a}+${d}-${c})*.5`),A('t.faceV',`(${a}-${c}+${b}-${d})*.5`),
      A('t.faceC',`(${a}+${b}+${c}+${d})*.25`+center.map((n,k)=>n==='0'?'':`+t.face${k?'V':'U'}*${n}`).join('')),
      A('t.faceR',`math.abs(t.faceU)*${size[0]}+math.abs(t.faceV)*${size[1]}`)
    ];
  };
  const patches=tiles.filter(t=>!edgeTiles.has(t)).map(t=>{
    const span=(k:number)=>[t.ids.map(i=>A(`t.faceT${i}`,tangent(i,k))),range(t,i=>`t.faceT${i}`)];
    return [range(t,normal),A('t.faceGap','t.faceR-t.faceC'),
      If(`t.faceGap>${eps}`,[
        span(v),If(`math.abs(t.faceC)<${side}+t.faceR`,[
          span(u),If(`t.faceC-t.faceR<${hi}&&t.faceC+t.faceR>${lo}`,
            If(`t.faceGap>2*${pad}`,A(ok,0),
              t.ids.map(i=>A(normal(i),`${normal(i)}+t.faceGap+${eps}`))))
        ])
      ])];
  });
  const edge=edges.map(g=>{
    const moving=[...g.free],pins=[...g.pins];
    return If(pins.map(i=>`math.abs(${normal(i)})<${eps}`).concat(
      moving.map(i=>`${normal(i)}> -2*${pad}`)).join('&&'),[
      A('t.faceEdge',`math.max((${moving.map(normal).join('+')})/${moving.length},${eps})`),
      moving.map(i=>A(normal(i),'t.faceEdge'))
    ],A(ok,0));
  });
  // Negative affine weights can extend past any individual particle. Bound
  // this excess for the *final* state before rejecting non-coplanar boxes.
  const excess=affineOvershoot(tiles);
  const check=columns.length?[
    A('t.faceMin',reduceBounds(ids.map(normal),'min')),
    If(`${obstacle}>t.faceMin-(${number(excess)})*(${reduceBounds(ids.map(normal),'max')}-t.faceMin)`,[
      If(`${obstacle}>t.faceMin+${eps}`,A(ok,0),
        tiles.map(t=>[range(t,normal),If(`t.faceC-t.faceR<${obstacle}-${eps}`,A(ok,0))]))
    ])
  ]:[];
  // Expand the terrain probe by the proposed corrections before committing
  // them. A projection across a block boundary must not bypass the block.
  const moved=(i:number)=>`${normal(i)}!=${saved(i)}`;
  const target=(i:number,k:string)=>`${base}target${i}${k}`;
  const expand=If(ok,free.map(i=>If(moved(i),[
    A('t.facePush',`(${normal(i)}-${saved(i)})*${sign}`),
    xyz.map((k,r)=>[
      A(target(i,k),`v.dp${i}${k}+t.facePush*${coord(r,axis)}`),
      A(`t.low${k}`,`math.min(t.low${k},${target(i,k)})`),
      A(`t.high${k}`,`math.max(t.high${k},${target(i,k)})`)
    ])
  ])));
  const commit=free.map(i=>If(moved(i),[
    xyz.map((k,r)=>[A(`v.dp${i}${k}`,target(i,k)),
      A(`v.dcontact${i}${k}`,`${coord(r,axis)}*${sign}`)]),
    A(`v.dtouch${i}`,1),A(`v.dfriction${i}`,root.friction),A(`v.ddamping${i}`,root.damping),A(`v.drestitution${i}`,0),
    A(`v.dincoming${i}`,xyz.map(k=>`v.dv${i}${k}*v.dcontact${i}${k}`).join('+'))
  ]));
  return {setup,ok,expand,commit,nodes:[
    A(ok,`${live(box)}&&${obstacle}<=${eps}`),If(ok,[
      ids.map(i=>A(normal(i),`(${tangent(i,axis)})*${sign}-${front}`)),
      free.map(i=>[A(saved(i),normal(i)),If(`${normal(i)}<0`,outside(i))]),
      patches,edge,check
    ])
  ]};
}

/** Same point projection as before, dispatched through one scalar kernel per
 * flexible owner instead of emitting particle × collider copies of it. */
export function pointCollisionProgram(scene:DeformableScene,boneIndex:Map<string,number>,mass:Array<string|number>,inlineBoxes:boolean[]=[],bound:(Set<number>|undefined)[]=[]){
  return scene.owners.map((owner,ownerIndex)=>{
    const points=scene.points.flatMap((p,i)=>p.owner===ownerIndex&&mass[i]!==0?[i]:[]);
    const boxes=scene.colliders.flatMap((_,i)=>!bound[ownerIndex]?.has(i)&&interactsWithCollider(scene,ownerIndex,i)?[i]:[]);
    if(!points.length||!boxes.length)return [];
    const broad=ownerBounds(scene,ownerIndex,boxes,boneIndex);
    const scale=`v.dfs${boneIndex.get(owner.bone)}`,limit=owner.config.interactions.maxCorrection;
    if(inlineBoxes[ownerIndex]&&boxes.length===1&&scene.colliders[boxes[0]].kind!=='sphere'&&scene.colliders[boxes[0]].kind!=='capsule'){
      // A single box needs neither collider dispatch nor repeated matrix
      // loads. Test its thin slab first, then run the identical nearest-face
      // projection in its local frame.
      const j=boxes[0],box=scene.colliders[j],thin=box.half.indexOf(Math.min(...box.half));
      return If(`!v.dfh${boneIndex.get(box.bone)}`,points.map(id=>{
        const radius=`${number(scene.points[id].radius)}*${scale}`;
        const project=(k:number)=>A(`t.pclocal${xyz[k]}`,xyz.map((a,r)=>`(v.dp${id}${a}-v.dct${j}${a})*v.dcr${j}${r}${k}`).join('+'));
        return If(`${number(mass[id])}>0`,[
          project(thin),
          If(`math.abs(t.pclocal${xyz[thin]})<v.dch${j}${xyz[thin]}+${radius}`,[
            xyz.flatMap((_,k)=>k===thin?[]:[project(k)]),
            xyz.map(a=>A(`t.pcpen${a}`,`v.dch${j}${a}+${radius}-math.abs(t.pclocal${a})`)),
            If(xyz.map(a=>`t.pcpen${a}>0`).join('&&'),[
              A('t.pcaxis','t.pcpenx<t.pcpeny?(t.pcpenx<t.pcpenz?0:2):(t.pcpeny<t.pcpenz?1:2)'),
              A('t.pcdepth','t.pcaxis==0?t.pcpenx:t.pcaxis==1?t.pcpeny:t.pcpenz'),
              A('t.pcsign','(t.pcaxis==0?t.pclocalx:t.pcaxis==1?t.pclocaly:t.pclocalz)<0?-1:1'),
              limit?A('t.pcdepth',`math.min(t.pcdepth,${number(limit)}*${scale})`):[],
              xyz.map((a,r)=>[
                A(`v.dcontact${id}${a}`,`(t.pcaxis==0?v.dcr${j}${r}0:t.pcaxis==1?v.dcr${j}${r}1:v.dcr${j}${r}2)*t.pcsign`),
                A(`v.dp${id}${a}`,`v.dp${id}${a}+v.dcontact${id}${a}*t.pcdepth`)
              ]),
              A(`v.dfriction${id}`,box.friction),A(`v.ddamping${id}`,box.damping),A(`v.drestitution${id}`,0),
              A(`v.dincoming${id}`,xyz.map(a=>`v.dv${id}${a}*v.dcontact${id}${a}`).join('+')),A(`v.dtouch${id}`,1)
            ])
          ])
        ]);
      }));
    }
    if(broad){
      // Collider-major dispatch loads an obstacle frame once, then rejects
      // remote particles before loading their velocity or doing local math.
      // Previously the full frame was reloaded for every particle/obstacle pair.
      const loadBox=dispatch('t.pcbox',boxes,(j:number)=>[
        A('t.pchidden',`v.dfh${boneIndex.get(scene.colliders[j].bone)}||(t.ownerBoundsValid&&!${broad.flag(j)})`),
        If('!t.pchidden',[
          xyz.map(a=>[A('t.pcct'+a,`v.dct${j}${a}`),A('t.pcb'+a,`v.dcb${j}${a}`),
            A('t.pce'+a,`v.dce${j}${a}`),A('t.pch'+a,`v.dch${j}${a}`)]),
          [0,1,2].map(r=>[0,1,2].map(c=>A(`t.pcr${r}${c}`,`v.dcr${j}${r}${c}`))),
          A('t.pckind',scene.colliders[j].kind==='sphere'?1:scene.colliders[j].kind==='capsule'?2:0),
          A('t.pcfriction',scene.colliders[j].friction),A('t.pcdamping',scene.colliders[j].damping)
        ])
      ]);
      const loadPoint=(page:number[])=>dispatch('t.pcpoint',page,(id:number)=>[
        A('t.pcpossible',`${number(mass[id])}>0&&`+xyz.map(a=>
          `math.abs(v.dp${id}${a}-t.pcct${a})<t.pcb${a}+t.pce${a}*${number(scene.points[id].radius)}*${scale}`).join('&&')),
        If('t.pcpossible',[
          xyz.map(a=>A('t.pcd'+a,`v.dp${id}${a}-t.pcct${a}`)),
          A('t.pcradius',`${number(scene.points[id].radius)}*${scale}`)
        ])
      ]);
      const save=(page:number[])=>dispatch('t.pcpoint',page,(id:number)=>[
        xyz.map(a=>[A(`v.dp${id}${a}`,`v.dp${id}${a}+t.pcn${a}*t.pcdepth`),A(`v.dcontact${id}${a}`,'t.pcn'+a)]),
        If(xyz.map(a=>`v.dp${id}${a}<t.ownerLo${a}||v.dp${id}${a}>t.ownerHi${a}`).join('||'),A('t.ownerBoundsValid',0)),
        A(`v.dfriction${id}`,'t.pcfriction'),A(`v.ddamping${id}`,'t.pcdamping'),A(`v.drestitution${id}`,0),
        A(`v.dincoming${id}`,xyz.map(a=>`v.dv${id}${a}*t.pcn${a}`).join('+')),A(`v.dtouch${id}`,1)
      ]);
      return [broad.nodes,If(broad.any,[A('t.pcbox',0),Loop(boxes.length,[
        loadBox,If('!t.pchidden',pages(points,48).map(page=>[A('t.pcpoint',0),Loop(page.length,[
          loadPoint(page),If('t.pcpossible',[
            xyz.map((a,k)=>A('t.pclocal'+a,xyz.map((b,r)=>`t.pcd${b}*t.pcr${r}${k}`).join('+'))),
            If('t.pckind',[
              If('t.pckind==2',A('t.pclocaly','t.pclocaly-math.clamp(t.pclocaly,-math.max(0,t.pchy-t.pchx),math.max(0,t.pchy-t.pchx))')),
              A('t.pcdistance',`math.sqrt(${dot('t.pclocal','t.pclocal')})`),
              A('t.pcdepth','t.pchx+t.pcradius-t.pcdistance'),
              xyz.map((a,k)=>A('t.pcnormal'+a,`t.pcdistance>0.000001?t.pclocal${a}/t.pcdistance:${k===0?1:0}`))
            ],[
              xyz.map(a=>A('t.pcpen'+a,`t.pch${a}+t.pcradius-math.abs(t.pclocal${a})`)),
              A('t.pcaxis','t.pcpenx<t.pcpeny?(t.pcpenx<t.pcpenz?0:2):(t.pcpeny<t.pcpenz?1:2)'),
              xyz.map((a,k)=>A('t.pcnormal'+a,`t.pcaxis==${k}?(t.pclocal${a}<0?-1:1):0`)),
              A('t.pcdepth','t.pcaxis==0?t.pcpenx:t.pcaxis==1?t.pcpeny:t.pcpenz')
            ]),
            If('t.pcdepth>0',[
              limit?A('t.pcdepth',`math.min(t.pcdepth,${number(limit)}*${scale})`):[],
              xyz.map((a,r)=>A('t.pcn'+a,xyz.map((b,k)=>`t.pcnormal${b}*t.pcr${r}${k}`).join('+'))),
              save(page)
            ])
          ]),A('t.pcpoint','t.pcpoint+1')
        ])])),A('t.pcbox','t.pcbox+1')
      ])])];
    }
    const coarse=boxes.length<=2;
    const loadPoint=(page:number[])=>dispatch('t.pcpoint',page,(id:number)=>{
      const data=[
        xyz.map(a=>[A(`t.pcp${a}`,`v.dp${id}${a}`),A(`t.pcv${a}`,`v.dv${id}${a}`)]),
        A('t.pcmass',number(mass[id])),A('t.pcradius',`${number(scene.points[id].radius)}*${scale}`),A('t.pchit',0)
      ];
      if(!coarse)return data;
      return [A('t.pcpossible',0),boxes.map(j=>{
        const c=scene.colliders[j],axis=c.half.indexOf(Math.min(...c.half));
        return [
          A('t.pcprojection',xyz.map((a,k)=>`(v.dp${id}${a}-v.dct${j}${a})*v.dcr${j}${k}${axis}`).join('+')),
          If(`!v.dfh${boneIndex.get(c.bone)}&&math.abs(t.pcprojection)<v.dch${j}${xyz[axis]}+${number(scene.points[id].radius)}*${scale}`,A('t.pcpossible',1))
        ];
      }),If('t.pcpossible',data)];
    });
    const loadBox=dispatch('t.pcbox',boxes,(j:number)=>[
      A('t.pchidden',`v.dfh${boneIndex.get(scene.colliders[j].bone)}`),
      If('!t.pchidden',xyz.map(a=>[A(`t.pcd${a}`,`t.pcp${a}-v.dct${j}${a}`),A(`t.pcb${a}`,`v.dcb${j}${a}+v.dce${j}${a}*t.pcradius`)]))
    ]);
    const loadShape=dispatch('t.pcbox',boxes,(j:number)=>[
      xyz.map(a=>A(`t.pch${a}`,`v.dch${j}${a}`)),
      [0,1,2].map(k=>[0,1,2].map(l=>A(`t.pcr${k}${l}`,`v.dcr${j}${k}${l}`))),
      A('t.pckind',scene.colliders[j].kind==='sphere'?1:scene.colliders[j].kind==='capsule'?2:0),
      A('t.pcfriction',scene.colliders[j].friction),A('t.pcdamping',scene.colliders[j].damping)
    ]);
    const save=(page:number[])=>dispatch('t.pcpoint',page,(id:number)=>[
      xyz.map(a=>[A(`v.dp${id}${a}`,`t.pcp${a}`),A(`v.dcontact${id}${a}`,`t.pcn${a}`)]),
      A(`v.dfriction${id}`,'t.pclastfriction'),A(`v.ddamping${id}`,'t.pclastdamping'),A(`v.drestitution${id}`,0),
      A(`v.dincoming${id}`,dot('t.pcv','t.pcn')),A(`v.dtouch${id}`,1)
    ]);
    return pages(points,coarse?48:Math.min(96,110-boxes.length)).map(page=>[
      A('t.pcpoint',0),Loop(page.length,[
        loadPoint(page),If(coarse?'t.pcpossible&&t.pcmass>0':'t.pcmass>0',[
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
          ]),If('t.pchit',save(page))
        ]),A('t.pcpoint','t.pcpoint+1')
      ])
    ]);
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
export function surfaceCollisionProgram(scene:DeformableScene,boneIndex:Map<string,number>,mass:Array<string|number>,
  attached?:ReturnType<typeof attachedSurfaceProgram>,bound:(Set<number>|undefined)[]=[]) {
  return scene.owners.map((owner,ownerIndex)=>{
    const tiles=scene.tiles.filter(tile=>tile.owner===ownerIndex&&tile.ids.some(id=>mass[id]!==0));
    const boxes=scene.colliders.flatMap((c,i)=>!bound[ownerIndex]?.has(i)&&c.kind!=='sphere'&&c.kind!=='capsule'&&interactsWithCollider(scene,ownerIndex,i)?[i]:[]);
    if(!tiles.length||!boxes.length)return [];
    const support=attached?.[ownerIndex],pending=support?.pending;
    const broad=ownerBounds(scene,ownerIndex,boxes,boneIndex,tiles);
    const scale=`v.dfs${boneIndex.get(owner.bone)}`,limit=owner.config.interactions.maxCorrection;
    // One shared projection per particle eliminates repeated box transforms
    // for patches separated along the box's thinnest axis. Recompute at every
    // solver pass after point/terrain response; no contact result is cached.
    const coarse=boxes.length<=8;
    const thinAxis=(j:number)=>scene.colliders[j].half.indexOf(Math.min(...scene.colliders[j].half));
    const projection=(j:number,id:number)=>broad?`t.sproject_${id}`:`t.sproject${j}_${id}`;
    const project=(id:number)=>xyz.map(a=>`(v.dp${id}${a}-t.sct${a})*t.scoarse${a}`).join('+');
    const captureProjection=broad?[...new Set(tiles.flatMap(t=>t.ids))].map(id=>A(projection(0,id),project(id))):
      coarse?boxes.map(j=>[...new Set(tiles.flatMap(t=>t.ids))].map(id=>
        A(projection(j,id),xyz.map((a,k)=>`(v.dp${id}${a}-v.dct${j}${a})*v.dcr${j}${k}${thinAxis(j)}`).join('+')))):[];
    const tileGate=(tile:Tile)=>{
      if(!coarse)return [];
      const u=(tile.cube.origin[0]-tile.pivot[0]+tile.cube.size[0]/2)/tile.width;
      const v=(tile.cube.origin[1]-tile.pivot[1]+tile.cube.size[1]/2)/tile.height;
      if(broad)return [
        A('t.spossible',0),
        If(support?'!t.supportBox||t.supportPending':'1',[
          A('t.sgu',`(${projection(0,tile.ids[1])}-${projection(0,tile.ids[0])}+${projection(0,tile.ids[3])}-${projection(0,tile.ids[2])})*.5`),
          A('t.sgv',`(${projection(0,tile.ids[0])}-${projection(0,tile.ids[2])}+${projection(0,tile.ids[1])}-${projection(0,tile.ids[3])})*.5`),
          A('t.sgc',`(${tile.ids.map(id=>projection(0,id)).join('+')})*.25+t.sgu*${number(u)}+t.sgv*${number(v)}`),
          A('t.sge',`math.abs(t.sgu)*${number(Math.abs(tile.cube.size[0]/tile.width)/2)}+math.abs(t.sgv)*${number(Math.abs(tile.cube.size[1]/tile.height)/2)}`),
          A('t.spossible',`math.abs(t.sgc)<t.scoarsehalf+t.sradius+t.sge-0.00001*${scale}`)
        ])
      ];
      return [A('t.spossible',0),boxes.map(j=>If([
        support&&j===support.collider?pending?.get(tile)??'1':'1'
      ].map(v=>`(${v})`).join('&&'),[
        A('t.sgu',`(${projection(j,tile.ids[1])}-${projection(j,tile.ids[0])}+${projection(j,tile.ids[3])}-${projection(j,tile.ids[2])})*.5`),
        A('t.sgv',`(${projection(j,tile.ids[0])}-${projection(j,tile.ids[2])}+${projection(j,tile.ids[1])}-${projection(j,tile.ids[3])})*.5`),
        A('t.sgc',`(${tile.ids.map(id=>projection(j,id)).join('+')})*.25+t.sgu*${number(u)}+t.sgv*${number(v)}`),
        A('t.sge',`math.abs(t.sgu)*${number(Math.abs(tile.cube.size[0]/tile.width)/2)}+math.abs(t.sgv)*${number(Math.abs(tile.cube.size[1]/tile.height)/2)}`),
        If(`!v.dfh${boneIndex.get(scene.colliders[j].bone)}&&math.abs(t.sgc)<v.dch${j}${xyz[thinAxis(j)]}+t.sradius+t.sge-0.00001*${scale}`,A('t.spossible',1))
      ]))];
    };
    const tileData=(tile:Tile)=>[
      tile.ids.map((id:number,i:number)=>[
        xyz.map(a=>A(`t.sw${i}${a}`,`v.dp${id}${a}`)),A(`t.sm${i}`,number(mass[id]))
      ]),
      A('t.sumin',number((tile.cube.origin[0]-tile.pivot[0])/tile.width)),
      A('t.sumax',number((tile.cube.origin[0]+tile.cube.size[0]-tile.pivot[0])/tile.width)),
      A('t.svmin',number((tile.cube.origin[1]-tile.pivot[1])/tile.height)),
      A('t.svmax',number((tile.cube.origin[1]+tile.cube.size[1]-tile.pivot[1])/tile.height))
    ];
    const loadTile=(page:Tile[])=>dispatch('t.stile',page,(tile:Tile)=>If(support?.exclusive?pending?.get(tile)??'1':'1',[
      support&&!support.exclusive?A('t.supportPending',pending?.get(tile)??1):[],
      A('t.sradius',`${number(Math.max(...tile.ids.map((id:number)=>scene.points[id].radius),Math.abs(tile.cube.size[2])/2))}*${scale}`),
      tileGate(tile),coarse?If('t.spossible',tileData(tile)):tileData(tile)
    ],A('t.spossible',0)));
    const loadBox=dispatch('t.sbox',boxes,(j:number)=>[
      A('t.shidden',[`v.dfh${boneIndex.get(scene.colliders[j].bone)}`,
        ...(broad?[`(t.ownerBoundsValid&&!${broad.flag(j)})`]:[]),
        ...(support&&!support.exclusive&&!broad&&j===support.collider?['!t.supportPending']:[])].join('||')),
      If('!t.shidden',[
        xyz.map((a,k)=>[A(`t.sct${a}`,`v.dct${j}${a}`),A(`t.sbound${a}`,broad?`v.dcb${j}${a}`:`v.dcb${j}${a}+v.dce${j}${a}*t.sradius`),
          broad?[A(`t.sexpand${a}`,`v.dce${j}${a}`),A('t.scoarse'+a,`v.dcr${j}${k}${thinAxis(j)}`)]:[]]),
        broad?[A('t.scoarsehalf',`v.dch${j}${xyz[thinAxis(j)]}`),A('t.supportBox',Number(j===support?.collider))]:[]
      ])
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
    const boxSupport=xyz.map(a=>`math.abs(t.sn${a})*t.sh${a}`).join('+');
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
    const edgeSlide=owner.config.cloth.enabled?[
      A('t.sslide',0),
      If('(t.sm0==0&&t.sm1==0&&t.sm2>0&&t.sm2==t.sm3)||(t.sm2==0&&t.sm3==0&&t.sm0>0&&t.sm0==t.sm1)||(t.sm0==0&&t.sm2==0&&t.sm1>0&&t.sm1==t.sm3)||(t.sm1==0&&t.sm3==0&&t.sm0>0&&t.sm0==t.sm2)',[
        corners.map(i=>A('t.sf'+i,`t.sm${i}>0`)),
        A('t.slower',0),A('t.supper',1e10),A('t.sfeasible',1),
        A('t.snc',dot('t.scenter','t.snormal')),A('t.snu',dot('t.shalfu','t.snormal')),A('t.snv',dot('t.shalfv','t.snormal')),
        corners.map(i=>[
          A('t.su',i%2?'t.sumax':'t.sumin'),A('t.sv',i<2?'t.svmax':'t.svmin'),
          A('t.swfree','(.25-.5*t.su+.5*t.sv)*t.sf0+(.25+.5*t.su+.5*t.sv)*t.sf1+(.25-.5*t.su-.5*t.sv)*t.sf2+(.25+.5*t.su-.5*t.sv)*t.sf3'),
          A('t.sgap',`t.splane+0.00001*${scale}-t.snc${i%2?'-':'+'}t.snu${i<2?'-':'+'}t.snv`),
          If('t.swfree>0.000000001',A('t.slower','math.max(t.slower,t.sgap/t.swfree)'),
            If('t.swfree< -0.000000001',A('t.supper','math.min(t.supper,t.sgap/t.swfree)'),
              If(`t.sgap>0.00002*${scale}`,A('t.sfeasible',0))))
        ]),
        If('t.sfeasible&&t.slower<=t.supper&&t.slower>=0',[
          A('t.sslide',1),
          limit?A('t.slower',`math.min(t.slower,${number(limit)}*${scale})`):[],
          corners.map(i=>If(`t.sf${i}`,[
            xyz.map(a=>A(`t.sl${i}${a}`,`t.sl${i}${a}+t.snormal${a}*t.slower`)),A(`t.shit${i}`,1)
          ]))
        ])
      ])
    ]:[];
    // The world normal is shared by all four corners. Neither transform
    // depends on the particle ID, so keep them out of the dispatch tree.
    const toWorld=[
      xyz.map((a,k)=>A(`t.swn${a}`,xyz.map((b,l)=>`t.snormal${b}*t.sr${k}${l}`).join('+'))),
      corners.map(i=>If(`t.shit${i}`,xyz.map((a,k)=>
        A(`t.sw${i}${a}`,`t.sct${a}+(${xyz.map((b,l)=>`t.sl${i}${b}*t.sr${k}${l}`).join('+')})`))))
    ];
    const save=(page:Tile[])=>dispatch('t.stile',page,(tile:Tile)=>tile.ids.map((id:number,i:number)=>If(`t.shit${i}`,[
      xyz.map(a=>[
        A(`v.dp${id}${a}`,`t.sw${i}${a}`),
        A(`v.dcontact${id}${a}`,`t.swn${a}`)
      ]),
      A(`v.dfriction${id}`,'t.sfriction'),A(`v.ddamping${id}`,'t.sdamping'),A(`v.drestitution${id}`,0),
      A(`v.dincoming${id}`,xyz.map(a=>`v.dv${id}${a}*v.dcontact${id}${a}`).join('+')),A(`v.dtouch${id}`,1),
      broad?A(projection(0,id),project(id)):
        coarse?boxes.map(j=>A(projection(j,id),xyz.map((a,k)=>`(v.dp${id}${a}-v.dct${j}${a})*v.dcr${j}${k}${thinAxis(j)}`).join('+'))):[]
    ])));
    // Attached cloth approaching its own support face is the original cape's
    // torso-plane case. Keep a finite footprint and a shallow contact band;
    // deep, edge-only and folded crossings use the general SAT kernel below.
    // This is a collision response specialization, not removal of surface
    // collision. The resulting plane separates the entire rendered patch.
    const attachedFace=boxes.length===1&&owner.config.cloth.enabled?(()=>{
      const j=boxes[0],c=scene.colliders[j],axis=thinAxis(j);
      const pins=scene.points.filter(p=>p.owner===ownerIndex&&p.pin>=1);
      if(!pins.length||pins.some(p=>p.bone!==c.bone)||c.rotation.some(v=>v!==0))return undefined;
      const signs=pins.map(p=>p.local[axis]-c.center[axis]);
      if(signs.every(v=>v>=c.half[axis]-.00001))return {axis,sign:1};
      if(signs.every(v=>v<=-c.half[axis]+.00001))return {axis,sign:-1};
    })():undefined;
    const quickPlane=attachedFace?[
      A('t.sfast',0),A('t.sdepth',`t.sh${xyz[attachedFace.axis]}+math.abs(t.shalfu${xyz[attachedFace.axis]})+math.abs(t.shalfv${xyz[attachedFace.axis]})-t.scenter${xyz[attachedFace.axis]}*${attachedFace.sign}`),
      If(`t.sdepth>=0&&t.sdepth<=t.sradius*2&&${xyz.filter((_,i)=>i!==attachedFace.axis).map(a=>
        `math.abs(t.scenter${a})<=t.sh${a}`).join('&&')}`,[
        xyz.map((a,i)=>A('t.sn'+a,i===attachedFace.axis?attachedFace.sign:0)),
        A('t.ssupport',`t.sh${xyz[attachedFace.axis]}`),
        If(pinnedSide(1),[
          A('t.sfast',1),A('t.soverlap',1),A('t.sfound',1),A('t.sbest','t.sdepth'),A('t.splane','t.ssupport'),
          xyz.map(a=>A('t.snormal'+a,'t.sn'+a))
        ])
      ])
    ]:[];
    const contact=(page:Tile[])=>[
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
            // Match the projection's own 1e-5 separation tolerance. Roundoff
            // at an already-separated face must not run all ten SAT axes.
            If(xyz.map(a=>`math.abs(t.scenter${a})<t.sh${a}+math.abs(t.shalfu${a})+math.abs(t.shalfv${a})-0.00001*${scale}`).join('&&'),[
              quickPlane,If(attachedFace?'!t.sfast':'1',[
              cross('t.sface','t.shalfu','t.shalfv'),
              A('t.soverlap',1),A('t.sfound',0),A('t.sbest',0),A('t.saxis',0),
              Loop(10,[
                If('t.soverlap',[
                  dispatch('t.saxis',axisVectors,(values:any[])=>xyz.map((a,k)=>A(`t.sn${a}`,values[k]))),
                  A('t.snorm',`math.sqrt(${dot('t.sn','t.sn')})`),
                  If('t.snorm>0.000001',[
                    xyz.map(a=>A(`t.sn${a}`,`t.sn${a}/t.snorm`)),
                    A('t.ssupport',boxSupport),A('t.sextent',`math.abs(${dot('t.shalfu','t.sn')})+math.abs(${dot('t.shalfv','t.sn')})`),
                    If(`math.abs(${dot('t.scenter','t.sn')})>=t.ssupport+t.sextent`,A('t.soverlap',0),[
                      candidate(1),candidate(-1)
                    ])
                  ])
                ]),A('t.saxis','t.saxis+1')
              ])]),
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
                  edgeSlide,If(owner.config.cloth.enabled?'!t.sslide':'1',[A('t.scorner',0),Loop(4,projectCorner)])
                ]),
                toWorld,save(page),tileBounds,broad?A('t.ownerBoundsValid',0):[]
              ])
            ])
    ];
    const overlap=xyz.map(a=>`math.abs(t.sbc${a}-t.sct${a})<t.sbh${a}+t.sbound${a}${broad?`+t.sexpand${a}*t.sradius`:''}`).join('&&');
    const supportBounds=broad&&support?boxes.map(j=>{
      const normal=xyz.map((_,r)=>`v.dcr${support.collider}${r}${support.axis}*${support.sign}`);
      const projection=xyz.map((a,r)=>`(v.dct${j}${a}-v.dct${support.collider}${a})*(${normal[r]})`).join('+');
      const radius=Math.max(...tiles.flatMap(t=>[Math.abs(t.cube.size[2])/2,...t.ids.map(id=>scene.points[id].radius)]));
      const extent=xyz.map((a,k)=>`math.abs(${xyz.map((_,r)=>`${normal[r]}*v.dcr${j}${r}${k}`).join('+')})*(v.dch${j}${a}+${number(radius)}*${scale})`).join('+');
      return If(`!v.dfh${boneIndex.get(scene.colliders[support.collider].bone)}`,A(broad.flag(j),
        j===support.collider?`${broad.flag(j)}&&${support.fallback}`:
          `${broad.flag(j)}&&(${projection}+${extent}>${support.normalMin}+0.00001*${scale})`));
    }):[];
    // Box-major passes must keep the box outside *all* pages. Shared corners
    // update the projections in save(), including across page boundaries.
    const batches=pages(tiles,coarse?(boxes.length===2?12:16):Math.min(26,36-Math.ceil(boxes.length/3)));
    const nodes=broad?[
      A('t.sbox',0),Loop(boxes.length,[
        loadBox,If('!t.shidden',[
          captureProjection,batches.map(page=>[A('t.stile',0),Loop(page.length,[
            loadTile(page),If('t.spossible',[tileBounds,If(overlap,contact(page))]),
            A('t.stile','t.stile+1')
          ])])
        ]),A('t.sbox','t.sbox+1')
      ])
    ]:[
      captureProjection,batches.map(page=>[A('t.stile',0),Loop(page.length,[
        loadTile(page),If(coarse?'t.spossible':'1',[tileBounds,A('t.sbox',0),Loop(boxes.length,[
          loadBox,If(`!t.shidden&&${overlap}`,contact(page)),A('t.sbox','t.sbox+1')
        ])]),A('t.stile','t.stile+1')
      ])])
    ];
    return If(`v.dh${ownerIndex}>0`,broad?[broad.nodes,supportBounds,If(broad.any,nodes)]:nodes);
  });
}
