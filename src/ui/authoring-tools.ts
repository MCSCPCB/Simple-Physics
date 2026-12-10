import { physicsStore } from '../state/store';
import { normalizeDocument } from '../state/document';
import { createPinZoneObject, createConstraintObject, createDefaultGroupPhysics } from '../presets/physics-presets';
import { currentGeometry } from '../runtime/blockbench';
import { deformableSelectionPoints } from '../runtime/deformable-geometry';
import { rigidCollisionShapes, collisionShapes } from '../runtime/collision-shapes';
import { boneFrames, toWorld } from '../runtime/ragdoll/rig.js';
import type { PhysicsProjectDocument, GroupPhysicsData, PinZoneObject, ParameterTrack } from '../types/physics';

export const weightLabels={pin:'固定／附着',goal:'目标跟随',mass:'质量',stiffness:'刚度',damping:'阻尼'};
const groupOptions=()=>Object.fromEntries(physicsStore.state.groupsList.map(g=>[g.uuid,g.name]));
const error=(e:unknown)=>Blockbench.showMessageBox({title:'物理设置',message:String(e),icon:'error'});
export function changeDocument(change:(document:PhysicsProjectDocument)=>void){
  const selection=physicsStore.state.selectedVirtualId;
  const document=physicsStore.getDocumentSnapshot();change(document);
  physicsStore.restoreDocument(normalizeDocument(document),physicsStore.getCurrentProjectKey(),true);
  if(document.virtualObjects.some(v=>v.id===selection))physicsStore.state.selectedVirtualId=selection;
}
function selected(){
  const group=physicsStore.getSelectedGroupConfig();
  if(!group)throw new Error('请先选择骨骼分组。');
  return group;
}
export function formDialog(title:string,form:Record<string,any>,confirm:(values:any)=>void){
  const project=physicsStore.getCurrentProjectKey();
  new Dialog({id:'simple_physics_authoring',title,width:620,form,
    onConfirm(values){
      try{
        if(physicsStore.getCurrentProjectKey()!==project)throw new Error('项目已切换，请重新打开设置。');
        confirm(values);
      }catch(e){error(e);return false;}
    }
  }).show();
}
function meshPoints(group:GroupPhysicsData){
  return deformableSelectionPoints(group,currentGeometry(),physicsStore.getBoneBindings(),physicsStore.state.document);
}
const pointOptions=(points:ReturnType<typeof meshPoints>)=>Object.fromEntries(points.map(p=>[p.key,
  `${p.key}  (${p.rest.map(v=>Number(v.toFixed(2))).join(', ')})`]));
