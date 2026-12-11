import { getPackageIOHook } from '../hooks/package-io';
import { physicsStore } from '../state/store';
import { validateExportOptions } from '../io/archive';
import type { ExportPhysicsOptions } from '../types/physics';

/** The same action used by File > Open Model and Ctrl+O, including codec choice. */
export function openNativeModel(): void {
  (BarItems.open_model as Action).trigger();
}

export function exportTargetFields(deformable: boolean): Record<string, any> {
  return {
    target_kind: {
      type: 'select', label: '目标类型', value: 'entity',
      options: { entity: '实体', attachable: '附着物' }
    },
    target_identifier: {
      type: 'text', label: '目标标识符', value: '',
      placeholder: 'minecraft:armor_stand',
      description: '实体或附着物的 identifier（如 minecraft:armor_stand）'
    },
    geometry_alias: {
      type: 'text', label: '模型别名', value: 'default',
      description: 'description.geometry 中的键名（如 default）'
    },
    render_controller: {
      type: 'text', label: '渲染控制器', value: '', condition: deformable,
      placeholder: 'controller.render.default',
      description: '现有渲染控制器标识符（如 controller.render.default）'
    }
  };
}

export function exportOptions(result: Record<string, any>, fileName: string): ExportPhysicsOptions {
  return {
    targetIdentifier: String(result.target_identifier ?? '').trim(),
    targetKind: result.target_kind === 'attachable' ? 'attachable' : 'entity',
    geometryAlias: String(result.geometry_alias ?? 'default').trim(),
    renderController: String(result.render_controller ?? '').trim(),
    fileName
  };
}

export function openPhysicsExportDialog(): void {
  const project = physicsStore.getCurrentProjectKey(), stats = physicsStore.getStats();
  const deformable = stats.cloths > 0 || stats.softBodies > 0;
  const base = Project?.name || Project?.model_identifier || 'simple_physics';
  const error = (e: unknown) => Blockbench.showMessageBox({
    title: '导出物理片段', message: e instanceof Error ? e.message : String(e), icon: 'error'
  });
  new Dialog({
    id: 'simple_physics_export_dialog', title: '导出物理片段', icon: 'archive', width: 560,
    buttons: ['导出 ZIP', '取消'], confirmIndex: 0, cancelIndex: 1,
    form: {
      ...exportTargetFields(deformable),
      file_name: { label: 'ZIP 文件名', type: 'text', value: `${base.replace(/[<>:"/\\|?*]/g, '_')}_physics` }
    },
    onConfirm(result: Record<string, any>) {
      try {
        if (physicsStore.getCurrentProjectKey() !== project) throw new Error('项目已切换，请重新打开导出窗口。');
        const options = exportOptions(result, String(result.file_name ?? ''));
        validateExportOptions(options, deformable);
        void getPackageIOHook().exportPhysicsArchive({
          options, document: physicsStore.getDocumentSnapshot()
        }).then(res => {
          if (!res.success) error(res.message || '导出失败。');
        }).catch(error);
      } catch (e) {
        error(e);
        return false;
      }
    }
  }).show();
}
