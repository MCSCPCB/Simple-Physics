import type { DeformableScene, Tet } from './deformable-geometry';
import type { Vec3 } from '../types/physics';

export type Attachment = { ids: number[]; weights: number[] };
const sub=(a:number[],b:number[])=>a.map((v,k)=>v-b[k]);
const dot=(a:number[],b:number[])=>a.reduce((s,v,k)=>s+v*b[k],0);
const cross=(a:number[],b:number[])=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];

/** Ten Minute Physics #12: bind once in the rest tetrahedron; runtime needs
 * only four weighted positions. Negative weights preserve an external sheet's
 * offset (and rigid/affine motion), rather than snapping it onto the volume. */
export function bindToTets(scene:DeformableScene,rest:Vec3,tets:Tet[]):Attachment {
  let best:Attachment|undefined,score=Infinity,centerDistance=Infinity;
  for(const tet of tets){
    const positions=tet.ids.map(i=>scene.points[i].rest),base=positions[3];
    const a=sub(positions[0],base),b=sub(positions[1],base),c=sub(positions[2],base),p=sub(rest,base);
    const determinant=dot(a,cross(b,c));
    if(Math.abs(determinant)<1e-12)continue;
    const weights=[dot(p,cross(b,c))/determinant,dot(a,cross(p,c))/determinant,dot(a,cross(b,p))/determinant];
    weights.push(1-weights.reduce((s,v)=>s+v,0));
    const outside=Math.max(0,...weights.map(w=>-w));
    const distance=rest.reduce((s,v,k)=>s+(v-positions.reduce((sum,q)=>sum+q[k],0)/4)**2,0);
    if(outside<score-1e-10||Math.abs(outside-score)<=1e-10&&distance<centerDistance){
      best={ids:tet.ids.slice(),weights};score=outside;centerDistance=distance;
    }
  }
  if(!best)throw new Error('附着目标中没有有效的体积软体单元。');
  return best;
}

/** Dependency order is compiled once, never searched in Molang. */
export function attachmentOrder(scene:DeformableScene):number[] {
  const dependencies=scene.owners.map(()=>new Set<number>());
  for(const point of scene.points)if(point.attachment&&!point.passive){
    for(const id of point.attachment.ids)dependencies[point.owner].add(scene.points[id].owner);
  }
  const visiting=new Set<number>(),visited=new Set<number>(),order:number[]=[];
  const visit=(owner:number)=>{
    if(visiting.has(owner))throw new Error('软体附着不能指向自身或形成循环；请使用单向的附着关系。');
    if(visited.has(owner))return;
    visiting.add(owner);dependencies[owner].forEach(visit);visiting.delete(owner);visited.add(owner);order.push(owner);
  };
  scene.owners.forEach((_,i)=>visit(i));
  return order;
}
