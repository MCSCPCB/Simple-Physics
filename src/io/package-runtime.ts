import type { IPackageIOHook, PackageImportRequest } from '../hooks/package-io';
import { physicsStore } from '../state/store';
import { clone, normalizeDocument, remapDocument } from '../state/document';
import { currentGeometry } from '../runtime/blockbench';
import { createPhysicsScene } from '../runtime/scene';
import { indexResources, relatedAnimations } from '../runtime/ragdoll/resources.js';
import {
  buildPack, indexPack, MAX_BYTES, readJson, resourcePacks, safePath, stableId,
  targetKey, unzip, zipPack, type PackFiles, type PackIndex, type PackTarget
} from './archive';

function choose<T>(title: string, rows: T[], label: (row: T) => string): Promise<T | null> {
  if (rows.length === 1) return Promise.resolve(rows[0]);
  return new Promise(resolve => {
    let done = false;
    const finish = (value: T | null) => { if (!done) { done = true; resolve(value); } };
    new Dialog({ id: 'simple_physics_choose_target', title, buttons: ['导入', '取消'],
      form: { target: { type: 'select', label: '目标', value: '0',
        options: Object.fromEntries(rows.map((row, i) => [String(i), label(row)])) } },
      onConfirm: result => finish(rows[Number(result.target)] ?? null), onCancel: () => finish(null)
    }).show();
  });
}

async function readFiles(request: PackageImportRequest): Promise<PackFiles> {
  if (request.sourceKind !== 'folder') {
    const file = request.files?.[0];
    let bytes: ArrayBuffer | Uint8Array | undefined;
    if (file instanceof File) bytes = await file.arrayBuffer();
    else if (file?.browser_file) bytes = await file.browser_file.arrayBuffer();
    else if (file?.content instanceof ArrayBuffer) bytes = file.content;
    else if (file?.content && ArrayBuffer.isView(file.content)) bytes = file.content as unknown as Uint8Array;
    else if (request.sourcePath && !Blockbench.isWeb) bytes = await (globalThis as any).require('fs').promises.readFile(request.sourcePath);
    if (!bytes) throw new Error('无法读取资源包文件。');
    return unzip(bytes);
  }
  const files: PackFiles = new Map();
  let total = 0;
  const add = (path: string, bytes: Uint8Array) => {
    total += bytes.byteLength;
    if (total > MAX_BYTES || files.size >= 20000) throw new Error('资源包超过 256 MiB 或 20000 个文件。');
    files.set(safePath(path), bytes);
  };
  if (request.sourcePath && !Blockbench.isWeb) {
    const fs = (globalThis as any).require('fs').promises;
    const walk = async (relative: string): Promise<void> => {
      for (const entry of await fs.readdir(`${request.sourcePath}/${relative}`, { withFileTypes: true })) {
        const path = relative ? `${relative}/${entry.name}` : entry.name;
        if (entry.isDirectory()) await walk(path);
        else if (entry.isFile()) {
          const stat = await fs.stat(`${request.sourcePath}/${path}`);
          if (total + stat.size > MAX_BYTES) throw new Error('资源包超过 256 MiB。');
          add(path, await fs.readFile(`${request.sourcePath}/${path}`));
        }
      }
    };
    await walk('');
  } else {
    for (const entry of request.files ?? []) {
      const file = entry instanceof File ? entry : entry.browser_file;
      if (!file) continue;
      const relative = file.webkitRelativePath || file.name;
      const path = file.webkitRelativePath ? relative.split('/').slice(1).join('/') : relative;
      if (total + file.size > MAX_BYTES) throw new Error('资源包超过 256 MiB。');
      add(path, new Uint8Array(await file.arrayBuffer()));
    }
  }
  return files;
}

const dataUrl = (bytes: Uint8Array) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = () => reject(new Error('纹理读取失败。'));
  reader.readAsDataURL(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
});

export class PackageRuntime implements IPackageIOHook {
  private sessions = new Map<string, { pack: PackIndex; target: PackTarget; projectUuid: string }>();

