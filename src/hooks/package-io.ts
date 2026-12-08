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
 * 当前为空壳占位：所有导入/导出弹窗、来源选择、格式切换与用户反馈均已完成，
 * 你后续只需要在此填入真正的读写、植入与打包代码。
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
  async importPackage(request) {
    // TODO: 在此解析文件夹 / zip / mcpack / mcaddon 并加载对应实体到 Blockbench
    return {
      success: true,
      message: `已导入：${request.displayName}`,
      entityIdentifier: typeof Project !== 'undefined' && Project ? Project.model_identifier || 'custom:entity' : 'custom:entity',
      fileCount: request.files?.length ?? 0
    };
  },

  clearLoadedPackage(_context) {
    // TODO: 在此清理整包导入缓存
  },

  async exportPhysicsArchive(request) {
    // TODO: 在此生成并导出 .mcpack / .zip（内部包含哪些文件完全由你的业务实现决定）
    const ext = request.options.format;
    const outputLabel = `${request.options.fileName}.${ext}`;
    return {
      success: true,
      outputLabel,
      message: `已导出：${outputLabel}`
    };
  }
};

let activePackageIOHook: IPackageIOHook = defaultPackageIOHook;

export function getPackageIOHook(): IPackageIOHook {
  return activePackageIOHook;
}

export function setPackageIOHook(hook: IPackageIOHook): void {
  activePackageIOHook = hook;
}
