import { test } from 'node:test';
import './deformable.test';
import './deformable-attachments.test';
import './surface-collision.test';
import './collision-inheritance.test';
import './preview-ui.test';
import './terrain-preview.test';
import './interactions.test';
import './dynamic-inputs.test';
import './authoring.test';
import './export.test';
import './performance.test';
import './curve-chain.test';
import './reference-specialties.test';
import assert from 'node:assert/strict';
import { createDefaultProjectDocument, createDefaultGroupPhysics, createConstraintObject } from '../src/presets/physics-presets';
import { normalizeDocument, remapDocument } from '../src/state/document';
import { SimulationClock } from '../src/state/clock';
import { createRigidScene, simulateRigidScene, compileRigidScene } from '../src/runtime/rigid';
import { collisionShapes } from '../src/runtime/collision-shapes';
import { isTerrainBlockSolid, terrainSurfaceBlock } from '../src/runtime/terrain';
import { objectQuaternion, objectRotation } from '../src/runtime/viewport';
import { boneFrames, toWorld, quaternionEuler } from '../src/runtime/ragdoll/rig.js';
import { add, rotate } from '../src/runtime/ragdoll/core/math.mjs';
import { PhysicsStore } from '../src/state/store';
import { defaultConfigStorageHook } from '../src/hooks/config-storage';
import { posesFor, ragdollFixture } from './performance-fixtures';

test('RAF catch-up retains every physics tick but draws only the final pose',()=>{
  const clock=new SimulationClock(),draw:boolean[]=[];
  clock.advance(.1,1,(_,__,render)=>draw.push(render));
  assert.deepEqual(draw,[false,false,false,false,false,true]);
  assert.equal(clock.frame,6);
});

function fixture(two = false) {
  const document = createDefaultProjectDocument();
  document.world.virtualGround.enabled = false;
  document.groups.a = createDefaultGroupPhysics('a');
  document.groups.a.rigidBody.enabled = true;
  document.groups.a.rigidBody.dampingTranslation = 0;
  document.groups.a.rigidBody.dampingRotation = 0;
  const geometry: any = { description: { identifier: 'geometry.test', texture_width: 16, texture_height: 16 }, bones: [
    { name: 'body', pivot: [0, 24, 0], cubes: [{ origin: [-2, 22, -2], size: [4, 4, 4], uv: [0, 0] }] }
  ] };
  if (two) {
    document.groups.b = createDefaultGroupPhysics('b'); document.groups.b.rigidBody.enabled = true;
    geometry.bones.push({ name: 'arm', parent: 'body', pivot: [2, 24, 0], rotation: [0, 0, 30], cubes: [{ origin: [2, 20, -1], size: [2, 4, 2], uv: [0, 0] }] });
  }
  const bindings = geometry.bones.map((b: any, i: number) => ({ uuid: i ? 'b' : 'a', name: b.name, path: JSON.stringify(i ? ['body', b.name] : [b.name]) }));
  document.bindings = Object.fromEntries(bindings.map((b: any) => [b.uuid, { name: b.name, path: b.path }]));
  const frames = boneFrames(geometry);
  const poses = Object.fromEntries(geometry.bones.map((b: any) => {
    const position = toWorld(frames.get(b.name), b.pivot), rotation = quaternionEuler(frames.get(b.name).q);
    return [b.name, { t: { x: position[0], y: position[1], z: position[2] },
      r: { x: rotation[0], y: rotation[1], z: rotation[2] }, s: { x: 1, y: 1, z: 1 } }];
  }));
  return { document, geometry, bindings, poses };
}
const near = (a: number, b: number, tolerance = 1e-8) => assert.ok(Math.abs(a - b) <= tolerance, `${a} != ${b}`);

