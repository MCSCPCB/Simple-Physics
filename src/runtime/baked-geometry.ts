import type { BakedAnimation } from './bake';

export type BakedGroup = Group & { simple_physics_baked?: boolean };
export type SourceCube = Cube & {
  simple_physics_source?: boolean;
  simple_physics_source_state?: { visibility?: boolean; export?: boolean };
};
export const isBakedGroup = (group: Group): boolean => Boolean((group as BakedGroup).simple_physics_baked);
export const isSourceCube = (cube: Cube): boolean => Boolean((cube as SourceCube).simple_physics_source);

const pivot = (v: number[] = [0, 0, 0]): ArrayVector3 => [-v[0], v[1], v[2]];
const rotation = (v: number[] = [0, 0, 0]): ArrayVector3 => [-v[0], -v[1], v[2]];
const directions = ['north', 'south', 'east', 'west', 'up', 'down'] as const;

let sourceStateProperty: Property | undefined;
function registerSourceState() {
  // A native property participates in project save/load and Undo element snapshots.
  // Register on module load (before projects load), and lazily for embedded/test hosts.
  if (typeof Cube !== 'undefined' && typeof Property !== 'undefined' && !(Cube as any).properties?.simple_physics_source_state) {
    sourceStateProperty = new Property(Cube, 'object', 'simple_physics_source_state', { default: {}, exposed: false });
  }
}
registerSourceState();
export function disposeBakedGeometryProperties(): void {
  sourceStateProperty?.delete();
  sourceStateProperty = undefined;
}

