import { getPhysicsPreviewHook } from '../hooks/preview';
import { physicsStore } from '../state/store';
import { prepareBakedGeometry } from '../runtime/baked-geometry';
import { formDialog, changeDocument } from './authoring-tools';
import type { BakedAnimation, BakeOptions } from '../runtime/bake';

export function showBakeWarnings(result:BakedAnimation):void {
  const warnings = [...new Set((result.diagnostics ?? []).flatMap(d => [
    ...d.warnings, ...(d.unreachable ? ['曲线链接口不可达'] : []),
    ...(d.extremeFlip ? ['曲线链方向翻转'] : []),
    ...(d.degenerateReferences ? ['曲线链参考退化'] : []),
    ...(d.unsupportedScale ? ['曲线链不支持当前缩放'] : [])
  ]))];
  if (warnings.length) Blockbench.showQuickMessage(`烘焙完成 · ${warnings.length} 项警告：${warnings.slice(0, 2).join('；')}`, 6000);
}

/** Only native Keyframes use editor axes; baked data and pack exports remain Bedrock. */
function nativeDataPoint(channel:string,values:number[]){
  const [x,y,z]=values;
  return {x:channel==='position'||channel==='rotation'?-x:x,y:channel==='rotation'?-y:y,z};
}

/** Replace only the baked physical channels, never the rest of the animation. */
function replacementPlan(result:BakedAnimation,animation:BBAnimation,groups:Map<string,Group>){
  const physical=new Set(result.physicsBones??Object.keys(result.animation.bones));
  const channelsByBone=result.animation.bones as Record<string,Record<string,any>>;
  // Ownership is independent of sparse curves: identity TRS still replaces old motion.
  const tracks=[...physical].map(name=>[name,channelsByBone[name]??{}] as const);
  const replaced=tracks.flatMap(([name])=>
    (animation.animators[groups.get(name)?.uuid??'']?.keyframes??[]).filter(frame=>
      ['position','rotation','scale'].includes(frame.channel)));
  return {tracks,replaced};
}

export function writeToCurrentAnimation(result:BakedAnimation,fps:number){
  const animation=Animator.selected;
  if(!animation)throw new Error('请先选择要写入的动画。');
  const geometry=prepareBakedGeometry(result),groups=geometry.groups;
  const {tracks,replaced}=replacementPlan(result,animation,groups);
  physicsStore.resetPreview();
  const animations=[...new Set([animation,...geometry.affectedAnimations])];
  Undo.initEdit({animations,keyframes:replaced,...geometry.undoAspects});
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
            data_points:[nativeDataPoint(channel,values)]}));
      }
    }
    animation.length=Math.max(animation.length,result.animation.animation_length);
    animation.snapping=fps;
    Undo.finishEdit('烘焙物理动画',{animations,keyframes:added,...geometry.undoAspects});
  } catch(error) { Undo.cancelEdit(true); throw error; }
  animation.select();
  Blockbench.showQuickMessage(`已写入动画：${animation.name}`,3500);
  showBakeWarnings(result);
}

export function addAnimation(result:BakedAnimation,name:string,fps:number){
  const geometry=prepareBakedGeometry(result),groups=geometry.groups;
  const AnimationClass=Animation as unknown as typeof BBAnimation;
  const animation=new AnimationClass({name,loop:result.animation.loop===true?'loop':'hold',override:true,
    length:result.animation.animation_length,snapping:fps});
  animation.createUniqueName();
  physicsStore.resetPreview();
  // Keep the aspect list live so cancelEdit(true) also removes a partially added animation.
  const animations:BBAnimation[]=[...geometry.affectedAnimations];
  Undo.initEdit({animations,...geometry.undoAspects});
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
          animator.addKeyframe({channel,time:Number(time),interpolation:'linear',data_points:[nativeDataPoint(channel,values)]});
      }
    }
    Undo.finishEdit('烘焙物理动画',{animations,...geometry.undoAspects});
  } catch(error) { Undo.cancelEdit(true); throw error; }
  animation.select();
  Blockbench.showQuickMessage(`已新增动画：${animation.name}`,3500);
  showBakeWarnings(result);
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
export function openBakeDialog(currentPose=false){
  const project=physicsStore.getCurrentProjectKey(),hook=getPhysicsPreviewHook();
  const fields=bakeFields(currentPose),animation=Animator.selected;
  formDialog(currentPose?'保存当前姿态':'烘焙为动画',{
    ...(animation?{target:{label:'写入目标',type:'select',value:'new',
      options:{new:'新建动画',current:'当前动画（整轨替换物理骨骼）'}}}:{}),
    name:{label:'动画名称',value:currentPose?'physics_pose':'physics_baked',
      condition:(v:any)=>!Animator.selected||v.target==='new'},
    duration:fields.duration,fps:fields.fps,
    loop:{...fields.loop,condition:(v:any)=>!currentPose&&(!Animator.selected||v.target==='new')},
    customTolerance:fields.customTolerance,positionError:fields.positionError,
    rotationError:fields.rotationError,scaleError:fields.scaleError
  },v=>{
    if(!currentPose&&!hook.bake||currentPose&&!hook.captureCurrentPose)throw new Error('预览模块尚未就绪。');
    const writeCurrent=v.target==='current',options=bakeOptions(v);
    const checkTarget=()=>{
      if(project!==physicsStore.getCurrentProjectKey())throw new Error('项目已切换，取消写入。');
      if(Animator.selected!==animation||writeCurrent&&!animation)throw new Error('所选动画已改变，取消写入。');
    };
    void (async()=>{
      try{
        checkTarget();
        const result=currentPose?hook.captureCurrentPose!():await hook.bake!(options);
        checkTarget();
        const geometry=prepareBakedGeometry(result);
        const plan=writeCurrent&&animation?replacementPlan(result,animation,geometry.groups):undefined;
        const affected=geometry.affectedAnimations.length;
        if(plan?.replaced.length||affected){
          const lines:string[]=[];
          if(plan?.replaced.length)lines.push(
            `将删除当前动画中 ${plan.tracks.length} 根物理骨骼范围内的 ${plan.replaced.length} 个位置、旋转和缩放关键帧。`,
            currentPose?'仅写入第 0 秒的姿态，不保留这些骨骼在其他时间的动作。':'将替换整条轨道，包括烘焙时长以外的关键帧。');
          if(affected)lines.push(`辅助骨骼已变化，${affected} 个动画中的过期辅助骨骼轨道也会被移除。`);
          await Promise.resolve();
          const proceed=await new Promise<boolean>(resolve=>Blockbench.showMessageBox({
            title:'确认替换动画数据',icon:'warning',message:lines.join('\n\n'),
            buttons:['取消','确认替换'],confirm:0,cancel:0
          },button=>resolve(button===1)));
          if(!proceed)return;
          checkTarget();
        }
        if(writeCurrent){
          writeToCurrentAnimation(result,options.fps);
        }else addAnimation(result,v.name,options.fps);
        if(typeof Modes!=='undefined')Modes.options?.animate?.select?.();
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
