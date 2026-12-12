import {
  isSupportedProject,
  PHYSICS_MODE_ID,
  PLUGIN_ID,
  PLUGIN_NAME,
  PLUGIN_VERSION
} from './constants';
import { getConfigStorageHook } from './hooks/config-storage';
import { getPhysicsPreviewHook, setPhysicsPreviewHook } from './hooks/preview';
import { setPackageIOHook } from './hooks/package-io';
import { PhysicsPreview } from './runtime/preview';
import { PackageRuntime } from './io/package-runtime';
import { clearSceneCache } from './runtime/blockbench';
import { physicsStore } from './state/store';
import type { GroupPhysicsData } from './types/physics';
import { triggerExportStandaloneConfig, triggerImportStandaloneConfig } from './ui/config-actions';
import { openNativeModel, openPhysicsExportDialog } from './ui/package-dialogs';
import { createPhysicsInspectorPanel } from './ui/physics-panel';
import { closePhysicsPreviewDialog, openPhysicsPreviewDialog } from './ui/preview-dialog';
import { attachNativeTimeline, pauseNativeTimeline, syncPlayButtonIcon, withNativeTimeline } from './ui/native-timeline';
import { openBakeDialog, applyReferenceShape } from './ui/bake-actions';
import { openGifExportDialog } from './ui/gif-dialog';
import { runAuthoringTool } from './ui/authoring-tools';
import { PLUGIN_STYLES } from './ui/styles';
import { createVirtualObjectsPanel } from './ui/virtual-objects-panel';
import { createPhysicsWorldPanel } from './ui/world-panel';

const disposables: Array<{ delete(): void }> = [];
const addedFileMenuActionIds: string[] = [];

// 记录修改原生面板 condition/mode_positions 时的恢复函数，确保卸载时完整还原
const cleanupCallbacks: Array<() => void> = [];
let previewRuntime: PhysicsPreview | undefined;
let packageRuntime: PackageRuntime | undefined;

function track<T extends { delete(): void }>(item: T): T {
  disposables.push(item);
  return item;
}

/**
 * 让 Blockbench 原生「大纲」面板在进入「物理模式」时像在「动画模式」一样停靠在右侧栏上方，
 * 这样用户可以在右上方直接点选分组，在右下方直接编辑该分组的物理属性，彻底消除布局割裂。
 */
function attachOutlinerToPhysicsMode(): void {
  if (typeof Panels === 'undefined' || !Panels.outliner) return;
  const outliner = Panels.outliner;
  const originalCondition = outliner.condition;
  const originalModePos = outliner.mode_position_data?.[PHYSICS_MODE_ID];

  outliner.condition = () => {
    if (typeof Modes !== 'undefined' && Modes.id === PHYSICS_MODE_ID) {
      return isSupportedProject();
    }
    return Condition(originalCondition);
  };

  const physicsOutlinerPos = {
    slot: 'right_bar' as const,
    float_position: [0, 0] as [number, number],
    float_size: [300, 300] as [number, number],
    height: 260,
    folded: false,
    fixed_height: true,
    sidebar_index: 0
  };
  const originalDefaultModePos = outliner.default_configuration?.mode_positions?.[PHYSICS_MODE_ID];

  // Leave the live cache to Panel.position_data so saved positions and folds load.
  if (outliner.default_configuration) {
    if (!outliner.default_configuration.mode_positions) {
      outliner.default_configuration.mode_positions = {};
    }
    if (!outliner.default_configuration.mode_positions[PHYSICS_MODE_ID]) {
      outliner.default_configuration.mode_positions[PHYSICS_MODE_ID] = { ...physicsOutlinerPos };
    }
  }

  cleanupCallbacks.push(() => {
    outliner.condition = originalCondition;
    if (outliner.mode_position_data) {
      if (originalModePos) {
        outliner.mode_position_data[PHYSICS_MODE_ID] = originalModePos;
      } else {
        delete outliner.mode_position_data[PHYSICS_MODE_ID];
      }
    }
    if (outliner.default_configuration?.mode_positions) {
      if (originalDefaultModePos) {
        outliner.default_configuration.mode_positions[PHYSICS_MODE_ID] = originalDefaultModePos;
      } else {
        delete outliner.default_configuration.mode_positions[PHYSICS_MODE_ID];
      }
    }
  });
}

