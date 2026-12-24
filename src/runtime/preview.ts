import type { IPhysicsPreviewHook, PreviewMountTarget, PreviewTestImpulseKind } from '../hooks/preview';
import type { PreviewDisplayOptions, Vec3 } from '../types/physics';
import { physicsStore } from '../state/store';
import { currentScene } from './blockbench';
import { isDeformable, isQuasiStaticOnly, simulatePhysicsScene, type PhysicsScene } from './scene';
import { DeformableMesh } from './deformable-preview';
import { displayTiles } from './deformable-geometry';
import { CurveChainMesh } from './curve-chain-preview';
import { capturePose, applyTransforms } from './ragdoll/preview/transforms.js';
import { PhysicsViewport } from './viewport';
import { setPreviewTime, pauseNativeTimeline, withNativeTimeline } from '../ui/native-timeline';
import { PreviewHistory } from './history';
import { bakeSamples, type BoneSample, type BakeSample, type BakeOptions, type BakedAnimation } from './bake';
import { isBakedGroup } from './baked-geometry';
import { encodePhysicsGif, validateGifOptions, type GifExportOptions } from './gif-export';

function saveMeshPose(mesh: THREE.Object3D) {
  return { mesh, position: mesh.position.clone(), quaternion: mesh.quaternion.clone(),
    scale: mesh.scale.clone(), visible: mesh.visible };
}
function restoreMeshPoses(saved: ReturnType<typeof saveMeshPose>[]) {
  for (const s of saved) {
    s.mesh.position.copy(s.position); s.mesh.quaternion.copy(s.quaternion);
    s.mesh.scale.copy(s.scale); s.mesh.visible = s.visible; s.mesh.updateMatrix();
  }
}

/** Uses Blockbench's native preview and the exported scalar program. */
export class PhysicsPreview implements IPhysicsPreviewHook {
  getClothWarnings(groupUuid:string) {
    const scene=this.state?.scene;
    return scene&&isDeformable(scene)?scene.clothWarnings.filter(w=>w.groupUuid===groupUuid).map(w=>w.message):[];
  }
  getCurveChainDiagnostics() { return this.state?.simulation.diagnostics()??[]; }
  private modal: Preview | null = null;
  private mounts = new Set<PreviewMountTarget>();
  private display: PreviewDisplayOptions | null = null;
  private editor = new PhysicsViewport();
  private debug: THREE.LineSegments | null = null;
  private history=new PreviewHistory();
  private seekVersion=0;
  private baking=false;
  private impulses:Array<{frame:number;kind:PreviewTestImpulseKind}>=[];
  private inputChanges=new Map<number,Map<string,number>>();
  getInput(key:string) {
    const simulation=this.state?.simulation;
    return simulation&&'inputs' in simulation?simulation.inputs.get(key):undefined;
  }
  setInput(key:string,value:number){
    const state=this.state;
    if(!state||!('inputs' in state.simulation))return false;
    if(this.baking||!Number.isFinite(value))return true;
    this.seekVersion++;physicsStore.cancelPendingSeek(state.animationTime);
    const frame=Math.round(state.animationTime*60);
    for(const f of this.inputChanges.keys())if(f>frame)this.inputChanges.delete(f);
    state.simulation.inputs.set(key,value);
    this.inputChanges.set(frame,new Map(state.simulation.inputs));
    this.history.truncate(frame);
    return true;
  }
  private replayInputs(frame:number,seek=false){
    const state=this.state;
    if(!state||!('inputs' in state.simulation)||!this.inputChanges.size)return;
    let values=this.inputChanges.get(frame);
    if(!values&&seek){
      for(const [f,entry] of this.inputChanges)if(f<=frame)values=entry;
      values??=new Map(state.scene.document.world.previewInputs.map(i=>[i.key,i.value]));
    }
    if(!values)return;
    state.simulation.inputs.clear();
    for(const [key,value] of values)state.simulation.inputs.set(key,value);
  }
  private pointEditSession:object|null=null;
  private state: {
    project: ModelProject; groups: Group[]; root: THREE.Object3D; scene: PhysicsScene;
    simulation: ReturnType<typeof simulatePhysicsScene>;
    generated: DeformableMesh | null; animationTime: number; originalTime: number;
    curveMeshes: CurveChainMesh | null;
    saved: Array<{ mesh: THREE.Object3D; position: THREE.Vector3; quaternion: THREE.Quaternion; scale: THREE.Vector3; visible: boolean }>;
    cubes: Array<{ mesh: THREE.Object3D; visible: boolean }>;
  } | null = null;

