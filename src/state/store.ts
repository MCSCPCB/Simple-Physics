import { isSupportedProject } from '../constants';
import { pauseNativeTimeline, syncPlayButtonIcon } from '../ui/native-timeline';
import { getPhysicsPreviewHook } from '../hooks/preview';
import { clone, normalizeDocument, type BoneBinding } from './document';
import { SimulationClock } from './clock';
import {
  CLOTH_PRESETS,
  COLLISION_PRESETS,
  createConstraintObject,
  createDefaultGroupPhysics,
  createDefaultPhysicsWorld,
  createDefaultPreviewDisplay,
  createDefaultProjectDocument,
  createForceFieldObject,
  createPinZoneObject,
  RIGID_BODY_PRESETS,
  SOFT_BODY_PRESETS
} from '../presets/physics-presets';
import type {
  ConstraintType,
  ForceFieldType,
  GroupPhysicsComponentType,
  GroupPhysicsData,
  LoadedPackageContext,
  PhysicsProjectDocument,
  PreviewDisplayOptions,
  PreviewPlaybackState,
  PreviewSessionState,
  VirtualObjectKind,
  VirtualPhysicsObject
} from '../types/physics';

export interface GroupSummary {
  uuid: string;
  name: string;
  parentName: string;
  cubeCount: number;
  estimatedSize: [number, number, number];
  badges: GroupPhysicsComponentType[];
}

export interface PhysicsUIState {
  /** 当前项目是否为支持的新基岩版实体格式 */
  supportedFormat: boolean;
  /** 当前激活的右侧主面板分区 */
  activeInspectorTab: 'object' | 'virtual' | 'world';
  /** 当前选中的 Blockbench Group UUID */
  selectedGroupUuid: string;
  /** 当前选中的虚拟对象 ID */
  selectedVirtualId: string;
  /** 面板中选中的对象物理折叠卡片焦点 */
  activeObjectSection: GroupPhysicsComponentType;
  /** 供下拉列表与大纲统计使用的组摘要 */
  groupsList: GroupSummary[];
  /** 当前项目的完整物理文档 */
  document: PhysicsProjectDocument;
  /** 当前整包导入上下文 */
  packageContext: LoadedPackageContext;
  /** 预览状态与图层规范开关 */
  preview: PreviewSessionState;
  /** 面板重渲染版本号 */
  revision: number;
}

function createEmptyPackageContext(): LoadedPackageContext {
  return {
    sessionId: undefined,
    active: false,
    sourceKind: null,
    displayName: '',
    sourcePath: '',
    fileCount: 0,
    entityIdentifier: '',
    loadedAt: null
  };
}

function deepClone<T>(val: T): T {
  return JSON.parse(JSON.stringify(val));
}

function estimateGroupSize(group: Group): [number, number, number] {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let found = false;

  const visit = (node: OutlinerNode) => {
    if (node instanceof Cube) {
      found = true;
      minX = Math.min(minX, node.from[0], node.to[0]);
      minY = Math.min(minY, node.from[1], node.to[1]);
      minZ = Math.min(minZ, node.from[2], node.to[2]);
      maxX = Math.max(maxX, node.from[0], node.to[0]);
      maxY = Math.max(maxY, node.from[1], node.to[1]);
      maxZ = Math.max(maxZ, node.from[2], node.to[2]);
    } else if (node instanceof Group && Array.isArray(node.children)) {
      node.children.forEach(visit);
    }
  };

  if (Array.isArray(group.children)) {
    group.children.forEach(visit);
  }
  if (!found) return [16, 16, 1];
  return [
    Math.max(1, Number((maxX - minX).toFixed(2))),
    Math.max(1, Number((maxY - minY).toFixed(2))),
    Math.max(1, Number((maxZ - minZ).toFixed(2)))
  ];
}

function countDirectAndNestedCubes(group: Group): number {
  let count = 0;
  const visit = (node: OutlinerNode) => {
    if (node instanceof Cube) count += 1;
    else if (node instanceof Group && Array.isArray(node.children)) {
      node.children.forEach(visit);
    }
  };
  if (Array.isArray(group.children)) group.children.forEach(visit);
  return count;
}

