import type { Geometry, RigidScene } from './rigid';
import type { BoneBinding } from '../state/document';
import { clone, normalizeDocument } from '../state/document';
import type { PhysicsProjectDocument, Vec3, GroupPhysicsData } from '../types/physics';
import { boneFrames, toWorld, toLocal } from './ragdoll/rig.js';
import { modelRotation, rotate, add, sub } from './ragdoll/core/math.mjs';
import { validateFields } from './fields';
import { rigidCollisionShapes } from './collision-shapes';

export type Point = { rest: Vec3; local: Vec3; bone: string; owner: number; mass: number; pin: number; radius: number };
export type Link = { a: number; b: number; length: number; pull: number; push: number; damping: number; compressionDamping: number; owner: number };
export type Tet = { ids: number[]; volume: number; owner: number };
export type Tile = { ids: number[]; width: number; height: number; pivot: Vec3; bones: string[]; owner: number; cube: any };
export type Collider = { bone: string; center: Vec3; half: Vec3; rotation: Vec3; friction: number; damping: number; kind?: string };
export interface DeformableScene {
  kind: 'deformable';
  document: PhysicsProjectDocument; sourceGeometry: Geometry; geometry: Geometry;
  bindings: BoneBinding[]; points: Point[]; links: Link[]; tets: Tet[]; tiles: Tile[];
  owners: Array<{ bone: string; config: GroupPhysicsData; iterations: number }>;
  colliders: Collider[]; hiddenBones: Set<string>; client: any;
  rigid?: RigidScene;
}

// Coordinates at UV (0,0), (1,0), (0,1), (1,1) in an unrotated Bedrock cube.
// Bedrock's east/west names follow Blockbench's mirrored X axis. Up/down UVs
// are reversed by its Bedrock codec, unlike the four vertical faces.
export const FACES: Record<string, { normal: Vec3; corners: Vec3[] }> = {
  north: { normal: [0, 0, -1], corners: [[0,1,0],[1,1,0],[0,0,0],[1,0,0]] },
  south: { normal: [0, 0, 1], corners: [[1,1,1],[0,1,1],[1,0,1],[0,0,1]] },
  east: { normal: [-1, 0, 0], corners: [[0,1,1],[0,1,0],[0,0,1],[0,0,0]] },
  west: { normal: [1, 0, 0], corners: [[1,1,0],[1,1,1],[1,0,0],[1,0,1]] },
  up: { normal: [0, 1, 0], corners: [[0,1,1],[1,1,1],[0,1,0],[1,1,0]] },
  down: { normal: [0, -1, 0], corners: [[0,0,0],[1,0,0],[0,0,1],[1,0,1]] }
};
const dot = (a: number[], b: number[]) => a.reduce((sum, n, i) => sum + n * b[i], 0);
const cross = (a: number[], b: number[]): Vec3 => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
const scale = (p: number[], s: number) => p.map(n => n*s) as Vec3;
const distance = (a: number[], b: number[]) => Math.hypot(...sub(a,b));
const round = (n: number) => Math.round(n*1e9)/1e9;

export function cubeFaces(cube: any, bone: any = {}): Record<string, any> {
  if (!Array.isArray(cube.uv)) return clone(cube.uv ?? {});
  // Bedrock's box UV layout uses Blockbench's size(undefined, true), i.e.
  // floor(size + epsilon); physical dimensions still retain their fractions.
  const [x,y,z] = cube.size.map((n:number)=>Math.floor(n+1e-7)), [u,v] = cube.uv;
  const faces: Record<string, any> = {
    east: { uv: [u,v+z], uv_size: [z,y] }, west: { uv: [u+z+x,v+z], uv_size: [z,y] },
    north: { uv: [u+z,v+z], uv_size: [x,y] }, south: { uv: [u+2*z+x,v+z], uv_size: [x,y] },
    up: { uv: [u+z,v], uv_size: [x,z] }, down: { uv: [u+z+x,v+z], uv_size: [x,-z] }
  };
  if (cube.mirror ?? bone.mirror) {
    Object.values(faces).forEach(f => { f.uv[0] += f.uv_size[0]; f.uv_size[0] *= -1; });
    [faces.east, faces.west] = [faces.west, faces.east];
  }
  return faces;
}

