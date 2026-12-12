import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from './three-surface.js';
import { createDefaultPhysicsWorld, createDefaultPreviewDisplay } from '../src/presets/physics-presets';
import { createTerrainMesh, isTerrainBlockSolid, terrainOriginOffset, terrainSurfaceBlock } from '../src/runtime/terrain';
import { PhysicsViewport } from '../src/runtime/viewport';

function terrain() {
  const ground = createDefaultPhysicsWorld().virtualGround;
  ground.mode = 'terrain';
  return ground;
}

function withThree(run: () => void) {
  const globals = globalThis as any, previous = globals.THREE;
  globals.THREE = T;
  try { run(); }
  finally {
    if (previous === undefined) delete globals.THREE;
    else globals.THREE = previous;
  }
}

test('terrain starts level at the origin and old seeds can be aligned without changing their shape', () => {
  const g = terrain();
  const center = () => g.heightY + terrainSurfaceBlock(g, 0, 0) * 16;
  assert.equal(center(), 0);
  g.terrain.seed = 1;
  assert.equal(terrainOriginOffset(g), -96);
  Object.assign(g.terrain, { amplitude: 128, scale: 1 });
  g.heightY = terrainOriginOffset(g);
  assert.equal(center(), 0);
  assert.equal(terrainOriginOffset(g), g.heightY);
});

test('flat terrain is one tiled roof and four outer walls, with opaque local lighting', () => withThree(() => {
  const g = terrain();
  g.terrain.amplitude = 0;
  const { geometry, material } = createTerrainMesh(g);
  assert.equal(geometry.index!.count, 5 * 6);
  assert.equal(material.transparent, false);
  assert.equal(material.opacity, 1);
  assert.ok(material.depthTest && material.depthWrite && material.vertexColors);
  assert.equal(material.side, T.FrontSide);
  assert.equal(material.map!.wrapS, T.RepeatWrapping);
  assert.equal(material.map!.wrapT, T.RepeatWrapping);
  assert.equal(material.map!.magFilter, T.NearestFilter);
  assert.equal(material.map!.image.width, 16);
  assert.equal(material.map!.image.height, 16);
  assert.equal(Math.max(...geometry.getAttribute('uv').array), 64);
  assert.ok(new Set(geometry.getAttribute('color').array).size >= 3);
}));

test('terrain triangles separate air from solid blocks, with no gaps, hidden walls or stretched UVs', () => withThree(() => {
  const g = terrain();
  g.heightY = 3.25;
  for (const params of [{}, { seed: 732, amplitude: 128, scale: 1, roughness: 1 }]) {
    Object.assign(g.terrain, params);
    const mesh = createTerrainMesh(g), { index, attributes } = mesh.geometry;
    const solid = (p: T.Vector3) => isTerrainBlockSolid(g, -p.x, p.y + mesh.position.y / 16, -p.z, -g.heightY / 16);
    for (let i = 0; i < attributes.position.count; i++) {
      assert.equal(Math.abs(attributes.position.getX(i)) % 16, 8);
      assert.equal(Math.abs(attributes.position.getZ(i)) % 16, 8);
    }
    let roof = 0, walls = 0;
    for (let i = 0; i < index!.count; i += 3) {
      const ids = [0, 1, 2].map(k => index!.getX(i + k));
      const [a, b, c] = ids.map(id => new T.Vector3().fromBufferAttribute(attributes.position, id).divideScalar(16));
      const [u, v, w] = ids.map(id => new T.Vector2().fromBufferAttribute(attributes.uv, id));
      const center = a.clone().add(b).add(c).divideScalar(3);
      const normal = b.sub(a).cross(c.sub(a)), area = normal.length() / 2;
      assert.equal(Math.abs(v.sub(u).cross(w.sub(u))) / 2, area);
      assert.ok(area > 0 && normal.y >= 0);
      if (normal.y) roof += area;
      else walls += area;
      normal.normalize();
      assert.equal(solid(center.clone().addScaledVector(normal, .01)), false);
      assert.equal(solid(center.clone().addScaledVector(normal, -.01)), true);
    }
    const height = (x: number, z: number) => x < -32 || z < -32 || x >= 32 || z >= 32
      ? -Math.ceil(g.terrain.amplitude) - 2 : terrainSurfaceBlock(g, x, z);
    let exposed = 0;
    for (let x = -32; x < 32; x++) for (let z = -32; z < 32; z++) {
      const top = height(x, z);
      for (const h of [height(x - 1, z), height(x + 1, z), height(x, z - 1), height(x, z + 1)]) {
        exposed += Math.max(0, top - h);
      }
    }
    assert.equal(roof, 64 * 64);
    assert.equal(walls, exposed);
    assert.ok(index!.count / 3 < 64 * 64 * 12);
  }
}));

test('viewport reuses terrain until its shape or project changes and releases its private texture', () => withThree(() => {
  const view = new PhysicsViewport() as any, root = new T.Object3D(), other = new T.Object3D(), g = terrain();
  view.refreshGround(g, root);
  const mesh = view.ground;
  const freed: string[] = [];
  for (const [name, resource] of Object.entries({ geometry: mesh.geometry, material: mesh.material, texture: mesh.material.map })) {
    resource.addEventListener('dispose', () => freed.push(name));
  }
  g.heightY = -7.5;
  view.refreshGround(g, root);
  view.setDisplay({ ...createDefaultPreviewDisplay(), showVirtualGround: false });
  assert.equal(view.ground, mesh);
  assert.equal(mesh.position.y, -7.5);
  assert.equal(mesh.visible, false);
  assert.equal(freed.length, 0);
  g.terrain.seed++;
  view.refreshGround(g, root);
  assert.notEqual(view.ground, mesh);
  assert.deepEqual(freed.sort(), ['geometry', 'material', 'texture']);
  view.refreshGround(g, other);
  assert.equal(root.children.length, 0);
  assert.equal(other.children.length, 1);
  g.enabled = false;
  view.refreshGround(g, other);
  assert.equal(other.children.length, 0);
  view.clear();
  assert.equal(freed.length, 3);
}));
