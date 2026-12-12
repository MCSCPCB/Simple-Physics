import JSZip from 'jszip';
import { clone } from '../state/document';
import type { Geometry } from '../runtime/rigid';
import { compilePhysicsScene, isDeformable, type PhysicsScene } from '../runtime/scene';
import { simulateCurveChainScene, curveChainBindPoses } from '../runtime/curve-chain';
import { colliderPairBudget } from '../runtime/surface-collision';
import type { BakedAnimation } from '../runtime/bake';
import type { ExportPhysicsOptions, CurveChainDiagnostics } from '../types/physics';

export type PackFiles = Map<string, Uint8Array>;
export const jsonBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value, null, 2));
const targetKey = (kind: string) => kind === 'attachable' ? 'minecraft:attachable' : 'minecraft:client_entity';

export function safePath(path: string): string {
  if (!path || path.includes('\\') || path.startsWith('/') || path.includes(':') ||
      path.split('/').some(s => !s || s === '..' || s === '.')) {
    throw new Error(`资源包路径无效：${path}`);
  }
  return path;
}

export function stableId(identifier: string): string {
  let hash = 2166136261;
  for (const c of identifier) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
  return `${identifier.replace(/[^a-z0-9_]/gi, '_').toLowerCase()}_${(hash >>> 0).toString(36)}`;
}

