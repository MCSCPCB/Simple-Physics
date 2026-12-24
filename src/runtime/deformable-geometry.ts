import type { Geometry, RigidScene } from './rigid';
import type { BoneBinding } from '../state/document';
import { clone, normalizeDocument } from '../state/document';
import type { PhysicsProjectDocument, Vec3, GroupPhysicsData, PinZoneObject } from '../types/physics';
import { boneFrames, toWorld, toLocal } from './ragdoll/rig.js';
import { modelRotation, rotate, add, sub } from './ragdoll/core/math.mjs';
import { validateFields } from './fields';
import { animatedCollisionShapes, physicsBoneOwners } from './collision-shapes';
import { createDefaultProjectDocument } from '../presets/physics-presets';
import { validateColliderBudget } from './surface-collision';
import { attachmentOrder, bindToTets, type Attachment } from './deformable-attachments';
import { stitchCloth, clothWarnings, weldCloth, type ClothPanel, type SurfaceStitch } from './cloth-stitch';
import { hasParameter } from './parameters';
import { bindWrap } from './cloth-wrap';

export const hasEnabledPhysics = (group: GroupPhysicsData): boolean =>
  group.rigidBody.enabled || group.cloth.enabled || group.softBody.enabled || group.collision.enabled || !!group.curveChain?.enabled;

/** References keep even disabled configurations meaningful (and missing targets actionable). */
export function referencedPhysicsGroups(document: PhysicsProjectDocument): Set<string> {
  const ids = new Set<string>();
  const add = (id: string) => { if (id) ids.add(id); };
  for (const object of document.virtualObjects) {
    add(object.parentGroupUuid);
    if (object.kind === 'constraint') { add(object.objectAUuid); add(object.objectBUuid); }
    if (object.kind === 'pin_zone') add(object.followGroupUuid);
  }
  for (const group of Object.values(document.groups)) {
    group.curveChain?.segmentGroupUuids.forEach(add);
    if(group.curveChain){add(group.curveChain.startEndpoint.parentGroupUuid);add(group.curveChain.endEndpoint.parentGroupUuid);}
    add(group.cloth.edgePins.targetGroupUuid);
    group.interactions.excludeGroups.forEach(add);
  }
  for (const track of document.tracks) if (track.property !== 'field_strength') add(track.target);
  return ids;
}

export type Point = { rest: Vec3; local: Vec3; bone: string; owner: number; mass: number; pin: number; radius: number;
  key: string; goal: number; stiffness: number; damping: number; top?: boolean; passive?: boolean; attachment?: Attachment };
export type Link = { a: number; b: number; length: number; pull: number; push: number; damping: number; compressionDamping: number; owner: number; autoStitch?: boolean; folded?: boolean; structural?: boolean };
export type Tet = { ids: number[]; volume: number; owner: number };
export type Tile = { ids: number[]; width: number; height: number; pivot: Vec3; bones: string[]; owner: number; cube: any;
  split?: { bones:string[]; upper:any[]; lower:any[] };
  source?: { bone: string; cube: number; faces: Record<string,string> } };
/** Keep collision/topology indices stable. Only the display needs a second basis. */
export function displayTiles(scene:DeformableScene) {
  return scene.tiles.map(t=>({...t,half:t.split?1:0,pieces:t.split?.upper??[t.cube]}))
    .concat(scene.tiles.flatMap(t=>t.split?[{...t,bones:t.split.bones,half:-1,pieces:t.split.lower}]:[]));
}
export type Collider = { bone: string; center: Vec3; half: Vec3; rotation: Vec3; friction: number; damping: number; kind?: string;
  groupUuid?: string; sourceGroupUuid?: string; collections?: number[] };
