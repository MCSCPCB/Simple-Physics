// Constants and stable part-name hashing from Simple-Ragdoll's API contract.
// No behavior-pack script is bundled or required by exported resource packs.
export const INPUT_ANIMATION = 'animation.simple_ragdoll.input';
export const MAX_TERRAIN_BOXES = 64;
export const MAX_MOTIONS = 32;
export const MAX_FORCES = 16;
export const MAX_PROPERTIES = 33;
export const MAX_JOINTS = 64;
export const MAX_LIQUIDS = 16;
export const PROPERTY_FIELDS = ['mass', 'friction', 'restitution', 'linearDamping', 'angularDamping'];
export const MOTION_FIELDS = ['seq', 'kind', 'part', 'linear', 'x', 'y', 'z', 'angular', 'ax', 'ay', 'az', 'point', 'px', 'py', 'pz', 'rotation', 'qx', 'qy', 'qz', 'qw'];
export const FORCE_FIELDS = ['part', 'x', 'y', 'z', 'point', 'px', 'py', 'pz', 'ax', 'ay', 'az'];
export const BP_API_METHODS = ['applyImpulse', 'setVelocity', 'setForce', 'setTransform', 'setProperties', 'setJointsEnabled', 'setTerrain', 'setEnvironment'];
export function partKey(name) {
  if (name === undefined) return 0;
  if (typeof name !== 'string' || !name.length) throw new TypeError('part');
  let hash = 2166136261;
  for (let i = 0; i < name.length; i++) hash = Math.imul(hash ^ name.charCodeAt(i), 16777619);
  return (hash >>> 0) % 16777215 + 1;
}
