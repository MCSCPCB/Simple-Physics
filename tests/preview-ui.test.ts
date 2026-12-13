import {test} from 'node:test';
import './native-bake.test';
import './gif-export.test';
import assert from 'node:assert/strict';
import {PhysicsPreview} from '../src/runtime/preview';
import {PhysicsViewport,curveEndpointToDisplay,curveEndpointFromDisplay} from '../src/runtime/viewport';
import * as ThreeSurface from './three-surface.js';
import {modelRotation,rotate as rotateModel} from '../src/runtime/ragdoll/core/math.mjs';
import {clearSceneCache} from '../src/runtime/blockbench';
import {Overlay} from '../src/runtime/ragdoll/blockbench/overlay.js';
import {attachNativeTimeline,hasActivePhysicsSimulation,setPreviewTime,pauseNativeTimeline,withNativeTimeline} from '../src/ui/native-timeline';
import {physicsStore,PhysicsStore} from '../src/state/store';
import {defaultPhysicsPreviewHook,getPhysicsPreviewHook,setPhysicsPreviewHook} from '../src/hooks/preview';
import {editPointWeights,runAuthoringTool} from '../src/ui/authoring-tools';
import {createPhysicsInspectorPanel} from '../src/ui/physics-panel';
import {createPhysicsWorldPanel} from '../src/ui/world-panel';
import {createVirtualObjectsPanel} from '../src/ui/virtual-objects-panel';
import {openBakeDialog,writeToCurrentAnimation,showBakeWarnings} from '../src/ui/bake-actions';
import {PHYSICS_MODE_ID} from '../src/constants';
import {normalizeDocument} from '../src/state/document';
import {
  CLOTH_PRESETS,
  COLLISION_PRESETS,
  RIGID_BODY_PRESETS,
  SOFT_BODY_PRESETS,
  createPinZoneObject,
  createCurveChainReference,
  createDefaultGroupPhysics,
  createDefaultProjectDocument
} from '../src/presets/physics-presets';
import {curveChainBindPoses} from '../src/runtime/curve-chain';
import {createPhysicsScene,simulatePhysicsScene} from '../src/runtime/scene';
import type {Vec3} from '../src/types/physics';

function curveViewportFixture(){
  const keys=['THREE','Project','Group','Blockbench','Undo','document','window','main_preview','Modes','canvasGridSize'];
  const globals=new Map(keys.map(k=>[k,(globalThis as any)[k]])),state=physicsStore.state,hook=getPhysicsPreviewHook();
  const T=ThreeSurface,root=new T.Object3D(),listeners=new Map<string,Function>(),windowListeners=new Map<string,Function>();
  const edits:any[]=[],messages:string[]=[],status:string[]=[],grids:boolean[][]=[];
  root.position.set(3,-2,4);root.rotation.set(.1,-.2,.3);
  class TestGroup {
    static all:TestGroup[]=[];static first_selected:TestGroup;
    children:any[]=[];parent:any='root';origin=[0,0,0];mesh=new T.Object3D();name:string;
    constructor(public uuid:string){this.name=uuid;root.add(this.mesh);}
    select(){TestGroup.first_selected=this;}
  }
  const groups=new Map(['curve','startParent','endParent','s0','s1','s2','s3','child','other'].map(id=>[id,new TestGroup(id)]));
  TestGroup.all=[...groups.values()];TestGroup.first_selected=groups.get('curve')!;
  groups.get('child')!.parent=groups.get('s1');
  groups.get('startParent')!.mesh.position.set(-3,2,1);
  groups.get('startParent')!.mesh.rotation.set(.3,-.4,.2);
  groups.get('endParent')!.mesh.position.set(0,6,0);
  const camera=new T.PerspectiveCamera(50,1,.1,1000);camera.position.set(15,13,30);camera.lookAt(0,0,0);camera.updateMatrixWorld(true);
  const preview={camera,controls:{enabled:true},calculateControlScale:()=>1,
    canvas:{style:{cursor:''},getBoundingClientRect:()=>({left:0,top:0,width:400,height:400})}};
  Object.assign(globalThis,{THREE:T,Group:TestGroup,Project:{uuid:'curve_viewport',format:{id:'bedrock'},model_3d:root},
    Modes:{id:PHYSICS_MODE_ID},main_preview:preview,
    document:{addEventListener:(n:string,f:Function)=>listeners.set(n,f),removeEventListener:(n:string)=>listeners.delete(n)},
    window:{addEventListener:(n:string,f:Function)=>windowListeners.set(n,f),removeEventListener:(n:string)=>windowListeners.delete(n)},
    Blockbench:{setStatusBarText:(s='')=>status.push(s),showQuickMessage:(s:string)=>messages.push(s),showMessageBox:(v:any)=>messages.push(v.message)},
    Undo:{initEdit(){edits.push({before:physicsStore.getUndoSnapshot()});},finishEdit(){edits.at(-1).after=physicsStore.getUndoSnapshot();}},
    canvasGridSize:(shift:boolean,ctrl:boolean)=>{grids.push([shift,ctrl]);return 1;}
  });
  physicsStore.state=new PhysicsStore().state;
  physicsStore.state.supportedFormat=true;
  const g=createDefaultGroupPhysics('curve'),c=g.curveChain;
  c.enabled=true;c.mode='segments';c.segmentGroupUuids=['s0','s1','s2','s3'];
  c.startEndpoint={parentGroupUuid:'startParent',position:[1,2,3],rotation:[17,-28,33],fixedLength:1};
  c.endEndpoint={parentGroupUuid:'endParent',position:[0,0,0],rotation:[0,0,0],fixedLength:1};
  physicsStore.state.document.groups.curve=g;physicsStore.state.document.world.virtualGround.enabled=false;
  physicsStore.state.selectedGroupUuid='curve';
  setPhysicsPreviewHook({...defaultPhysicsPreviewHook});physicsStore.notifyDocumentChanged();edits.length=0;
  const viewport:any=new PhysicsViewport();
  viewport.active=true;
  const nativeRefresh=viewport.refresh.bind(viewport);
  viewport.refresh=()=>{
    if(!viewport.active||viewport.finishDrag)return nativeRefresh();
    viewport.clear();viewport.addCurveChains(groups);
  };
  setPhysicsPreviewHook({...defaultPhysicsPreviewHook,onSelectionChange:()=>viewport.refresh()});
  physicsStore.selectCurveChainEndpoint('start');
  const event=(extra:any={})=>({button:0,clientX:200,clientY:200,shiftKey:false,ctrlKey:false,preventDefault(){},stopPropagation(){},...extra});
  return {T,root,groups,preview,viewport,edits,messages,status,grids,listeners,windowListeners,event,
    endpoint:()=>physicsStore.state.document.groups.curve.curveChain.startEndpoint,
    entry:()=>viewport.entries.find((e:any)=>e.side==='start'),
    cleanup(){
      viewport.unmount();setPhysicsPreviewHook({...defaultPhysicsPreviewHook});physicsStore.releaseProject('curve_viewport');
      physicsStore.state=state;setPhysicsPreviewHook(hook);
      for(const [k,v]of globals)if(v===undefined)delete (globalThis as any)[k];else (globalThis as any)[k]=v;
    }};
}

test('curve endpoints mirror Bedrock TRS bidirectionally, including rotated parent frames',()=>{
  const f=curveViewportFixture();
  try{
    for(const rotation of [[17,-28,33],[-125,89.9,175],[90,0,0],[0,90,45]] as Vec3[]){
      const source={position:[1.2,-3.4,5.6] as Vec3,rotation},display=curveEndpointToDisplay(source);
      const back=curveEndpointFromDisplay({position:display.position,quaternion:display.quaternion});
      assert.deepEqual(back.position,source.position);
      const q=modelRotation(source.rotation),round=modelRotation(back.rotation);
      assert.ok(Math.abs(q.reduce((s:number,n:number,i:number)=>s+n*round[i],0))>1-1e-9);
      for(const axis of [[1,0,0],[0,1,0],[0,0,1]]){
        const expected=rotateModel(q,axis),actual=new f.T.Vector3(-axis[0],axis[1],axis[2]).applyQuaternion(display.quaternion);
        assert.ok(actual.distanceTo(new f.T.Vector3(-expected[0],expected[1],expected[2]))<1e-9);
      }
    }
    const entry=f.entry(),parent=f.groups.get('startParent')!.mesh;
    f.root.updateMatrixWorld(true);
    const expected=parent.localToWorld(new f.T.Vector3(-1,2,3));
    assert.ok(entry.node.getWorldPosition(new f.T.Vector3()).distanceTo(expected)<1e-9);
    assert.equal(f.edits.length,0);assert.equal(physicsStore.state.selectedCurveEndpoint,'start');
    physicsStore.selectVirtualObject('virtual');assert.equal(physicsStore.state.selectedCurveEndpoint,null);
    physicsStore.selectCurveChainEndpoint('end');physicsStore.selectGroupByUuid('other');
    assert.equal(physicsStore.state.selectedCurveEndpoint,null);assert.equal(f.edits.length,0);
  }finally{f.cleanup();}
});

test('curve V/R drafts snap and commit exactly one real Undo transaction, while Escape and selection changes cancel',()=>{
  const f=curveViewportFixture();
  try{
    const before=structuredClone(f.endpoint()),entry=f.entry();
    f.root.updateMatrixWorld(true);
    const origin=entry.node.getWorldPosition(new f.T.Vector3()),worldQ=entry.node.getWorldQuaternion(new f.T.Quaternion());
    const axis=new f.T.Vector3(1,0,0).applyQuaternion(worldQ);
    let pointer=origin.clone();
    let pickedHandle=f.viewport.handles.find((h:any)=>h.axis===0).node;
    f.viewport.ray=()=>({intersectObject:(node:any)=>node===pickedHandle?[{distance:1}]:[],
      ray:{intersectPlane:(_p:any,out:any)=>out.copy(pointer)}});
    assert.equal(f.viewport.pointerDown(f.event()),true);
    assert.equal(f.preview.controls.enabled,false);
    for(const delta of [1.2,2.3]){
      pointer=origin.clone().addScaledVector(axis,delta);
      f.listeners.get('pointermove')!(f.event());
      assert.deepEqual(f.endpoint(),before);assert.equal(f.edits.length,0);
    }
    const expected=origin.clone().addScaledVector(axis,2).applyMatrix4(entry.node.parent.matrixWorld.clone().invert());
    f.listeners.get('pointerup')!();
    assert.equal(f.edits.length,1);assert.equal(f.preview.controls.enabled,true);assert.equal(f.listeners.size,0);
    assert.deepEqual(f.grids,[[false,false],[false,false]]);
    assert.ok(f.endpoint().position.every((n,i)=>Math.abs(n-[-expected.x,expected.y,expected.z][i])<1e-8));
    assert.deepEqual(f.edits[0].before.groups.curve.curveChain.startEndpoint,before);
    assert.deepEqual(f.edits[0].after.groups.curve.curveChain.startEndpoint,f.endpoint());
    assert.equal(physicsStore.state.document.groups.curve.curveChain.calibrationMode,'explicit');
    f.viewport.setGizmoMode('rotate');
    const rotated=f.entry(),rotationBefore=structuredClone(f.endpoint()),initialQ=rotated.node.quaternion.clone();
    f.root.updateMatrixWorld(true);
    const pivot=rotated.node.getWorldPosition(new f.T.Vector3()),q=rotated.node.getWorldQuaternion(new f.T.Quaternion());
    const rotateAxis=new f.T.Vector3(0,1,0).applyQuaternion(q);
    const startVector=new f.T.Vector3(1,0,0).applyQuaternion(q);
    pointer=pivot.clone().add(startVector);
    pickedHandle=f.viewport.handles.find((h:any)=>h.axis===1).node;
    assert.equal(f.viewport.pointerDown(f.event()),true);
    for(const degrees of [10,20]){
      pointer=pivot.clone().add(startVector.clone().applyAxisAngle(rotateAxis,degrees*Math.PI/180));
      f.listeners.get('pointermove')!(f.event({shiftKey:true}));
      assert.deepEqual(f.endpoint(),rotationBefore);assert.equal(f.edits.length,1);
    }
    f.listeners.get('pointerup')!();
    assert.equal(f.edits.length,2);
    const expectedQ=initialQ.multiply(new f.T.Quaternion().setFromAxisAngle(new f.T.Vector3(0,1,0),Math.PI/12));
    assert.ok(Math.abs(curveEndpointToDisplay(f.endpoint()).quaternion.dot(expectedQ))>1-1e-9);
    assert.ok(f.status.some(s=>/移动 X/.test(s)));assert.ok(f.status.some(s=>/旋转 Y.*15\.0/.test(s)));
    assert.equal(f.status.at(-1),'');
    for(const cancel of ['escape','selection','project','unmount']){
      physicsStore.selectGroupByUuid('curve');physicsStore.selectCurveChainEndpoint('start');
      const e=f.entry(),saved=structuredClone(f.endpoint());
      pointer=e.node.getWorldPosition(new f.T.Vector3()).add(new f.T.Vector3(1,0,0));
      assert.equal(f.viewport.startDrag(e,{axis:1,rotate:true},f.preview,f.event()),true);
      pointer.add(new f.T.Vector3(0,0,1));f.listeners.get('pointermove')!(f.event());
      if(cancel==='escape')f.listeners.get('keydown')!(f.event({key:'Escape'}));
      else if(cancel==='selection')physicsStore.selectGroupByUuid('other');
      else if(cancel==='project'){
        const project=(globalThis as any).Project;(globalThis as any).Project={...project,uuid:'other_project'};
        f.listeners.get('pointermove')!(f.event());(globalThis as any).Project=project;
      }else f.viewport.unmount();
      assert.deepEqual(f.endpoint(),saved);assert.equal(f.edits.length,2);
      assert.equal(f.listeners.size,0);assert.equal(f.windowListeners.size,0);assert.equal(f.preview.controls.enabled,true);
    }
    assert.deepEqual(f.messages,[]);
  }finally{f.cleanup();}
});

