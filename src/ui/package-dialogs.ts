import { getPackageIOHook } from '../hooks/package-io';
import { physicsStore } from '../state/store';
import { validateExportOptions, type FragmentStats } from '../io/archive';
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

export function exportTargetFields(showRenderer: boolean): Record<string, any> {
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
      type: 'text', label: '渲染控制器', value: 'controller.render.default', condition: showRenderer,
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

function confirmFragments(stats:FragmentStats):Promise<boolean>{
  const s=stats;
  const lines=[
    `计算及运行管理动画 ${s.definitions} 个 · 按序安排 ${s.calls} 次调用（含首次初始化）`,
    `最长计算或初始化表达式 ${s.maxExpression} 字符 · JSON ${(s.jsonBytes/1024).toFixed(1)} KiB（压缩前）`,
    `辅助骨骼 ${s.helpers} 根`,
    ...(s.particles?[`柔体：${s.particles} 粒子 · ${s.tiles} 面片 · 最多 ${s.flexibleIterations} 轮/子步`,
      `柔体与碰撞体候选 ${s.flexiblePairs} 对/轮`]:[]),
    ...(s.rigidIterations?[`刚体：${s.rigidPairs} 对形状候选 · ${s.rigidIterations} 轮/子步`]:[]),
    'ZIP 包含完整模型和资源包片段，接入说明见 README.md',
    ...s.warnings.slice(0,8),
    ...(s.warnings.length>8?[`另有 ${s.warnings.length-8} 项警告`]:[])
  ];
  return new Promise(resolve=>Blockbench.showMessageBox({
    title:'导出预检',icon:s.warnings.length?'warning':'analytics',message:lines.join('\n\n'),
    buttons:['保存 ZIP','取消'],confirm:0,cancel:1
  },button=>resolve(button===0)));
}

function showWarnings(items:string[]){
  const warnings=[...new Set(items)];
  if(!warnings.length)return;
  Blockbench.showMessageBox({ title: '物理资源包已导出', icon: 'warning',
    message: `导出成功，存在 ${warnings.length} 项警告：\n\n${warnings.slice(0, 8).join('\n')}${warnings.length > 8 ? '\n…请在物理属性中查看对应分组。' : ''}` });
}

export function openPhysicsExportDialog(): void {
  const project = physicsStore.getCurrentProjectKey(), stats = physicsStore.getStats();
  const needsRenderer = stats.cloths > 0 || stats.softBodies > 0 || stats.curveChains > 0;
  const error = (e: unknown) => Blockbench.showMessageBox({
    title: '导出物理资源包', message: e instanceof Error ? e.message : String(e), icon: 'error'
  });
  new Dialog({
    id: 'simple_physics_export_dialog', title: '导出物理资源包', icon: 'archive', width: 560,
    buttons: ['导出预检', '取消'], confirmIndex: 0, cancelIndex: 1,
    form: {
      ...exportTargetFields(needsRenderer),
      file_name: { label: 'ZIP 文件名', type: 'text', value: defaultPhysicsFileName() }
    },
    onConfirm(result: Record<string, any>) {
      try {
        if (physicsStore.getCurrentProjectKey() !== project) throw new Error('项目已切换，请重新打开导出窗口。');
        const options = exportOptions(result, String(result.file_name ?? ''));
        validateExportOptions(options, needsRenderer);
        const document=physicsStore.getDocumentSnapshot();
        // Let the form close before presenting a native confirmation dialog.
        void getPackageIOHook().exportPhysicsArchive({
          options, document, confirm:async stats=>{await Promise.resolve();return confirmFragments(stats);}
        }).then(res => {
          if(res.cancelled||res.awaitingSave)return;
          if (!res.success) error(res.message || '导出失败。');
          else if(res.warnings)showWarnings(res.warnings);
        }).catch(error);
      } catch (e) {
        error(e);
        return false;
      }
    }
  }).show();
}
