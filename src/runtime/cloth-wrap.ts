import type { DeformableScene } from './deformable-geometry';
import { boneFrames, toLocal } from './ragdoll/rig.js';
import { conjugate, cross, dot, modelRotation, rotate, scale, sub } from './ragdoll/core/math.mjs';
import { A, If, axes } from './ragdoll/core/expression.mjs';
import { interactsWithCollider } from './surface-collision';

const num=(v:number)=>String(Math.round(v*1e8)/1e8);
const unit=(v:number[])=>scale(v,1/Math.max(1e-8,Math.hypot(...v)));
type Face={box:number;axis:number;sign:number;gap:number;slack:number};
type Column={id:number;pin:number;length:number;down:number[];out:number[];faces:Face[]};

// Bind the *material* side once, not the nearest side of a deformed quad.
// Two sides of a welded corner can share one particle without asking it
// to escape through opposite box faces. Do not use model or bone names.
function bind(scene:DeformableScene,owner:number,mass:(number|string)[]) {
  const {points,colliders,sourceGeometry}=scene;
  const tiles=scene.tiles.filter(t=>t.owner===owner);
  if(!tiles.length||!colliders.length||!points.some(p=>p.owner===owner&&p.passive))return;
  const frames=boneFrames(sourceGeometry);
  const pivot=new Map(sourceGeometry.bones.map(b=>[b.name,b.pivot??[0,0,0]]));
  const above=new Map<number,number>();
  for(const {ids:[a,b,c,d]} of tiles){
    if((above.has(c)&&above.get(c)!==a)||(above.has(d)&&above.get(d)!==b))return;
    above.set(c,a);above.set(d,b);
  }
  const top=(id:number)=>{
    for(let j=0;j<points.length&&mass[id]!==0&&above.has(id);j++)id=above.get(id)!;
    return id;
  };
  const columns=new Map<string,Column>(),boxes=new Set<number>();
  const anchor=points[top(tiles[0].ids[0])].bone;
  const parent=frames.get(anchor);
  for(const {ids} of tiles){
    const [a,b,c]=ids.map(i=>points[i].rest);
    const normal=unit(cross(sub(b,a),sub(c,a)));
    const pins=ids.map(top);
    if(pins.some(i=>mass[i]!==0||!points[i].top||points[i].attachment||points[i].bone!==anchor)||
      ids.some(i=>typeof mass[i]!=='number'||points[i].attachment||(!points[i].top&&!mass[i])))return;
    const faces:Face[]=[];
    for(const [j,box] of colliders.entries()){
      if(!interactsWithCollider(scene,owner,j)||box.kind==='sphere'||box.kind==='capsule')continue;
      const frame=frames.get(box.bone),inv=conjugate(modelRotation(box.rotation));
      const local=(id:number)=>rotate(inv,sub(sub(toLocal(frame,points[id].rest),pivot.get(box.bone)),box.center));
      const direction=rotate(inv,rotate(conjugate(frame.q),normal));
      const axis=direction.findIndex((x:number)=>Math.abs(x)>.99999);
      if(axis<0)continue;
      const coords=[...ids,...pins].map(local);
      const sign=Math.sign(coords[0][axis]),gap=sign*coords[0][axis]-box.half[axis];
      if(gap< -1e-5||gap>box.half[axis])continue;
      // A sliver of padding past a joint must not bind the entire adjacent
      // strip. Shared edge vertices still see both sides of the joint.
      const across=unit(sub(coords[1],coords[0]));
      if(!across.some((x:number)=>Math.abs(x)>.99999))continue;
      const along=coords.map(p=>dot(p,across)),r=dot(box.half,across.map(Math.abs));
      const width=Math.max(...along)-Math.min(...along);
      if(box.half.some((h,k)=>k!==axis&&Math.abs(across[k])<.001&&
        (coords.every(p=>p[k]>h)||coords.every(p=>p[k]<-h))))continue;
      const overlap=Math.min(r,Math.max(...along))-Math.max(-r,Math.min(...along));
      if(overlap<-.001)continue;
      const slack=overlap<.15*Math.min(2*r,width) ? .10*width : 0;
      faces.push({box:j,axis,sign,gap,slack});
    }
    if(!faces.length)return;
    for(const face of faces){
      boxes.add(face.box);
      const f=colliders[face.box],v=[0,0,0];v[face.axis]=face.sign;
      const outward=rotate(frames.get(f.bone).q,rotate(modelRotation(f.rotation),v));
      const out=rotate(conjugate(parent.q),outward);
      for(const [k,id] of ids.entries()){
        if(mass[id]===0)continue;
        const pin=pins[k],delta=sub(points[id].rest,points[pin].rest);
        if(Math.hypot(...delta)<1e-6||Math.abs(dot(unit(delta),normal))>1e-5)return;
        const key=`${id}:${out.map(num).join(',')}`;
        if(!columns.has(key))columns.set(key,{id,pin,out,down:rotate(conjugate(parent.q),unit(delta)),
          length:Math.hypot(...delta),faces:[]});
        const col=columns.get(key)!;
        const existing=col.faces.find(t=>t.box===face.box);
        if(!existing)col.faces.push({...face});
        else existing.slack=Math.min(existing.slack,face.slack);
      }
    }
  }
  const groups=new Map<number,Column[]>();
  for(const col of columns.values()){
    if(!groups.has(col.id))groups.set(col.id,[]);
    groups.get(col.id)!.push(col);
  }
  // Only replace SAT for boxes actually surrounded by the material. A
  // single plane or a loose box near the hem is not a garment support.
  const surrounded=new Set<number>();
  for(const group of groups.values()){
    if(group.length===1)continue;
    const [a,b]=group;
    if(group.length!==2||Math.abs(dot(a.out,b.out))>1e-5)return;
    for(const f of a.faces)if(b.faces.some(g=>g.box===f.box))surrounded.add(f.box);
  }
  if(boxes.size&&surrounded.size===boxes.size)return {groups,boxes};
}

