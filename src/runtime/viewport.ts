import { physicsStore } from '../state/store';
import { PHYSICS_MODE_ID } from '../constants';
import type { PhysicsWorldConfig, PreviewDisplayOptions, VirtualPhysicsObject, Vec3, PinZoneObject, RigidBodyConstraintObject, CurveChainEndpoint } from '../types/physics';
import type { Geometry } from './rigid';
import { currentGeometry } from './blockbench';
import { rigidCollisionShapes, animatedCollisionShapes, physicsBoneOwners } from './collision-shapes';
import { Overlay } from './ragdoll/blockbench/overlay.js';
import { displayRotation, quaternionEuler } from './ragdoll/rig.js';
import { modelRotation } from './ragdoll/core/math.mjs';
import { createTerrainMesh } from './terrain';
import { getEditableDeformableTopology, editableDeformableTopologySignature, evaluateZoneCoveredKeys,
  type EditableDeformableTopology, type EditableDeformablePoint } from './deformable-geometry';

type Entry = { object: Pick<VirtualPhysicsObject,'id'|'enabled'|'visible'|'position'|'rotation'> & {kind:VirtualPhysicsObject['kind']|'collider'|'curve_endpoint'}; node: THREE.Object3D; groupUuid?:string; side?:'start'|'end'; updateCollider?:()=>void };
type Handle = { node: THREE.Object3D; axis: number; rotate: boolean };
const colors = [0xf06b68, 0x83c868, 0x679de8];
const radians = Math.PI / 180;
type PointLayer = {
  root:THREE.Object3D; topology:EditableDeformableTopology; points:EditableDeformablePoint[];
  cloud:THREE.Points; hover:THREE.Points; start:THREE.Points; selectedEnds:THREE.Points;
  manual:THREE.LineSegments; selected:THREE.LineSegments; preview:THREE.Line;
  seamSignature:string;
};
type CoverageLayer = {zone:PinZoneObject;owner:THREE.Object3D;topology:EditableDeformableTopology;cloud:THREE.Points};
type Relation = {object:RigidBodyConstraintObject;node:THREE.Object3D;lines:THREE.Line[];
  targets:Array<{mesh:THREE.Object3D;center:THREE.Vector3}|undefined>};

/** Inverse of displayRotation/modelRotation used by the constraint and pin builders. */
export function objectQuaternion(rotation: Vec3): THREE.Quaternion {
  const [x, y, z, w] = modelRotation(displayRotation(rotation));
  return new THREE.Quaternion(x, -y, -z, w);
}
export function objectRotation(q: THREE.Quaternion): Vec3 {
  const display = quaternionEuler([q.x, -q.y, -q.z, q.w]);
  return [-display[0], -display[1], display[2]];
}
/** Curve endpoints are Bedrock, unlike the existing virtual-object display TRS.
 * Mirror X with S R S (a proper rotation), never with a negative object scale. */
export function curveEndpointToDisplay(endpoint: Pick<CurveChainEndpoint,'position'|'rotation'>) {
  const [x,y,z,w] = modelRotation(endpoint.rotation);
  return {position:new THREE.Vector3(-endpoint.position[0],endpoint.position[1],endpoint.position[2]),
    quaternion:new THREE.Quaternion(x,-y,-z,w)};
}
export function curveEndpointFromDisplay(node: Pick<THREE.Object3D,'position'|'quaternion'>): Pick<CurveChainEndpoint,'position'|'rotation'> {
  const q = node.quaternion;
  return {position:[-node.position.x,node.position.y,node.position.z],
    rotation:quaternionEuler([q.x,-q.y,-q.z,q.w]) as Vec3};
}
export function disposeHelper(node: THREE.Object3D): void {
  node.removeFromParent();
  node.traverse(child => {
    const drawable = child as THREE.Mesh;
    drawable.geometry?.dispose();
    const materials = Array.isArray(drawable.material) ? drawable.material : [drawable.material];
    materials.forEach(material => material?.dispose());
  });
}
function line(points:THREE.Vector3[],color:number,segments:true):THREE.LineSegments;
function line(points:THREE.Vector3[],color:number,segments?:false):THREE.Line;
function line(points: THREE.Vector3[], color: number, segments = false):THREE.Line|THREE.LineSegments {
  const geometry = new THREE.BufferGeometry().setFromPoints(points);
  const material = new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true, opacity: .85 });
  return segments ? new THREE.LineSegments(geometry, material) : new THREE.Line(geometry, material);
}
function ring(radius: number, axis: number, color: number, offset = 0) {
  return line(Array.from({ length: 65 }, (_, i) => {
    const p = new THREE.Vector3(), angle = i / 64 * Math.PI * 2;
    p.setComponent(axis, offset);
    p.setComponent((axis + 1) % 3, Math.cos(angle) * radius);
    p.setComponent((axis + 2) % 3, Math.sin(angle) * radius);
    return p;
  }), color);
}

/** Editing helpers have their own lifecycle; an incomplete solver setup is still editable. */
export type ViewportGizmoMode = 'move' | 'rotate';

export class PhysicsViewport {
  private active = false;
  private gizmoMode: ViewportGizmoMode = 'move';
  private overlay = new Overlay();
  private entries: Entry[] = [];
  private handles: Handle[] = [];
  private hoveredHandle: Handle | null = null;
  private ground: THREE.GridHelper | ReturnType<typeof createTerrainMesh> | null = null;
  private groundKey = '';
  private gizmo: THREE.Object3D | null = null;
  private display: PreviewDisplayOptions | null = null;
  private finishDrag: ((cancel?: boolean) => void) | null = null;
  private suppressClick = false;
  private unbindCamera: (() => void) | null = null;
  private geometry:Geometry|null=null;
  private topologyCache=new Map<string,EditableDeformableTopology>();
  private pointLayer:PointLayer|null=null;
  private coverage:CoverageLayer[]=[];
  private relations:Relation[]=[];
  private statusText='';
  private curveLines: Array<{uuid:string;node:THREE.Line;start:Entry;end:Entry;reference:Vec3[]}> = [];
  private liveCurvePoints = new Map<string,Vec3[]>();
  private curveDrag: {uuid:string;side:'start'|'end'} | null = null;

