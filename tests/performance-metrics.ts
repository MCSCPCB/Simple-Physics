import { A } from '../src/runtime/ragdoll/core/expression.mjs';
import { parseExpression } from '../src/runtime/ragdoll/core/parse.mjs';

export const emptyMetrics=()=>({assignments:0,statementNodes:0,blockQueries:0,particleRefits:0,tileRefits:0,solverIterations:0});

/** Counts the original program only. Instrumentation is never used for timing. */
export function instrumentProgram(program:any) {
  const counters=emptyMetrics(),cache=new Map<any,any>();
  const instrument=(nodes:any[]):any[]=>{
    if(cache.has(nodes))return cache.get(nodes);
    const result=nodes.flat(Infinity).flatMap(node=>[
      A('t.benchmark',`q.benchmark_hit(${Number(node.kind==='set')},${Number(node.kind==='set'&&/^v\.dr\d+x$/.test(node.name)&&!String(node.value).startsWith(node.name+'+'))},${Number(node.kind==='set'&&/^v\.do\d+iz$/.test(node.name))},${Number(node.kind==='set'&&node.name==='v.diteration'&&node.value==='v.diteration+1')})`),
      node.kind==='if'?{...node,yes:instrument(node.yes),no:instrument(node.no)}:
        node.kind==='loop'?{...node,body:instrument(node.body)}:node
    ]);
    cache.set(nodes,result);return result;
  };
  return {program:{...program,frameChunks:program.frameChunks.map(instrument)},counters,
    attach(sim:any){
      sim.scope.q.benchmark_enabled=1;
      sim.scope.q.benchmark_hit=(sets:number,particles:number,tiles:number,iterations:number)=>{
        counters.assignments+=sets;counters.statementNodes++;counters.particleRefits+=particles;
        counters.tileRefits+=tiles;counters.solverIterations+=iterations;return 0;
      };
      const query=sim.scope.q.relative_block_has_any_tag;
      sim.scope.q.relative_block_has_any_tag=(...args:any[])=>{counters.blockQueries++;return query(...args);};
    },
    reset(){Object.assign(counters,emptyMetrics());}
  };
}

// Simulation constructors execute step(0), so the callback must exist before attaching.
export function metricProgram(program:any) {
  const metrics=instrumentProgram(program);
  const guard=(nodes:any[]):any[]=>nodes.map(node=>node.kind==='set'&&node.name==='t.benchmark'
    ?{...node,value:`q.benchmark_enabled?${node.value}:0`}
    :node.kind==='if'?{...node,yes:guard(node.yes),no:guard(node.no)}
    :node.kind==='loop'?{...node,body:guard(node.body)}:node);
  const cache=new Map<any,any>();
  metrics.program.frameChunks=metrics.program.frameChunks.map((nodes:any)=>{
    if(!cache.has(nodes))cache.set(nodes,guard(nodes));return cache.get(nodes);
  });
  return metrics;
}

export function staticMetrics(program:any) {
  const counts={assignments:0,statementNodes:0,expressionNodes:0,blockQuerySites:0,uniqueKernels:0};
  const countExpression=(value:any)=>{
    const walk=(node:any):number=>!node||typeof node!=='object'?0:
      (node.kind?1:0)+Object.values(node).reduce<number>((sum,v)=>sum+(Array.isArray(v)?v.reduce((s,n)=>s+walk(n),0):walk(v)),0);
    counts.expressionNodes+=walk(parseExpression(String(value)));
    counts.blockQuerySites+=(String(value).match(/q\.relative_block_has_any_tag\(/g)??[]).length;
  };
  const visit=(nodes:any[])=>nodes.flat(Infinity).forEach(node=>{
    counts.statementNodes++;
    if(node.kind==='set'){counts.assignments++;countExpression(node.value);}
    else if(node.kind==='if'){countExpression(node.test);visit(node.yes);visit(node.no);}
    else {countExpression(node.count);visit(node.body);}
  });
  const unique=new Set(program.frameChunks);counts.uniqueKernels=unique.size;unique.forEach((nodes:any)=>visit(nodes));
  return counts;
}