test('import validation clones nested fields and rejects future schemas/non-finite values', () => {
  const f = fixture();
  const d = normalizeDocument(f.document);
  d.groups.a.cloth.stiffness.bending = 99;
  assert.notEqual(f.document.groups.a.cloth.stiffness.bending, 99);
  assert.throws(() => normalizeDocument({ ...f.document, schemaVersion: 999 }), /版本/);
  f.document.groups.a.rigidBody.mass = NaN;
  assert.throws(() => normalizeDocument(f.document), /有限数值/);
});
test('portable configuration remaps all bone references and rejects ambiguous names', () => {
  const f = fixture(true);
  f.document.virtualObjects.push(createConstraintObject('joint', 'joint', 'hinge', 'a', 'b'));
  f.document.groups.b.cloth.edgePins.targetGroupUuid = 'a';
  const copy = remapDocument(f.document, f.bindings.map((b: any) => ({ ...b, uuid: 'new_' + b.uuid })));
  assert.equal((copy.virtualObjects[0] as any).objectBUuid, 'new_b');
  assert.equal(copy.groups.new_b.cloth.edgePins.targetGroupUuid, 'new_a');
  assert.throws(() => remapDocument(f.document, [{ uuid: 'x', name: 'body', path: 'one' }, { uuid: 'y', name: 'body', path: 'two' }]), /唯一匹配/);
});
test('clock speed, single step, pause/resume and fractional RAF accumulation stay monotonic', () => {
  const clock = new SimulationClock(), times: number[] = [];
  const run = (_dt: number, time: number) => times.push(time);
  for (let i = 0; i < 10; i++) clock.advance(0.05, 2, run);
  near(clock.time, 1);
  clock.tick(run);
  near(clock.time, 1 + 1 / 60);
  for (let i = 1; i < times.length; i++) assert.ok(times[i] > times[i - 1]);
  clock.reset();
  for (let i = 0; i < 144; i++) clock.advance(1 / 144, 1, run);
  assert.equal(clock.frame, 60);
});
test('free fall obeys gravity and exported program executes identically to preview', () => {
  const f = fixture(), scene = createRigidScene(f.document, f.geometry, f.bindings);
  const compiled = compileRigidScene(scene, 'test');
  const a = simulateRigidScene(scene, f.poses), b = simulateRigidScene(scene, f.poses, compiled);
  const initialY = a.scope.v.b0y;
  for (let i = 0; i < 60; i++) { a.step(1 / 60); b.step(1 / 60); }
  near(a.scope.v.b0vy, -9.81, 1e-6);
  assert.ok(a.scope.v.b0y < initialY - 4.8 && a.scope.v.b0y > initialY - 5.2);
  for (const key of ['b0x', 'b0y', 'b0z', 'b0qx', 'b0qy', 'b0qz', 'b0qw', 'out0py']) near(a.scope.v[key], b.scope.v[key], 1e-7);
  for (const text of [...compiled.initializeSources, ...compiled.frameSources]) assert.ok(text.length < 65536);
  assert.ok(!JSON.stringify(compiled.animation()).includes('NaN'));
});
test('static gravity vectors and time scale reach the generated solver without script input', () => {
  const f = fixture(); f.document.world.gravity = [4, 0, 0]; f.document.world.timeScale = 0.5;
  const scene = createRigidScene(f.document, f.geometry, f.bindings), s = simulateRigidScene(scene, f.poses);
  for (let i = 0; i < 60; i++) s.step(1 / 60);
  near(s.scope.v.b0vx, 2, 1e-6);
  near(s.scope.v.b0vy, 0, 1e-6);
});
test('editor collider bounds use the same nested bone frames, compound merge, and margin as the solver', () => {
  const f = fixture(true), owners = new Set(['body']);
  const shapes = collisionShapes(f.geometry, 'body', owners, false);
  assert.equal(shapes.length, 2);
  assert.ok(shapes.every(shape => shape.size.every((n: number) => n > 0)));
  const expanded = collisionShapes(f.geometry, 'body', owners, false, 1);
  assert.deepEqual(expanded.map(shape => shape.size), shapes.map(shape => shape.size.map((n: number) => n + 2)));
  const merged = collisionShapes(f.geometry, 'body', owners, true);
  assert.equal(merged.length, 1);
  assert.ok(merged[0].size[0] >= shapes[0].size[0]);
});

