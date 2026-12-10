import type { IPhysicsPreviewHook, PreviewMountTarget, PreviewTestImpulseKind } from '../hooks/preview';
import type { PreviewDisplayOptions } from '../types/physics';
import { physicsStore } from '../state/store';
import { currentScene } from './blockbench';
import { simulateRigidScene } from './rigid';
import { isDeformable, type PhysicsScene } from './scene';
import { simulateDeformableScene } from './deformable';
import { DeformableMesh } from './deformable-preview';
import { capturePose, applyTransforms } from './ragdoll/preview/transforms.js';
import { PhysicsViewport } from './viewport';
import { setPreviewTime, pauseNativeTimeline, withNativeTimeline } from '../ui/native-timeline';

/** Uses Blockbench's native preview and the exported scalar program. */
export class PhysicsPreview implements IPhysicsPreviewHook {
  private modal: Preview | null = null;
  private mounts = new Set<PreviewMountTarget>();
  private display: PreviewDisplayOptions | null = null;
  private editor = new PhysicsViewport();
  private debug: THREE.LineSegments | null = null;
  private state: {
    project: ModelProject; groups: Group[]; root: THREE.Object3D; scene: PhysicsScene;
    simulation: ReturnType<typeof simulateRigidScene> | ReturnType<typeof simulateDeformableScene>;
    generated: DeformableMesh | null; animationTime: number; originalTime: number;
    saved: Array<{ mesh: THREE.Object3D; position: THREE.Vector3; quaternion: THREE.Quaternion; scale: THREE.Vector3; visible: boolean }>;
    cubes: Array<{ mesh: THREE.Object3D; visible: boolean }>;
  } | null = null;

