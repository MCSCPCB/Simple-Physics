import type { PhysicsProjectDocument } from '../types/physics';
import { clone, normalizeDocument } from '../state/document';

export interface ConfigSaveContext {
  /** Blockbench save_project 事件中的 model JSON 对象（如需顺带写入其中字段可直接使用） */
  bbmodel?: Record<string, any>;
  /** 当前项目保存路径（桌面端有值，网页端可能为空） */
  projectSavePath?: string;
  /** 当前完整物理配置快照 */
  document: PhysicsProjectDocument;
}

export interface ConfigLoadContext {
  /** Blockbench load_project 事件中的 model JSON 对象 */
  bbmodel?: Record<string, any>;
  /** 当前加载路径（桌面端有值，网页端可能为空） */
  projectPath?: string;
}

/**
 * 业务接入接口：随 .bbmodel 自动附带保存/读取物理配置文件，以及手动导入导出配置
 *
 * 保存 .bbmodel 时本插件会自动调用 onSaveWithBbmodel；
 * 打开 .bbmodel 时会自动调用 onLoadWithBbmodel。
 * 具体配置文件格式、文件名、存储位置完全留给你决定。
 */
export interface IConfigStorageHook {
  /** 保存 .bbmodel 时自动触发（用于附带写出你的物理配置文件） */
  onSaveWithBbmodel(ctx: ConfigSaveContext): void;

  /** 加载 .bbmodel 时自动触发；恢复结果绑定发起读取的项目。 */
  onLoadWithBbmodel(ctx: ConfigLoadContext): Partial<PhysicsProjectDocument> | null | void | Promise<Partial<PhysicsProjectDocument> | null | void>;

  /** 用户点击菜单“导出物理配置文件…”时触发 */
  onExportStandaloneConfig(document: PhysicsProjectDocument, suggestedName: string): Promise<{ success: boolean; message?: string }>;

  /** 用户点击菜单“导入物理配置文件…”时触发 */
  onImportStandaloneConfig(file: Filesystem.FileResult): Promise<{ success: boolean; message?: string; document?: Partial<PhysicsProjectDocument> }>;
}

export const defaultConfigStorageHook: IConfigStorageHook = {
  onSaveWithBbmodel(ctx) {
    if (ctx.bbmodel) ctx.bbmodel.simple_physics = clone(ctx.document);
  },

  onLoadWithBbmodel(ctx) {
    return ctx.bbmodel?.simple_physics ? normalizeDocument(ctx.bbmodel.simple_physics) : null;
  },

  async onExportStandaloneConfig(document, suggestedName) {
    const content = JSON.stringify(normalizeDocument(document), null, 2);
    // Blockbench owns the save dialog and the success callback.
    Blockbench.export({ type: '物理配置', extensions: ['json'], name: suggestedName.replace(/\.json$/, ''), content, savetype: 'text' },
      () => Blockbench.showQuickMessage(`已导出：${suggestedName}`));
    return { success: true };
  },

  async onImportStandaloneConfig(file) {
    const content = typeof file.content === 'string' ? file.content : await file.browser_file?.text();
    if (!content) throw new Error('配置文件为空或无法读取。');
    return {
      success: true,
      message: `已导入：${file.name}`,
      document: normalizeDocument(JSON.parse(content.replace(/^\uFEFF/, '')))
    };
  }
};

let activeConfigStorageHook: IConfigStorageHook = defaultConfigStorageHook;

export function getConfigStorageHook(): IConfigStorageHook {
  return activeConfigStorageHook;
}

export function setConfigStorageHook(hook: IConfigStorageHook): void {
  activeConfigStorageHook = hook;
}
