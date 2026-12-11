import { getPhysicsPreviewHook } from '../hooks/preview';
import { physicsStore } from '../state/store';
import { buildBakedFragments, exportFileName, validateExportOptions, zipPack } from '../io/archive';
import { defaultPhysicsFileName, exportOptions, exportTargetFields } from './package-dialogs';
import { isBakedGroup, prepareBakedGeometry } from '../runtime/baked-geometry';
import { formDialog, changeDocument } from './authoring-tools';
import type { BakedAnimation, BakeOptions } from '../runtime/bake';
import type { ExportPhysicsOptions } from '../types/physics';

/** Replace only the baked physical channels, never the rest of the animation. */
export function writeToCurrentAnimation(result:BakedAnimation,fps:number){
  const animation=Animator.selected;
  if(!animation)throw new Error('请先选择要写入的动画。');
  const geometry=prepareBakedGeometry(result),groups=geometry.groups;
  const physical=new Set(result.physicsBones??Object.keys(result.animation.bones));
  const channelsByBone=result.animation.bones as Record<string,Record<string,any>>;
  // bakeSamples omits identity channels. Old helper keys must not survive a later rest-pose bake.
  const trackNames=new Set([...Object.keys(channelsByBone),...[...physical].filter(name=>{
    const group=groups.get(name);return group&&isBakedGroup(group);
  })]);
  const tracks=[...trackNames].filter(name=>physical.has(name)).map(name=>[name,channelsByBone[name]??{}] as const);
  const replaced=tracks.flatMap(([name,channels])=>
    (animation.animators[groups.get(name)?.uuid??'']?.keyframes??[]).filter(frame=>
      (groups.has(name)&&isBakedGroup(groups.get(name)!))||Object.prototype.hasOwnProperty.call(channels,frame.channel)));
  physicsStore.resetPreview();
  Undo.initEdit({animations:[animation],keyframes:replaced,
    ...(geometry.changed?{outliner:true,elements:geometry.elements}: {})});
  const added:BBKeyframe[]=[];
  try {
    geometry.materialize();
    for(const frame of replaced)frame.remove();
    for(const [name,channels]of tracks){
      const uuid=groups.get(name)!.uuid;
      const animator=animation.animators[uuid]??new BoneAnimator(uuid,animation,name);
      animation.animators[uuid]=animator;
      for(const [channel,curve]of Object.entries(channels)){
        const frames=Array.isArray(curve)?{'0':curve}:curve;
        for(const [time,values]of Object.entries(frames) as Array<[string,number[]]>)
          added.push(animator.addKeyframe({channel,time:Number(time),interpolation:'linear',
            data_points:[{x:values[0],y:values[1],z:values[2]}]}));
      }
    }
    animation.length=Math.max(animation.length,result.animation.animation_length);
    animation.snapping=fps;
    Undo.finishEdit('烘焙物理动画',{animations:[animation],keyframes:added,
      ...(geometry.changed?{outliner:true,elements:geometry.elements}: {})});
  } catch(error) { Undo.cancelEdit(true); throw error; }
  animation.select();
  Blockbench.showQuickMessage(`已写入动画：${animation.name}`,3500);
}

