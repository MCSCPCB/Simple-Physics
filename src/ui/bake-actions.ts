import { getPhysicsPreviewHook } from '../hooks/preview';
import { physicsStore } from '../state/store';
import { jsonBytes, zipPack, stableId } from '../io/archive';
import { formDialog, changeDocument } from './authoring-tools';
import type { BakedAnimation, BakeOptions } from '../runtime/bake';

function addAnimation(result:BakedAnimation,name:string,fps:number){
  const groups=new Map(Group.all.map(g=>[g.name,g]));
  if(Object.keys(result.animation.bones).some(b=>!groups.has(b)))
    throw new Error('这个结果含有导出时生成的辅助骨骼，请使用“导出烘焙资源包”。');
  const AnimationClass=Animation as unknown as typeof BBAnimation;
  const animation=new AnimationClass({name,loop:result.animation.loop===true?'loop':'hold',override:true,
    length:result.animation.animation_length,snapping:fps});
  animation.createUniqueName();
  // Build the detached animation before starting the editor transaction.
  for(const [name,channels]of Object.entries(result.animation.bones) as Array<[string,Record<string,any>]>){
    const animator=new BoneAnimator(groups.get(name)!.uuid,animation,name);
    animation.animators[animator.uuid]=animator;
    for(const[channel,curve]of Object.entries(channels)){
      const frames=Array.isArray(curve)?{'0':curve}:curve;
      for(const [time,values]of Object.entries(frames) as Array<[string,number[]]>)
        animator.addKeyframe({channel,time:Number(time),interpolation:'linear',data_points:[{x:values[0],y:values[1],z:values[2]}]});
    }
  }
  physicsStore.resetPreview();
  Undo.initEdit({animations:[]});
  animation.add(false);animation.select();
  Undo.finishEdit('烘焙物理动画',{animations:[animation]});
  Blockbench.showQuickMessage(`已新增动画：${animation.name}（${result.keyframes} 个通道关键帧）`,3500);
}
async function exportBaked(result:BakedAnimation,name:string,identifier:string){
  if(!/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(identifier))throw new Error('请输入有效实体标识，例如 minecraft:armor_stand。');
  if(Texture.all.length!==1)throw new Error('独立烘焙资源包需要且仅需一张模型纹理。');
  const id=stableId(identifier),animationId=`animation.simple_physics.${id}.baked`;
  const image=atob(Texture.all[0].getBase64().replace(/^data:[^,]+,/,'')),files=new Map<string,Uint8Array>();
  files.set('manifest.json',jsonBytes({format_version:2,header:{name,description:'Simple Physics 烘焙动画',uuid:guid(),version:[1,0,0],min_engine_version:[1,26,0]},
    modules:[{type:'resources',uuid:guid(),version:[1,0,0]}]}));
  files.set(`models/entity/${id}.geo.json`,jsonBytes({format_version:'1.12.0','minecraft:geometry':[result.geometry]}));
  files.set(`animations/${id}.animation.json`,jsonBytes({format_version:'1.20.60',animations:{[animationId]:result.animation}}));
  files.set(`textures/entity/${id}.png`,Uint8Array.from(image,c=>c.charCodeAt(0)));
  files.set(`entity/${id}.entity.json`,jsonBytes({format_version:'1.20.60','minecraft:client_entity':{description:{
    identifier,materials:{default:'entity_alphatest'},textures:{default:`textures/entity/${id}`},
    geometry:{default:result.geometry.description.identifier},animations:{baked:animationId},scripts:{animate:['baked']},
    render_controllers:[`controller.render.${id}.baked`]
  }}}));
  files.set(`render_controllers/${id}.json`,jsonBytes({format_version:'1.8.0',render_controllers:{
    [`controller.render.${id}.baked`]:{rebuild_animation_matrices:true,geometry:'Geometry.default',materials:[{'*':'Material.default'}],textures:['Texture.default']}
  }}));
  const content=await zipPack(files);
  Blockbench.export({resource_id:'simple_physics_baked',type:'烘焙资源包',extensions:['mcpack'],name,savetype:'buffer',content});
}
export function openBakeDialog(currentPose=false){
  const project=physicsStore.getCurrentProjectKey(),hook=getPhysicsPreviewHook();
  const flexible=Object.values(physicsStore.state.document.groups).some(g=>g.cloth.enabled||g.softBody.enabled);
  formDialog(currentPose?'应用／导出当前姿态':'烘焙物理为骨骼关键帧',{
    name:{label:'动画／文件名称',value:currentPose?'physics_pose':'physics_baked'},
    output:{label:'输出方式',type:'select',options:flexible?{pack:'导出烘焙资源包（含辅助骨骼）'}:
      {animation:'在当前项目新增动画',pack:'导出烘焙资源包'},value:flexible?'pack':'animation'},
    identifier:{label:'资源包实体标识',value:'minecraft:armor_stand'},
    duration:{label:'时长（秒）',type:'number',min:1/60,max:60,step:.1,value:Math.min(60,Animator.selected?.length||5),condition:!currentPose},
    fps:{label:'采样帧率',type:'select',options:{10:'10',20:'20',30:'30',60:'60'},value:'20',condition:!currentPose},
    positionError:{label:'位置简化误差（模型单位）',type:'number',min:0,max:1,step:.001,value:.01,condition:!currentPose},
    rotationError:{label:'角度简化误差（度）',type:'number',min:0,max:5,step:.01,value:.1,condition:!currentPose},
    scaleError:{label:'缩放简化误差',type:'number',min:0,max:.1,step:.001,value:.001,condition:!currentPose},
    loop:{label:'循环播放',type:'checkbox',value:false,condition:!currentPose},
    help:{type:'info',text:currentPose?'保存当前姿态为保持动画。柔体参考形状可通过“将当前柔体形状设为参考”继续编辑。':
      '从 0 秒重算当前源动画与物理。测试扰动不写入烘焙；输出为离线关键帧，不运行实时求解。'}
  },v=>{
    if(!currentPose&&!hook.bake||currentPose&&!hook.captureCurrentPose)throw new Error('预览模块尚未就绪。');
    if(v.output==='pack'&&Texture.all.length!==1)throw new Error('独立烘焙资源包需要一张模型纹理。');
    const options:BakeOptions={duration:v.duration,fps:Number(v.fps),positionError:v.positionError,rotationError:v.rotationError,scaleError:v.scaleError,loop:v.loop};
    void (async()=>{
      try{
        const result=currentPose?hook.captureCurrentPose!():await hook.bake!(options);
        if(project!==physicsStore.getCurrentProjectKey())throw new Error('项目已切换，取消写入。');
        if(v.output==='animation')addAnimation(result,v.name,Number(v.fps)||20);
        else await exportBaked(result,v.name,v.identifier);
      }catch(e){Blockbench.showMessageBox({title:'物理烘焙',message:String(e),icon:'error'});}
    })();
  });
}
export function applyReferenceShape(){
  const group=physicsStore.getSelectedGroupConfig(),hook=getPhysicsPreviewHook();
  if(!group||!hook.referencePoints)throw new Error('请选择正在预览的柔体分组。');
  const points=hook.referencePoints(group.groupUuid);
  if(!points.length)throw new Error('当前分组没有生成的柔体网格。');
  changeDocument(document=>{document.groups[group.groupUuid].referencePoints=points;});
}
