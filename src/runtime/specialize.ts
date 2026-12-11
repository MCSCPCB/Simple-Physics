import { parseExpression } from './ragdoll/core/parse.mjs';

/** Only evaluate literal expressions. Queries, variable reads and math calls
 * stay at runtime; in particular there is no unsafe 0*x / x-x elimination. */
function literal(node:any):number|undefined {
  if(node.kind==='value')return typeof node.value==='number'?node.value:undefined;
  if(node.kind==='read'||node.kind==='call')return;
  if(node.kind==='unary'){
    const a=literal(node.value);if(a===undefined)return;
    return node.op==='!'?Number(!a):node.op==='-'?-a:a;
  }
  if(node.kind==='if'){
    const test=literal(node.test);return test===undefined?undefined:literal(test?node.yes:node.no);
  }
  const a=literal(node.left);if(a===undefined)return;
  if(node.op==='&&'&&!a)return 0;
  if(node.op==='||'&&a)return 1;
  const b=literal(node.right);if(b===undefined)return;
  switch(node.op){
    case '+':return a+b;case '-':return a-b;case '*':return a*b;
    case '/':return b===0?undefined:a/b;case '%':return b===0?undefined:a%b;
    case '&&':return Number(!!b);case '||':return Number(!!b);
    case '==':return Number(a===b);case '!=':return Number(a!==b);
    case '<':return Number(a<b);case '>':return Number(a>b);
    case '<=':return Number(a<=b);case '>=':return Number(a>=b);
  }
}

/** Compile-time branch specialization without reordering solver operations. */
export function specializeNodes(input:any[]):any[] {
  const values=new Map<string,number|undefined>();
  const constant=(text:any)=>{
    const key=String(text);
    if(!values.has(key))values.set(key,literal(parseExpression(text)));
    return values.get(key);
  };
  const visit=(nodes:any[]):any[]=>nodes.flat(Infinity).flatMap(node=>{
    if(node.kind==='if'){
      const value=constant(node.test);
      if(value!==undefined)return visit(value?node.yes:node.no);
      const yes=visit(node.yes),no=visit(node.no);
      return yes.length||no.length?[{...node,yes,no}]:[];
    }
    if(node.kind==='loop'){
      const value=constant(node.count),body=visit(node.body);
      return !body.length||value!==undefined&&value<1?[]:value===1?body:[{...node,body}];
    }
    return [node];
  });
  return visit(input);
}
