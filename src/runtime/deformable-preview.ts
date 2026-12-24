import { displayTiles, type DeformableScene } from './deformable-geometry';
import { isSourceCube } from './baked-geometry';

// A diagonal chart has many short rectangles but only two possible
// materials. Batch their front/back faces into one mesh, two draw groups.
function stripGeometry(pieces:any[],pivot:number[]) {
  const geometry=new THREE.BufferGeometry(),positions:number[]=[],normals:number[]=[],indices:number[]=[];
  for(const sign of [1,-1])for(const {origin,size} of pieces){
    const start=positions.length/3;
    for(const k of [0,1,2,3]){
      positions.push(pivot[0]-origin[0]-(sign>0?1-k%2:k%2)*size[0],
        origin[1]+(k<2?size[1]:0)-pivot[1],origin[2]+(sign>0?size[2]:0)-pivot[2]);
      normals.push(0,0,sign);
    }
    for(const j of [0,2,1,2,3,1])indices.push(start+j);
  }
  geometry.setAttribute('position',new THREE.BufferAttribute(new Float32Array(positions),3));
  geometry.setAttribute('normal',new THREE.BufferAttribute(new Float32Array(normals),3));
  geometry.setAttribute('uv',new THREE.BufferAttribute(new Float32Array(pieces.length*16),2));
  geometry.setIndex(indices);
  return geometry;
}

