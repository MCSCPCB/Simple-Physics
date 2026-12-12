import type { IPackageIOHook, PackageExportRequest } from '../hooks/package-io';
import { physicsStore } from '../state/store';
import { currentGeometry } from '../runtime/blockbench';
import { createPhysicsScene } from '../runtime/scene';
import { buildPhysicsFragments, exportFileName, zipPack } from './archive';
import { getPhysicsPreviewHook } from '../hooks/preview';

export class PackageRuntime implements IPackageIOHook {
  async exportPhysicsArchive(request: PackageExportRequest) {
    const project = Project;
    if (!project) throw new Error('请先打开模型。');
    const name = exportFileName(request.options.fileName);
    const liveDiagnostics=getPhysicsPreviewHook().getCurveChainDiagnostics?.()??[];
    physicsStore.resetPreview();
    const scene = createPhysicsScene(request.document, currentGeometry(), physicsStore.getBoneBindings());
    const { files, warnings, diagnostics } = buildPhysicsFragments(scene, request.options, liveDiagnostics);
    const content = await zipPack(files);
    if (!ModelProject.all.includes(project)) throw new Error('原项目已关闭，无法完成导出。');
    const outputLabel = `${name}.zip`;
    Blockbench.export({
      resource_id: 'simple_physics_package', type: '资源包代码片段', extensions: ['zip'],
      name, savetype: 'buffer', content
    }, () => Blockbench.showQuickMessage(`已导出：${outputLabel}`, 2800));
    return { success: true, outputLabel, warnings, diagnostics };
  }
}
