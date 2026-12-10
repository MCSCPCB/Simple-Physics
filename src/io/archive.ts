import JSZip from 'jszip';
import { clone } from '../state/document';
import { parseJson } from '../runtime/ragdoll/resources.js';
import type { Geometry } from '../runtime/rigid';
import { compilePhysicsScene, isDeformable, type PhysicsScene } from '../runtime/scene';
import type { ExportPhysicsOptions } from '../types/physics';

export type PackFiles = Map<string, Uint8Array>;
export interface PackTarget {
  path: string; kind: 'entity' | 'attachable'; identifier: string;
  value: any; alias: string; geometry: Geometry;
}
export interface PackIndex { files: PackFiles; targets: PackTarget[] }
const encoder = new TextEncoder(), decoder = new TextDecoder();
export const MAX_BYTES = 256 * 1024 * 1024;
const MAX_FILES = 20000;
export const jsonBytes = (value: unknown) => encoder.encode(JSON.stringify(value, null, 2));
export const readJson = (bytes: Uint8Array, label: string): any => parseJson(decoder.decode(bytes), label);
export const targetKey = (kind: string) => kind === 'attachable' ? 'minecraft:attachable' : 'minecraft:client_entity';
export function safePath(path: string): string {
  if (!path || path.includes('\\') || path.startsWith('/') || path.includes(':') || path.split('/').some(s => !s || s === '..' || s === '.')) {
    throw new Error(`资源包路径无效：${path}`);
  }
  return path;
}
export function stableId(identifier: string): string {
  let hash = 2166136261;
  for (const c of identifier) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
  return `${identifier.replace(/[^a-z0-9_]/gi, '_').toLowerCase()}_${(hash >>> 0).toString(36)}`;
}

export async function unzip(data: ArrayBuffer | Uint8Array, depth = 0): Promise<PackFiles> {
  if (depth > 1) throw new Error('附加包嵌套过深。');
  const zip = await JSZip.loadAsync(data);
  const entries = Object.values(zip.files).filter(f => !f.dir);
  if (entries.length > MAX_FILES) throw new Error('资源包文件过多。');
  let total = 0;
  const files: PackFiles = new Map();
  for (const entry of entries) {
    safePath((entry as any).unsafeOriginalName ?? entry.name);
    const declaredSize = (entry as any)._data?.uncompressedSize ?? 0;
    if (total + declaredSize > MAX_BYTES) throw new Error('资源包解压后超过 256 MiB。');
    const bytes = await entry.async('uint8array');
    total += bytes.byteLength;
    if (total > MAX_BYTES) throw new Error('资源包解压后超过 256 MiB。');
    if (/\.mcpack$/i.test(entry.name)) {
      const nested = await unzip(bytes, depth + 1);
      for (const [path, content] of nested) {
        total += content.byteLength;
        if (total > MAX_BYTES) throw new Error('附加包解压后超过 256 MiB。');
        files.set(`${entry.name.replace(/\.mcpack$/i, '')}/${path}`, content);
      }
    } else files.set(safePath(entry.name), bytes);
  }
  return files;
}

export function resourcePacks(files: PackFiles): Array<{ name: string; files: PackFiles }> {
  const candidates: Array<{ name: string; files: PackFiles }> = [];
  for (const [path, bytes] of files) {
    if (!/(^|\/)manifest\.json$/i.test(path)) continue;
    const manifest = readJson(bytes, path);
    if (!manifest.modules?.some((m: any) => m.type === 'resources')) continue;
    const prefix = path.slice(0, -'manifest.json'.length);
    candidates.push({ name: manifest.header?.name ?? prefix ?? '资源包',
      files: new Map([...files].filter(([p]) => p.startsWith(prefix)).map(([p, b]) => [p.slice(prefix.length), b])) });
  }
  if (!candidates.length) throw new Error('未找到有效的资源包清单（manifest.json）。');
  return candidates;
}