test('two-body hinge uses one world anchor in both bone frames and stays finite', () => {
  const f = fixture(true), joint = createConstraintObject('j', 'hinge', 'hinge', 'a', 'b');
  joint.position = [-2, 24, 0];
  joint.angularLimits.y.enabled = true; joint.angularLimits.y.lower = -30; joint.angularLimits.y.upper = 30;
  f.document.virtualObjects.push(joint);
  const scene = createRigidScene(f.document, f.geometry, f.bindings), s = simulateRigidScene(scene, f.poses);
  for (let i = 0; i < 120; i++) s.step(1 / 60);
  for (const t of s.transforms()) for (const value of [...t.position, ...t.rotation]) assert.ok(Number.isFinite(value));
  assert.equal(scene.rig.joints.length, 1);
  assert.equal(scene.rig.shapePairs.length, 0);
  const state = s.scope.v, j = scene.rig.joints[0];
  const end = (i: number, anchor: number[]) => add(
    ['x', 'y', 'z'].map(k => state[`b${i}${k}`]),
    rotate(['x', 'y', 'z', 'w'].map(k => state[`b${i}q${k}`]), anchor));
  const a = end(j.a, j.anchorA), b = end(j.b, j.anchorB);
  assert.ok(Math.hypot(...a.map((v: number, i: number) => v - b[i])) < 0.05);
});
test('ground contact settles a body; removing the ground wakes it', () => {
  const f = fixture(); f.document.world.virtualGround.enabled = true;
  f.document.world.virtualGround.bounciness = 0;
  f.document.groups.a.rigidBody.useDeactivation = true;
  f.document.groups.a.rigidBody.dampingTranslation = 0.1;
  const scene = createRigidScene(f.document, f.geometry, f.bindings), s = simulateRigidScene(scene, f.poses);
  for (let i = 0; i < 600; i++) s.step(1 / 60);
  assert.ok(s.scope.v.sleep > 0);
  assert.ok(s.scope.v.b0y > 0 && s.scope.v.b0y < 0.3);
  scene.document.world.virtualGround.enabled = false;
  const y = s.scope.v.b0y;
  for (let i = 0; i < 120; i++) s.step(1 / 60);
  assert.ok(s.scope.v.b0y < y - 1);
});
test('contacting ragdoll bodies naturally sleep in preview and export, then wake when support disappears', () => {
  const f = ragdollFixture(); f.document.world.useGravity = true;
  const scene = f.scene(), ticks = scene.rig.simulation.sleep.seconds * scene.rig.simulation.frequency;
  const sims = [simulateRigidScene(scene, f.poses), simulateRigidScene(scene, f.poses, compileRigidScene(scene, 'sleep'))];
  for (let frame = 0; frame < 600 && sims.some(s => s.scope.v.sleep < ticks); frame++) {
    for (const s of sims) s.step(1 / 60);
  }
  for (const s of sims) {
    assert.equal(s.scope.v.sleep, ticks, 'resting contacts must not repeatedly reset the quiet countdown');
    assert.equal(s.scope.v.recovery_blocked, 0, 'emergency suspension is not natural sleep');
  }
  for (let frame = 0; frame < 120; frame++) for (const s of sims) {
    s.step(1 / 60);
    assert.equal(s.scope.v.sleep, ticks);
    assert.equal(s.scope.v.recovery_blocked, 0);
  }
  for (let i = 0; i < scene.rig.bodies.length; i++) {
    for (const key of ['x', 'y', 'z', 'qx', 'qy', 'qz', 'qw']) near(sims[0].scope.v[`b${i}${key}`], sims[1].scope.v[`b${i}${key}`]);
  }
  const heights = sims.map(s => s.scope.v.b0y);
  scene.document.world.virtualGround.enabled = false;
  for (let frame = 0; frame < 90; frame++) for (const s of sims) s.step(1 / 60);
  sims.forEach((s, i) => {
    assert.equal(s.scope.v.sleep, 0);
    assert.ok(s.scope.v.b0y < heights[i] - 1);
  });
});
test('joints transmit support for sleep without lending it to unrelated falling bodies', () => {
  for (const passive of [false, true]) {
    const f = fixture(true); f.document.world.virtualGround.enabled = !passive;
    f.geometry.bones = [
      { name: 'body', pivot: [0, 2, 0], cubes: [{ origin: [-4, 0, -4], size: [8, 4, 8], uv: [0, 0] }] },
      { name: 'arm', parent: 'body', pivot: [0, 9, 0], cubes: [{ origin: [-1, 8, -1], size: [2, 2, 2], uv: [0, 0] }] },
      { name: 'free', pivot: [64, 1600, 0], cubes: [{ origin: [63, 1599, -1], size: [2, 2, 2], uv: [0, 0] }] }
    ];
    f.document.groups.c = createDefaultGroupPhysics('c'); f.document.groups.c.rigidBody.enabled = true;
    f.bindings.push({ uuid: 'c', name: 'free', path: '["free"]' });
    for (const group of Object.values(f.document.groups)) group.rigidBody.useDeactivation = true;
    // Even a very generous speed threshold cannot make an unsupported body sleep.
    f.document.groups.c.rigidBody.deactivateLinearVelocity = 100;
    if (passive) {
      f.document.groups.a.rigidBody.type = 'passive';
      f.document.groups.a.rigidBody.animated = true;
    }
    const joint = createConstraintObject('support', 'support', 'fixed', 'a', 'b');
    joint.position = [0, 4, 0]; f.document.virtualObjects.push(joint);
    const poses = posesFor(f.geometry), scene = createRigidScene(f.document, f.geometry, f.bindings);
    const s = simulateRigidScene(scene, poses, compileRigidScene(scene, 'joint_support'));
    for (let frame = 0; frame < 120; frame++) s.step(1 / 60);
    assert.equal(s.scope.v.body_support1, 0, 'the raised body has no direct contact');
    assert.equal(s.scope.v.body_sleep1, 20, 'its joint carries support from the base');
    assert.equal(s.scope.v.body_sleep2, 0, 'the unrelated free body must keep falling');
    assert.equal(s.scope.v.recovery_blocked, 0);
    if (passive) {
      for (let frame = 1; frame <= 20; frame++) { poses.body.t.x = frame * .2; s.step(1 / 60); }
      assert.equal(s.scope.v.body_sleep1, 0);
      assert.ok(s.scope.v.b1x > .02, 'moving the anchor wakes and moves the raised body');
    } else {
      const height = s.scope.v.b1y;
      scene.document.world.virtualGround.enabled = false;
      for (let frame = 0; frame < 90; frame++) s.step(1 / 60);
      assert.equal(s.scope.v.body_sleep1, 0);
      assert.ok(s.scope.v.b1y < height - 1);
    }
  }
});
test('a moving body still wakes a sleeping body on contact', () => {
  const f = fixture(true); f.document.world.virtualGround.enabled = true;
  f.geometry.bones = [
    { name: 'body', pivot: [0, 2, 0], cubes: [{ origin: [-2, 0, -2], size: [4, 4, 4], uv: [0, 0] }] },
    { name: 'arm', pivot: [16, 2, 0], cubes: [{ origin: [14, 0, -2], size: [4, 4, 4], uv: [0, 0] }] }
  ];
  for (const group of Object.values(f.document.groups)) {
    group.rigidBody.useDeactivation = true; group.rigidBody.friction = 0;
  }
  const scene = createRigidScene(f.document, f.geometry, f.bindings);
  const s = simulateRigidScene(scene, posesFor(f.geometry), compileRigidScene(scene, 'collision_wake'));
  for (let frame = 0; frame < 120; frame++) s.step(1 / 60);
  assert.equal(s.scope.v.body_sleep0, 20); assert.equal(s.scope.v.body_sleep1, 20);
  const x = s.scope.v.b0x; s.scope.v.b1vx = -2;
  let woke = false;
  for (let frame = 0; frame < 60; frame++) {
    s.step(1 / 60);
    for (const transform of s.transforms()) for (const value of [...transform.position, ...transform.rotation]) assert.ok(Number.isFinite(value));
    woke ||= s.scope.v.body_sleep0 < 20;
  }
  assert.ok(woke, 'contact must still wake a fully sleeping body');
  assert.ok(s.scope.v.b0x < x - .1, 'the impact must transmit motion');
});
test('unsupported components and conflicting ownership fail explicitly', () => {
  const f = fixture();
  f.document.groups.a.cloth.enabled = true;
  assert.throws(() => createRigidScene(f.document, f.geometry, f.bindings), /一种模拟组件/);
  f.document.groups.a.cloth.enabled = false;
  f.document.groups.a.rigidBody.collisionShape = 'convex_hull';
  assert.throws(() => createRigidScene(f.document, f.geometry, f.bindings), /请选择盒体/);
});
test('virtual ground at a fractional block height matches the displayed height', () => {
  const f = fixture(); f.document.world.virtualGround.enabled = true;
  f.document.world.virtualGround.heightY = 5; f.document.world.virtualGround.bounciness = 0;
  const scene = createRigidScene(f.document, f.geometry, f.bindings), s = simulateRigidScene(scene, f.poses);
  for (let i = 0; i < 360; i++) s.step(1 / 60);
  near(s.scope.v.b0y * 16, 7, 0.15);
});
test('seeded terrain uses deterministic, whole-block heights shared by preview and collision queries', () => {
  const ground = createDefaultProjectDocument().world.virtualGround;
  ground.enabled = true; ground.mode = 'terrain'; ground.heightY = 5;
  Object.assign(ground.terrain, { seed: 732, amplitude: 12, scale: 5, roughness: .45 });
  const first = Array.from({ length: 64 }, (_, i) => terrainSurfaceBlock(ground, i % 8 - 4, Math.floor(i / 8) - 4));
  assert.deepEqual(first, Array.from({ length: 64 }, (_, i) => terrainSurfaceBlock(ground, i % 8 - 4, Math.floor(i / 8) - 4)));
  assert.ok(new Set(first).size > 1);
  assert.ok(first.every(Number.isInteger));
  const x = -2, z = 4, surface = terrainSurfaceBlock(ground, x, z), offset = -ground.heightY / 16;
  const relativeQueryY = (block: number) => block + .5 - offset;
  assert.equal(isTerrainBlockSolid(ground, x, relativeQueryY(surface - 1), -z, offset), true);
  assert.equal(isTerrainBlockSolid(ground, x, relativeQueryY(surface), -z, offset), false);
});
test('rigid contacts land on the model-side block at the centered grid coordinates', () => {
  const f = fixture(), g = f.document.world.virtualGround;
  Object.assign(g, { enabled: true, mode: 'terrain', heightY: -96, bounciness: 0 });
  Object.assign(g.terrain, { seed: 732, amplitude: 12, scale: 5, roughness: .45 });
  // Model Z=+32 has a roof at Y=0, while Z=-32 is two blocks lower.
  assert.equal(terrainSurfaceBlock(g, 0, 2), 6);
  assert.equal(terrainSurfaceBlock(g, 0, -2), 4);
  f.poses.body.t.z = 32;
  const sim = simulateRigidScene(createRigidScene(f.document, f.geometry, f.bindings), f.poses);
  near(sim.scope.v.b0z * 16, -32);
  for (let i = 0; i < 240; i++) sim.step(1 / 60);
  near(sim.scope.v.b0y * 16, 2, .15);
  assert.equal(Math.floor(sim.scope.v.b0z + sim.scope.v.oz), -2);
  near(sim.scope.v.ox, .5);
  near(sim.scope.v.oz, .5);
});
test('viewport Euler conversion is inverse to the physics object rotation convention', () => {
  class Quaternion { constructor(public x: number, public y: number, public z: number, public w: number) {} }
  (globalThis as any).THREE = { Quaternion };
  try {
    for (const source of [[0, 0, 0], [15, -25, 35], [-70, 20, 0]]) {
      const rotation = objectRotation(objectQuaternion(source as any));
      rotation.forEach((value, axis) => near(value, source[axis], 1e-7));
    }
  } finally { delete (globalThis as any).THREE; }
});
test('project lifecycle: exact pre-edit undo, background restores, deleted groups, and close', () => {
  class MockGroup {
    static all: any[] = [];
    static first_selected: any = null;
    uuid: string; name = 'body'; parent = 'root'; children: any[] = [];
    constructor(id: string) { this.uuid = id; }
  }
  const a = { uuid: 'project_a', saved: true, format: { id: 'bedrock' } };
  const b = { uuid: 'project_b', saved: true, format: { id: 'bedrock' } };
  Object.assign(globalThis, { Group: MockGroup, Project: a, ModelProject: { all: [a, b] }, Cube: class {},
    Blockbench: { showMessageBox: (value: any) => { throw new Error(value.message); } } });
  const store = new PhysicsStore();
  MockGroup.all = [new MockGroup('a')];
  store.syncFromBlockbenchProject();
  const saves: any[] = [];
  (globalThis as any).Undo = {
    initEdit: () => saves.push({ before: store.getUndoSnapshot() }),
    finishEdit: () => { saves.at(-1).after = store.getUndoSnapshot(); }
  };
  store.toggleGroupComponent('a', 'rigid_body');
  assert.equal(a.saved, false);
  assert.equal(saves[0].before.groups.a?.rigidBody.enabled ?? false, false);
  assert.equal(saves[0].after.groups.a.rigidBody.enabled, true);
  store.state.document.groups.a.rigidBody.mass = 3;
  store.notifyDocumentChanged();
  assert.equal(saves[1].before.groups.a.rigidBody.mass, 1);
  store.restoreDocument(saves[1].before);
  assert.equal(store.state.document.groups.a.rigidBody.mass, 1);
  const bbmodel: any = {};
  defaultConfigStorageHook.onSaveWithBbmodel({ bbmodel, document: store.getDocumentSnapshot() });
  assert.equal(bbmodel.simple_physics.groups.a.rigidBody.enabled, true);
  const duplicate: any = new MockGroup('copy');
  duplicate.simple_physics = structuredClone((MockGroup.all[0] as any).simple_physics);
  MockGroup.all.push(duplicate); store.refreshGroupsAndSelection();
  assert.equal(store.state.document.groups.copy.groupUuid, 'copy');
  assert.equal(store.state.document.groups.copy.rigidBody.enabled, true);
  MockGroup.all = [duplicate]; store.refreshGroupsAndSelection();
  const missingSnapshot=store.getDocumentSnapshot();
  assert.equal(missingSnapshot.groups.a.rigidBody.enabled,true,'active missing sources must reach validation, not silently disappear');
  assert.throws(()=>createRigidScene(missingSnapshot,{bones:[{name:'body'}]},store.getBoneBindings()),/骨骼已不存在/);
  assert.equal(store.state.document.groups.a.rigidBody.enabled, true);
  (globalThis as any).Project = b; MockGroup.all = [];
  store.syncFromBlockbenchProject();
  store.restoreDocument(bbmodel.simple_physics, a.uuid);
  assert.equal(Object.keys(store.state.document.groups).length, 0);
  store.releaseProject(a.uuid);
  store.restoreDocument(bbmodel.simple_physics, a.uuid);
  assert.equal(store.hasProject(a.uuid), false);
  store.dispose();
  for (const key of ['Group', 'Project', 'ModelProject', 'Cube', 'Blockbench', 'Undo']) delete (globalThis as any)[key];
});