/** Render-only helpers. Never constructs Group/Cube or touches Project.elements. */
export class DeformableMesh {
  readonly groups:Array<{name:string;mesh:any}>=[];
  readonly container = new THREE.Group();
  readonly colliders = new THREE.Group();
  readonly pins:THREE.Points;
  readonly subdivisions:THREE.LineSegments;
  private colliderMeshes:THREE.LineSegments[]=[];
  private debugMaterials:THREE.Material[]=[];
  private geometries:THREE.BufferGeometry[]=[];
  private fallback:THREE.Material|null=null;
  private animatedUVs:Array<()=>void>=[];
  constructor(scene:DeformableScene,root:THREE.Object3D) {
    this.container.name='simple_physics_deform_preview';
    const cubes=new Map(scene.sourceGeometry.bones.map(b=>{
      const uuid=scene.bindings.find(binding=>binding.name===b.name)?.uuid;
      const group=Group.all.find(g=>uuid?g.uuid===uuid:g.name===b.name);
      // Bedrock's codec emits direct exportable Cube children in this order.
      return [b.name,group?.children.filter(child=>child instanceof Cube&&(child.export!==false||isSourceCube(child))) as Cube[]??[]];
    }));
    for(const tile of displayTiles(scene)) {
      let parent:THREE.Object3D=this.container;
      tile.bones.forEach((name,i)=>{
        const mesh:any=new THREE.Group();
        mesh.name=name;
        mesh.fix_position=new THREE.Vector3(...(i===0?[-tile.pivot[0],tile.pivot[1],tile.pivot[2]]:[0,0,0]) as [number,number,number]);
        mesh.fix_rotation=new THREE.Euler(0,0,0,'ZYX');
        mesh.position.copy(mesh.fix_position);mesh.rotation.copy(mesh.fix_rotation);
        parent.add(mesh);parent=mesh;this.groups.push({name,mesh});
      });
      const {cube,pieces}=tile,count=pieces.length;
      const geometry=tile.split?stripGeometry(pieces,tile.pivot):new THREE.BoxGeometry(...cube.size as [number,number,number]);
      geometry.setAttribute('highlight',new THREE.BufferAttribute(new Uint8Array(geometry.getAttribute('position').count),1));
      geometry.clearGroups();
      const uv=geometry.getAttribute('uv') as THREE.BufferAttribute;
      const indices:number[]=[],materials:THREE.Material[]=[];
      const faces=tile.split?['south','north']:['east','west','up','down','south','north'];
      faces.forEach((name,i)=>{
        if(!pieces[0].uv[name])return;
        const source=tile.source,native=source?cubes.get(source.bone)?.[source.cube]:undefined;
        const nativeFace=native?.faces[source?.faces[name] as keyof Cube['faces']];
        if(nativeFace?.texture===null)return;
        const texture:any=nativeFace?.getTexture()||Texture.getDefault();
        const material=texture?.getMaterial()??(this.fallback??=new THREE.MeshLambertMaterial({color:0xaec9dc,side:THREE.DoubleSide}));
        let materialIndex=materials.indexOf(material);
        if(materialIndex<0){materialIndex=materials.length;materials.push(material);}
        geometry.addGroup(indices.length,6*count,materialIndex);
        // Match Blockbench updateFaces: omit unused faces from the actual
        // index buffer. Groups alone do not mask single-material draws.
        const original=geometry.getIndex()!;
        for(let j=0;j<6*count;j++)indices.push(original.getX(i*6*count+j));
        const perTexture=typeof Format!=='undefined'&&Format.per_texture_uv_size;
        const width=perTexture&&texture?texture.getUVWidth():scene.geometry.description.texture_width??64;
        const height=perTexture&&texture?texture.getUVHeight():scene.geometry.description.texture_height??64;
        const coords=pieces.flatMap(piece=>{
          const face=piece.uv[name];
          let [u,v]=face.uv,[w,h]=face.uv_size;
          if(name==='up'||name==='down'){u+=w;v+=h;w=-w;h=-h;}
          let corners=[[u/width,1-v/height],[(u+w)/width,1-v/height],[u/width,1-(v+h)/height],[(u+w)/width,1-(v+h)/height]];
          for(let rotation=face.uv_rotation??0;rotation>0;rotation-=90)corners=[corners[2],corners[0],corners[3],corners[1]];
          return corners;
        });
        const updateUV=()=>{
          const frames=texture?.frameCount||1,current=texture?.currentFrame||0;
          coords.forEach((c,j)=>uv.setXY(i*4*count+j,c[0],1-(1-c[1]+current)/frames));
          uv.needsUpdate=true;
        };
        updateUV();
        if(texture?.frameCount>1)this.animatedUVs.push(updateUV);
      });
      geometry.setIndex(indices);
      uv.needsUpdate=true;
      const mesh=new THREE.Mesh(geometry,materials);
      if(!tile.split)mesh.position.set(-(cube.origin[0]+cube.size[0]/2-tile.pivot[0]),
        cube.origin[1]+cube.size[1]/2-tile.pivot[1],cube.origin[2]+cube.size[2]/2-tile.pivot[2]);
      mesh.frustumCulled=false;parent.add(mesh);this.geometries.push(geometry);
    }
    const lineMaterial=new THREE.LineBasicMaterial({color:0xe8ad62,depthTest:false});
    const pointMaterial=new THREE.PointsMaterial({color:0xffdf67,size:.6,depthTest:false});
    this.debugMaterials.push(lineMaterial,pointMaterial);
    scene.colliders.forEach(collider=>{
      const box=collider.kind==='sphere'||collider.kind==='capsule'?new THREE.SphereGeometry(.5,16,12):new THREE.BoxGeometry(1,1,1);
      if(collider.kind==='capsule'){
        const positions=box.getAttribute('position'),r=collider.half[0],h=collider.half[1],length=Math.max(0,h-r);
        for(let i=0;i<positions.count;i++)positions.setY(i,(positions.getY(i)*r+(positions.getY(i)>0?length:-length)*.5)/h);
      }
      const edges=new THREE.EdgesGeometry(box);box.dispose();
      this.geometries.push(edges);
      const wire=new THREE.LineSegments(edges,lineMaterial);wire.matrixAutoUpdate=false;wire.frustumCulled=false;
      this.colliders.add(wire);this.colliderMeshes.push(wire);
    });
    const pinGeometry=new THREE.BufferGeometry();
    pinGeometry.setAttribute('position',new THREE.BufferAttribute(new Float32Array(scene.points.filter(p=>p.pin>0).length*3),3));
    this.geometries.push(pinGeometry);this.pins=new THREE.Points(pinGeometry,pointMaterial);this.pins.frustumCulled=false;
    const wireGeometry=new THREE.BufferGeometry(),wireMaterial=new THREE.LineBasicMaterial({color:0x68d7ef,depthTest:false,transparent:true,opacity:.55});
    wireGeometry.setAttribute('position',new THREE.BufferAttribute(new Float32Array((scene.links.length+scene.stitches.length)*6),3));
    this.geometries.push(wireGeometry);this.debugMaterials.push(wireMaterial);
    this.subdivisions=new THREE.LineSegments(wireGeometry,wireMaterial);this.subdivisions.frustumCulled=false;
    root.add(this.container,this.colliders,this.pins,this.subdivisions);
  }
  updateDebug(scene:DeformableScene,v:Record<string,any>){
    this.animatedUVs.forEach(update=>update());
    if(this.colliders.visible)this.colliderMeshes.forEach((mesh,i)=>{
      const cy=v.dcy,sy=v.dsy,position=[v[`dct${i}x`]-v.doriginx,v[`dct${i}y`]-v.doriginy,v[`dct${i}z`]-v.doriginz];
      const center=[-cy*position[0]-sy*position[2],position[1],sy*position[0]-cy*position[2]];
      const columns=[0,1,2].map(j=>{
        const x=v[`dcr${i}0${j}`],y=v[`dcr${i}1${j}`],z=v[`dcr${i}2${j}`],s=v[`dch${i}${'xyz'[j]}`]*2*(j===0?-1:1);
        return [(-cy*x-sy*z)*s,y*s,(sy*x-cy*z)*s];
      });
      mesh.matrix.set(columns[0][0],columns[1][0],columns[2][0],center[0],
        columns[0][1],columns[1][1],columns[2][1],center[1],columns[0][2],columns[1][2],columns[2][2],center[2],0,0,0,1);
      mesh.matrixWorldNeedsUpdate=true;
    });
    if(this.pins.visible){
      const positions=this.pins.geometry.getAttribute('position') as THREE.BufferAttribute;
      let j=0;
      scene.points.forEach((p,i)=>{if(p.pin>0)positions.setXYZ(j++,-v[`dr${i}x`],v[`dr${i}y`],v[`dr${i}z`]);});
      positions.needsUpdate=true;
    }
    if(!this.subdivisions.visible)return;
    const lines=this.subdivisions.geometry.getAttribute('position') as THREE.BufferAttribute;
    scene.links.forEach((link,i)=>[link.a,link.b].forEach((id,k)=>lines.setXYZ(i*2+k,-v[`dr${id}x`],v[`dr${id}y`],v[`dr${id}z`])));
    scene.stitches.forEach(({point,targets},i)=>{
      const offset=(scene.links.length+i)*2;
      const end=(axis:string)=>targets.reduce((sum,t)=>sum+t.weight*v[`dr${t.id}${axis}`],0);
      lines.setXYZ(offset,-v[`dr${point}x`],v[`dr${point}y`],v[`dr${point}z`]);
      lines.setXYZ(offset+1,-end('x'),end('y'),end('z'));
    });
    lines.needsUpdate=true;
  }
  dispose() {
    this.container.removeFromParent();this.colliders.removeFromParent();this.pins.removeFromParent();this.subdivisions.removeFromParent();
    this.geometries.forEach(g=>g.dispose());this.geometries=[];
    this.debugMaterials.forEach(m=>m.dispose());this.debugMaterials=[];
    this.fallback?.dispose();this.fallback=null;
    this.animatedUVs=[];
  }
}
