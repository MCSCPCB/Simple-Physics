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

/** 物理配置随 .bbmodel 项目保存和加载。 */
export interface IConfigStorageHook {
  onSaveWithBbmodel(ctx: ConfigSaveContext): void;

  /** 加载 .bbmodel 时自动触发；恢复结果绑定发起读取的项目。 */
  onLoadWithBbmodel(ctx: ConfigLoadContext): Partial<PhysicsProjectDocument> | null | void | Promise<Partial<PhysicsProjectDocument> | null | void>;
}

export const defaultConfigStorageHook: IConfigStorageHook = {
  onSaveWithBbmodel(ctx) {
    if (ctx.bbmodel) ctx.bbmodel.simple_physics = clone(ctx.document);
  },

  onLoadWithBbmodel(ctx) {
    return ctx.bbmodel?.simple_physics ? normalizeDocument(ctx.bbmodel.simple_physics) : null;
  }
};

let activeConfigStorageHook: IConfigStorageHook = defaultConfigStorageHook;

export function getConfigStorageHook(): IConfigStorageHook {
  return activeConfigStorageHook;
}

export function setConfigStorageHook(hook: IConfigStorageHook): void {
  activeConfigStorageHook = hook;
}