  setGizmoMode(mode: ViewportGizmoMode): void {
    if (this.gizmoMode === mode) return;
    this.finishDrag?.(true);
    this.gizmoMode = mode;
    if (this.active) this.refresh();
  }
  mount(display: PreviewDisplayOptions): void {
    this.active = true;
    this.display = display;
    this.bindCamera();
    this.refresh();
  }
  unmount(): void {
    this.active = false;
    this.finishDrag?.(true);
    this.unbindCamera?.();
    this.unbindCamera = null;
    this.clearHover();
    this.clear();
    this.geometry=null;this.topologyCache.clear();
    this.liveCurvePoints.clear();
    physicsStore.selectCurveChainEndpoint(null);
    physicsStore.stopPointEdit();
    this.setStatus('');
  }
  private bindCamera(): void {
    if (this.unbindCamera) return;
    const preview = typeof main_preview !== 'undefined' ? main_preview : undefined;
    const controls = preview?.controls as { addEventListener?: (t: string, cb: () => void) => void; removeEventListener?: (t: string, cb: () => void) => void } | undefined;
    const canvas = preview?.canvas;
    const onCamera = () => { this.updateGizmoScale(); this.updateSpatialRelations(); };
    const onHover = (e: PointerEvent) => this.updateHover(e);
    const onLeave = () => this.clearHover();
    const onKey = (e:KeyboardEvent) => this.keyDown(e);
    controls?.addEventListener?.('change', onCamera);
    canvas?.addEventListener('pointermove', onHover);
    canvas?.addEventListener('pointerleave', onLeave);
    if(typeof document!=='undefined')document.addEventListener('keydown',onKey,true);
    this.unbindCamera = () => {
      controls?.removeEventListener?.('change', onCamera);
      canvas?.removeEventListener('pointermove', onHover);
      canvas?.removeEventListener('pointerleave', onLeave);
      if(typeof document!=='undefined')document.removeEventListener('keydown',onKey,true);
    };
  }
  private clear(keepGround = false): void {
    this.clearHover();
    this.clearPointLayer();
    this.coverage=[];this.relations=[];
    if (this.gizmo) disposeHelper(this.gizmo);
    this.gizmo = null;
    this.overlay.clear();
    this.entries.forEach(e => disposeHelper(e.node));
    this.entries = []; this.handles = [];
    this.curveLines.forEach(c => disposeHelper(c.node));
    this.curveLines = [];
    if (!keepGround) this.clearGround();
  }
  private clearGround(): void {
    if (this.ground) {
      this.ground.removeFromParent(); this.ground.geometry.dispose();
      const material = this.ground.material;
      (Array.isArray(material) ? material : [material]).forEach(m => m.dispose());
      this.ground = null;
      this.groundKey = '';
    }
  }
  private refreshGround(world: PhysicsWorldConfig['virtualGround'], root: THREE.Object3D): void {
    if (!world.enabled) return this.clearGround();
    const { seed, amplitude, scale, roughness } = world.terrain;
    const key = world.mode === 'terrain' ? `${seed}:${amplitude}:${scale}:${roughness}` : 'plane';
    if (!this.ground || this.groundKey !== key || this.ground.parent !== root) {
      this.clearGround();
      if (world.mode === 'terrain') this.ground = createTerrainMesh(world);
      else {
        // Blockbench's GridHelper expects a material instead of Three's center-line color.
        const material = new THREE.LineBasicMaterial({ color: 0x777777 });
        this.ground = new THREE.GridHelper(128, 16, material as any);
      }
      this.groundKey = key;
      this.ground.renderOrder = 1;
      root.add(this.ground);
    }
    this.ground.position.y = world.heightY;
  }
  clearCurveHelpers(): void {
    this.finishDrag?.(true);
    physicsStore.selectCurveChainEndpoint(null);
    if (this.gizmo && this.entries.some(e => e.side && e.node === this.gizmo!.parent)) {
      this.clearHover(); disposeHelper(this.gizmo); this.gizmo = null; this.handles = [];
    }
    this.entries.filter(e => e.side).forEach(e => disposeHelper(e.node));
    this.entries = this.entries.filter(e => !e.side);
    this.curveLines.forEach(c => disposeHelper(c.node)); this.curveLines = [];
    this.liveCurvePoints.clear();
  }
  refresh(): void {
    if (!this.active) return;
    if (this.finishDrag) {
      const drag = this.curveDrag, state = physicsStore.state;
      if (drag && (state.selectedGroupUuid !== drag.uuid || state.selectedCurveEndpoint !== drag.side ||
        state.selectedVirtualId || !state.document.groups[drag.uuid]?.curveChain.enabled)) this.finishDrag(true);
      return;
    }
    this.clear(true);
    this.geometry=null;
    if (typeof Project === 'undefined' || !Project?.model_3d || !physicsStore.state.supportedFormat) return this.clearGround();
    const doc = physicsStore.state.document, groups = new Map(Group.all.map(g => [g.uuid, g]));
    let geometry;
    try { geometry = currentGeometry(); }
    catch { return this.clearGround(); }
    this.geometry=geometry;
    for(const uuid of this.topologyCache.keys())if(!doc.groups[uuid]||!groups.has(uuid))this.topologyCache.delete(uuid);
    const ownership=physicsBoneOwners(doc,geometry,Group.all.map(g=>({uuid:g.uuid,name:g.name,path:''})));
    const rigidGeometry={...geometry,bones:geometry.bones.map(b=>{
      const owner=ownership.get(b.name);
      return owner&&!owner.rigidBody.enabled?{...b,cubes:[]}:b;
    })};
    this.refreshGround(doc.world.virtualGround, Project.model_3d);
    const rigidOwners = new Set(Object.values(doc.groups).filter(g => g.rigidBody.enabled).map(g => groups.get(g.groupUuid)?.name).filter(Boolean) as string[]);
    const bodies: Record<string, any> = {};
    for (const [uuid, config] of Object.entries(doc.groups)) {
      const group = groups.get(uuid);
      if (!group?.mesh || !config.rigidBody.enabled && !config.collision.enabled) continue;
      const rigid = config.rigidBody.enabled, r = config.rigidBody;
      const shapes = rigid
        ?rigidCollisionShapes(rigidGeometry,group.name,rigidOwners,r.collisionShape,r.useMargin?r.collisionMargin*16:0,r)
        :animatedCollisionShapes(geometry,group.name,ownership);
      bodies[uuid] = { id: uuid, bone: group.name, center: geometry.bones.find(b => b.name === group.name)?.pivot ?? [0, 0, 0], shapes };
    }
    this.overlay.draw({ joints: {} }, { bodies }, 0, physicsStore.state.selectedVirtualId ? {} : { type: 'body', body: physicsStore.state.selectedGroupUuid });
    this.overlay.nodes.forEach((node: THREE.Object3D) => { node.visible = this.display?.showColliders ?? true; });
    if(!physicsStore.state.selectedVirtualId){
      const uuid=physicsStore.state.selectedGroupUuid,config=doc.groups[uuid],group=groups.get(uuid);
      if(group&&config&&(config.rigidBody.enabled||config.collision.enabled)){
        const c=config.rigidBody.enabled?config.rigidBody:config.collision,node=new THREE.Object3D();
        node.position.fromArray(c.colliderPosition);node.quaternion.copy(objectQuaternion(c.colliderRotation));
        group.mesh.add(node);Project.model_3d.updateMatrixWorld(true);
        if(config.rigidBody.enabled)for(const pick of this.overlay.picks)if(pick.body===uuid)node.attach(pick.node);
        // Keep inherited helpers under their animated child meshes. During a
        // gizmo edit rebuild only their local poses from the shared builder.
        const updateCollider=config.rigidBody.enabled?undefined:()=>{
          const shapes=animatedCollisionShapes(geometry,group.name,ownership);
          for(const pick of this.overlay.picks)if(pick.body===uuid){
            const shape=shapes[pick.index],child=Group.all.find(g=>g.name===shape.bone);
            if(!child)continue;
            pick.node.position.fromArray(this.overlay.local(child,shape.center));
            const q=modelRotation(shape.rotation??[0,0,0]);
            pick.node.quaternion.set(q[0],-q[1],-q[2],q[3]);
          }
        };
        const object:Entry['object']={
          id:`collider:${uuid}`,kind:'collider',enabled:true,visible:true,
          get position(){return c.colliderPosition;},set position(value){c.colliderPosition=value;},
          get rotation(){return c.colliderRotation;},set rotation(value){c.colliderRotation=value;}
        };
        this.entries.push({object,node,groupUuid:uuid,updateCollider});
        if (!physicsStore.state.selectedCurveEndpoint) this.addGizmo(node);
      }
    }
    for (const object of doc.virtualObjects) {
      const parent = object.parentGroupUuid ? groups.get(object.parentGroupUuid)?.mesh : Project.model_3d;
      if (!parent) continue;
      const chosen = object.id === physicsStore.state.selectedVirtualId;
      const color = chosen ? 0xffd166 : object.kind === 'force_field' ? 0x83c868 : object.kind === 'constraint' ? 0xf18fa4 : 0xbda1f1;
      if(object.kind==='pin_zone'&&object.pointKeys.length){
        const keys=new Set(object.pointKeys);
        for(const group of Object.values(doc.groups)){
          if(!(group.cloth.enabled&&group.cloth.pinZoneIds.includes(object.id)||
            group.softBody.enabled&&group.softBody.pinZoneIds.includes(object.id)))continue;
          const owner=groups.get(group.groupUuid);
          if(!owner?.mesh)continue;
          let topology:EditableDeformableTopology;
          try{topology=this.editableTopology(group.groupUuid);}
          catch{continue;} // An incomplete topology remains editable in the panel.
          const positions=topology.points.filter(p=>!p.passive&&keys.has(p.key)).map(p=>new THREE.Vector3().fromArray(p.localPos));
          const node=new THREE.Points(new THREE.BufferGeometry().setFromPoints(positions),
            new THREE.PointsMaterial({color,size:chosen ? .8 : .6,depthTest:false,transparent:true,opacity:object.enabled ? .9 : .35}));
          node.renderOrder=14;owner.mesh.add(node);this.entries.push({object,node});
        }
        continue;
      }
      const node = new THREE.Object3D();
      node.position.fromArray(object.position); node.quaternion.copy(objectQuaternion(object.rotation));
      node.add(this.overlay.marker([0, 0, 0], color, chosen ? .5 : .35));
      if (object.kind === 'pin_zone') {
        if (object.shape === 'box') {
          const box = new THREE.BoxGeometry(...object.scale), edges = new THREE.EdgesGeometry(box); box.dispose();
          node.add(new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color, depthTest: false })));
        } else {
          for (let axis = 0; axis < 3; axis++) {
            const curve = ring(object.radius, axis, color);
            if (object.shape === 'capsule' && axis !== 1) {
              const positions = curve.geometry.getAttribute('position');
              for (let i = 0; i < positions.count; i++) positions.setY(i, positions.getY(i) + Math.sign(positions.getY(i)) * object.scale[1] / 2);
            }
            node.add(curve);
          }
          if (object.shape === 'capsule') node.add(ring(object.radius, 1, color, object.scale[1] / 2), ring(object.radius, 1, color, -object.scale[1] / 2));
        }
      } else if (object.kind === 'force_field') {
        node.add(new THREE.ArrowHelper(new THREE.Vector3(0, 0, 1), new THREE.Vector3(), 6, color, 1.1, .55));
        const radius = Math.max(.2, object.useMaxDistance ? object.maxDistance : 3);
        if (object.falloffType === 'cone') {
          const len = Math.max(2, object.useAxialDistance ? object.axialDistance : radius);
          const coneR = Math.max(.2, Math.tan(Math.min(85, Math.max(1, object.coneAngle)) * radians) * len);
          node.add(ring(coneR, 2, color, len));
          for (let i = 0; i < 4; i++) {
            const a = i * Math.PI / 2;
            node.add(line([new THREE.Vector3(), new THREE.Vector3(Math.cos(a) * coneR, Math.sin(a) * coneR, len)], color));
          }
        } else if (object.falloffType === 'tube') {
          const halfLen = Math.max(1.5, object.useAxialDistance ? object.axialDistance : 4);
          node.add(ring(radius, 2, color, halfLen), ring(radius, 2, color, -halfLen));
          for (let i = 0; i < 4; i++) {
            const a = i * Math.PI / 2;
            node.add(line([
              new THREE.Vector3(Math.cos(a) * radius, Math.sin(a) * radius, -halfLen),
              new THREE.Vector3(Math.cos(a) * radius, Math.sin(a) * radius, halfLen)
            ], color));
          }
        } else {
          for (let axis = 0; axis < 3; axis++) node.add(ring(radius, axis, color));
        }
        if (object.useMinDistance && object.minDistance > 0) {
          node.add(ring(Math.max(.1, object.minDistance), 2, 0xffffff));
        }
      } else {
        for (let axis = 0; axis < 3; axis++) {
          const end = new THREE.Vector3().setComponent(axis, 3);
          node.add(line([end.clone().negate(), end], colors[axis]));
        }
        if (object.constraintType === 'point' && object.angularLimits.x.enabled) {
          const swing = Math.min(175, Math.max(1, object.angularLimits.x.upper)) * radians;
          const r = Math.sin(swing) * 4, y = Math.cos(swing) * 4;
          node.add(ring(Math.max(.1, r), 1, color, y));
          for (let i = 0; i < 4; i++) {
            const a = i * Math.PI / 2;
            node.add(line([new THREE.Vector3(), new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r)], color));
          }
        } else if (object.constraintType === 'hinge' && object.angularLimits.y.enabled) {
          const limit = object.angularLimits.y;
          node.add(line([new THREE.Vector3(), ...Array.from({ length: 33 }, (_, i) => {
            const a = (limit.lower + (limit.upper - limit.lower) * i / 32) * radians;
            return new THREE.Vector3(Math.cos(a) * 4, 0, -Math.sin(a) * 4);
          }), new THREE.Vector3()], color));
        } else if (object.constraintType === 'slider' && object.linearLimits.y.enabled) {
          const lo = object.linearLimits.y.lower, hi = object.linearLimits.y.upper;
          node.add(line([new THREE.Vector3(0, lo, 0), new THREE.Vector3(0, hi, 0)], color));
          node.add(line([new THREE.Vector3(-.6, lo, 0), new THREE.Vector3(.6, lo, 0)], color));
          node.add(line([new THREE.Vector3(-.6, hi, 0), new THREE.Vector3(.6, hi, 0)], color));
        }
      }
      node.traverse(child => {
        child.renderOrder = 14;
        const material = (child as THREE.Mesh).material;
        for (const m of Array.isArray(material) ? material : material ? [material] : []) { m.depthTest = false; m.transparent = true; m.opacity = object.enabled ? .9 : .35; }
      });
      parent.add(node); this.entries.push({ object, node });
      if(object.kind==='constraint')this.addRelations(object,node,groups);
      if(chosen&&object.kind==='pin_zone')this.addZoneCoverage(object,groups);
      if (chosen) this.addGizmo(node);
    }
    this.addCurveChains(groups);
    this.pointEditChanged();
    this.updateSpatialRelations();
    this.setDisplay(this.display ?? physicsStore.state.preview.display);
  }

  private addCurveChains(groups: Map<string,Group>): void {
    if (typeof Modes !== 'undefined' && Modes.id !== PHYSICS_MODE_ID) return;
    const state = physicsStore.state;
    for (const cfg of Object.values(state.document.groups)) {
      const c = cfg.curveChain, selected = !state.selectedVirtualId && state.selectedGroupUuid === cfg.groupUuid;
      if (!c || !(c.enabled || selected && state.activeObjectSection === 'curve_chain')) continue;
      const endpoints = (['start','end'] as const).map(side => {
        const endpoint = c[`${side}Endpoint`], node = new THREE.Object3D();
        const transform = curveEndpointToDisplay(endpoint);
        node.position.copy(transform.position); node.quaternion.copy(transform.quaternion);
        const chosen = selected && state.selectedCurveEndpoint === side;
        const color = chosen ? 0xffe6a1 : side === 'start' ? 0x73d6c5 : 0xdfa2d5;
        // X points along the mirrored model normal; Y is the forward tangent.
        const arrow = new THREE.ArrowHelper(new THREE.Vector3(0,1,0), new THREE.Vector3(), 3, color, .7, .3);
        // ArrowHelper shares its default geometries globally. Own our copies.
        arrow.traverse(child => {
          const mesh = child as THREE.Mesh;
          if (mesh.geometry) mesh.geometry = mesh.geometry.clone();
        });
        node.add(arrow, line([new THREE.Vector3(-1.5,0,0),new THREE.Vector3()],0xf06b68),
          line([new THREE.Vector3(),new THREE.Vector3(0,0,1.1)],0x679de8),
          line([new THREE.Vector3(),new THREE.Vector3(0,(side === 'start' ? 1 : -1)*endpoint.fixedLength,0)],color),
          ring(chosen ? .55 : .4,1,color));
        node.traverse(child => {
          child.renderOrder = 15;
          const material = (child as THREE.Mesh).material;
          for (const m of Array.isArray(material) ? material : material ? [material] : []) m.depthTest = false;
        });
        (groups.get(endpoint.parentGroupUuid)?.mesh ?? Project.model_3d).add(node);
        // An independent draft: pointermove must never mutate the document.
        const entry:Entry = {node,groupUuid:cfg.groupUuid,side,object:{
          id:`${cfg.groupUuid}:${side}`,kind:'curve_endpoint',enabled:c.enabled,visible:true,
          position:[...endpoint.position],rotation:[...endpoint.rotation]}};
        this.entries.push(entry);
        if (chosen) this.addGizmo(node);
        return entry;
      });
      const reference = c.references[0]?.points ?? [];
      const points = this.liveCurvePoints.get(cfg.groupUuid) ?? reference;
      if (points.length) {
        const node = line(points.map(() => new THREE.Vector3()),0x73bfc7);
        node.renderOrder = 13; Project.model_3d.add(node);
        this.curveLines.push({uuid:cfg.groupUuid,node,start:endpoints[0],end:endpoints[1],reference});
      }
    }
    this.updateCurveLines();
  }

  /** Points are in the solver's start-interface frame, not model/world space. */
  setCurveChainPoints(points: Map<string,Vec3[]>): void {
    this.liveCurvePoints = points;
    this.updateCurveLines();
  }
  private updateCurveLines(): void {
    if (!this.curveLines.length) return;
    Project.model_3d.updateMatrixWorld(true);
    for (const c of this.curveLines) {
      const live = this.liveCurvePoints.get(c.uuid), points = live ?? c.reference;
      const attribute = c.node.geometry.getAttribute('position') as THREE.BufferAttribute;
      if (points.length !== attribute.count) continue;
      points.forEach((p,i) => {
        const v = new THREE.Vector3(-p[0],p[1],p[2]);
        if (live) Project.model_3d.worldToLocal(c.start.node.localToWorld(v));
        // During editing, show the socket and its rigid end span at the draft.
        if (this.curveDrag?.uuid === c.uuid && (i < 2 || i >= points.length-2)) {
          const side = i < 2 ? 'start' : 'end', entry = side === 'start' ? c.start : c.end;
          const fixed = physicsStore.state.document.groups[c.uuid].curveChain[`${side}Endpoint`].fixedLength;
          const y = i === 1 ? fixed : i === points.length-2 ? -fixed : 0;
          v.copy(Project.model_3d.worldToLocal(entry.node.localToWorld(new THREE.Vector3(0,y,0))));
        }
        attribute.setXYZ(i,v.x,v.y,v.z);
      });
      attribute.needsUpdate = true;
      c.node.geometry.computeBoundingSphere();
    }
  }

  private editableTopology(uuid:string):EditableDeformableTopology {
    if(!this.geometry)throw new Error('模型拓扑尚未载入。');
    const doc=physicsStore.state.document,bindings=physicsStore.getBoneBindings();
    const signature=editableDeformableTopologySignature(doc,this.geometry,bindings,uuid);
    let topology=this.topologyCache.get(uuid);
    if(topology?.signature!==signature){
      topology=getEditableDeformableTopology(doc,this.geometry,bindings,uuid);
      this.topologyCache.set(uuid,topology);
    }
    return topology;
  }

  private pointCloud(count:number,size:number,color?:number):THREE.Points {
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.BufferAttribute(new Float32Array(count*3),3));
    if(color===undefined)geometry.setAttribute('color',new THREE.BufferAttribute(new Float32Array(count*3),3));
    const cloud=new THREE.Points(geometry,new THREE.PointsMaterial({
      color:color??0xffffff,vertexColors:color===undefined,size,sizeAttenuation:false,
      depthTest:false,depthWrite:false,transparent:true,opacity:1
    }));
    cloud.renderOrder=20;cloud.frustumCulled=false;
    return cloud;
  }

  private clearPointLayer():void {
    if(this.pointLayer)disposeHelper(this.pointLayer.root);
    this.pointLayer=null;
  }

  /** Called for transient state changes. Never refresh helpers or invoke the Bedrock codec here. */
  pointEditChanged():void {
    if(!this.active)return;
    const edit=physicsStore.state.pointEdit;
    if(this.gizmo)this.gizmo.visible=!edit.active;
    if(!edit.active){
      this.clearPointLayer();this.setStatus('');
      if(typeof main_preview!=='undefined'&&main_preview.canvas)main_preview.canvas.style.cursor='';
      return;
    }
    if(this.pointLayer?.topology.ownerUuid!==edit.ownerUuid)this.clearPointLayer();
    if(!this.pointLayer){
      const owner=Group.all.find(g=>g.uuid===edit.ownerUuid);
      if(!owner?.mesh)return;
      let topology:EditableDeformableTopology;
      try{topology=this.editableTopology(edit.ownerUuid);}
      catch(error){this.setStatus(error instanceof Error?error.message:String(error));return;}
      const points=topology.points.filter(p=>!p.passive),root=new THREE.Object3D();
      root.name='simple_physics_point_edit';
      const cloud=this.pointCloud(points.length,7),positions=cloud.geometry.getAttribute('position') as THREE.BufferAttribute;
      points.forEach((p,i)=>positions.setXYZ(i,...p.localPos));
      const hover=this.pointCloud(1,15,0xffffff),start=this.pointCloud(1,13,0x4bfff0),selectedEnds=this.pointCloud(2,12,0xffd166);
      const manual=line([],0xf58bb2,true);
      (manual.material as THREE.Material).dispose();
      manual.material=new THREE.LineBasicMaterial({vertexColors:true,depthTest:false,depthWrite:false,transparent:true,opacity:.95});
      const selected=line([new THREE.Vector3(),new THREE.Vector3()],0xffd166,true);
      (selected.material as THREE.LineBasicMaterial).linewidth=3;
      const dashed=(pairs:EditableDeformableTopology['autoSeams'],color:number,opacity:number)=>{
        const byKey=new Map(points.map(p=>[p.key,p]));
        const vertices=pairs.flatMap(pair=>{
          const a=byKey.get(pair.a),b=byKey.get(pair.b);
          if(!a||!b)return [];
          const end=new THREE.Vector3();
          if(pair.targets)for(const {key,weight} of pair.targets){
            end.addScaledVector(new THREE.Vector3().fromArray(byKey.get(key)!.localPos),weight);
          }else end.fromArray(b.localPos);
          return [new THREE.Vector3().fromArray(a.localPos),end];
        });
        const result=new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(vertices),
          new THREE.LineDashedMaterial({color,dashSize:.3,gapSize:.2,depthTest:false,depthWrite:false,transparent:true,opacity}));
        result.computeLineDistances();return result;
      };
      const auto=dashed(topology.autoSeams,0x77aaa9,.45);
      // Automatic stitches often have exactly coincident endpoints. A muted halo
      // keeps those zero-length links visible without pretending they are manual seams.
      const autoKeys=new Set(topology.autoSeams.flatMap(s=>[s.a,...(s.targets?.map(t=>t.key)??[s.b])]));
      const autoPoints=points.filter(p=>autoKeys.has(p.key)),autoMarkers=this.pointCloud(autoPoints.length,11,0x77aaa9);
      this.setMarker(autoMarkers,autoPoints);
      (autoMarkers.material as THREE.PointsMaterial).opacity=.45;
      const preview=dashed([{a:points[0]?.key??'',b:points[0]?.key??''}],0x4bfff0,.95);
      root.add(auto,autoMarkers,manual,selected,preview,cloud,start,selectedEnds,hover);
      root.traverse(n=>{n.renderOrder=20;n.frustumCulled=false;});
      auto.renderOrder=18;manual.renderOrder=18;autoMarkers.renderOrder=19;
      selected.renderOrder=21;preview.renderOrder=21;
      start.renderOrder=22;selectedEnds.renderOrder=22;hover.renderOrder=23;
      owner.mesh.add(root);
      this.pointLayer={root,topology,points,cloud,hover,start,selectedEnds,manual,selected,preview,seamSignature:''};
    }
    this.updatePointHighlights();
  }

  private setMarker(marker:THREE.Points,points:EditableDeformablePoint[]):void {
    marker.visible=points.length>0;
    const attribute=marker.geometry.getAttribute('position') as THREE.BufferAttribute;
    points.forEach((p,i)=>attribute.setXYZ(i,...p.localPos));
    attribute.needsUpdate=true;
    marker.geometry.setDrawRange(0,points.length);
  }

  private updatePointHighlights():void {
    const layer=this.pointLayer;if(!layer)return;
    const edit=physicsStore.state.pointEdit,keys=new Set(edit.selectedKeys),byKey=new Map(layer.points.map(p=>[p.key,p]));
    const colors=layer.cloud.geometry.getAttribute('color') as THREE.BufferAttribute,color=new THREE.Color();
    layer.points.forEach((p,i)=>{
      color.setHex(p.key===edit.hoveredKey?0xffffff:p.key===edit.seamStartKey?0x4bfff0:keys.has(p.key)?0xffc44d:0xb6dfff);
      colors.setXYZ(i,color.r,color.g,color.b);
    });
    colors.needsUpdate=true;
    const hovered=edit.hoveredKey?byKey.get(edit.hoveredKey):undefined,start=edit.seamStartKey?byKey.get(edit.seamStartKey):undefined;
    this.setMarker(layer.hover,hovered?[hovered]:[]);this.setMarker(layer.start,start?[start]:[]);
    const seams=physicsStore.state.document.groups[edit.ownerUuid]?.seams??[];
    const signature=JSON.stringify(seams);
    if(signature!==layer.seamSignature){
      layer.seamSignature=signature;
      const positions:number[]=[],values:number[]=[];
      for(const seam of seams){
        const a=byKey.get(seam.a),b=byKey.get(seam.b);if(!a||!b)continue;
        positions.push(...a.localPos,...b.localPos);
        color.setHex(0xf58bb2);values.push(color.r,color.g,color.b,color.r,color.g,color.b);
      }
      layer.manual.geometry.dispose();
      layer.manual.geometry=new THREE.BufferGeometry();
      layer.manual.geometry.setAttribute('position',new THREE.BufferAttribute(new Float32Array(positions),3));
      layer.manual.geometry.setAttribute('color',new THREE.BufferAttribute(new Float32Array(values),3));
    }
    const seam=edit.selectedSeamIndex===null?undefined:seams[edit.selectedSeamIndex];
    const a=seam?byKey.get(seam.a):undefined,b=seam?byKey.get(seam.b):undefined;
    this.setMarker(layer.selectedEnds,a&&b?[a,b]:[]);
    this.updateSegment(layer.selected,a,b);
    this.updateSegment(layer.preview,start,hovered&&hovered!==start?hovered:undefined,true);
    const detail=hovered?`点 ${hovered.key} | ${hovered.sourceBone}`:'';
    const spacing=start&&hovered?` | 参考间距 ${Math.hypot(...start.rest.map((n,i)=>n-hovered.rest[i])).toFixed(3)}`:'';
    this.setStatus(edit.mode==='seams'
      ?`${detail}${spacing}${detail?' | ':''}${start?'已选起点 A，点击终点创建连接，Esc 取消':seam?'已选手动连接，Delete 删除':'点击网格点选择起点 A；点击连接可选择；Esc 退出'}`
      :`${detail}${detail?' | ':''}已选 ${edit.selectedKeys.length} 点；Shift 单击增减，Esc 退出`);
  }

  private updateSegment(node:THREE.Line,a?:EditableDeformablePoint,b?:EditableDeformablePoint,dashed=false):void {
    node.visible=Boolean(a&&b);if(!a||!b)return;
    const positions=node.geometry.getAttribute('position') as THREE.BufferAttribute;
    positions.setXYZ(0,...a.localPos);positions.setXYZ(1,...b.localPos);positions.needsUpdate=true;
    if(dashed){
      let distances=node.geometry.getAttribute('lineDistance') as THREE.BufferAttribute;
      if(!distances){distances=new THREE.BufferAttribute(new Float32Array(2),1);node.geometry.setAttribute('lineDistance',distances);}
      distances.setX(0,0);distances.setX(1,Math.hypot(...a.localPos.map((n,i)=>n-b.localPos[i])));distances.needsUpdate=true;
    }
  }

  private setStatus(text:string):void {
    if(this.statusText===text)return;
    this.statusText=text;
    if(typeof Blockbench!=='undefined'&&typeof Blockbench.setStatusBarText==='function')Blockbench.setStatusBarText(text||undefined);
  }

  private projectedPoints(event:MouseEvent):Array<{point:EditableDeformablePoint;x:number;y:number;depth:number;distance:number;rayDistance:number}> {
    const layer=this.pointLayer;if(!layer||typeof main_preview==='undefined')return [];
    const preview=main_preview,rect=preview.canvas.getBoundingClientRect();
    Project.model_3d.updateMatrixWorld(true);
    preview.camera.updateMatrixWorld(true);
    const ray=this.ray(preview,event).ray;
    return layer.points.flatMap(point=>{
      const world=new THREE.Vector3().fromArray(point.localPos).applyMatrix4(layer.root.matrixWorld);
      const screen=world.clone().project(preview.camera);
      if(screen.z< -1||screen.z>1)return [];
      const x=rect.left+(screen.x+1)*rect.width/2,y=rect.top+(1-screen.y)*rect.height/2;
      return [{point,x,y,depth:world.distanceToSquared(ray.origin),distance:Math.hypot(x-event.clientX,y-event.clientY),
        rayDistance:ray.distanceToPoint(world)}];
    });
  }

  private pickPoint(event:MouseEvent):EditableDeformablePoint|null {
    const hits=this.projectedPoints(event).filter(p=>p.distance<=14);
    hits.sort((a,b)=>Math.abs(a.distance-b.distance)>.75?a.distance-b.distance:
      Math.abs(a.rayDistance-b.rayDistance)>1e-5?a.rayDistance-b.rayDistance:a.depth-b.depth);
    return hits[0]?.point??null;
  }

  private pickSeam(event:MouseEvent):number|null {
    const projected=new Map(this.projectedPoints(event).map(p=>[p.point.key,p]));
    const seams=physicsStore.state.document.groups[physicsStore.state.pointEdit.ownerUuid]?.seams??[];
    let selected:number|null=null,best=8,front=Infinity;
    seams.forEach((seam,index)=>{
      const a=projected.get(seam.a),b=projected.get(seam.b);if(!a||!b)return;
      const dx=b.x-a.x,dy=b.y-a.y,length=dx*dx+dy*dy;
      const t=length?Math.max(0,Math.min(1,((event.clientX-a.x)*dx+(event.clientY-a.y)*dy)/length)):0;
      const distance=Math.hypot(event.clientX-a.x-t*dx,event.clientY-a.y-t*dy),depth=a.depth+(b.depth-a.depth)*t;
      if(distance<best||distance===best&&depth<front){selected=index;best=distance;front=depth;}
    });
    return selected;
  }

  private pointClick(event:MouseEvent):void {
    const edit=physicsStore.state.pointEdit,point=this.pickPoint(event);
    if(edit.mode==='weights'){
      physicsStore.togglePointSelection(point?.key??'',event.shiftKey);
    }else if(point){
      physicsStore.selectSeam(null);
      if(!edit.seamStartKey)physicsStore.setSeamStart(point.key);
      else if(edit.seamStartKey!==point.key){
        const result=physicsStore.addSeamBetween(edit.ownerUuid,edit.seamStartKey,point.key,
          edit.draftSeamLength,edit.draftSeamStiffness,edit.draftSeamDamping);
        if(!result.ok)this.setStatus(result.message??'无法创建连接。');
      }
    }else{
      const seam=this.pickSeam(event);
      physicsStore.setSeamStart(null);physicsStore.selectSeam(seam);
    }
    event.preventDefault();event.stopPropagation();
  }

  hover(event:PointerEvent):void { this.updateHover(event); }

  keyDown(event:KeyboardEvent):boolean {
    if(event.defaultPrevented||!this.active||!physicsStore.state.pointEdit.active||event.key!=='Escape')return false;
    const target=event.target as HTMLElement|null;
    if(target?.isContentEditable||['INPUT','TEXTAREA','SELECT'].includes(target?.tagName??''))return false;
    const edit=physicsStore.state.pointEdit;
    if(edit.mode==='seams'&&edit.seamStartKey)physicsStore.setSeamStart(null);
    else physicsStore.stopPointEdit();
    event.preventDefault();event.stopPropagation();return true;
  }

  private addZoneCoverage(zone:PinZoneObject,groups:Map<string,Group>):void {
    for(const config of Object.values(physicsStore.state.document.groups)){
      if(!(config.cloth.enabled&&config.cloth.pinZoneIds.includes(zone.id)||
        config.softBody.enabled&&config.softBody.pinZoneIds.includes(zone.id)))continue;
      const owner=groups.get(config.groupUuid)?.mesh;if(!owner)continue;
      let topology:EditableDeformableTopology;
      try{topology=this.editableTopology(config.groupUuid);}catch{continue;}
      const cloud=this.pointCloud(topology.points.length,9);
      owner.add(cloud);this.entries.push({object:zone,node:cloud});
      this.coverage.push({zone,owner,topology,cloud});
    }
  }

  private addRelations(object:RigidBodyConstraintObject,node:THREE.Object3D,groups:Map<string,Group>):void {
    Project.model_3d.updateMatrixWorld(true);
    const targets=[object.objectAUuid,object.objectBUuid].map(uuid=>{
      const group=groups.get(uuid);if(!group?.mesh)return undefined;
      const bounds=new THREE.Box3(),inverse=new THREE.Matrix4().copy(group.mesh.matrixWorld).invert();
      const visit=(g:Group)=>{
        for(const child of g.children){
          if(child instanceof Cube&&child.mesh?.geometry){
            const geometry=child.mesh.geometry;if(!geometry.boundingBox)geometry.computeBoundingBox();
            if(geometry.boundingBox)bounds.union(geometry.boundingBox.clone().applyMatrix4(
              new THREE.Matrix4().multiplyMatrices(inverse,child.mesh.matrixWorld)));
          }else if(child instanceof Group){
            const cfg=physicsStore.state.document.groups[child.uuid];
            if(!cfg||!cfg.rigidBody.enabled&&!cfg.cloth.enabled&&!cfg.softBody.enabled)visit(child);
          }
        }
      };
      visit(group);
      return {mesh:group.mesh,center:bounds.isEmpty()?new THREE.Vector3():bounds.getCenter(new THREE.Vector3())};
    });
    const lines=[0x7abaff,0xf2a283].map(color=>{
      const result=line([new THREE.Vector3(),new THREE.Vector3()],color);
      (result.material as THREE.LineBasicMaterial).opacity=.55;
      result.frustumCulled=false;result.renderOrder=13;node.add(result);return result;
    });
    this.relations.push({object,node,lines,targets});
  }

  /** Reuses buffers during gizmo drags and simulation frames; never exports/rebuilds topology. */
  updateSpatialRelations():void {
    this.updateCurveLines();
    if(!this.coverage.length&&!this.relations.length)return;
    Project.model_3d.updateMatrixWorld(true);
    for(const relation of this.relations){
      relation.lines.forEach((line,i)=>{
        const target=relation.targets[i];line.visible=Boolean(target);if(!target)return;
        const end=relation.node.worldToLocal(target.mesh.localToWorld(target.center.clone()));
        const positions=line.geometry.getAttribute('position') as THREE.BufferAttribute;
        positions.setXYZ(1,end.x,end.y,end.z);positions.needsUpdate=true;
      });
    }
    for(const {zone,owner,topology,cloud} of this.coverage){
      const parent=zone.parentGroupUuid?Group.all.find(g=>g.uuid===zone.parentGroupUuid)?.mesh:Project.model_3d;
      if(!parent){cloud.geometry.setDrawRange(0,0);continue;}
      const matrix=new THREE.Matrix4().copy(parent.matrixWorld).invert().multiply(owner.matrixWorld);
      const covered=new Map(evaluateZoneCoveredKeys(zone,topology.points,matrix).map(p=>[p.key,p.weight]));
      const positions=cloud.geometry.getAttribute('position') as THREE.BufferAttribute;
      const colors=cloud.geometry.getAttribute('color') as THREE.BufferAttribute;
      let index=0;
      for(const point of topology.points){
        const weight=covered.get(point.key);if(weight===undefined)continue;
        positions.setXYZ(index,...point.localPos);
        const color=new THREE.Color(0x635777).lerp(new THREE.Color(0xffd166),Math.max(0,Math.min(1,weight)));
        colors.setXYZ(index++,color.r,color.g,color.b);
      }
      positions.needsUpdate=true;colors.needsUpdate=true;cloud.geometry.setDrawRange(0,index);
    }
  }

  private addGizmo(target: THREE.Object3D): void {
    const root = this.gizmo = new THREE.Object3D();
    target.add(root);
    const isRotate = this.gizmoMode === 'rotate';
    for (let axis = 0; axis < 3; axis++) {
      if (isRotate) {
        const circle = ring(4.5, axis, colors[axis]);
        root.add(circle);
        this.handles.push({ node: circle, axis, rotate: true });
      } else {
        const dir = new THREE.Vector3().setComponent(axis, 1);
        const arrow = new THREE.ArrowHelper(dir, new THREE.Vector3(), 6, colors[axis], 1.3, .55);
        arrow.traverse(child => {
          const mesh = child as THREE.Mesh;
          if (mesh.geometry?.clone) mesh.geometry = mesh.geometry.clone();
        });
        root.add(arrow);
        this.handles.push({ node: arrow, axis, rotate: false });
      }
    }
    root.traverse(child => {
      child.renderOrder = 20;
      const material = (child as THREE.Mesh).material;
      for (const m of Array.isArray(material) ? material : material ? [material] : []) m.depthTest = false;
    });
    this.updateGizmoScale();
  }
  private updateGizmoScale(): void {
    if (!this.gizmo || typeof main_preview === 'undefined' || typeof main_preview.calculateControlScale !== 'function') return;
    const worldPos = this.gizmo.getWorldPosition(new THREE.Vector3());
    const s = Math.max(.35, main_preview.calculateControlScale(worldPos) * .75);
    this.gizmo.scale.setScalar(s);
  }
  private setHandleColor(handle: Handle, color: number): void {
    handle.node.traverse(child => {
      const material = (child as THREE.Mesh).material;
      for (const m of Array.isArray(material) ? material : material ? [material] : []) {
        if ('color' in m && m.color && typeof (m.color as THREE.Color).setHex === 'function') {
          (m.color as THREE.Color).setHex(color);
        }
      }
    });
  }
  private clearHover(): void {
    if(physicsStore.state.pointEdit.active)physicsStore.setHoveredPoint(null);
    if (this.hoveredHandle) {
      this.setHandleColor(this.hoveredHandle, colors[this.hoveredHandle.axis]);
      this.hoveredHandle = null;
    }
    if (typeof main_preview !== 'undefined' && main_preview.canvas) {
      main_preview.canvas.style.cursor = '';
    }
  }
  private updateHover(event: PointerEvent): void {
    if(this.active&&!this.finishDrag&&physicsStore.state.pointEdit.active){
      const point=this.pickPoint(event);
      physicsStore.setHoveredPoint(point?.key??null);
      if(typeof main_preview!=='undefined'&&main_preview.canvas)main_preview.canvas.style.cursor=point?'crosshair':'';
      return;
    }
    if (!this.active || this.finishDrag || !this.handles.length || typeof main_preview === 'undefined') return;
    const hit = this.handles.map(h => ({ h, hit: this.ray(main_preview, event).intersectObject(h.node, true)[0] }))
      .filter(item => item.hit).sort((a, b) => a.hit!.distance - b.hit!.distance)[0]?.h ?? null;
    if (hit === this.hoveredHandle) return;
    if (this.hoveredHandle) this.setHandleColor(this.hoveredHandle, colors[this.hoveredHandle.axis]);
    this.hoveredHandle = hit;
    if (hit) this.setHandleColor(hit, 0xffffff);
    if (main_preview.canvas) main_preview.canvas.style.cursor = hit ? 'pointer' : '';
  }
  setDisplay(display: PreviewDisplayOptions): void {
    this.display = display;
    if (this.ground) this.ground.visible = display.showVirtualGround;
    for (const p of this.overlay.picks) {
      const group = physicsStore.state.document.groups[p.body];
      p.node.visible = display.showColliders && Boolean(group?.rigidBody.enabled || group?.collision.enabled);
    }
    for (const { object, node } of this.entries) node.visible = object.visible &&
      (object.kind==='curve_endpoint'?true:object.kind==='collider'?display.showColliders:object.kind === 'constraint' ? display.showConstraints : object.kind === 'force_field' ? display.showForceFields : display.showPinZones);
  }
  private ray(preview: Preview, event: MouseEvent): THREE.Raycaster {
    const rect = preview.canvas.getBoundingClientRect(), ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2), preview.camera);
    ray.params.Line = { threshold: Math.max(.15, preview.calculateControlScale(new THREE.Vector3()) * .15) };
    ray.params.Points = { threshold: Math.max(.15, preview.calculateControlScale(new THREE.Vector3()) * .15) };
    return ray;
  }
  contextMenu(event: MouseEvent): boolean {
    if(!this.active||typeof Modes==='undefined'||Modes.id!==PHYSICS_MODE_ID||
      typeof main_preview==='undefined'||!main_preview.canvas)return false;
    Project.model_3d.updateMatrixWorld(true);
    const ray=this.ray(main_preview,event);
    const entry=this.entries.filter(e=>!e.groupUuid&&e.node.visible)
      .map(e=>({entry:e,hit:ray.intersectObject(e.node,true)[0]}))
      .filter(e=>e.hit).sort((a,b)=>a.hit!.distance-b.hit!.distance)[0]?.entry;
    if(!entry)return false;
    const object=entry.object,id=object.id;
    physicsStore.selectVirtualObject(id);
    event.preventDefault();event.stopPropagation();
    new Menu([
      {name:'复制',icon:'content_copy',click:()=>physicsStore.duplicateVirtualObject(id)},
      {name:object.visible?'隐藏':'显示',icon:object.visible?'visibility_off':'visibility',
        click:()=>physicsStore.toggleVirtualObjectVisibility(id)},
      '_',
      {name:'删除',icon:'delete',click:()=>physicsStore.deleteVirtualObject(id)}
    ]).open(event);
    return true;
  }
  click(event: MouseEvent, pickedElement?: OutlinerElement): void {
    if (this.suppressClick) { this.suppressClick = false; event.preventDefault(); return; }
    if (!this.active || event.button !== 0 || this.finishDrag) return;
    if(physicsStore.state.pointEdit.active){this.pointClick(event);return;}
    const preview = main_preview, ray = this.ray(preview, event);
    Project.model_3d.updateMatrixWorld(true);
    const rect = preview.canvas.getBoundingClientRect();
    const endpoint = this.entries.filter(e => e.side && e.node.visible).map(e => {
      const p = e.node.getWorldPosition(new THREE.Vector3()).project(preview.camera);
      const distance = Math.hypot((p.x+1)*rect.width/2+rect.left-event.clientX,(1-p.y)*rect.height/2+rect.top-event.clientY);
      return {e, hit:ray.intersectObject(e.node,true)[0], distance: p.z >= -1 && p.z <= 1 ? distance : Infinity};
    }).filter(h => h.hit || h.distance < 12).sort((a,b) => a.distance-b.distance)[0]?.e;
    if (endpoint) {
      physicsStore.selectGroupByUuid(endpoint.groupUuid!);
      physicsStore.selectCurveChainEndpoint(endpoint.side!);
      event.preventDefault(); event.stopPropagation();
      return;
    }
    let selected: Entry | undefined, distance = 12;
    for (const entry of this.entries.filter(e => e.node.visible&&!e.groupUuid)) {
      const p = entry.node.getWorldPosition(new THREE.Vector3()).project(preview.camera);
      if (p.z < -1 || p.z > 1) continue;
      const d = Math.hypot((p.x + 1) * rect.width / 2 + rect.left - event.clientX, (1 - p.y) * rect.height / 2 + rect.top - event.clientY);
      if (d < distance) { selected = entry; distance = d; }
    }
    if (!selected) {
      selected = this.entries.filter(e => e.node.visible&&!e.groupUuid).map(e => ({ e, hit: ray.intersectObject(e.node, true)[0] }))
        .filter(e => e.hit).sort((a, b) => a.hit!.distance - b.hit!.distance)[0]?.e;
    }
    if (selected) { physicsStore.selectVirtualObject(selected.object.id); return; }
    const hit = this.overlay.pick(preview, (event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2);
    if (hit?.body && this.display?.showColliders) {
      physicsStore.selectGroupByUuid(hit.body);
      return;
    }
    const raycastHit = !pickedElement ? preview.raycast?.(event) : false;
    const element = pickedElement ?? (raycastHit ? (raycastHit.cube ?? raycastHit.element) : undefined);
    let group: Group | undefined;
    if (element instanceof Group) {
      group = element;
    } else if (element && element.parent instanceof Group) {
      group = element.parent;
    }
    if (group) {
      physicsStore.selectGroupByUuid(group.uuid);
      return;
    }
    physicsStore.selectVirtualObject('');
    this.refresh();
  }
  pointerDown(event: PointerEvent): boolean {
    if (!this.active || event.button !== 0 || this.finishDrag) return false;
    // Point clicks are routed by click(); never begin a V/R drag while editing points.
    if(physicsStore.state.pointEdit.active)return false;
    const preview = main_preview, entry = this.entries.find(e => e.node.visible&&(e.groupUuid
      ?!physicsStore.state.selectedVirtualId&&e.groupUuid===physicsStore.state.selectedGroupUuid&&
        (e.side ? e.side === physicsStore.state.selectedCurveEndpoint : !physicsStore.state.selectedCurveEndpoint)
      :e.object.id===physicsStore.state.selectedVirtualId));
    if (!entry) return false;
    Project.model_3d.updateMatrixWorld(true);
    const hit = this.handles.map(h => ({ h, hit: this.ray(preview, event).intersectObject(h.node, true)[0] }))
      .filter(item => item.hit).sort((a, b) => a.hit!.distance - b.hit!.distance)[0];
    if (!hit || !this.startDrag(entry, hit.h, preview, event)) return false;
    event.preventDefault(); event.stopPropagation();
    return true;
  }
  private startDrag(entry: Entry, handle: Handle, preview: Preview, event: PointerEvent): boolean {
    // Commit one edit on release; pointer moves only update the draft and helpers.
    if (physicsStore.state.preview.playback === 'playing') physicsStore.setPlayback('paused');
    const { object, node } = entry, project = Project;
    const startPosition = object.position.slice() as Vec3, startRotation = object.rotation.slice() as Vec3;
    const origin = node.getWorldPosition(new THREE.Vector3()), worldQ = node.getWorldQuaternion(new THREE.Quaternion());
    const axis = new THREE.Vector3().setComponent(handle.axis, 1).applyQuaternion(worldQ);
    const view = preview.camera.getWorldDirection(new THREE.Vector3());
    const normal = handle.rotate ? axis : view.clone().addScaledVector(axis, -view.dot(axis)).normalize();
    if (normal.lengthSq() < 1e-8) return false;
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, origin);
    const start = this.ray(preview, event).ray.intersectPlane(plane, new THREE.Vector3());
    if (!start) return false;
    if (entry.side) this.curveDrag = {uuid:entry.groupUuid!,side:entry.side};
    const parentInverse = node.parent!.matrixWorld.clone().invert(), initialQ = node.quaternion.clone();
    const controlsEnabled = preview.controls.enabled;
    preview.controls.enabled = false;
    let moved = false;
    const move = (e: PointerEvent) => {
      if (Project !== project) { finish(true); return; }
      const p = this.ray(preview, e).ray.intersectPlane(plane, new THREE.Vector3());
      if (!p) return;
      moved = true;
      const axisLabel = ['X', 'Y', 'Z'][handle.axis];
      if (handle.rotate) {
        const a = start.clone().sub(origin).normalize(), b = p.sub(origin).normalize();
        let deg = Math.atan2(axis.dot(a.clone().cross(b)), a.dot(b)) / radians;
        const snapDeg = e.shiftKey && e.ctrlKey ? 0.25 : e.ctrlKey ? 1 : e.shiftKey ? 15 : 0;
        if (snapDeg > 0) deg = Math.round(deg / snapDeg) * snapDeg;
        node.quaternion.copy(initialQ).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3().setComponent(handle.axis, 1), deg * radians));
        object.rotation = entry.side ? curveEndpointFromDisplay(node).rotation : objectRotation(node.quaternion);
        if (typeof Blockbench !== 'undefined' && typeof Blockbench.setStatusBarText === 'function') {
          Blockbench.setStatusBarText(`旋转 ${axisLabel}: ${deg >= 0 ? '+' : ''}${deg.toFixed(1)}°`);
        }
      } else {
        let delta = p.sub(start).dot(axis);
        const gridStep = typeof canvasGridSize === 'function' ? canvasGridSize(e.shiftKey, e.ctrlKey) : (e.shiftKey ? 0.25 : 1);
        if (gridStep > 0) delta = Math.round(delta / gridStep) * gridStep;
        node.position.copy(origin).addScaledVector(axis, delta).applyMatrix4(parentInverse);
        object.position = entry.side ? curveEndpointFromDisplay(node).position : node.position.toArray() as Vec3;
        if (typeof Blockbench !== 'undefined' && typeof Blockbench.setStatusBarText === 'function') {
          Blockbench.setStatusBarText(`移动 ${axisLabel}: ${delta >= 0 ? '+' : ''}${delta.toFixed(2)}`);
        }
      }
      entry.updateCollider?.();
      this.updateSpatialRelations();
      physicsStore.state.revision++;
      e.preventDefault(); e.stopPropagation();
    };
    const up = () => finish();
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); finish(true); } };
    const blur = () => finish(true);
    const finish = (cancel = false) => {
      document.removeEventListener('pointermove', move, true); document.removeEventListener('pointerup', up, true);
      document.removeEventListener('pointercancel', blur, true);
      document.removeEventListener('keydown', key, true); window.removeEventListener('blur', blur);
      preview.controls.enabled = controlsEnabled; this.finishDrag = null; this.curveDrag = null;
      if (typeof Blockbench !== 'undefined' && typeof Blockbench.setStatusBarText === 'function') Blockbench.setStatusBarText();
      if (cancel || Project !== project) { object.position = startPosition; object.rotation = startRotation; }
      else if (entry.side) {
        if (moved && (object.position.some((n,i) => Math.abs(n-startPosition[i])>1e-8) ||
          object.rotation.some((n,i) => Math.abs(n-startRotation[i])>1e-8))) {
          try {
            physicsStore.updateCurveChainEndpoint(entry.groupUuid!,entry.side,{position:object.position,rotation:object.rotation});
          } catch (e) {
            Blockbench.showQuickMessage(e instanceof Error ? e.message : String(e),4000);
          }
        }
      } else physicsStore.notifyDocumentChanged();
      if (moved && !cancel) {
        this.suppressClick = true;
        setTimeout(() => { this.suppressClick = false; }, 0);
      }
      this.refresh();
    };
    this.finishDrag = finish;
    document.addEventListener('pointermove', move, true); document.addEventListener('pointerup', up, true);
    document.addEventListener('pointercancel', blur, true);
    document.addEventListener('keydown', key, true); window.addEventListener('blur', blur);
    event.preventDefault();
    return true;
  }
  cancelDrag(): void { this.finishDrag?.(true); }
}