export function indexPack(files: PackFiles): PackIndex {
  const geometries = new Map<string, Geometry>(), definitions: Array<{ path: string; value: any; kind: 'entity' | 'attachable' }> = [];
  for (const [path, bytes] of files) {
    if (!/^(models|entity|attachables)\/.*\.json$/i.test(path)) continue;
    const value = readJson(bytes, path);
    for (const g of value['minecraft:geometry'] ?? []) {
      if (geometries.has(g.description.identifier)) throw new Error(`模型标识符重复：${g.description.identifier}`);
      geometries.set(g.description.identifier, g);
    }
    if (value['minecraft:client_entity']) definitions.push({ path, value, kind: 'entity' });
    if (value['minecraft:attachable']) definitions.push({ path, value, kind: 'attachable' });
  }
  const targets: PackTarget[] = [];
  for (const d of definitions) {
    const description = d.value[targetKey(d.kind)].description;
    for (const [alias, id] of Object.entries(description.geometry ?? {})) {
      const geometry = geometries.get(String(id));
      if (geometry) targets.push({ ...d, identifier: description.identifier, alias, geometry });
    }
  }
  if (!targets.length) throw new Error('未找到可用的 Bedrock 版实体或附着物模型。');
  return { files, targets };
}

function atLeast(value: string | undefined, minimum: number[]): string {
  const parts = String(value ?? '0').split('.').map(Number);
  for (let i = 0; i < minimum.length; i++) {
    if ((parts[i] ?? 0) > minimum[i]) return String(value);
    if ((parts[i] ?? 0) < minimum[i]) return minimum.join('.');
  }
  return String(value);
}