/** Slice in face coordinates, including signed UV sizes and 90° UV rotation. */
export function sliceFace(face: any, from: number[], to: number[], fallbackSize: number[]) {
  const rotation = face.uv_rotation ?? 0;
  if (![0,90,180,270].includes(rotation)) throw new Error('UV 旋转须为 0/90/180/270 度。');
  const map = ([u,v]: number[]) => rotation === 90 ? [v,1-u] : rotation === 180 ? [1-u,1-v] : rotation === 270 ? [1-v,u] : [u,v];
  const corners = [map(from), map([to[0],from[1]]), map([from[0],to[1]]), map(to)];
  const low = [0,1].map(k => Math.min(...corners.map(c=>c[k])));
  const high = [0,1].map(k => Math.max(...corners.map(c=>c[k])));
  const size = face.uv_size ?? fallbackSize;
  return { ...clone(face), uv: size.map((n:number,k:number)=>round(face.uv[k]+low[k]*n)),
    uv_size: size.map((n:number,k:number)=>round((high[k]-low[k])*n)) };
}

/** Compose a face's existing rotation/mirroring with a new tile orientation. */
export function remapFace(face:any,corners:number[][],fallbackSize:number[]) {
  const rotation=face.uv_rotation??0,size=face.uv_size??fallbackSize;
  if(![0,90,180,270].includes(rotation))throw new Error('UV 旋转须为 0/90/180/270 度。');
  const points=corners.map(([u,v])=>{
    const p=rotation===90?[v,1-u]:rotation===180?[1-u,1-v]:rotation===270?[1-v,u]:[u,v];
    return p.map((q,k)=>face.uv[k]+q*size[k]);
  });
  const [a,b,c]=points;
  const swapped=Math.abs(b[1]-a[1])>Math.abs(b[0]-a[0]);
  return {...clone(face),uv:(swapped?[a[0],b[1]]:a).map(round),
    uv_size:(swapped?[c[0]-a[0],a[1]-b[1]]:[b[0]-a[0],c[1]-a[1]]).map(round),uv_rotation:swapped?90:0};
}