export class PhysicsStore {
  /** 每个 Project UUID 独立保存一份文档，切换多标签页互不串数据 */
  private projectDocs = new Map<string, PhysicsProjectDocument>();
  private projectPackages = new Map<string, LoadedPackageContext>();
  private previewTimer: number | null = null;
  private clock = new SimulationClock();
  private selectedProject = '';
  private committed = new Map<string, PhysicsProjectDocument>();
  private undoBefore: PhysicsProjectDocument | null = null;
  private seekVersion=0;
  private seeking=false;

  public state: PhysicsUIState;

  constructor() {
    const initialState: PhysicsUIState = {
      supportedFormat: false,
      activeInspectorTab: 'object',
      selectedGroupUuid: '',
      selectedVirtualId: '',
      activeObjectSection: 'rigid_body',
      groupsList: [],
      document: createDefaultProjectDocument(),
      packageContext: createEmptyPackageContext(),
      preview: {
        playback: 'stopped',
        elapsedTime: 0,
        frame: 0,
        playbackSpeed: 1.0,
        syncWithAnimation: true,
        windowOpen: false,
        display: createDefaultPreviewDisplay()
      },
      revision: 0
    };
    this.state = typeof Vue !== 'undefined' && Vue.observable
      ? Vue.observable(initialState)
      : initialState;
  }

  public getCurrentProjectKey(): string {
    return typeof Project !== 'undefined' && Project && Project.uuid ? Project.uuid : '__default__';
  }

  public syncFromBlockbenchProject(): void {
    this.state.supportedFormat = isSupportedProject();
    const key = this.getCurrentProjectKey();
    if (key !== this.selectedProject) {
      this.resetPreview();
      this.selectedProject = key;
    }

    let doc = this.projectDocs.get(key);
    if (!doc) {
      const saved = typeof Project !== 'undefined' && Project ? (Project as ModelProject & { simple_physics?: PhysicsProjectDocument }).simple_physics : undefined;
      doc = saved?.schemaVersion ? normalizeDocument(saved) : createDefaultProjectDocument();
      this.projectDocs.set(key, doc);
    }
    if (!this.committed.has(key)) this.committed.set(key, clone(doc));
    this.state.document = doc;

    let pkg = this.projectPackages.get(key);
    if (!pkg) {
      pkg = createEmptyPackageContext();
      this.projectPackages.set(key, pkg);
    }
    this.state.packageContext = pkg;

    if (
      this.state.selectedVirtualId &&
      !doc.virtualObjects.some(v => v.id === this.state.selectedVirtualId)
    ) {
      this.state.selectedVirtualId = doc.virtualObjects[0]?.id ?? '';
    }

    this.refreshGroupsAndSelection();
  }

  public releaseProject(projectUuid: string): void {
    this.projectDocs.delete(projectUuid);
    this.projectPackages.delete(projectUuid);
    this.committed.delete(projectUuid);
    if (this.selectedProject === projectUuid) this.resetPreview();
  }

  public hasProject(key: string): boolean { return this.projectDocs.has(key); }

  public getBoneBindings(): BoneBinding[] {
    const path = (group: Group): string => {
      const names = [group.name];
      let parent = group.parent;
      while (parent instanceof Group) { names.unshift(parent.name); parent = parent.parent; }
      return JSON.stringify(names);
    };
    return Group.all.map(g => ({ uuid: g.uuid, name: g.name, path: path(g) }));
  }

  public getUndoSnapshot(): PhysicsProjectDocument {
    return clone(this.undoBefore ?? this.state.document);
  }

