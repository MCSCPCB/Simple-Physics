import type { IPackageIOHook, PackageExportRequest } from '../hooks/package-io';
import { physicsStore } from '../state/store';
import { currentBedrockModel } from '../runtime/blockbench';
import { createPhysicsScene } from '../runtime/scene';
import { buildPhysicsFragments, exportFileName, zipPack } from './archive';
import { getPhysicsPreviewHook } from '../hooks/preview';

export class PackageRuntime implements IPackageIOHook {
  async exportPhysicsArchive(request: PackageExportRequest) {
    const project = Project;
    if (!project) throw new Error('请先打开模型。');
    const name = exportFileName(request.options.fileName);
    const liveDiagnostics=getPhysicsPreviewHook().getCurveChainDiagnostics?.()??[];
    const {geometry,formatVersion}=currentBedrockModel();
    const scene = createPhysicsScene(request.document, geometry, physicsStore.getBoneBindings());
    const { files, warnings, diagnostics, stats } = buildPhysicsFragments(scene, request.options, liveDiagnostics,formatVersion);
    const checkProject=()=>{
      if (!ModelProject.all.includes(project)) throw new Error('原项目已关闭，无法完成导出。');
      if (Project!==project) throw new Error('项目已切换，请重新导出。');
    };
    if(request.confirm){
      if(!await request.confirm(stats))return {success:false,cancelled:true};
      checkProject();
    }
    const content = await zipPack(files);
    checkProject();
    const outputLabel = `${name}.zip`;
    Blockbench.export({
      resource_id: 'simple_physics_package', type: '物理资源包', extensions: ['zip'],
      name, savetype: 'buffer', content
    }, () => {
      Blockbench.showQuickMessage(`已导出：${outputLabel}`, 2800);
      request.onSaved?.(warnings);
    });
    // The native save picker need not invoke its callback on cancellation.
    return { success: true, awaitingSave:true, outputLabel, warnings, diagnostics };
  }
}