export function bindWrap(scene:DeformableScene,owner:number,mass:(number|string)[]) {
  const {cloth,interactions}=scene.owners[owner].config;
  if(!cloth.enabled||!cloth.autoStitch||!cloth.collisions.enabled||!cloth.collisions.objectCollisions||
     interactions.maxCorrection||scene.stitches.some(s=>s.owner===owner)||
     scene.links.some(l=>l.owner===owner&&l.autoStitch))return;
  const binding=bind(scene,owner,mass);
  if(!binding)return;
  // A short closed band around one local box has only one movable rim.
  // It can slide/shear as a unit without twisting individual corners into
  // the box. Don't impose this constraint on open strips or long tubes.
  const cols=[...binding.groups.values()],box=[...binding.boxes][0];
  const {down,length,pin}=cols[0][0],anchor=scene.points[pin].bone;
  const c=scene.colliders[box];
  const axial=down.findIndex(x=>Math.abs(x)>.99999);
  const ring=cols.length===4&&binding.boxes.size===1&&axial>=0&&length<=2*Math.min(...c.half)&&
    c.bone===anchor&&c.rotation.every(x=>Math.abs(x)<1e-6)&&
    cols.every(pair=>pair.length===2&&pair.every(col=>
      Math.abs(col.length-length)<1e-6&&dot(col.down,down)>.99999&&
      col.faces.length===1&&col.faces[0].axis!==axial&&col.faces[0].gap>scene.points[col.id].radius))&&
    new Set(cols.flat().map(col=>`${col.faces[0].axis}:${col.faces[0].sign}`)).size===4;
  return {...binding,ring};
}

