import type { CurveChainScene } from './curve-chain';

/** Mesh-only copies under the original joints. Geometry/materials are borrowed
 * from Blockbench, preserving cube UVs, mirrored faces and animated textures.
 * No source Group/Cube is created, reparented or disposed. */
export class CurveChainMesh {
  readonly groups:Array<{name:string;mesh:any}>=[];
  readonly hiddenBones=new Set<string>();
  constructor(scene:CurveChainScene,groups:Group[]){
    for(const helper of scene.meshHelpers){
      const group=groups.find(g=>g.name===helper.source);
      if(!group?.mesh)continue;
      const mesh:any=new THREE.Group();
      mesh.name=helper.name;
      mesh.fix_position=new THREE.Vector3();
      mesh.fix_rotation=new THREE.Euler(0,0,0,'ZYX');
      for(const child of group.children)if(child instanceof Cube&&child.mesh&&child.export!==false){
        const copy=child.mesh.clone();copy.visible=child.visibility;
        mesh.add(copy);
      }
      group.mesh.add(mesh);this.groups.push({name:helper.name,mesh});this.hiddenBones.add(helper.source);
    }
  }
  display(visible:boolean){for(const group of this.groups)group.mesh.visible=visible;}
  dispose(){for(const group of this.groups)group.mesh.removeFromParent();this.groups.length=0;}
}
