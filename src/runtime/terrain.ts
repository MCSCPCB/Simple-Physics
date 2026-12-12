import type { PhysicsWorldConfig } from '../types/physics';

type Terrain = PhysicsWorldConfig['virtualGround'];
const TERRAIN_RADIUS = 32;
// Blockbench's central 16-unit square spans [-8, 8] on both horizontal axes.
const CELL_CENTER = .5;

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

/** Whole-block surface height in model X/Z, shared by rendering and terrain queries. */
export function terrainSurfaceBlock(ground: Terrain, x: number, z: number): number {
  if (!ground.enabled || ground.mode !== 'terrain') return 0;
  const { seed, amplitude, scale, roughness } = ground.terrain;
  return Math.floor(terrainNoise(seed, x + .5, z + .5, scale, roughness) * amplitude + .5);
}

/** Place the preview entity at the center of the world block, including in solver contact math. */
export function previewGroundPosition(ground: Terrain) {
  const horizontal = ground.enabled && ground.mode === 'terrain' ? CELL_CENTER : 0;
  const y = -ground.heightY / 16;
  return (axis: number) => axis === 1 ? y : horizontal;
}

/** Matches the preview's relative block query, including its fractional-height offset. */
export function isTerrainBlockSolid(
  ground: Terrain,
  x: number, y: number, z: number,
  groundOffset: number,
  actorX = CELL_CENTER, actorZ = CELL_CENTER
): boolean {
  if (!ground.enabled) return false;
  if (ground.mode !== 'terrain') return Math.floor(y + groundOffset) < 0;
  // At zero preview yaw the solvers reflect model Z. Reflect the integer cell,
  // not the query point: rigid contacts query offsets right on block boundaries.
  const blockX = Math.floor(x + actorX), blockZ = -Math.floor(z + actorZ);
  if (blockX < -TERRAIN_RADIUS || blockX >= TERRAIN_RADIUS || blockZ < -TERRAIN_RADIUS || blockZ >= TERRAIN_RADIUS) return false;
  const surface = terrainSurfaceBlock(ground, blockX, blockZ);
  return Math.floor(y + groundOffset - surface) < 0;
}

/** Align the block directly beneath the model origin. */
export function terrainOriginOffset(ground: Terrain): number {
  return 0 - 16 * terrainSurfaceBlock(ground, 0, 0);
}

// Original, tileable 16px stone. Keep this local to the helper, not the project's texture list.
function stoneTexture(): THREE.DataTexture {
  const pixels = [
    '3322233443322223', '3233323333211122', '2211133222222332', '3222222112333343',
    '3334433223332233', '2333332233221122', '1122233344332221', '2233223333223322',
    '3343322112234443', '2333222223233332', '2222113333222122', '4332223443322223',
    '3322333332223344', '2223432221133332', '2233321232222222', '3322222333344333'
  ].join('');
  const data = new Uint8Array(16 * 16 * 4);
  for (let i = 0; i < pixels.length; i++) {
    const gray = 103 + Number(pixels[i]) * 11;
    data.set([gray - 2, gray, gray + 3, 255], i * 4);
  }
  const map = new THREE.DataTexture(data, 16, 16, THREE.RGBAFormat);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.magFilter = THREE.NearestFilter;
  map.minFilter = THREE.NearestMipmapLinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  return map;
}

