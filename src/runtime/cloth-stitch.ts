import type { Vec3 } from '../types/physics';
import type { DeformableScene } from './deformable-geometry';

export type ClothPanel = {
  bone: string;
  cube: number;
  halfThickness: number;
  // Rows of point indices in the authored U/V directions.
  grid: number[][];
};
export type StitchTarget = { id: number; weight: number };
export type SurfaceStitch = { point: number; targets: StitchTarget[]; owner: number; stiffness: number };

const sub = (a: Vec3,b: Vec3): Vec3 => [a[0]-b[0],a[1]-b[1],a[2]-b[2]];
const dot = (a: Vec3,b: Vec3) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const unit = (a: Vec3): Vec3 => {
  const d=Math.hypot(...a);
  return [a[0]/d,a[1]/d,a[2]/d];
};
const eps=1e-6;
const tolerance=.05;

// Each boundary has a tangent and an axis pointing *into* its own panel.
// These are evaluated in the bind pose, before any reference-shape edits.
function boundaries(panel:ClothPanel, positions:Vec3[]) {
  const rows=panel.grid,cols=rows[0].map((_,i)=>rows.map(row=>row[i]));
  return [rows,[...rows].reverse(),cols,[...cols].reverse()].map(grid=>{
    const edge=grid[0],start=positions[edge[0]],end=positions[edge[edge.length-1]];
    const along=sub(end,start),across=sub(positions[grid[grid.length-1][0]],start);
    return {grid,start,end,tangent:unit(along),inward:unit(across),
      span:Math.hypot(...along),depth:Math.hypot(...across),half:panel.halfThickness};
  });
}
type Boundary=ReturnType<typeof boundaries>[number];

function match(a:Boundary,b:Boundary) {
  if(Math.abs(dot(a.tangent,b.tangent))<.99999)return;
  const delta=sub(b.start,a.start),x=dot(delta,a.tangent),y=dot(sub(b.end,a.start),a.tangent);
  const shared=Math.min(a.span,Math.max(x,y))-Math.max(0,Math.min(x,y));
  // A corner contact or a tiny sliver does not establish a shared edge.
  if(shared<.25*Math.min(a.span,b.span))return;
  const cosine=dot(a.inward,b.inward),da=dot(delta,a.inward),db=-dot(delta,b.inward);
  if(cosine<-.99999){
    // Coplanar adjoining strips may overlap slightly to hide animation gaps.
    // Reject stacked layers and deep overlaps, even when some vertices coincide.
    const offset=Math.sqrt(Math.max(0,dot(delta,delta)-x*x-da*da));
    const depth=Math.min(a.depth,b.depth);
    if(offset>Math.min(tolerance,Math.min(a.half,b.half)+.005) ||
      Math.min(da,db)<-Math.min(tolerance,.05*depth) || Math.max(da,db)>.25*depth)return;
    return {overlap:Math.max(da,db)>tolerance};
  }
  if(cosine>.99999)return;
  // Folded panels: solve for the intersection of the two midplanes.
  // Its distance to each boundary is limited by the *other* sheet's thickness.
  // Near a flat fold the intersection test alone admits gaps scaling as
  // 1/sin(angle). The two edges must also be within physical reach.
  if(dot(delta,delta)-x*x>(a.half+b.half+.02)**2)return;
  const sin=Math.sqrt(1-cosine*cosine);
  if(Math.abs(da+cosine*db)>(b.half+.01)*sin ||
     Math.abs(db+cosine*da)>(a.half+.01)*sin)return;
  return {overlap:false};
}

function sample(b:Boundary,p:Vec3,overlap:boolean):StitchTarget[] {
  const offset=sub(p,b.start),along=dot(offset,b.tangent);
  if(along < -eps || along>b.span+eps)return [];
  const targets:StitchTarget[]=[];
  const split=(value:number,count:number)=>{
    const t=Math.min(1,Math.max(0,value))*(count-1),i=Math.floor(t),f=t-i;
    if(f<eps)return [[i,1]];
    if(f>1-eps)return [[i+1,1]];
    return [[i,1-f],[i+1,f]];
  };
  const u=split(along/b.span,b.grid[0].length);
  const v=split(overlap?dot(offset,b.inward)/b.depth:0,b.grid.length);
  for(const [j,w] of v)for(const [i,s] of u)targets.push({id:b.grid[j][i],weight:w*s});
  return targets;
}