test('curve helper picking, live centerline coordinates and disposal leave no scene resources behind',()=>{
  const f=curveViewportFixture();
  try{
    const c=physicsStore.state.document.groups.curve.curveChain;
    const points:Vec3[]=[[0,0,0],[0,1,0],[1,2,0],[0,3,0],[0,4,0]];
    const reference=createCurveChainReference();reference.points=points;c.references=[reference];
    f.viewport.refresh();
    let attribute=f.viewport.curveLines[0].node.geometry.getAttribute('position');
    assert.ok(new f.T.Vector3().fromBufferAttribute(attribute,2).distanceTo(new f.T.Vector3(-1,2,0))<1e-6);
    // Live solver points replace the static, model-space reference centerline.
    f.viewport.setCurveChainPoints(new Map([['curve',points]]));f.viewport.refresh();
    const start=f.entry(),curve=f.viewport.curveLines[0];attribute=curve.node.geometry.getAttribute('position');
    f.root.updateMatrixWorld(true);
    const p=f.root.worldToLocal(start.node.localToWorld(new f.T.Vector3(-1,2,0)));
    assert.ok(new f.T.Vector3().fromBufferAttribute(attribute,2).distanceTo(p)<1e-6);
    const end=f.viewport.entries.find((e:any)=>e.side==='end');
    f.viewport.ray=()=>({intersectObject:(node:any)=>node===end.node?[{distance:1}]:[]});
    f.viewport.click(f.event({clientX:-1000,clientY:-1000}));
    assert.equal(physicsStore.state.selectedCurveEndpoint,'end');assert.equal(f.edits.length,0);
    const geometries=new Map<any,number>(),materials=new Map<any,number>();
    for(const node of [...f.viewport.entries.map((e:any)=>e.node),...f.viewport.curveLines.map((l:any)=>l.node)]){
      node.traverse((child:any)=>{
        if(child.geometry&&!geometries.has(child.geometry)){const g=child.geometry;geometries.set(g,0);g.addEventListener('dispose',()=>geometries.set(g,geometries.get(g)!+1));}
        for(const m of Array.isArray(child.material)?child.material:child.material?[child.material]:[]){
          if(!materials.has(m)){materials.set(m,0);m.addEventListener('dispose',()=>materials.set(m,materials.get(m)!+1));}
        }
      });
    }
    assert.ok(geometries.size>10);f.viewport.unmount();f.viewport.unmount();
    assert.ok([...geometries.values()].every(n=>n===1));assert.ok([...materials.values()].every(n=>n===1));
    assert.equal(physicsStore.state.selectedCurveEndpoint,null);assert.equal(f.viewport.entries.length,0);
    assert.equal(f.viewport.curveLines.length,0);assert.equal(f.root.children.length,f.groups.size);
    for(const g of f.groups.values())assert.equal(g.mesh.children.length,0);
    assert.equal(c.enabled,true);
  }finally{f.cleanup();}
});

