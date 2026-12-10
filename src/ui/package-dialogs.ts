import { getPackageIOHook } from '../hooks/package-io';
import { physicsStore } from '../state/store';
import type { ExportArchiveFormat, PackageSourceKind } from '../types/physics';
import { defineVueComponent } from './vue-component';

function pickFolderCrossPlatform(): Promise<{
  displayName: string;
  sourcePath?: string;
  files?: File[];
} | null> {
  if (!Blockbench.isWeb && typeof Blockbench.pickDirectory === 'function') {
    const picked = Blockbench.pickDirectory({
      title: '选择文件夹',
      resource_id: 'simple_physics_package'
    });
    if (!picked) return Promise.resolve(null);
    const parts = picked.replace(/[\\/]+$/, '').split(/[\\/]/);
    return Promise.resolve({
      displayName: parts[parts.length - 1] || picked,
      sourcePath: picked
    });
  }

  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.setAttribute('webkitdirectory', '');
    input.setAttribute('directory', '');
    input.style.display = 'none';
    let settled = false;

    const cleanup = () => {
      if (input.parentNode) input.parentNode.removeChild(input);
    };

    input.onchange = () => {
      settled = true;
      const files = Array.from(input.files ?? []);
      cleanup();
      if (files.length === 0) {
        resolve(null);
        return;
      }
      const firstRel = (files[0] as File & { webkitRelativePath?: string }).webkitRelativePath ?? '';
      const folderName = firstRel.split('/')[0] || '资源包文件夹';
      resolve({ displayName: folderName, files });
    };

    input.addEventListener('cancel', () => {
      if (!settled) {
        settled = true;
        cleanup();
        resolve(null);
      }
    });

    document.body.appendChild(input);
    input.click();
  });
}

function pickArchiveCrossPlatform(
  extensions: string[],
  typeLabel: string
): Promise<Filesystem.FileResult | null> {
  // The desktop picker is synchronous when readtype is none. Its callback is
  // not invoked on cancellation (Blockbench file_system.ts).
  if (!Blockbench.isWeb) {
    let picked: Filesystem.FileResult | null = null;
    Blockbench.import({ resource_id: 'simple_physics_package', type: typeLabel, extensions,
      readtype: 'none', multiple: false, title: `导入${typeLabel}` }, (files: Filesystem.FileResult[]) => { picked = files?.[0] ?? null; });
    return Promise.resolve(picked);
  }
  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = extensions.map(ext => '.' + ext).join(',');
    input.style.display = 'none';
    const finish = (file?: File) => { input.remove(); resolve(file ? { name: file.name, path: '', browser_file: file } : null); };
    input.addEventListener('change', () => finish(input.files?.[0]), { once: true });
    input.addEventListener('cancel', () => finish(), { once: true });
    document.body.appendChild(input); input.click();
  });
}

const IMPORT_DIALOG_TEMPLATE = /* html */ `
<div class="sp_dialog_wrap">
  <p style="margin:0 0 8px;color:var(--color-subtle_text);">
    选择要导入的资源包或附加包
  </p>

  <div class="sp_import_grid">
    <div class="sp_import_option" @click="importByKind('folder')">
      <i class="material-icons">folder_open</i>
      <div>
        <div class="sp_import_option_title">文件夹</div>
        <div class="sp_import_option_desc">从本地文件夹导入</div>
      </div>
    </div>

    <div class="sp_import_option" @click="importByKind('mcpack')">
      <i class="material-icons">inventory_2</i>
      <div>
        <div class="sp_import_option_title">.mcpack</div>
        <div class="sp_import_option_desc">Bedrock 版资源包</div>
      </div>
    </div>

    <div class="sp_import_option" @click="importByKind('mcaddon')">
      <i class="material-icons">extension</i>
      <div>
        <div class="sp_import_option_title">.mcaddon</div>
        <div class="sp_import_option_desc">Bedrock 版附加包</div>
      </div>
    </div>

    <div class="sp_import_option" @click="importByKind('zip')">
      <i class="material-icons">archive</i>
      <div>
        <div class="sp_import_option_title">.zip</div>
        <div class="sp_import_option_desc">ZIP 压缩包</div>
      </div>
    </div>
  </div>

  <div class="dialog_bar" v-if="ui.packageContext.active" style="margin-top:12px;display:flex;align-items:center;justify-content:space-between;">
    <span style="color:var(--color-subtle_text);">
      当前资源包：<strong style="color:var(--color-light);">{{ ui.packageContext.displayName }}</strong>
    </span>
    <button @click="clearCurrent">卸载</button>
  </div>
</div>
`;

