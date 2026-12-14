import { physicsStore } from '../state/store';
import type { Geometry } from './rigid';
import { createPhysicsScene, type PhysicsScene } from './scene';
import { isBakedGroup, isSourceCube } from './baked-geometry';

let cached: { signature: string; scene: PhysicsScene } | null = null;
export function clearSceneCache(): void { cached = null; }

export function currentGeometry(): Geometry {
  return currentBedrockModel().geometry;
}

export function currentBedrockModel(): {geometry:Geometry; formatVersion?:string} {
  // Native baked helpers are output, not simulation input. Retain editable source cubes.
  const sources = typeof Cube === 'undefined' ? [] : Cube.all.filter(isSourceCube);
  const flags = sources.map(cube => cube.export);
  let raw: any;
  try {
    sources.forEach(cube => { cube.export = true; });
    raw = Codecs.bedrock.compile({ raw: true });
  } finally { sources.forEach((cube, i) => { cube.export = flags[i]; }); }
  const geometry = raw?.['minecraft:geometry']?.[0];
  if (!geometry?.bones?.length) throw new Error('当前模型没有可导出的骨骼。');
  const helpers = new Set((typeof Group === 'undefined' ? [] : Group.all).filter(isBakedGroup).map(group => group.name));
  geometry.bones = geometry.bones.filter((bone: any) => !helpers.has(bone.name));
  return {geometry,formatVersion:raw.format_version};
}

export function currentScene(client?: any) {
  const document = physicsStore.getDocumentSnapshot(), geometry = currentGeometry(), bindings = physicsStore.getBoneBindings();
  const signature = JSON.stringify([Project.uuid, document, geometry, bindings, client]);
  if (cached?.signature === signature) return cached.scene;
  const scene = createPhysicsScene(document, geometry, bindings, client);
  cached = { signature, scene };
  return scene;
}
