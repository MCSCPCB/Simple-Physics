import type {
  ExportPhysicsOptions,
  LoadedPackageContext,
  PackageSourceKind,
  PhysicsProjectDocument
} from '../types/physics';

/**
 * 整包导入请求（兼容桌面端本地路径与网页端浏览器 File / FileList）
 */
export interface PackageImportRequest {
  sourceKind: PackageSourceKind;
  displayName: string;
  /** 桌面端可用（选文件夹或本地压缩包路径） */
  sourcePath?: string;
  /** 网页端或 Blockbench.import 传入的原始文件列表 */
  files?: Array<Filesystem.FileResult | File>;
}

export interface PackageImportResult {
  success: boolean;
  cancelled?: boolean;
  sessionId?: string;
  projectUuid?: string;
  /** 展示给用户的状态提示 */
  message?: string;
  /** 识别到的实体标识符（可选，展示在整包状态栏） */
  entityIdentifier?: string;
  /** 统计文件数量（可选） */
  fileCount?: number;
  /** 若包内已有附带物理配置，可在此直接返回以自动还原到面板 */
  restoredDocument?: Partial<PhysicsProjectDocument>;
}

export interface PackageExportRequest {
  options: ExportPhysicsOptions;
  /** 当前加载的整包上下文（active=true 表示整包植入，false 表示最小可运行导出） */
  packageContext: LoadedPackageContext;
  /** 当前物理配置快照 */
  document: PhysicsProjectDocument;
}

export interface PackageExportResult {
  success: boolean;
  message?: string;
  /** 最终保存的文件名或路径（用于成功提示展示） */
  outputLabel?: string;
}

/**
 * 业务接入接口：整包导入（文件夹 / zip / mcpack / mcaddon）与物理包导出（mcpack / zip）
 *
 * 由 io/package-runtime.ts 实现。文件内容由运行模块持有，UI 只保存会话标识。
 */
export interface IPackageIOHook {
  /**
   * 整包导入钩子
   * 当用户选择文件夹、.zip、.mcpack 或 .mcaddon 后调用
   */
  importPackage(request: PackageImportRequest): Promise<PackageImportResult>;

  /**
   * 卸载/清除当前关联的资源包时调用
   */
  clearLoadedPackage?(context: LoadedPackageContext): void;

  /**
   * 导出物理包钩子（固定产出 .mcpack 或 .zip）
   * - request.options.mode === 'inject_package'：整包植入模式
   * - request.options.mode === 'minimal_standalone'：无整包时的最小可运行包模式
   */
  exportPhysicsArchive(request: PackageExportRequest): Promise<PackageExportResult>;
}

export const defaultPackageIOHook: IPackageIOHook = {
  async importPackage() {
    throw new Error('资源包模块尚未初始化。');
  },

  clearLoadedPackage(_context) {
  },

  async exportPhysicsArchive() {
    throw new Error('资源包模块尚未初始化。');
  }
};

let activePackageIOHook: IPackageIOHook = defaultPackageIOHook;

export function getPackageIOHook(): IPackageIOHook {
  return activePackageIOHook;
}

export function setPackageIOHook(hook: IPackageIOHook): void {
  activePackageIOHook = hook;
}