export function wrapContacts(scene:DeformableScene,owner:number,boneIndex:Map<string,number>,mass:(number|string)[]) {
  const binding=bindWrap(scene,owner,mass);
  if(!binding)return;
  const {cloth}=scene.owners[owner].config;
  const {groups,boxes}=binding;
  const xyz=axes as string[];
  const ids=[...groups.keys()];
  const columns=[...groups.values()].flat();
  const hidden=(j:number)=>`v.dfh${boneIndex.get(scene.colliders[j].bone)}`;
  const visible=(faces:Face[])=>faces.map(f=>`!${hidden(f.box)}`).join('||');
  const dir=(b:number,v:number[],r:number)=>{
    const terms=v.flatMap((x,j)=>{
      if(Math.abs(x)<1e-8)return [];
      const a=`v.dfr${b}${r}${j}`;
      return [num(x)==='1'?a:num(x)==='-1'?`-${a}`:`${num(x)}*${a}`];
    });
    return terms.length===1?terms[0]:`(${terms.join('+')||'0'})`;
  };
  // Fit the free rim in the support's current frame. Store only relative
  // displacements at fixed steps: extrapolating the world-space chord of
  // a rotating arm would push the band through its support at high FPS.
  const rim=(live:boolean)=>{
    const box=[...boxes][0],{pin,length,down}=columns[0];
    const b=boneIndex.get(scene.points[pin].bone)!;
    const axis=(r:number,j:number)=>`v.dcr${box}${r}${j}`;
    const offset=(j:number)=>`v.drim${owner}_${j}`;
    const solved=xyz.map(k=>A('t.delta'+k,`(${ids.map(id=>
      `v.dp${id}${k}-v.dp${groups.get(id)![0].pin}${k}`).join('+')})*0.25`));
    const clamp=xyz.map((_,j)=>{
      const gap=(sign:number)=>Math.min(...columns.filter(c=>c.faces[0].axis===j&&c.faces[0].sign===sign)
        .map(c=>c.faces[0].gap-scene.points[c.id].radius));
      const axial=Math.abs(down[j])>.99999,center=down[j]*length*(1-cloth.shrinkFactor);
      const lo=axial?center-.1*length:-gap(1),hi=axial?center+.1*length:gap(-1);
      return A(offset(j),`math.clamp(${xyz.map((k,r)=>`t.delta${k}*${axis(r,j)}`).join('+')},${num(lo)}*v.dfs${b},${num(hi)}*v.dfs${b})`);
    });
    return If(`!${hidden(box)}`,[
      live?If('v.dreset',down.map((d,j)=>A(offset(j),`${num(length*d)}*v.dfs${b}`))):[solved,clamp],
      xyz.map((k,r)=>[
        A('t.span',xyz.map((_,j)=>`${axis(r,j)}*${offset(j)}`).join('+')),
        ids.map(id=>A(`v.${live?'dwp':'dp'}${id}${k}`,
          `v.${live?'dlive':'dp'}${groups.get(id)![0].pin}${k}+t.span`))
      ])
    ]);
  };
  const project=(live:boolean)=>{
    if(binding.ring)return rim(live);
    const p=(i:number,k:string)=>`v.${live?'dwp':'dp'}${i}${k}`;
    // Hard pins and box frames don't move during solver iterations. Build
    // the permitted intervals once for this substep (or live render pose).
    // Only the free point and its projections depend on previous contacts.
    const constants=new Map<string,string>(),setup:any[]=[];
    const shared=(expr:string)=>{
      if(!constants.has(expr)){
        const key=`v.dwrap${owner}_c${constants.size}`;
        constants.set(expr,key);setup.push(A(key,expr));
      }
      return constants.get(expr)!;
    };
    const dot=(a:string[],value:(k:string,r:number)=>string)=>xyz.map((k,r)=>`${value(k,r)}*(${a[r]})`).join('+');
    const solve=columns.map(col=>{
      const {id,pin,out,down,length,faces}=col;
      const b=boneIndex.get(scene.points[pin].bone)!;
      const root=(k:string)=>live?`v.dlive${pin}${k}`:p(pin,k);
      const radius=scene.points[id].radius;
      const m=xyz.map((_,r)=>dir(b,out,r)),d=xyz.map((_,r)=>dir(b,down,r));
      const u=xyz.map((_,r)=>dir(b,cross(out,down),r));
      const delta=(k:string)=>`(${p(id,k)}-${root(k)})`;
      const move=(axis:string[],amount='t.wpush')=>xyz.map((k,r)=>A(p(id,k),`${p(id,k)}+${axis[r]}*${amount}`));
      const gap=Math.min(.12*length,Math.max(0,Math.min(...faces.map(f=>f.gap))-radius));
      const wl=shared(`${num(length*(1-cloth.shrinkFactor))}*v.dfs${b}`);
      const lower=shared(`0.64*${wl}`),upper=shared(`1.025*${wl}`);
      const limit=shared(`${num(.065*length)}*v.dfs${b}`);
      let floor=shared(`-${num(gap)}*v.dfs${b}`),cap=shared(`0.21*${wl}`);
      const supports=faces.map(({box:j,axis,sign,slack})=>{
        const normal=xyz.map((_,r)=>`${sign<0?'-':''}v.dcr${j}${r}${axis}`);
        const ws=shared(`-(${dot(d,(_,r)=>normal[r])})`),cos=shared(dot(m,(_,r)=>normal[r]));
        const active=shared(`!${hidden(j)}&&${ws}>=-0.00001&&${cos}>-0.34`);
        // Past perpendicular release the support over an arc, without
        // reversing the direction of the normal response.
        const wc=shared(`math.max(0,${cos})`);
        const offset=shared(`${dot(normal,k=>`(${root(k)}-v.dct${j}${k})`)}-v.dch${j}${xyz[axis]}+(${num(slack-radius)})*v.dfs${b}`);
        const wh=shared(`${cos}<0?${offset}-3*${cos}*${wl}:${offset}`);
        const min=shared(`(0.8-0.32*${ws}*${ws})*${wl}`);
        // Intersect the moving plane with the minimum-length tether.
        // Preserve the running interval and contact order at shared corners.
        floor=shared(`${active}&&${wh}<${min}*${ws}?math.max(${floor},${ws}*math.sqrt(math.max(0,${min}*${min}-${wh}*${wh}))-${wc}*${wh}):${floor}`);
        cap=shared(`${active}?math.max(${cap},${floor}+0.125*${wl}):${cap}`);
        return If(active,[
          A('t.wpush',`math.clamp(t.wr,${floor},${cap})-t.wr`),
          If('t.wpush!=0',[move(m),A('t.wr','t.wr+t.wpush')]),
          A('t.wdist',`${wh}+${dot(normal,delta)}`),
          If('t.wdist<0',[
            A('t.wpush',`math.min(-t.wdist*${wc},${cap}-t.wr)`),move(m),A('t.wr','t.wr+t.wpush'),
            A('t.wpush',`math.max(-${wl},math.min(0,(t.wdist+t.wpush*${wc})/math.max(0.1,${ws})))`),move(d)
          ])
        ]);
      });
      return If(visible(faces),[
        // Limit lateral drift on a single face. At a shared corner that
        // axis is the adjacent panel's normal; its contact takes precedence.
        groups.get(id)!.length===1?[
          A('t.width',dot(u,delta)),
          A('t.wgrow',`math.clamp(t.width,-${limit},${limit})-t.width`),
          If('t.wgrow!=0',move(u,'t.wgrow'))
        ]:[],
        // The lining stays outside the wearer's rest envelope even when
        // the box swings away. The other side is free to billow outward.
        A('t.wr',dot(m,delta)),
        // Bound the whole column, not only the last neighbour link. With
        // several rows, a landing can otherwise stretch the already-solved
        // top row by the sum of all corrections below it. Apply once before
        // either face projects the corner, so contact still has priority.
        groups.get(id)![0]===col?[
          A('t.wspan',dot(d,delta)),
          A('t.wpush',`math.clamp(t.wspan,${lower},${upper})-t.wspan`),
          If('t.wpush!=0',move(d))
        ]:[],
        // Free billow is bounded by the tether, not by a fixed model size.
        // A moving support can raise the bound to make room for contact.
        supports,
        A('t.wpush',`math.clamp(t.wr,${floor},${cap})-t.wr`),If('t.wpush!=0',move(m)),
        A('t.walong',dot(d,delta)),
        If('t.walong<0',move(d,'(-t.walong)'))
      ]);
    });
    return [live?setup:If('!v.diteration',setup),solve,
    // Both normals share the same downward coordinate. Expand the fold
    // after both contacts, so a rising edge cannot collapse to a line.
    columns.filter(c=>groups.get(c.id)!.length>1).map(({id,pin,out,down,length,faces})=>{
      const b=boneIndex.get(scene.points[pin].bone)!;
      const root=(k:string)=>live?`v.dlive${pin}${k}`:p(pin,k);
      const m=xyz.map((_,r)=>dir(b,out,r)),d=xyz.map((_,r)=>dir(b,down,r));
      return If(visible(faces),[
        xyz.map(k=>A('t.wv'+k,`${p(id,k)}-${root(k)}`)),
        A('t.wpush',`0.26*(${num(.80*length)}*v.dfs${b}-(${dot(d,k=>'t.wv'+k)}))-(${dot(m,k=>'t.wv'+k)})`),
        If('t.wpush>0',xyz.map((k,r)=>A(p(id,k),`${p(id,k)}+${m[r]}*t.wpush`)))
      ]);
    })];
  };
  // Accumulate only the displacement from contact, across all iterations.
  // Subtracting the entire correction when a spring has already cancelled
  // it would give a stationary contact a growing inward velocity. Limit the
  // outgoing part once, relative to the moving anchor, after the last pass.
  const solve=[
    ids.map(i=>xyz.map(k=>A(`v.dwpre${i}${k}`,`v.dp${i}${k}`))),
    project(false),
    ids.map(i=>xyz.map(k=>A(`v.dwkick${i}${k}`,
      `(v.diteration?v.dwkick${i}${k}:0)+(v.dp${i}${k}-v.dwpre${i}${k})`)))
  ];
  const limitVelocity=ids.map(i=>{
    const pin=groups.get(i)![0].pin;
    const kick=(k:string)=>`v.dwkick${i}${k}`;
    return [
      A('t.wlen',xyz.map(k=>`${kick(k)}*${kick(k)}`).join('+')),
      If('t.wlen>0',[
        A('t.wfactor',`math.clamp((${xyz.map(k=>`(v.dp${i}${k}-v.dq${i}${k}-v.dp${pin}${k}+v.dq${pin}${k})*${kick(k)}`).join('+')})/math.max(t.wlen,0.0000001),0,1)`),
        xyz.map(k=>A(kick(k),`t.wfactor*${kick(k)}`))
      ])
    ];
  });
  return {boxes,ids,solve,limitVelocity,live:project(true)};
}
