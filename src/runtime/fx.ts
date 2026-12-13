import type { PhysicsProjectDocument } from '../types/physics';
import { parseExpression } from './ragdoll/core/parse.mjs';
import { printExpression } from './ragdoll/core/syntax.mjs';
import { expression } from './ragdoll/preview/evaluator.js';

const locals=new Set(['x','y','z','vx','vy','vz','distance','radius','axial']);
const mathArgs:Record<string,number>={
  abs:1,acos:1,asin:1,atan2:2,ceil:1,clamp:3,cos:1,exp:1,floor:1,lerp:3,ln:1,
  max:2,min:2,mod:2,pow:2,round:1,sin:1,sqrt:1,trunc:1
};
const children=(n:any):any[]=>n.kind==='if'?[n.test,n.yes,n.no]:n.kind==='binary'?[n.left,n.right]:
  n.kind==='unary'?[n.value]:n.kind==='call'?n.args:[];
function mapChildren(n:any,map:(node:any)=>any):any {
  if(n.kind==='if')return {...n,test:map(n.test),yes:map(n.yes),no:map(n.no)};
  if(n.kind==='binary')return {...n,left:map(n.left),right:map(n.right)};
  if(n.kind==='unary')return {...n,value:map(n.value)};
  if(n.kind==='call')return {...n,args:n.args.map(map)};
  return n;
}
const local=(n:any):boolean=>n.path?.[0]==='t'||children(n).some(local);
const external=(n:any)=>['q','v','c'].includes(n.path?.[0]);
const dynamic=(n:any):boolean=>external(n)||children(n).some(dynamic);
const native=(n:any)=>n.path[0]==='q'&&(
  n.kind==='read'&&['life_time','delta_time','body_y_rotation','model_scale','frame_alpha'].includes(n.path[1])||
  n.kind==='call'&&n.path[1]==='position'&&n.args.length===1);

/** A numeric expression only. Never splice author text into a solver statement. */
function parseFx(source:string,point:boolean) {
  if(source.length>512)throw new Error('表达式最多 512 个字符。');
  const root=parseExpression(source);
  const check=(n:any,depth=0,argument=false)=>{
    if(depth>32)throw new Error('表达式嵌套过深。');
    if(n.kind==='value'&&typeof n.value==='string'&&(!argument||!/^[\w.:/-]+$/.test(n.value)))
      throw new Error('字符串仅用于查询参数，请使用单引号和资源标识符。');
    if(n.kind==='binary'&&n.op==='%')throw new Error('取余请使用 math.mod(a,b)。');
    if(n.path){
      const [root,key]=n.path;
      if(n.path.length!==2||!/^[a-z_]\w*$/.test(key))throw new Error('仅支持小写标量变量和查询。');
      if(root==='math'&&(n.kind!=='call'||!Object.prototype.hasOwnProperty.call(mathArgs,key)||mathArgs[key]!==n.args.length))
        throw new Error(`不支持的数学函数或参数数量：math.${key}`);
      if(root==='v'&&key.startsWith('sp_'))throw new Error('v.sp_ 为插件保留前缀，请改用自己的变量名。');
      if(root==='t'&&(!point||!locals.has(key)))throw new Error('仅力场的逐点权重可读取 t.x/y/z、t.vx/vy/vz、t.axial、t.radius、t.distance。');
      if(root==='q'&&n.kind==='call'&&local(n))throw new Error('查询须每帧求值，不能传入逐点变量。');
    }
    for(const child of children(n))check(child,depth+1,n.path?.[0]==='q');
  };
  check(root);
  return root;
}

/** All solver variants enumerate the same authoring slots, including disabled
 * targets. Filter unused slots only after compilation, in the final namespace. */
export function fxPlan(document:PhysicsProjectDocument) {
  const inputs=new Map<string,string>(),keys=new Set<string>();
  const compiled=new Map<string,{code:string;dependencies:string[];point:boolean}>();
  const add=(source:string,point:boolean,path:string)=>{
    if(!source)return;
    try{
      const root=parseFx(source,point),dependencies=new Set<string>();
      const collect=(n:any)=>{
        if(external(n)&&!native(n)){keys.add(printExpression(n));return;}
        children(n).forEach(collect);
      };
      const lower=(n:any):any=>{
        if(!local(n)&&dynamic(n)){
          const text=printExpression(n);
          if(!inputs.has(text))inputs.set(text,`v.fxinput${inputs.size}`);
          collect(n);
          const name=inputs.get(text)!;
          dependencies.add(name);
          return {kind:'read',path:name.split('.')};
        }
        return mapChildren(n,lower);
      };
      compiled.set(source,{code:printExpression(lower(root)),dependencies:[...dependencies],point:local(root)});
    }catch(e){throw new Error(`${path}：${e instanceof Error?e.message:String(e)}`);}
  };
  add(document.world.fx.gravity,false,'世界重力倍率');
  for(const group of Object.values(document.groups))
    for(const [key,text] of Object.entries(group.fx))add(text,false,`${group.groupUuid}.fx.${key}`);
  for(const field of document.virtualObjects)if(field.kind==='force_field')
    for(const [key,text] of Object.entries(field.fx))add(text,key==='weight',`${field.name}.fx.${key}`);
  if(inputs.size>256)throw new Error('动态参数最多支持 256 个不同的帧输入。');
  return {inputs,keys,compiled};
}

/** Substitute only the external leaves in preview. Queries the editor actually
 * simulates (including time and actor position) retain their live values. */
export function previewFx(document:PhysicsProjectDocument,scope:any) {
  const inputs=new Map(document.world.previewInputs.map(({key,value})=>[key,value]));
  const jobs=[...fxPlan(document).inputs].flatMap(([text,name])=>{
    const target=name.slice(2);
    if(!Object.prototype.hasOwnProperty.call(scope.v,target))return [];
    const keys:string[]=[];
    const replace=(n:any):any=>{
      if(external(n)&&!native(n)){
        keys.push(printExpression(n));
        return {kind:'read',path:['t',`mock${keys.length-1}`]};
      }
      return mapChildren(n,replace);
    };
    const run=expression(printExpression(replace(parseExpression(text))));
    const data={q:scope.q,math:scope.math,t:{} as Record<string,number>};
    return [()=>{
      keys.forEach((k,i)=>data.t[`mock${i}`]=inputs.get(k)??0);
      const value=run(data);
      if(!Number.isFinite(value))throw new Error(`Molang 预览结果不是有限数值：${text}`);
      scope.v[target]=value;
    }];
  });
  return {inputs,update:()=>{for(const run of jobs)run();}};
}
