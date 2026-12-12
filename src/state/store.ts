import { isSupportedProject } from '../constants';
import { pauseNativeTimeline, syncPlayButtonIcon, withNativeTimeline } from '../ui/native-timeline';
import { getPhysicsPreviewHook } from '../hooks/preview';
import { clone, normalizeDocument, type BoneBinding } from './document';
import { SimulationClock } from './clock';
import { currentGeometry } from '../runtime/blockbench';
import { calibrateCurveChain, recordCurveChainPose } from '../runtime/curve-chain';
import { capturePose } from '../runtime/ragdoll/preview/transforms.js';
import type { CurveChainConfig, CurveChainEndpoint } from '../types/physics';
import type { Geometry } from '../runtime/rigid';
import { getEditableDeformableTopology, hasEnabledPhysics, referencedPhysicsGroups, type EditableDeformableTopology } from '../runtime/deformable-geometry';
import { isBakedGroup, disposeBakedGeometryProperties } from '../runtime/baked-geometry';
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
  PhysicsProjectDocument,
  PinZoneObject,
  PreviewDisplayOptions,
  PreviewPlaybackState,
  PreviewSessionState,
  VirtualObjectKind,
  VirtualPhysicsObject
} from '../types/physics';

export type PinZoneChannel = PinZoneObject['channel'];
export type PinFollowMode = PinZoneObject['followMode'];
export interface PointEditSessionState {
  active: boolean;
  mode: 'weights' | 'seams';
  ownerUuid: string;
  zoneId: string | null;
  selectedKeys: string[];
  hoveredKey: string | null;
  seamStartKey: string | null;
  selectedSeamIndex: number | null;
  draftName: string;
  draftChannel: PinZoneChannel;
  draftFollowMode: PinFollowMode;
  draftTargetGroupUuid: string;
  draftWeight: number;
  draftMultiplier: number;
  draftSeamLength: number;
  draftSeamStiffness: number;
  draftSeamDamping: number;
}
const emptyPointEdit = ():PointEditSessionState => ({
  active:false,mode:'weights',ownerUuid:'',zoneId:null,selectedKeys:[],hoveredKey:null,seamStartKey:null,
  selectedSeamIndex:null,draftName:'网格点权重',draftChannel:'pin',draftFollowMode:'bone',draftTargetGroupUuid:'',
  draftWeight:1,draftMultiplier:1,draftSeamLength:-1,draftSeamStiffness:50,draftSeamDamping:1
});

export interface GroupSummary {
  uuid: string;
  name: string;
  parentName: string;
  cubeCount: number;
  estimatedSize: [number, number, number];
  badges: GroupPhysicsComponentType[];
}

export interface PhysicsUIState {
  selectedCurveEndpoint: 'start' | 'end' | null;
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
  /** 预览状态与图层规范开关 */
  preview: PreviewSessionState;
  /** Transient authoring state: never serialized, mirrored to a Group, or included in Undo. */
  pointEdit: PointEditSessionState;
  /** 面板重渲染版本号 */
  revision: number;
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
    } else if (node instanceof Group && !isBakedGroup(node) && Array.isArray(node.children)) {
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
    else if (node instanceof Group && !isBakedGroup(node) && Array.isArray(node.children)) {
      node.children.forEach(visit);
    }
  };
  if (Array.isArray(group.children)) group.children.forEach(visit);
  return count;
}

export class PhysicsStore {
  /** 每个 Project UUID 独立保存一份文档，切换多标签页互不串数据 */
  private projectDocs = new Map<string, PhysicsProjectDocument>();
  private previewTimer: number | null = null;
  private clock = new SimulationClock();
  private selectedProject = '';
  private committed = new Map<string, PhysicsProjectDocument>();
  private undoBefore: PhysicsProjectDocument | null = null;
  private seekVersion=0;
  private seeking=false;
  private pointEditSignature: string | null = null;
  private selectedSeamPair: string | null = null;