  public refreshGroupsAndSelection(): void {
    this.state.supportedFormat = isSupportedProject();
    const groups: Group[] = typeof Group !== 'undefined' && Array.isArray(Group.all) ? Group.all : [];

    // 确定当前选中的组（若选中了组内方块，则自动溯源到其所属父组）
    let activeGroup: Group | undefined = Group.first_selected;
    if (!activeGroup && typeof Outliner !== 'undefined' && Array.isArray(Outliner.selected) && Outliner.selected.length > 0) {
      const firstElem = Outliner.selected[0];
      if (firstElem && firstElem.parent instanceof Group) {
        activeGroup = firstElem.parent;
      }
    }
    if (activeGroup) {
      this.state.selectedGroupUuid = activeGroup.uuid;
    } else if (
      this.state.selectedGroupUuid &&
      !groups.some(g => g.uuid === this.state.selectedGroupUuid)
    ) {
      this.state.selectedGroupUuid = groups[0]?.uuid ?? '';
    } else if (!this.state.selectedGroupUuid && groups.length > 0) {
      this.state.selectedGroupUuid = groups[0].uuid;
    }

    const docGroups = this.state.document.groups;
    let restoredCopies = false;
    for (const group of groups) {
      const copied = (group as Group & { simple_physics?: GroupPhysicsData }).simple_physics;
      if (!docGroups[group.uuid] && copied?.rigidBody) {
        const cfg = clone(copied);
        cfg.groupUuid = group.uuid;
        if (typeof Vue !== 'undefined' && Vue.set) Vue.set(docGroups, group.uuid, cfg);
        else docGroups[group.uuid] = cfg;
        restoredCopies = true;
      }
    }
    if (restoredCopies) this.committed.set(this.getCurrentProjectKey(), clone(this.state.document));
    this.state.groupsList = groups.map(g => {
      const cfg = docGroups[g.uuid];
      const badges: GroupPhysicsComponentType[] = [];
      if (cfg?.rigidBody.enabled) badges.push('rigid_body');
      if (cfg?.cloth.enabled) badges.push('cloth');
      if (cfg?.softBody.enabled) badges.push('soft_body');
      if (cfg?.collision.enabled) badges.push('collision');
      const parentObj = g.parent;
      const parentName = parentObj instanceof Group ? parentObj.name : '根目录';
      return {
        uuid: g.uuid,
        name: g.name || '未命名分组',
        parentName,
        cubeCount: countDirectAndNestedCubes(g),
        estimatedSize: estimateGroupSize(g),
        badges
      };
    });

    this.state.revision += 1;
  }

  public selectGroupByUuid(uuid: string): void {
    this.state.selectedGroupUuid = uuid;
    this.state.selectedVirtualId = '';
    this.state.activeInspectorTab = 'object';
    const target = Group.all.find(g => g.uuid === uuid);
    if (target) {
      target.select();
    }
    this.state.revision += 1;
    getPhysicsPreviewHook().onSelectionChange?.();
  }

  public ensureGroupConfig(groupUuid: string): GroupPhysicsData {
    let existing = this.state.document.groups[groupUuid];
    if (!existing) {
      existing = createDefaultGroupPhysics(groupUuid);
      if (typeof Vue !== 'undefined' && Vue.set) {
        Vue.set(this.state.document.groups, groupUuid, existing);
      } else {
        this.state.document.groups[groupUuid] = existing;
      }
    }
    return existing;
  }

  public getSelectedGroupConfig(): GroupPhysicsData | null {
    if (!this.state.selectedGroupUuid) return null;
    return this.ensureGroupConfig(this.state.selectedGroupUuid);
  }

  public getSelectedGroupSummary(): GroupSummary | null {
    return this.state.groupsList.find(g => g.uuid === this.state.selectedGroupUuid) ?? null;
  }

  public getInheritedOwnerInfo(groupUuid: string): {
    ownerUuid: string;
    ownerName: string;
    component: 'rigid_body' | 'cloth' | 'soft_body' | 'collision';
    componentLabel: string;
  } | null {
    if (!groupUuid) return null;
    const own = this.state.document.groups[groupUuid];
    if (own && (own.rigidBody.enabled || own.cloth.enabled || own.softBody.enabled || own.collision.enabled)) {
      return null;
    }
    const groups: Group[] = typeof Group !== 'undefined' && Array.isArray(Group.all) ? Group.all : [];
    let current = groups.find(g => g.uuid === groupUuid);
    const visited = new Set<string>([groupUuid]);
    while (current && current.parent instanceof Group) {
      const parent = current.parent;
      if (visited.has(parent.uuid)) break;
      visited.add(parent.uuid);
      const cfg = this.state.document.groups[parent.uuid];
      if (cfg) {
        if (cfg.cloth.enabled) {
          return { ownerUuid: parent.uuid, ownerName: parent.name || '未命名分组', component: 'cloth', componentLabel: '布料' };
        }
        if (cfg.softBody.enabled) {
          return { ownerUuid: parent.uuid, ownerName: parent.name || '未命名分组', component: 'soft_body', componentLabel: '软体' };
        }
        if (cfg.rigidBody.enabled) {
          return { ownerUuid: parent.uuid, ownerName: parent.name || '未命名分组', component: 'rigid_body', componentLabel: '刚体' };
        }
        if (cfg.collision.enabled) {
          return { ownerUuid: parent.uuid, ownerName: parent.name || '未命名分组', component: 'collision', componentLabel: '碰撞' };
        }
      }
      current = parent;
    }
    return null;
  }