export function openPackageImportDialog(): void {
  let dialog: Dialog | null = null;

  const component = defineVueComponent({
    name: 'simple-physics-import-dialog',
    template: IMPORT_DIALOG_TEMPLATE,
    data() {
      return {
        ui: physicsStore.state,
        busy: false
      };
    },
    methods: {
      async importByKind(kind: PackageSourceKind) {
        if (this.busy) return;
        this.busy = true;
        try {
          let displayName = '';
          let sourcePath = '';
          let files: Array<Filesystem.FileResult | File> | undefined;

          if (kind === 'folder') {
            const folderRes = await pickFolderCrossPlatform();
            if (!folderRes) return;
            displayName = folderRes.displayName;
            sourcePath = folderRes.sourcePath ?? '';
            files = folderRes.files;
          } else {
            const labelMap: Record<Exclude<PackageSourceKind, 'folder'>, string> = {
              mcpack: 'Bedrock 版资源包（.mcpack）',
              mcaddon: 'Bedrock 版附加包（.mcaddon）',
              zip: 'ZIP 压缩包（.zip）'
            };
            const picked = await pickArchiveCrossPlatform([kind], labelMap[kind]);
            if (!picked) return;
            displayName = picked.name;
            sourcePath = picked.path || '';
            files = [picked];
          }

          const result = await getPackageIOHook().importPackage({
            sourceKind: kind,
            displayName,
            sourcePath: sourcePath || undefined,
            files
          });

          if (!result.success) {
            if (result.cancelled) return;
            Blockbench.showMessageBox({
              title: '错误',
              message: result.message || '导入失败。',
              icon: 'error'
            });
            return;
          }

          physicsStore.setPackageContext({
            sessionId: result.sessionId,
            active: true,
            sourceKind: kind,
            displayName,
            sourcePath,
            fileCount: result.fileCount ?? (files?.length ?? 0),
            entityIdentifier: result.entityIdentifier ?? '',
            loadedAt: Date.now()
          });

          if (result.restoredDocument) {
            physicsStore.restoreDocument(result.restoredDocument, result.projectUuid);
          }

          Blockbench.showQuickMessage(result.message || `已导入：${displayName}`, 2600);
          dialog?.close();
        } catch (err) {
          Blockbench.showMessageBox({
            title: '错误',
            message: err instanceof Error ? err.message : String(err),
            icon: 'error'
          });
        } finally {
          this.busy = false;
        }
      },
      clearCurrent() {
        const prev = { ...physicsStore.state.packageContext };
        getPackageIOHook().clearLoadedPackage?.(prev);
        physicsStore.clearPackageContext();
        Blockbench.showQuickMessage('已卸载资源包');
      }
    }
  });

  dialog = new Dialog({
    id: 'simple_physics_import_dialog',
    title: '导入资源包',
    icon: 'folder_zip',
    width: 500,
    singleButton: true,
    buttons: ['关闭'],
    component
  });

  dialog.show();
}

/**
 * 导出弹窗：完全使用 Blockbench 原生 Dialog.form，和原生导出设置弹窗视觉 100% 统一
 */
export function openPhysicsExportDialog(): void {
  const isInject = physicsStore.state.packageContext.active;
  const stats = physicsStore.getStats();
  const defaultBaseName =
    typeof Project !== 'undefined' && Project && (Project.name || Project.model_identifier)
      ? (Project.name || Project.model_identifier).replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5]+/g, '_')
      : 'simple_physics';

  const modeSummary = isInject
    ? `目标资源包：${physicsStore.state.packageContext.displayName}`
    : '目标资源包：新建独立资源包';

  const statsSummary = `刚体 ${stats.rigidBodies}、布料 ${stats.cloths}、软体 ${stats.softBodies}、碰撞 ${stats.collisions}、力场 ${stats.forceFields}、约束 ${stats.constraints}、钉固 ${stats.pinZones}`;

  const dialog = new Dialog({
    id: 'simple_physics_export_dialog',
    title: '导出物理包',
    icon: 'archive',
    width: 480,
    confirmIndex: 0,
    cancelIndex: 1,
    buttons: ['导出', '取消'],
    form: {
      mode_info: {
        type: 'info',
        text: `**${modeSummary}**

${statsSummary}`
      },
      format: {
        label: '格式',
        type: 'select',
        value: 'mcpack',
        options: {
          mcpack: '.mcpack',
          zip: '.zip'
        }
      },
      target_kind: {
        type: 'select', label: '目标类型', value: 'entity',
        options: { entity: '实体', attachable: '附着物' },
        condition: () => !isInject
      },
      target_identifier: {
        type: 'text', label: '模型标识符', value: '',
        placeholder: 'minecraft:armor_stand', condition: () => !isInject
      },
      file_name: {
        label: '文件名',
        type: 'text',
        value: `${defaultBaseName}_physics`
      },
      include_config: {
        label: '包含物理配置',
        type: 'checkbox',
        value: true
      },
      overwrite_existing: {
        label: '覆盖已有物理配置',
        type: 'checkbox',
        value: true,
        condition: () => isInject
      }
    },
    onConfirm(result: Record<string, any>) {
      const format = (result.format === 'zip' ? 'zip' : 'mcpack') as ExportArchiveFormat;
      const cleanName = String(result.file_name || '').trim() || 'simple_physics';

      void getPackageIOHook()
        .exportPhysicsArchive({
          options: {
            targetIdentifier: String(result.target_identifier ?? ''),
            targetKind: result.target_kind === 'attachable' ? 'attachable' : 'entity',
            format,
            fileName: cleanName,
            mode: isInject ? 'inject_package' : 'minimal_standalone',
            includePhysicsConfig: Boolean(result.include_config),
            overwriteExisting: Boolean(result.overwrite_existing)
          },
          packageContext: { ...physicsStore.state.packageContext },
          document: physicsStore.getDocumentSnapshot()
        })
        .then(res => {
          if (res.success) {
            if (res.message) Blockbench.showQuickMessage(res.message, 2800);
          } else {
            Blockbench.showMessageBox({
              title: '错误',
              message: res.message || '导出失败。',
              icon: 'error'
            });
          }
        })
        .catch(err => {
          Blockbench.showMessageBox({
            title: '错误',
            message: err instanceof Error ? err.message : String(err),
            icon: 'error'
          });
        });
    }
  });

  dialog.show();
}
