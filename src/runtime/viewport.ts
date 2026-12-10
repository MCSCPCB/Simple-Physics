import { physicsStore } from '../state/store';
import type { PreviewDisplayOptions, VirtualPhysicsObject, Vec3 } from '../types/physics';
import { currentGeometry } from './blockbench';
import { rigidCollisionShapes, animatedCollisionShapes, physicsBoneOwners } from './collision-shapes';
import { Overlay } from './ragdoll/blockbench/overlay.js';
import { displayRotation, quaternionEuler, boneFrames, toLocal } from './ragdoll/rig.js';
import { modelRotation } from './ragdoll/core/math.mjs';
import { createTerrainMesh } from './terrain';
import { deformableSelectionPoints, type Point } from './deformable-geometry';

type Entry = { object: Pick<VirtualPhysicsObject,'id'|'enabled'|'visible'|'position'|'rotation'> & {kind:VirtualPhysicsObject['kind']|'collider'}; node: THREE.Object3D; groupUuid?:string; updateCollider?:()=>void };
type Handle = { node: THREE.Object3D; axis: number; rotate: boolean };
const colors = [0xf06b68, 0x83c868, 0x679de8];
const radians = Math.PI / 180;

/** Inverse of displayRotation/modelRotation used by the constraint and pin builders. */
export function objectQuaternion(rotation: Vec3): THREE.Quaternion {
  const [x, y, z, w] = modelRotation(displayRotation(rotation));
  return new THREE.Quaternion(x, -y, -z, w);
}
export function objectRotation(q: THREE.Quaternion): Vec3 {
  const display = quaternionEuler([q.x, -q.y, -q.z, q.w]);
  return [-display[0], -display[1], display[2]];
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
function line(points: THREE.Vector3[], color: number, segments = false) {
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
export class PhysicsViewport {
  private active = false;
  private overlay = new Overlay();
  private entries: Entry[] = [];
  private handles: Handle[] = [];
  private ground: THREE.GridHelper | THREE.InstancedMesh | null = null;
  private gizmo: THREE.Object3D | null = null;
  private display: PreviewDisplayOptions | null = null;
  private finishDrag: ((cancel?: boolean) => void) | null = null;
  private suppressClick = false;

  mount(display: PreviewDisplayOptions): void { this.active = true; this.display = display; this.refresh(); }
  unmount(): void { this.active = false; this.finishDrag?.(true); this.clear(); }
  private clear(): void {
    if (this.gizmo) disposeHelper(this.gizmo);
    this.gizmo = null;
    this.overlay.clear();
    this.entries.forEach(e => disposeHelper(e.node));
    this.entries = []; this.handles = [];
    if (this.ground) {
      this.ground.removeFromParent(); this.ground.geometry.dispose();
      const material = this.ground.material;
      (Array.isArray(material) ? material : [material]).forEach(m => m.dispose());
      this.ground = null;
    }
  }
  refresh(): void {
    if (!this.active || this.finishDrag) return;
    this.clear();
    if (typeof Project === 'undefined' || !Project?.model_3d || !physicsStore.state.supportedFormat) return;
    const doc = physicsStore.state.document, groups = new Map(Group.all.map(g => [g.uuid, g]));
    let geometry;
    try { geometry = currentGeometry(); }
    catch { return; }
    const ownership=physicsBoneOwners(doc,geometry,Group.all.map(g=>({uuid:g.uuid,name:g.name,path:''})));
    const rigidGeometry={...geometry,bones:geometry.bones.map(b=>{
      const owner=ownership.get(b.name);
      return owner&&!owner.rigidBody.enabled?{...b,cubes:[]}:b;
    })};
    const world = doc.world.virtualGround;
    if (world.enabled) {
      if (world.mode === 'terrain') this.ground = createTerrainMesh(world);
      else {
        const material = new THREE.LineBasicMaterial({ color: 0x777777 });
        this.ground = new THREE.GridHelper(128, 16, material as any);
        this.ground.position.y = world.heightY;
      }
      Project.model_3d.add(this.ground);
      this.ground.renderOrder = 1;
    }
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
        this.entries.push({object,node,groupUuid:uuid,updateCollider});this.addGizmo(node);
      }
    }
    const selectedPoints=new Map<string,Point[]>(),frames=boneFrames(geometry);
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
          const owner=groups.get(group.groupUuid),bone=geometry.bones.find(b=>b.name===owner?.name);
          if(!owner||!bone)continue;
          let points=selectedPoints.get(group.groupUuid);
          if(!points){
            try{points=deformableSelectionPoints(group,geometry,physicsStore.getBoneBindings(),doc);}
            catch{continue;} // An incomplete topology remains editable in the panel.
            selectedPoints.set(group.groupUuid,points);
          }
          const pivot=bone.pivot??[0,0,0],positions=points.filter(p=>keys.has(p.key)).map(p=>{
            const local=toLocal(frames.get(bone.name),p.rest).map((n:number,i:number)=>n-pivot[i]);
            return new THREE.Vector3(-local[0],local[1],local[2]);
          });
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
        node.add(new THREE.ArrowHelper(new THREE.Vector3(0, 1, 0), new THREE.Vector3(), 6, color, 1, .5));
        const radius = object.useMaxDistance ? object.maxDistance : 3;
        for (let axis = 0; axis < 3; axis++) node.add(ring(Math.max(.1, radius), axis, color));
      } else {
        for (let axis = 0; axis < 3; axis++) {
          const end = new THREE.Vector3().setComponent(axis, 3);
          node.add(line([end.clone().negate(), end], colors[axis]));
        }
        const limit = object.angularLimits.y;
      if (limit.enabled) node.add(line([new THREE.Vector3(), ...Array.from({ length: 33 }, (_, i) => {
        const a = (limit.lower + (limit.upper - limit.lower) * i / 32) * radians;
        return new THREE.Vector3(Math.cos(a) * 4, 0, -Math.sin(a) * 4);
      }), new THREE.Vector3()], color));
      }
      node.traverse(child => {
        child.renderOrder = 14;
        const material = (child as THREE.Mesh).material;
        for (const m of Array.isArray(material) ? material : material ? [material] : []) { m.depthTest = false; m.transparent = true; m.opacity = object.enabled ? .9 : .35; }
      });
      parent.add(node); this.entries.push({ object, node });
      if (chosen) this.addGizmo(node);
    }
    this.setDisplay(this.display ?? physicsStore.state.preview.display);
  }
  private addGizmo(target: THREE.Object3D): void {
    const root = this.gizmo = new THREE.Object3D();
    target.add(root);
    for (let axis = 0; axis < 3; axis++) {
      const end = new THREE.Vector3().setComponent(axis, 7);
      const arrow = new THREE.ArrowHelper(end.clone().normalize(), new THREE.Vector3(), 7, colors[axis], 1.2, .6);
      const circle = ring(5, axis, colors[axis]);
      root.add(arrow, circle);
      this.handles.push({ node: arrow, axis, rotate: false }, { node: circle, axis, rotate: true });
    }
    root.traverse(child => {
      child.renderOrder = 20;
      const material = (child as THREE.Mesh).material;
      for (const m of Array.isArray(material) ? material : material ? [material] : []) m.depthTest = false;
    });
  }
  setDisplay(display: PreviewDisplayOptions): void {
    this.display = display;
    if (this.ground) this.ground.visible = display.showVirtualGround;
    for (const p of this.overlay.picks) {
      const group = physicsStore.state.document.groups[p.body];
      p.node.visible = display.showColliders && Boolean(group?.rigidBody.enabled || group?.collision.enabled);
    }
    for (const { object, node } of this.entries) node.visible = object.visible &&
      (object.kind==='collider'?display.showColliders:object.kind === 'constraint' ? display.showConstraints : object.kind === 'force_field' ? display.showForceFields : display.showPinZones);
  }
  private ray(preview: Preview, event: MouseEvent): THREE.Raycaster {
    const rect = preview.canvas.getBoundingClientRect(), ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2), preview.camera);
    ray.params.Line = { threshold: Math.max(.15, preview.calculateControlScale(new THREE.Vector3()) * .15) };
    return ray;
  }
  click(event: MouseEvent, pickedElement?: OutlinerElement): void {
    if (this.suppressClick) { this.suppressClick = false; event.preventDefault(); return; }
    if (!this.active || event.button !== 0 || this.finishDrag) return;
    const preview = main_preview, ray = this.ray(preview, event);
    Project.model_3d.updateMatrixWorld(true);
    const rect = preview.canvas.getBoundingClientRect();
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
    const preview = main_preview, entry = this.entries.find(e => e.node.visible&&(e.groupUuid
      ?!physicsStore.state.selectedVirtualId&&e.groupUuid===physicsStore.state.selectedGroupUuid:e.object.id===physicsStore.state.selectedVirtualId));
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
    const parentInverse = node.parent!.matrixWorld.clone().invert(), initialQ = node.quaternion.clone();
    const controlsEnabled = preview.controls.enabled;
    preview.controls.enabled = false;
    let moved = false;
    const move = (e: PointerEvent) => {
      if (Project !== project) { finish(true); return; }
      const p = this.ray(preview, e).ray.intersectPlane(plane, new THREE.Vector3());
      if (!p) return;
      moved = true;
      if (handle.rotate) {
        const a = start.clone().sub(origin).normalize(), b = p.sub(origin).normalize();
        let angle = Math.atan2(axis.dot(a.clone().cross(b)), a.dot(b));
        if (e.shiftKey) angle = Math.round(angle / (5 * radians)) * 5 * radians;
        node.quaternion.copy(initialQ).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3().setComponent(handle.axis, 1), angle));
        object.rotation = objectRotation(node.quaternion);
      } else {
        let delta = p.sub(start).dot(axis);
        if (e.shiftKey) delta = Math.round(delta * 2) / 2;
        node.position.copy(origin).addScaledVector(axis, delta).applyMatrix4(parentInverse);
        object.position = node.position.toArray() as Vec3;
      }
      entry.updateCollider?.();
      physicsStore.state.revision++;
      e.preventDefault(); e.stopPropagation();
    };
    const up = () => finish();
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); finish(true); } };
    const blur = () => finish(true);
    const finish = (cancel = false) => {
      document.removeEventListener('pointermove', move, true); document.removeEventListener('pointerup', up, true);
      document.removeEventListener('keydown', key, true); window.removeEventListener('blur', blur);
      preview.controls.enabled = controlsEnabled; this.finishDrag = null;
      if (cancel || Project !== project) { object.position = startPosition; object.rotation = startRotation; }
      else physicsStore.notifyDocumentChanged();
      if (moved && !cancel) {
        this.suppressClick = true;
        setTimeout(() => { this.suppressClick = false; }, 0);
      }
      this.refresh();
    };
    this.finishDrag = finish;
    document.addEventListener('pointermove', move, true); document.addEventListener('pointerup', up, true);
    document.addEventListener('keydown', key, true); window.addEventListener('blur', blur);
    event.preventDefault();
    return true;
  }
}