  public toggleGroupComponent(groupUuid: string, component: GroupPhysicsComponentType): boolean {
    const cfg = this.ensureGroupConfig(groupUuid);
    let next = false;
    switch (component) {
      case 'rigid_body':
        cfg.rigidBody.enabled = !cfg.rigidBody.enabled;
        next = cfg.rigidBody.enabled;
        break;
      case 'cloth':
        cfg.cloth.enabled = !cfg.cloth.enabled;
        next = cfg.cloth.enabled;
        break;
      case 'soft_body':
        cfg.softBody.enabled = !cfg.softBody.enabled;
        next = cfg.softBody.enabled;
        break;
      case 'collision':
        cfg.collision.enabled = !cfg.collision.enabled;
        next = cfg.collision.enabled;
        break;
    }
    if (next) {
      this.state.activeObjectSection = component;
      // Only one component may own a bone transform.
      if (component !== 'collision') {
        cfg.rigidBody.enabled = component === 'rigid_body';
        cfg.cloth.enabled = component === 'cloth';
        cfg.softBody.enabled = component === 'soft_body';
      }
    }
    this.notifyDocumentChanged();
    this.refreshGroupsAndSelection();
    return next;
  }

  public applyPreset(groupUuid: string, component: GroupPhysicsComponentType, presetId: string): void {
    const cfg = this.ensureGroupConfig(groupUuid);
    if (component === 'rigid_body') {
      const preset = RIGID_BODY_PRESETS.find(p => p.id === presetId);
      if (preset) {
        Object.assign(cfg.rigidBody, deepClone(preset.values), { preset: presetId });
      }
    } else if (component === 'cloth') {
      const preset = CLOTH_PRESETS.find(p => p.id === presetId);
      if (preset) {
        const cloned = deepClone(preset.values);
        if (cloned.stiffness) Object.assign(cfg.cloth.stiffness, cloned.stiffness);
        if (cloned.damping) Object.assign(cfg.cloth.damping, cloned.damping);
        delete cloned.stiffness;
        delete cloned.damping;
        Object.assign(cfg.cloth, cloned, { preset: presetId });
      }
    } else if (component === 'soft_body') {
      const preset = SOFT_BODY_PRESETS.find(p => p.id === presetId);
      if (preset) {
        Object.assign(cfg.softBody, deepClone(preset.values), { preset: presetId });
      }
    } else if (component === 'collision') {
      const preset = COLLISION_PRESETS.find(p => p.id === presetId);
      if (preset) {
        Object.assign(cfg.collision, deepClone(preset.values), { preset: presetId });
      }
    }
    this.notifyDocumentChanged();
  }

  public applyWorldQualityPreset(preset: 'draft' | 'standard' | 'high'): void {
    const world = this.state.document.world;
    world.qualityPreset = preset;
    if (preset === 'draft') {
      world.substepsPerFrame = 1;
      world.solverIterations = 4;
    } else if (preset === 'standard') {
      world.substepsPerFrame = 2;
      world.solverIterations = 6;
    } else {
      world.substepsPerFrame = 3;
      world.solverIterations = 10;
    }
    this.notifyDocumentChanged();
  }

  public resetWorldDefaults(): void {
    const fresh = createDefaultPhysicsWorld();
    Object.assign(this.state.document.world, fresh);
    this.notifyDocumentChanged();
  }

  // ============================================================================
  // 独立虚拟对象 CRUD
  // ============================================================================