export function stitchCloth(scene:DeformableScene, owner:number, panels:ClothPanel[], positions:Vec3[]) {
  const {cloth:c,seams}=scene.owners[owner].config;
  if(!c.autoStitch||panels.length<2)return;
  const edges=panels.map(panel=>boundaries(panel,positions));
  const stiffness=Math.max(c.stiffness.tension,c.stiffness.compression,120);
  const damping=Math.max(c.damping.tension,c.damping.compression,5);
  const pair=(a:string,b:string)=>a<b?`${a}/${b}`:`${b}/${a}`;
  const used=new Set(seams.map(s=>pair(s.a,s.b)));
  // A welded grid edge should bend like an interior grid line. Connect the
  // first rows on either side, using the authored rest shape (including folds).
  // Do not bridge offset overlaps or invent a neighbour at a T-junction.
  function bend(a:Boundary,b:Boundary,point:number,other:number) {
    if(!c.stiffness.bending&&!c.damping.bending)return;
    const ia=a.grid[1][a.grid[0].indexOf(point)],ib=b.grid[1][b.grid[0].indexOf(other)];
    if(ia===undefined||ib===undefined)return;
    const x=scene.points[ia],y=scene.points[ib];
    const length=Math.hypot(...sub(x.rest,y.rest))*(1-c.shrinkFactor);
    if(length<eps)return;
    const k=c.stiffness.bending*(x.stiffness+y.stiffness)/2;
    const d=c.damping.bending*(x.damping+y.damping)/2;
    scene.seamBends.push({owner,a:ia,b:ib,length,pull:k,push:k,damping:d,compressionDamping:d});
  }
  function bind(a:Boundary,b:Boundary,overlap:boolean) {
    for(const point of a.grid[0]){
      const targets=sample(b,positions[point],overlap);
      if(!targets.length)continue;
      if(targets.length===1){
        const other=targets[0].id,key=pair(scene.points[point].key,scene.points[other].key);
        if(used.has(key))continue;
        used.add(key);
        scene.links.push({owner,a:point,b:other,autoStitch:true,folded:Math.abs(dot(a.inward,b.inward))<eps,
          length:0,pull:stiffness,push:stiffness,
          damping,compressionDamping:damping});
        if(!overlap)bend(a,b,point,other);
      }else{
        scene.stitches.push({owner,point,targets,stiffness});
      }
    }
  }
  for(let i=0;i<edges.length;i++)for(let j=i+1;j<edges.length;j++){
    for(const a of edges[i])for(const b of edges[j]){
      const hit=match(a,b);
      if(!hit)continue;
      // Sample both sides: the denser grid may change along a join, and both
      // ends of an overlapping strip must follow the opposite surface.
      bind(a,b,hit.overlap);
      bind(b,a,hit.overlap);
    }
  }
}

/** Compile exact shared vertices without changing authored point keys, pin
 * painting or the helper mesh. Duplicate samples are display-only aliases;
 * a joined edge behaves like the interior of a single cloth grid. */
