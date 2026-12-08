import {
  isSupportedProject,
  PHYSICS_MODE_ID,
  PLUGIN_ID,
  PLUGIN_NAME,
  PLUGIN_VERSION
} from './constants';
import { getConfigStorageHook } from './hooks/config-storage';
import { getPhysicsPreviewHook } from './hooks/preview';
import { physicsStore } from './state/store';
import { triggerExportStandaloneConfig, triggerImportStandaloneConfig } from './ui/config-actions';
import { openPackageImportDialog, openPhysicsExportDialog } from './ui/package-dialogs';
import { createPhysicsInspectorPanel } from './ui/physics-panel';
import { closePhysicsPreviewDialog, openPhysicsPreviewDialog } from './ui/preview-dialog';
import { createPhysicsSimbarPanel } from './ui/simbar-panel';
import { PLUGIN_STYLES } from './ui/styles';
import { createVirtualObjectsPanel } from './ui/virtual-objects-panel';
import { createPhysicsWorldPanel } from './ui/world-panel';

const disposables: Array<{ delete(): void }> = [];
const addedFileMenuActionIds: string[] = [];

// 记录修改原生面板 condition/mode_positions 时的恢复函数，确保卸载时完整还原
const cleanupCallbacks: Array<() => void> = [];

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
    height: 280,
    folded: false,
    fixed_height: false,
    sidebar_index: 0
  };
  const originalDefaultModePos = outliner.default_configuration?.mode_positions?.[PHYSICS_MODE_ID];

  if (outliner.mode_position_data) {
    outliner.mode_position_data[PHYSICS_MODE_ID] = { ...physicsOutlinerPos };
  }
  if (outliner.default_configuration) {
    if (!outliner.default_configuration.mode_positions) {
      outliner.default_configuration.mode_positions = {};
    }
    outliner.default_configuration.mode_positions[PHYSICS_MODE_ID] = { ...physicsOutlinerPos };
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
  // 1. 注入极简布局样式（所有控件视觉继承 Blockbench 5.x 原生风格）
  track(Blockbench.addCSS(PLUGIN_STYLES));

  // 2. 让原生「大纲」面板无缝复用进物理模式右侧栏上方
  attachOutlinerToPhysicsMode();

  // 3. 注册「物理模式」（命名与交互对齐“编辑模式 / 绘画模式 / 动画模式”）
  track(
    new Mode(PHYSICS_MODE_ID, {
      id: PHYSICS_MODE_ID,
      name: '物理模式',
      icon: 'science',
      category: 'navigate',
      default_tool: 'move_tool',
      selectElements: false,
      hidden_node_types: ['cube', 'mesh', 'texture_mesh'],
      condition: {
        method: () => isSupportedProject()
      },
      onSelect() {
        physicsStore.syncFromBlockbenchProject();
        updateInterfacePanels();
        MenuBar.update();
        getPhysicsPreviewHook().onMount({
          target: 'main_viewport',
          container: typeof Interface !== 'undefined' ? Interface.preview : null,
          display: { ...physicsStore.state.preview.display },
          document: physicsStore.getDocumentSnapshot()
        });
      },
      onUnselect() {
        physicsStore.setPlayback('stopped');
        getPhysicsPreviewHook().onUnmount('main_viewport');
        MenuBar.update();
      }
    })
  );

  // 4. 注册职责清晰的 4 个专属面板（只在「物理模式」下显示，绝不污染编辑/绘画/动画模式）
  //    - 左侧栏上：物理对象（力场 / 刚体约束 / 钉固区域）
  //    - 左侧栏下：物理世界（重力 / 虚拟地面 / 求解器 / 资源包状态）
  //    - 右侧栏上：Blockbench 原生「大纲」（按分组点选）
  //    - 右侧栏下：物理属性（当前选中分组的刚体/布料/软体/碰撞）
  //    - 底部栏：时间线（播放/步进/重置/扰动测试/预览窗口）
  track(createVirtualObjectsPanel());
  track(
    createPhysicsWorldPanel({
      onOpenImportDialog: () => openPackageImportDialog(),
      onOpenExportDialog: () => openPhysicsExportDialog()
    })
  );
  track(createPhysicsInspectorPanel());
  track(
    createPhysicsSimbarPanel({
      onOpenPreviewWindow: () => openPhysicsPreviewDialog(),
      onOpenExportDialog: () => openPhysicsExportDialog()
    })
  );

  // 5. 注册动作（遵循 Blockbench 官方中文动词规范：打开/导入/导出/添加...）
  const supportedCondition = {
    method: () => isSupportedProject()
  };

  const physicsModeCondition = {
    modes: [PHYSICS_MODE_ID],
    method: () => isSupportedProject()
  };

  const actionOpenPreview = track(
    new Action('simple_physics_open_preview', {
      name: '物理预览',
      description: '打开物理预览窗口',
      icon: 'play_circle',
      category: 'view',
      plugin: PLUGIN_ID,
      condition: supportedCondition,
      click() {
        openPhysicsPreviewDialog();
      }
    })
  );

  const actionImportPackage = track(
    new Action('simple_physics_import_package', {
      name: '导入资源包...',
      description: '导入 Bedrock 版资源包或附加包',
      icon: 'folder_zip',
      category: 'file',
      plugin: PLUGIN_ID,
      condition: supportedCondition,
      click() {
        openPackageImportDialog();
      }
    })
  );

  const actionExportPackage = track(
    new Action('simple_physics_export_package', {
      name: '导出物理包...',
      description: '将物理模拟配置导出为 Bedrock 版资源包',
      icon: 'archive',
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
      icon: 'file_download',
      category: 'file',
      plugin: PLUGIN_ID,
      condition: supportedCondition,
      click() {
        void triggerExportStandaloneConfig();
      }
    })
  );

  // 将导入/导出收纳进 Blockbench 原生「文件 -> 导入」「文件 -> 导出」子菜单，符合原生交互习惯
  MenuBar.addAction(actionImportPackage, 'file.import');
  MenuBar.addAction(actionImportConfig, 'file.import');
  MenuBar.addAction(actionExportPackage, 'file.export');
  MenuBar.addAction(actionExportConfig, 'file.export');
  addedFileMenuActionIds.push(
    'file.import.simple_physics_import_package',
    'file.import.simple_physics_import_config',
    'file.export.simple_physics_export_package',
    'file.export.simple_physics_export_config'
  );

  // 仅在进入「物理模式」时才在顶栏显示上下文「物理」菜单（与「动画」菜单只在动画模式显示的规范完全一致）
  const physicsBarMenu = track(
    new BarMenu(
      'simple_physics_menu',
      [
        actionOpenPreview,
        '_',
        actionAddForceField,
        actionAddConstraint,
        actionAddPinZone,
        '_',
        actionImportPackage,
        actionExportPackage,
        '_',
        actionImportConfig,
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
  const refreshSelection = () => {
    physicsStore.refreshGroupsAndSelection();
  };

  track(Blockbench.on('update_selection', refreshSelection));
  track(Blockbench.on('add_group', refreshSelection));
  track(Blockbench.on('group_elements', refreshSelection));
  track(Blockbench.on('add_cube', refreshSelection));
  track(Blockbench.on('finished_edit', refreshSelection));

  const syncAll = () => {
    physicsStore.syncFromBlockbenchProject();
    updateInterfacePanels();
    MenuBar.update();
  };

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
      void getConfigStorageHook().onSaveWithBbmodel({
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
      Promise.resolve(
        getConfigStorageHook().onLoadWithBbmodel({
          bbmodel: data?.model,
          projectPath: data?.path
        })
      ).then(restored => {
        if (restored) {
          physicsStore.restoreDocument(restored);
        }
      });
    })
  );

  physicsStore.syncFromBlockbenchProject();
  updateInterfacePanels();
}

function disposePluginRuntime(): void {
  closePhysicsPreviewDialog();
  physicsStore.dispose();

  if (typeof Modes !== 'undefined' && Modes.id === PHYSICS_MODE_ID && Modes.options.edit) {
    Modes.options.edit.select();
  }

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
  description: '为 Bedrock 版实体提供刚体、布料、软体、碰撞与力场物理编辑功能。',
  about: [
    '## 简易物理',
    '',
    '为 Minecraft Bedrock 版实体模型添加物理编辑工作流。',
    '',
    '### 主要功能',
    '- **物理模式**：复用大纲视图与时间线交互，支持按分组配置刚体、布料、软体与碰撞属性。',
    '- **物理对象**：独立管理力场、刚体约束与钉固区域，不改动原有模型层级。',
    '- **物理世界与预览**：配置重力、虚拟地面与求解器参数，并在预览窗口中实时查看模拟效果。',
    '- **导入与导出**：支持从资源包导入或常规模型编辑，导出为 .mcpack 或 .zip 文件。'
  ].join('\n'),
  version: PLUGIN_VERSION,
  variant: 'both',
  min_version: '5.0.0',
  tags: ['Minecraft: Bedrock Edition', 'Animation'],
  onload() {
    registerPluginRuntime();
  },
  onunload() {
    disposePluginRuntime();
  }
});