  public createVirtualObject(
    kind: VirtualObjectKind,
    subType?: ForceFieldType | ConstraintType
  ): VirtualPhysicsObject {
    const list = this.state.document.virtualObjects;
    const index = list.filter(item => item.kind === kind).length + 1;
    const id = `vobj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

    let created: VirtualPhysicsObject;
    if (kind === 'force_field') {
      created = createForceFieldObject(id, `力场 ${index}`, (subType as ForceFieldType) ?? 'wind');
    } else if (kind === 'constraint') {
      const firstGroup = this.state.selectedGroupUuid || this.state.groupsList[0]?.uuid || '';
      const secondGroup = this.state.groupsList.find(g => g.uuid !== firstGroup)?.uuid || '';
      created = createConstraintObject(
        id,
        `刚体约束 ${index}`,
        (subType as ConstraintType) ?? 'hinge',
        firstGroup,
        secondGroup
      );
    } else {
      created = createPinZoneObject(id, `钉固区域 ${index}`, this.state.selectedGroupUuid);
    }

    list.push(created);
    this.state.selectedVirtualId = created.id;
    this.state.activeInspectorTab = 'virtual';
    this.notifyDocumentChanged();
    return created;
  }

  public duplicateVirtualObject(id: string): VirtualPhysicsObject | null {
    const src = this.state.document.virtualObjects.find(v => v.id === id);
    if (!src) return null;
    const copy = deepClone(src);
    copy.id = `vobj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    copy.name = `${src.name} 副本`;
    this.state.document.virtualObjects.push(copy);
    this.state.selectedVirtualId = copy.id;
    this.notifyDocumentChanged();
    return copy;
  }

  public deleteVirtualObject(id: string): void {
    const list = this.state.document.virtualObjects;
    const idx = list.findIndex(v => v.id === id);
    if (idx === -1) return;
    list.splice(idx, 1);

    // 顺带从布料钉固区域引用里清理已删除 ID
    Object.values(this.state.document.groups).forEach(groupCfg => {
      for(const component of [groupCfg.cloth,groupCfg.softBody])
        component.pinZoneIds=component.pinZoneIds.filter(pin=>pin!==id);
      groupCfg.interactions.fieldIds=groupCfg.interactions.fieldIds.filter(field=>field!==id);
    });
    this.state.document.tracks=this.state.document.tracks.filter(t=>t.target!==id);

    if (this.state.selectedVirtualId === id) {
      this.state.selectedVirtualId = list[Math.max(0, idx - 1)]?.id ?? '';
    }
    this.notifyDocumentChanged();
  }

  public getSelectedVirtualObject(): VirtualPhysicsObject | null {
    return (
      this.state.document.virtualObjects.find(v => v.id === this.state.selectedVirtualId) ?? null
    );
  }

  public selectVirtualObject(id: string): void {
    this.state.selectedVirtualId = id;
    this.state.activeInspectorTab = id ? 'virtual' : 'object';
    this.state.revision++;
    getPhysicsPreviewHook().onSelectionChange?.();
  }

  // ============================================================================
  // 文档还原 & 导出快照
  // ============================================================================

  public getDocumentSnapshot(): PhysicsProjectDocument {
    const doc = clone(this.state.document);
    const bindings = this.getBoneBindings();
    const live = new Set(bindings.map(b => b.uuid));
    // Keep deleted groups in the live history for undo; do not export orphans.
    doc.groups = Object.fromEntries(Object.entries(doc.groups).filter(([id]) => live.has(id)));
    doc.tracks=doc.tracks.filter(t=>t.property==='field_strength'||live.has(t.target));
    doc.bindings = Object.fromEntries(bindings.map(b => [b.uuid, { name: b.name, path: b.path }]));
    return doc;
  }

  public restoreDocument(partial?: Partial<PhysicsProjectDocument> | null, key = this.getCurrentProjectKey(), edit = false): void {
    if (!partial) return;
    if (!this.projectDocs.has(key)) return;
    const merged = normalizeDocument(partial);
    this.projectDocs.set(key, merged);
    if (key !== this.getCurrentProjectKey()) {
      this.committed.set(key, clone(merged));
      const project = typeof ModelProject !== 'undefined' ? ModelProject.all.find(p => p.uuid === key) : undefined;
      if (project) (project as ModelProject & { simple_physics?: PhysicsProjectDocument }).simple_physics = clone(merged);
      return;
    }
    this.resetPreview();
    this.state.document = merged;
    this.state.selectedVirtualId = merged.virtualObjects[0]?.id ?? '';
    if (!edit) this.committed.set(key, clone(merged));
    this.mirrorDocumentToProject();
    this.refreshGroupsAndSelection();
    if (edit) this.notifyDocumentChanged();
    else getPhysicsPreviewHook().onDocumentUpdated(this.getDocumentSnapshot());
  }