export function createDeformableScene(input: PhysicsProjectDocument, source: Geometry, bindings: BoneBinding[], client: any = {}): DeformableScene {
  const document = normalizeDocument(input), geometry = clone(source), world = document.world;
  const names = new Map(bindings.map(b=>[b.uuid,b.name])), bones = new Map(source.bones.map(b=>[b.name,b]));
  if (new Set(source.bones.map(b=>b.name.toLowerCase())).size !== source.bones.length) throw new Error('骨骼名称不能重复。');
  if (world.unitsPerMeter !== 16 || world.substepsPerFrame > 3 || world.solverIterations > 12 || world.timeScale > 2) {
    throw new Error('世界设置超出支持范围：单位比例须为 16、子步数为 1–3、求解器迭代不超过 12、速率为 0–2。');
  }
  if(world.useGravity&&Math.hypot(...world.gravity)>100)throw new Error('柔体重力加速度上限为 100 m/s²。');
  if(source.bones.some(b=>b.name.includes("'")||/[\r\n]/.test(b.name)))throw new Error('骨骼名称不能包含单引号或换行。');
  const scene: DeformableScene = { kind:'deformable', document, sourceGeometry:clone(source), geometry, bindings,
    points:[], links:[], tets:[], tiles:[], owners:[], colliders:[], hiddenBones:new Set(), client };
  const frames = boneFrames(source);
  const localPoint = (bone: string, rest: Vec3) => sub(toLocal(frames.get(bone),rest),bones.get(bone)!.pivot ?? [0,0,0]) as Vec3;
  const used = new Set(source.bones.map(b=>b.name.toLowerCase()));
  const helper = () => { let i=used.size, n=''; do { n=`sp_deform_${i++}`; } while(used.has(n)); used.add(n); return n; };
  const errors: string[] = [];
  for (const g of Object.values(document.groups)) {
    const name = names.get(g.groupUuid), bone = name && bones.get(name);
    if (!bone) { errors.push(`找不到配置对应的骨骼：${g.groupUuid}`); continue; }
    if (g.rigidBody.enabled) errors.push(`${name}：刚体与柔体的双向耦合尚未接入，请分开预览/导出。`);
    if (g.collision.enabled) {
      const c=g.collision;
      if (g.cloth.enabled || g.softBody.enabled) errors.push(`${name}：柔体不能同时作为自身的动画碰撞体。`);
      if (c.stickiness || c.useSingleSided || c.overrideNormals || c.fieldAbsorption) errors.push(`${name}：暂不支持粘性、单面碰撞、覆盖法线与力场吸收。`);
      if(c.thicknessInner!==.2)errors.push(`${name}：暂不支持调整内厚度，请保持默认值 0.2。`);
      const cubes=bone.cubes ?? [];
      if(!cubes.length)errors.push(`${name}：动画碰撞体需要直接属于该组的方块。`);
      const colliderGeometry={...source,bones:[{...bone,parent:undefined,rotation:[0,0,0]}]};
      const shapes=rigidCollisionShapes(colliderGeometry,bone.name,new Set([bone.name]),c.shape==='auto_cubes'?'compound':c.shape,c.thicknessOuter*16,c);
      for(const shape of shapes) {
        scene.colliders.push({bone:bone.name,center:sub(shape.center,bone.pivot??[0,0,0]),half:shape.size.map((n:number)=>n/2) as Vec3,
          rotation:shape.rotation as Vec3,friction:c.friction,damping:c.damping,kind:shape.type});
      }
    }
    if (!g.cloth.enabled && !g.softBody.enabled) continue;
    const cloth=g.cloth.enabled, c=g.cloth, s=g.softBody;
    if (!bone.cubes?.length) { errors.push(`${name}：需要直接属于该组的方块；子组可以单独配置。`); continue; }
    if (cloth && c.sizeMode !== 'auto_from_group') errors.push(`${name}：暂不支持自定义布料尺寸，请使用自动尺寸。`);
    if (!cloth && (s.plasticity || s.useEdgeCollision || s.useFaceCollision || s.aerodynamicsType !== 'simple')) errors.push(`${name}：暂不支持塑性、边/面碰撞与升力模型。`);
    if (cloth && c.qualitySteps>12) errors.push(`${name}：布料品质步数最多为 12。`);
    if (cloth && c.edgePins.targetGroupUuid && !names.has(c.edgePins.targetGroupUuid)) errors.push(`${name}：钉固目标骨骼不存在。`);
    if(cloth)for(const id of c.pinZoneIds)if(!document.virtualObjects.some(v=>v.kind==='pin_zone'&&v.id===id))errors.push(`${name}：钉固区域 ${id} 不存在。`);
    const owner=scene.owners.length;
    scene.owners.push({bone:bone.name,config:g,iterations:Math.max(world.solverIterations,cloth?c.qualitySteps:1,cloth&&c.collisions.enabled?c.collisions.quality:1)});
    scene.hiddenBones.add(bone.name);
    geometry.bones.find(b=>b.name===bone.name)!.cubes=[];
    const pinBone=cloth ? (names.get(c.edgePins.targetGroupUuid) ?? bone.parent ?? bone.name) : bone.name;
    for(const cube of bone.cubes) {
      if(cube.inflate || bone.inflate) { errors.push(`${name}：请先应用方块膨胀，再生成柔体网格。`); continue; }
      const dimensions=cube.size as Vec3;
      if(dimensions.some(n=>n<0)) { errors.push(`${name}：方块尺寸不能为负。`); continue; }
      const axis=c.planeAxis==='auto' ? dimensions.indexOf(Math.min(...dimensions)) : c.planeAxis==='xy'?2:c.planeAxis==='yz'?0:1;
      const u=axis===0?2:0, v=axis===1?2:1;
      const counts=cloth ? [0,0,0].map((_,k)=>k===u?c.subdivisionsU:k===v?c.subdivisionsV:0)
        : [s.subdivisions,s.subdivisions,s.subdivisions];
      if((cloth && (!dimensions[u] || !dimensions[v])) || (!cloth && dimensions.some(n=>n<=0))) { errors.push(`${name}：布料需要非零宽高，体积软体需要三个非零尺寸。`); continue; }
      if(scene.points.length+(counts[0]+1)*(counts[1]+1)*(counts[2]+1)>256) { errors.push('每个模型最多 256 个柔体粒子，请降低细分数。'); continue; }
      const cubeQ=modelRotation(cube.rotation??[0,0,0]), cubePivot=cube.pivot??[0,0,0];
      const worldPoint=(p:number[])=>toWorld(frames.get(bone.name),add(cubePivot,rotate(cubeQ,sub(p,cubePivot)))) as Vec3;
      const ids=new Map<string,number>(), key=(p:number[])=>p.join(',');
      const vertex=(index:number[])=>{
        const coordinate=dimensions.map((n,k)=>cube.origin[k]+n*(counts[k]?index[k]/counts[k]:.5));
        const rest=worldPoint(coordinate), id=scene.points.length;
        const fu=index[u]/counts[u], fv=index[v]/counts[v], e=c.edgePins;
        let pin=cloth && (e.top&&fv>=1-e.depthRatio || e.bottom&&fv<=e.depthRatio || e.left&&fu<=e.depthRatio || e.right&&fu>=1-e.depthRatio ||
          e.topCorners&&fv>=1-e.depthRatio&&(fu<=e.depthRatio||fu>=1-e.depthRatio)) ? c.pinStiffness : 0;
        let target=pin?pinBone:bone.name;
        if (cloth) for(const zoneId of c.pinZoneIds) {
          const zone=document.virtualObjects.find(z=>z.kind==='pin_zone'&&z.id===zoneId&&z.enabled);
          if(!zone || zone.kind!=='pin_zone') continue;
          const parent=names.get(zone.parentGroupUuid), center=[-zone.position[0],zone.position[1],zone.position[2]];
          const local=parent?sub(toLocal(frames.get(parent),rest),bones.get(parent)!.pivot??[0,0,0]):rest;
          const r=modelRotation([-zone.rotation[0],-zone.rotation[1],zone.rotation[2]]);
          const relative=rotate([-r[0],-r[1],-r[2],r[3]],sub(local,center));
          const d=zone.shape==='sphere'?Math.hypot(...relative)-zone.radius
            : zone.shape==='capsule'?Math.hypot(relative[0],Math.max(0,Math.abs(relative[1])-zone.scale[1]/2),relative[2])-zone.radius
            : Math.max(...relative.map((n:number,k:number)=>Math.abs(n)-zone.scale[k]/2));
          const strength=zone.weight*(d<=0?1:Math.max(0,1-d/Math.max(zone.falloff,1e-6)));
          if(strength>pin) { pin=strength; target=names.get(zone.followGroupUuid)??parent??bone.name; }
        }
        scene.points.push({rest,local:localPoint(target,rest),bone:target,owner,mass:cloth?c.vertexMass:s.mass/((counts[0]+1)*(counts[1]+1)*(counts[2]+1)),
          pin,radius:cloth?Math.max(dimensions[axis]/2,c.collisions.distanceMin*16):0});
        ids.set(key(index),id); return id;
      };
      for(let z=0;z<=counts[2];z++)for(let y=0;y<=counts[1];y++)for(let x=0;x<=counts[0];x++)vertex([x,y,z]);
      const point=(p:number[])=>ids.get(key(p))!;
      const edges=new Set<string>();
      const link=(a:number,b:number,pull:number,push:number,damping:number,compressionDamping=damping)=>{
        const tag=[Math.min(a,b),Math.max(a,b)].join(':'); if(edges.has(tag))return; edges.add(tag);
        scene.links.push({a,b,length:distance(scene.points[a].rest,scene.points[b].rest)*(cloth?1-c.shrinkFactor:1+s.length/100),pull,push,damping,compressionDamping,owner});
      };
      const faceUV=cubeFaces(cube,bone);
      const makeTile=(indices:number[], width:number,height:number,mesh:any)=>{
        const pivot=scale(indices.reduce((p,id)=>add(p,scene.points[id].rest),[0,0,0]),.25), names=[helper(),helper(),helper()];
        const tile:Tile={ids:indices,width,height,pivot,bones:names,owner,cube:mesh}; scene.tiles.push(tile);
        const origin=[pivot[0]-width/2,pivot[1]-height/2,pivot[2]-(mesh.size[2]??0)/2];
        const overlap=mesh.overlap??[0,0,0,0];
        tile.cube={...mesh,origin:[origin[0]-overlap[0],origin[1]-overlap[2],origin[2]],
          size:[width+overlap[0]+overlap[1],height+overlap[2]+overlap[3],mesh.size[2]??0]};
        delete tile.cube.overlap;
        geometry.bones.push({name:names[0],pivot},{name:names[1],parent:names[0],pivot},
          {name:names[2],parent:names[1],pivot,...(bone.material?{material:bone.material}:{}),cubes:[tile.cube]});
      };
      if(cloth) {
        // Right handed local XY -> chosen source plane; normal may reverse a source axis.
        const U=[0,0,0], V=[0,0,0]; U[u]=1;V[v]=1;const N=cross(U,V);
        for(let j=0;j<=counts[v];j++)for(let i=0;i<=counts[u];i++){
          const at=(a:number,b:number)=>{const p=[0,0,0];p[u]=a;p[v]=b;return point(p);};
          if(i<counts[u])link(at(i,j),at(i+1,j),c.stiffness.tension,c.stiffness.compression,c.damping.tension,c.damping.compression);
          if(j<counts[v])link(at(i,j),at(i,j+1),c.stiffness.tension,c.stiffness.compression,c.damping.tension,c.damping.compression);
          if(i+2<=counts[u])link(at(i,j),at(i+2,j),c.stiffness.bending,c.stiffness.bending,c.damping.bending);
          if(j+2<=counts[v])link(at(i,j),at(i,j+2),c.stiffness.bending,c.stiffness.bending,c.damping.bending);
          if(i===counts[u]||j===counts[v])continue;
          link(at(i,j),at(i+1,j+1),c.stiffness.shear,c.stiffness.shear,c.damping.shear);
          link(at(i+1,j),at(i,j+1),c.stiffness.shear,c.stiffness.shear,c.damping.shear);
          // As in ClothPhysics: modest internal overlap samples the neighbour's
          // texels and covers the cracks between best-fit parallelograms.
          const overlap=[i>0?.08:0,i<counts[u]-1?.08:0,j>0?.06:0,j<counts[v]-1?.06:0];
          const uv:Record<string,any>={};
          for(const [face,def] of Object.entries(FACES)) {
            const normal=def.normal.map((_,k)=>U[k]*def.normal[0]+V[k]*def.normal[1]+N[k]*def.normal[2]);
            const sourceFace=Object.keys(FACES).find(f=>dot(FACES[f].normal,normal)>.99)!;
            if(!faceUV[sourceFace])continue;
            const original=FACES[sourceFace], du=sub(original.corners[1],original.corners[0]),dv=sub(original.corners[2],original.corners[0]);
            const corners=def.corners.map(p=>[0,1,2].map(k=>U[k]?(i-overlap[0]+p[0]*(1+overlap[0]+overlap[1]))/counts[u]:
              V[k]?(j-overlap[2]+p[1]*(1+overlap[2]+overlap[3]))/counts[v]:(N[k]>0?p[2]:1-p[2])));
            const mapped=corners.map(p=>[dot(sub(p,original.corners[0]),du),dot(sub(p,original.corners[0]),dv)]);
            const faceSize=[du,dv].map(d=>Math.hypot(...d.map((q:number,k:number)=>q*dimensions[k])));
            uv[face]=remapFace(faceUV[sourceFace],mapped,faceSize);
          }
          makeTile([at(i,j+1),at(i+1,j+1),at(i,j),at(i+1,j)],dimensions[u]/counts[u],dimensions[v]/counts[v],
            {size:[0,0,dimensions[axis]],uv,overlap:overlap.map((o,k)=>o*dimensions[k<2?u:v]/counts[k<2?u:v])});
        }
      } else {
        const n=s.subdivisions;
        for(let z=0;z<n;z++)for(let y=0;y<n;y++)for(let x=0;x<n;x++){
          const corner=[0,1,2,3,4,5,6,7].map(k=>point([x+(k&1),y+((k>>1)&1),z+((k>>2)&1)]));
          // Six consistently oriented tetrahedra around the 000 -> 111 diagonal.
          for(const t of [[0,1,3,7],[0,3,2,7],[0,2,6,7],[0,6,4,7],[0,4,5,7],[0,5,1,7]]){
            const list=t.map(k=>corner[k]), p=list.map(id=>scene.points[id].rest);
            const volume=dot(cross(sub(p[1],p[0]),sub(p[2],p[0])),sub(p[3],p[0]))/6;
            scene.tets.push({ids:list,volume,owner});
            if(s.useEdges)for(let a=0;a<4;a++)for(let b=a+1;b<4;b++)link(list[a],list[b],s.pull*30,s.push*30,s.damp*10);
          }
        }
        if(s.useEdges&&s.bending)for(let z=0;z<=n;z++)for(let y=0;y<=n;y++)for(let x=0;x<=n;x++){
          const start=[x,y,z];
          for(let k=0;k<3;k++)if(start[k]+2<=n){
            const end=start.slice();end[k]+=2;
            link(point(start),point(end),s.bending*30,s.bending*30,s.damp*10);
          }
        }
        for(const [face,def] of Object.entries(FACES)){
          if(!faceUV[face])continue;
          const a=def.corners[0],du=sub(def.corners[1],a),dv=sub(def.corners[2],a);
          const width=Math.hypot(...du.map((q:number,k:number)=>q*dimensions[k]))/n,height=Math.hypot(...dv.map((q:number,k:number)=>q*dimensions[k]))/n;
          for(let j=0;j<n;j++)for(let i=0;i<n;i++){
            const at=(u:number,v:number)=>point(a.map((q,k)=>q*n+du[k]*u+dv[k]*v));
            // south UV runs toward local -X, so reverse columns to preserve winding and UV.
            const uv=sliceFace(faceUV[face],[i/n,j/n],[(i+1)/n,(j+1)/n],[width*n,height*n]);
            makeTile([at(i+1,j),at(i,j),at(i+1,j+1),at(i,j+1)],width,height,{size:[0,0,0],uv:{south:uv}});
          }
        }
      }
    }
  }
  validateFields(document,names,errors);
  for(const v of document.virtualObjects.filter(v=>v.enabled)) {
    if(v.kind==='constraint')errors.push(`${v.name}：刚体关节不能用于柔体网格。`);
    if(v.kind==='pin_zone' && v.followGroupUuid && !names.has(v.followGroupUuid))errors.push(`${v.name}：钉固目标骨骼不存在。`);
    if(v.kind==='pin_zone' && v.parentGroupUuid && !names.has(v.parentGroupUuid))errors.push(`${v.name}：钉固区域的父骨骼不存在。`);
  }
  if(scene.colliders.length>16)errors.push('柔体最多支持 16 个动画盒碰撞体。');
  if(!scene.owners.length)errors.push('请先启用布料或软体组件。');
  if(errors.length)throw new Error([...new Set(errors)].join('\n'));
  // A group's mass is the total across all of its disconnected source cubes.
  scene.owners.forEach((owner,i)=>{
    if(!owner.config.softBody.enabled)return;
    const vertices=scene.points.filter(p=>p.owner===i);
    const total=vertices.reduce((s,p)=>s+p.mass,0);
    vertices.forEach(p=>p.mass*=owner.config.softBody.mass/total);
  });
  return scene;
}