export interface BuildPackInput {
  scene: PhysicsScene; options: ExportPhysicsOptions; target: PackTarget;
  files?: PackFiles; texture?: Uint8Array; uuid: () => string;
}
/** Pure operation: the input pack and original definition are never mutated. */
export function buildPack({ scene, options, target, files, texture, uuid }: BuildPackInput) {
  const out: PackFiles = new Map(files ?? []);
  const id = stableId(`${target.kind}:${target.identifier}`), metadataPath = `simple_physics/${id}.json`;
  const metadata = out.has(metadataPath) ? readJson(out.get(metadataPath)!, metadataPath) : null;
  if (metadata && (metadata.generator !== 'simple_physics' || metadata.target !== target.identifier)) throw new Error(`文件名冲突：${metadataPath}`);
  if (metadata && !options.overwriteExisting) throw new Error('目标已包含物理配置，请勾选“覆盖已有物理配置”。');
  const original = clone(metadata?.sourceDefinition ?? target.value);
  const key = targetKey(target.kind), description = original[key]?.description;
  if (!description || description.identifier !== target.identifier) throw new Error('资源包目标定义与当前选择不一致。');
  if (new Set(Object.values(description.geometry ?? {})).size > 1) throw new Error('当前目标包含多个模型变体；多变体物理尚未接入，不能只为其中一个生成运行代码。');
  if (description.scripts?.scale !== undefined && String(description.scripts.scale) !== '1') {
    throw new Error('当前目标使用自定义 scripts.scale；带动态比例的预览/导出一致性尚未验证。');
  }
  const geometry = clone(scene.geometry);
  geometry.description.identifier = `geometry.simple_physics.${id}`;
  const geometryPath = `models/entity/simple_physics_${id}.geo.json`;
  const animationPath = `animations/simple_physics_${id}.animation.json`;
  const texturePath = `textures/entity/simple_physics_${id}.png`;
  const renderPath = `render_controllers/simple_physics_${id}.render_controllers.json`;
  const allowedGenerated=new Set([geometryPath,animationPath,metadataPath,texturePath,renderPath]);
  if(metadata&&(!Array.isArray(metadata.generatedFiles)||metadata.generatedFiles.some((path:unknown)=>typeof path!=='string'||!allowedGenerated.has(path)))) {
    throw new Error('生成记录包含非本目标所有的文件，不能覆盖或清理。');
  }
  const deformable=isDeformable(scene);
  const owned = [geometryPath, animationPath, metadataPath, ...(!files ? [texturePath] : []),...(!files||deformable?[renderPath]:[])];
  for (const path of owned) if (out.has(path) && !(metadata?.generatedFiles ?? []).includes(path)) throw new Error(`导出文件与原包冲突：${path}`);
  const reserved = new Set<string>();
  for (const [path, bytes] of out) if (/\.json$/i.test(path) && !metadata?.generatedFiles?.includes(path) && path !== target.path) {
    for (const [name] of decoder.decode(bytes).matchAll(/\b(?:v|variable)\.\w+/gi)) reserved.add(name.toLowerCase().replace(/^variable\./, 'v.'));
  }
  for (const [name] of JSON.stringify(original).matchAll(/\b(?:v|variable)\.\w+/gi)) reserved.add(name.toLowerCase().replace(/^variable\./, 'v.'));
  if ((!isDeformable(scene)||scene.rigid)&&/\b(?:v|variable)\.ragdoll_active\b/i.test(JSON.stringify(original))) throw new Error('目标中已存在冲突变量 v.ragdoll_active。');
  const program = compilePhysicsScene(scene, id, [...reserved]);
  const animationId = `animation.simple_physics.${id}`;
  const result = clone(original), c = result[key].description;
  const animations = { ...c.animations }, scripts = c.scripts ?? {}, animate: any[] = [...(scripts.animate ?? [])];
  const addAlias = (alias: string, value: string) => {
    if (Object.prototype.hasOwnProperty.call(animations, alias)) throw new Error(`动画别名冲突：${alias}`);
    animations[alias] = value; return alias;
  };
  for (const [i, entry] of (c.animation_controllers ?? []).entries()) {
    for (const [alias, value] of Object.entries(entry)) animate.push(addAlias(`sp_original_${i}_${alias}`, String(value)));
  }
  delete c.animation_controllers;
  const outputAlias = addAlias('sp_physics', animationId);
  const compute = program.computeOrder.map((name: string, i: number) => addAlias(`sp_compute_${i}`, name));
  c.animations = animations;
  c.scripts = { ...scripts,
    initialize: [...(scripts.initialize ?? []), ...program.initializeSources],
    pre_animation: [...(scripts.pre_animation ?? []), ...program.preAnimationSources],
    animate: [...animate,...compute,...(deformable?[outputAlias]:[{[outputAlias]:'v.ragdoll_active'}])],
    should_update_bones_and_effects_offscreen: true
  };
  if (!c.scripts.pre_animation.length) delete c.scripts.pre_animation;
  c.geometry = Object.fromEntries(Object.keys(description.geometry).map(alias => [alias, geometry.description.identifier]));
  c.queryable_geometry = target.alias;
  c.min_engine_version = atLeast(c.min_engine_version, [1, 26, 0]);
  result.format_version = atLeast(result.format_version, [1, 20, 60]);
  if (!files) {
    if (!texture) throw new Error('独立资源包需要模型纹理。');
    c.textures = { default: texturePath.replace(/\.png$/, '') };
    c.materials = { default: 'entity_alphatest' };
    c.render_controllers = [`controller.render.simple_physics.${id}`];
    out.set(texturePath, texture);
    out.set(renderPath, jsonBytes({ format_version: '1.8.0', render_controllers: {
      [`controller.render.simple_physics.${id}`]: { ...(deformable?{rebuild_animation_matrices:true}:{}),
        geometry: 'Geometry.default', materials: [{ '*': 'Material.default' }], textures: ['Texture.default'] }
    } }));
    out.set('manifest.json', jsonBytes({ format_version: 2,
      header: { name: options.fileName, description: `Simple Physics: ${target.identifier}`, uuid: uuid(), version: [0, 4, 0], min_engine_version: [1, 26, 0] },
      modules: [{ type: 'resources', uuid: uuid(), version: [0, 4, 0] }]
    }));
  } else {
    if(deformable){
      const available=new Map<string,any>();
      for(const [path,bytes] of files!)if(path.startsWith('render_controllers/')&&path.endsWith('.json')){
        for(const [name,value]of Object.entries(readJson(bytes,path).render_controllers??{})){
          if(available.has(name))throw new Error(`渲染控制器标识重复：${name}`);
          available.set(name,value);
        }
      }
      const controllers:Record<string,any>={},mapped=new Map<string,string>();
      const pattern=(glob:string,name:string)=>new RegExp('^'+glob.replace(/[.+?^${}()|[\]\\]/g,'\\$&').replace(/\*/g,'.*')+'$','i').test(name);
      const copyController=(name:string)=>{
        if(mapped.has(name))return mapped.get(name)!;
        const controller=clone(available.get(name));
        if(!controller)throw new Error(`未在当前资源包中找到渲染控制器：${name}。`);
        const replacement=`controller.render.simple_physics.${id}.${mapped.size}`;mapped.set(name,replacement);
        controller.rebuild_animation_matrices=true;
        // part_visibility selects cube-bearing bones; it is not a replacement
        // for hierarchical transform scale. Copy the source cube's selection
        // onto the generated mesh bone, not onto an empty helper ancestor.
        for(const tile of scene.tiles){
          const name=scene.owners[tile.owner].bone;
          for(const entry of controller.materials??[]){
            for(const [glob,value]of Object.entries({...entry}))if(glob!=='*'&&pattern(glob,name))entry[tile.bones[2]]=value;
          }
          let visibility:any=undefined;
          for(const entry of controller.part_visibility??[])for(const [glob,value]of Object.entries(entry))if(pattern(glob,name))visibility=value;
          if(visibility!==undefined)(controller.part_visibility??=[]).push({[tile.bones[2]]:visibility});
        }
        controllers[replacement]=controller;return replacement;
      };
      if(!c.render_controllers?.length)throw new Error('目标没有可复制的渲染控制器。');
      c.render_controllers=c.render_controllers.map((entry:any)=>typeof entry==='string'?copyController(entry)
        :Object.fromEntries(Object.entries(entry).map(([name,value])=>[copyController(name),value])));
      out.set(renderPath,jsonBytes({format_version:'1.8.0',render_controllers:controllers}));
    }
    const manifest = readJson(out.get('manifest.json')!, 'manifest.json');
    const version = atLeast(manifest.header?.min_engine_version?.join('.'), [1, 26, 0]).split('.').map(Number);
    manifest.header.min_engine_version = version;
    out.set('manifest.json', jsonBytes(manifest));
  }
  out.set(target.path, jsonBytes(result));
  out.set(geometryPath, jsonBytes({ format_version: '1.12.0', 'minecraft:geometry': [geometry] }));
  out.set(animationPath, jsonBytes({ format_version: '1.20.60', animations: {
    ...program.computeAnimations, [animationId]: program.animation()
  } }));
  out.set(metadataPath, jsonBytes({ generator: 'simple_physics', version: 1, target: target.identifier,
    sourceDefinition: original, generatedFiles: owned,
    ...(deformable?{sourceGeometry:scene.sourceGeometry}:{}),
    ...(options.includePhysicsConfig ? { document: scene.document } : {})
  }));
  for(const path of metadata?.generatedFiles??[])if(!owned.includes(path))out.delete(safePath(path));
  return { files: out, program, target: result, metadataPath };
}

export async function zipPack(files: PackFiles): Promise<ArrayBuffer> {
  const zip = new JSZip();
  for (const [path, bytes] of files) zip.file(safePath(path), bytes);
  return zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}