  public setPackageContext(patch: Partial<LoadedPackageContext>): void {
    Object.assign(this.state.packageContext, patch);
    const key = this.getCurrentProjectKey();
    this.projectPackages.set(key, this.state.packageContext);
    this.state.revision += 1;
  }

  public clearPackageContext(): void {
    Object.assign(this.state.packageContext, createEmptyPackageContext());
    const key = this.getCurrentProjectKey();
    this.projectPackages.set(key, this.state.packageContext);
    this.state.revision += 1;
  }

  // ============================================================================
  // 唯一的预览时钟（同一次固定步进同时更新模拟和显示时间）
  // ============================================================================

  public setPlayback(next: PreviewPlaybackState): void {
    const startTime=next==='playing'&&this.state.preview.playback==='stopped'&&typeof Timeline!=='undefined'
      ?Timeline.time:0;
    if(next==='stopped'){this.seekVersion++;this.seeking=false;}
    // Validation/compilation can fail. Don't start a clock for a failed preview.
    try { getPhysicsPreviewHook().onPlaybackChange(next, this.state.preview.playbackSpeed); }
    catch (error) { this.previewError(error); return; }
    this.state.preview.playback = next;
    if (next === 'playing') {
      if(startTime>0)this.seekPreview(startTime);
      else if(!this.seeking)this.startPreviewClock();
    } else {
      this.stopPreviewClock();
      if (next === 'stopped') {
        this.clock.reset();
        this.state.preview.elapsedTime = 0;
        this.state.preview.frame = 0;
      }
    }
    syncPlayButtonIcon(this.state.preview.playback);
  }

  public togglePlayPause(): void {
    if (this.state.preview.playback === 'playing') {
      this.setPlayback('paused');
    } else {
      this.setPlayback('playing');
    }
  }

  public stepPreviewFrame(): void {
    if(this.seeking)return;
    this.setPlayback('paused');
    try {
      this.clock.tick(dt => this.advancePreview(dt));
      this.updateClockDisplay();
    } catch (error) { this.previewError(error); }
  }

  public resetPreview(): void {
    this.seekVersion++;this.seeking=false;
    if (typeof Timeline !== 'undefined' && Timeline.playing) pauseNativeTimeline();
    this.stopPreviewClock();
    this.state.preview.playback = 'stopped';
    this.state.preview.frame = 0;
    this.state.preview.elapsedTime = 0;
    this.clock.reset();
    getPhysicsPreviewHook().onReset();
    syncPlayButtonIcon(this.state.preview.playback);
  }

  public seekPreview(time: number): boolean {
    if (this.state.preview.playback === 'stopped' || !Number.isFinite(time)) return false;
    try {
      const version=++this.seekVersion;
      this.stopPreviewClock();this.seeking=true;
      const finish=()=>{
        if(version!==this.seekVersion)return;
        this.seeking=false;this.clock.seek(time);this.updateClockDisplay();
        if(this.state.preview.playback==='playing')this.startPreviewClock();
      };
      const result=getPhysicsPreviewHook().onSeek(time);
      if(result)result.then(finish,error=>{if(version===this.seekVersion){this.seeking=false;this.previewError(error);}});
      else finish();
      return true;
    } catch (error) {
      this.seeking=false;
      this.previewError(error);
      return false;
    }
  }
  public cancelPendingSeek(time?:number):void {
    this.seekVersion++;this.seeking=false;
    if(time!==undefined){this.clock.seek(time);this.updateClockDisplay();}
  }

  public updatePreviewDisplay(patch: Partial<PreviewDisplayOptions>): void {
    Object.assign(this.state.preview.display, patch);
    getPhysicsPreviewHook().onDisplayOptionsChange(deepClone(this.state.preview.display));
  }

