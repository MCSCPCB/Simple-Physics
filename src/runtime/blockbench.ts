import { physicsStore } from '../state/store';
import type { Geometry } from './rigid';
import { createPhysicsScene, type PhysicsScene } from './scene';

let cached: { signature: string; scene: PhysicsScene } | null = null;
export function clearSceneCache(): void { cached = null; }

export function currentGeometry(): Geometry {
  const raw = Codecs.bedrock.compile({ raw: true }) as any;
  const geometry = raw?.['minecraft:geometry']?.[0];
  if (!geometry?.bones?.length) throw new Error('当前模型没有可导出的骨骼。');
  return geometry;
}

export function currentScene(client?: any) {
  const document = physicsStore.getDocumentSnapshot(), geometry = currentGeometry(), bindings = physicsStore.getBoneBindings();
  const signature = JSON.stringify([Project.uuid, document, geometry, bindings, client]);
  if (cached?.signature === signature) return cached.scene;
  const scene = createPhysicsScene(document, geometry, bindings, client);
  cached = { signature, scene };
  return scene;
}