  public state: PhysicsUIState;

  constructor() {
    const initialState: PhysicsUIState = {
      selectedCurveEndpoint: null,
      supportedFormat: false,
      activeInspectorTab: 'object',
      selectedGroupUuid: '',
      selectedVirtualId: '',
      activeObjectSection: 'rigid_body',
      groupsList: [],
      document: createDefaultProjectDocument(),
      pointEdit: emptyPointEdit(),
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
      this.state.selectedCurveEndpoint=null;
      this.stopPointEdit();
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
    this.committed.delete(projectUuid);
    if (this.selectedProject === projectUuid) { this.stopPointEdit(); this.resetPreview(); }
  }

  public hasProject(key: string): boolean { return this.projectDocs.has(key); }

  public getBoneBindings(): BoneBinding[] {
    const path = (group: Group): string => {
      const names = [group.name];
      let parent = group.parent;
      while (parent instanceof Group) { names.unshift(parent.name); parent = parent.parent; }
      return JSON.stringify(names);
    };
    return Group.all.filter(g => !isBakedGroup(g)).map(g => ({ uuid: g.uuid, name: g.name, path: path(g) }));
  }

  public getUndoSnapshot(): PhysicsProjectDocument {
    return clone(this.undoBefore ?? this.state.document);
  }

  public refreshGroupsAndSelection(): void {
    const previousSelection=this.state.selectedGroupUuid;
    const previousEndpoint=this.state.selectedCurveEndpoint;
    this.state.supportedFormat = isSupportedProject();
    const all: Group[] = typeof Group !== 'undefined' && Array.isArray(Group.all) ? Group.all : [];
    const groups = all.filter(g => !isBakedGroup(g));
    // Only identified output helpers are migrated. Never infer ownership from a name prefix.
    const referenced = referencedPhysicsGroups(this.state.document);
    for (const helper of all.filter(isBakedGroup)) {
      const config = this.state.document.groups[helper.uuid];
      if (config && !hasEnabledPhysics(config) && !referenced.has(helper.uuid)) {
        if (typeof Vue !== 'undefined' && Vue.delete) Vue.delete(this.state.document.groups, helper.uuid);
        else delete this.state.document.groups[helper.uuid];
      }
    }
    const edit=this.state.pointEdit,owner=this.state.document.groups[edit.ownerUuid];
    if(edit.active&&(!groups.some(g=>g.uuid===edit.ownerUuid)||!owner||!owner.cloth.enabled&&!owner.softBody.enabled||
      edit.zoneId&&!this.state.document.virtualObjects.some(v=>v.id===edit.zoneId&&v.kind==='pin_zone')))this.stopPointEdit();

    // 确定当前选中的组（若选中了组内方块，则自动溯源到其所属父组）
    let activeGroup: Group | undefined = Group.first_selected;
    if (!activeGroup && typeof Outliner !== 'undefined' && Array.isArray(Outliner.selected) && Outliner.selected.length > 0) {
      const firstElem = Outliner.selected[0];
      if (firstElem && firstElem.parent instanceof Group) {
        activeGroup = firstElem.parent;
      }
    }
    if (activeGroup) {
      this.state.selectedGroupUuid = isBakedGroup(activeGroup) ? '' : activeGroup.uuid;
    } else if (
      this.state.selectedGroupUuid &&
      !groups.some(g => g.uuid === this.state.selectedGroupUuid)
    ) {
      this.state.selectedGroupUuid = groups[0]?.uuid ?? '';
    } else if (!this.state.selectedGroupUuid && groups.length > 0) {
      this.state.selectedGroupUuid = groups[0].uuid;
    }

    if(previousSelection!==this.state.selectedGroupUuid||!this.state.document.groups[this.state.selectedGroupUuid]?.curveChain?.enabled)
      this.state.selectedCurveEndpoint=null;
    const docGroups = this.state.document.groups;
    let restoredCopies = false;
    for (const group of groups) {
      const copied = (group as Group & { simple_physics?: GroupPhysicsData }).simple_physics;
      if (!docGroups[group.uuid] && copied?.rigidBody) {
        const cfg = normalizeDocument({groups:{[group.uuid]:copied}}).groups[group.uuid];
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
      if (cfg?.curveChain?.enabled) badges.push('curve_chain');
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
    if(previousEndpoint&&!this.state.selectedCurveEndpoint)getPhysicsPreviewHook().onSelectionChange?.();
  }

  public selectGroupByUuid(uuid: string): void {
    if (Group.all.some(g => g.uuid === uuid && isBakedGroup(g))) return;
    this.state.selectedGroupUuid = uuid;
    this.state.selectedCurveEndpoint=null;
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
    const group = typeof Group === 'undefined' ? undefined : Group.all.find(g => g.uuid === groupUuid);
    if (group && isBakedGroup(group)) throw new Error(`烘焙辅助骨骼不能配置物理：${group.name}（${groupUuid}）`);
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
    if (typeof Group !== 'undefined' && Group.all.some(g => g.uuid === this.state.selectedGroupUuid && isBakedGroup(g))) return null;
    return this.ensureGroupConfig(this.state.selectedGroupUuid);
  }

  public getSelectedGroupSummary(): GroupSummary | null {
    return this.state.groupsList.find(g => g.uuid === this.state.selectedGroupUuid) ?? null;
  }

  public getInheritedOwnerInfo(groupUuid: string): {
    ownerUuid: string;
    ownerName: string;
    component: GroupPhysicsComponentType;
    componentLabel: string;
  } | null {
    if (!groupUuid) return null;
    const chainOwner = Object.values(this.state.document.groups).find(g =>
      g.groupUuid !== groupUuid && g.curveChain?.enabled && g.curveChain.segmentGroupUuids.includes(groupUuid));
    if (chainOwner) {
      return { ownerUuid: chainOwner.groupUuid,
        ownerName: this.state.groupsList.find(g => g.uuid === chainOwner.groupUuid)?.name
          || (typeof Group !== 'undefined' ? Group.all.find(g => g.uuid === chainOwner.groupUuid)?.name : '') || '未命名分组',
        component: 'curve_chain', componentLabel: '曲线链' };
    }
    const own = this.state.document.groups[groupUuid];
    if (own && (own.curveChain?.enabled || own.rigidBody.enabled || own.cloth.enabled || own.softBody.enabled || own.collision.enabled)) {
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
    if(component==='curve_chain')return this.setCurveChainEnabled(groupUuid,!this.ensureGroupConfig(groupUuid).curveChain.enabled);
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
        for(const other of Object.values(this.state.document.groups))if(other.groupUuid===groupUuid||other.curveChain.segmentGroupUuids.includes(groupUuid))
          other.curveChain.enabled=false;
        cfg.rigidBody.enabled = component === 'rigid_body';
        cfg.cloth.enabled = component === 'cloth';
        cfg.softBody.enabled = component === 'soft_body';
      }
    }
    this.notifyDocumentChanged();
    this.refreshGroupsAndSelection();
    return next;
  }

  /** Transient endpoint selection: no document mutation and no Undo entry. */
  public selectCurveChainEndpoint(endpoint:'start'|'end'|null):void {
    this.state.selectedCurveEndpoint=endpoint;
    if(endpoint){
      this.state.selectedVirtualId='';
      this.state.activeObjectSection='curve_chain';
      this.stopPointEdit();
    }
    this.state.revision++;
    getPhysicsPreviewHook().onSelectionChange?.();
  }

  private editCurveChain(groupUuid:string,edit:(c:CurveChainConfig,document:PhysicsProjectDocument)=>void):void {
    this.ensureGroupConfig(groupUuid);
    const next=clone(this.state.document);
    edit(next.groups[groupUuid].curveChain,next);
    const normalized=normalizeDocument(next); // Validate before committing any state.
    this.state.document=normalized;this.projectDocs.set(this.getCurrentProjectKey(),normalized);
    this.notifyDocumentChanged();this.refreshGroupsAndSelection();
  }

  public setCurveChainEnabled(groupUuid:string,enabled:boolean):boolean {
    this.editCurveChain(groupUuid,(c,document)=>{
      c.enabled=enabled;
      if(enabled){
        const targets=new Set([groupUuid,...c.segmentGroupUuids]);
        for(const group of Object.values(document.groups)){
          if(targets.has(group.groupUuid)){group.rigidBody.enabled=false;group.cloth.enabled=false;group.softBody.enabled=false;}
          if(group.groupUuid!==groupUuid&&group.curveChain.segmentGroupUuids.some(id=>targets.has(id)))group.curveChain.enabled=false;
        }
      }
    });
    if(enabled)this.state.activeObjectSection='curve_chain';
    else this.state.selectedCurveEndpoint=null;
    return enabled;
  }

  /** Existing bones only. Flat order is the explicit outliner order, never a
   * nearest-neighbour guess; ambiguous branching is rejected. */
  public extractCurveChainSegments(groupUuid=this.state.selectedGroupUuid,apply=true):Pick<CurveChainConfig,'mode'|'segmentGroupUuids'> {
    const root=Group.all.find(g=>g.uuid===groupUuid&&!isBakedGroup(g));
    if(!root)throw new Error('请选择现有骨骼分组');
    const children=(g:Group)=>g.children.filter((c):c is Group=>c instanceof Group&&!isBakedGroup(c));
    let result:Pick<CurveChainConfig,'mode'|'segmentGroupUuids'>;
    const direct=children(root);
    if(direct.length>1){
      if(direct.some(g=>children(g).length))throw new Error('曲线链包含分支；请显式指定有序段列表');
      result={mode:'segments',segmentGroupUuids:direct.map(g=>g.uuid)};
    }else{
      const ids:string[]=[],seen=new Set<string>();
      let current:Group|undefined=root;
      if(!root.children.some(c=>c instanceof Cube)&&direct.length===1)current=direct[0];
      while(current){
        if(seen.has(current.uuid))throw new Error('曲线链骨骼层级循环');
        seen.add(current.uuid);ids.push(current.uuid);
        const next=children(current);
        if(next.length>1)throw new Error('曲线链包含分支；请显式指定有序段列表');
        current=next[0];
      }
      result={mode:'chain',segmentGroupUuids:ids};
    }
    if(result.segmentGroupUuids.length<4)throw new Error('曲线链至少需要四个已分段骨骼');
    if(apply)this.editCurveChain(groupUuid,c=>{
      if(JSON.stringify(c.segmentGroupUuids)!==JSON.stringify(result.segmentGroupUuids))c.references=[];
      Object.assign(c,result);
    });
    return result;
  }

  public updateCurveChainConfig(groupUuid:string,patch:Partial<Omit<CurveChainConfig,'references'|'enabled'>>):void {
    this.editCurveChain(groupUuid,c=>{
      if(patch.segmentGroupUuids&&JSON.stringify(patch.segmentGroupUuids)!==JSON.stringify(c.segmentGroupUuids))c.references=[];
      for(const side of ['start','end'] as const)if(patch[`${side}Endpoint`]&&
        patch[`${side}Endpoint`]!.parentGroupUuid!==c[`${side}Endpoint`].parentGroupUuid)c.references=[];
      Object.assign(c,clone(patch));
      Object.assign(c,calibrateCurveChain(c).config);
    });
  }

  /** One validated Undo transaction, suitable for a committed V/R gizmo drag. */
  public updateCurveChainEndpoint(groupUuid:string,side:'start'|'end',patch:Partial<CurveChainEndpoint>):void {
    this.editCurveChain(groupUuid,c=>{
      const e=c[`${side}Endpoint`];
      if(patch.parentGroupUuid!==undefined&&patch.parentGroupUuid!==e.parentGroupUuid)c.references=[];
      Object.assign(e,clone(patch));
      // Explicit editing must not be overwritten by a subsequent joint average.
      c.calibrationMode='explicit';
      Object.assign(c,calibrateCurveChain(c).config);
    });
  }

  public recordCurveChainReference(groupUuid=this.state.selectedGroupUuid,options:{
    id?:string;name?:string;recordedTime?:number;poses?:Record<string,any>;geometry?:Geometry;bindings?:BoneBinding[]
  }={}) {
    const current=this.ensureGroupConfig(groupUuid).curveChain;
    if(current.references.length>=2)throw new Error('首版最多录制两个参考姿态，请先删除一个参考');
    const recordedTime=options.recordedTime??(typeof Timeline!=='undefined'?Timeline.time:0);
    if(!options.poses&&this.state.preview.playback!=='stopped'){
      // Never accidentally record the solver's own output as a new reference.
      this.resetPreview();
      if(typeof Timeline!=='undefined')withNativeTimeline(()=>{
        Timeline.setTime(recordedTime);
        if(typeof Animator!=='undefined'&&Animator.selected)Animator.preview();
      });
    }
    const geometry=options.geometry??currentGeometry(),bindings=options.bindings??this.getBoneBindings();
    const poses=options.poses??capturePose(Group.all.filter(g=>!isBakedGroup(g)),Project.model_3d,THREE);
    const reference=recordCurveChainPose(current,geometry,bindings,poses,{
      id:options.id??`curve_${Date.now()}_${current.references.length}`,
      name:options.name??`参考姿态 ${current.references.length+1}`,
      recordedTime
    });
    const calibrated=calibrateCurveChain({...clone(current),references:[...clone(current.references),reference]});
    this.editCurveChain(groupUuid,c=>Object.assign(c,calibrated.config));
    return {reference:clone(calibrated.config.references[calibrated.config.references.length-1]),warnings:calibrated.warnings,errors:calibrated.errors};
  }

  public deleteCurveChainReference(groupUuid:string,referenceId:string) {
    let warnings:string[]=[];
    this.editCurveChain(groupUuid,c=>{
      c.references=c.references.filter(r=>r.id!==referenceId);
      const result=calibrateCurveChain(c);Object.assign(c,result.config);warnings=result.warnings;
    });
    return {warnings};
  }

  public renameCurveChainReference(groupUuid:string,referenceId:string,name:string):void {
    this.editCurveChain(groupUuid,c=>{
      const reference=c.references.find(r=>r.id===referenceId);
      if(!reference)throw new Error('曲线链参考姿态不存在');
      if(!name.trim())throw new Error('参考姿态名称不能为空');
      reference.name=name.trim();
    });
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

  private pointEditChanged(): void { getPhysicsPreviewHook().onPointEditChanged?.(); }

  private readEditableTopology(ownerUuid:string):EditableDeformableTopology {
    return getEditableDeformableTopology(this.state.document,currentGeometry(),this.getBoneBindings(),ownerUuid);
  }

  private beginPointEdit(session:PointEditSessionState):void {
    // Reset once on entry, never on hover/selection/draft changes.
    this.stopPointEdit();
    this.resetPreview();
    this.state.pointEdit=session;
    this.state.selectedGroupUuid=session.ownerUuid;
    this.state.selectedVirtualId=session.zoneId??'';
    try { this.pointEditSignature=this.readEditableTopology(session.ownerUuid).signature; }
    catch { this.pointEditSignature=null; } // Incomplete topology is reported when committing.
    this.pointEditChanged();
  }

  public startPointWeightEdit(ownerUuid:string,zoneId:string|null=null):void {
    const owner=this.state.document.groups[ownerUuid];
    if(!owner||!owner.cloth.enabled&&!owner.softBody.enabled)return;
    const zone=zoneId?this.state.document.virtualObjects.find(v=>v.id===zoneId):null;
    if(zoneId&&zone?.kind!=='pin_zone')return;
    const session={...emptyPointEdit(),active:true,ownerUuid,zoneId,draftTargetGroupUuid:ownerUuid};
    if(zone?.kind==='pin_zone')Object.assign(session,{
      selectedKeys:[...zone.pointKeys],draftName:zone.name,draftChannel:zone.channel,draftFollowMode:zone.followMode,
      draftTargetGroupUuid:zone.followGroupUuid,draftWeight:zone.weight,draftMultiplier:zone.value
    });
    this.beginPointEdit(session);
  }

  public startSeamEdit(ownerUuid:string):void {
    const owner=this.state.document.groups[ownerUuid];
    if(!owner||!owner.cloth.enabled&&!owner.softBody.enabled)return;
    this.beginPointEdit({...emptyPointEdit(),active:true,mode:'seams',ownerUuid});
  }

  public stopPointEdit():void {
    const active=this.state.pointEdit.active;
    this.state.pointEdit=emptyPointEdit();
    this.pointEditSignature=null;this.selectedSeamPair=null;
    if(active)this.pointEditChanged();
  }

  /** Empty key clears a non-additive selection, without creating a geometric region. */
  public togglePointSelection(key:string,additive:boolean):void {
    const edit=this.state.pointEdit;if(!edit.active)return;
    if(!additive)edit.selectedKeys=key?[key]:[];
    else if(key)edit.selectedKeys=edit.selectedKeys.includes(key)
      ?edit.selectedKeys.filter(k=>k!==key):[...edit.selectedKeys,key];
    this.pointEditChanged();
  }

  public setHoveredPoint(key:string|null):void {
    const edit=this.state.pointEdit;
    if(!edit.active||edit.hoveredKey===key)return;
    edit.hoveredKey=key;this.pointEditChanged();
  }

  public selectSeam(index:number|null):void {
    const edit=this.state.pointEdit;if(!edit.active)return;
    const seam=index===null?undefined:this.state.document.groups[edit.ownerUuid]?.seams[index];
    edit.selectedSeamIndex=seam?index:null;
    this.selectedSeamPair=seam?JSON.stringify([seam.a,seam.b].sort()):null;
    this.pointEditChanged();
  }

  public setSeamStart(key:string|null):void {
    if(!this.state.pointEdit.active)return;
    this.state.pointEdit.seamStartKey=key;this.pointEditChanged();
  }

  private validatePointKeys(ownerUuid:string,keys:string[]):string|undefined {
    try{
      const topology=this.readEditableTopology(ownerUuid);
      if(this.state.pointEdit.active&&this.state.pointEdit.ownerUuid===ownerUuid&&
        this.pointEditSignature!==topology.signature)return '网格拓扑已改变，请退出后重新开始点编辑。';
      const editable=new Set(topology.points.filter(p=>!p.passive).map(p=>p.key));
      if(keys.some(k=>!editable.has(k)))return '选中的点已不存在或属于自动跟随薄片，请重新选择实体点。';
    }catch(error){return error instanceof Error?error.message:String(error);}
  }

  private commitPointDocument(document:PhysicsProjectDocument):{ok:boolean;message?:string} {
    try{normalizeDocument(document);}
    catch(error){return {ok:false,message:error instanceof Error?error.message:String(error)};}
    this.state.document=document;this.projectDocs.set(this.getCurrentProjectKey(),document);
    this.notifyDocumentChanged();
    return {ok:true};
  }

  public commitPointWeightEdit():{ok:boolean;message?:string} {
    const edit=this.state.pointEdit;
    if(!edit.active||edit.mode!=='weights')return {ok:false,message:'请先进入网格点权重编辑。'};
    const keys=[...new Set(edit.selectedKeys)];
    if(!keys.length)return {ok:false,message:'请至少选择一个网格点；空选择不会转换为几何区域。'};
    const invalid=this.validatePointKeys(edit.ownerUuid,keys);
    if(invalid)return {ok:false,message:invalid};
    const next=clone(this.state.document),owner=next.groups[edit.ownerUuid];
    if(!owner)return {ok:false,message:'柔体所属分组不存在。'};
    if(edit.zoneId&&Object.values(next.groups).some(g=>g.groupUuid!==edit.ownerUuid&&
      (g.cloth.pinZoneIds.includes(edit.zoneId!)||g.softBody.pinZoneIds.includes(edit.zoneId!))))
      return {ok:false,message:'显式点权重区域不能同时绑定多个柔体，请为当前分组新建区域。'};
    if(edit.draftTargetGroupUuid&&!this.getBoneBindings().some(b=>b.uuid===edit.draftTargetGroupUuid))
      return {ok:false,message:'跟随目标骨骼不存在。'};
    if(edit.draftChannel==='pin'&&edit.draftFollowMode==='soft_body'&&
      (!next.groups[edit.draftTargetGroupUuid]?.softBody.enabled||edit.draftTargetGroupUuid===edit.ownerUuid))
      return {ok:false,message:'变形附着需要另一个有效的软体目标。'};
    let zone=edit.zoneId?next.virtualObjects.find(v=>v.id===edit.zoneId):undefined;
    if(edit.zoneId&&zone?.kind!=='pin_zone')return {ok:false,message:'原权重区域已被删除，请重新开始编辑。'};
    if(!zone){
      zone=createPinZoneObject(`vobj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2,8)}`,
        edit.draftName.trim()||'网格点权重',edit.draftTargetGroupUuid);
      next.virtualObjects.push(zone);
    }
    if(zone.kind!=='pin_zone')return {ok:false,message:'请选择权重区域。'};
    Object.assign(zone,{name:edit.draftName.trim()||'网格点权重',pointKeys:keys,channel:edit.draftChannel,
      followMode:edit.draftFollowMode,followGroupUuid:edit.draftTargetGroupUuid,weight:edit.draftWeight,value:edit.draftMultiplier});
    const component=owner.cloth.enabled?owner.cloth:owner.softBody;
    if(!component.pinZoneIds.includes(zone.id))component.pinZoneIds.push(zone.id);
    const result=this.commitPointDocument(next);
    if(result.ok){this.state.selectedVirtualId=zone.id;this.stopPointEdit();}
    return result;
  }

  public addSeamBetween(ownerUuid:string,a:string,b:string,length:number,stiffness:number,damping:number):{ok:boolean;message?:string} {
    const owner=this.state.document.groups[ownerUuid];
    if(!owner||!owner.cloth.enabled&&!owner.softBody.enabled)return {ok:false,message:'请选择有效的柔体分组。'};
    if(!a||!b||a===b)return {ok:false,message:'连接需要两个不同的网格点。'};
    if(owner.seams.some(s=>s.a===a&&s.b===b||s.a===b&&s.b===a))return {ok:false,message:'这两个点之间已存在手动连接。'};
    if(owner.seams.length>=128)return {ok:false,message:'每组最多 128 条手动连接。'};
    const invalid=this.validatePointKeys(ownerUuid,[a,b]);
    if(invalid)return {ok:false,message:invalid};
    const next=clone(this.state.document);
    next.groups[ownerUuid].seams.push({a,b,length,stiffness,damping});
    const result=this.commitPointDocument(next);
    if(result.ok){this.setSeamStart(null);this.selectSeam(null);}
    return result;
  }

  public removeSelectedSeam():boolean {
    const edit=this.state.pointEdit,index=edit.selectedSeamIndex;
    if(!edit.active||edit.mode!=='seams'||index===null)return false;
    const seam=this.state.document.groups[edit.ownerUuid]?.seams[index];
    if(!seam||this.selectedSeamPair!==null&&this.selectedSeamPair!==JSON.stringify([seam.a,seam.b].sort()))return false;
    const next=clone(this.state.document);next.groups[edit.ownerUuid].seams.splice(index,1);
    this.selectSeam(null);
    return this.commitPointDocument(next).ok;
  }

  /** Display metadata is saved, but must never reset or invalidate a running simulation. */
  public toggleVirtualObjectVisibility(id:string):void {
    const object=this.state.document.virtualObjects.find(v=>v.id===id);
    if(!object)return;
    object.visible=!object.visible;
    const committed=this.committed.get(this.getCurrentProjectKey())?.virtualObjects.find(v=>v.id===id);
    if(committed)committed.visible=object.visible;
    this.mirrorDocumentToProject();
    if(typeof Project!=='undefined'&&Project)Project.saved=false;
    this.state.revision++;
    getPhysicsPreviewHook().onSelectionChange?.();
  }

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
    if(this.state.pointEdit.zoneId===id)this.stopPointEdit();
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
    this.state.selectedCurveEndpoint=null;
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
    const referenced = referencedPhysicsGroups(doc);
    const helpers = new Map(Group.all.filter(isBakedGroup).map(g => [g.uuid, g]));
    // Invalid active/referenced output configurations need explicit repair, not silent data loss.
    for (const [id, helper] of helpers) if (referenced.has(id) || doc.groups[id] && hasEnabledPhysics(doc.groups[id])) {
      throw new Error(`物理配置引用了烘焙辅助骨骼：${helper.name}（${id}）`);
    }
    doc.groups = Object.fromEntries(Object.entries(doc.groups).filter(([id, group]) =>
      !helpers.has(id) && (live.has(id) || hasEnabledPhysics(group) || referenced.has(id))));
    // Preserve missing active targets so scene validation can report their saved name and UUID.
    doc.bindings = { ...Object.fromEntries(Object.entries(doc.bindings ?? {}).filter(([id]) => !helpers.has(id) && doc.groups[id])),
      ...Object.fromEntries(bindings.map(b => [b.uuid, { name: b.name, path: b.path }])) };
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
    this.stopPointEdit();
    this.resetPreview();
    this.state.document = merged;
    this.state.selectedVirtualId = merged.virtualObjects[0]?.id ?? '';
    if (!edit) this.committed.set(key, clone(merged));
    this.mirrorDocumentToProject();
    this.refreshGroupsAndSelection();
    if (edit) this.notifyDocumentChanged();
    else getPhysicsPreviewHook().onDocumentUpdated(this.getDocumentSnapshot());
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
        this.clock.advance((now - previous) / 1000, this.state.preview.playbackSpeed, (dt,_,render) => this.advancePreview(dt,render));
        this.updateClockDisplay();
        previous = now;
        this.previewTimer = requestAnimationFrame(frame);
      } catch (error) { this.previewError(error); }
    };
    this.previewTimer = requestAnimationFrame(frame);
  }

  private advancePreview(dt: number,render=true): void {
    getPhysicsPreviewHook().onAdvance(dt,render);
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
      const value = isBakedGroup(group) ? undefined : this.state.document.groups[group.uuid];
      (group as Group & { simple_physics?: GroupPhysicsData | Record<string, never> }).simple_physics = value ? clone(value) : {};
    }
  }

  public getStats(): {
    curveChains: number;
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
      curveChains: groups.filter(g => g.curveChain?.enabled).length,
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
    this.stopPointEdit();
    this.resetPreview();
    this.projectDocs.clear();
    this.committed.clear();
    this.selectedProject = '';
    disposeBakedGeometryProperties();
  }
}

export const physicsStore = new PhysicsStore();
