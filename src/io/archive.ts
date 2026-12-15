import JSZip from 'jszip';
import type { Geometry } from '../runtime/rigid';
import { compilePhysicsScene, isDeformable, type PhysicsScene } from '../runtime/scene';
import { simulateCurveChainScene, curveChainBindPoses, curveChainAdvice } from '../runtime/curve-chain';
import { colliderPairBudget } from '../runtime/surface-collision';
import type { BakedAnimation } from '../runtime/bake';
import type { ExportPhysicsOptions, CurveChainDiagnostics } from '../types/physics';
import { runtimeSchedule } from './runtime-schedule';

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

export function validateExportOptions(options: ExportPhysicsOptions, needsRenderer: boolean): void {
  exportFileName(options.fileName);
  if (!/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(options.targetIdentifier.trim())) {
    throw new Error('请输入目标实体或附着物标识，例如 minecraft:armor_stand。');
  }
  if (!['entity', 'attachable'].includes(options.targetKind)) throw new Error('请选择实体或附着物。');
  if (!/^[a-z][a-z0-9_]*$/i.test(options.geometryAlias.trim())) {
    throw new Error('请输入目标定义中使用的模型别名，例如 default。');
  }
  if (needsRenderer && !/^controller\.render\.[a-z0-9_.-]+$/i.test(options.renderController.trim())) {
    throw new Error('请输入现有渲染控制器标识，例如 controller.render.default。');
  }
}

function fragmentTarget(options: ExportPhysicsOptions, source: Geometry) {
  const id = stableId(`${options.targetKind}:${options.targetIdentifier.trim()}:${source.description.identifier}`);
  return {
    id,
    definitionPath: `${options.targetKind === 'entity' ? 'entity' : 'attachables'}/simple_physics_${id}.${options.targetKind}.json`,
    animationPath: `animations/simple_physics_${id}.animation.json`,
    controllerPath: `animation_controllers/simple_physics_${id}.animation_controllers.json`,
    geometryPath: `models/entity/simple_physics_${id}.geo.json`,
    renderPath: `render_controllers/simple_physics_${id}.render_controllers.json`
  };
}

function addModel(files: PackFiles, paths:ReturnType<typeof fragmentTarget>, geometry:Geometry,
  options:ExportPhysicsOptions, needsRenderer:boolean, formatVersion='1.12.0') {
  files.set(paths.geometryPath, jsonBytes({format_version:formatVersion,'minecraft:geometry':[geometry]}));
  if (!needsRenderer) return;
  // Patch the user's existing renderer; do not invent materials, textures or a
  // replacement controller whose defaults could change the model's appearance.
  files.set(paths.renderPath, jsonBytes({
    render_controllers: { [options.renderController.trim()]: { rebuild_animation_matrices: true } }
  }));
}

/** Use the actual script arrays. A repeated carrier is a separate execution slot. */
function addReadme(files:PackFiles, paths:ReturnType<typeof fragmentTarget>, options:ExportPhysicsOptions,
  geometry:Geometry, scripts:Partial<ReturnType<typeof runtimeSchedule>['scripts']>) {
  const alias=options.geometryAlias.trim(), model=geometry.description.identifier;
  const lines=[
    `# ${options.targetIdentifier.trim()}`, '',
    `用 \`${paths.geometryPath}\` 替换原模型。多模型文件只替换 \`${model}\` 整项。`, '',
    '```diff',
    '@@ 原动画文件 → animations @@',
    `+ ${paths.animationPath} → animations 下的全部定义`, '',
    ...(files.has(paths.controllerPath)?['@@ animation_controllers @@',`+ ${paths.controllerPath}`,'']:[]),
    `@@ ${targetKey(options.targetKind)} → description.geometry @@`,
    `+ "${alias}": ${JSON.stringify(model)}`,
    ...(scripts.pre_animation?['','@@ description @@',`+ "queryable_geometry": "${alias}"`]:[]),
    '', '@@ description.animations @@',
    `+ ${paths.definitionPath} → description.animations 下的全部别名`
  ];
  if(scripts.should_update_bones_and_effects_offscreen)lines.push('','@@ description.scripts @@',
    '+ "should_update_bones_and_effects_offscreen": true');
  for(const key of ['initialize','pre_animation','animate'] as const){
    const values=scripts[key];
    if(!values?.length)continue;
    lines.push('',`@@ description.scripts.${key} · ${key==='animate'?'追加到驱动动画和控制器之后':'末尾追加'} @@`);
    // Large simulations may dispatch thousands of calls. Point to the exact
    // array instead of printing an abbreviated, unsafe-to-copy sequence.
    if(key==='animate'&&values.length>16)
      lines.push(`+ 按原顺序追加上述片段的 scripts.animate 全部 ${values.length} 项，保留条件和重复调用`);
    else lines.push(...values.map((v,i)=>`+ ${JSON.stringify(v)}${i<values.length-1?',':''}`));
  }
  if(files.has(paths.renderPath))lines.push('',`@@ render_controllers → ${options.renderController.trim()} @@`,
    '+ "rebuild_animation_matrices": true');
  lines.push('```','');
  if(scripts.pre_animation)lines.push('启用条件只改 `v.sp_enabled=1;` 中的 `1`。');
  lines.push('同名字段更新原值。重新导出时替换上次添加的内容。','');
  files.set('README.md',new TextEncoder().encode(lines.join('\n')));
}

