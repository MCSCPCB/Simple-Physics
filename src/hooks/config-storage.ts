import type { PhysicsProjectDocument } from '../types/physics';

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
  onSaveWithBbmodel(ctx: ConfigSaveContext): void | Promise<void>;

  /** 加载 .bbmodel 时自动触发（如果返回配置对象，前端空壳会自动还原到界面） */
  onLoadWithBbmodel(ctx: ConfigLoadContext): Partial<PhysicsProjectDocument> | null | void | Promise<Partial<PhysicsProjectDocument> | null | void>;

  /** 用户点击菜单“导出物理配置文件…”时触发 */
  onExportStandaloneConfig(document: PhysicsProjectDocument, suggestedName: string): Promise<{ success: boolean; message?: string }>;

  /** 用户点击菜单“导入物理配置文件…”时触发 */
  onImportStandaloneConfig(file: Filesystem.FileResult): Promise<{ success: boolean; message?: string; document?: Partial<PhysicsProjectDocument> }>;
}

export const defaultConfigStorageHook: IConfigStorageHook = {
  onSaveWithBbmodel(_ctx) {
    // TODO: 保存 .bbmodel 时附带保存物理配置文件（例如写入同目录伴生文件或自定义字段）
  },

  onLoadWithBbmodel(_ctx) {
    // TODO: 打开 .bbmodel 时自动读取附带配置文件并返回，留空时将保持默认配置
    return null;
  },

  async onExportStandaloneConfig(_document, suggestedName) {
    // TODO: 在此实现独立的物理配置文件导出逻辑
    return {
      success: true,
      message: `已导出：${suggestedName}`
    };
  },

  async onImportStandaloneConfig(file) {
    // TODO: 在此解析独立的物理配置文件并返回解析后的配置对象
    return {
      success: true,
      message: `已导入：${file.name}`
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
