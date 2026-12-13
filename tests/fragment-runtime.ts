import assert from 'node:assert/strict';
import {executor,expression} from '../src/runtime/ragdoll/preview/evaluator.js';
import {testMath} from '../src/runtime/ragdoll/core/program.mjs';

/** Parse serialized statements, independently of the solver's source AST. */
export function parseMolang(text:string):any[] {
  let p=0;
  const balanced=(open:string,close:string)=>{
    assert.equal(text[p],open);let depth=1,start=++p,quoted=false;
    for(;p<text.length;p++){
      const c=text[p];if(c==="'")quoted=!quoted;
      if(quoted)continue;
      if(c===open)depth++;if(c===close&&!--depth)return text.slice(start,p++);
    }
    throw new Error('unbalanced Molang');
  };
  const nodes:any[]=[];
  while(p<text.length){
    if(/\s|;/.test(text[p])){p++;continue;}
    if(text.startsWith('return ',p)){
      assert.equal(text.indexOf(';',p),text.length-1);
      nodes.push({kind:'set',name:'t.return_value',value:text.slice(p+7,-1)});
      break;
    }
    if(text.startsWith('loop(',p)){
      p+=4;const content=balanced('(',')');
      const split=content.indexOf(',{');assert.ok(split>=0);
      assert.equal(content.at(-1),'}');
      nodes.push({kind:'loop',count:content.slice(0,split),body:parseMolang(content.slice(split+2,-1))});
    }else if(text[p]==='('){
      const condition=balanced('(',')');assert.equal(text[p++],'?');
      const yes=parseMolang(balanced('{','}'));let no:any[]=[];
      if(text[p]===':'){p++;no=parseMolang(balanced('{','}'));}
      nodes.push({kind:'if',test:condition,yes,no});
    }else{
      const end=text.indexOf(';',p),statement=text.slice(p,end),split=statement.indexOf('=');
      assert.ok(end>p&&split>0,text.slice(Math.max(0,p-100),p+160));
      nodes.push({kind:'set',name:statement.slice(0,split),value:statement.slice(split+1)});p=end+1;
    }
  }
  return nodes;
}

/** Only the editable condition is changed. Resolve the actual JSON order,
 * including repeated calls, per-animation clocks and fresh expression temps. */
export function fragmentRuntime(files:Map<string,Uint8Array>,poses:Record<string,any>,condition?:string) {
  const json=[...files.values()].map(data=>JSON.parse(new TextDecoder().decode(data)));
  const target=json.find(f=>f['minecraft:client_entity']||f['minecraft:attachable']);
  const d=(target['minecraft:client_entity']??target['minecraft:attachable']).description;
  const animations=json.find(f=>f.animations).animations;
  const compile=executor(),queries:string[]=[];
  const scope:any={v:{},t:{},q:{life_time:0,delta_time:0,anim_time:0,is_in_ui:0,
    position:()=>0,body_y_rotation:0,model_scale:1/16,health:20,max_health:20,is_alive:1,
    death_ticks:0,is_baby:0,frame_alpha:1,relative_block_has_any_tag:()=>0,
    bone_orientation_trs:(name:string)=>{queries.push(name);assert.ok(poses[name],name);return poses[name];}},
    math:{...testMath,exp:Math.exp},c:{}};
  const scripts=d.scripts,clocks=new Map<string,number>();
  const statement=(s:string)=>compile(parseMolang(s));
  const pre=scripts.pre_animation.map((s:string)=>statement(condition?s.replace('v.sp_enabled=1;',`v.sp_enabled=${condition};`):s));
  const carriers=new Map<string,any>();
  for(const [name,a] of Object.entries<any>(animations)){
    if(a.anim_time_update)carriers.set(name,statement(a.anim_time_update));
  }
  const slots=scripts.animate.map((row:any)=>{
    const alias=typeof row==='string'?row:Object.keys(row)[0];
    const name=d.animations[alias];
    return {alias,name,weight:expression(typeof row==='string'?1:row[alias])};
  });
  for(const s of scripts.initialize){scope.t={};statement(s)(scope);}
  const evalValue=(v:any)=>{scope.t={};return expression(v)(scope);};
  const frame=(time:number,dt=.05,eager=false)=>{
    const outputs:Record<string,any>={},calls:string[]=[];
    queries.length=0;
    Object.assign(scope.q,{life_time:time,delta_time:dt});
    for(const run of pre){scope.t={};run(scope);}
    for(const {alias,name,weight} of slots){
      scope.t={};const active=weight(scope);
      if(!active&&!eager)continue;
      if(active)calls.push(alias);
      if(carriers.has(name)){
        scope.q.anim_time=clocks.get(alias)??0;
        scope.t={};carriers.get(name)(scope);
        assert.ok(Number.isFinite(scope.t.return_value),name);
        clocks.set(alias,scope.t.return_value);
      }else{
        for(const [bone,channels] of Object.entries<any>(animations[name].bones)){
          const pose=Object.fromEntries(Object.entries(channels).map(([k,values])=>[
            k,Array.isArray(values)?values.map(evalValue):evalValue(values)
          ]));
          if(active)outputs[bone]=pose;
          else for(const [channel,values] of Object.entries(pose)){
            assert.ok([values].flat().every(v=>v===(channel==='scale'?1:0)),`${bone}.${channel}`);
          }
        }
      }
    }
    return {outputs,calls,queries:[...queries]};
  };
  return {scope,frame,clocks};
}