/** Plan first; all editor mutations must happen inside the caller's animation Undo edit. */
export function prepareBakedGeometry(result: BakedAnimation) {
  registerSourceState();
  const groups = new Map(Group.all.map(group => [group.name, group]));
  const bones = new Map((result.geometry?.bones ?? []).map(bone => [bone.name, bone]));
  const sourceNames = new Set(result.sourceGeometry?.bones.map(bone => bone.name) ??
    Group.all.filter(group => !isBakedGroup(group)).map(group => group.name));
  const ordered: any[] = [], visiting = new Set<string>(), visited = new Set<string>();
  const visit = (name: string) => {
    if (visited.has(name)) return;
    if (sourceNames.has(name)) {
      if (!groups.has(name) || isBakedGroup(groups.get(name)!)) throw new Error(`找不到烘焙对应的源骨骼：${name}`);
      return;
    }
    const bone = bones.get(name);
    if (!bone) throw new Error(`烘焙骨骼缺少几何定义：${name}`);
    if (groups.has(name) && !isBakedGroup(groups.get(name)!)) {
      throw new Error(`烘焙辅助骨骼与源分组重名：${name}`);
    }
    if (visiting.has(name)) throw new Error(`烘焙骨骼存在循环父级：${name}`);
    visiting.add(name);
    if (bone.parent) visit(bone.parent);
    visiting.delete(name); visited.add(name); ordered.push(bone);
  };
  for (const name of bones.keys()) visit(name);
  for (const name of Object.keys(result.animation.bones)) visit(name);
  for (const name of result.physicsBones ?? []) visit(name);

  const helpers = Group.all.filter(isBakedGroup);
  const required = new Set(ordered.map(bone => bone.name));
  const stale = helpers.filter(group => !required.has(group.name));
  const removedCubes = helpers.flatMap(group => group.children.filter(child => child instanceof Cube) as Cube[]);
  const affectedAnimations = ((typeof Animator === 'undefined' ? undefined : Animator.animations) ??
    (typeof Animation === 'undefined' ? undefined : (Animation as unknown as typeof BBAnimation).all) ??
    (typeof Animator !== 'undefined' && Animator.selected ? [Animator.selected] : []))
    .filter(animation => stale.some(group => animation.animators[group.uuid]));

  // Capture sources before hiding them. Preserve codec order, including previously hidden originals.
  const sources = new Map([...groups].filter(([,group]) => !isBakedGroup(group)).map(([name, group]) => [name,
    (group.children ?? []).filter(child => child instanceof Cube && (child.export !== false || isSourceCube(child))) as Cube[]]));
  const hidden = [...bones.values()].flatMap(bone => {
    if (!Array.isArray(bone.cubes) || bone.cubes.length || !sourceNames.has(bone.name)) return [];
    return sources.get(bone.name) ?? [];
  });
  const restored = (typeof Cube === 'undefined' ? [] : Cube.all).filter(cube => isSourceCube(cube) && !hidden.includes(cube));
  const elements: OutlinerElement[] = [...new Set([...hidden, ...restored, ...removedCubes])];
  const editedGroups = [...Group.all];
  const changed = ordered.length > 0 || helpers.length > 0 || hidden.length > 0 || restored.length > 0;
  const undoAspects: UndoAspects = changed ? { outliner: true, elements, groups: editedGroups } : {};
  return {
    groups, elements, changed, undoAspects, affectedAnimations,
    materialize() {
      for (const bone of ordered) {
        // Keep UUIDs for retained helpers so existing native animation bindings survive.
        let group = groups.get(bone.name) as BakedGroup | undefined;
        if (!group) {
          group = new Group({ name: bone.name }) as BakedGroup;
          group.simple_physics_baked = true;
          group.addTo(bone.parent ? groups.get(bone.parent)! : 'root').init();
          editedGroups.push(group);
          groups.set(bone.name, group);
        } else {
          group.addTo(bone.parent ? groups.get(bone.parent)! : 'root');
        }
        group.origin = pivot(bone.pivot);
        group.rotation = rotation(bone.rotation);
        group.simple_physics_baked = true;
        const source = result.cubeSources?.[bone.name];
        const native = source ? sources.get(source.bone)?.[source.cube] : undefined;
        for (const data of bone.cubes ?? []) {
          const from: ArrayVector3 = [-(data.origin[0] + data.size[0]), data.origin[1], data.origin[2]];
          const cube = new Cube({
            name: native?.name || bone.name, autouv: 0, from,
            to: from.map((n, i) => n + data.size[i]) as ArrayVector3,
            origin: pivot(data.pivot), rotation: rotation(data.rotation),
            inflate: data.inflate ?? bone.inflate ?? 0, mirror_uv: data.mirror ?? bone.mirror ?? false,
            box_uv: Array.isArray(data.uv), uv_offset: Array.isArray(data.uv) ? data.uv : [0, 0]
          });
          for (const key of directions) {
            const original = native?.faces[source?.faces[key] ?? key];
            const face = data.uv?.[key];
            // Native CubeFace uses null for an omitted face; older declarations omit null.
            if (!cube.box_uv && !face) { cube.faces[key].extend({texture:null} as any); continue; }
            const fallback = typeof Texture === 'undefined' ? false : Texture.getDefault()?.uuid ?? false;
            const options: any = { texture: original ? original.texture : fallback,
              material_name: face?.material_instance ?? (original as any)?.material_name ?? bone.material ?? '' };
            if (face) {
              const horizontal = key === 'east' || key === 'west' ? 2 : 0;
              const vertical = key === 'up' || key === 'down' ? 2 : 1;
              const [u, v] = face.uv, [w, h] = face.uv_size ?? [data.size[horizontal], data.size[vertical]];
              options.uv = key === 'up' || key === 'down' ? [u + w, v + h, u, v] : [u, v, u + w, v + h];
              options.rotation = face.uv_rotation ?? 0;
            }
            cube.faces[key].extend(options);
          }
          elements.push(cube);
          cube.addTo(group).init();
        }
      }
      for (const cube of removedCubes) cube.remove();
      // Preserve user/source groups parented under an obsolete helper.
      for (const group of stale) {
        let parent = group.parent;
        while (parent instanceof Group && stale.includes(parent)) parent = parent.parent;
        for (const child of [...group.children]) if (!(child instanceof Group && stale.includes(child))) child.addTo(parent);
      }
      // Native removal also cleans each animation's animator and the visible timeline.
      // Children first: Group.remove(false) must not create a nested Undo transaction.
      const depth = (group: Group): number => group.parent instanceof Group ? 1 + depth(group.parent) : 0;
      for (const group of [...stale].sort((a,b) => depth(b) - depth(a))) {
        group.remove(false);
        groups.delete(group.name);
      }
      for (const cube of restored as SourceCube[]) {
        const previous = cube.simple_physics_source_state;
        // Older bakes only marked exportable sources, without remembering visibility.
        cube.visibility = previous?.visibility ?? true;
        cube.export = previous?.export ?? true;
        cube.simple_physics_source = false;
        cube.simple_physics_source_state = {};
      }
      for (const cube of hidden) {
        if (!isSourceCube(cube)) {
          (cube as SourceCube).simple_physics_source_state = { visibility: cube.visibility, export: cube.export };
        }
        (cube as SourceCube).simple_physics_source = true;
        cube.visibility = false; cube.export = false;
      }
      // The ending snapshot must omit deleted nodes, while retaining the same live lists on failure.
      elements.splice(0, elements.length, ...elements.filter(element => !removedCubes.includes(element as Cube)));
      editedGroups.splice(0, editedGroups.length, ...editedGroups.filter(group => !stale.includes(group)));
      if (changed) Canvas.updateAll();
    }
  };
}