export function addAnimation(result:BakedAnimation,name:string,fps:number){
  const geometry=prepareBakedGeometry(result),groups=geometry.groups;
  const AnimationClass=Animation as unknown as typeof BBAnimation;
  const animation=new AnimationClass({name,loop:result.animation.loop===true?'loop':'hold',override:true,
    length:result.animation.animation_length,snapping:fps});
  animation.createUniqueName();
  physicsStore.resetPreview();
  // Keep the aspect list live so cancelEdit(true) also removes a partially added animation.
  const animations:BBAnimation[]=[];
  Undo.initEdit({animations,...(geometry.changed?{outliner:true,elements:geometry.elements}: {})});
  try {
    geometry.materialize();
    animations.push(animation);
    animation.add(false);
    for(const [name,channels]of Object.entries(result.animation.bones) as Array<[string,Record<string,any>]>){
      const animator=new BoneAnimator(groups.get(name)!.uuid,animation,name);
      animation.animators[animator.uuid]=animator;
      for(const[channel,curve]of Object.entries(channels)){
        const frames=Array.isArray(curve)?{'0':curve}:curve;
        for(const [time,values]of Object.entries(frames) as Array<[string,number[]]>)
          animator.addKeyframe({channel,time:Number(time),interpolation:'linear',data_points:[{x:values[0],y:values[1],z:values[2]}]});
      }
    }
    Undo.finishEdit('烘焙物理动画',{animations,
      ...(geometry.changed?{outliner:true,elements:geometry.elements}: {})});
  } catch(error) { Undo.cancelEdit(true); throw error; }
  animation.select();
  Blockbench.showQuickMessage(`已新增动画：${animation.name}`,3500);
}
async function exportBaked(result:BakedAnimation,options:ExportPhysicsOptions){
  if(!result.sourceGeometry)throw new Error('烘焙结果缺少原模型信息，请重新烘焙。');
  const project=Project,name=exportFileName(options.fileName);
  const files=buildBakedFragments(result.sourceGeometry,result,options);
  const content=await zipPack(files);
  if(!ModelProject.all.includes(project))throw new Error('原项目已关闭，无法完成导出。');
  Blockbench.export({resource_id:'simple_physics_baked',type:'资源包代码片段',extensions:['zip'],name,savetype:'buffer',content},
    ()=>Blockbench.showQuickMessage(`已导出：${name}.zip`,2800));
}
function bakeFields(currentPose:boolean):Record<string,any>{
  return {
    duration:{label:'时长（秒）',type:'number',min:1/60,max:60,step:.1,value:Math.max(.5,Math.min(60,Animator.selected?.length||5)),
      condition:!currentPose},
    fps:{label:'采样帧率',type:'select',options:{10:'10',20:'20',30:'30',60:'60'},value:'20',
      condition:!currentPose},
    loop:{label:'循环播放',type:'checkbox',value:false,condition:!currentPose},
    customTolerance:{label:'自定义简化容差',type:'checkbox',value:false,condition:!currentPose},
    positionError:{label:'位置容差',type:'number',min:0,max:1,step:.001,value:.01,
      condition:(values:any)=>!currentPose&&Boolean(values.customTolerance)},
    rotationError:{label:'角度容差',type:'number',min:0,max:5,step:.01,value:.1,
      condition:(values:any)=>!currentPose&&Boolean(values.customTolerance)},
    scaleError:{label:'缩放容差',type:'number',min:0,max:.1,step:.001,value:.001,
      condition:(values:any)=>!currentPose&&Boolean(values.customTolerance)}
  };
}
function bakeOptions(v:Record<string,any>):BakeOptions{
  return {duration:Number(v.duration),fps:Number(v.fps)||20,
    positionError:v.customTolerance?v.positionError:.01,
    rotationError:v.customTolerance?v.rotationError:.1,
    scaleError:v.customTolerance?v.scaleError:.001,loop:Boolean(v.loop)};
}
const hasFlexibleBodies=()=>Object.values(physicsStore.state.document.groups).some(g=>g.cloth.enabled||g.softBody.enabled);

export function openBakeDialog(currentPose=false){
  const project=physicsStore.getCurrentProjectKey(),hook=getPhysicsPreviewHook();
  const fields=bakeFields(currentPose);
  formDialog(currentPose?'保存当前姿态':'烘焙为动画',{
    ...(Animator.selected?{target:{label:'写入目标',type:'select',value:'current',
      options:{current:'当前动画（覆写物理骨骼）',new:'新建动画'}}}:{}),
    name:{label:'动画名称',value:currentPose?'physics_pose':'physics_baked',
      condition:(v:any)=>!Animator.selected||v.target==='new'},
    duration:fields.duration,fps:fields.fps,
    loop:{...fields.loop,condition:(v:any)=>!currentPose&&(!Animator.selected||v.target==='new')},
    switchToAnimate:{label:'完成后切换到动画模式',type:'checkbox',value:true},
    customTolerance:fields.customTolerance,positionError:fields.positionError,
    rotationError:fields.rotationError,scaleError:fields.scaleError
  },v=>{
    if(!currentPose&&!hook.bake||currentPose&&!hook.captureCurrentPose)throw new Error('预览模块尚未就绪。');
    const animation=Animator.selected,writeCurrent=v.target==='current',options=bakeOptions(v);
    void (async()=>{
      try{
        const result=currentPose?hook.captureCurrentPose!():await hook.bake!(options);
        if(project!==physicsStore.getCurrentProjectKey())throw new Error('项目已切换，取消写入。');
        if(writeCurrent){
          if(!animation||Animator.selected!==animation)throw new Error('所选动画已改变，取消写入。');
          writeToCurrentAnimation(result,options.fps);
        }else addAnimation(result,v.name,options.fps);
        if(v.switchToAnimate&&typeof Modes!=='undefined')Modes.options?.animate?.select();
      }catch(e){Blockbench.showMessageBox({title:'物理烘焙',message:String(e),icon:'error'});}
    })();
  });
}

export function openBakedExportDialog(currentPose=false){
  const project=physicsStore.getCurrentProjectKey(),hook=getPhysicsPreviewHook(),flexible=hasFlexibleBodies();
  // Reuse export target semantics without adding description/question icons.
  const targets=Object.fromEntries(Object.entries(exportTargetFields(flexible)).map(([key,field])=>{
    const {description,...plain}=field;
    return [key,plain];
  }));
  formDialog('导出烘焙片段（ZIP）',{
    name:{label:'ZIP 文件名',value:defaultPhysicsFileName()},
    ...targets,...bakeFields(currentPose)
  },v=>{
    if(!currentPose&&!hook.bake||currentPose&&!hook.captureCurrentPose)throw new Error('预览模块尚未就绪。');
    const archiveOptions=exportOptions(v,v.name);
    validateExportOptions(archiveOptions,flexible);
    void (async()=>{
      try{
        const result=currentPose?hook.captureCurrentPose!():await hook.bake!(bakeOptions(v));
        if(project!==physicsStore.getCurrentProjectKey())throw new Error('项目已切换，取消导出。');
        await exportBaked(result,archiveOptions);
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