  onMount(ctx: Parameters<IPhysicsPreviewHook['onMount']>[0]): void {
    this.mounts.add(ctx.target);
    this.display = ctx.display;
    if (ctx.target === 'modal_window' && ctx.container && !this.modal) {
      ctx.container.replaceChildren();
      this.modal = new Preview({ id: 'simple_physics_preview' });
      ctx.container.appendChild(this.modal.node);
      this.modal.node.style.width = '100%';
      this.modal.node.style.height = '100%';
      this.modal.loadAnglePreset({ position: [-48, 32, -48], target: [0, 12, 0], projection: 'perspective' });
      this.modal.resize(ctx.container.clientWidth, ctx.container.clientHeight);
    }
    this.editor.mount(ctx.display);
  }
  onUnmount(target: PreviewMountTarget): void {
    this.mounts.delete(target);
    if (target === 'modal_window') { this.modal?.delete(); this.modal = null; }
    if (!this.mounts.size) {
      this.editor.unmount();
      physicsStore.resetPreview();
    }
  }
  onResize(target: PreviewMountTarget, width: number, height: number): void {
    if (target === 'modal_window') this.modal?.resize(Math.max(1, width), Math.max(1, height));
  }
  onPlaybackChange(state: string): void {
    if (state === 'stopped') this.onReset();
    else if (state === 'playing') this.ensureSimulation();
    else if (state === 'paused') this.draw();
  }
  onAdvance(dt: number): void {
    this.ensureSimulation();
    if (!this.state) return;
    if (this.state.project !== Project) { this.onReset(); return; }
    this.state.animationTime += dt;
    this.sampleAnimation();
    this.state.simulation.setPoses(capturePose(this.state.groups,this.state.root,THREE));
    this.state.simulation.step(dt);
    this.draw();
  }
  onSeek(time: number): void {
    // The native Animator has just drawn the authored pose. Reapply physics
    // in the same event turn; never dispose the solver or its generated mesh.
    this.ensureSimulation();
    if (!this.state || this.state.project !== Project) return;
    this.state.animationTime = time;
    this.sampleAnimation();
    this.state.simulation.setPoses(capturePose(this.state.groups, this.state.root, THREE));
    // Capture the authored pose without advancing physics, including the
    // ordinary animated bones used as parents of rigid-scene force fields.
    this.state.simulation.step(0);
    this.draw();
  }
  private ensureSimulation(): void {
    if (this.state) return;
    if (!Project || !physicsStore.state.supportedFormat) throw new Error('请先打开 Bedrock 版实体项目。');
    const scene = currentScene(), groups = Group.all.slice(), root = Project.model_3d;
    if (!root) throw new Error('3D 预览视口尚未就绪。');
    if(isDeformable(scene)&&Texture.all.length>1)throw new Error('布料与软体预览仅支持单张纹理，请先合并纹理。');
    const saved = [root,...groups.map(group=>group.mesh)].map(mesh => ({ mesh, position: mesh.position.clone(),
      quaternion: mesh.quaternion.clone(), scale: mesh.scale.clone(), visible: mesh.visible }));
    const cubes = Cube.all.map(c => ({ mesh: c.mesh, visible: c.mesh.visible }));
    try {
      pauseNativeTimeline();
      withNativeTimeline(()=>{
        if (physicsStore.state.preview.syncWithAnimation && Animator.selected) Animator.preview();
        else Animator.showDefaultPose();
      });
      root.updateMatrixWorld(true);
      const poses = capturePose(groups, root, THREE);
      const simulation = isDeformable(scene)?simulateDeformableScene(scene,poses):simulateRigidScene(scene, poses);
      this.state = { project: Project, groups, root, scene, simulation, saved, generated:null,
        animationTime:Timeline.time,originalTime:Timeline.time,
        cubes };
      if(isDeformable(scene))this.state.generated=new DeformableMesh(scene,root);
      this.buildOverlay();
      this.draw();
    } catch (error) {
      this.state?.generated?.dispose();this.clearOverlay();
      this.state = null;
      Canvas.updateAll();
      for (const s of saved) {
        s.mesh.position.copy(s.position); s.mesh.quaternion.copy(s.quaternion);
        s.mesh.scale.copy(s.scale); s.mesh.visible=s.visible; s.mesh.updateMatrix();
      }
      for (const c of cubes) c.mesh.visible=c.visible;
      root.updateMatrixWorld(true);
      throw error;
    }
  }
  private sampleAnimation():void {
    if(!this.state)return;
    if(physicsStore.state.preview.syncWithAnimation&&Animator.selected){
      const animation:any=Animator.selected,length=animation.length||0;
      const time=length>0?(animation.loop==='loop'?this.state.animationTime%length:Math.min(length,this.state.animationTime)):this.state.animationTime;
      setPreviewTime(time);
      withNativeTimeline(()=>Animator.preview());
    }else Animator.showDefaultPose(true);
    this.state.root.updateMatrixWorld(true);
  }
  private buildOverlay(): void {
    this.clearOverlay();
    if (!this.state) return;
    const { scene, root } = this.state;
    this.editor.refresh();
    const vectorGeometry = new THREE.BufferGeometry();
    vectorGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array((isDeformable(scene)?scene.points.length:scene.rig.bodies.length) * 6), 3));
    this.debug = new THREE.LineSegments(vectorGeometry, new THREE.LineBasicMaterial({ color: 0xf277dc, depthTest: false }));
    root.add(this.debug);
    this.applyDisplay();
  }
  private draw(): void {
    if (!this.state) return;
    const transforms = this.state.simulation.transforms();
    if (transforms.some((t: any) => [...t.position, ...t.rotation, ...t.scale].some(n => !Number.isFinite(n)))) {
      this.onReset();
      throw new Error('物理模拟数值溢出，已重置为初始姿态。');
    }
    applyTransforms([...this.state.groups,...(this.state.generated?.groups??[])], transforms);
    if(this.state.generated&&isDeformable(this.state.scene))this.state.generated.updateDebug(this.state.scene,this.state.simulation.scope.v);
    this.state.root.updateMatrixWorld(true);
    if (this.debug) {
      const positions = this.debug.geometry.getAttribute('position') as THREE.BufferAttribute;
      const v = this.state.simulation.scope.v;
      if(isDeformable(this.state.scene))this.state.scene.points.forEach((_point,i)=>{
        const x=-v[`dr${i}x`],y=v[`dr${i}y`],z=v[`dr${i}z`];
        positions.setXYZ(i*2,x,y,z);
        positions.setXYZ(i*2+1,x-v[`dv${i}x`]*.05,y+v[`dv${i}y`]*.05,z-v[`dv${i}z`]*.05);
      });
      else this.state.scene.rig.bodies.forEach((_body: any, i: number) => {
        const x = -v[`b${i}x`] * 16, y = v[`b${i}y`] * 16, z = -v[`b${i}z`] * 16;
        positions.setXYZ(i * 2, x, y, z);
        positions.setXYZ(i * 2 + 1, x - v[`b${i}vx`] * 4, y + v[`b${i}vy`] * 4, z - v[`b${i}vz`] * 4);
      });
      positions.needsUpdate = true; this.debug.geometry.computeBoundingSphere();
    }
    this.applyDisplay();
  }
  onReset(): void {
    const state = this.state;
    this.state = null;
    this.clearOverlay();
    if (state) {
      state.generated?.dispose();
      if(state.project===Project)setPreviewTime(state.originalTime);
      if (state.project === Project) Canvas.updateAll();
      for (const s of state.saved) {
        s.mesh.position.copy(s.position); s.mesh.quaternion.copy(s.quaternion);
        s.mesh.scale.copy(s.scale); s.mesh.visible = s.visible; s.mesh.updateMatrix();
      }
      for (const c of state.cubes) c.mesh.visible = c.visible;
      state.root.updateMatrixWorld(true);
    }
    this.editor.refresh();
  }
  onDisplayOptionsChange(display: PreviewDisplayOptions): void { this.display = display; this.applyDisplay(); }
  private applyDisplay(): void {
    if (!this.display) return;
    if (this.debug) this.debug.visible = this.display.showDebugVectors;
    this.editor.setDisplay(this.display);
    // Hide cube meshes, never bone meshes: helpers remain visible and children
    // continue inheriting their simulated transforms.
    if (this.state) {
      const scene=this.state.scene;
      for (const cube of Cube.all) if (cube.mesh) cube.mesh.visible = this.display.showModelMesh && cube.visibility &&
        !(isDeformable(scene)&&cube.parent instanceof Group&&scene.hiddenBones.has(cube.parent.name));
      if(this.state.generated){
        this.state.generated.container.visible=this.display.showModelMesh;
        this.state.generated.colliders.visible=this.display.showColliders;
        this.state.generated.pins.visible=this.display.showPinZones;
        this.state.generated.subdivisions.visible=this.display.showClothSubdivision;
      }
    }
  }
  onTriggerTestImpulse(kind: PreviewTestImpulseKind): void {
    try {
      if (kind === 'drop') { physicsStore.resetPreview(); this.ensureSimulation(); physicsStore.setPlayback('playing'); return; }
      this.ensureSimulation();
      if (!this.state) return;
      const { simulation, scene } = this.state;
      const v = simulation.scope.v;
      if(isDeformable(scene)){
        v.dsleep=0;v.dquiet=0;
        scene.points.forEach((point,i)=>{
          if(point.pin>=1)return;
          v[`dv${i}x`]+=(kind==='wind_gust'?6:(i%2?-1:1)*(kind==='shake'?8:16));
          v[`dv${i}y`]+=kind==='wind_gust'?0:kind==='shake'?3:16;
        });
        if(!scene.rigid){physicsStore.setPlayback('playing');return;}
      }
      const rigid=isDeformable(scene)?scene.rigid!:scene;
      v.sleep = 0;
      for (let i = 0; i < rigid.rig.bodies.length; i++) {
        if(rigid.rig.bodies[i].kinematic)continue;
        v[`body_sleep${i}`]=0;
        const mass = rigid.rig.bodies[i].mass;
        if (kind === 'wind_gust') v[`b${i}vx`] += 0.6 / mass;
        else if (kind === 'shake') { v[`b${i}vx`] += (i % 2 ? -1 : 1) * 0.8; v[`b${i}vy`] += 0.3; }
        else {
          v[`b${i}vx`] += (i % 2 ? -1 : 1) * 2 / mass;
          v[`b${i}vy`] += 2 / mass;
        }
      }
      physicsStore.setPlayback('playing');
    } catch (error) {
      Blockbench.showMessageBox({ title: '物理预览', message: String(error), icon: 'error' });
    }
  }
  onDocumentUpdated(): void { this.onReset(); }
  onSelectionChange(): void { this.editor.refresh(); }
  onViewportClick(event: MouseEvent): void { this.editor.click(event); }
  onViewportPointerDown(event: PointerEvent): boolean { return this.editor.pointerDown(event); }
  private clearOverlay(): void {
    if (this.debug) {
      this.debug.removeFromParent(); this.debug.geometry.dispose();
      (this.debug.material as THREE.Material).dispose(); this.debug = null;
    }
  }
  dispose(): void { this.editor.unmount(); this.onReset(); this.modal?.delete(); this.modal = null; this.mounts.clear(); }
}
