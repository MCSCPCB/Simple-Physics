import { isSupportedProject, PHYSICS_SCHEMA_VERSION } from '../constants';
import { getPhysicsPreviewHook } from '../hooks/preview';
import {
  CLOTH_PRESETS,
  COLLISION_PRESETS,
  createConstraintObject,
  createDefaultClothConfig,
  createDefaultCollisionConfig,
  createDefaultGroupPhysics,
  createDefaultPhysicsWorld,
  createDefaultPreviewDisplay,
  createDefaultProjectDocument,
  createDefaultRigidBodyConfig,
  createDefaultSoftBodyConfig,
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

class PhysicsStore {
  /** 每个 Project UUID 独立保存一份文档，切换多标签页互不串数据 */
  private projectDocs = new Map<string, PhysicsProjectDocument>();
  private projectPackages = new Map<string, LoadedPackageContext>();
  private previewTimer: number | null = null;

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

  private getCurrentProjectKey(): string {
    return typeof Project !== 'undefined' && Project && Project.uuid ? Project.uuid : '__default__';
  }

  public syncFromBlockbenchProject(): void {
    this.state.supportedFormat = isSupportedProject();
    const key = this.getCurrentProjectKey();

    let doc = this.projectDocs.get(key);
    if (!doc) {
      doc = createDefaultProjectDocument();
      this.projectDocs.set(key, doc);
    }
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
    const target = Group.all.find(g => g.uuid === uuid);
    if (target) {
      target.select();
    }
    this.state.revision += 1;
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
      world.substepsPerFrame = 4;
      world.solverIterations = 6;
    } else if (preset === 'standard') {
      world.substepsPerFrame = 10;
      world.solverIterations = 10;
    } else {
      world.substepsPerFrame = 20;
      world.solverIterations = 20;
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
      const pinIdx = groupCfg.cloth.pinZoneIds.indexOf(id);
      if (pinIdx !== -1) groupCfg.cloth.pinZoneIds.splice(pinIdx, 1);
    });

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

  // ============================================================================
  // 文档还原 & 导出快照
  // ============================================================================

  public getDocumentSnapshot(): PhysicsProjectDocument {
    return deepClone(this.state.document);
  }

  public restoreDocument(partial?: Partial<PhysicsProjectDocument> | null): void {
    if (!partial) return;
    const merged = createDefaultProjectDocument();
    merged.schemaVersion = partial.schemaVersion ?? PHYSICS_SCHEMA_VERSION;
    if (partial.world) {
      merged.world = {
        ...merged.world,
        ...deepClone(partial.world),
        virtualGround: {
          ...merged.world.virtualGround,
          ...(partial.world.virtualGround ? deepClone(partial.world.virtualGround) : {})
        }
      };
    }
    if (partial.groups) {
      for (const [uuid, g] of Object.entries(partial.groups)) {
        merged.groups[uuid] = {
          groupUuid: uuid,
          rigidBody: { ...createDefaultRigidBodyConfig(), ...deepClone(g.rigidBody ?? {}) },
          cloth: {
            ...createDefaultClothConfig(),
            ...deepClone(g.cloth ?? {}),
            stiffness: { ...createDefaultClothConfig().stiffness, ...(g.cloth?.stiffness ?? {}) },
            damping: { ...createDefaultClothConfig().damping, ...(g.cloth?.damping ?? {}) },
            edgePins: { ...createDefaultClothConfig().edgePins, ...(g.cloth?.edgePins ?? {}) },
            collisions: { ...createDefaultClothConfig().collisions, ...(g.cloth?.collisions ?? {}) },
            fieldWeights: { ...createDefaultClothConfig().fieldWeights, ...(g.cloth?.fieldWeights ?? {}) }
          },
          softBody: {
            ...createDefaultSoftBodyConfig(),
            ...deepClone(g.softBody ?? {}),
            fieldWeights: { ...createDefaultSoftBodyConfig().fieldWeights, ...(g.softBody?.fieldWeights ?? {}) }
          },
          collision: { ...createDefaultCollisionConfig(), ...deepClone(g.collision ?? {}) }
        };
      }
    }
    if (Array.isArray(partial.virtualObjects)) {
      merged.virtualObjects = deepClone(partial.virtualObjects);
    }

    const key = this.getCurrentProjectKey();
    this.projectDocs.set(key, merged);
    this.state.document = merged;
    this.state.selectedVirtualId = merged.virtualObjects[0]?.id ?? '';
    this.refreshGroupsAndSelection();
    this.notifyDocumentChanged();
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
  // 预览播放时钟壳子（只推进界面帧号/时钟并转发给你的 preview hook）
  // ============================================================================

  public setPlayback(next: PreviewPlaybackState): void {
    this.state.preview.playback = next;
    if (next === 'playing') {
      this.startPreviewClock();
    } else {
      this.stopPreviewClock();
      if (next === 'stopped') {
        this.state.preview.elapsedTime = 0;
        this.state.preview.frame = 0;
      }
    }
    getPhysicsPreviewHook().onPlaybackChange(next, this.state.preview.playbackSpeed);
  }

  public togglePlayPause(): void {
    if (this.state.preview.playback === 'playing') {
      this.setPlayback('paused');
    } else {
      this.setPlayback('playing');
    }
  }

  public stepPreviewFrame(): void {
    if (this.state.preview.playback === 'playing') {
      this.setPlayback('paused');
    }
    this.state.preview.frame += 1;
    this.state.preview.elapsedTime = Number((this.state.preview.frame / 20).toFixed(2));
    getPhysicsPreviewHook().onStepFrame(this.state.preview.frame);
  }

  public resetPreview(): void {
    this.stopPreviewClock();
    this.state.preview.playback = 'stopped';
    this.state.preview.frame = 0;
    this.state.preview.elapsedTime = 0;
    getPhysicsPreviewHook().onReset();
  }

  public updatePreviewDisplay(patch: Partial<PreviewDisplayOptions>): void {
    Object.assign(this.state.preview.display, patch);
    getPhysicsPreviewHook().onDisplayOptionsChange(deepClone(this.state.preview.display));
  }

  private startPreviewClock(): void {
    this.stopPreviewClock();
    const fps = 20;
    this.previewTimer = window.setInterval(() => {
      if (this.state.preview.playback !== 'playing') return;
      this.state.preview.frame += 1;
      const dt = (1 / fps) * this.state.preview.playbackSpeed;
      this.state.preview.elapsedTime = Number((this.state.preview.elapsedTime + dt).toFixed(2));
    }, 1000 / fps);
  }

  private stopPreviewClock(): void {
    if (this.previewTimer !== null) {
      window.clearInterval(this.previewTimer);
      this.previewTimer = null;
    }
  }

  public notifyDocumentChanged(): void {
    this.state.revision += 1;
    getPhysicsPreviewHook().onDocumentUpdated(this.getDocumentSnapshot());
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
    this.stopPreviewClock();
    this.projectDocs.clear();
    this.projectPackages.clear();
  }
}

export const physicsStore = new PhysicsStore();