function registerPluginRuntime(): void {
  track(new Property(ModelProject, 'object', 'simple_physics', { default: {}, exposed: false }));
  track(new Property(Group, 'object', 'simple_physics', { default: {}, exposed: false }));
  track(new Property(Group, 'boolean', 'simple_physics_baked', { default: false, exposed: false }));
  track(new Property(Cube, 'boolean', 'simple_physics_source', { default: false, exposed: false }));
  previewRuntime = new PhysicsPreview();
  packageRuntime = new PackageRuntime();
  setPhysicsPreviewHook(previewRuntime);
  setPackageIOHook(packageRuntime);
  // 1. 注入极简布局样式（所有控件视觉继承 Blockbench 5.x 原生风格）
  track(Blockbench.addCSS(PLUGIN_STYLES));

  // 2. 让原生「大纲」面板无缝复用进物理模式右侧栏上方
  attachOutlinerToPhysicsMode();
  cleanupCallbacks.push(attachNativeTimeline());

  let contextCanvas:HTMLCanvasElement|null=null;
  const contextMenu=(event:MouseEvent)=>{
    if(getPhysicsPreviewHook().onViewportContextMenu?.(event))event.stopImmediatePropagation();
  };
  const detachContextMenu=()=>{
    contextCanvas?.removeEventListener('contextmenu',contextMenu,true);
    contextCanvas=null;
  };
  const attachContextMenu=()=>{
    detachContextMenu();
    contextCanvas=typeof main_preview!=='undefined'?main_preview.canvas:null;
    contextCanvas?.addEventListener('contextmenu',contextMenu,true);
  };
  cleanupCallbacks.push(detachContextMenu);

  // 3. 注册物理模式专属工具（屏蔽骨骼变换 Gizmo，确保物理模式下不直接操作骨骼制作动画，仅操作物理对象）
  let pointerCanvas: HTMLCanvasElement | null = null;
  const pointerDown = (event: PointerEvent) => {
    if (previewRuntime?.onViewportPointerDown(event)) event.stopImmediatePropagation();
  };
  const detachObjectToolPointer = () => {
    pointerCanvas?.removeEventListener('pointerdown', pointerDown, true);
    pointerCanvas = null;
  };
  const bindPhysicsTool = (mode: 'move' | 'rotate') => {
    detachObjectToolPointer();
    previewRuntime?.setGizmoMode(mode);
    pointerCanvas = typeof main_preview !== 'undefined' ? main_preview.canvas : null;
    pointerCanvas?.addEventListener('pointerdown', pointerDown, true);
  };
  const handleCanvasClick = (data: { event: MouseEvent | TouchEvent; cube?: OutlinerElement; element?: OutlinerElement }) => {
    const event = data.event;
    const picked = data.cube ?? data.element;
    if ('clientX' in event && 'clientY' in event && 'button' in event) {
      previewRuntime?.onViewportClick(event as MouseEvent, picked);
    }
  };
  const physicsMoveTool = track(
    new Tool('simple_physics_move_tool', {
      name: '移动',
      description: '选择并移动物理对象或碰撞体偏移',
      icon: 'open_with',
      category: 'tools',
      plugin: PLUGIN_ID,
      keybind: new Keybind({ key: 'v' }),
      modes: [PHYSICS_MODE_ID],
      selectElements: false,
      transformerMode: 'hidden',
      onCanvasClick: handleCanvasClick,
      onSelect() { bindPhysicsTool('move'); },
      onUnselect: detachObjectToolPointer,
      condition: { modes: [PHYSICS_MODE_ID], method: () => isSupportedProject() }
    })
  );
  const physicsRotateTool = track(
    new Tool('simple_physics_rotate_tool', {
      name: '旋转',
      description: '选择并旋转物理对象或碰撞体偏移',
      icon: 'sync',
      category: 'tools',
      plugin: PLUGIN_ID,
      keybind: new Keybind({ key: 'r' }),
      modes: [PHYSICS_MODE_ID],
      selectElements: false,
      transformerMode: 'hidden',
      onCanvasClick: handleCanvasClick,
      onSelect() { bindPhysicsTool('rotate'); },
      onUnselect: detachObjectToolPointer,
      condition: { modes: [PHYSICS_MODE_ID], method: () => isSupportedProject() }
    })
  );
  cleanupCallbacks.push(detachObjectToolPointer);
  if (typeof Toolbars !== 'undefined' && Toolbars.tools) {
    Toolbars.tools.add(physicsMoveTool);
    Toolbars.tools.add(physicsRotateTool);
    cleanupCallbacks.push(() => {
      Toolbars.tools?.remove(physicsMoveTool, true);
      Toolbars.tools?.remove(physicsRotateTool, true);
    });
  }

  // 隔离原生的骨骼/模型变换工具，防止在物理模式下误切到移动/旋转/缩放工具直接拖动骨骼
  for (const toolId of ['move_tool', 'rotate_tool', 'resize_tool', 'pivot_tool', 'stretch_tool', 'vertex_snap_tool']) {
    const nativeTool = typeof BarItems !== 'undefined' ? (BarItems[toolId] as BarItem | undefined) : undefined;
    if (!nativeTool) continue;
    const origCond = nativeTool.condition;
    nativeTool.condition = () => {
      if (typeof Modes !== 'undefined' && Modes.id === PHYSICS_MODE_ID) return false;
      return Condition(origCond);
    };
    cleanupCallbacks.push(() => {
      nativeTool.condition = origCond;
    });
  }

  // 4. 注册「物理模式」（复用原生大纲与时间线，禁止骨骼关键帧编辑）
  track(
    new Mode(PHYSICS_MODE_ID, {
      id: PHYSICS_MODE_ID,
      name: '物理模式',
      icon: 'science',
      category: 'navigate',
      default_tool: 'simple_physics_move_tool',
      selectElements: false,
      hidden_node_types: ['cube', 'mesh', 'texture_mesh'],
      condition: {
        method: () => isSupportedProject()
      },
      onSelect() {
        if (typeof document !== 'undefined' && document.body) {
          document.body.classList.add('sp_physics_mode');
        }
        physicsStore.resetPreview();
        physicsStore.syncFromBlockbenchProject();
        withNativeTimeline(() => {
          Animator.join();
          pauseNativeTimeline();
          if (typeof Timeline !== 'undefined' && typeof Timeline.unselect === 'function') {
            Timeline.unselect();
          }
        });
        if (typeof Transformer !== 'undefined' && Transformer?.updateSelection) {
          Transformer.updateSelection();
        }
        syncPlayButtonIcon();
        updateInterfacePanels();
        const fillSidebar = (globalThis as unknown as { makeSidebarFilled?: (side: 'left_bar' | 'right_bar') => void }).makeSidebarFilled;
        if (typeof fillSidebar === 'function') {
          fillSidebar('left_bar');
          fillSidebar('right_bar');
        }
        MenuBar.update();
        getPhysicsPreviewHook().onMount({
          target: 'main_viewport',
          container: typeof Interface !== 'undefined' ? Interface.preview : null,
          display: { ...physicsStore.state.preview.display },
          document: physicsStore.getDocumentSnapshot()
        });
        attachContextMenu();
      },
      onUnselect() {
        detachContextMenu();
        detachObjectToolPointer();
        physicsStore.selectCurveChainEndpoint(null);
        physicsStore.stopPointEdit();
        if (typeof document !== 'undefined' && document.body) {
          document.body.classList.remove('sp_physics_mode');
        }
        physicsStore.setPlayback('stopped');
        getPhysicsPreviewHook().onUnmount('main_viewport');
        withNativeTimeline(() => Animator.leave());
        MenuBar.update();
      }
    })
  );

  // 5. 注册 3 个专属面板（与原生「动画」「大纲」「时间线」组成清晰三栏）：
  //    - 左侧栏：原生「动画」（上）+「物理对象」（中）+「物理世界」（下）
  //    - 右侧栏：原生「大纲」（上）+「物理属性」（下）
  //    - 底部栏：原生「时间线」（唯一时间线与播放控制器）
  track(createVirtualObjectsPanel());
  track(
    createPhysicsWorldPanel({
      onOpenModel: openNativeModel,
      onOpenExportDialog: openPhysicsExportDialog
    })
  );
  track(createPhysicsInspectorPanel());

  // 5. 注册动作（遵循 Blockbench 官方中文动词规范：打开/导入/导出/添加...）
  const supportedCondition = {
    method: () => isSupportedProject()
  };

  const physicsModeCondition = {
    modes: [PHYSICS_MODE_ID],
    method: () => isSupportedProject()
  };

  const selectedGroupCondition = (matches: (group: GroupPhysicsData) => boolean) => ({
    modes: [PHYSICS_MODE_ID],
    method: () => {
      if (!isSupportedProject()) return false;
      const group = physicsStore.getSelectedGroupConfig();
      return Boolean(group && matches(group));
    }
  });
  const hasDeformable = (group: GroupPhysicsData) => group.cloth.enabled || group.softBody.enabled;
  const hasSimulation = (group: GroupPhysicsData) => group.rigidBody.enabled || hasDeformable(group);
  const componentCondition = selectedGroupCondition(group => hasSimulation(group) || group.collision.enabled);
  const simulationCondition = selectedGroupCondition(hasSimulation);
  const deformableCondition = selectedGroupCondition(hasDeformable);
  const referenceCondition = selectedGroupCondition(group => hasDeformable(group) && group.referencePoints.length > 0);

  const actionOpenPreview = track(
    new Action('simple_physics_open_preview', {
      name: '物理预览...',
      description: '打开独立的物理预览窗口',
      icon: 'play_circle',
      category: 'view',
      plugin: PLUGIN_ID,
      condition: supportedCondition,
      click() {
        openPhysicsPreviewDialog();
      }
    })
  );

  const actionExportGif = track(new Action('simple_physics_export_gif', {
    name: '导出 GIF...', icon: 'gif_box', category: 'file', plugin: PLUGIN_ID,
    condition: supportedCondition, click: openGifExportDialog
  }));

  const actionExportPackage = track(
    new Action('simple_physics_export_package', {
      name: '导出物理资源包...',
      description: '导出仅包含物理新增和必要修改代码的 ZIP',
      icon: 'science',
      category: 'file',
      plugin: PLUGIN_ID,
      condition: supportedCondition,
      click() {
        openPhysicsExportDialog();
      }
    })
  );

  const actionAddForceField = track(
    new Action('simple_physics_add_force_field', {
      name: '添加力场',
      icon: 'air',
      plugin: PLUGIN_ID,
      condition: physicsModeCondition,
      click() {
        physicsStore.createVirtualObject('force_field', 'wind');
      }
    })
  );

  const actionAddConstraint = track(
    new Action('simple_physics_add_constraint', {
      name: '添加刚体约束',
      icon: 'link',
      plugin: PLUGIN_ID,
      condition: physicsModeCondition,
      click() {
        physicsStore.createVirtualObject('constraint', 'hinge');
      }
    })
  );

  const actionAddPinZone = track(
    new Action('simple_physics_add_pin_zone', {
      name: '添加钉固区域',
      icon: 'push_pin',
      plugin: PLUGIN_ID,
      condition: physicsModeCondition,
      click() {
        physicsStore.createVirtualObject('pin_zone');
      }
    })
  );

  const actionImportConfig = track(
    new Action('simple_physics_import_config', {
      name: '导入物理配置...',
      icon: 'file_upload',
      category: 'file',
      plugin: PLUGIN_ID,
      condition: supportedCondition,
      click() {
        triggerImportStandaloneConfig();
      }
    })
  );

  const actionExportConfig = track(
    new Action('simple_physics_export_config', {
      name: '导出物理配置...',
      icon: 'hub',
      category: 'file',
      plugin: PLUGIN_ID,
      condition: supportedCondition,
      click() {
        void triggerExportStandaloneConfig();
      }
    })
  );

  // 将导入/导出收纳进 Blockbench 原生「文件 -> 导入」「文件 -> 导出」子菜单，符合原生交互习惯
  MenuBar.addAction(actionImportConfig, 'file.import');
  MenuBar.addAction(actionExportPackage, 'file.export');
  MenuBar.addAction(actionExportConfig, 'file.export');
  addedFileMenuActionIds.push(
    'file.import.simple_physics_import_config',
    'file.export.simple_physics_export_package',
    'file.export.simple_physics_export_config'
  );

  // 仅在进入「物理模式」时才在顶栏显示上下文「物理」菜单（与「动画」菜单只在动画模式显示的规范完全一致）
  const actionResetSim = track(
    new Action('simple_physics_reset_sim', {
      name: '重置模拟',
      icon: 'replay',
      plugin: PLUGIN_ID,
      condition: physicsModeCondition,
      click() {
        physicsStore.resetPreview();
      }
    })
  );

  const actionImpulseShake = track(
    new Action('simple_physics_impulse_shake', {
      name: '抖动',
      icon: 'vibration',
      plugin: PLUGIN_ID,
      condition: physicsModeCondition,
      click() {
        getPhysicsPreviewHook().onTriggerTestImpulse('shake');
      }
    })
  );

  const actionImpulseWind = track(
    new Action('simple_physics_impulse_wind', {
      name: '阵风',
      icon: 'air',
      plugin: PLUGIN_ID,
      condition: physicsModeCondition,
      click() {
        getPhysicsPreviewHook().onTriggerTestImpulse('wind_gust');
      }
    })
  );

  const actionImpulseExplode = track(
    new Action('simple_physics_impulse_explode', {
      name: '冲击',
      icon: 'flare',
      plugin: PLUGIN_ID,
      condition: physicsModeCondition,
      click() {
        getPhysicsPreviewHook().onTriggerTestImpulse('explode');
      }
    })
  );

  const actionBakeAnimation = track(
    new Action('simple_physics_bake_animation', {
      name: '烘焙为动画...',
      icon: 'local_fire_department',
      plugin: PLUGIN_ID,
      condition: physicsModeCondition,
      click() {
        openBakeDialog(false);
      }
    })
  );

  const actionBakePose = track(
    new Action('simple_physics_bake_pose', {
      name: '保存当前姿态...',
      icon: 'camera_alt',
      plugin: PLUGIN_ID,
      condition: physicsModeCondition,
      click() {
        openBakeDialog(true);
      }
    })
  );

  const actionMaterials = track(
    new Action('simple_physics_tool_materials', {
      name: '完整材质与接触参数...',
      icon: 'tune',
      plugin: PLUGIN_ID,
      condition: componentCondition,
      click() {
        try { runAuthoringTool('materials'); } catch (e) { Blockbench.showMessageBox({ title: '物理设置', message: String(e), icon: 'error' }); }
      }
    })
  );

  const actionInteractions = track(
    new Action('simple_physics_tool_interactions', {
      name: '碰撞与力场筛选...',
      icon: 'filter_alt',
      plugin: PLUGIN_ID,
      condition: componentCondition,
      click() {
        try { runAuthoringTool('interactions'); } catch (e) { Blockbench.showMessageBox({ title: '物理设置', message: String(e), icon: 'error' }); }
      }
    })
  );

  const actionBatchMaterials = track(
    new Action('simple_physics_tool_batch', {
      name: '批量应用材质...',
      icon: 'content_copy',
      plugin: PLUGIN_ID,
      condition: componentCondition,
      click() {
        try { runAuthoringTool('batch'); } catch (e) { Blockbench.showMessageBox({ title: '物理设置', message: String(e), icon: 'error' }); }
      }
    })
  );

  const actionMaterialPresets = track(
    new Action('simple_physics_tool_presets', {
      name: '用户材质预设...',
      icon: 'bookmark',
      plugin: PLUGIN_ID,
      condition: componentCondition,
      click() {
        try { runAuthoringTool('presets'); } catch (e) { Blockbench.showMessageBox({ title: '物理设置', message: String(e), icon: 'error' }); }
      }
    })
  );

  const actionParameters = track(
    new Action('simple_physics_tool_parameters', {
      name: '物理参数动画...',
      icon: 'timeline',
      plugin: PLUGIN_ID,
      condition: simulationCondition,
      click() {
        try { runAuthoringTool('parameters'); } catch (e) { Blockbench.showMessageBox({ title: '物理设置', message: String(e), icon: 'error' }); }
      }
    })
  );

  const actionDensity = track(
    new Action('simple_physics_tool_density', {
      name: '按密度估算质量...',
      icon: 'fitness_center',
      plugin: PLUGIN_ID,
      condition: simulationCondition,
      click() {
        try { runAuthoringTool('density'); } catch (e) { Blockbench.showMessageBox({ title: '物理设置', message: String(e), icon: 'error' }); }
      }
    })
  );

  const actionWeights = track(
    new Action('simple_physics_tool_weights', {
      name: '网格点权重',
      icon: 'scatter_plot',
      plugin: PLUGIN_ID,
      condition: deformableCondition,
      click() {
        try { runAuthoringTool('weights'); } catch (e) { Blockbench.showMessageBox({ title: '物理设置', message: String(e), icon: 'error' }); }
      }
    })
  );

  const actionSeams = track(
    new Action('simple_physics_tool_seams', {
      name: '连接网格点',
      icon: 'linear_scale',
      plugin: PLUGIN_ID,
      condition: deformableCondition,
      click() {
        try { runAuthoringTool('seams'); } catch (e) { Blockbench.showMessageBox({ title: '物理设置', message: String(e), icon: 'error' }); }
      }
    })
  );

  const actionTopPins = track(
    new Action('simple_physics_tool_top_pins', {
      name: '上沿附着到父骨骼',
      icon: 'vertical_align_top',
      plugin: PLUGIN_ID,
      condition: deformableCondition,
      click() {
        try { runAuthoringTool('top_pins'); } catch (e) { Blockbench.showMessageBox({ title: '物理设置', message: String(e), icon: 'error' }); }
      }
    })
  );

  const actionSetReference = track(
    new Action('simple_physics_tool_reference', {
      name: '将当前柔体形状设为参考',
      icon: 'check',
      plugin: PLUGIN_ID,
      condition: deformableCondition,
      click() {
        try { applyReferenceShape(); } catch (e) { Blockbench.showMessageBox({ title: '物理设置', message: String(e), icon: 'error' }); }
      }
    })
  );

  const actionClearReference = track(
    new Action('simple_physics_tool_clear_reference', {
      name: '恢复原参考形状',
      icon: 'undo',
      plugin: PLUGIN_ID,
      condition: referenceCondition,
      click() {
        try { runAuthoringTool('clear_reference'); } catch (e) { Blockbench.showMessageBox({ title: '物理设置', message: String(e), icon: 'error' }); }
      }
    })
  );

  const physicsBarMenu = track(
    new BarMenu(
      'simple_physics_menu',
      [
        actionOpenPreview,
        actionExportGif,
        actionResetSim,
        {
          name: '显示',
          icon: 'visibility',
          children: () => ([
            ['showModelMesh','模型'],
            ['showClothSubdivision','柔体网格'],
            ['showColliders','碰撞体'],
            ['showConstraints','刚体约束'],
            ['showForceFields','力场'],
            ['showPinZones','钉固区域'],
            ['showVirtualGround','地面'],
            ['showDebugVectors','速度矢量']
          ] as const).map(([key,name])=>({
            name,
            icon:physicsStore.state.preview.display[key]?'check_box':'check_box_outline_blank',
            click:()=>{
              // Older store revisions call the same display-only operation updatePreviewDisplay.
              const store=physicsStore as typeof physicsStore & {setPreviewDisplay?:typeof physicsStore.updatePreviewDisplay};
              (store.setPreviewDisplay??store.updatePreviewDisplay).call(store,{[key]:!store.state.preview.display[key]});
            }
          }))
        },
        {
          name: '施加外力',
          icon: 'bolt',
          children: [actionImpulseShake, actionImpulseWind, actionImpulseExplode]
        },
        '_',
        actionAddForceField,
        actionAddConstraint,
        actionAddPinZone,
        '_',
        {
          name: '烘焙',
          icon: 'local_fire_department',
          children: [actionBakeAnimation, actionBakePose]
        },
        {
          name: '高级工具',
          icon: 'build',
          children: [
            actionMaterials,
            actionInteractions,
            actionParameters,
            actionDensity,
            '_',
            actionWeights,
            actionSeams,
            actionTopPins,
            actionSetReference,
            actionClearReference,
            '_',
            actionBatchMaterials,
            actionMaterialPresets
          ]
        },
        '_',
        actionExportPackage,
        actionExportConfig
      ],
      {
        name: '物理',
        icon: 'science',
        condition: physicsModeCondition
      }
    )
  );

  MenuBar.addMenu(physicsBarMenu, 'animation');
  MenuBar.update();

  // 6. 绑定 Blockbench 项目、大纲选择与保存/加载事件
  const refreshSelection = (fromOutlinerSelection = false) => {
    const previousGroupUuid = physicsStore.state.selectedGroupUuid;
    physicsStore.refreshGroupsAndSelection();
    if (
      fromOutlinerSelection &&
      physicsStore.state.selectedVirtualId &&
      physicsStore.state.selectedGroupUuid &&
      physicsStore.state.selectedGroupUuid !== previousGroupUuid
    ) {
      physicsStore.state.selectedVirtualId = '';
    }
    previewRuntime?.onSelectionChange();
  };

  track(Blockbench.on('update_selection', () => refreshSelection(true)));
  track(Blockbench.on('add_group', () => refreshSelection(false)));
  track(Blockbench.on('group_elements', () => refreshSelection(false)));
  track(Blockbench.on('add_cube', () => refreshSelection(false)));
  track(Blockbench.on('finished_edit', () => refreshSelection(false)));
  track(Blockbench.on('undo', () => refreshSelection(false)));
  track(Blockbench.on('redo', () => refreshSelection(false)));
  track(Blockbench.on('display_animation_frame', () => previewRuntime?.onNativeFrame()));
  track(Blockbench.on('unselect_project', () => {
    physicsStore.selectCurveChainEndpoint(null);
    physicsStore.stopPointEdit();
    physicsStore.resetPreview();
    getPhysicsPreviewHook().onUnmount('main_viewport');
  }));
  track(Blockbench.on('select_no_project', syncWithoutProject));
  track(Blockbench.on('create_undo_save', ({ save }) => {
    if (isSupportedProject()) (save as UndoSave & { simple_physics?: unknown }).simple_physics = physicsStore.getUndoSnapshot();
  }));
  track(Blockbench.on('load_undo_save', ({ save }) => {
    const doc = (save as UndoSave & { simple_physics?: any }).simple_physics;
    if (doc) physicsStore.restoreDocument(doc);
  }));

  const syncAll = () => {
    physicsStore.selectCurveChainEndpoint(null);
    physicsStore.syncFromBlockbenchProject();
    if (typeof Modes !== 'undefined' && Modes.id === PHYSICS_MODE_ID && isSupportedProject()) {
      getPhysicsPreviewHook().onMount({target:'main_viewport',container:null,
        display:{...physicsStore.state.preview.display},document:physicsStore.getDocumentSnapshot()});
    } else previewRuntime?.onSelectionChange();
    updateInterfacePanels();
    MenuBar.update();
  };
  function syncWithoutProject(): void {
    physicsStore.stopPointEdit();
    syncAll();
  }

  track(Blockbench.on('select_project', syncAll));
  track(Blockbench.on('new_project', syncAll));
  track(Blockbench.on('select_format', syncAll));
  track(Blockbench.on('convert_format', syncAll));

  track(
    Blockbench.on('close_project', data => {
      if (data?.project?.uuid) {
        physicsStore.releaseProject(data.project.uuid);
      }
    })
  );

  track(
    Blockbench.on('save_project', data => {
      if (!isSupportedProject()) return;
      getConfigStorageHook().onSaveWithBbmodel({
        bbmodel: data?.model,
        projectSavePath: typeof Project !== 'undefined' && Project ? Project.save_path : undefined,
        document: physicsStore.getDocumentSnapshot()
      });
    })
  );

  track(
    Blockbench.on('load_project', data => {
      physicsStore.syncFromBlockbenchProject();
      if (!isSupportedProject()) return;
      const key = physicsStore.getCurrentProjectKey();
      Promise.resolve().then(() =>
        getConfigStorageHook().onLoadWithBbmodel({
          bbmodel: data?.model,
          projectPath: data?.path
        })
      ).then(restored => {
        if (restored) {
          physicsStore.restoreDocument(restored, key);
        }
      }).catch(error => Blockbench.showMessageBox({ title: '加载物理配置失败', message: String(error), icon: 'error' }));
    })
  );

  physicsStore.syncFromBlockbenchProject();
  updateInterfacePanels();
}