export function buildPhysicsFragments(scene: PhysicsScene, options: ExportPhysicsOptions, previewDiagnostics:CurveChainDiagnostics[]=[],formatVersion?:string) {
  const deformable = isDeformable(scene);
  const needsRenderer=deformable||Boolean(scene.curveChains);
  validateExportOptions(options, needsRenderer);
  const source = deformable ? scene.sourceGeometry : scene.curveChains?.sourceGeometry??scene.geometry;
  const paths = fragmentTarget(options, source), files: PackFiles = new Map();
  // No resource pack is available to scan for variable collisions. Give exports
  // a compact plugin namespace before expression-size splitting. Variables are
  // per entity; repeating the target hash on every access wastes Molang's limit.
  const prefix = `sp_${paths.id.slice(paths.id.lastIndexOf('_') + 1)}_`;
  const program = compilePhysicsScene(scene, paths.id, [], 'sp_', true);
  const animationId = `animation.simple_physics.${paths.id}`;
  const item=options.targetKind==='attachable'?options.targetIdentifier.trim():undefined;
  const schedule = runtimeSchedule(scene,program,animationId,prefix,item);
  files.set(paths.definitionPath, jsonBytes({
    [targetKey(options.targetKind)]: { description: {
      animations:schedule.aliases, scripts:schedule.scripts, queryable_geometry: options.geometryAlias.trim()
    } }
  }));
  files.set(paths.animationPath, jsonBytes({animations:schedule.animations}));
  if(item)files.set(paths.controllerPath, jsonBytes({format_version:'1.10.0',animation_controllers:schedule.controllers}));
  addModel(files,paths,schedule.geometry,options,needsRenderer,formatVersion);
  const bindDiagnostics=scene.curveChains
    ?simulateCurveChainScene(scene.curveChains,curveChainBindPoses(scene.curveChains.geometry)).diagnostics():[];
  const liveDiagnostics=previewDiagnostics.filter(d=>scene.curveChains?.chains.some(c=>c.groupUuid===d.groupUuid));
  const diagnostics=[...bindDiagnostics,...liveDiagnostics];
  const chains=scene.curveChains;
  const warnings=[...new Set([
    ...(chains?.warnings??[]),
    ...diagnostics.flatMap(d=>{
      const chain=chains?.chains.find(c=>c.groupUuid===d.groupUuid);
      const name=chains?.bindings.find(b=>b.uuid===d.groupUuid)?.name??'曲线链';
      return chain?curveChainAdvice(chain.config,d).map(w=>`${name}：${w}`):[];
    }),
    ...(deformable?scene.clothWarnings.map(w=>w.message):[])
  ])];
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
  const stats={
    warnings,
    particles:deformable?scene.points.length:0,
    tiles:deformable?scene.tiles.length:0,
    helpers:schedule.geometry.bones.length-source.bones.length,
    flexiblePairs:deformable?colliderPairBudget(scene):0,
    rigidPairs:rigid?.rig.shapePairs.length??0,
    flexibleIterations:deformable?program.phases?.iterations??Math.max(...scene.owners.map(o=>o.iterations)):0,
    rigidIterations:rigid?.rig.bodies.length?scene.document.world.solverIterations:0,
    definitions:schedule.definitions,
    calls:schedule.calls,
    maxExpression:schedule.maxExpression,
    jsonBytes:[...files.values()].reduce((n,data)=>n+data.byteLength,0)
  };
  addReadme(files,paths,options,schedule.geometry,schedule.scripts);
  return { files, program, diagnostics, warnings, stats };
}
export type FragmentStats=ReturnType<typeof buildPhysicsFragments>['stats'];

export function buildBakedFragments(source: Geometry, result: BakedAnimation, options: ExportPhysicsOptions,formatVersion?:string): PackFiles {
  const needsRenderer=JSON.stringify(source.bones)!==JSON.stringify(result.geometry.bones);
  validateExportOptions(options, needsRenderer);
  if (!result.physicsBones) throw new Error('烘焙结果缺少物理骨骼信息，请重新烘焙。');
  const paths = fragmentTarget(options, source), files: PackFiles = new Map();
  const animationId = `animation.simple_physics.${paths.id}.baked`;
  const alias = `sp_${paths.id.slice(paths.id.lastIndexOf('_') + 1)}_baked`;
  const physicsBones = new Set(result.physicsBones);
  const animation = { ...result.animation,
    bones: Object.fromEntries(Object.entries(result.animation.bones).filter(([name]) => physicsBones.has(name)))
  };
  files.set(paths.animationPath, jsonBytes({ animations: { [animationId]: animation } }));
  const scripts={animate:[alias]};
  files.set(paths.definitionPath, jsonBytes({
    [targetKey(options.targetKind)]: { description: {
      animations: { [alias]: animationId }, scripts
    } }
  }));
  addModel(files,paths,result.geometry,options,needsRenderer,formatVersion);
  addReadme(files,paths,options,result.geometry,scripts);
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