export function weldCloth(scene:DeformableScene):DeformableScene {
  // A fixed corner where two panels meet identifies a folded garment. Leave
  // ordinary flat sheets, overlapping panels and loose seams on springs.
  const folded=new Set<number>();
  for(const {owner,folded:corner,a,b} of scene.links){
    if(!corner)continue;
    const p=scene.points[a],q=scene.points[b];
    if(p.top&&q.top&&p.pin===1&&q.pin===1&&p.bone===q.bone&&!p.attachment&&!q.attachment&&
       Math.hypot(...sub(p.rest,q.rest))<=eps)folded.add(owner);
  }
  if(!folded.size)return scene;
  const parent=scene.points.map((_,i)=>i);
  const root=(i:number):number=>parent[i]===i?i:parent[i]=root(parent[i]);
  let changed=false;
  for(const link of scene.links){
    if(!link.autoStitch||!folded.has(link.owner))continue;
    const a=root(link.a),b=root(link.b),p=scene.points[a],q=scene.points[b];
    if(a===b||p.attachment||q.attachment||p.bone!==q.bone||p.pin!==q.pin||
       p.mass!==q.mass||p.radius!==q.radius||p.stiffness!==q.stiffness||p.damping!==q.damping||
       Math.hypot(...sub(p.rest,q.rest))>eps)continue;
    parent[b]=a;changed=true;
  }
  if(!changed)return scene;
  const remap=({a,b,...link}:DeformableScene['links'][number])=>({...link,a:root(a),b:root(b)});
  // Two source borders become a single grid edge. A spring duplicated
  // by that weld should neither stiffen the crease nor run twice per
  // iteration. Keep manual seams and distinct material settings intact.
  const unique=(links:DeformableScene['links'],bends=false)=>{
    const seen=new Set<string>();
    return links.map(remap).filter(l=>{
      if(l.a===l.b)return false;
      if(!folded.has(l.owner)||(!bends&&!l.structural))return true;
      const key=[Math.min(l.a,l.b),Math.max(l.a,l.b),l.length,l.pull,l.push,l.damping,l.compressionDamping].join(':');
      if(seen.has(key))return false;
      seen.add(key);
      return true;
    });
  };
  return {...scene,
    points:scene.points.map((p,i)=>root(i)===i?p:{...p,passive:true,attachment:{ids:[root(i)],weights:[1]}}),
    links:unique(scene.links),
    seamBends:unique(scene.seamBends,true),
    stitches:scene.stitches.map(s=>({...s,point:root(s.point),targets:s.targets.map(t=>({...t,id:root(t.id)}))})),
    tiles:scene.tiles.map(t=>({...t,ids:t.ids.map(root)}))
  };
}

/** Check paths to pins once, when building the scene. Removing each possible
 * support in turn also catches a whole chain dangling from a single corner. */
export function clothWarnings(scene:DeformableScene,owner:number,panels:ClothPanel[]) {
  const {config,bone}=scene.owners[owner];
  const warning=(text:string)=>({groupUuid:config.groupUuid,message:`${bone}：${text}`});
  const pieces=panels.map(p=>p.grid.flat());
  const panelOf=new Map<number,number>();
  pieces.forEach((ids,k)=>ids.forEach(id=>panelOf.set(id,k)));
  const pins=[...panelOf.keys()].filter(i=>scene.points[i].pin>0);
  if(!pins.length)return [warning('整组布料没有钉固点，将自由运动。')];
  const supports=new Set(pins);
  const graph=scene.points.map(()=>[] as number[]);
  function connect(a:number,b:number){
    graph[a].push(b);graph[b].push(a);
    if(panelOf.get(a)!==panelOf.get(b)){supports.add(a);supports.add(b);}
  }
  for(const link of scene.links)if(link.owner===owner&&(link.pull||link.push))connect(link.a,link.b);
  for(const stitch of scene.stitches)if(stitch.owner===owner)
    for(const {id} of stitch.targets)connect(stitch.point,id);
  function reach(skip=-1){
    const seen=new Set(pins.filter(i=>i!==skip));
    for(const id of seen)for(const next of graph[id])if(next!==skip)seen.add(next);
    return pieces.map(ids=>ids.some(id=>seen.has(id)));
  }
  const attached=reach(),weak=new Set<number>();
  for(const id of supports)reach(id).forEach((ok,k)=>{if(!ok&&attached[k])weak.add(k);});
  return panels.flatMap((p,k)=>{
    const name=`${p.bone} 的第 ${p.cube+1} 个方块`;
    if(!attached[k])return [warning(`${name} 未连接到钉固点，可能脱落。`)];
    return weak.has(k)?[warning(`${name} 仅靠一个点悬挂，可能翻转。`)]:[];
  });
}