function disposePluginRuntime(): void {
  physicsStore.selectCurveChainEndpoint(null);
  if (typeof document !== 'undefined' && document.body) {
    document.body.classList.remove('sp_physics_mode');
  }
  closePhysicsPreviewDialog();

  if (typeof Modes !== 'undefined' && Modes.id === PHYSICS_MODE_ID && Modes.options.edit) {
    Modes.options.edit.select();
  }
  physicsStore.dispose();
  previewRuntime?.dispose();
  clearSceneCache();

  while (addedFileMenuActionIds.length > 0) {
    const path = addedFileMenuActionIds.pop();
    if (path && typeof MenuBar !== 'undefined') {
      try {
        MenuBar.removeAction(path);
      } catch {
        // 忽略已移除项
      }
    }
  }

  while (cleanupCallbacks.length > 0) {
    const fn = cleanupCallbacks.pop();
    try {
      fn?.();
    } catch {
      // 忽略恢复异常
    }
  }

  while (disposables.length > 0) {
    const item = disposables.pop();
    try {
      item?.delete();
    } catch {
      // 忽略已释放项
    }
  }

  if (typeof MenuBar !== 'undefined') {
    MenuBar.update();
  }
  if (typeof updateInterfacePanels === 'function') {
    updateInterfacePanels();
  }
}

