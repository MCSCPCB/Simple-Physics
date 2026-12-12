// Test instrumentation only. Both generators use the same parser and counters.
// Short-circuit branches remain short-circuit branches; their unused arithmetic
// is never counted or evaluated.
export function expressionMapper(parse,mode='count') {
  const cache=new Map();
  const emit=n=>{
    if(n.kind==='value')return typeof n.value==='string'?`'${n.value}'`:
      mode==='float32'?`q.sp_round(${Number(n.value)})`:String(Number(n.value));
    if(n.kind==='read')return n.path.join('.');
    if(n.kind==='call'){
      const text=`${n.path.join('.')}(${n.args.map(emit).join(',')})`;
      return mode==='float32'?`q.sp_round(${text})`:text;
    }
    if(n.kind==='if')return `(${emit(n.test)}?${emit(n.yes)}:${emit(n.no)})`;
    const text=n.kind==='unary'?`(${n.op}${emit(n.value)})`:`(${emit(n.left)}${n.op}${emit(n.right)})`;
    return mode==='float32'?`q.sp_round(${text})`:`q.sp_op(${text})`;
  };
  return text=>{
    if(typeof text!=='string')return text;
    if(!cache.has(text))cache.set(text,emit(parse(text)));
    return cache.get(text);
  };
}

export function mapNodes(nodes,map,original=false) {
  const fields=original?{value:'expr',test:'cond'}:{value:'value',test:'test'};
  return nodes.flat(Infinity).map(n=>n.kind==='set'?{...n,[fields.value]:map(n[fields.value])}:
    n.kind==='if'?{...n,[fields.test]:map(n[fields.test]),yes:mapNodes(n.yes,map,original),no:mapNodes(n.no,map,original)}:
      {...n,count:map(n.count),body:mapNodes(n.body,map,original)});
}

export const roundValue=value=>typeof value==='number'?Math.fround(value):
  value&&typeof value==='object'?Object.fromEntries(Object.entries(value).map(([k,v])=>[k,roundValue(v)])):value;
export const floatVariables=()=>new Proxy({},{
  set(target,key,value){target[key]=roundValue(value);return true;}
});
