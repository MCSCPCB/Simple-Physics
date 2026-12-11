import type { BakedAnimation } from './bake';

export type BakedGroup = Group & { simple_physics_baked?: boolean };
export type SourceCube = Cube & { simple_physics_source?: boolean };
export const isBakedGroup = (group: Group): boolean => Boolean((group as BakedGroup).simple_physics_baked);
export const isSourceCube = (cube: Cube): boolean => Boolean((cube as SourceCube).simple_physics_source);

const pivot = (v: number[] = [0, 0, 0]): ArrayVector3 => [-v[0], v[1], v[2]];
const rotation = (v: number[] = [0, 0, 0]): ArrayVector3 => [-v[0], -v[1], v[2]];
const directions = ['north', 'south', 'east', 'west', 'up', 'down'] as const;

/** Plan first; all editor mutations must happen inside the caller's animation Undo edit. */
export function prepareBakedGeometry(result: BakedAnimation) {
  const groups = new Map(Group.all.map(group => [group.name, group]));
  const bones = new Map((result.geometry?.bones ?? []).map(bone => [bone.name, bone]));
  const ordered: any[] = [], visiting = new Set<string>(), visited = new Set<string>();
  const visit = (name: string) => {
    if (groups.has(name) || visited.has(name)) return;
    const bone = bones.get(name);
    if (!bone) throw new Error(`烘焙骨骼缺少几何定义：${name}`);
    if (visiting.has(name)) throw new Error(`烘焙骨骼存在循环父级：${name}`);
    visiting.add(name);
    if (bone.parent) visit(bone.parent);
    visiting.delete(name); visited.add(name); ordered.push(bone);
  };
  for (const name of bones.keys()) visit(name);
  for (const name of Object.keys(result.animation.bones)) visit(name);

  // Capture sources before hiding them. Preserve codec order, including previously hidden originals.
  const sources = new Map([...groups].map(([name, group]) => [name,
    (group.children ?? []).filter(child => child instanceof Cube && (child.export !== false || isSourceCube(child))) as Cube[]]));
  const hidden = [...bones.values()].flatMap(bone => {
    if (!Array.isArray(bone.cubes) || bone.cubes.length || !groups.has(bone.name)) return [];
    return (groups.get(bone.name)!.children ?? []).filter(child => child instanceof Cube) as Cube[];
  });
  const elements: OutlinerElement[] = [...hidden];
  const changed = ordered.length > 0 || hidden.length > 0;
  return {
    groups, elements, changed,
    materialize() {
      for (const bone of ordered) {
        const group = new Group({ name: bone.name, origin: pivot(bone.pivot), rotation: rotation(bone.rotation) }) as BakedGroup;
        group.simple_physics_baked = true;
        group.addTo(bone.parent ? groups.get(bone.parent)! : 'root').init();
        groups.set(bone.name, group);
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
      for (const cube of hidden) {
        if (cube.export !== false) (cube as SourceCube).simple_physics_source = true;
        cube.visibility = false; cube.export = false;
      }
      if (changed) Canvas.updateAll();
    }
  };
}