(window as unknown as Record<string, unknown>).SimplePhysics = {
  version: PLUGIN_VERSION,
  store: physicsStore
};

BBPlugin.register(PLUGIN_ID, {
  title: PLUGIN_NAME,
  author: 'Simple Physics',
  icon: 'science',
  description: '为 Bedrock 版实体提供刚体、布料、软体与曲线链物理模拟',
  about: [
    '在物理模式中为 **Bedrock 版实体** 配置刚体、布料、软体、曲线链、碰撞与力场，随时间线实时预览，支持烘焙动画、录制 GIF 及导出资源包片段。',
    '',
    '- **物理属性**：选中分组配置刚体、布料、软体、曲线链与碰撞参数。',
    '- **物理对象与世界**：在视口中摆放力场、约束与钉固区域，调整重力与地面。',
    '- **烘焙与导出**：将模拟结果写入动画、导出 GIF，或生成可合入资源包的 JSON 片段。'
  ].join('\n'),
  version: PLUGIN_VERSION,
  variant: 'both',
  min_version: '5.0.0',
  tags: ['Minecraft: Bedrock Edition', 'Animation'],
  onload() {
    registerPluginRuntime();
  },
  onunload() {
    physicsStore.stopPointEdit();
    disposePluginRuntime();
  }
});