export interface DeformableScene {
  curveChains?: import('./curve-chain').CurveChainScene;
  kind: 'deformable';
  document: PhysicsProjectDocument; sourceGeometry: Geometry; geometry: Geometry;
  bindings: BoneBinding[]; points: Point[]; links: Link[]; tets: Tet[]; tiles: Tile[];
  owners: Array<{ bone: string; config: GroupPhysicsData; iterations: number }>;
  colliders: Collider[]; hiddenBones: Set<string>; client: any;
  stitches: SurfaceStitch[];
  /** Second-neighbour springs, not welds or self-collision exclusions. */
  seamBends: Link[];
  clothWarnings: Array<{groupUuid:string; message:string}>;
  ownerOrder?: number[];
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
// Blockbench CubePreviewController.updateGeometry separates a flat cube's
// two faces by 0.001 model units. Bake it into generated surfaces so preview
// and Bedrock use the same separation, without thickening the physics mesh.
export const THIN_SURFACE_THICKNESS = 0.001;

/** Editor selections reuse the export topology, without compiling any Molang. */
export function deformableSelectionPoints(group:GroupPhysicsData,source:Geometry,bindings:BoneBinding[],
  ownershipDocument?:PhysicsProjectDocument):Point[] {
  return editableScene(group,source,bindings,ownershipDocument).points.filter(p=>!p.passive);
}

function editableScene(group:GroupPhysicsData,source:Geometry,bindings:BoneBinding[],
  ownershipDocument?:PhysicsProjectDocument):DeformableScene {
  if(!group.cloth.enabled&&!group.softBody.enabled)throw new Error('请先为分组启用布料或软体。');
  const document=createDefaultProjectDocument(),config=clone(group);
  config.rigidBody.enabled=false;config.collision.enabled=false;
  config.cloth.pinZoneIds=[];config.softBody.pinZoneIds=[];config.seams=[];
  document.groups[config.groupUuid]=config;
  return createDeformableScene(document,source,bindings,{},ownershipDocument);
}

export interface EditableDeformablePoint {
  key: string;
  rest: Vec3;
  localPos: Vec3;
  sourceBone: string;
  cubeIndex: number;
  top: boolean;
  passive: boolean;
  currentPin: number;
}
export interface EditableDeformableTopology {
  ownerUuid: string;
  ownerBoneName: string;
  signature: string;
  points: EditableDeformablePoint[];
  autoSeams: Array<{ a: string; b: string; targets?: Array<{key:string;weight:number}> }>;
}

/** Rest/world Bedrock coordinates -> owner mesh coordinates, including rotated ancestors.
 * The Bedrock pivot is mirrored together with X (the mesh origin uses Blockbench X). */
export function deformableOwnerLocalPosition(rest:Vec3,pivot:Vec3,frame?:any):Vec3 {
  const local=sub(frame?toLocal(frame,rest):rest,pivot);
  return [-local[0],local[1],local[2]];
}

/** Cheap cache key: no solver, codec, THREE or document mutation. Excludes selection/weights/seams. */
export function editableDeformableTopologySignature(document:PhysicsProjectDocument,geometry:Geometry,
  bindings:BoneBinding[],groupUuid:string):string {
  const group=document.groups[groupUuid];
  if(!group)throw new Error('柔体所属分组不存在。');
  const owners=physicsBoneOwners(document,geometry,bindings);
  return JSON.stringify([groupUuid,bindings.map(b=>[b.uuid,b.name]),group.cloth.enabled,group.softBody.enabled,
    group.cloth.planeAxis,group.cloth.autoStitch,group.cloth.subdivisionsU,group.cloth.subdivisionsV,group.softBody.subdivisions,
    group.referencePoints,geometry.bones.map(b=>[b.name,b.parent,b.pivot,b.rotation,owners.get(b.name)?.groupUuid,
      owners.get(b.name)?.groupUuid===groupUuid?(b.cubes??[]).map((c:any)=>[c.origin,c.size,c.pivot,c.rotation,c.inflate]):null])]);
}

/** Shared with the solver. `local` is a Bedrock position relative to the zone's parent pivot. */
function pinZoneStrength(zone:PinZoneObject,key:string,local:Vec3):number {
  const center=[-zone.position[0],zone.position[1],zone.position[2]];
  const r=modelRotation([-zone.rotation[0],-zone.rotation[1],zone.rotation[2]]);
  const relative=rotate([-r[0],-r[1],-r[2],r[3]],sub(local,center));
  const d=zone.shape==='sphere'?Math.hypot(...relative)-zone.radius
    :zone.shape==='capsule'?Math.hypot(relative[0],Math.max(0,Math.abs(relative[1])-zone.scale[1]/2),relative[2])-zone.radius
    :Math.max(...relative.map((n:number,k:number)=>Math.abs(n)-zone.scale[k]/2));
  return zone.weight*(zone.pointKeys.length?Number(zone.pointKeys.includes(key))
    :d<=0?1:Math.max(0,1-d/Math.max(zone.falloff,1e-6)));
}

/** Matrix maps owner-local positions into the zone parent's Blockbench space.
 * A callback may supply that space directly. Without either, rest/model space is used.
 * Pure numeric implementation deliberately needs no THREE globals. */
export function evaluateZoneCoveredKeys(zone:PinZoneObject,points:ReadonlyArray<EditableDeformablePoint>,
  ownerMeshMatrixOrLocal?:{elements:ArrayLike<number>}|((point:EditableDeformablePoint)=>Vec3)
):Array<{key:string;weight:number}> {
  if(!zone.enabled)return [];
  return points.flatMap(point=>{
    if(point.passive)return [];
    let local:Vec3;
    if(typeof ownerMeshMatrixOrLocal==='function')local=ownerMeshMatrixOrLocal(point);
    else if(ownerMeshMatrixOrLocal){
      const e=ownerMeshMatrixOrLocal.elements,[x,y,z]=point.localPos;
      const w=1/(e[3]*x+e[7]*y+e[11]*z+e[15]);
      local=[(e[0]*x+e[4]*y+e[8]*z+e[12])*w,(e[1]*x+e[5]*y+e[9]*z+e[13])*w,
        (e[2]*x+e[6]*y+e[10]*z+e[14])*w];
    }else local=[-point.rest[0],point.rest[1],point.rest[2]];
    const weight=pinZoneStrength(zone,point.key,[-local[0],local[1],local[2]]);
    return weight>0?[{key:point.key,weight}]:[];
  });
}

export function getEditableDeformableTopology(document:PhysicsProjectDocument,geometry:Geometry,
  bindings:BoneBinding[],groupUuid:string):EditableDeformableTopology {
  const group=document.groups[groupUuid],name=bindings.find(b=>b.uuid===groupUuid)?.name;
  const bone=geometry.bones.find(b=>b.name===name);
  if(!group||!bone)throw new Error('柔体所属分组不存在。');
  const signature=editableDeformableTopologySignature(document,geometry,bindings,groupUuid);
  const scene=editableScene(group,geometry,bindings,document),frames=boneFrames(geometry);
  const owners=physicsBoneOwners(document,geometry,bindings);
  const cubes=geometry.bones.filter(b=>owners.get(b.name)?.groupUuid===groupUuid)
    .flatMap(b=>(b.cubes??[]).map(()=>b.name));
  const points:EditableDeformablePoint[]=scene.points.map(p=>({
    key:p.key,rest:[...p.rest],localPos:deformableOwnerLocalPosition(p.rest,(bone.pivot??[0,0,0]) as Vec3,frames.get(bone.name)),
    sourceBone:cubes[Number(p.key.split(':')[0])],cubeIndex:Number(p.key.split(':')[0]),
    top:Boolean(p.top),passive:Boolean(p.passive),currentPin:p.pin
  }));
  const zoneIds=group.cloth.enabled?group.cloth.pinZoneIds:group.softBody.pinZoneIds;
  for(const zone of document.virtualObjects){
    if(zone.kind!=='pin_zone'||zone.channel!=='pin'||!zoneIds.includes(zone.id))continue;
    const parentName=bindings.find(b=>b.uuid===zone.parentGroupUuid)?.name;
    const parent=geometry.bones.find(b=>b.name===parentName);
    const weights=new Map(evaluateZoneCoveredKeys(zone,points,p=>parent
      ?deformableOwnerLocalPosition(p.rest,(parent.pivot??[0,0,0]) as Vec3,frames.get(parent.name))
      :[-p.rest[0],p.rest[1],p.rest[2]]).map(p=>[p.key,p.weight]));
    for(const point of points)point.currentPin=Math.max(point.currentPin,weights.get(point.key)??0);
  }
  const autoSeams:EditableDeformableTopology['autoSeams']=scene.links.flatMap(link=>{
    const a=points[link.a],b=points[link.b];
    return a.cubeIndex!==b.cubeIndex&&link.length===0?[{a:a.key,b:b.key}]:[];
  });
  for(const {point,targets} of scene.stitches)autoSeams.push({
    a:points[point].key,b:points[targets[0].id].key,targets:targets.map(({id,weight})=>({key:points[id].key,weight}))
  });
  return {ownerUuid:groupUuid,ownerBoneName:bone.name,signature,points,autoSeams};
}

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

// A single affine cube cannot interpolate all four corners of a twisted
// patch. Map ABC and BCD independently, using BC as the exact common edge.
// Bedrock cube faces are rectangular: cover each half with strips that
// include the diagonal, never leave a hole, and sample the same source UV
// on BC. Very short terminal strips bound overhang at the two seam ends.
// This adds geometry, NOT points, links, contact pairs or per-strip bones.
function splitWraps(scene:DeformableScene,helper:()=>string) {
  const welded=weldCloth(scene);
  if(welded===scene)return;
  const mass=welded.points.map(p=>p.passive||p.pin===1?0:1);
  const bones=new Map(scene.geometry.bones.map(b=>[b.name,b]));
  for(const [owner,{config}] of scene.owners.entries()){
    if(hasParameter(scene.document,config.groupUuid,'pin'))continue;
    const tiles=scene.tiles.filter(t=>t.owner===owner);
    if(!tiles.length||tiles.some(t=>Math.abs(t.cube.size[2])>THIN_SURFACE_THICKNESS||
      Object.keys(t.cube.uv).some(f=>f!=='north'&&f!=='south')))continue;
    const binding=bindWrap(welded,owner,mass);
    if(!binding||binding.ring)continue;
    for(const t of tiles){
      const {cube,pivot,width:w,height:h}=t;
      const x=pivot[0]-w/2,y=pivot[1]+h/2;
      // Remove the old inter-row overlap (including the corresponding
      // UV margins). Neighbours now meet exactly at the particle edge.
      const rect=(l:number,r:number,a:number,b:number)=>{
        const uv:Record<string,any>={};
        const [cw,ch,z]=cube.size,[ox,oy,oz]=cube.origin;
        const u0=(x+l*w-ox)/cw,u1=(x+r*w-ox)/cw;
        const v0=(oy+ch-y+a*h)/ch,v1=(oy+ch-y+b*h)/ch;
        if(cube.uv.north)uv.north=sliceFace(cube.uv.north,[u0,v0],[u1,v1],[cw,ch]);
        if(cube.uv.south)uv.south=sliceFace(cube.uv.south,[1-u1,v0],[1-u0,v1],[cw,ch]);
        return {origin:[x+l*w,y-b*h,oz],size:[(r-l)*w,(b-a)*h,z],uv};
      };
      const upper=[],lower=[];
      // Short patches have much less diagonal overhang. Bound the cost
      // even for a large model and keep fine strips only on wide spans.
      const count=Math.min(8,Math.max(4,Math.ceil(Math.min(w,h)*1.5)));
      const cuts=[0,1/128,...Array.from({length:count-1},(_,k)=>(k+1)/count),127/128,1];
      for(let i=1;i<cuts.length;i++){
        const a=cuts[i-1],b=cuts[i];
        upper.push(rect(0,1-a,a,b));
        lower.push(rect(1-b,1,a,b));
      }
      const names=[helper(),helper(),helper()];
      const inner=bones.get(t.bones[2])!;
      inner.cubes=upper;
      scene.geometry.bones.push({name:names[0],pivot},{name:names[1],parent:names[0],pivot},
        {...inner,name:names[2],parent:names[1],cubes:lower});
      t.split={bones:names,upper,lower};
    }
  }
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

export function createDeformableScene(input: PhysicsProjectDocument, source: Geometry, bindings: BoneBinding[], client: any = {},
  ownershipDocument?:PhysicsProjectDocument): DeformableScene {
  const document = normalizeDocument(input), geometry = clone(source), world = document.world;
  const names = new Map(bindings.map(b=>[b.uuid,b.name])), bones = new Map(source.bones.map(b=>[b.name,b]));
  if (new Set(source.bones.map(b=>b.name.toLowerCase())).size !== source.bones.length) throw new Error('骨骼名称不能重复。');
  if (world.unitsPerMeter !== 16 || world.substepsPerFrame > 3 || world.solverIterations > 12 || world.timeScale > 2) {
    throw new Error('世界设置超出支持范围：单位比例须为 16、子步数为 1–3、求解器迭代不超过 12、速率为 0–2。');
  }
  if(world.useGravity&&Math.hypot(...world.gravity)>100)throw new Error('柔体重力加速度上限为 100 m/s²。');
  if(source.bones.some(b=>b.name.includes("'")||/[\r\n]/.test(b.name)))throw new Error('骨骼名称不能包含单引号或换行。');
  const referenced = referencedPhysicsGroups(document), errors: string[] = [];
  const configured = Object.values(document.groups).filter(g => hasEnabledPhysics(g) || referenced.has(g.groupUuid));
  // Validate before generating any points: pins can dereference another group's frame.
  for (const g of configured) {
    const name = names.get(g.groupUuid);
    if (name && bones.has(name)) continue;
    const label = name ?? document.bindings?.[g.groupUuid]?.name;
    errors.push(`找不到配置对应的骨骼：${label ? `${label}（${g.groupUuid}）` : g.groupUuid}`);
  }
  if (errors.length) throw new Error(errors.join('\n'));
  const scene: DeformableScene = { kind:'deformable', document, sourceGeometry:clone(source), geometry, bindings,
    points:[], links:[], stitches:[], seamBends:[], clothWarnings:[], tets:[], tiles:[], owners:[], colliders:[], hiddenBones:new Set(), client };
  const frames = boneFrames(source);
  const localPoint = (bone: string, rest: Vec3) => sub(toLocal(frames.get(bone),rest),bones.get(bone)!.pivot ?? [0,0,0]) as Vec3;
  const used = new Set(source.bones.map(b=>b.name.toLowerCase()));
  const helper = () => { let i=used.size, n=''; do { n=`sp_deform_${i++}`; } while(used.has(n)); used.add(n); return n; };
  const boneOwners=physicsBoneOwners(ownershipDocument?normalizeDocument(ownershipDocument):document,source,bindings);
  const sourceIds=new Map(bindings.map(b=>[b.name,b.uuid]));
  const attachments:Array<{point:number;target:string;name:string}>=[];
  for (const g of configured) {
    const name = names.get(g.groupUuid)!, bone = bones.get(name)!;
    if (g.rigidBody.enabled) errors.push(`${name}：刚体与柔体的双向耦合尚未接入，请分开预览/导出。`);
    if (g.collision.enabled) {
      const c=g.collision;
      if (g.cloth.enabled || g.softBody.enabled) errors.push(`${name}：柔体不能同时作为自身的动画碰撞体。`);
      if (c.stickiness || c.useSingleSided || c.overrideNormals || c.fieldAbsorption) errors.push(`${name}：暂不支持粘性、单面碰撞、覆盖法线与力场吸收。`);
      if(c.thicknessInner!==.2)errors.push(`${name}：暂不支持调整内厚度，请保持默认值 0.2。`);
      const shapes=animatedCollisionShapes(source,bone.name,boneOwners);
      if(!shapes.length)errors.push(`${name}：分组及继承碰撞的子组中需要有体积的方块。`);
      for(const shape of shapes) {
        scene.colliders.push({bone:shape.bone,center:sub(shape.center,bones.get(shape.bone)!.pivot??[0,0,0]),half:shape.size.map((n:number)=>n/2) as Vec3,
          rotation:shape.rotation as Vec3,friction:c.friction,damping:c.damping,kind:shape.type,
          groupUuid:g.groupUuid,sourceGroupUuid:sourceIds.get(shape.bone),collections:g.interactions.collisionCollections});
      }
    }
    if (!g.cloth.enabled && !g.softBody.enabled) continue;
    const cloth=g.cloth.enabled, c=g.cloth, s=g.softBody;
    const ownedBonesList = source.bones.filter(b => boneOwners.get(b.name)?.groupUuid===g.groupUuid);
    const ownedCubes = ownedBonesList.flatMap(sourceBone => (sourceBone.cubes ?? []).map((cube,sourceCube) => ({ sourceBone, cube, sourceCube })));
    if (!ownedCubes.length) { errors.push(`${name}：分组及子组中不包含方块。`); continue; }
    if (cloth && c.sizeMode !== 'auto_from_group') errors.push(`${name}：暂不支持自定义布料尺寸，请使用自动尺寸。`);
    if (!cloth && (s.plasticity || s.useEdgeCollision || s.useFaceCollision || s.aerodynamicsType !== 'simple')) errors.push(`${name}：暂不支持塑性、边/面碰撞与升力模型。`);
    if (cloth && c.qualitySteps>12) errors.push(`${name}：布料品质步数最多为 12。`);
    if (cloth && c.edgePins.targetGroupUuid && !names.has(c.edgePins.targetGroupUuid)) errors.push(`${name}：钉固目标骨骼不存在。`);
    const zoneIds=cloth?c.pinZoneIds:s.pinZoneIds;
    for(const id of zoneIds)if(!document.virtualObjects.some(v=>v.kind==='pin_zone'&&v.id===id))errors.push(`${name}：权重区域 ${id} 不存在。`);
    for(const id of g.interactions.excludeGroups)if(!names.has(id))errors.push(`${name}：排除的碰撞骨骼不存在。`);
    const owner=scene.owners.length;
    scene.owners.push({bone:bone.name,config:g,iterations:Math.max(world.solverIterations,cloth?c.qualitySteps:1,cloth&&c.collisions.enabled?c.collisions.quality:1)});
    for (const b of ownedBonesList) {
      scene.hiddenBones.add(b.name);
      const outBone = geometry.bones.find(gb => gb.name === b.name);
      if (outBone) outBone.cubes = [];
    }
    const pinBone = cloth ? (names.get(c.edgePins.targetGroupUuid) ?? bone.parent ?? bone.name) : bone.name;
    const hasDirectOwnerCubes = Boolean(bone.cubes?.length);
    const groupPointIds: Array<{ id: number; cubeIndex: number }> = [];
    const panels:ClothPanel[]=[], positions:Vec3[]=[];
    for (const [cubeIndex, entry] of ownedCubes.entries()) {
      const sourceBone = entry.sourceBone, cube = entry.cube;
      if(cube.inflate || sourceBone.inflate) { errors.push(`${name}：请先应用方块膨胀，再生成柔体网格。`); continue; }
      // Preserve signed endpoint order for geometry/UVs; only numerical dust
      // becomes zero. Lengths and plane selection use magnitudes.
      const dimensions=cube.size.map((n:number)=>Math.abs(n)<1e-9?0:n) as Vec3;
      const lengths=dimensions.map(Math.abs),sheet=!cloth&&lengths.filter(n=>n===0).length===1,surface=cloth||sheet;
      const axis=sheet||c.planeAxis==='auto' ? lengths.indexOf(Math.min(...lengths)) : c.planeAxis==='xy'?2:c.planeAxis==='yz'?0:1;
      const u=axis===0?2:0, v=axis===1?2:1;
      const counts=surface ? [0,0,0].map((_,k)=>k===u?(cloth?c.subdivisionsU:s.subdivisions):k===v?(cloth?c.subdivisionsV:s.subdivisions):0)
        : [s.subdivisions,s.subdivisions,s.subdivisions];
      if((surface && (!lengths[u] || !lengths[v])) || (!surface && lengths.some(n=>!n))) { errors.push(`${name}：方块至少需要两个非零尺寸；只有薄片的分组请使用布料。`); continue; }
      if(scene.points.length+(counts[0]+1)*(counts[1]+1)*(counts[2]+1)>256) { errors.push('每个模型最多 256 个柔体网格点（含连接薄片），请降低细分数。'); continue; }
      const cubeQ=modelRotation(cube.rotation??[0,0,0]), cubePivot=cube.pivot??[0,0,0];
      const worldPoint=(p:number[])=>toWorld(frames.get(sourceBone.name),add(cubePivot,rotate(cubeQ,sub(p,cubePivot)))) as Vec3;
      const ids=new Map<string,number>(), key=(p:number[])=>p.join(',');
      const applyEdgePins = hasDirectOwnerCubes ? sourceBone.name === bone.name : cubeIndex === 0;
      const vertex=(index:number[])=>{
        const coordinate=dimensions.map((n,k)=>cube.origin[k]+n*(counts[k]?index[k]/counts[k]:.5));
        const pointKey=`${cubeIndex}:${index.map((v,k)=>counts[k]?Number((v/counts[k]).toFixed(8)):0).join(',')}`;
        const bind=worldPoint(coordinate),rest=g.referencePoints.find(p=>p.key===pointKey)?.position??bind, id=scene.points.length;
        if(cloth)positions[id]=bind;
        const weights={goal:1,mass:1,stiffness:1,damping:1};
        const fu=dimensions[u]<0?1-index[u]/counts[u]:index[u]/counts[u], fv=dimensions[v]<0?1-index[v]/counts[v]:index[v]/counts[v], e=c.edgePins;
        let pin=cloth && applyEdgePins && (e.top&&fv>=1-e.depthRatio || e.bottom&&fv<=e.depthRatio || e.left&&fu<=e.depthRatio || e.right&&fu>=1-e.depthRatio ||
          e.topCorners&&fv>=1-e.depthRatio&&(fu<=e.depthRatio||fu>=1-e.depthRatio)) ? c.pinStiffness : 0;
        let target=pin?pinBone:bone.name;
        let deformTarget:string|undefined;
        for(const zoneId of sheet?[]:zoneIds) {
          const zone=document.virtualObjects.find(z=>z.kind==='pin_zone'&&z.id===zoneId&&z.enabled);
          if(!zone || zone.kind!=='pin_zone') continue;
          const parent=names.get(zone.parentGroupUuid);
          const local=parent?sub(toLocal(frames.get(parent),rest),bones.get(parent)!.pivot??[0,0,0]):rest;
          const strength=pinZoneStrength(zone,pointKey,local);
          if(zone.channel==='pin'){
            if(strength>pin) {
              pin=strength; target=names.get(zone.followGroupUuid)??parent??bone.name;
              deformTarget=zone.followMode==='soft_body'?zone.followGroupUuid:undefined;
            }
          }else weights[zone.channel]*=1+(zone.value-1)*strength;
        }
        scene.points.push({rest,local:localPoint(target,rest),bone:target,owner,mass:sheet?0:cloth?c.vertexMass:s.mass/((counts[0]+1)*(counts[1]+1)*(counts[2]+1)),
          pin,radius:cloth?Math.max(lengths[axis]/2,c.collisions.distanceMin*16):0,
          key:pointKey,goal:weights.goal,stiffness:weights.stiffness,damping:weights.damping,
          top:index[counts[1]?1:2]===(dimensions[counts[1]?1:2]<0?0:counts[counts[1]?1:2]),...(sheet?{passive:true}:{})});
        if(deformTarget!==undefined)attachments.push({point:id,target:deformTarget,name});
        scene.points[id].mass*=weights.mass;
        if(!surface)groupPointIds.push({ id, cubeIndex });
        ids.set(key(index),id); return id;
      };
      for(let z=0;z<=counts[2];z++)for(let y=0;y<=counts[1];y++)for(let x=0;x<=counts[0];x++)vertex([x,y,z]);
      const point=(p:number[])=>ids.get(key(p))!;
      const edges=new Set<string>();
      const link=(a:number,b:number,pull:number,push:number,damping:number,compressionDamping=damping,structural=false)=>{
        if(sheet)return;
        const tag=[Math.min(a,b),Math.max(a,b)].join(':'); if(edges.has(tag))return; edges.add(tag);
        const pa=scene.points[a],pb=scene.points[b],k=(pa.stiffness+pb.stiffness)/2,d=(pa.damping+pb.damping)/2;
        scene.links.push({a,b,length:distance(pa.rest,pb.rest)*(cloth?1-c.shrinkFactor:1+s.length/100),
          pull:pull*k,push:push*k,damping:damping*d,compressionDamping:compressionDamping*d,owner,
          ...(structural?{structural}:{})});
      };
      const faceUV=cubeFaces(cube,sourceBone);
      const makeTile=(indices:number[], width:number,height:number,mesh:any,faces:Record<string,string>)=>{
        const pivot=scale(indices.reduce((p,id)=>add(p,scene.points[id].rest),[0,0,0]),.25), names=[helper(),helper(),helper()];
        const tile:Tile={ids:indices,width,height,pivot,bones:names,owner,cube:mesh,
          source:{bone:sourceBone.name,cube:entry.sourceCube,faces}}; scene.tiles.push(tile);
        const origin=[pivot[0]-width/2,pivot[1]-height/2,pivot[2]-(mesh.size[2]??0)/2];
        const overlap=mesh.overlap??[0,0,0,0];
        tile.cube={...mesh,origin:[origin[0]-overlap[0],origin[1]-overlap[2],origin[2]],
          size:[width+overlap[0]+overlap[1],height+overlap[2]+overlap[3],mesh.size[2]??0]};
        delete tile.cube.overlap;
        geometry.bones.push({name:names[0],pivot},{name:names[1],parent:names[0],pivot},
          {name:names[2],parent:names[1],pivot,...(sourceBone.material?{material:sourceBone.material}:{}),cubes:[tile.cube]});
      };
      if(surface) {
        // Right handed local XY -> chosen source plane; normal may reverse a source axis.
        const U=[0,0,0], V=[0,0,0]; U[u]=1;V[v]=1;const N=cross(U,V);
        const at=(a:number,b:number)=>{const p=[0,0,0];p[u]=a;p[v]=b;return point(p);};
        if(cloth)panels.push({bone:sourceBone.name,cube:entry.sourceCube,halfThickness:lengths[axis]/2,
          grid:Array.from({length:counts[v]+1},(_,j)=>Array.from({length:counts[u]+1},(_,i)=>at(i,j)))});
        for(let j=0;j<=counts[v];j++)for(let i=0;i<=counts[u];i++){
          if(i<counts[u])link(at(i,j),at(i+1,j),c.stiffness.tension,c.stiffness.compression,c.damping.tension,c.damping.compression,true);
          if(j<counts[v])link(at(i,j),at(i,j+1),c.stiffness.tension,c.stiffness.compression,c.damping.tension,c.damping.compression,true);
          if(i+2<=counts[u])link(at(i,j),at(i+2,j),c.stiffness.bending,c.stiffness.bending,c.damping.bending);
          if(j+2<=counts[v])link(at(i,j),at(i,j+2),c.stiffness.bending,c.stiffness.bending,c.damping.bending);
          if(i===counts[u]||j===counts[v])continue;
          link(at(i,j),at(i+1,j+1),c.stiffness.shear,c.stiffness.shear,c.damping.shear);
          link(at(i+1,j),at(i,j+1),c.stiffness.shear,c.stiffness.shear,c.damping.shear);
          // As in ClothPhysics: modest internal overlap samples the neighbour's
          // texels and covers the cracks between best-fit parallelograms.
          const overlap=sheet?[0,0,0,0]:[i>0?.08:0,i<counts[u]-1?.08:0,j>0?.06:0,j<counts[v]-1?.06:0];
          const uv:Record<string,any>={},faces:Record<string,string>={};
          for(const [face,def] of Object.entries(FACES)) {
            const normal=def.normal.map((_,k)=>U[k]*def.normal[0]+V[k]*def.normal[1]+N[k]*def.normal[2]);
            const sourceFace=Object.keys(FACES).find(f=>dot(FACES[f].normal,normal)>.99)!;
            if(!faceUV[sourceFace])continue;
            const original=FACES[sourceFace], du=sub(original.corners[1],original.corners[0]),dv=sub(original.corners[2],original.corners[0]);
            const corners=def.corners.map(p=>[0,1,2].map(k=>U[k]?(i-overlap[0]+p[0]*(1+overlap[0]+overlap[1]))/counts[u]:
              V[k]?(j-overlap[2]+p[1]*(1+overlap[2]+overlap[3]))/counts[v]:(N[k]>0?p[2]:1-p[2])));
            const mapped=corners.map(p=>[dot(sub(p,original.corners[0]),du),dot(sub(p,original.corners[0]),dv)]);
            const faceSize=[du,dv].map(d=>Math.hypot(...d.map((q:number,k:number)=>q*dimensions[k])));
            // A flat source has no side-wall area/UV. A rendering separation
            // must not turn its collapsed side faces into visible atlas strips.
            if(faceSize.some(size=>size===0))continue;
            uv[face]=remapFace(faceUV[sourceFace],mapped,faceSize);
            faces[face]=sourceFace;
          }
          const separation=uv.north&&uv.south?THIN_SURFACE_THICKNESS:0;
          const thickness=(lengths[axis]||separation)*dimensions.reduce((sign,d)=>sign*(d<0?-1:1),1);
          makeTile([at(i,j+1),at(i+1,j+1),at(i,j),at(i+1,j)],lengths[u]/counts[u],lengths[v]/counts[v],
            {size:[0,0,thickness],uv,overlap:overlap.map((o,k)=>o*lengths[k<2?u:v]/counts[k<2?u:v])},faces);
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
            makeTile([at(i+1,j),at(i,j),at(i+1,j+1),at(i,j+1)],width,height,{size:[0,0,0],uv:{south:uv}},{south:face});
          }
        }
      }
    }
    if(cloth)stitchCloth(scene,owner,panels,positions);
    else if (ownedCubes.length > 1) {
      const stitchStiffness = Math.max(s.pull * 30, s.push * 30, 120);
      const stitchDamping = Math.max(s.damp * 10, 5);
      for (let i = 0; i < groupPointIds.length; i++) {
        for (let j = i + 1; j < groupPointIds.length; j++) {
          const a = groupPointIds[i], b = groupPointIds[j];
          if (a.cubeIndex === b.cubeIndex) continue;
          const pa = scene.points[a.id], pb = scene.points[b.id];
          if (distance(pa.rest, pb.rest) <= 0.05) {
            scene.links.push({
              a: a.id,
              b: b.id,
              length: 0,
              pull: stitchStiffness,
              push: stitchStiffness,
              damping: stitchDamping,
              compressionDamping: stitchDamping,
              owner
            });
          }
        }
      }
    }
    const ownPoints=new Map(scene.points.flatMap((p,i)=>p.owner===owner?[[p.key,{p,i}] as const]:[]));
    if(g.referencePoints.length&&(g.referencePoints.length!==ownPoints.size||g.referencePoints.some(p=>!ownPoints.has(p.key))))
      errors.push(`${name}：参考形状不匹配当前网格，请清除参考形状后重新采样。`);
    for(const zoneId of zoneIds){
      const zone=document.virtualObjects.find(v=>v.id===zoneId);
      if(zone?.kind==='pin_zone'&&zone.enabled&&zone.pointKeys.some(k=>!ownPoints.has(k)))
        errors.push(`${name}：点选择已不匹配细分网格，请重新选择「${zone.name}」的点。`);
      if(zone?.kind==='pin_zone'&&zone.enabled&&zone.pointKeys.some(k=>ownPoints.get(k)?.p.passive))
        errors.push(`${name}：连接薄片自动跟随实体；需要独立设置点权重时，请将薄片单独设为布料。`);
    }
    const connected=new Set<string>();
    for(const seam of g.seams){
      const a=ownPoints.get(seam.a),b=ownPoints.get(seam.b);
      if(!a||!b){errors.push(`${name}：连接端点已不匹配网格，请重新选择。`);continue;}
      if(a.p.passive||b.p.passive){errors.push(`${name}：连接薄片不能参与实体网格的约束，请选择实体点。`);continue;}
      const tag=[a.i,b.i].sort((x,y)=>x-y).join('/');
      if(connected.has(tag)){errors.push(`${name}：连接重复。`);continue;}connected.add(tag);
      scene.links.push({a:a.i,b:b.i,length:seam.length<0?distance(a.p.rest,b.p.rest):seam.length,
        pull:seam.stiffness,push:seam.stiffness,damping:seam.damping,compressionDamping:seam.damping,owner});
    }
    if(cloth)scene.clothWarnings.push(...clothWarnings(scene,owner,panels));
  }
  for(const [owner,o] of scene.owners.entries()){
    if(!o.config.softBody.enabled)continue;
    const tets=scene.tets.filter(t=>t.owner===owner);
    if(!tets.length){errors.push(`${o.bone}：软体需要至少一个有体积的方块；只有薄片的分组请使用布料。`);continue;}
    for(const point of scene.points)if(point.owner===owner&&point.passive)point.attachment=bindToTets(scene,point.rest,tets);
  }
  for(const request of attachments){
    const config=boneOwners.get(names.get(request.target)??'');
    const owner=scene.owners.findIndex(o=>o.config.groupUuid===config?.groupUuid&&o.config.softBody.enabled);
    const tets=scene.tets.filter(t=>t.owner===owner);
    if(!tets.length){errors.push(`${request.name}：变形附着的目标必须是有体积的软体分组。`);continue;}
    const point=scene.points[request.point];
    point.attachment=bindToTets(scene,point.rest,tets);
  }
  scene.ownerOrder=attachmentOrder(scene);
  validateFields(document,names,errors);
  for(const v of document.virtualObjects.filter(v=>v.enabled)) {
    if(v.kind==='constraint')errors.push(`${v.name}：刚体关节不能用于柔体网格。`);
    if(v.kind==='pin_zone' && v.followGroupUuid && !names.has(v.followGroupUuid))errors.push(`${v.name}：钉固目标骨骼不存在。`);
    if(v.kind==='pin_zone' && v.parentGroupUuid && !names.has(v.parentGroupUuid))errors.push(`${v.name}：钉固区域的父骨骼不存在。`);
  }
  validateColliderBudget(scene,errors);
  if(!scene.owners.length)errors.push('请先启用布料或软体组件。');
  if(errors.length)throw new Error([...new Set(errors)].join('\n'));
  // A group's mass is the total across all of its disconnected source cubes.
  scene.owners.forEach((owner,i)=>{
    if(!owner.config.softBody.enabled)return;
    const vertices=scene.points.filter(p=>p.owner===i&&!p.passive);
    const total=vertices.reduce((s,p)=>s+p.mass,0);
    vertices.forEach(p=>p.mass*=owner.config.softBody.mass/total);
  });
  splitWraps(scene,helper);
  return scene;
}
