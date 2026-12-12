import {parseExpression} from './ragdoll/core/parse.mjs';

// ClothPhysics/tools/export/syntax.mjs. Remove only redundant parentheses;
// preserve right-hand grouping, operand order and every numeric coefficient.
const precedence:Record<string,number>={'??':1,'||':2,'&&':3,'==':4,'!=':4,'<':5,'>':5,'<=':5,'>=':5,'+':6,'-':6,'*':7,'/':7,'%':7};
const rank=(node:any):number=>node.kind==='if'?0:node.kind==='binary'?precedence[node.op]:node.kind==='unary'?8:9;
function print(node:any,min=-1):string {
  const text=node.kind==='value'?typeof node.value==='string'?`'${node.value}'`:String(node.value):
    node.kind==='read'?node.path.join('.'):
    node.kind==='call'?`${node.path.join('.')}(${node.args.map((a:any)=>print(a)).join(',')})`:
    node.kind==='unary'?node.op+print(node.value,8):
    node.kind==='binary'?print(node.left,rank(node))+node.op+print(node.right,rank(node)+1):
    print(node.test,1)+'?'+print(node.yes)+':'+print(node.no);
  return rank(node)<min?'('+text+')':text;
}
export function expressionCompactor() {
  const cache=new Map<string,string>();
  return (source:string|number)=>{
    if(typeof source!=='string')return String(source);
    if(!cache.has(source)){
      if(cache.size>=16384)cache.clear();
      cache.set(source,print(parseExpression(source)).replace(/'[^']*'|--/g,s=>s==='--'?'- -':s));
    }
    return cache.get(source)!;
  };
}