  async importPackage(request: PackageImportRequest) {
    const initialProject = typeof Project !== 'undefined' ? Project?.uuid : undefined;
    const all = await readFiles(request);
    const selected = await choose('选择资源包', resourcePacks(all), row => row.name);
    if (!selected) return { success: false, cancelled: true };
    const pack = indexPack(selected.files);
    const target = await choose('选择目标', pack.targets, row => `${row.kind === 'entity' ? '实体' : '附着物'}：${row.identifier}（${row.alias}）`);
    if (!target) return { success: false, cancelled: true };
    if ((typeof Project !== 'undefined' ? Project?.uuid : undefined) !== initialProject) throw new Error('当前项目已切换，请重新导入。');
    const description = target.value[targetKey(target.kind)].description;
    if (new Set(Object.values(description.geometry ?? {})).size > 1) throw new Error('暂不支持包含多个模型的目标，请选择单模型目标。');
    if (new Set(Object.values(description.textures ?? {})).size > 1) throw new Error('暂不支持包含多张纹理的目标，请选择单纹理目标。');
    const textureName = Object.values(description.textures ?? {}).map(String).find(path => pack.files.has(path + '.png'));
    // Finish asynchronous resource reads before creating/mutating a project.
    const textureURL = textureName ? await dataUrl(pack.files.get(textureName + '.png')!) : null;
    const metadataPath = `simple_physics/${stableId(`${target.kind}:${target.identifier}`)}.json`;
    const metadata = pack.files.has(metadataPath) ? readJson(pack.files.get(metadataPath)!, metadataPath) : null;
    const saved = metadata?.document;
    const restored = saved ? normalizeDocument(saved) : null;
    const resources = indexResources(pack.files);
    const animations = relatedAnimations(resources, metadata?.sourceDefinition?.[targetKey(target.kind)]?.description ?? description);
    if ((typeof Project !== 'undefined' ? Project?.uuid : undefined) !== initialProject) throw new Error('当前项目已切换，请重新导入。');
    if (!Codecs.bedrock.parse) throw new Error('Bedrock 版模型解析器不可用。');
    if (!newProject(Formats.bedrock)) return { success: false, cancelled: true };
    Project.name = target.identifier.replace(':', '_');
    Codecs.bedrock.parse({ format_version: '1.12.0', 'minecraft:geometry': [clone(metadata?.sourceGeometry ?? target.geometry)] }, '');
    physicsStore.syncFromBlockbenchProject();
    if (Object.keys(animations).length) Animator.loadFile({ path: '', json: { format_version: '1.8.0', animations } } as any);
    if (textureURL) {
      const texture = new Texture({ name: textureName!.split('/').pop() + '.png', keep_size: true }).fromDataURL(textureURL).add(false);
      texture.uv_width = Project.texture_width; texture.uv_height = Project.texture_height;
      for (const cube of Cube.all) cube.applyTexture(texture, true);
    }
    const projectUuid = Project.uuid, sessionId = guid();
    this.sessions.set(sessionId, { pack, target, projectUuid });
    const document = restored ? remapDocument(restored, physicsStore.getBoneBindings()) : undefined;
    Project.saved = false;
    Canvas.updateAll();
    return { success: true, sessionId, projectUuid, entityIdentifier: target.identifier,
      fileCount: pack.files.size, restoredDocument: document, message: `已导入${target.kind === 'entity' ? '实体' : '附着物'}：${target.identifier}` };
  }
  clearLoadedPackage(context: { sessionId?: string }): void {
    if (context.sessionId) this.sessions.delete(context.sessionId);
  }
  releaseProject(key: string): void {
    for (const [id, session] of this.sessions) if (session.projectUuid === key) this.sessions.delete(id);
  }
  async exportPhysicsArchive(request: Parameters<IPackageIOHook['exportPhysicsArchive']>[0]) {
    const projectUuid = Project.uuid;
    physicsStore.resetPreview();
    const inject = request.options.mode === 'inject_package';
    const session = request.packageContext.sessionId ? this.sessions.get(request.packageContext.sessionId) : undefined;
    if (inject && (!session || session.projectUuid !== projectUuid)) throw new Error('资源包会话已失效，请重新导入资源包。');
    const geometry = currentGeometry();
    let target: PackTarget;
    if (inject) target = session!.target;
    else {
      const identifier = request.options.targetIdentifier?.trim() ?? '';
      if (!/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(identifier)) throw new Error('请输入有效的模型标识符，例如 minecraft:armor_stand。');
      const kind = request.options.targetKind ?? 'entity';
      target = { path: `${kind === 'entity' ? 'entity' : 'attachables'}/simple_physics_${stableId(identifier)}.json`, kind,
        identifier, alias: 'default', geometry, value: { format_version: '1.20.60', [targetKey(kind)]: { description: {
          identifier, geometry: { default: geometry.description.identifier }, textures: {}, materials: {}
        } } } };
    }
    const client = target.value[targetKey(target.kind)].description;
    const scene = createPhysicsScene(request.document, geometry, physicsStore.getBoneBindings(), client);
    let texture: Uint8Array | undefined;
    if (!inject) {
      if (Texture.all.length !== 1) throw new Error('导出独立资源包需要且仅需一张模型纹理。');
      const content = Texture.all[0].getBase64();
      const binary = atob(content.replace(/^data:[^,]+,/, ''));
      texture = Uint8Array.from(binary, c => c.charCodeAt(0));
    }
    const result = buildPack({ scene, target, files: session?.pack.files, texture, options: request.options, uuid: guid });
    const archive = await zipPack(result.files);
    if (!ModelProject.all.some(p => p.uuid === projectUuid)) throw new Error('原项目已关闭，无法完成导出。');
    const outputLabel = `${request.options.fileName}.${request.options.format}`;
    Blockbench.export({ resource_id: 'simple_physics_package', type: 'Bedrock 版资源包', extensions: [request.options.format],
      name: request.options.fileName, savetype: 'buffer', content: archive },
      () => Blockbench.showQuickMessage(`已导出：${outputLabel}`, 2800));
    return { success: true, outputLabel };
  }
  dispose(): void { this.sessions.clear(); }
}