test('curve inspector is compact, uses Store edits, filters descendants and shows diagnostics only when needed',()=>{
  const f=curveViewportFixture(),previousPanel=(globalThis as any).Panel;
  let component:any;
  (globalThis as any).Panel=class {constructor(_id:string,options:any){component=options.component;}};
  try{
    createPhysicsInspectorPanel();
    const data=component.data(),vm:any={...data,...component.methods};
    Object.defineProperty(vm,'curveChain',{get:()=>component.computed.curveChain.call(vm)});
    assert.deepEqual(data.componentTabs.map((t:any)=>t.key),['rigid_body','cloth','soft_body','curve_chain','collision']);
    assert.equal(data.fold.curveTransform,false);
    assert.match(component.template,/v-if="curveWarning" class="sp_warn_bar"/);
    assert.match(component.template,/v-if="fold.curveTransform"/);
    assert.match(component.template,/:disabled="curveChain.references.length >= 2"/);
    assert.match(component.template,/:title="p.description"/);
    assert.doesNotMatch(component.template,/v-model[^=]*="curveChain/);
    assert.equal(component.computed.curveWarning.call(vm),'');
    assert.ok(vm.curveParents('start').some((g:any)=>g.uuid==='startParent'));
    assert.ok(!vm.curveParents('start').some((g:any)=>['s0','s1','s2','s3','child'].includes(g.uuid)));
    vm.editCurveEndpoint('end',{parentGroupUuid:'s1'});
    assert.ok(vm.curveParents('end').some((g:any)=>g.uuid==='s1'),'retain a legacy invalid value for repair');
    vm.applyCurvePreset('cable');assert.equal(vm.curveChain.shapeRetention,.7);
    vm.editCurveNumber('minStretch',.9);assert.equal(vm.curveChain.minStretch,.9);
    const before=structuredClone(vm.curveChain);
    vm.editCurveNumber('minStretch',12);assert.deepEqual(vm.curveChain,before);assert.ok(f.messages.length);
    vm.selectCurveEndpoint('start');assert.equal(physicsStore.state.selectedCurveEndpoint,null);
    vm.selectCurveEndpoint('end');assert.equal(physicsStore.state.selectedCurveEndpoint,'end');
    const diagnostic:any={groupUuid:'curve',unreachable:true,extremeFlip:false,degenerateReferences:false,unsupportedScale:false,
      lengthResidual:2.125,bendResidual:3,endpointResidual:0,sectionResidual:0,warnings:['接口不可达']};
    setPhysicsPreviewHook({...defaultPhysicsPreviewHook,getCurveChainDiagnostics:()=>[diagnostic]});
    assert.match(component.computed.curveWarning.call(vm),/接口不可达.*2\.125.*3\.0°/);
    diagnostic.groupUuid='other';assert.equal(component.computed.curveWarning.call(vm),'');
    const notices=f.messages.length;
    diagnostic.groupUuid='curve';
    showBakeWarnings({diagnostics:[diagnostic,diagnostic]} as any);
    assert.equal(f.messages.length,notices+1);assert.match(f.messages.at(-1)!,/烘焙完成.*警告.*不可达/);
    showBakeWarnings({diagnostics:[]} as any);assert.equal(f.messages.length,notices+1);
  }finally{
    f.cleanup();if(previousPanel===undefined)delete (globalThis as any).Panel;else (globalThis as any).Panel=previousPanel;
  }
});

test('a curve endpoint owns exactly three gizmo handles even with an independently enabled collider',()=>{
  const f=curveViewportFixture(),codec=(globalThis as any).Codecs;
  (globalThis as any).Codecs={bedrock:{compile:()=>({'minecraft:geometry':[{
    description:{identifier:'geometry.curve_collider'},
    bones:[...f.groups.values()].map(g=>({name:g.name,pivot:[0,0,0]}))
  }]})}};
  try{
    physicsStore.state.document.groups.curve.collision.enabled=true;
    PhysicsViewport.prototype.refresh.call(f.viewport);
    assert.equal(f.viewport.handles.length,3);
    assert.equal(f.viewport.gizmo.parent,f.entry().node);
    assert.ok(f.viewport.entries.some((e:any)=>e.object.kind==='collider'));
    physicsStore.setCurveChainEnabled('curve',false);
    assert.equal(physicsStore.state.selectedCurveEndpoint,null);
    assert.equal(f.viewport.gizmo,null,'disabling the chain redraws the cleared endpoint selection');
  }finally{
    f.cleanup();if(codec===undefined)delete (globalThis as any).Codecs;else (globalThis as any).Codecs=codec;
  }
});

test('physics viewport cleanup releases its ground helper exactly once',()=>{
  let freed=0,geometries=0;
  class Material { constructor(public parameters:any){} dispose(){freed++;} }
  class Grid {
    visible=true;position={y:0};geometry={dispose(){geometries++;}};
    constructor(public material:any) {}
    removeFromParent(){}
  }
  (globalThis as any).THREE={LineBasicMaterial:Material,GridHelper:Grid};
  try{
    const viewport=new PhysicsViewport() as any;
    viewport.ground=new Grid(new Material({color:0x777777}));
    viewport.unmount();viewport.unmount();
    assert.equal(freed,1);assert.equal(geometries,1);
  }finally{delete (globalThis as any).THREE;}
});

test('inherited collider overlays attach to child meshes while retaining the settings owner for picking',()=>{
  class Values {values:number[]=[];fromArray(a:number[]){this.values=a;return this;}copy(q:any){this.values=q.values;return this;}}
  class Node {
    children:any[]=[];parent:any;position=new Values();quaternion=new Values();renderOrder=0;
    constructor(public geometry?:any,public material?:any){}
    add(n:any){n.parent=this;this.children.push(n);}
    traverse(fn:any){fn(this);this.children.forEach(c=>c.traverse(fn));}
    removeFromParent(){if(this.parent)this.parent.children=this.parent.children.filter((n:any)=>n!==this);}
  }
  class Geometry {dispose(){}}
  class Material {constructor(public options:any){}dispose(){}}
  class Quaternion {values:number[];constructor(...v:number[]){this.values=v;}}
  const parent={name:'upper',origin:[0,0,0],mesh:new Node()},child={name:'head',origin:[0,8,0],mesh:new Node()};
  Object.assign(globalThis,{THREE:{BoxGeometry:Geometry,EdgesGeometry:Geometry,LineSegments:Node,LineBasicMaterial:Material,Quaternion},
    Group:{all:[parent,child]}});
  try{
    const overlay=new Overlay();
    overlay.draw({joints:{}},{bodies:{upper:{bone:'upper',center:[0,0,0],
      shapes:[{bone:'head',type:'box',center:[2,10,0],size:[2,4,2],rotation:[0,0,0]}]}}},0,{});
    assert.equal(overlay.picks.length,1);assert.equal(overlay.picks[0].body,'upper');
    assert.equal(overlay.picks[0].node.parent,child.mesh);
    assert.deepEqual(overlay.picks[0].node.position.values,[-2,2,0]);
    overlay.clear();assert.equal(child.mesh.children.length,0);
  }finally{delete (globalThis as any).THREE;delete (globalThis as any).Group;}
});

function nativeFixture(){
  const listeners=new Map<string,(data?:any)=>void>();
  const emit=(event:string,data?:any)=>listeners.get(event)?.(data);
  let rendered=0,animationController=false,textureFrames=0;
  const icons:string[]=[],messages:string[]=[];
  const timeline={time:0,playing:false,playback_speed:100,
    start(){this.playing=true;icons.push('pause');emit('timeline_play');(globalThis as any).Animator.preview();},
    pause(){(globalThis as any).Animator.preview();this.playing=false;icons.push('play_arrow');emit('timeline_pause');},
    setTime(t:number){this.time=t;}
  };
  const condition={modes:['animate'],method:()=>!animationController};
  const panels={timeline:{condition},animations:{condition}};
  const actions={play_animation:{condition,setIcon(icon:string){icons.push(icon);}},
    timeline_frame_forth:{
      condition:{modes:['animate','edit','paint'],method:()=>false},
      onClick(){
        if((globalThis as any).Modes.animate||(globalThis as any).Prop.active_panel==='timeline'){
          timeline.setTime(timeline.time+1/24);(globalThis as any).Animator.preview();
        }else textureFrames++;
      }
    }};
  Object.assign(globalThis,{Timeline:timeline,Modes:{id:PHYSICS_MODE_ID},Project:{format:{id:'bedrock'}},
    Panels:panels,BarItems:actions,Prop:{active_panel:'preview'},
    Condition:(c:any):boolean=>typeof c==='function'?c():
      (!c?.modes||c.modes.includes((globalThis as any).Modes.id))&&(!c?.method||c.method()),
    Animator:{preview(){rendered++;emit('display_animation_frame');}},
    Blockbench:{
      on:(name:string,fn:any)=>{listeners.set(name,fn);return{delete(){listeners.delete(name);}};},
      showMessageBox({message}:{message:string}){messages.push(message);}
    }});
  return {timeline,panels,actions,condition,listeners,emit,icons,messages,
    get rendered(){return rendered;},get textureFrames(){return textureFrames;},
    controller(value:boolean){animationController=value;},
    cleanup(){
      for(const key of ['Timeline','Modes','Project','Panels','BarItems','Prop','Condition','Blockbench','Animator'])delete (globalThis as any)[key];
    }};
}

test('native timeline plays raw animation when no physics component is enabled yet',()=>{
  const f=nativeFixture(),restore=attachNativeTimeline();
  physicsStore.state.document.groups={};
  try{
    f.timeline.start();
    assert.equal(f.timeline.playing,true);
    assert.equal(physicsStore.state.preview.playback,'stopped');
    assert.equal(f.messages.length,0);
    f.timeline.pause();
    assert.equal(f.timeline.playing,false);
  }finally{
    restore();f.cleanup();
  }
});

test('curve authoring leaves native playback and scrubbing free until recording, then seeks once at exact time',async()=>{
  const f=nativeFixture(),previousState=physicsStore.state,previousHook=getPhysicsPreviewHook();
  const globals=['THREE','Group','Undo','requestAnimationFrame','cancelAnimationFrame'];
  const previous=new Map(globals.map(k=>[k,(globalThis as any)[k]]));
  physicsStore.state=new PhysicsStore().state;
  const group=createDefaultGroupPhysics('curve'),c=group.curveChain;
  c.enabled=true;c.mode='segments';c.segmentGroupUuids=['s0','s1','s2','s3'];
  c.startEndpoint.parentGroupUuid='start';c.endEndpoint.parentGroupUuid='end';
  const geometry:any={description:{identifier:'geometry.authoring'},bones:[
    {name:'curve'},{name:'start'},{name:'end',pivot:[0,4,0]},
    ...c.segmentGroupUuids.map((name,i)=>({name,parent:'curve',pivot:[0,i,0]}))]};
  class TestGroup {static all:any[]=[];static first_selected:any;children:any[]=[];parent:any='root';constructor(public uuid:string,public name=uuid){}}
  TestGroup.all=geometry.bones.map((b:any)=>new TestGroup(b.name));TestGroup.first_selected=TestGroup.all[0];
  const bindings=TestGroup.all.map(g=>({uuid:g.uuid,name:g.name,path:g.name})),poses=curveChainBindPoses(geometry);
  Object.assign(globalThis,{Group:TestGroup,THREE:ThreeSurface,Undo:{initEdit(){},finishEdit(){}},
    requestAnimationFrame:()=>1,cancelAnimationFrame(){}});
  physicsStore.state.document.groups.curve=group;physicsStore.state.selectedGroupUuid='curve';
  setPhysicsPreviewHook({...defaultPhysicsPreviewHook});
  const restore=attachNativeTimeline();
  try{
    assert.equal(hasActivePhysicsSimulation(),false);
    f.timeline.start();f.timeline.setTime(1.2345);(globalThis as any).Animator.preview();
    assert.equal(f.timeline.playing,true);assert.equal(physicsStore.state.preview.playback,'stopped');
    assert.deepEqual(f.messages,[]);
    f.timeline.pause();
    physicsStore.recordCurveChainReference('curve',{id:'recorded',geometry,bindings,poses,recordedTime:f.timeline.time});
    assert.equal(hasActivePhysicsSimulation(),true);
    const scene=createPhysicsScene(physicsStore.state.document,geometry,bindings),sim=simulatePhysicsScene(scene,poses);
    const preview:any=new PhysicsPreview(),root=new ThreeSurface.Object3D(),calls:any[]=[];
    preview.state={project:(globalThis as any).Project,scene,groups:[],root,animationTime:0,simulation:{
      ...sim,setPoses(){sim.setPoses(poses);},step(dt:number){calls.push(['step',dt]);sim.step(dt);},
      restore(){assert.fail('curve seek cannot replay a dynamic checkpoint');}
    }};
    preview.ensureSimulation=()=>{};
    preview.sampleAnimation=(time:number)=>calls.push(['sample',time]);
    preview.draw=()=>calls.push(['draw']);
    setPhysicsPreviewHook({...defaultPhysicsPreviewHook,onPlaybackChange(){},onSeek:t=>preview.onSeek(t)});
    f.timeline.setTime(4.12345);(globalThis as any).Animator.preview();await Promise.resolve();
    assert.equal(physicsStore.state.preview.playback,'paused');
    assert.deepEqual(calls,[['sample',4.12345],['step',0],['draw']]);
    calls.length=0;
    f.timeline.start();await Promise.resolve();await Promise.resolve();
    assert.equal(f.timeline.playing,false);assert.equal(physicsStore.state.preview.playback,'playing');
    physicsStore.setPlayback('paused');calls.length=0;
    f.timeline.setTime(7.12345);(globalThis as any).Animator.preview();await Promise.resolve();
    assert.deepEqual(calls,[['sample',7.12345],['step',0],['draw']]);
    assert.equal(preview.state.animationTime,7.12345);assert.deepEqual(f.messages,[]);
    physicsStore.state.document.groups.curve.curveChain.segmentGroupUuids=['s0','s1','s2'];
    assert.equal(hasActivePhysicsSimulation(),false);
  }finally{
    physicsStore.resetPreview();restore();physicsStore.state=previousState;setPhysicsPreviewHook(previousHook);
    f.cleanup();for(const [k,v]of previous)if(v===undefined)delete (globalThis as any)[k];else (globalThis as any)[k]=v;
  }
});

test('native timeline drives physics in physics mode and keeps animation mode intact',()=>{
  const f=nativeFixture(),original={...f.timeline},originalFrame=f.actions.timeline_frame_forth.onClick;
  const g=createDefaultGroupPhysics('g1');g.rigidBody.enabled=true;
  physicsStore.state.document.groups={g1:g};
  const restore=attachNativeTimeline();
  let steps=0,playStates:string[]=[];
  const callbacks=new Map<number,FrameRequestCallback>();let id=0;
  Object.assign(globalThis,{
    requestAnimationFrame:(fn:FrameRequestCallback)=>{callbacks.set(++id,fn);return id;},
    cancelAnimationFrame:(n:number)=>callbacks.delete(n)
  });
  setPhysicsPreviewHook({...defaultPhysicsPreviewHook,onSeek(){},onPlaybackChange(s){playStates.push(s);},onAdvance(){steps++;}});
  try{
    assert.equal(f.timeline.start,original.start);
    assert.equal(f.timeline.pause,original.pause);
    assert.equal(f.timeline.setTime,original.setTime);
    assert.equal((f.panels.timeline.condition as any)(),true);
    f.controller(true);assert.equal((f.panels.timeline.condition as any)(),false);f.controller(false);
    // In physics mode, starting timeline hands playback to physics simulation cleanly.
    f.timeline.start();
    assert.equal(f.timeline.playing,false);
    assert.equal(physicsStore.state.preview.playback,'playing');
    assert.equal(playStates.at(-1),'playing');
    f.actions.timeline_frame_forth.onClick();
    assert.equal(steps,1);assert.equal(f.textureFrames,0);
    assert.equal((globalThis as any).Prop.active_panel,'preview');
    physicsStore.resetPreview();
    // Outside physics mode, native timeline and animation mode behave untouched.
    (globalThis as any).Modes.id='animate';
    assert.equal((f.panels.timeline.condition as any)(),true);
    f.timeline.setTime(2);f.timeline.start();assert.equal(f.timeline.playing,true);
    f.timeline.pause();assert.equal(f.timeline.playing,false);
    (globalThis as any).Modes.id='edit';
    assert.equal((f.panels.timeline.condition as any)(),false);
    f.actions.timeline_frame_forth.onClick();assert.equal(f.textureFrames,1);
    restore();
    assert.equal(f.actions.timeline_frame_forth.onClick,originalFrame);
    assert.equal(f.panels.timeline.condition,f.condition);assert.equal(f.listeners.size,0);
  }finally{
    physicsStore.resetPreview();setPhysicsPreviewHook(defaultPhysicsPreviewHook);
    physicsStore.state.document.groups={};
    delete (globalThis as any).requestAnimationFrame;delete (globalThis as any).cancelAnimationFrame;
    restore();f.cleanup();
  }
});

test('paused seeking preserves physics and animation selection alone resets it',()=>{
  const f=nativeFixture(),restore=attachNativeTimeline();
  let resets=0,steps=0,seeks=0;
  setPhysicsPreviewHook({...defaultPhysicsPreviewHook,onReset(){
    resets++;setPreviewTime(.25);(globalThis as any).Animator.preview();
  },onPlaybackChange(){},onAdvance(){steps++;},onSeek(){seeks++;}});
  try{
    physicsStore.state.preview.playback='paused';
    f.timeline.setTime(3);(globalThis as any).Animator.preview();
    assert.equal(resets,0);assert.equal(steps,0);assert.equal(seeks,1);assert.equal(f.timeline.time,3);
    assert.equal(physicsStore.state.preview.playback,'paused');
    f.emit('select_animation');
    assert.equal(resets,1);assert.equal(seeks,2);assert.equal(f.timeline.time,3);
    assert.equal(physicsStore.state.preview.playback,'paused');
    assert.equal(f.messages.length,0);
  }finally{
    physicsStore.state.preview.playback='stopped';setPhysicsPreviewHook(defaultPhysicsPreviewHook);
    restore();f.cleanup();
  }
});

test('sampling and pausing the native timeline inside physics cannot reset or recurse',()=>{
  const f=nativeFixture(),restore=attachNativeTimeline();let resets=0,seeks=0;
  physicsStore.state.preview.playback='paused';
  setPhysicsPreviewHook({...defaultPhysicsPreviewHook,onReset(){resets++;},onSeek(){seeks++;}});
  try{
    f.timeline.playing=true;pauseNativeTimeline();
    withNativeTimeline(()=>{setPreviewTime(1);(globalThis as any).Animator.preview();});
    assert.equal(resets,0);assert.equal(f.timeline.playing,false);assert.equal(f.timeline.time,1);
    assert.throws(()=>withNativeTimeline(()=>{throw new Error('sample failed');}));
    (globalThis as any).Animator.preview();assert.equal(resets,0);assert.equal(seeks,1);
  }finally{
    physicsStore.state.preview.playback='stopped';setPhysicsPreviewHook(defaultPhysicsPreviewHook);
    restore();f.cleanup();
  }
});

test('physics playback, speed, stepping and failed initialization do not replace native controls',()=>{
  const f=nativeFixture(),store=new PhysicsStore();
  let steps=0,resets=0,attempts=0;
  const callbacks=new Map<number,FrameRequestCallback>();let id=0;
  Object.assign(globalThis,{
    requestAnimationFrame:(fn:FrameRequestCallback)=>{callbacks.set(++id,fn);return id;},
    cancelAnimationFrame:(n:number)=>callbacks.delete(n)
  });
  setPhysicsPreviewHook({...defaultPhysicsPreviewHook,
    onPlaybackChange(){},onAdvance(){steps++;},onReset(){resets++;}
  });
  try{
    store.setPreviewSpeed(.5);store.setPlayback('playing');
    assert.equal(callbacks.size,1);assert.equal(f.timeline.playing,false);
    assert.equal(f.timeline.playback_speed,100);assert.equal(f.icons.at(-1),'pause');
    store.stepPreviewFrame();
    assert.equal(callbacks.size,0);assert.equal(store.state.preview.playback,'paused');
    assert.equal(store.state.preview.frame,1);assert.equal(steps,1);
    store.resetPreview();assert.equal(resets,1);assert.equal(store.state.preview.frame,0);
    assert.equal(f.icons.at(-1),'play_arrow');
    setPhysicsPreviewHook({...defaultPhysicsPreviewHook,onPlaybackChange(){attempts++;throw new Error('invalid scene');}});
    store.setPlayback('playing');
    assert.equal(attempts,1);assert.equal(callbacks.size,0);
    assert.deepEqual(f.messages,['invalid scene']);assert.equal(f.icons.at(-1),'play_arrow');
  }finally{
    setPhysicsPreviewHook(defaultPhysicsPreviewHook);store.dispose();f.cleanup();
    delete (globalThis as any).requestAnimationFrame;delete (globalThis as any).cancelAnimationFrame;
  }
});

test('preview reset restores saved animation transforms after Canvas updates and respects project switches',()=>{
  const f=nativeFixture(),preview=new PhysicsPreview() as any;
  const value=(n:number)=>({n,copy(other:{n:number}){this.n=other.n;}});
  const mesh={position:value(8),quaternion:value(8),scale:value(8),visible:false,updateMatrix(){}};
  const cube={visible:false};let disposed=0,updated=0;
  const saved={mesh,position:value(1),quaternion:value(2),scale:value(3),visible:true};
  Object.assign(globalThis,{Canvas:{updateAll(){updated++;mesh.position.n=0;mesh.scale.n=0;}}});
  const state=()=>({project:(globalThis as any).Project,originalTime:.5,
    root:{updateMatrixWorld(){}},saved:[saved],cubes:[{mesh:cube,visible:true}],
    generated:{dispose(){disposed++;}}});
  try{
    preview.state=state();f.timeline.time=4;
    preview.onReset();preview.onReset();
    assert.equal(updated,1);assert.equal(disposed,1);
    assert.deepEqual([mesh.position.n,mesh.quaternion.n,mesh.scale.n],[1,2,3]);
    assert.equal(mesh.visible,true);assert.equal(cube.visible,true);assert.equal(f.timeline.time,.5);
    preview.state=state();(globalThis as any).Project={};f.timeline.time=9;
    preview.onReset();
    assert.equal(updated,1);assert.equal(f.timeline.time,9);assert.equal(disposed,2);
  }finally{delete (globalThis as any).Canvas;f.cleanup();}
});

test('pausing a preview draws the final state without a solver step or replay',()=>{
  const preview=new PhysicsPreview() as any;let draws=0;
  preview.draw=()=>{draws++;};
  preview.ensureSimulation=()=>{throw new Error('pause must not initialize a solver');};
  preview.onPlaybackChange('paused');assert.equal(draws,1);
});

function seekFixture(){
  const f=nativeFixture(),preview=new PhysicsPreview() as any;
  class Value {
    constructor(public n=0){}
    clone(){return new Value(this.n);}
    copy(value:Value){this.n=value.n;return this;}
  }
  class Matrix4 {copy(){return this;}invert(){return this;}}
  const root={position:new Value(9),quaternion:new Value(),scale:new Value(1),visible:true,
    matrixWorld:{},updateMatrix(){},updateMatrixWorld(){}};
  const uiTimes:number[]=[],sampleTimes:number[]=[],draws:number[]=[];
  let frame=0,steps=0;
  const simulation={
    restore(snapshot:any){frame=snapshot.time*60;},
    snapshot(){return {time:frame/60,variables:{frame}};},
    setPoses(){},
    step(){frame++;steps++;}
  };
  const sync=physicsStore.state.preview.syncWithAnimation;
  physicsStore.state.preview.syncWithAnimation=true;
  Object.assign(globalThis,{THREE:{Matrix4}});
  Object.assign((globalThis as any).Animator,{selected:{length:10,loop:'hold'},
    preview(){sampleTimes.push(f.timeline.time);root.position.n=-f.timeline.time;f.emit('display_animation_frame');}});
  f.timeline.time=3;
  f.timeline.setTime=(time:number)=>{uiTimes.push(time);f.timeline.time=time;};
  preview.state={project:(globalThis as any).Project,groups:[],root,simulation,
    animationTime:0,originalTime:3,saved:[{mesh:root}],cubes:[],generated:null};
  preview.history.put(0,simulation.snapshot());
  preview.draw=()=>{draws.push(preview.state.animationTime);root.position.n=preview.state.animationTime;};
  return {...f,preview,root,uiTimes,sampleTimes,draws,get steps(){return steps;},
    cleanup(){physicsStore.state.preview.syncWithAnimation=sync;delete (globalThis as any).THREE;f.cleanup();}};
}

test('world panel keeps unfinished fx numbers across frames and never persists temporary edits',()=>{
  const previousPanel=(globalThis as any).Panel,hook=getPhysicsPreviewHook();
  let component:any,live=1;
  (globalThis as any).Panel=class {constructor(_id:string,options:any){component=options.component;}};
  try{
    createPhysicsWorldPanel({onOpenModel(){},onOpenExportDialog(){}});
    const ui=new PhysicsStore().state,vm={...component.data(),...component.methods,ui};
    ui.document.world.previewInputs=[{key:'v.wind',value:2}];
    setPhysicsPreviewHook({...defaultPhysicsPreviewHook,getInput:()=>live,setInput:(_,value)=>{live=value;return true;}});
    ui.preview.playback='playing';
    assert.equal(vm.inputValue('v.wind'),1);
    vm.inputDraft={key:'v.wind',text:'-0.'};
    ui.preview.frame++;
    assert.equal(vm.inputValue('v.wind'),'-0.');
    assert.equal(live,1);
    ui.preview.playback='paused';
    vm.setInput('v.wind',{valueAsNumber:-.25});
    assert.equal(vm.inputValue('v.wind'),-.25);
    setPhysicsPreviewHook(defaultPhysicsPreviewHook);
    vm.setInput('v.wind',{valueAsNumber:7});
    ui.preview.playback='stopped';
    assert.equal(vm.inputValue('v.wind'),2);
    assert.deepEqual(ui.document.world.previewInputs,[{key:'v.wind',value:2}]);
  }finally{
    setPhysicsPreviewHook(hook);
    if(previousPanel===undefined)delete (globalThis as any).Panel;else (globalThis as any).Panel=previousPanel;
  }
});

test('live fx edits survive checkpoint seeks, branch on edit and leave project defaults untouched',async({mock})=>{
  mock.method(performance,'now',()=>0);
  mock.method(physicsStore,'cancelPendingSeek',()=>{});
  const f=seekFixture(),doc=createDefaultProjectDocument();
  doc.world.previewInputs=[{key:'v.wind',value:2}];
  const {simulation}=f.preview.state;
  f.preview.state.scene={document:doc};
  simulation.inputs=new Map([['v.wind',2]]);
  try{
    await f.preview.onSeek(.2);
    assert.equal(f.preview.setInput('v.wind',5),true);
    await f.preview.onSeek(.5);
    assert.equal(f.preview.getInput('v.wind'),5);
    await f.preview.onSeek(.1);
    assert.equal(f.preview.getInput('v.wind'),2);
    await f.preview.onSeek(.5);
    assert.equal(f.preview.getInput('v.wind'),5);
    await f.preview.onSeek(.1);
    f.preview.setInput('v.wind',8);
    await f.preview.onSeek(.5);
    assert.equal(f.preview.getInput('v.wind'),8);
    assert.equal(doc.world.previewInputs[0].value,2);
  }finally{f.cleanup();}
});

test('seeking forward and backward publishes only the target and caches dense checkpoints plus the exact target',async({mock})=>{
  mock.method(performance,'now',()=>0);
  const f=seekFixture(),restore=attachNativeTimeline();
  let recursiveSeeks=0;
  setPhysicsPreviewHook({...defaultPhysicsPreviewHook,onSeek(){recursiveSeeks++;}});
  physicsStore.state.preview.playback='paused';
  try{
    await f.preview.onSeek(.75);
    assert.deepEqual(f.uiTimes,[.75]);
    assert.deepEqual(f.draws,[.75]);
    assert.equal(f.timeline.time,.75);assert.equal(f.steps,45);
    assert.equal(f.preview.history.at(29).frame,20);
    assert.equal(f.preview.history.at(45).frame,45);
    await f.preview.onSeek(.2);
    assert.deepEqual(f.uiTimes,[.75,.2]);
    assert.deepEqual(f.draws,[.75,.2]);
    assert.equal(f.timeline.time,.2);assert.equal(f.steps,47);
    assert.equal(f.preview.history.at(12).frame,12);
    await f.preview.onSeek(.75);
    assert.equal(f.steps,47,'revisiting a cached target must not replay');
    assert.equal(f.timeline.time,.75);assert.equal(f.root.position.n,.75);
    assert.equal(recursiveSeeks,0);
    // Loop/clamp input times must not move the visible cursor off its target.
    (globalThis as any).Animator.selected.length=.1;
    (globalThis as any).Animator.selected.loop='loop';
    await f.preview.onSeek(.205);
    assert.equal(f.timeline.time,.205);assert.equal(f.uiTimes.at(-1),.205);
    assert.ok(f.sampleTimes.at(-1)!<.1);
  }finally{
    physicsStore.state.preview.playback='stopped';setPhysicsPreviewHook(defaultPhysicsPreviewHook);
    restore();f.cleanup();
  }
});

test('long seeks yield after 12ms with the target cursor and previous visible pose, then draw once',async({mock})=>{
  let now=0,yields=0;
  mock.method(performance,'now',()=>now+=7);
  const f=seekFixture();
  (globalThis as any).requestAnimationFrame=(callback:()=>void)=>{
    yields++;
    assert.equal(f.timeline.time,.5);
    assert.equal(f.root.position.n,9,'intermediate animation poses must not reach the render loop');
    assert.equal(f.draws.length,0);
    callback();
  };
  try{
    await f.preview.onSeek(.5);
    assert.equal(yields,14,'two 7ms frames per slice');
    assert.deepEqual(f.uiTimes,[.5]);assert.deepEqual(f.draws,[.5]);
    assert.equal(f.timeline.time,.5);assert.equal(f.root.position.n,.5);
  }finally{delete (globalThis as any).requestAnimationFrame;f.cleanup();}
});

test('a superseded seek cannot restore its old cursor or draw after a newer seek finishes',async({mock})=>{
  let now=0;
  mock.method(performance,'now',()=>now+=121);
  const f=seekFixture(),callbacks:Array<()=>void>=[];
  (globalThis as any).requestAnimationFrame=(callback:()=>void)=>callbacks.push(callback);
  try{
    const obsolete=f.preview.onSeek(.5);
    assert.equal(callbacks.length,1);
    await f.preview.onSeek(1/60);
    callbacks.shift()!();await obsolete;
    assert.deepEqual(f.draws,[1/60]);
    assert.equal(f.timeline.time,1/60);
    assert.equal(f.root.position.n,1/60);
  }finally{delete (globalThis as any).requestAnimationFrame;f.cleanup();}
});

test('failed silent sampling restores the target cursor and the previously visible pose',async()=>{
  const f=seekFixture();
  (globalThis as any).Animator.preview=()=>{f.root.position.n=-1;throw new Error('sample failed');};
  try{
    await assert.rejects(f.preview.onSeek(.5),/sample failed/);
    assert.deepEqual(f.uiTimes,[.5]);assert.equal(f.timeline.time,.5);
    assert.equal(f.root.position.n,9);assert.equal(f.draws.length,0);
  }finally{f.cleanup();}
});

test('initializing a simulation samples zero silently without drawing or changing the visible pose or cursor',({mock})=>{
  const f=nativeFixture(),preview=new PhysicsPreview() as any;
  class Vector {
    constructor(public x=0,public y=0,public z=0,public w=1){}
    clone(){return new Vector(this.x,this.y,this.z,this.w);}
    copy(v:Vector){Object.assign(this,v);return this;}
  }
  class Matrix4 {
    copy(){return this;}invert(){return this;}multiplyMatrices(){return this;}
    decompose(_p:Vector,_q:Vector,s:Vector){s.x=s.y=s.z=1;}
  }
  const mesh=()=>({position:new Vector(7),quaternion:new Vector(),scale:new Vector(1,1,1),
    visible:true,matrixWorld:{},updateMatrix(){},updateMatrixWorld(){}});
  const root=mesh(),bone=mesh(),cube={visible:true};
  class GroupMock {static all=[{uuid:'body',name:'body',parent:null,mesh:bone}];}
  const document=createDefaultProjectDocument(),group=createDefaultGroupPhysics('body');
  group.rigidBody.enabled=true;document.groups={body:group};
  const previous={document:physicsStore.state.document,supported:physicsStore.state.supportedFormat,
    sync:physicsStore.state.preview.syncWithAnimation};
  const uiTimes:number[]=[],samples:number[]=[];let draws=0;
  Object.assign(globalThis,{THREE:{Matrix4,Vector3:Vector,Quaternion:Vector},Group:GroupMock,Cube:{all:[{mesh:cube}]},
    Codecs:{bedrock:{compile:()=>({'minecraft:geometry':[{description:{identifier:'geometry.seek'},
      bones:[{name:'body',pivot:[0,0,0],cubes:[{origin:[-1,-1,-1],size:[2,2,2]}]}]}]})}},
    Canvas:{updateAll(){}}});
  Object.assign((globalThis as any).Project,{uuid:'seek-init',model_3d:root});
  Object.assign((globalThis as any).Animator,{selected:{length:10},preview(){
    samples.push(f.timeline.time);bone.position.x=0;cube.visible=false;
  }});
  physicsStore.state.document=document;physicsStore.state.supportedFormat=true;
  physicsStore.state.preview.syncWithAnimation=true;
  f.timeline.time=2.5;f.timeline.setTime=time=>{uiTimes.push(time);f.timeline.time=time;};
  preview.buildOverlay=()=>{};preview.draw=()=>{draws++;};
  clearSceneCache();
  try{
    preview.ensureSimulation();
    assert.deepEqual(samples,[0]);assert.deepEqual(uiTimes,[]);
    assert.equal(f.timeline.time,2.5);assert.equal(draws,0);
    assert.equal(bone.position.x,7);assert.equal(cube.visible,true);
    assert.equal(preview.history.at(0).frame,0);
    preview.state=null;
    mock.method((globalThis as any).Animator,'preview',()=>{bone.position.x=0;throw new Error('init sample failed');});
    assert.throws(()=>preview.ensureSimulation(),/init sample failed/);
    assert.equal(f.timeline.time,2.5);assert.equal(bone.position.x,7);
  }finally{
    physicsStore.state.document=previous.document;physicsStore.state.supportedFormat=previous.supported;
    physicsStore.state.preview.syncWithAnimation=previous.sync;
    clearSceneCache();
    for(const key of ['THREE','Group','Cube','Codecs','Canvas'])delete (globalThis as any)[key];
    f.cleanup();
  }
});

test('viewport context menus select virtual hits, expose native actions, and leave native empty-space behavior alone',({mock})=>{
  const viewport=new PhysicsViewport() as any,menus:any[]=[],selected:string[]=[],actions:string[]=[];
  const node={visible:true},colliderNode={visible:true};
  const object={id:'zone',kind:'pin_zone',visible:true,pointKeys:['p0']};
  let hit:any=node,prevented=0,stopped=0;
  const event={clientX:50,clientY:50,preventDefault(){prevented++;},stopPropagation(){stopped++;}} as MouseEvent;
  Object.assign(globalThis,{Modes:{id:PHYSICS_MODE_ID},Project:{model_3d:{updateMatrixWorld(){}}},
    main_preview:{canvas:{}},Menu:class {
      constructor(public structure:any[]){}
      open(event:any){menus.push({structure:this.structure,event});}
    }});
  mock.method(physicsStore,'selectVirtualObject',(id:string)=>selected.push(id));
  mock.method(physicsStore,'duplicateVirtualObject',(id:string)=>actions.push('copy:'+id));
  mock.method(physicsStore,'toggleVirtualObjectVisibility',(id:string)=>actions.push('visibility:'+id));
  mock.method(physicsStore,'deleteVirtualObject',(id:string)=>actions.push('delete:'+id));
  viewport.active=true;
  viewport.entries=[{object,node},{object:{id:'bone'},node:colliderNode,groupUuid:'body'}];
  viewport.ray=()=>({intersectObject:(target:any)=>target===hit?[{distance:1}]:[]});
  try{
    assert.equal(viewport.contextMenu(event),true);
    assert.deepEqual(selected,['zone']);assert.equal(prevented,1);assert.equal(stopped,1);
    assert.equal(menus[0].event,event);
    assert.deepEqual(menus[0].structure.map((item:any)=>typeof item==='string'?item:[item.name,item.icon]),
      [['复制','content_copy'],['隐藏','visibility_off'],'_',['删除','delete']]);
    menus[0].structure[0].click();menus[0].structure[1].click();menus[0].structure[3].click();
    assert.deepEqual(actions,['copy:zone','visibility:zone','delete:zone']);
    hit=null;assert.equal(viewport.contextMenu(event),false);
    hit=colliderNode;assert.equal(viewport.contextMenu(event),false);
    hit=node;node.visible=false;assert.equal(viewport.contextMenu(event),false);
    node.visible=true;(globalThis as any).Modes.id='animate';assert.equal(viewport.contextMenu(event),false);
    (globalThis as any).Modes.id=PHYSICS_MODE_ID;viewport.active=false;assert.equal(viewport.contextMenu(event),false);
    assert.equal(prevented,1);assert.equal(stopped,1);assert.equal(menus.length,1);
  }finally{for(const key of ['Modes','Project','main_preview','Menu'])delete (globalThis as any)[key];}
});

test('baking into the current animation replaces only baked physical channels and records native undo',({mock})=>{
  class BoneAnimatorMock {
    keyframes:any[]=[];
    constructor(public uuid:string,public animation:any,public name:string){}
    addKeyframe(data:any){
      const frame={...data,remove:()=>{this.keyframes=this.keyframes.filter(k=>k!==frame);}};
      this.keyframes.push(frame);return frame;
    }
  }
  let selected=0;
  const animation={name:'walk',length:1,snapping:24,loop:'loop',override:false,
    animators:{} as Record<string,BoneAnimatorMock>,select(){selected++;}};
  const physical=new BoneAnimatorMock('physics',animation,'cape');
  const body=new BoneAnimatorMock('body',animation,'body');
  animation.animators={physics:physical,body};
  const oldPosition=physical.addKeyframe({channel:'position',time:.5,data_points:[{x:10}]}),
    oldRotation=physical.addKeyframe({channel:'rotation',time:.5,data_points:[{x:25}]}),
    bodyFrame=body.addKeyframe({channel:'rotation',time:.25,data_points:[{x:'query.anim_time'}]});
  const undo:any[]=[];
  Object.assign(globalThis,{Animator:{selected:animation},Group:{all:[{uuid:'physics',name:'cape'},
    {uuid:'body',name:'body'},{uuid:'new_physics',name:'tail'}]},
    BoneAnimator:BoneAnimatorMock,Blockbench:{showQuickMessage(){}},
    Undo:{initEdit:(aspects:any)=>undo.push({start:aspects}),finishEdit:(label:string,aspects:any)=>undo.push({label,end:aspects})}});
  mock.method(physicsStore,'resetPreview',()=>{});
  const result:any={physicsBones:['cape','tail'],animation:{animation_length:2,
    bones:{cape:{position:{'0':[0,1,0],'2':[0,3,0]}},tail:{scale:[1,2,1]},body:{rotation:[90,0,0]}}}};
  try{
    writeToCurrentAnimation(result,30);
    assert.deepEqual(physical.keyframes.filter(k=>k.channel==='rotation'),[]);
    assert.equal(physical.keyframes.includes(oldPosition),false);
    assert.deepEqual(physical.keyframes.filter(k=>k.channel==='position').map(k=>k.time),[0,2]);
    assert.equal(animation.animators.body,body);assert.deepEqual(body.keyframes,[bodyFrame]);
    assert.equal(animation.animators.new_physics.keyframes[0].channel,'scale');
    assert.equal(animation.length,2);assert.equal(animation.snapping,30);
    assert.equal(animation.loop,'loop');assert.equal(animation.override,false);assert.equal(selected,1);
    assert.deepEqual(undo[0].start.animations,[animation]);assert.deepEqual(undo[0].start.keyframes,[oldPosition,oldRotation]);
    assert.equal(undo[1].label,'烘焙物理动画');assert.equal(undo[1].end.keyframes.length,3);
    assert.ok(!undo[1].end.keyframes.includes(bodyFrame));
    result.animation.animation_length=.5;
    writeToCurrentAnimation(result,20);assert.equal(animation.length,2,'shorter bakes must not truncate the source');
  }finally{for(const key of ['Animator','Group','BoneAnimator','Blockbench','Undo'])delete (globalThis as any)[key];}
});

test('cancelling whole-track pose replacement never enters Undo or resets the preview',async({mock})=>{
  const previous=getPhysicsPreviewHook(),saved=new Map(['Animator','Group','Dialog','Blockbench'].map(k=>[k,(globalThis as any)[k]]));
  let dialog:any,warning:any;
  const frames=[{channel:'rotation',time:3,remove:()=>assert.fail('removed existing frame')}];
  const reset=mock.method(physicsStore,'resetPreview',()=>{});
  Object.assign(globalThis,{Animator:{selected:{name:'walk',length:4,animators:{id:{keyframes:frames}}}},
    Group:{all:[{name:'cape',uuid:'id'}]},Dialog:class{constructor(options:any){dialog=options;}show(){}},
    Blockbench:{showMessageBox:(data:any,cb:any)=>{warning=data;cb?.(0);}}});
  setPhysicsPreviewHook({...defaultPhysicsPreviewHook,captureCurrentPose:()=>({
    animation:{bones:{cape:{}},animation_length:0},physicsBones:['cape'],geometry:{}
  } as any)});
  try{
    openBakeDialog(true);dialog.onConfirm({target:'current'});
    await Promise.resolve();await Promise.resolve();
    assert.match(warning.message,/1 个.*关键帧/);assert.match(warning.message,/第 0 秒/);
    assert.equal(warning.buttons[warning.confirm],'取消');assert.equal(reset.mock.callCount(),0);
  }finally{
    setPhysicsPreviewHook(previous);
    for(const[k,v]of saved)if(v===undefined)delete (globalThis as any)[k];else (globalThis as any)[k]=v;
  }
});

test('native bake and pose dialogs automatically switch to animation mode for current and new animations',async({mock})=>{
  const dialogs:any[]=[],messages:string[]=[],errors:string[]=[],added:any[]=[];
  let switched=0,baked=0,captured=0,finished=0;
  const previous=physicsStore.state.document,hook=getPhysicsPreviewHook();
  physicsStore.state.document=createDefaultProjectDocument();
  const animation={name:'walk',length:1,animators:{},select(){}};
  class AnimationMock {
    animators={};
    constructor(options:any){Object.assign(this,options);}
    createUniqueName(){}
    add(){added.push(this);}
    select(){(globalThis as any).Animator.selected=this;}
  }
  const result:any={animation:{bones:{},animation_length:2},physicsBones:[],samples:1,keyframes:0,geometry:{}};
  const restore=new Map(['Animator','Animation','Group','Modes','Undo','Blockbench','Dialog']
    .map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  Object.assign(globalThis,{Animator:{selected:animation},Group:{all:[]},
    Animation:AnimationMock,
    Modes:{options:{animate:{select(){assert.equal(finished,switched+1);switched++;}}}},
    Undo:{initEdit(){},finishEdit(){finished++;}},
    Blockbench:{showQuickMessage:(message:string)=>messages.push(message),showMessageBox:(data:any)=>errors.push(data.message)},
    Dialog:class {constructor(public options:any){}show(){dialogs.push(this.options);}}});
  mock.method(physicsStore,'resetPreview',()=>{});
  setPhysicsPreviewHook({...defaultPhysicsPreviewHook,
    async bake(){baked++;return result;},captureCurrentPose(){captured++;return result;}});
  try{
    openBakeDialog();
    const {form,onConfirm}=dialogs.at(-1);
    assert.equal(form.target.value,'new');assert.equal(form.target.label,'写入目标');
    assert.equal(form.name.condition({target:'current'}),false);assert.equal(form.name.condition({target:'new'}),true);
    assert.equal(form.loop.condition({target:'current'}),false);assert.equal(form.loop.condition({target:'new'}),true);
    assert.equal(form.switchToAnimate,undefined);assert.equal(form.switch_mode,undefined);
    assert.equal(form.target_identifier,undefined);assert.equal(form.output,undefined);
    assert.ok(Object.values(form).every((field:any)=>!('description' in field)));
    onConfirm({target:'current',duration:1,fps:'20'});
    assert.equal(switched,0,'wait for baking and writing to finish before switching modes');
    await Promise.resolve();await Promise.resolve();
    assert.equal(switched,1);assert.equal(animation.length,2);
    openBakeDialog(true);
    assert.equal(dialogs.at(-1).form.name.value,'physics_pose');
    assert.equal(dialogs.at(-1).form.target.value,'new');
    assert.equal(dialogs.at(-1).form.duration.condition,false);
    assert.equal(dialogs.at(-1).form.customTolerance.condition,false);
    assert.equal(dialogs.at(-1).form.switchToAnimate,undefined);assert.equal(dialogs.at(-1).form.switch_mode,undefined);
    dialogs.at(-1).onConfirm({target:'current'});
    await Promise.resolve();
    assert.equal(switched,2);assert.equal(captured,1);
    const cloth=createDefaultGroupPhysics('cloth');cloth.cloth.enabled=true;
    physicsStore.state.document.groups={cloth};
    for(const currentPose of [false,true]){
      (globalThis as any).Animator.selected=null;
      openBakeDialog(currentPose);
      const dialog=dialogs.at(-1),name=currentPose?'physics_pose':'physics_baked';
      assert.equal(dialog.title,currentPose?'保存当前姿态':'烘焙为动画');
      assert.equal(dialog.form.name.value,name);assert.equal(dialog.form.name.condition({}),true);
      for(const field of ['target','switchToAnimate','switch_mode','render_controller'])assert.equal(dialog.form[field],undefined);
      assert.ok(Object.values(dialog.form).every((field:any)=>!('description' in field)));
      dialog.onConfirm({name,duration:1,fps:'20'});
      await Promise.resolve();await Promise.resolve();
      assert.equal(added.at(-1).name,name);assert.equal(switched,2+added.length);
    }
    assert.equal(baked,2);assert.equal(captured,2);assert.equal(switched,4);
    assert.deepEqual(errors,[]);
    assert.ok(!messages.some(message=>message.includes('辅助骨骼')));
  }finally{
    physicsStore.state.document=previous;setPhysicsPreviewHook(hook);
    for(const[key,value]of restore)if(value)Object.defineProperty(globalThis,key,value);else delete (globalThis as any)[key];
  }
});

for(const currentPose of [false,true])test(`${currentPose?'pose capture':'baking'} switches only after a successful write and tolerates missing animation mode APIs`,async({mock})=>{
  const errors:string[]=[];
  let dialog:any,switched=0,finished=0,cancelled=0,failure:'preview'|'write'|undefined='preview';
  const hook=getPhysicsPreviewHook(),restore=new Map(['Animator','Group','Modes','Undo','Blockbench','Dialog']
    .map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  const result:any={animation:{bones:{},animation_length:2},physicsBones:[],samples:1,keyframes:0,geometry:{}};
  const capture=()=>{if(failure==='preview')throw new Error('preview failed');return result;};
  const modes={options:{animate:{select(){switched++;}}}};
  Object.assign(globalThis,{
    Animator:{selected:{name:'walk',length:1,animators:{},select(){}}},Group:{all:[]},Modes:modes,
    Undo:{initEdit(){},finishEdit(){if(failure==='write')throw new Error('write failed');finished++;},
      cancelEdit(){cancelled++;}},
    Blockbench:{showQuickMessage(){},showMessageBox:(data:any)=>errors.push(data.message)},
    Dialog:class {constructor(options:any){dialog=options;}show(){}}
  });
  mock.method(physicsStore,'resetPreview',()=>{});
  setPhysicsPreviewHook({...defaultPhysicsPreviewHook,async bake(){return capture();},captureCurrentPose:capture});
  const confirm=async()=>{
    openBakeDialog(currentPose);dialog.onConfirm({target:'current',duration:1,fps:'20'});
    await Promise.resolve();await Promise.resolve();
  };
  try{
    await confirm();
    assert.match(errors[0],/preview failed/);assert.equal(finished,0);assert.equal(switched,0);
    failure='write';await confirm();
    assert.match(errors[1],/write failed/);assert.equal(cancelled,1);assert.equal(finished,0);assert.equal(switched,0);
    failure=undefined;
    for(const missing of [undefined,{}, {options:{}}, {options:{animate:{}}}]){
      if(missing===undefined)delete (globalThis as any).Modes;else (globalThis as any).Modes=missing;
      await confirm();
    }
    assert.equal(finished,4);assert.equal(errors.length,2);assert.equal(switched,0);
    (globalThis as any).Modes=modes;await confirm();
    assert.equal(finished,5);assert.equal(switched,1);assert.equal(errors.length,2);
  }finally{
    setPhysicsPreviewHook(hook);
    for(const[key,value]of restore)if(value)Object.defineProperty(globalThis,key,value);else delete (globalThis as any)[key];
  }
});

test('seeking timeline mid-simulation retains the solver clock and playback',()=>{
  const f=nativeFixture(),restore=attachNativeTimeline();
  let resets=0,playStarts=0,seeks:number[]=[];
  const callbacks=new Map<number,FrameRequestCallback>();let id=0;
  Object.assign(globalThis,{
    requestAnimationFrame:(fn:FrameRequestCallback)=>{callbacks.set(++id,fn);return id;},
    cancelAnimationFrame:(n:number)=>callbacks.delete(n)
  });
  setPhysicsPreviewHook({
    ...defaultPhysicsPreviewHook,
    onPlaybackChange(s){if(s==='playing')playStarts++;},
    onSeek(time){seeks.push(time);},
    onReset(){resets++;setPreviewTime(4);}
  });
  try{
    physicsStore.setPlayback('playing');
    assert.equal(playStarts,1);
    // Simulate scrubbing timeline back to t=0.5 while physics is running.
    f.timeline.setTime(0.5);
    (globalThis as any).Animator.preview();
    assert.equal(resets,0);
    assert.equal(f.timeline.time,0.5);
    assert.equal(physicsStore.state.preview.playback,'playing');
    assert.equal(playStarts,1);assert.deepEqual(seeks,[.5]);
  }finally{
    physicsStore.resetPreview();setPhysicsPreviewHook(defaultPhysicsPreviewHook);
    delete (globalThis as any).requestAnimationFrame;delete (globalThis as any).cancelAnimationFrame;
    restore();f.cleanup();
  }
});

test('starting at the timeline cursor waits for replay and obsolete seeks cannot restart playback',async()=>{
  const f=nativeFixture(),store=new PhysicsStore(),seeks:Array<{time:number;finish:()=>void}>=[];
  const callbacks=new Map<number,FrameRequestCallback>();let id=0;
  Object.assign(globalThis,{
    requestAnimationFrame:(fn:FrameRequestCallback)=>{callbacks.set(++id,fn);return id;},
    cancelAnimationFrame:(n:number)=>callbacks.delete(n)
  });
  setPhysicsPreviewHook({...defaultPhysicsPreviewHook,onPlaybackChange(){},onSeek(time){
    return new Promise<void>(finish=>seeks.push({time,finish}));
  }});
  try{
    f.timeline.time=2;store.setPlayback('playing');
    assert.equal(seeks[0].time,2);assert.equal(callbacks.size,0);
    store.seekPreview(.5);seeks[0].finish();await Promise.resolve();
    assert.equal(callbacks.size,0);assert.equal(store.state.preview.elapsedTime,0);
    seeks[1].finish();await Promise.resolve();
    assert.equal(callbacks.size,1);assert.equal(store.state.preview.elapsedTime,.5);
    store.seekPreview(4);store.setPlayback('stopped');
    seeks[2].finish();await Promise.resolve();
    assert.equal(callbacks.size,0);assert.equal(store.state.preview.playback,'stopped');
    assert.equal(store.state.preview.elapsedTime,0);
  }finally{
    store.resetPreview();setPhysicsPreviewHook(defaultPhysicsPreviewHook);
    delete (globalThis as any).requestAnimationFrame;delete (globalThis as any).cancelAnimationFrame;
    f.cleanup();
  }
});

test('animation and keyframe editing actions are disabled in physics mode and restored on cleanup',()=>{
  const f=nativeFixture();
  const addKfCond={modes:['animate']};
  const keyframePanelCond={modes:['animate']};
  (f.actions as any).add_keyframe={condition:addKfCond};
  (f.panels as any).keyframe={condition:keyframePanelCond};
  const restore=attachNativeTimeline();
  try{
    assert.equal(((f.actions as any).add_keyframe.condition as any)(),false);
    assert.equal(((f.panels as any).keyframe.condition as any)(),false);
    (globalThis as any).Modes.id='animate';
    assert.equal(((f.actions as any).add_keyframe.condition as any)(),true);
    assert.equal(((f.panels as any).keyframe.condition as any)(),true);
    restore();
    assert.equal((f.actions as any).add_keyframe.condition,addKfCond);
    assert.equal((f.panels as any).keyframe.condition,keyframePanelCond);
  }finally{restore();f.cleanup();}
});

test('all rigid, cloth, soft body, and collision presets pass document normalization without errors',()=>{
  for (const preset of RIGID_BODY_PRESETS) {
    const doc = createDefaultProjectDocument();
    const g = createDefaultGroupPhysics('g1');
    Object.assign(g.rigidBody, preset.values, { enabled: true, preset: preset.id });
    doc.groups.g1 = g;
    const out = normalizeDocument(doc);
    assert.equal(out.groups.g1.rigidBody.preset, preset.id);
    assert.ok(out.groups.g1.rigidBody.mass > 0);
  }
  for (const preset of CLOTH_PRESETS) {
    const doc = createDefaultProjectDocument();
    const g = createDefaultGroupPhysics('g1');
    Object.assign(g.cloth, preset.values, { enabled: true, preset: preset.id });
    doc.groups.g1 = g;
    assert.doesNotThrow(() => normalizeDocument(doc));
  }
  for (const preset of SOFT_BODY_PRESETS) {
    const doc = createDefaultProjectDocument();
    const g = createDefaultGroupPhysics('g1');
    Object.assign(g.softBody, preset.values, { enabled: true, preset: preset.id });
    doc.groups.g1 = g;
    assert.doesNotThrow(() => normalizeDocument(doc));
  }
  for (const preset of COLLISION_PRESETS) {
    const doc = createDefaultProjectDocument();
    const g = createDefaultGroupPhysics('g1');
    Object.assign(g.collision, preset.values, { enabled: true, preset: preset.id });
    doc.groups.g1 = g;
    assert.doesNotThrow(() => normalizeDocument(doc));
  }
});

test('editor helpers stay mounted while modal preview is open and unmount only when all targets close',()=>{
  const preview = new PhysicsPreview() as any;
  let mounts = 0, unmounts = 0;
  preview.editor = {
    mount() { mounts++; },
    unmount() { unmounts++; },
    refresh() {},
    setDisplay() {}
  };
  const display = physicsStore.state.preview.display;
  const doc = createDefaultProjectDocument();
  preview.onMount({ target: 'modal_window', container: null, display, document: doc });
  assert.equal(mounts, 1);
  assert.equal(unmounts, 0);
  preview.onMount({ target: 'main_viewport', container: null, display, document: doc });
  assert.equal(mounts, 2);
  preview.onUnmount('main_viewport');
  assert.equal(unmounts, 0);
  preview.onUnmount('modal_window');
  assert.equal(unmounts, 1);
});

test('viewport click selects bone group when clicking a model cube without rigid collider',()=>{
  class FakeGroup {
    constructor(public uuid:string,public name:string){}
    select(){selectedCalls.push(this.uuid);}
  }
  class FakeCube {
    constructor(public parent:any){}
  }
  const selectedCalls:string[]=[];
  const g1=new FakeGroup('g1','hair_back');
  const cube=new FakeCube(g1);
  Object.assign(globalThis,{
    Group:Object.assign(FakeGroup,{all:[g1],first_selected:undefined}),
    Project:{model_3d:{updateMatrixWorld(){}}},
    main_preview:{
      canvas:{getBoundingClientRect:()=>({left:0,top:0,width:100,height:100})},
      camera:{},
      raycast:()=>({cube})
    }
  });
  const viewport=new PhysicsViewport() as any;
  viewport.active=true;
  viewport.overlay={pick:()=>null};
  viewport.ray=()=>({});
  try{
    physicsStore.state.selectedVirtualId='field_1';
    viewport.click({button:0,clientX:50,clientY:50} as MouseEvent,cube as any);
    assert.equal(physicsStore.state.selectedGroupUuid,'g1');
    assert.equal(physicsStore.state.selectedVirtualId,'');
    assert.deepEqual(selectedCalls,['g1']);
  }finally{
    physicsStore.state.selectedGroupUuid='';
    physicsStore.state.selectedVirtualId='';
    delete (globalThis as any).Group;
    delete (globalThis as any).Project;
    delete (globalThis as any).main_preview;
  }
});

test('getInheritedOwnerInfo detects ancestor cloth/rigid ownership for child bones',()=>{
  class FakeGroup { constructor(public uuid:string,public name:string,public parent:any){} }
  const parent=new FakeGroup('hair_back','hair_back','root');
  const child=new FakeGroup('bend_0','hair_back_bend_0',parent);
  const leaf=new FakeGroup('bend_1','hair_back_bend_1',child);
  Object.assign(globalThis,{Group:Object.assign(FakeGroup,{all:[parent,child,leaf]})});
  try{
    const g=createDefaultGroupPhysics('hair_back');
    g.cloth.enabled=true;
    physicsStore.state.document.groups={hair_back:g};
    const info=physicsStore.getInheritedOwnerInfo('bend_1');
    assert.deepEqual(info,{ownerUuid:'hair_back',ownerName:'hair_back',component:'cloth',componentLabel:'布料'});
    const childOverride=createDefaultGroupPhysics('bend_0');
    childOverride.collision.enabled=true;
    physicsStore.state.document.groups.bend_0=childOverride;
    assert.deepEqual(physicsStore.getInheritedOwnerInfo('bend_1'),
      {ownerUuid:'bend_0',ownerName:'hair_back_bend_0',component:'collision',componentLabel:'碰撞'});
    assert.equal(physicsStore.getInheritedOwnerInfo('bend_0'),null);
  }finally{
    physicsStore.state.document.groups={};
    delete (globalThis as any).Group;
  }
});

test('viewport gizmo separates move and rotate handles to match Blockbench tool modes',()=>{
  class Vec3 {
    x=0;y=0;z=0;
    setComponent(i:number,v:number){if(i===0)this.x=v;else if(i===1)this.y=v;else this.z=v;return this;}
  }
  class Node {
    children:any[]=[];renderOrder=0;scale={setScalar(){}};material={depthTest:true};
    add(...ns:any[]){this.children.push(...ns);}
    traverse(fn:any){fn(this);this.children.forEach(c=>c.traverse(fn));}
    getWorldPosition(v:any){return v;}
  }
  class Geometry { setFromPoints(){return this;} }
  class Material { depthTest=true; constructor(public opts?:any){} }
  (globalThis as any).THREE={
    Vector3:Vec3,
    Object3D:Node,
    ArrowHelper:class extends Node { constructor(..._args:any[]){super();} },
    BufferGeometry:Geometry,
    LineBasicMaterial:Material,
    Line:class extends Node { constructor(..._args:any[]){super();} },
    LineSegments:class extends Node { constructor(..._args:any[]){super();} }
  };
  try{
    const viewport=new PhysicsViewport() as any;
    const host=new (globalThis as any).THREE.Object3D();
    viewport.setGizmoMode('move');
    viewport.addGizmo(host);
    assert.equal(viewport.handles.length,3);
    assert.ok(viewport.handles.every((h:any)=>h.rotate===false));
    viewport.handles=[];
    viewport.setGizmoMode('rotate');
    viewport.addGizmo(host);
    assert.equal(viewport.handles.length,3);
    assert.ok(viewport.handles.every((h:any)=>h.rotate===true));
  }finally{delete (globalThis as any).THREE;}
});

test('delete shortcut in physics mode removes selected virtual object without deleting model bones',()=>{
  const f=nativeFixture();
  let nativeDeletes=0;
  (f.actions as any).delete={onClick(){nativeDeletes++;}};
  Object.assign(globalThis,{Group:Object.assign(class {},{all:[]})});
  const restore=attachNativeTimeline();
  try{
    const field=physicsStore.createVirtualObject('force_field');
    assert.equal(physicsStore.state.selectedVirtualId,field.id);
    (f.actions as any).delete.onClick();
    assert.equal(nativeDeletes,0);
    assert.equal(physicsStore.state.document.virtualObjects.some(v=>v.id===field.id),false);
    (f.actions as any).delete.onClick();
    assert.equal(nativeDeletes,0);
  }finally{
    delete (globalThis as any).Group;
    restore();f.cleanup();
  }
});

let pointFixtureId=0;
function pointEditFixture(store=new PhysicsStore(),kind:'cloth'|'soft'='soft'){
  const previousState=store.state,previousHook=getPhysicsPreviewHook();
  const globals=['Group','Project','Codecs','Blockbench','Undo','Panel','Dialog'];
  const previousGlobals=new Map(globals.map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  class FakeGroup {
    children:any[]=[];origin=[0,0,0];
    constructor(public uuid:string,public name:string,public parent:any='root'){}
  }
  const parent=new FakeGroup('parent','parent'),body=new FakeGroup('body','body',parent);
  const geometry={description:{identifier:'geometry.point_edit'},bones:[
    {name:'parent',pivot:[0,16,0]},
    {name:'body',parent:'parent',pivot:[0,16,0],cubes:[{origin:[-2,12,-2],size:[4,4,4],uv:[0,0]}]}
  ]};
  const project={uuid:`point_edit_${++pointFixtureId}`,format:{id:'bedrock'},saved:true,simple_physics:undefined as any};
  const counts={resets:0,documents:0,selections:0,points:0,undo:0};
  const messages:Array<{message:string;duration?:number}>=[];
  const panels=new Map<string,any>();
  Object.assign(globalThis,{
    Group:Object.assign(FakeGroup,{all:[parent,body],first_selected:body}),
    Project:project,Codecs:{bedrock:{compile:()=>({'minecraft:geometry':[geometry]})}},
    Blockbench:{
      showMessageBox({message}:{message:string}){messages.push({message});},
      showQuickMessage(message:string,duration?:number){messages.push({message,duration});}
    },
    Undo:{initEdit(){counts.undo++;},finishEdit(){}},
    Panel:class {constructor(id:string,options:any){panels.set(id,options.component);}},
    Dialog:class {constructor(){throw new Error('Point editing must not open a modal dialog');}}
  });
  store.state=new PhysicsStore().state;
  const group=createDefaultGroupPhysics('body');
  group.softBody.enabled=kind==='soft';group.softBody.subdivisions=1;
  group.cloth.enabled=kind==='cloth';group.cloth.subdivisionsU=1;group.cloth.subdivisionsV=1;
  store.state.document.groups.body=group;
  store.state.selectedGroupUuid='body';
  setPhysicsPreviewHook({...defaultPhysicsPreviewHook,
    onReset(){counts.resets++;},onDocumentUpdated(){counts.documents++;},
    onSelectionChange(){counts.selections++;},onPointEditChanged(){counts.points++;}
  });
  store.notifyDocumentChanged();
  for(const key of Object.keys(counts) as Array<keyof typeof counts>)counts[key]=0;
  project.saved=true;
  return {store,group,geometry,project,counts,messages,panels,
    cleanup(){
      store.stopPointEdit();store.releaseProject(project.uuid);
      store.state=previousState;setPhysicsPreviewHook(previousHook);
      for(const key of globals){
        const descriptor=previousGlobals.get(key);
        if(descriptor)Object.defineProperty(globalThis,key,descriptor);
        else delete (globalThis as any)[key];
      }
    }
  };
}

test('virtual object visibility is saved without resetting playback, document history, or simulation time',()=>{
  const f=pointEditFixture(),{store,counts,project}=f;
  try{
    const field=store.createVirtualObject('force_field');
    const baseline={...counts};
    for(const playback of ['playing','paused'] as const){
      Object.assign(store.state.preview,{playback,frame:42,elapsedTime:1.75});
      const before={...store.state.preview},enabled=field.enabled,visible=field.visible,revision=store.state.revision;
      store.toggleVirtualObjectVisibility(field.id);
      assert.equal(field.visible,!visible);assert.equal(field.enabled,enabled);
      assert.deepEqual(store.state.preview,before);
      assert.equal(project.simple_physics.virtualObjects[0].visible,!visible);
      assert.equal(project.saved,false);assert.equal(store.state.revision,revision+1);
      // The committed snapshot must also change, or the next unrelated notification would reset playback.
      store.notifyDocumentChanged();
      assert.equal(counts.resets,baseline.resets);assert.equal(counts.documents,baseline.documents);
      assert.equal(counts.undo,baseline.undo);
    }
    assert.equal(counts.selections,baseline.selections+2);
    const revision=store.state.revision;
    store.toggleVirtualObjectVisibility('missing');
    assert.equal(store.state.revision,revision);assert.equal(counts.selections,baseline.selections+2);
  }finally{f.cleanup();}
});

test('visual weight drafts select and hover without document edits, then save and reopen the same zone',()=>{
  const f=pointEditFixture(),{store,counts}=f;
  try{
    const before=store.getDocumentSnapshot();
    store.startPointWeightEdit('body');
    assert.equal(counts.resets,1);assert.equal(store.state.pointEdit.mode,'weights');
    store.togglePointSelection('0:0,0,0',false);
    store.togglePointSelection('0:1,0,0',true);
    store.togglePointSelection('0:1,0,0',true);
    store.togglePointSelection('0:0,1,0',true);
    store.setHoveredPoint('0:0,1,0');
    const notifications=counts.points;
    store.setHoveredPoint('0:0,1,0');
    assert.equal(counts.points,notifications);
    Object.assign(store.state.pointEdit,{draftName:'局部附着',draftChannel:'pin',draftFollowMode:'bone',
      draftTargetGroupUuid:'parent',draftWeight:.75,draftMultiplier:2});
    assert.deepEqual(store.getDocumentSnapshot(),before);
    assert.equal(counts.resets,1);assert.equal(counts.undo,0);assert.equal(counts.documents,0);
    assert.equal(f.project.saved,true);
    assert.deepEqual(store.commitPointWeightEdit(),{ok:true});
    const zone=store.state.document.virtualObjects[0];
    assert.equal(zone.kind,'pin_zone');if(zone.kind!=='pin_zone')throw new Error('Expected pin zone');
    assert.deepEqual(zone.pointKeys,['0:0,0,0','0:0,1,0']);
    assert.equal(zone.name,'局部附着');assert.equal(zone.followGroupUuid,'parent');
    assert.equal(zone.followMode,'bone');assert.equal(zone.weight,.75);assert.equal(zone.value,2);
    assert.deepEqual(store.state.document.groups.body.softBody.pinZoneIds,[zone.id]);
    assert.equal(store.state.selectedVirtualId,zone.id);
    assert.equal(store.state.pointEdit.active,false);assert.deepEqual(store.state.pointEdit.selectedKeys,[]);
    assert.equal(counts.undo,1);assert.equal(counts.documents,1);assert.equal(counts.resets,2);
    assert.equal('pointEdit' in f.project.simple_physics,false);
    store.startPointWeightEdit('body',zone.id);
    assert.deepEqual(store.state.pointEdit.selectedKeys,zone.pointKeys);
    assert.equal(store.state.pointEdit.draftName,zone.name);assert.equal(store.state.pointEdit.draftWeight,.75);
    Object.assign(store.state.pointEdit,{draftChannel:'mass',draftMultiplier:3});
    assert.equal(store.commitPointWeightEdit().ok,true);
    assert.equal(store.state.document.virtualObjects.length,1);
    const updated=store.state.document.virtualObjects[0];
    assert.ok(updated.kind==='pin_zone'&&updated.channel==='mass'&&updated.value===3);
    assert.deepEqual(store.state.document.groups.body.softBody.pinZoneIds,[zone.id]);
  }finally{f.cleanup();}
});

test('invalid weight drafts remain editable and never fall back to a geometric region',()=>{
  const f=pointEditFixture(),{store,counts}=f;
  try{
    store.startPointWeightEdit('body');
    const before=store.getDocumentSnapshot();
    assert.match(store.commitPointWeightEdit().message!,/至少选择一个网格点/);
    store.togglePointSelection('missing',false);
    assert.equal(store.commitPointWeightEdit().ok,false);
    store.togglePointSelection('0:0,0,0',false);
    store.state.pointEdit.draftFollowMode='soft_body';
    assert.match(store.commitPointWeightEdit().message!,/另一个有效的软体/);
    store.state.pointEdit.draftFollowMode='bone';
    store.togglePointSelection('',false);
    assert.deepEqual(store.state.pointEdit.selectedKeys,[]);
    assert.equal(store.commitPointWeightEdit().ok,false);
    assert.equal(store.state.pointEdit.active,true);
    assert.deepEqual(store.getDocumentSnapshot(),before);
    assert.equal(counts.documents,0);assert.equal(counts.undo,0);assert.equal(counts.resets,1);
    store.togglePointSelection('0:0,0,0',false);
    f.geometry.bones[1].cubes![0].size[0]=8;
    assert.match(store.commitPointWeightEdit().message!,/拓扑已改变/);
  }finally{f.cleanup();}
});

test('visual seam sessions add and delete manual connections without resetting on point selection or drafts',()=>{
  const f=pointEditFixture(),{store,counts}=f;
  try{
    store.startSeamEdit('body');
    const edit=store.state.pointEdit;
    assert.equal(edit.mode,'seams');assert.equal(edit.active,true);
    Object.assign(edit,{draftSeamLength:0,draftSeamStiffness:70,draftSeamDamping:2});
    store.setSeamStart('0:0,0,0');store.setHoveredPoint('0:1,0,0');
    assert.equal(counts.resets,1);assert.equal(counts.undo,0);assert.equal(counts.documents,0);
    const add=(a:string,b:string)=>store.addSeamBetween('body',a,b,edit.draftSeamLength,edit.draftSeamStiffness,edit.draftSeamDamping);
    assert.equal(add('0:0,0,0','0:0,0,0').ok,false);
    assert.equal(add('0:0,0,0','missing').ok,false);
    assert.equal(add('0:0,0,0','0:1,0,0').ok,true);
    assert.deepEqual(store.state.document.groups.body.seams,[{a:'0:0,0,0',b:'0:1,0,0',length:0,stiffness:70,damping:2}]);
    assert.equal(store.state.pointEdit.active,true);assert.equal(store.state.pointEdit.seamStartKey,null);
    assert.equal(add('0:1,0,0','0:0,0,0').ok,false);
    assert.equal(counts.documents,1);assert.equal(counts.undo,1);assert.equal(counts.resets,2);
    store.selectSeam(99);assert.equal(store.state.pointEdit.selectedSeamIndex,null);
    store.selectSeam(0);assert.equal(store.state.pointEdit.selectedSeamIndex,0);
    store.setSeamStart('0:0,0,0');store.setSeamStart(null);
    assert.equal(counts.resets,2);
    assert.equal(store.removeSelectedSeam(),true);
    assert.deepEqual(store.state.document.groups.body.seams,[]);
    assert.equal(store.state.pointEdit.selectedSeamIndex,null);
    assert.equal(store.removeSelectedSeam(),false);
    assert.equal(counts.documents,2);assert.equal(counts.undo,2);assert.equal(counts.resets,3);
  }finally{f.cleanup();}
});

test('stopPointEdit clears drafts, hover, selection and seam state without writing or resetting simulation',()=>{
  const f=pointEditFixture(),{store,counts}=f;
  try{
    const empty=structuredClone(store.state.pointEdit),before=store.getDocumentSnapshot();
    for(const mode of ['weights','seams']){
      if(mode==='weights')store.startPointWeightEdit('body');else store.startSeamEdit('body');
      store.togglePointSelection('0:0,0,0',false);store.setHoveredPoint('0:1,0,0');store.setSeamStart('0:0,0,0');
      store.state.pointEdit.draftName='未保存';store.state.pointEdit.draftSeamLength=0;
      const resets=counts.resets,points=counts.points;
      store.stopPointEdit();
      assert.deepEqual(store.state.pointEdit,empty);
      assert.equal(counts.points,points+1);assert.equal(counts.resets,resets);
      store.stopPointEdit();store.togglePointSelection('0:0,0,0',true);
      store.setHoveredPoint('0:0,0,0');store.setSeamStart('0:0,0,0');store.selectSeam(0);
      assert.deepEqual(store.state.pointEdit,empty);assert.equal(counts.points,points+1);
    }
    assert.deepEqual(store.getDocumentSnapshot(),before);assert.equal(counts.undo,0);assert.equal(counts.documents,0);
  }finally{f.cleanup();}
});

test('authoring entry points reject invalid owners and start viewport sessions without coordinate dialogs',()=>{
  const f=pointEditFixture(physicsStore),{store}=f;
  try{
    store.state.selectedGroupUuid='';
    assert.throws(()=>editPointWeights(),/选择骨骼分组/);
    store.state.selectedGroupUuid='body';f.group.softBody.enabled=false;
    assert.throws(()=>editPointWeights(),/启用布料或软体/);
    runAuthoringTool('seams');assert.match(f.messages.pop()!.message,/启用布料或软体/);
    assert.equal(store.state.pointEdit.active,false);
    for(const kind of ['cloth','soft']){
      f.group.cloth.enabled=kind==='cloth';f.group.softBody.enabled=kind==='soft';
      editPointWeights();assert.equal(store.state.pointEdit.mode,'weights');assert.equal(store.state.pointEdit.active,true);
      runAuthoringTool('seams');assert.equal(store.state.pointEdit.mode,'seams');assert.equal(store.state.pointEdit.ownerUuid,'body');
    }
    store.stopPointEdit();
    assert.throws(()=>editPointWeights('missing'),/找不到钉固区域/);
    const zone=createPinZoneObject('zone','区域','parent');store.state.document.virtualObjects.push(zone);
    assert.throws(()=>editPointWeights(zone.id),/绑定到一个布料或软体/);
    f.group.softBody.pinZoneIds.push(zone.id);
    const other=createDefaultGroupPhysics('other');other.cloth.enabled=true;other.cloth.pinZoneIds.push(zone.id);
    store.state.document.groups.other=other;
    assert.throws(()=>editPointWeights(zone.id),/同时绑定了多个分组/);
    other.cloth.pinZoneIds=[];
    store.state.selectedGroupUuid='other';
    editPointWeights(zone.id);
    assert.equal(store.state.pointEdit.ownerUuid,'body');assert.equal(store.state.pointEdit.zoneId,zone.id);
    assert.equal(store.state.selectedGroupUuid,'body');assert.equal(f.messages.length,0);
  }finally{f.cleanup();}
});

test('inspector viewport toolbar binds transient drafts and wires selection, save, cancel and seam actions',()=>{
  const f=pointEditFixture(physicsStore),{store}=f;
  try{
    createPhysicsInspectorPanel();
    const panel=f.panels.get('simple_physics_properties'),methods=panel.methods;
    const toolbar=panel.template.slice(panel.template.indexOf('<div class="sp_point_edit"'),panel.template.indexOf('<div class="sp_empty_note"'));
    assert.match(toolbar,/v-if="ui.pointEdit.active"/);
    for(const field of ['draftName','draftChannel','draftFollowMode','draftTargetGroupUuid','draftWeight','draftMultiplier',
      'draftSeamLength','draftSeamStiffness','draftSeamDamping']){
      assert.match(toolbar,new RegExp(`v-model(?:\\.number)?="ui\\.pointEdit\\.${field}"`));
    }
    assert.doesNotMatch(toolbar,/@(?:change|input)=|onParamChange|notifyDocumentChanged/);
    assert.equal((panel.template.match(/@click="runTool\('weights'\)"/g)??[]).length,2);
    assert.equal((panel.template.match(/@click="runTool\('seams'\)"/g)??[]).length,2);
    assert.doesNotMatch(panel.template,/网格点权重\.\.\.|连接网格点\.\.\./);
    methods.runTool('weights');
    methods.savePointWeights();
    assert.equal(f.messages[0].duration,3500);assert.match(f.messages[0].message,/至少选择一个/);
    store.togglePointSelection('0:0,0,0',false);methods.clearPointSelection();
    assert.deepEqual(store.state.pointEdit.selectedKeys,[]);
    store.togglePointSelection('0:0,0,0',false);methods.savePointWeights();
    assert.equal(store.state.pointEdit.active,false);assert.equal(store.state.document.virtualObjects.length,1);
    methods.runTool('seams');store.setSeamStart('0:0,0,0');methods.cancelSeamStart();
    assert.equal(store.state.pointEdit.seamStartKey,null);
    assert.equal(store.addSeamBetween('body','0:0,0,0','0:1,0,0',-1,50,1).ok,true);
    store.selectSeam(0);methods.removeSelectedSeam();
    assert.deepEqual(store.state.document.groups.body.seams,[]);
    methods.stopPointEdit();assert.equal(store.state.pointEdit.active,false);
  }finally{f.cleanup();}
});

test('virtual object panel uses display-only visibility and enters the selected zone viewport editor',()=>{
  const f=pointEditFixture(physicsStore),{store,counts}=f;
  try{
    const zone=store.createVirtualObject('pin_zone');
    f.group.softBody.pinZoneIds.push(zone.id);store.notifyDocumentChanged();
    createVirtualObjectsPanel();
    const panel=f.panels.get('simple_physics_objects');
    assert.match(panel.template,/@click\.stop="toggleVisibility\(v.id\)"/);
    assert.doesNotMatch(panel.template,/v\.visible = !v\.visible|选择网格点\.\.\./);
    const resets=counts.resets,documents=counts.documents;
    store.state.preview.playback='playing';
    panel.methods.toggleVisibility(zone.id);
    assert.equal(zone.visible,false);assert.equal(store.state.preview.playback,'playing');
    assert.equal(counts.resets,resets);assert.equal(counts.documents,documents);
    panel.methods.editPoints();
    assert.equal(store.state.pointEdit.active,true);assert.equal(store.state.pointEdit.zoneId,zone.id);
    assert.equal(store.state.pointEdit.ownerUuid,'body');
  }finally{f.cleanup();}
});
