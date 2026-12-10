import { getConfigStorageHook } from '../hooks/config-storage';
import { physicsStore } from '../state/store';
import { normalizeDocument, remapDocument } from '../state/document';

export async function triggerExportStandaloneConfig(): Promise<void> {
  const baseName =
    typeof Project !== 'undefined' && Project && (Project.name || Project.model_identifier)
      ? (Project.name || Project.model_identifier).replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5]+/g, '_')
      : 'physics_config';
  const suggestedName = `${baseName}.bbphys.json`;

  try {
    const res = await getConfigStorageHook().onExportStandaloneConfig(
      physicsStore.getDocumentSnapshot(),
      suggestedName
    );
    if (res.success) {
      if (res.message) Blockbench.showQuickMessage(res.message, 2600);
    } else {
      Blockbench.showMessageBox({
        title: '错误',
        message: res.message || '导出失败。',
        icon: 'error'
      });
    }
  } catch (err) {
    Blockbench.showMessageBox({
      title: '错误',
      message: err instanceof Error ? err.message : String(err),
      icon: 'error'
    });
  }
}

export function triggerImportStandaloneConfig(): void {
  const projectKey = physicsStore.getCurrentProjectKey();
  const bindings = physicsStore.getBoneBindings();
  Blockbench.import(
    {
      resource_id: 'simple_physics_config',
      type: '物理配置',
      extensions: ['json', 'bbphys'],
      readtype: 'text',
      multiple: false,
      title: '导入物理配置'
    },
    (files: Filesystem.FileResult[]) => {
      const file = files?.[0];
      if (!file) return;
      void getConfigStorageHook()
        .onImportStandaloneConfig(file)
        .then(res => {
          if (!res.success) {
            Blockbench.showMessageBox({
              title: '错误',
              message: res.message || '导入失败。',
              icon: 'error'
            });
            return;
          }
          if (res.document) {
            if (!physicsStore.hasProject(projectKey)) throw new Error('原项目已关闭，无法完成导入。');
            if (physicsStore.getCurrentProjectKey() !== projectKey) throw new Error('当前项目已切换，请切回原项目后重新导入。');
            physicsStore.restoreDocument(remapDocument(normalizeDocument(res.document), bindings), projectKey, true);
          }
          Blockbench.showQuickMessage(res.message || `已导入：${file.name}`, 2600);
        })
        .catch(err => {
          Blockbench.showMessageBox({
            title: '错误',
            message: err instanceof Error ? err.message : String(err),
            icon: 'error'
          });
        });
    }
  );
}
