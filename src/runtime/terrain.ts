import type { PhysicsWorldConfig } from '../types/physics';

type Terrain = PhysicsWorldConfig['virtualGround'];
const TERRAIN_RADIUS = 32;

function lattice(seed: number, x: number, z: number): number {
  let value = Math.imul(x ^ seed, 0x45d9f3b);
  value = Math.imul(value ^ z, 0x45d9f3b);
  value = Math.imul(value ^ seed, 0x45d9f3b);
  value ^= value >>> 16;
  return (value >>> 0) / 0x7fffffff - 1;
}
const smooth = (n: number) => n * n * (3 - 2 * n);

function valueNoise(seed: number, x: number, z: number): number {
  const ix = Math.floor(x), iz = Math.floor(z), fx = smooth(x - ix), fz = smooth(z - iz);
  const a = lattice(seed, ix, iz), b = lattice(seed, ix + 1, iz);
  const c = lattice(seed, ix, iz + 1), d = lattice(seed, ix + 1, iz + 1);
  const top = a + (b - a) * fx, bottom = c + (d - c) * fx;
  return top + (bottom - top) * fz;
}

/** Seeded value-noise fBm. Inputs/outputs are block coordinates/heights. */
export function terrainNoise(seed: number, x: number, z: number, scale: number, roughness: number): number {
  let frequency = 1 / Math.max(1, scale), weight = 1, sum = 0, total = 0;
  for (let octave = 0; octave < 4; octave++) {
    sum += valueNoise((seed + octave * 0x9e3779b9) >>> 0, x * frequency, z * frequency) * weight;
    total += weight;
    frequency *= 2;
    weight *= Math.max(0, Math.min(1, roughness));
  }
  return sum / total;
}

/** Whole-block surface height; shared by preview rendering and terrain queries. */
export function terrainSurfaceBlock(ground: Terrain, x: number, z: number): number {
  if (!ground.enabled || ground.mode !== 'terrain') return 0;
  const { seed, amplitude, scale, roughness } = ground.terrain;
  return Math.floor(terrainNoise(seed, x + .5, z + .5, scale, roughness) * amplitude + .5);
}

/** Matches the preview's relative block query, including its fractional-height offset. */
export function isTerrainBlockSolid(
  ground: Terrain,
  x: number, y: number, z: number,
  groundOffset: number,
  actorX = 0, actorZ = 0
): boolean {
  if (!ground.enabled) return false;
  if (ground.mode !== 'terrain') return Math.floor(y + groundOffset) < 0;
  const blockX = Math.floor(x + actorX), blockZ = Math.floor(z + actorZ);
  if (blockX < -TERRAIN_RADIUS || blockX >= TERRAIN_RADIUS || blockZ < -TERRAIN_RADIUS || blockZ >= TERRAIN_RADIUS) return false;
  const surface = terrainSurfaceBlock(ground, blockX, blockZ);
  return Math.floor(y + groundOffset - surface) < 0;
}

export function createTerrainMesh(ground: Terrain): THREE.InstancedMesh {
  const radius = TERRAIN_RADIUS, count = radius * 2;
  const geometry = new THREE.BoxGeometry(16, 16, 16);
  const material = new THREE.MeshBasicMaterial({ color: 0x777777, transparent: true, opacity: .28 });
  const mesh = new THREE.InstancedMesh(geometry, material, count * count);
  mesh.name = 'simple_physics_terrain';
  mesh.frustumCulled = false;
  const baseY = ground.heightY - (ground.terrain.amplitude + 2) * 16;
  const matrix = new THREE.Matrix4(), position = new THREE.Vector3(), scale = new THREE.Vector3(1, 1, 1), quaternion = new THREE.Quaternion();
  let index = 0;
  for (let z = -radius; z < radius; z++) for (let x = -radius; x < radius; x++) {
    const top = ground.heightY + terrainSurfaceBlock(ground, x, z) * 16;
    const depth = Math.max(16, top - baseY);
    position.set(-(x + .5) * 16, (top + baseY) / 2, (z + .5) * 16);
    scale.y = depth / 16;
    mesh.setMatrixAt(index++, matrix.compose(position, quaternion, scale));
  }
  mesh.instanceMatrix.needsUpdate = true;
  return mesh;
}
