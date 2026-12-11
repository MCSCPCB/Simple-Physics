import { getPackageIOHook } from '../hooks/package-io';
import { physicsStore } from '../state/store';
import { validateExportOptions } from '../io/archive';
import type { ExportPhysicsOptions } from '../types/physics';

/** The same action used by File > Open Model and Ctrl+O, including codec choice. */
export function openNativeModel(): void {
  (BarItems.open_model as Action).trigger();
}

export const FRAGMENT_EXPORT_HELP =
  'ZIP 按资源包目录保存 JSON 代码片段，供合入已有资源包。仅包含物理新增或必须修改的字段，不包含 format_version、清单、纹理或物理配置备份。' +
  '\n\n合入时保留原有字段；animations 按键合并，scripts 的数组追加在原有内容后并保持片段顺序。模型 bones 按名称合并，其中 cubes: [] 表示清空该骨骼的原方块，辅助骨骼直接新增。' +
  '\n\n渲染控制器片段合入所填的现有控制器；如有多个控制器，逐个应用该字段。若原控制器按骨骼名指定材质或可见性，辅助骨骼也需沿用对应规则。';

export function exportTargetFields(deformable: boolean): Record<string, any> {
  return {
    target_kind: {
      type: 'select', label: '目标类型', value: 'entity',
      options: { entity: '实体', attachable: '附着物' }
    },
    target_identifier: {
      type: 'text', label: '目标实体／附着物标识', value: '',
      placeholder: 'minecraft:armor_stand',
      description: '用于命名生成的文件与动画，不会导出目标的原有定义。'
    },
    geometry_alias: {
      type: 'text', label: '现有模型别名', value: 'default',
      description: '填写目标定义 description.geometry 中绑定当前模型的别名。'
    },
    render_controller: {
      type: 'text', label: '现有渲染控制器', value: '', condition: deformable,
      placeholder: 'controller.render.default',
      description: '填写当前模型实际使用的控制器标识；只导出所需字段，不替换整个控制器。'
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
    title: '导出资源包', message: e instanceof Error ? e.message : String(e), icon: 'error'
  });
  new Dialog({
    id: 'simple_physics_export_dialog', title: '导出资源包', icon: 'archive', width: 560,
    buttons: ['导出 ZIP', '取消'], confirmIndex: 0, cancelIndex: 1,
    form: {
      help: { type: 'info', text: FRAGMENT_EXPORT_HELP },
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