  onMount(ctx: Parameters<IPhysicsPreviewHook['onMount']>[0]): void {
    this.mounts.add(ctx.target);
    this.display = ctx.display;
    if (ctx.target === 'modal_window' && ctx.container) {
      ctx.container.replaceChildren();
      const created = !this.modal;
      this.modal ??= new Preview({ id: 'simple_physics_preview' });
      ctx.container.appendChild(this.modal.node);
      this.modal.node.style.width = '100%';
      this.modal.node.style.height = '100%';
      if (created) this.modal.loadAnglePreset({ position: [-48, 32, -48], target: [0, 12, 0], projection: 'perspective' });
      this.onResize('modal_window', ctx.container.clientWidth, ctx.container.clientHeight);
    }
    this.editor.mount(ctx.display);
  }
  onUnmount(target: PreviewMountTarget): void {
    this.mounts.delete(target);
    if (target === 'main_viewport') this.editor.clearCurveHelpers?.();
    if (target === 'modal_window') { this.modal?.delete(); this.modal = null; }
    if (!this.mounts.size) {
      this.editor.unmount();
      physicsStore.resetPreview();
    }
  }
  onResize(target: PreviewMountTarget, width: number, height: number): void {
    if (target === 'modal_window' && width > 0 && height > 0 && this.modal) {
      this.modal.resize(Math.max(1, Math.round(width)), Math.max(1, Math.round(height)));
      this.modal.render();
    }
  }
  onPlaybackChange(state: string): void {
    if(state==='playing'&&this.baking)throw new Error('正在烘焙，请等待完成后播放。');
    if (state === 'stopped') this.onReset();
    else if (state === 'playing') this.ensureSimulation();
    else if (state === 'paused') this.draw();
  }
  onAdvance(dt: number,render=true): void {
    if(this.baking)throw new Error('正在烘焙，请等待完成后单步。');
    this.ensureSimulation();
    if (!this.state) return;
    if (this.state.project !== Project) { this.onReset(); return; }
    this.state.animationTime += dt;
    this.sampleAnimation();
    this.state.simulation.setPoses(capturePose(this.state.groups,this.state.root,THREE));
    this.state.simulation.step(dt);
    const frame=Math.round(this.state.animationTime*60);
    this.replayInputs(frame);
    this.impulses.filter(e=>e.frame===frame).forEach(e=>this.applyImpulse(e.kind));
    if(frame%10===0)this.history.put(frame,this.state.simulation.snapshot(true));
    if(render)this.draw();
  }
  async onSeek(time: number): Promise<void> {
    if(this.baking)throw new Error('正在烘焙，请等待完成。');
    if(!Number.isFinite(time)||time<0||time>600)throw new Error('物理预览回放范围为 0–600 秒。');
    // Only the requested time is published to the native timeline UI.
    setPreviewTime(time);
    this.ensureSimulation();
    if (!this.state || this.state.project !== Project) return;
    const state=this.state,version=++this.seekVersion,target=Math.round(time*60);
    if(state.scene&&isQuasiStaticOnly(state.scene)){
      const visible=[...(state.saved??[]).map(s=>s.mesh),...(state.cubes??[]).map(c=>c.mesh)].map(saveMeshPose);
      const snapshot=state.simulation.snapshot(true),previousTime=state.animationTime;
      try{
        state.animationTime=time;
        this.sampleAnimation(time);
        state.simulation.setPoses(capturePose(state.groups,state.root,THREE));
        state.simulation.step(0);
        this.draw();
        this.history.put(target,state.simulation.snapshot(true));
      }catch(error){
        state.simulation.restore(snapshot);state.animationTime=previousTime;
        restoreMeshPoses(visible);state.root.updateMatrixWorld(true);
        throw error;
      }finally{withNativeTimeline(()=>{Timeline.time=time;});}
      return;
    }
    const checkpoint=this.history.at(target)!;
    const visiblePose=[...state.saved.map(s=>s.mesh),...state.cubes.map(c=>c.mesh)].map(saveMeshPose);
    const restoreVisiblePose=()=>{restoreMeshPoses(visiblePose);state.root.updateMatrixWorld(true);};
    let completed=false;
    try {
      state.simulation.restore(checkpoint.snapshot);
      this.replayInputs(checkpoint.frame,true);
      state.animationTime=checkpoint.frame/60;
      let slice=performance.now();
      for(let frame=checkpoint.frame+1;frame<=target;frame++){
        if(this.state!==state||version!==this.seekVersion)return;
        state.animationTime=frame/60;this.sampleAnimation(time);
        state.simulation.setPoses(capturePose(state.groups,state.root,THREE));
        state.simulation.step(1/60);
        this.replayInputs(frame);
        this.impulses.filter(e=>e.frame===frame).forEach(e=>this.applyImpulse(e.kind));
        if(frame%10===0&&frame<target)this.history.put(frame,state.simulation.snapshot(true));
        if(performance.now()-slice>12&&frame<target){
          // Animator.preview mutates native meshes even without draw(). Never
          // expose that intermediate animation pose to the render loop.
          restoreVisiblePose();
          await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
          if(this.state!==state||version!==this.seekVersion)return;
          slice=performance.now();
        }
      }
      this.sampleAnimation(time);this.draw();
      this.history.put(target,state.simulation.snapshot(true));
      completed=true;
    } finally {
      if(this.state===state&&version===this.seekVersion){
        withNativeTimeline(()=>{Timeline.time=time;});
        if(!completed)restoreVisiblePose();
      }
    }
  }
  private ensureSimulation(): void {
    if(physicsStore.state.pointEdit.active)physicsStore.stopPointEdit();
    if (this.state) return;
    if (!Project || !physicsStore.state.supportedFormat) throw new Error('请先打开 Bedrock 版实体项目。');
    const scene = currentScene(), groups = Group.all.filter(group=>!isBakedGroup(group)), root = Project.model_3d;
    if (!root) throw new Error('3D 预览视口尚未就绪。');
    // Animator.preview also touches native baked groups, even though they are not solver input.
    const saved = [root,...Group.all.map(group=>group.mesh)].map(saveMeshPose);
    const cubes = Cube.all.map(c => ({ mesh: c.mesh, visible: c.mesh.visible }));
    const originalTime=Timeline.time;
    try {
      pauseNativeTimeline();
      withNativeTimeline(()=>{
        try {
          Timeline.time=0;
          if (physicsStore.state.preview.syncWithAnimation && Animator.selected) Animator.preview();
          else Animator.showDefaultPose();
        } finally { Timeline.time=originalTime; }
      });
      root.updateMatrixWorld(true);
      const poses = capturePose(groups, root, THREE);
      const simulation = simulatePhysicsScene(scene,poses);
      this.state = { project: Project, groups, root, scene, simulation, saved, generated:null,curveMeshes:null,
        animationTime:0,originalTime,
        cubes };
      this.history.clear();this.history.put(0,simulation.snapshot(true));
      if(isDeformable(scene))this.state.generated=new DeformableMesh(scene,root);
      if(scene.curveChains)this.state.curveMeshes=new CurveChainMesh(scene.curveChains,groups);
      this.buildOverlay();
      // Newly generated helpers have not received a simulated pose yet.
      if(this.state.generated){
        const generated=this.state.generated;
        for(const node of [generated.container,generated.colliders,generated.pins,generated.subdivisions])node.visible=false;
      }
      this.state.curveMeshes?.display(false);
      if(isDeformable(scene)&&scene.clothWarnings.length){
        physicsStore.state.revision++;
        if(typeof Blockbench!=='undefined')Blockbench.showQuickMessage?.(scene.clothWarnings[0].message,5000);
      }
    } catch (error) {
      this.state?.generated?.dispose();this.state?.curveMeshes?.dispose();this.clearOverlay();
      this.state = null;
      Canvas.updateAll();
      throw error;
    } finally {
      withNativeTimeline(()=>{Timeline.time=originalTime;});
      restoreMeshPoses(saved);
      for (const c of cubes) c.mesh.visible=c.visible;
      root.updateMatrixWorld(true);
    }
  }
  private sampleAnimation(targetTime?:number):void {
    if(!this.state)return;
    if(physicsStore.state.preview.syncWithAnimation&&Animator.selected){
      const animation:any=Animator.selected,length=animation.length||0;
      const time=length>0?(animation.loop==='loop'?this.state.animationTime%length:Math.min(length,this.state.animationTime)):this.state.animationTime;
      if(targetTime===undefined){
        setPreviewTime(time);
        withNativeTimeline(()=>Animator.preview());
      }else withNativeTimeline(()=>{
        try { Timeline.time=time;Animator.preview(); }
        finally { Timeline.time=targetTime; }
      });
    }else withNativeTimeline(()=>Animator.showDefaultPose(true));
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
    applyTransforms([...this.state.groups,...(this.state.generated?.groups??[]),...(this.state.curveMeshes?.groups??[])], transforms);
    this.applyDisplay();
    if(this.state.generated&&isDeformable(this.state.scene))this.state.generated.updateDebug(this.state.scene,this.state.simulation.scope.v);
    this.state.root.updateMatrixWorld(true);
    this.updateCurveHelpers();
    this.editor.updateSpatialRelations();
    if (this.debug?.visible) {
      const positions = this.debug.geometry.getAttribute('position') as THREE.BufferAttribute;
      const v = this.state.simulation.scope.v;
      if(isDeformable(this.state.scene))this.state.scene.points.forEach((point,i)=>{
        const x=-v[`dr${i}x`],y=v[`dr${i}y`],z=v[`dr${i}z`];
        const speed=point.passive?[0,0,0]:['x','y','z'].map(a=>v[`dv${i}${a}`]);
        positions.setXYZ(i*2,x,y,z);
        positions.setXYZ(i*2+1,x-speed[0]*.05,y+speed[1]*.05,z-speed[2]*.05);
      });
      else this.state.scene.rig.bodies.forEach((_body: any, i: number) => {
        const x = -v[`b${i}x`] * 16, y = v[`b${i}y`] * 16, z = -v[`b${i}z`] * 16;
        positions.setXYZ(i * 2, x, y, z);
        positions.setXYZ(i * 2 + 1, x - v[`b${i}vx`] * 4, y + v[`b${i}vy`] * 4, z - v[`b${i}vz`] * 4);
      });
      positions.needsUpdate = true; this.debug.geometry.computeBoundingSphere();
    }
    if (!this.baking) this.modal?.render();
  }
  onReset(): void {
    this.editor.cancelDrag?.();
    this.seekVersion++;this.history.clear();this.impulses=[];this.inputChanges.clear();
    const state = this.state;
    this.state = null;
    if (state?.scene?.curveChains || state?.scene&&isDeformable(state.scene)&&state.scene.clothWarnings.length) physicsStore.state.revision++;
    this.clearOverlay();
    if (state) {
      state.generated?.dispose();
      state.curveMeshes?.dispose();
      if(state.project===Project)setPreviewTime(state.originalTime);
      if (state.project === Project) Canvas.updateAll();
      for (const s of state.saved) {
        s.mesh.position.copy(s.position); s.mesh.quaternion.copy(s.quaternion);
        s.mesh.scale.copy(s.scale); s.mesh.visible = s.visible; s.mesh.updateMatrix();
      }
      for (const c of state.cubes) c.mesh.visible = c.visible;
      state.root.updateMatrixWorld(true);
    }
    this.editor.setCurveChainPoints?.(new Map());
    this.editor.refresh();
  }
  onDisplayOptionsChange(display: PreviewDisplayOptions): void {
    this.display = display;
    if(this.state)this.draw();
    else { this.applyDisplay(); this.modal?.render(); }
  }
  private applyDisplay(): void {
    if (!this.display) return;
    if (this.debug) this.debug.visible = this.display.showDebugVectors;
    this.editor.setDisplay(this.display);
    // Hide cube meshes, never bone meshes: helpers remain visible and children
    // continue inheriting their simulated transforms.
    if (this.state) {
      const scene=this.state.scene;
      for (const cube of Cube.all) if (cube.mesh) cube.mesh.visible = this.display.showModelMesh && cube.visibility &&
        !(cube.parent instanceof Group&&isBakedGroup(cube.parent)) &&
        !(isDeformable(scene)&&cube.parent instanceof Group&&scene.hiddenBones.has(cube.parent.name))&&
        !(cube.parent instanceof Group&&this.state.curveMeshes?.hiddenBones.has(cube.parent.name));
      this.state.curveMeshes?.display(this.display.showModelMesh);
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
      if(this.baking)throw new Error('正在烘焙，请等待完成后施加测试扰动。');
      if (kind === 'drop') { physicsStore.resetPreview(); this.ensureSimulation(); physicsStore.setPlayback('playing'); return; }
      this.ensureSimulation();
      if (!this.state) return;
      this.seekVersion++;physicsStore.cancelPendingSeek(this.state.animationTime);
      const frame=Math.round(this.state.animationTime*60);
      this.impulses=this.impulses.filter(e=>e.frame<=frame);
      this.impulses.push({frame,kind});this.applyImpulse(kind);
      this.history.truncate(frame);this.history.put(frame,this.state.simulation.snapshot(true));
      physicsStore.setPlayback('playing');
    } catch (error) {
      Blockbench.showMessageBox({ title: '物理预览', message: String(error), icon: 'error' });
    }
  }
  private applyImpulse(kind:PreviewTestImpulseKind):void {
      if(!this.state)return;
      const { simulation, scene } = this.state;
      const v = simulation.scope.v;
      if(isDeformable(scene)){
        v.dsleep=0;v.dquiet=0;
        scene.points.forEach((point,i)=>{
          if(point.passive||point.pin>=1)return;
          v[`dv${i}x`]+=(kind==='wind_gust'?6:(i%2?-1:1)*(kind==='shake'?8:16));
          v[`dv${i}y`]+=kind==='wind_gust'?0:kind==='shake'?3:16;
        });
        if(!scene.rigid)return;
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
  }
  onDocumentUpdated(): void { if(this.state)this.onReset(); }
  onSelectionChange(): void { this.editor.refresh(); }
  onNativeFrame(): void {
    // Silent solver sampling must not publish intermediate helper positions.
    if (!this.state) this.editor.updateSpatialRelations();
  }
  private updateCurveHelpers(): void {
    const state = this.state;
    if (!state?.scene.curveChains) return;
    const readPoints = state.simulation.points;
    if(!readPoints)return;
    const points = new Map<string,Vec3[]>();
    state.scene.curveChains.chains.forEach((chain,index) => {
      const values=readPoints(index);
      if (values.every(p => p.every(Number.isFinite))) points.set(chain.groupUuid,values);
    });
    this.editor.setCurveChainPoints(points);
    // Diagnostics are outside Vue's document; invalidate the compact panel bar.
    physicsStore.state.revision++;
  }
  onPointEditChanged(): void {
    const edit=physicsStore.state.pointEdit;
    if(edit.active&&this.pointEditSession!==edit){
      this.pointEditSession=edit;
      // Store has stopped the clock/restored the solver. Pick against the model's
      // actual reference pose, not a previously sampled native animation frame.
      if(typeof Animator!=='undefined')Animator.showDefaultPose(true);
      if(typeof Project!=='undefined'&&Project?.model_3d)Project.model_3d.updateMatrixWorld(true);
      this.editor.refresh();
    }else if(!edit.active&&this.pointEditSession){
      this.pointEditSession=null;
      this.editor.refresh();
    }else this.editor.pointEditChanged();
  }
  onViewportHover(event:PointerEvent):void { this.editor.hover(event); }
  onViewportKeyDown(event:KeyboardEvent):boolean { return this.editor.keyDown(event); }
  private localPose(groups:Array<{name:string;mesh:THREE.Object3D}>):BoneSample[] {
    return groups.map(g=>{
      const mesh=g.mesh as THREE.Object3D&{fix_position:THREE.Vector3;fix_rotation:THREE.Euler};
      return {bone:g.name,position:[-(mesh.position.x-mesh.fix_position.x),mesh.position.y-mesh.fix_position.y,mesh.position.z-mesh.fix_position.z],
        rotation:[-(mesh.rotation.x-mesh.fix_rotation.x)*180/Math.PI,-(mesh.rotation.y-mesh.fix_rotation.y)*180/Math.PI,(mesh.rotation.z-mesh.fix_rotation.z)*180/Math.PI],
        scale:mesh.scale.toArray()};
    });
  }
  captureCurrentPose():BakedAnimation {
    this.ensureSimulation();if(!this.state)throw new Error('没有可用的模拟状态。');
    if(this.baking)throw new Error('正在烘焙，请等待完成。');
    this.seekVersion++;physicsStore.cancelPendingSeek(this.state.animationTime);
    physicsStore.setPlayback('paused');this.draw();
    const bones=this.localPose([...this.state.groups,...(this.state.generated?.groups??[]),...(this.state.curveMeshes?.groups??[])]);
    const scene=this.state.scene;
    return {...bakeSamples(scene.geometry,[{time:0,bones}],{duration:0,fps:60,positionError:0,rotationError:0,scaleError:0,loop:false}),
      diagnostics:this.state.simulation.diagnostics?.() ?? [],
      sourceGeometry:isDeformable(scene)?scene.sourceGeometry:scene.curveChains?.sourceGeometry??scene.geometry,
      cubeSources:isDeformable(scene)?Object.fromEntries(displayTiles(scene).filter(t=>t.source).map(t=>[t.bones[t.bones.length-1],t.source!])):undefined,
      physicsBones:this.state.simulation.transforms().map((b:any)=>b.bone)};
  }
  referencePoints(groupUuid:string){
    this.ensureSimulation();if(!this.state||!isDeformable(this.state.scene))throw new Error('请选择正在预览的柔体。');
    if(this.baking)throw new Error('正在烘焙，请等待完成。');
    this.seekVersion++;physicsStore.cancelPendingSeek(this.state.animationTime);
    physicsStore.setPlayback('paused');
    const {scene,simulation}=this.state;
    return scene.points.flatMap((p,i)=>scene.owners[p.owner].config.groupUuid===groupUuid?
      [{key:p.key,position:['x','y','z'].map(a=>simulation.scope.v[`dr${i}${a}`]) as [number,number,number]}]:[]);
  }
  async bake(options:BakeOptions):Promise<BakedAnimation> {
    if(this.baking)throw new Error('正在烘焙。');
    if(![10,20,30,60].includes(options.fps)||options.duration<=0||options.duration>60)throw new Error('请选择 10/20/30/60 FPS 和 0–60 秒的片段。');
    this.ensureSimulation();physicsStore.setPlayback('paused');
    const state=this.state!;this.baking=true;this.seekVersion++;
    physicsStore.cancelPendingSeek(state.animationTime);
    const previousTime=state.animationTime,project=state.project;
    const frames=Math.round(options.duration*60),stride=60/options.fps,samples:BakeSample[]=[];
    const diagnostics:import('../types/physics').CurveChainDiagnostics[]=[];
    const boneCount=state.groups.length+(isDeformable(state.scene)?displayTiles(state.scene).length*3:0)+(state.curveMeshes?.groups.length??0);
    try{
      if((Math.ceil(frames/stride)+1)*boneCount*3>200000)throw new Error('烘焙超过 20 万个通道样本，请降低帧率、缩短片段或减少细分。');
      state.animationTime=0;this.sampleAnimation();
      const poses=capturePose(state.groups,state.root,THREE);
      const simulation=simulatePhysicsScene(state.scene,poses);
      let slice=performance.now();
      for(let frame=0;frame<=frames;frame++){
        if(this.state!==state||Project!==project)throw new Error('项目或物理设置已改变，烘焙已取消。');
        state.animationTime=frame/60;this.sampleAnimation();
        simulation.setPoses(capturePose(state.groups,state.root,THREE));
        if(frame)simulation.step(1/60);
        if(frame%stride===0||frame===frames){
          const bones=new Map(this.localPose(state.groups).map(b=>[b.bone,b]));
          for(const b of simulation.transforms())bones.set(b.bone,b);
          samples.push({time:frame/60,bones:[...bones.values()]});
          diagnostics.push(...simulation.diagnostics());
        }
        if(performance.now()-slice>12&&frame<frames){
          Blockbench.setProgress(frame/frames);
          await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));slice=performance.now();
        }
      }
      return {...bakeSamples(state.scene.geometry,samples,options),diagnostics,
        sourceGeometry:isDeformable(state.scene)?state.scene.sourceGeometry:state.scene.curveChains?.sourceGeometry??state.scene.geometry,
        cubeSources:isDeformable(state.scene)?Object.fromEntries(displayTiles(state.scene).filter(t=>t.source).map(t=>[t.bones[t.bones.length-1],t.source!])):undefined,
        physicsBones:simulation.transforms().map((b:any)=>b.bone)};
    }finally{
      this.baking=false;Blockbench.setProgress(0);
      if(this.state===state&&Project===project){state.animationTime=previousTime;this.sampleAnimation();this.draw();}
    }
  }
  async exportGif(options: GifExportOptions): Promise<void> {
    validateGifOptions(options);
    if (this.baking) throw new Error('正在烘焙或录制，请等待完成。');
    const project = Project, previousState = this.state;
    const previousPlayback = physicsStore.state.preview.playback;
    const previousTime = Timeline.time, nativePlaying = Timeline.playing;
    const previousElapsed = physicsStore.state.preview.elapsedTime;
    const previousDisplay = this.display;
    const viewport = this.modal ?? (typeof main_preview === 'undefined' ? null : main_preview);
    if (!viewport) throw new Error('3D 预览视口尚未就绪。');
    const controls = viewport.controls, controlsEnabled = controls?.enabled, controlsUpdate = controls?.update;
    const cameraPoses = [viewport.camPers, viewport.camOrtho].filter(Boolean).map(saveMeshPose);
    const target = controls?.target?.clone();
    const generated = this.state?.generated;
    const meshes = [Project.model_3d, ...Group.all.map(g=>g.mesh), ...Cube.all.map(c=>c.mesh),
      ...(generated?.groups.map(g=>g.mesh) ?? []),
      ...(this.state?.curveMeshes?.groups.map(g=>g.mesh) ?? []),
      ...(generated ? [generated.container, generated.colliders, generated.pins, generated.subdivisions] : []),
      ...(this.debug ? [this.debug] : [])].filter(Boolean).map(saveMeshPose);
    physicsStore.setPlayback('paused');
    pauseNativeTimeline();
    this.seekVersion++;
    physicsStore.cancelPendingSeek(previousElapsed);
    let state: NonNullable<PhysicsPreview['state']> | null = null;
    let simulation: NonNullable<PhysicsPreview['state']>['simulation'] | undefined;
    let animationTime = 0;
    try {
      if (controls) { controls.enabled = false; controls.update = () => {}; }
      this.display = { ...physicsStore.state.preview.display };
      this.ensureSimulation();
      state = this.state!;
      simulation = state.simulation; animationTime = state.animationTime;
      this.baking = true;
      state.animationTime = 0; this.sampleAnimation();
      const poses = capturePose(state.groups, state.root, THREE);
      state.simulation = simulatePhysicsScene(state.scene, poses);
      const check = () => {
        if (Project !== project || this.state !== state ||
          (viewport !== this.modal && (typeof main_preview === 'undefined' || viewport !== main_preview)))
          throw new Error('项目、物理设置或预览窗口已改变，录制已取消。');
      };
      let step = 0;
      const content = await encodePhysicsGif(options, viewport, time => {
        const target = Math.round(time * 60);
        while (step < target) {
          state!.animationTime = ++step / 60;
          this.sampleAnimation();
          state!.simulation.setPoses(capturePose(state!.groups, state!.root, THREE));
          state!.simulation.step(1 / 60);
        }
        this.draw();
      }, check);
      check();
      Blockbench.export({ resource_id:'simple_physics_gif', type:'GIF', extensions:['gif'],
        name:options.name, savetype:'buffer', content });
    } finally {
      this.baking = false;
      this.display = previousDisplay;
      Blockbench.setProgress(0);
      restoreMeshPoses(cameraPoses);
      if (controls) {
        controls.enabled = controlsEnabled;
        controls.update = controlsUpdate;
        if (target) controls.target.copy(target);
      }
      if (Project === project && this.state === state) {
        try {
          if (state && simulation) {
            state.simulation = simulation; state.animationTime = animationTime;
            if (previousState) { this.sampleAnimation(); this.draw(); }
            else this.onReset();
          }
        } finally {
          restoreMeshPoses(meshes);
          Project.model_3d.updateMatrixWorld(true);
          withNativeTimeline(()=>{ Timeline.time = previousTime; });
          physicsStore.cancelPendingSeek(previousElapsed);
          if (previousPlayback === 'playing') physicsStore.setPlayback('playing');
          else physicsStore.state.preview.playback = previousPlayback;
          viewport.render();
          if (nativePlaying) withNativeTimeline(()=>Timeline.start());
        }
      }
    }
  }
  setGizmoMode(mode: 'move' | 'rotate'): void { this.editor.setGizmoMode(mode); }
  onViewportClick(event: MouseEvent, pickedElement?: OutlinerElement): void { this.editor.click(event, pickedElement); }
  onViewportContextMenu(event: MouseEvent): boolean { return this.editor.contextMenu(event); }
  onViewportPointerDown(event: PointerEvent): boolean { return this.editor.pointerDown(event); }
  private clearOverlay(): void {
    if (this.debug) {
      this.debug.removeFromParent(); this.debug.geometry.dispose();
      (this.debug.material as THREE.Material).dispose(); this.debug = null;
    }
  }
  dispose(): void { this.editor.unmount(); this.onReset(); this.modal?.delete(); this.modal = null; this.mounts.clear(); }
}
