export const PLUGIN_ID = 'simple_physics';
export const PLUGIN_NAME = '简易物理';
export const PLUGIN_VERSION = '0.2.0';
export const PHYSICS_MODE_ID = 'simple_physics_mode';
export const PHYSICS_SCHEMA_VERSION = 1;

/**
 * 仅在新版 Bedrock 版实体（支持 Molang）下启用本插件
 */
export const SUPPORTED_FORMAT_IDS: readonly string[] = ['bedrock'];

export function isSupportedProject(): boolean {
  if (typeof Project === 'undefined' || !Project) return false;
  const formatId = Project.format?.id ?? (typeof Format !== 'undefined' ? Format?.id : '');
  return SUPPORTED_FORMAT_IDS.includes(formatId);
}

export function isPhysicsModeActive(): boolean {
  return isSupportedProject() && typeof Modes !== 'undefined' && Modes.id === PHYSICS_MODE_ID;
}
