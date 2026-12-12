import {test} from 'node:test';
import assert from 'node:assert/strict';
import {encodePhysicsGif,validateGifOptions} from '../src/runtime/gif-export';
import {PhysicsPreview} from '../src/runtime/preview';
import {openGifExportDialog} from '../src/ui/gif-dialog';
import {openPhysicsPreviewDialog,closePhysicsPreviewDialog} from '../src/ui/preview-dialog';
import {physicsStore} from '../src/state/store';
import {getPhysicsPreviewHook,setPhysicsPreviewHook,defaultPhysicsPreviewHook} from '../src/hooks/preview';
import {createDefaultGroupPhysics,createDefaultProjectDocument} from '../src/presets/physics-presets';
import {createPhysicsScene} from '../src/runtime/scene';
import {simulateRigidScene} from '../src/runtime/rigid';

function globals(values:Record<string,any>){
  const saved=new Map(Object.keys(values).map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  Object.assign(globalThis,values);
  return ()=>{for(const [key,value] of saved)if(value)Object.defineProperty(globalThis,key,value);else delete (globalThis as any)[key];};
}
const options={name:'test',duration:.2,fps:20,resolution:480,loop:true};
function encoderFixture(){
  const calls:any[]=[],progress:number[]=[],frames:any[]=[],exports:any[]=[];
  let fail=false;
  const pixels=new Uint8ClampedArray([255,0,0,255,0,0,0,0]);
  const palette=[[255,0,0,255],[0,0,0,0]],indices=new Uint8Array([0,1]);
  const viewport:any={canvas:{width:800,height:600},render(){calls.push('render');}};
  const restore=globals({
    document:{createElement(tag:string){
      assert.equal(tag,'canvas');
      return {width:0,height:0,getContext(){return {
        clearRect(){calls.push('clear');},drawImage(source:any){calls.push(['copy',source]);},
        getImageData(){calls.push('pixels');return {data:pixels};}
      };}};
    }},
    GIFEnc:{
      GIFEncoder(){return {writeFrame(index:any,w:number,h:number,settings:any){
        assert.equal(index,indices);if(fail)throw new Error('encoder failure');
        calls.push('write');frames.push({w,h,...settings});
      },finish(){calls.push('finish');},bytes(){return new Uint8Array([71,73,70,56,57,97]);}};},
      quantize(data:any,count:number,settings:any){
        assert.equal(data,pixels);assert.equal(count,256);assert.equal(settings.oneBitAlpha,true);
        calls.push('quantize');return palette;
      },
      applyPalette(data:any,colors:any,format:string){
        assert.equal(data,pixels);assert.equal(colors,palette);assert.equal(format,'rgba4444');
        calls.push('palette');return indices;
      }
    },
    Blockbench:{setProgress:(n:number)=>progress.push(n),export:(data:any)=>exports.push(data)}
  });
  return {viewport,calls,frames,progress,exports,restore,set fail(value:boolean){fail=value;}};
}

test('GIF encoding samples from zero, copies immediately, quantizes, writes loop metadata and yields every frame',async()=>{
  const f=encoderFixture(),times:number[]=[];
  try{
    let yielded=false;setTimeout(()=>{yielded=true;},0);
    const bytes=await encodePhysicsGif(options,f.viewport,time=>{
      if(time>0)assert.equal(yielded,true);
      times.push(time);f.calls.push('sample');
    });
    assert.deepEqual(times,[0,.05,.1,.15]);
    assert.deepEqual(f.calls.slice(0,8),['sample','render','clear',['copy',f.viewport.canvas],'pixels','quantize','palette','write']);
    assert.deepEqual([...bytes],[71,73,70,56,57,97]);
    assert.equal(f.frames.length,4);assert.equal(f.calls.at(-1),'finish');
    for(const frame of f.frames){
      assert.equal(frame.w,480);assert.equal(frame.h,360);assert.equal(frame.repeat,0);
      assert.equal(frame.delay,50);assert.equal(frame.transparent,true);assert.equal(frame.transparentIndex,1);
      assert.equal(frame.dispose,2);
    }
    assert.deepEqual(f.progress,[.25,.5,.75,1,0]);
    f.frames.length=0;
    await encodePhysicsGif({...options,fps:30,loop:false},f.viewport,()=>{});
    assert.equal(f.frames.reduce((sum,f)=>sum+f.delay,0),200);
    assert.ok(f.frames.every(f=>f.repeat===-1));
    assert.throws(()=>validateGifOptions({...options,duration:NaN}));
    assert.throws(()=>validateGifOptions({...options,duration:31}));
    assert.throws(()=>validateGifOptions({...options,fps:60}));
  }finally{f.restore();}
});

test('GIF encoding failure or cancellation clears progress and never finishes a partial file',async()=>{
  const f=encoderFixture();
  try{
    f.fail=true;await assert.rejects(encodePhysicsGif(options,f.viewport,()=>{}),/encoder failure/);
    assert.equal(f.progress.at(-1),0);assert.ok(!f.calls.includes('finish'));
    f.fail=false;let checked=0;
    await assert.rejects(encodePhysicsGif(options,f.viewport,()=>{},()=>{
      if(++checked>1)throw new Error('cancelled');
    }),/cancelled/);
    assert.equal(f.progress.at(-1),0);assert.ok(!f.calls.includes('finish'));
  }finally{f.restore();}
});

test('GIF dialog uses concise defaults, empty filename fallback and project guards',async()=>{
  const savedHook=getPhysicsPreviewHook(),dialogs:any[]=[],errors:any[]=[],requests:any[]=[];
  const restore=globals({Project:{uuid:'gif-project',name:'cape'},Animator:{selected:{length:4}},
    Dialog:class {constructor(data:any){dialogs.push(data);}show(){}},
    Blockbench:{showMessageBox:(error:any)=>errors.push(error)}});
  setPhysicsPreviewHook({...defaultPhysicsPreviewHook,async exportGif(options){requests.push(options);}});
  try{
    openGifExportDialog();
    const dialog=dialogs[0];
    assert.equal(dialog.title,'导出 GIF');
    assert.equal(dialog.form.duration.value,4);assert.equal(dialog.form.fps.value,'20');
    assert.equal(dialog.form.loop.value,true);
    assert.ok(Object.values(dialog.form).every((field:any)=>!field.description));
    dialog.onConfirm({...options,name:' ',resolution:'480',fps:'20'});
    await Promise.resolve();
    assert.equal(requests[0].name,'cape_physics');
    assert.equal(dialog.onConfirm({...options,duration:45}),false);
    assert.equal(requests.length,1);
    (globalThis as any).Project={uuid:'new'};
    assert.equal(dialog.onConfirm(options),false);assert.match(errors.at(-1).message,/切换/);
  }finally{setPhysicsPreviewHook(savedHook);restore();}
});

test('preview dialog template mounts without layerHints and wires playback, overlays, GIF, resize and idempotent cleanup',()=>{
  const savedHook=getPhysicsPreviewHook(),previewState={...physicsStore.state.preview,display:{...physicsStore.state.preview.display}};
  const calls:any[]=[],dialogs:any[]=[];let disconnected=0;
  let observerCallback:any;
  const host={clientWidth:640,clientHeight:360};
  const restore=globals({
    Group:{all:[]},
    requestAnimationFrame:(fn:any)=>{fn();return 1;},
    ResizeObserver:class {
      constructor(callback:any){observerCallback=callback;}
      observe(element:any){assert.equal(element,host);}
      disconnect(){disconnected++;}
    },
    Dialog:class {
      constructor(public options:any){dialogs.push(options);}
      show(){this.options.onOpen?.();}
      close(){this.options.onClose?.();}
      delete(){}
    }
  });
  setPhysicsPreviewHook({...defaultPhysicsPreviewHook,
    onMount:ctx=>calls.push(['mount',ctx]),onUnmount:target=>calls.push(['unmount',target]),
    onResize:(...args)=>calls.push(['resize',...args]),
    onAdvance:dt=>calls.push(['step',dt]),
    onPlaybackChange:state=>calls.push(['playback',state]),
    onReset:()=>calls.push(['reset']),
    onDisplayOptionsChange:display=>calls.push(['display',display])
  });
  try{
    openPhysicsPreviewDialog();
    const dialog=dialogs[0],component=dialog.component,data=component.data(),methods=component.methods;
    assert.doesNotMatch(component.template,/layerHints/);
    assert.match(component.template,/title="导出 GIF\.\.\."/);
    assert.equal(methods.exportGif,openGifExportDialog);
    const vm={...data,$refs:{canvasHost:host},$nextTick:(fn:any)=>fn()};
    component.mounted.call(vm);
    assert.equal(calls[0][0],'mount');assert.equal(calls[0][1].target,'modal_window');
    assert.equal(calls[0][1].container,host);assert.equal(physicsStore.state.preview.windowOpen,true);
    observerCallback([{contentRect:{width:720,height:480}}]);
    assert.deepEqual(calls.at(-1),['resize','modal_window',720,480]);
    physicsStore.state.preview.playback='playing';methods.togglePlay();
    assert.deepEqual(calls.at(-1),['playback','paused']);
    methods.stepFrame();assert.ok(calls.some(call=>call[0]==='step'&&call[1]===1/60));
    methods.toggleLayer('showColliders',true);assert.equal(calls.at(-1)[1].showColliders,true);
    vm.ui.preview.playbackSpeed=2;methods.onSpeedChange.call(vm);assert.equal(physicsStore.state.preview.playbackSpeed,2);
    methods.resetSim();assert.deepEqual(calls.at(-1),['reset']);
    closePhysicsPreviewDialog();component.beforeDestroy.call(vm);
    assert.equal(calls.filter(call=>call[0]==='unmount').length,1);assert.equal(disconnected,1);
    assert.equal(physicsStore.state.preview.windowOpen,false);
  }finally{closePhysicsPreviewDialog();Object.assign(physicsStore.state.preview,previewState);setPhysicsPreviewHook(savedHook);restore();}
});

test('modal Preview attaches once, renders at a valid size and reattaches without resetting camera',()=>{
  const calls:any[]=[];
  const host:any={clientWidth:0,clientHeight:0,replaceChildren(){},appendChild(node:any){calls.push(['attach',node]);}};
  const restore=globals({Preview:class {
    node={style:{}};constructor(){calls.push(['create']);}
    loadAnglePreset(){calls.push(['camera']);}resize(w:number,h:number){calls.push(['resize',w,h]);}
    render(){calls.push(['render']);}delete(){calls.push(['delete']);}
  }});
  const preview=new PhysicsPreview() as any;
  preview.editor={mount(){},unmount(){},refresh(){}};
  try{
    const ctx={target:'modal_window',container:host,display:physicsStore.state.preview.display,document:createDefaultProjectDocument()};
    preview.onMount(ctx);assert.equal(calls.filter(c=>c[0]==='resize').length,0);
    host.clientWidth=640;host.clientHeight=480;preview.onMount(ctx);
    assert.equal(calls.filter(c=>c[0]==='create').length,1);
    assert.equal(calls.filter(c=>c[0]==='camera').length,1);
    assert.deepEqual(calls.slice(-2),[['resize',640,480],['render']]);
    preview.mounts.add('main_viewport');
    preview.onUnmount('modal_window');assert.deepEqual(calls.at(-1),['delete']);
  }finally{restore();}
});

test('runtime GIF uses an isolated fixed-step solver, prefers modal, restores playing/paused state and handles encoder failure',async({mock})=>{
  const f=encoderFixture(),oldHook=getPhysicsPreviewHook();
  const oldPreview={...physicsStore.state.preview};
  class Vector {
    constructor(public x=0,public y=0,public z=0,public w=1){}
    clone(){return new Vector(this.x,this.y,this.z,this.w);}
    copy(v:Vector){Object.assign(this,v);return this;}
  }
  class Matrix4 {copy(){return this;}invert(){return this;}multiplyMatrices(){return this;}
    decompose(_p:any,_q:any,scale:any){scale.x=scale.y=scale.z=1;}}
  const mesh=()=>({position:new Vector(7),quaternion:new Vector(),scale:new Vector(1,1,1),visible:true,
    matrixWorld:{},updateMatrix(){},updateMatrixWorld(){}});
  const root=mesh(),bone=mesh(),project={uuid:'gif',model_3d:root};
  const group={uuid:'body',name:'body',mesh:bone},document=createDefaultProjectDocument();
  const config=createDefaultGroupPhysics('body');config.rigidBody.enabled=true;document.groups={body:config};
  const geometry:any={description:{identifier:'geometry.gif'},bones:[{name:'body',pivot:[0,0,0],
    cubes:[{origin:[-1,-1,-1],size:[2,2,2]}]}]};
  const scene=createPhysicsScene(document,geometry,[{uuid:'body',name:'body',path:'["body"]'}]);
  const solver=simulateRigidScene(scene as any,{});solver.step(1/60);
  const savedSnapshot=structuredClone(solver.snapshot()),drawTimes:number[]=[],samples:number[]=[];
  const modal={...f.viewport,controls:{enabled:true,update(){},target:new Vector()},camPers:mesh(),camOrtho:mesh()};
  let mainRenders=0;
  const main={...f.viewport,render(){mainRenders++;}};
  const restore=globals({Project:project,Group:{all:[group]},Cube:{all:[]},THREE:{Matrix4,Vector3:Vector,Quaternion:Vector},
    Timeline:{time:2,playing:false,setTime(time:number){this.time=time;}},
    Animator:{selected:null,showDefaultPose(){}},main_preview:main,
    requestAnimationFrame:()=>1,cancelAnimationFrame(){},Canvas:{updateAll(){}}
  });
  const preview=new PhysicsPreview() as any;
  const state={project,groups:[group],root,scene,simulation:solver,animationTime:2,originalTime:2,
    generated:null,cubes:[],saved:[]};
  preview.state=state;preview.modal=modal;
  preview.sampleAnimation=()=>{samples.push(preview.state.animationTime);(globalThis as any).Timeline.time=preview.state.animationTime;};
  preview.draw=()=>{if(preview.state){drawTimes.push(preview.state.animationTime);bone.position.x=preview.state.animationTime;}};
  preview.editor={refresh(){}};
  mock.method(physicsStore,'cancelPendingSeek',()=>{});
  setPhysicsPreviewHook(preview);
  try{
    for(const playback of ['paused','playing'] as const){
      physicsStore.state.preview.playback=playback;physicsStore.state.preview.elapsedTime=2;
      bone.position.x=7;samples.length=0;drawTimes.length=0;
      const originalUpdate=modal.controls.update;
      await preview.exportGif(options);
      assert.equal(state.simulation,solver);assert.deepEqual(solver.snapshot(),savedSnapshot);
      assert.equal(state.animationTime,2);assert.equal((globalThis as any).Timeline.time,2);
      assert.equal(physicsStore.state.preview.playback,playback);assert.equal(bone.position.x,7);
      assert.equal(modal.controls.enabled,true);assert.equal(modal.controls.update,originalUpdate);
      assert.deepEqual(samples.slice(0,10),Array.from({length:10},(_,i)=>i/60));
      assert.ok(drawTimes.includes(.05)&&drawTimes.includes(.1)&&drawTimes.includes(.15));
      assert.equal(mainRenders,0);assert.equal(f.progress.at(-1),0);
      assert.equal(f.exports.at(-1).resource_id,'simple_physics_gif');
      assert.equal(f.exports.at(-1).savetype,'buffer');
    }
    physicsStore.state.preview.playback='paused';preview.modal=null;
    await preview.exportGif(options);assert.ok(mainRenders>=4);
    f.fail=true;const exported=f.exports.length;
    await assert.rejects(preview.exportGif(options),/encoder failure/);
    assert.equal(f.exports.length,exported);assert.equal(f.progress.at(-1),0);
    assert.equal(state.simulation,solver);assert.equal(preview.baking,false);assert.equal(state.animationTime,2);
    assert.equal((globalThis as any).Timeline.time,2);assert.deepEqual(solver.snapshot(),savedSnapshot);
    assert.equal(physicsStore.state.preview.playback,'paused');
    f.fail=false;
    preview.state=null;physicsStore.state.preview.playback='stopped';bone.position.x=9;
    preview.ensureSimulation=()=>{preview.state={...state};};
    await preview.exportGif(options);
    assert.equal(preview.state,null);assert.equal(physicsStore.state.preview.playback,'stopped');
    assert.equal(bone.position.x,9);assert.equal((globalThis as any).Timeline.time,2);
  }finally{
    physicsStore.setPlayback('paused');Object.assign(physicsStore.state.preview,oldPreview);
    setPhysicsPreviewHook(oldHook);restore();f.restore();
  }
});