function attachZone(document:PhysicsProjectDocument,groupId:string,zone:PinZoneObject){
  const group=document.groups[groupId];
  document.virtualObjects.push(zone);
  (group.cloth.enabled?group.cloth:group.softBody).pinZoneIds.push(zone.id);
}
export function editPointWeights(zoneId?:string){
  const existing=physicsStore.state.document.virtualObjects.find(v=>v.id===zoneId&&v.kind==='pin_zone') as PinZoneObject|undefined;
  const owners=existing?Object.values(physicsStore.state.document.groups).filter(g=>
    g.cloth.enabled&&g.cloth.pinZoneIds.includes(existing.id)||g.softBody.enabled&&g.softBody.pinZoneIds.includes(existing.id)):[];
  if(owners.length>1)throw new Error('这个区域同时绑定了多个分组。请先复制区域、分别绑定，再编辑各自的点权重。');
  if(existing&&!owners.length)throw new Error('请先将此区域绑定到一个布料或软体分组。');
  const group=owners[0]??selected(),points=meshPoints(group);
  const native=Group.all.find(g=>g.uuid===group.groupUuid);
  const parent=native?.parent instanceof Group?native.parent.uuid:group.groupUuid;
  formDialog('点权重（点号随细分网格保存）',{
    name:{label:'名称',value:existing?.name??'局部权重'},
    points:{label:'选择网格点',type:'multi_select',options:pointOptions(points),value:existing?.pointKeys??[]},
    channel:{label:'作用参数',type:'select',options:weightLabels,value:existing?.channel??'pin'},
    follow:{label:'附着方式',type:'select',options:{bone:'跟随骨骼动画',soft_body:'跟随软体变形（单向）'},value:existing?.followMode??'bone'},
    target:{label:'目标分组',type:'select',options:groupOptions(),value:existing?.followGroupUuid||parent},
    weight:{label:'影响权重',type:'number',min:0,max:1,step:.05,value:existing?.weight??1},
    value:{label:'材质／目标倍率',type:'number',min:0,max:100,step:.1,value:existing?.value??1,
      description:'固定使用影响权重；其余参数使用倍率。质量倍率必须大于零。'}
  },v=>{
    if(!v.points.length)throw new Error('请至少选择一个网格点。');
    changeDocument(document=>{
      const zone=existing?document.virtualObjects.find(z=>z.id===existing.id) as PinZoneObject:
        createPinZoneObject(guid(),v.name,v.target);
      Object.assign(zone,{name:v.name,channel:v.channel,pointKeys:v.points,followGroupUuid:v.target,followMode:v.follow,weight:v.weight,value:v.value});
      if(!existing)attachZone(document,group.groupUuid,zone);
    });
  });
}
function topPins(){
  const group=selected(),points=meshPoints(group),native=Group.all.find(g=>g.uuid===group.groupUuid)!;
  const parent=native.parent instanceof Group?native.parent.uuid:native.uuid;
  changeDocument(document=>{
    const zone=createPinZoneObject(guid(),'上沿附着',parent);
    zone.pointKeys=points.filter(p=>p.top).map(p=>p.key);
    zone.falloff=0;attachZone(document,group.groupUuid,zone);
  });
}
function seams(){
  const group=selected(),points=meshPoints(group),options=pointOptions(points);
  formDialog('连接网格点',{
    a:{label:'端点 A',type:'select',options,value:points[0]?.key},
    b:{label:'端点 B',type:'select',options,value:points[1]?.key},
    length:{label:'目标长度',type:'number',min:-1,step:.1,value:-1,description:'-1 保留参考形状中的间距；0 缝合到一起。'},
    stiffness:{label:'连接刚度',type:'number',min:0,max:10000,value:50},
    damping:{label:'连接阻尼',type:'number',min:0,max:10000,value:1},
    add:{label:'添加连接',type:'checkbox',value:true},
    remove:{label:'删除已有连接',type:'multi_select',value:[],options:Object.fromEntries(group.seams.map((s,i)=>[String(i),`${s.a} → ${s.b}`]))}
  },v=>changeDocument(document=>{
    const g=document.groups[group.groupUuid];
    g.seams=g.seams.filter((_,i)=>!v.remove.includes(String(i)));
    if(v.add)g.seams.push({a:v.a,b:v.b,length:v.length,stiffness:v.stiffness,damping:v.damping});
  }));
}
function interactions(){
  const group=selected(),current=group.interactions;
  formDialog('碰撞与力场筛选',{
    collections:{label:'碰撞集合',type:'multi_select',options:Object.fromEntries(Array.from({length:8},(_,i)=>[String(i+1),String(i+1)])),
      value:(group.rigidBody.enabled?group.rigidBody.collisionCollections:current.collisionCollections).map(String)},
    exclude:{label:'排除碰撞骨骼',type:'multi_select',options:groupOptions(),value:current.excludeGroups},
    linked:{label:'自碰撞排除相连点',type:'checkbox',value:current.excludeLinked},
    correction:{label:'单次接触修正上限',type:'number',min:0,step:.1,value:current.maxCorrection,description:'模型单位；0 表示不限制。'},
    filter:{label:'仅接受所选力场',type:'checkbox',value:current.filterFields},
    fields:{label:'力场来源',type:'multi_select',value:current.fieldIds,
      options:Object.fromEntries(physicsStore.state.document.virtualObjects.filter(v=>v.kind==='force_field').map(v=>[v.id,v.name]))}
  },v=>changeDocument(document=>{
    const g=document.groups[group.groupUuid];
    Object.assign(g.interactions,{collisionCollections:v.collections.map(Number),excludeGroups:v.exclude,
      excludeLinked:v.linked,maxCorrection:v.correction,filterFields:v.filter,fieldIds:v.fields});
    if(g.rigidBody.enabled)g.rigidBody.collisionCollections=v.collections.map(Number);
  }));
}
const materialFields:Record<string,Record<string,[string,number,number]>>={
  cloth:{
    qualitySteps:['求解品质',1,12],airDamping:['空气阻尼',0,100],vertexMass:['顶点质量',.000001,1e9],
    'stiffness.tension':['拉伸刚度',0,10000],'stiffness.compression':['压缩刚度',0,10000],
    'stiffness.shear':['剪切刚度',0,10000],'stiffness.bending':['弯曲刚度',0,10000],
    'damping.tension':['拉伸阻尼',0,10000],'damping.compression':['压缩阻尼',0,10000],
    'damping.shear':['剪切阻尼',0,10000],'damping.bending':['弯曲阻尼',0,10000],
    shrinkFactor:['收缩因子',-.5,.9],pinStiffness:['固定权重',0,1],
    'collisions.quality':['碰撞品质',1,12],'collisions.distanceMin':['接触距离（米）',0,100],
    'collisions.friction':['接触摩擦',0,100],'collisions.selfDistanceMin':['自碰撞距离（米）',0,100],
    'collisions.selfFriction':['自碰撞摩擦',0,100]
  },
  softBody:{
    speed:['模拟速度',0,2],mass:['总质量',.000001,1e9],volumeStiffness:['体积保持',0,1],
    goalStrengthMin:['目标权重下限',0,1],goalStrengthMax:['目标权重上限',0,1],goalStrengthDefault:['目标权重',0,1],
    goalStiffness:['目标刚度',0,1],goalDamping:['目标阻尼',0,1],pull:['拉伸刚度',0,1],push:['压缩刚度',0,1],
    damp:['边阻尼',0,1],bending:['弯曲刚度',0,1],length:['参考长度增量（%）',-90,1000],
    aeroFactor:['空气阻尼',0,100],friction:['接触摩擦',0,100],ballSize:['自碰撞半径比例',0,10],
    ballStiff:['自碰撞刚度',0,1],ballDamp:['自碰撞摩擦',0,1]
  },
  rigidBody:{
    mass:['质量',.000001,1e9],friction:['摩擦',0,1],bounciness:['反弹',0,1],
    dampingTranslation:['平动阻尼',0,1],dampingRotation:['转动阻尼',0,1],
    collisionMargin:['碰撞边距（米）',0,1000],deactivateLinearVelocity:['休眠线速度',0,1000],deactivateAngularVelocity:['休眠角速度',0,1000]
  },
  collision:{damping:['接触阻尼',0,100],friction:['接触摩擦',0,100],thicknessOuter:['外厚度（米）',0,100]}
};
const component=()=>({rigid_body:'rigidBody',soft_body:'softBody',cloth:'cloth',collision:'collision'} as const)[physicsStore.state.activeObjectSection];
const read=(object:any,path:string)=>path.split('.').reduce((v,k)=>v[k],object);
const write=(object:any,path:string,value:any)=>{const keys=path.split('.'),last=keys.pop()!;keys.reduce((v,k)=>v[k],object)[last]=value;};
function materials(){
  const group=selected(),key=component(),config=group[key],fields=materialFields[key];
  const form=Object.fromEntries(Object.entries(fields).map(([path,[label,min,max]])=>[path,{label,type:'number',min,max,
    step:path.includes('quality')||path==='qualitySteps'?1:.05,value:read(config,path)}]));
  if(key==='cloth')Object.assign(form,{objectCollisions:{label:'与物体碰撞',type:'checkbox',value:group.cloth.collisions.objectCollisions}});
  if(key==='softBody')Object.assign(form,{useEdges:{label:'启用边约束',type:'checkbox',value:group.softBody.useEdges}});
  formDialog('完整材质与接触参数',form,v=>changeDocument(document=>{
    const target=document.groups[group.groupUuid][key];
    for(const path of Object.keys(fields))write(target,path,v[path]);
    if(key==='cloth')document.groups[group.groupUuid].cloth.collisions.objectCollisions=v.objectCollisions;
    if(key==='softBody')document.groups[group.groupUuid].softBody.useEdges=v.useEdges;
  }));
}
export function parameterDialog(fieldId?:string){
  const group=fieldId?undefined:selected(),target=fieldId??group!.groupUuid;
  const properties:Record<string,string>=fieldId?{field_strength:'力场强度'}:group!.rigidBody.enabled?{animated:'动画驱动（1）／物理（0）',damping:'阻尼倍率'}:
    {pin:'固定权重倍率',goal:'目标跟随倍率',damping:'阻尼倍率',active:'模拟启停（0／1）'};
  const property=Object.keys(properties)[0] as ParameterTrack['property'];
  const existing=physicsStore.state.document.tracks.find(t=>t.target===target&&t.property===property);
  const frameText=(track?:ParameterTrack)=>track?track.keyframes.map(k=>`${k.time} ${k.value}`).join('\n'):'0 1\n1 1';
  const project=physicsStore.getCurrentProjectKey();
  let last:string=property;
  const dialog=new Dialog({id:'simple_physics_parameters',title:'物理参数动画',width:600,form:{
    property:{label:'参数',type:'select',options:properties,value:property},
    enabled:{label:'启用轨道',type:'checkbox',value:existing?.enabled??true},
    loop:{label:'循环',type:'checkbox',value:existing?.loop??false},
    frames:{label:'时间（秒）与数值，每行一对',type:'textarea',height:200,value:frameText(existing)},
    remove:{label:'删除这条轨道',type:'checkbox',value:false},
    help:{type:'info',text:'时间从本次物理启动时计起。标量使用线性插值，启停和动画驱动使用保持插值。'}
  },onFormChange(values){
    if(values.property===last)return;last=values.property as string;
    const track=physicsStore.state.document.tracks.find(t=>t.target===target&&t.property===last);
    dialog.setFormValues({frames:frameText(track),loop:track?.loop??false,enabled:track?.enabled??true,remove:false},false);
  },onConfirm(v){
    try{
      if(project!==physicsStore.getCurrentProjectKey())throw new Error('项目已切换。');
      const keyframes=v.remove?[]:String(v.frames).trim().split(/\n/).map(line=>{
        const values=line.trim().split(/[\s,，]+/).map(Number);
        if(values.length!==2||values.some(n=>!Number.isFinite(n)))throw new Error('每行需要两个有限数值：时间 数值。');
        return {time:values[0],value:values[1]};
      });
      changeDocument(document=>{
        document.tracks=document.tracks.filter(t=>t.target!==target||t.property!==v.property);
        if(!v.remove)document.tracks.push({target,property:v.property as ParameterTrack['property'],enabled:!!v.enabled,loop:!!v.loop,keyframes});
      });
    }catch(e){error(e);return false;}
  }});
  dialog.show();
}
function batch(){
  const group=selected(),key=component();
  formDialog('批量应用当前材质',{
    targets:{label:'目标骨骼',type:'multi_select',options:groupOptions(),value:Group.multi_selected.filter(g=>g.uuid!==group.groupUuid).map(g=>g.uuid)},
    enabled:{label:'同时启用这个物理组件',type:'checkbox',value:false}
  },v=>changeDocument(document=>{
    for(const id of v.targets){
      const g=document.groups[id]??(document.groups[id]=createDefaultGroupPhysics(id));
      if(v.enabled&&key!=='collision'&&['rigidBody','cloth','softBody'].some(k=>k!==key&&(g as any)[k].enabled))
        throw new Error('目标已有另一种模拟组件，请先明确关闭它。');
      for(const path of Object.keys(materialFields[key]))write(g[key],path,read(group[key],path));
      if(v.enabled)g[key].enabled=true;
    }
  }));
}
function presets(){
  const group=selected(),key=component(),storage='simple_physics_materials';
  const saved:Record<string,Record<string,number>>=JSON.parse(localStorage.getItem(storage)??'{}');
  formDialog('用户材质预设',{
    action:{label:'操作',type:'select',options:{save:'保存当前材质',load:'应用预设',remove:'删除预设'},value:'save'},
    name:{label:'预设名称',value:'我的材质'},
    preset:{label:'已有预设',type:'select',options:Object.fromEntries(Object.keys(saved).filter(k=>k.startsWith(key+'/')).map(k=>[k,k.slice(key.length+1)])),value:''}
  },v=>{
    if(v.action==='save'){
      const name=String(v.name).trim();if(!name)throw new Error('请输入名称。');
      saved[key+'/'+name]=Object.fromEntries(Object.keys(materialFields[key]).map(p=>[p,read(group[key],p)]));
      localStorage.setItem(storage,JSON.stringify(saved));
    }else if(v.action==='remove'){delete saved[v.preset];localStorage.setItem(storage,JSON.stringify(saved));}
    else{
      const values=saved[v.preset];if(!values)throw new Error('请选择预设。');
      changeDocument(document=>{for(const p of Object.keys(materialFields[key]))if(p in values)write(document.groups[group.groupUuid][key],p,values[p]);});
    }
  });
}
function density(){
  const group=selected(),cloth=group.cloth.enabled,geometry=currentGeometry();
  const bone=physicsStore.getBoneBindings().find(b=>b.uuid===group.groupUuid)?.name;
  if(!bone)throw new Error('找不到骨骼。');
  formDialog('按模型尺寸估算质量',{
    density:{label:cloth?'面密度（kg/m²）':'密度（kg/m³）',type:'number',min:.000001,value:cloth ? .25 : 1000},
    help:{type:'info',text:'使用 16 模型单位／米。复合形状体积相加，重叠体积也会计入；结果仍可手动调整。'}
  },v=>changeDocument(document=>{
    const g=document.groups[group.groupUuid];
    if(cloth){
      const area=(geometry.bones.find(b=>b.name===bone)?.cubes??[]).reduce((sum:number,c:any)=>{
        const d=c.size.slice().sort((a:number,b:number)=>b-a);return sum+d[0]*d[1]/256;
      },0);
      g.cloth.vertexMass=area*v.density/meshPoints(group).length;
    }else{
      const owners=new Set(physicsStore.getBoneBindings().filter(b=>document.groups[b.uuid]?.rigidBody.enabled).map(b=>b.name));
      const shapes=g.rigidBody.enabled?rigidCollisionShapes(geometry,bone,owners,g.rigidBody.collisionShape,0,g.rigidBody):
        collisionShapes(geometry,bone,new Set(geometry.bones.map(b=>b.name)),false);
      const volume=shapes.reduce((sum:number,s:any)=>{
        const r=s.size[0]/2;
        return sum+(s.type==='sphere'?4/3*Math.PI*r*r*r:s.type==='capsule'?Math.PI*r*r*Math.max(0,s.size[1]-2*r)+4/3*Math.PI*r*r*r:s.size[0]*s.size[1]*s.size[2])/4096;
      },0);
      if(g.rigidBody.enabled)g.rigidBody.mass=volume*v.density;else g.softBody.mass=volume*v.density;
    }
  }));
}
function compound(){
  const group=selected(),geometry=currentGeometry(),bindings=physicsStore.getBoneBindings();
  const bone=bindings.find(b=>b.uuid===group.groupUuid)!.name;
  const owners=new Set(bindings.filter(b=>physicsStore.state.document.groups[b.uuid]?.rigidBody.enabled).map(b=>b.name));
  const shapes=collisionShapes(geometry,bone,owners,false) as any[];
  if(shapes.length>16)throw new Error('混合复合碰撞体最多 16 个子形状，请减少方块或拆分刚体。');
  formDialog('复合碰撞体的子形状',Object.fromEntries(shapes.map((s,i)=>[String(i),{
    label:`${s.sourceBone} / 方块 ${s.sourceCube+1}`,type:'select',options:{box:'盒体',sphere:'球体',capsule:'胶囊体'},
    value:group.rigidBody.compoundShapes.find(v=>v.bone===s.sourceBone&&v.cube===s.sourceCube)?.shape??'box'
  }])),v=>changeDocument(document=>{
    const r=document.groups[group.groupUuid].rigidBody;r.collisionShape='compound';
    r.compoundShapes=shapes.map((s,i)=>({bone:s.sourceBone,cube:s.sourceCube,shape:v[String(i)]}));
  }));
}
function chain(){
  const selected=Group.multi_selected.slice();
  if(selected.length<2||selected.length>16)throw new Error('请在大纲中多选 2–16 个具有父子关系的骨骼。');
  const ids=new Set(selected.map(g=>g.uuid)),geometry=currentGeometry(),frames=boneFrames(geometry),bindings=physicsStore.getBoneBindings();
  formDialog('按父子关系生成关节链',{
    fixed:{label:'根节点跟随动画',type:'checkbox',value:true},
    angle:{label:'摆动／扭转上限（度）',type:'number',min:0,max:180,value:45},
    stiffness:{label:'角度弹簧刚度',type:'number',min:0,max:10000,value:10},
    damping:{label:'角度弹簧阻尼',type:'number',min:0,max:10000,value:.5}
  },v=>changeDocument(document=>{
    let links=0,roots=0;
    for(const native of selected){
      const g=document.groups[native.uuid]??(document.groups[native.uuid]=createDefaultGroupPhysics(native.uuid));
      if(g.cloth.enabled||g.softBody.enabled)throw new Error('骨骼链使用刚体约束，请先关闭所选骨骼上的柔体组件。');
      g.rigidBody.enabled=true;g.rigidBody.type='active';g.rigidBody.dynamic=true;
      let parent=native.parent;while(parent instanceof Group&&!ids.has(parent.uuid))parent=parent.parent;
      if(!(parent instanceof Group)){g.rigidBody.animated=!!v.fixed;roots++;continue;}
      g.rigidBody.animated=false;links++;
      if(document.virtualObjects.some(c=>c.kind==='constraint'&&
        [c.objectAUuid,c.objectBUuid].includes(native.uuid)&&[c.objectAUuid,c.objectBUuid].includes(parent.uuid)))continue;
      const bone=bindings.find(b=>b.uuid===native.uuid)!.name;
      const pivot=toWorld(frames.get(bone),geometry.bones.find(b=>b.name===bone)!.pivot??[0,0,0]);
      const joint=createConstraintObject(guid(),`${parent.name} → ${native.name}`,'point',parent.uuid,native.uuid);
      joint.position=[-pivot[0],pivot[1],pivot[2]];
      joint.angularLimits.x={enabled:true,lower:-v.angle,upper:v.angle};
      joint.angularLimits.y={enabled:true,lower:-v.angle,upper:v.angle};
      for(const spring of Object.values(joint.angularSprings))Object.assign(spring,{enabled:v.stiffness>0||v.damping>0,stiffness:v.stiffness,damping:v.damping});
      document.virtualObjects.push(joint);
    }
    if(!links||roots!==1)throw new Error('所选骨骼必须组成一棵具有共同根节点的关节树。');
  }));
}
export function runAuthoringTool(tool:string){
  try{
    const actions:Record<string,()=>void>={top_pins:topPins,weights:()=>editPointWeights(),seams,interactions,materials,
      parameters:()=>parameterDialog(),batch,presets,density,compound,chain,
      clear_reference:()=>{const g=selected();changeDocument(d=>{d.groups[g.groupUuid].referencePoints=[];});},
      clear_cache:()=>physicsStore.resetPreview()};
    actions[tool]?.();
  }catch(e){error(e);}
}
