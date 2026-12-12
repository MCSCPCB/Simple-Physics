import type { ExportPhysicsOptions, PhysicsProjectDocument } from '../types/physics';

export interface PackageExportRequest {
  options: ExportPhysicsOptions;
  document: PhysicsProjectDocument;
  confirm?: (stats:import('../io/archive').FragmentStats)=>Promise<boolean>;
  onSaved?: (warnings:string[])=>void;
}

export interface PackageExportResult {
  warnings?:string[];
  diagnostics?:import('../types/physics').CurveChainDiagnostics[];
  success: boolean;
  cancelled?: boolean;
  awaitingSave?: boolean;
  message?: string;
  outputLabel?: string;
}

/** Export JSON additions in a ZIP. Model loading belongs to Blockbench. */
export interface IPackageIOHook {
  exportPhysicsArchive(request: PackageExportRequest): Promise<PackageExportResult>;
}

export const defaultPackageIOHook: IPackageIOHook = {
  async exportPhysicsArchive() {
    throw new Error('资源包导出模块尚未初始化。');
  }
};

let activePackageIOHook: IPackageIOHook = defaultPackageIOHook;
export function getPackageIOHook(): IPackageIOHook { return activePackageIOHook; }
export function setPackageIOHook(hook: IPackageIOHook): void { activePackageIOHook = hook; }