export function exportFileName(value: string): string {
  const name = value.trim().replace(/\.zip$/i, '');
  if (!name || /[<>:"/\\|?*\x00-\x1f]/.test(name) || /[. ]$/.test(name) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) {
    throw new Error('请输入有效的 ZIP 文件名，不要包含路径。');
  }
  return name;
}

export function validateExportOptions(options: ExportPhysicsOptions, deformable: boolean): void {
  exportFileName(options.fileName);
  if (!/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(options.targetIdentifier.trim())) {
    throw new Error('请输入目标实体或附着物标识，例如 minecraft:armor_stand。');
  }
  if (!['entity', 'attachable'].includes(options.targetKind)) throw new Error('请选择实体或附着物。');
  if (!/^[a-z][a-z0-9_]*$/i.test(options.geometryAlias.trim())) {
    throw new Error('请输入目标定义中使用的模型别名，例如 default。');
  }
  if (deformable && !/^controller\.render\.[a-z0-9_.-]+$/i.test(options.renderController.trim())) {
    throw new Error('请输入现有渲染控制器标识，例如 controller.render.default。');
  }
}

/** Bone names and the geometry identifier locate edits. Empty cubes replaces the
 * source cubes; it must not be treated as an array to append during integration. */
export function geometryFragment(source: Geometry, generated: Geometry): any | undefined {
  const original = new Map(source.bones.map(bone => [bone.name, bone]));
  const bones = generated.bones.flatMap(bone => {
    const before = original.get(bone.name);
    if (!before) return [clone(bone)];
    const changed = Object.fromEntries(Object.entries(bone).filter(([key, value]) =>
      key !== 'name' &&
      !(key === 'cubes' && !before.cubes?.length && Array.isArray(value) && !value.length) &&
      JSON.stringify(value) !== JSON.stringify(before[key])));
    return Object.keys(changed).length ? [{ name: bone.name, ...clone(changed) }] : [];
  });
  return bones.length ? {
    'minecraft:geometry': [{ description: { identifier: source.description.identifier }, bones }]
  } : undefined;
}

function fragmentTarget(options: ExportPhysicsOptions, source: Geometry) {
  const id = stableId(`${options.targetKind}:${options.targetIdentifier.trim()}:${source.description.identifier}`);
  return {
    id,
    definitionPath: `${options.targetKind === 'entity' ? 'entity' : 'attachables'}/simple_physics_${id}.${options.targetKind}.json`,
    animationPath: `animations/simple_physics_${id}.animation.json`,
    geometryPath: `models/entity/simple_physics_${id}.geo.json`,
    renderPath: `render_controllers/simple_physics_${id}.render_controllers.json`
  };
}

function addGeometryFragments(files: PackFiles, source: Geometry, generated: Geometry, options: ExportPhysicsOptions) {
  const fragment = geometryFragment(source, generated);
  if (!fragment) return;
  const paths = fragmentTarget(options, source);
  files.set(paths.geometryPath, jsonBytes(fragment));
  // Patch the user's existing renderer; do not invent materials, textures or a
  // replacement controller whose defaults could change the model's appearance.
  files.set(paths.renderPath, jsonBytes({
    render_controllers: { [options.renderController.trim()]: { rebuild_animation_matrices: true } }
  }));
}

/** Only additions and required replacements; no original pack or model copy. */
export function buildPhysicsFragments(scene: PhysicsScene, options: ExportPhysicsOptions, previewDiagnostics:CurveChainDiagnostics[]=[]) {
  const deformable = isDeformable(scene);
  validateExportOptions(options, deformable || Boolean(scene.curveChains?.meshHelpers.length));
  const source = deformable ? scene.sourceGeometry : scene.curveChains?.sourceGeometry??scene.geometry;
  const paths = fragmentTarget(options, source), files: PackFiles = new Map();
  // No resource pack is available to scan for variable collisions. Give exports
  // a compact plugin namespace before expression-size splitting. Variables are
  // per entity; repeating the target hash on every access wastes Molang's limit.
  const prefix = `sp_${paths.id.slice(paths.id.lastIndexOf('_') + 1)}_`;
  const program = compilePhysicsScene(scene, paths.id, [], 'sp_');
  const animationId = `animation.simple_physics.${paths.id}`;
  const outputAlias = `${prefix}physics`, animations: Record<string, string> = { [outputAlias]: animationId };
  // Keep one alias per evaluation slot, as in Simple-Ragdoll/src/export.js.
  // Carrier definitions are already shared; evaluation count/order must stay.
  const compute = program.computeOrder.map((name: string, i: number) => {
    const alias = `${prefix}compute_${i}`;
    animations[alias] = name;
    return alias;
  });
  const scripts: Record<string, any> = {
    initialize: program.initializeSources,
    ...(program.preAnimationSources.length ? { pre_animation: program.preAnimationSources } : {}),
    animate: [...compute, deformable || scene.curveChains ? outputAlias : { [outputAlias]: program.names.get('v.active') }],
    should_update_bones_and_effects_offscreen: true
  };
  files.set(paths.definitionPath, jsonBytes({
    [targetKey(options.targetKind)]: { description: {
      animations, scripts, queryable_geometry: options.geometryAlias.trim()
    } }
  }));
  files.set(paths.animationPath, jsonBytes({
    animations: { ...program.computeAnimations, [animationId]: program.animation() }
  }));
  addGeometryFragments(files, source, scene.geometry, options);
  const bindDiagnostics=scene.curveChains
    ?simulateCurveChainScene(scene.curveChains,curveChainBindPoses(scene.curveChains.geometry)).diagnostics():[];
  const liveDiagnostics=previewDiagnostics.filter(d=>scene.curveChains?.chains.some(c=>c.groupUuid===d.groupUuid));
  const diagnostics=[...bindDiagnostics,...liveDiagnostics];
  const warnings=[...(scene.curveChains?.warnings??[]),...diagnostics.flatMap(d=>d.warnings.map(w=>`${d.groupUuid}：${w}`))];
  // Warnings never block an export. Persist the numeric diagnostics beside the
  // fragment so integrations can display them even without a live preview.
  if(scene.curveChains)files.set('simple_physics/curve_chain_diagnostics.json',jsonBytes({
    bindPose:bindDiagnostics,suppliedPreview:liveDiagnostics,
    runtimeVariables:Object.fromEntries(scene.curveChains.chains.map((c,i)=>[c.groupUuid,Object.fromEntries([
      'lengthResidual','bendResidual','endpointResidual','sectionResidual','unreachable','flip','scaleError','weight','hit','solves'
    ].map(key=>[key,program.names.get(`v.cc${i}_${key}`)]))])),
    diagnostics,warnings
  }));
  const rigid=deformable?scene.rigid:scene;
  const expressions:string[]=[...program.initializeSources,...program.preAnimationSources,
    ...Object.values(program.computeAnimations).map((a:any)=>a.anim_time_update)];
  const stats={
    particles:deformable?scene.points.length:0,
    tiles:deformable?scene.tiles.length:0,
    helpers:scene.geometry.bones.length-source.bones.length,
    flexiblePairs:deformable?colliderPairBudget(scene):0,
    rigidPairs:rigid?.rig.shapePairs.length??0,
    flexibleIterations:deformable?program.phases?.iterations??Math.max(...scene.owners.map(o=>o.iterations)):0,
    rigidIterations:rigid?.rig.bodies.length?scene.document.world.solverIterations:0,
    definitions:Object.keys(program.computeAnimations).length,
    calls:program.computeOrder.length,
    maxExpression:expressions.reduce((n,s)=>Math.max(n,s.length),0),
    jsonBytes:[...files.values()].reduce((n,data)=>n+data.byteLength,0)
  };
  return { files, program, diagnostics, warnings, stats };
}
export type FragmentStats=ReturnType<typeof buildPhysicsFragments>['stats'];

export function buildBakedFragments(source: Geometry, result: BakedAnimation, options: ExportPhysicsOptions): PackFiles {
  validateExportOptions(options, Boolean(geometryFragment(source, result.geometry)));
  if (!result.physicsBones) throw new Error('烘焙结果缺少物理骨骼信息，请重新烘焙。');
  const paths = fragmentTarget(options, source), files: PackFiles = new Map();
  const animationId = `animation.simple_physics.${paths.id}.baked`;
  const alias = `sp_${paths.id.slice(paths.id.lastIndexOf('_') + 1)}_baked`;
  const physicsBones = new Set(result.physicsBones);
  const animation = { ...result.animation,
    bones: Object.fromEntries(Object.entries(result.animation.bones).filter(([name]) => physicsBones.has(name)))
  };
  files.set(paths.animationPath, jsonBytes({ animations: { [animationId]: animation } }));
  files.set(paths.definitionPath, jsonBytes({
    [targetKey(options.targetKind)]: { description: {
      animations: { [alias]: animationId }, scripts: { animate: [alias] }
    } }
  }));
  addGeometryFragments(files, source, result.geometry, options);
  if(result.diagnostics?.length)files.set('simple_physics/curve_chain_diagnostics.json',jsonBytes({
    sampledPose:'baked_samples',diagnostics:result.diagnostics,
    warnings:[...new Set(result.diagnostics.flatMap(d=>d.warnings.map(w=>`${d.groupUuid}：${w}`)))]
  }));
  return files;
}

export async function zipPack(files: PackFiles): Promise<ArrayBuffer> {
  const zip = new JSZip();
  for (const [path, bytes] of files) zip.file(safePath(path), bytes);
  return zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}