function terrainGeometry(ground: Terrain): THREE.BufferGeometry {
  const size = TERRAIN_RADIUS * 2, stride = size + 2;
  const heights = new Int16Array(stride * stride).fill(-Math.ceil(ground.terrain.amplitude) - 2);
  const cell = (x: number, z: number) => (z + 1) * stride + x + 1;
  // Blockbench mirrors model X. Cell (0, 0) is centered on the editor origin.
  for (let z = 0; z < size; z++) for (let x = 0; x < size; x++) {
    heights[cell(x, z)] = terrainSurfaceBlock(ground, TERRAIN_RADIUS - x - 1, z - TERRAIN_RADIUS);
  }

  const positions: number[] = [], uvs: number[] = [], colors: number[] = [], indices: number[] = [];
  function vertex(x: number, y: number, z: number, u: number, v: number, light: number) {
    positions.push((x - TERRAIN_RADIUS + CELL_CENTER) * 16, y * 16, (z - TERRAIN_RADIUS - CELL_CENTER) * 16);
    uvs.push(u, v);
    colors.push(light, light, light);
  }
  function quad(flip = false) {
    const i = positions.length / 3 - 4;
    if (flip) indices.push(i, i + 1, i + 3, i + 1, i + 2, i + 3);
    else indices.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }

  // Bake skylight and corner occlusion into the mesh without adding lights to the model.
  function skylight(i: number, dx: number, dz: number) {
    const h = heights[i], a = heights[i + dx] > h, b = heights[i + dz] > h;
    if (a && b) return .66;
    return 1 - (a || b ? .18 : 0) - (heights[i + dx + dz] > h ? .09 : 0);
  }
  const mergeable = new Uint8Array(heights.length);
  for (let z = 0; z < size; z++) for (let x = 0; x < size; x++) {
    const i = cell(x, z), h = heights[i];
    const a = skylight(i, -1, stride), b = skylight(i, 1, stride);
    const c = skylight(i, 1, -stride), d = skylight(i, -1, -stride);
    if (a + b + c + d === 4) { mergeable[i] = 1; continue; }
    vertex(x, h, z + 1, 0, 0, a);
    vertex(x + 1, h, z + 1, 1, 0, b);
    vertex(x + 1, h, z, 1, 1, c);
    vertex(x, h, z, 0, 1, d);
    quad(a + c < b + d);
  }

  // Pack unshaded plateaus into rectangles. UVs stay in blocks, even on a single 64x64 face.
  for (let z = 0; z < size; z++) for (let x = 0; x < size; x++) {
    const i = cell(x, z);
    if (!mergeable[i]) continue;
    const h = heights[i];
    let width = 1, depth = 1;
    while (mergeable[i + width] && heights[i + width] === h) width++;
    rows: for (; z + depth < size; depth++) {
      const row = i + depth * stride;
      for (let k = row; k < row + width; k++) if (!mergeable[k] || heights[k] !== h) break rows;
    }
    for (let k = i; k < i + depth * stride; k += stride) mergeable.fill(0, k, k + width);
    vertex(x, h, z + depth, 0, 0, 1);
    vertex(x + width, h, z + depth, width, 0, 1);
    vertex(x + width, h, z, width, depth, 1);
    vertex(x, h, z, 0, depth, 1);
    quad();
    x += width - 1;
  }

  // Scan each boundary once, including the outer rim. Only the height difference is visible.
  function walls(alongX: boolean) {
    const step = alongX ? 1 : stride, across = alongX ? stride : 1;
    const light = alongX ? .83 : .68;
    for (let row = 0; row <= size; row++) {
      const start = alongX ? cell(0, row) : cell(row, 0);
      for (let col = 0; col < size;) {
        const i = start + col * step, a = heights[i - across], b = heights[i];
        if (a === b) { col++; continue; }
        let end = col + 1;
        while (end < size && heights[start + end * step - across] === a && heights[start + end * step] === b) end++;
        const low = Math.min(a, b), high = Math.max(a, b);
        const forward = alongX ? a > b : a < b;
        const from = forward ? col : end, to = forward ? end : col;
        const x0 = alongX ? from : row, z0 = alongX ? row : from;
        const x1 = alongX ? to : row, z1 = alongX ? row : to;
        vertex(x0, low, z0, 0, 0, light * .84);
        vertex(x1, low, z1, end - col, 0, light * .84);
        vertex(x1, high, z1, end - col, high - low, light);
        vertex(x0, high, z0, 0, high - low, light);
        quad();
        col = end;
      }
    }
  }
  walls(true);
  walls(false);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  return geometry;
}

export function createTerrainMesh(ground: Terrain) {
  const map = stoneTexture();
  // Keep Blockbench's native grid stable when both surfaces are exactly at Y=0.
  const material = new THREE.MeshBasicMaterial({
    map, vertexColors: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 2
  });
  material.addEventListener('dispose', () => map.dispose());
  const mesh = new THREE.Mesh(terrainGeometry(ground), material);
  mesh.name = 'simple_physics_terrain';
  mesh.position.y = ground.heightY;
  return mesh;
}
