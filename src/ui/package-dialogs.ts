import { getPackageIOHook } from '../hooks/package-io';
import { physicsStore } from '../state/store';
import { validateExportOptions } from '../io/archive';
import type { ExportPhysicsOptions } from '../types/physics';

/** The same action used by File > Open Model and Ctrl+O, including codec choice. */
export function openNativeModel(): void {
  (BarItems.open_model as Action).trigger();
}

export function defaultPhysicsFileName(): string {
  const project = typeof Project === 'undefined' ? undefined : Project;
  const base = (project?.name || project?.model_identifier || 'simple_physics').trim() || 'simple_physics';
  return `${base.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')}_physics`;
}

export function exportTargetFields(deformable: boolean): Record<string, any> {
  return {
    target_kind: {
      type: 'select', label: '目标类型', value: 'entity',
      options: { entity: '实体', attachable: '附着物' }
    },
    target_identifier: {
      type: 'text', label: '目标标识符', value: 'minecraft:armor_stand',
      placeholder: 'minecraft:armor_stand'
    },
    geometry_alias: {
      type: 'text', label: '模型别名', value: 'default'
    },
    render_controller: {
      type: 'text', label: '渲染控制器', value: 'controller.render.default', condition: deformable,
      placeholder: 'controller.render.default'
    }
  };
}

export function exportOptions(result: Record<string, any>, fileName?: string): ExportPhysicsOptions {
  return {
    targetIdentifier: String(result.target_identifier ?? '').trim() || 'minecraft:armor_stand',
    targetKind: result.target_kind === 'attachable' ? 'attachable' : 'entity',
    geometryAlias: String(result.geometry_alias ?? '').trim() || 'default',
    renderController: String(result.render_controller ?? '').trim() || 'controller.render.default',
    fileName: String(fileName ?? result.file_name ?? '').trim() || defaultPhysicsFileName()
  };
}

export function openPhysicsExportDialog(): void {
  const project = physicsStore.getCurrentProjectKey(), stats = physicsStore.getStats();
  const deformable = stats.cloths > 0 || stats.softBodies > 0;
  const error = (e: unknown) => Blockbench.showMessageBox({
    title: '导出物理资源包', message: e instanceof Error ? e.message : String(e), icon: 'error'
  });
  new Dialog({
    id: 'simple_physics_export_dialog', title: '导出物理资源包', icon: 'archive', width: 560,
    buttons: ['导出 ZIP', '取消'], confirmIndex: 0, cancelIndex: 1,
    form: {
      ...exportTargetFields(deformable),
      file_name: { label: 'ZIP 文件名', type: 'text', value: defaultPhysicsFileName() }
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
          else if (res.warnings?.length) {
            const warnings = [...new Set(res.warnings)];
            Blockbench.showMessageBox({ title: '物理资源包已导出', icon: 'warning',
              message: `导出成功，存在 ${warnings.length} 项警告：\n\n${warnings.slice(0, 8).join('\n')}${warnings.length > 8 ? '\n…其余警告见资源包诊断文件。' : ''}` });
          }
        }).catch(error);
      } catch (e) {
        error(e);
        return false;
      }
    }
  }).show();
}