  private startPreviewClock(): void {
    this.stopPreviewClock();
    let previous = performance.now();
    const frame = (now: number) => {
      if (this.state.preview.playback !== 'playing') return;
      try {
        this.clock.advance((now - previous) / 1000, this.state.preview.playbackSpeed, dt => this.advancePreview(dt));
        this.updateClockDisplay();
        previous = now;
        this.previewTimer = requestAnimationFrame(frame);
      } catch (error) { this.previewError(error); }
    };
    this.previewTimer = requestAnimationFrame(frame);
  }

  private advancePreview(dt: number): void {
    getPhysicsPreviewHook().onAdvance(dt);
  }

  private updateClockDisplay(): void {
    this.state.preview.frame = this.clock.frame;
    this.state.preview.elapsedTime = this.clock.time;
  }

  private previewError(error: unknown): void {
    this.seekVersion++;this.seeking=false;
    this.stopPreviewClock();
    this.state.preview.playback = 'paused';
    syncPlayButtonIcon(this.state.preview.playback);
    Blockbench.showMessageBox({ title: '物理预览', message: error instanceof Error ? error.message : String(error), icon: 'error' });
  }
  public setPreviewSpeed(speed:number):void {
    this.state.preview.playbackSpeed=speed;
  }

  private stopPreviewClock(): void {
    if (this.previewTimer !== null) {
      cancelAnimationFrame(this.previewTimer);
      this.previewTimer = null;
    }
  }

  public notifyDocumentChanged(): void {
    const key = this.getCurrentProjectKey();
    const before = this.committed.get(key) ?? createDefaultProjectDocument();
    let after: PhysicsProjectDocument;
    try { after = normalizeDocument(this.state.document); }
    catch (error) {
      this.state.document = clone(before);
      this.projectDocs.set(key, this.state.document);
      this.state.revision++;
      Blockbench.showMessageBox({ title: '参数无效', message: String(error), icon: 'error' });
      return;
    }
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    // v-model has already changed the UI object. The undo event receives the
    // last committed document, not the mutated object.
    if (typeof Undo !== 'undefined') {
      this.undoBefore = before;
      Undo.initEdit({ simple_physics: true } as UndoAspects);
      this.undoBefore = null;
      this.committed.set(key, clone(after));
      Undo.finishEdit('修改物理配置');
    } else this.committed.set(key, clone(after));
    if (typeof Project !== 'undefined' && Project) Project.saved = false;
    this.mirrorDocumentToProject();
    this.resetPreview();
    this.state.revision += 1;
    getPhysicsPreviewHook().onDocumentUpdated(this.getDocumentSnapshot());
  }

  private mirrorDocumentToProject(): void {
    if (typeof Project === 'undefined' || !Project) return;
    (Project as ModelProject & { simple_physics?: PhysicsProjectDocument }).simple_physics = this.getDocumentSnapshot();
    for (const group of Group.all) {
      const value = this.state.document.groups[group.uuid];
      (group as Group & { simple_physics?: GroupPhysicsData | Record<string, never> }).simple_physics = value ? clone(value) : {};
    }
  }

  public getStats(): {
    rigidBodies: number;
    cloths: number;
    softBodies: number;
    collisions: number;
    forceFields: number;
    constraints: number;
    pinZones: number;
  } {
    const groups = Object.values(this.state.document.groups);
    const vobjs = this.state.document.virtualObjects;
    return {
      rigidBodies: groups.filter(g => g.rigidBody.enabled).length,
      cloths: groups.filter(g => g.cloth.enabled).length,
      softBodies: groups.filter(g => g.softBody.enabled).length,
      collisions: groups.filter(g => g.collision.enabled).length,
      forceFields: vobjs.filter(v => v.kind === 'force_field').length,
      constraints: vobjs.filter(v => v.kind === 'constraint').length,
      pinZones: vobjs.filter(v => v.kind === 'pin_zone').length
    };
  }

  public dispose(): void {
    this.resetPreview();
    this.projectDocs.clear();
    this.projectPackages.clear();
    this.committed.clear();
    this.selectedProject = '';
  }
}

export const physicsStore = new PhysicsStore();
