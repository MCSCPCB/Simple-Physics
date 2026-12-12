const publicNames=new Map([
  ['v.active','v.ragdoll_active'],['v.variant','v.ragdoll_variant'],
]);
const short=index=>{
  const first='abcdefghijklmnopqrstuvwxyz',rest=first+'0123456789';
  let name=first[index%26];index=Math.floor(index/26);
  while(index){index--;name+=rest[index%36];index=Math.floor(index/36);}
  return name;
};
const ranked=counts=>[...counts].sort((a,b)=>b[1]-a[1]).map(([name])=>name);
const occurrences=(text,scope,blocks=[])=>{
  const counts=new Map(),pattern=new RegExp("'[^']*'|(?<![\\w.])"+scope+'\\.\\w+','g');
  const add=(source,weight)=>{
    for(const [name] of source.matchAll(pattern))if(!name.startsWith("'"))counts.set(name,(counts.get(name)??0)+weight);
  };
  add(text,1);
  for(const [source,weight] of blocks)add(source,weight);
  return ranked(counts);
};

// Count repeated carriers without materializing the expanded frame as a string.
// Map insertion order preserves first-use order when names tie in frequency.
export function* weightedBlocks(chunks,emit){
  const weights=new Map();
  for(const chunk of chunks)weights.set(chunk,(weights.get(chunk)??0)+1);
  for(const [chunk,weight] of weights)yield [emit(chunk),weight];
}

export function minifier({frequencyText='',frequencyBlocks,reservedNames=[],externalNames=[],variablePrefix=''}={}){
  const roots=new Map(),reserved=new Set([...reservedNames,...externalNames]),external=new Set(externalNames);
  let count=0;
  const variable=name=>{
    if(roots.has(name))return roots.get(name);
    let output=variablePrefix?undefined:external.has(name)||name.startsWith('v.ragdoll_')?name:publicNames.get(name);
    if(!output)do{output='v.'+variablePrefix+short(count++);}while(reserved.has(output));
    roots.set(name,output);return output;
  };
  for(const name of occurrences(frequencyText,'v',frequencyBlocks))variable(name);
  const run=text=>{
    const temps=new Map(occurrences(text,'t').map((name,i)=>[name,'t.'+short(i)]));
    let result=text.replace(/'[^']*'|(?<![\w.])[vt]\.\w+/g,name=>name.startsWith("'")?name:name.startsWith('v.')?variable(name):temps.get(name));
    result=result.replace(/'[^']*'|(?<![\w.])(?:\d+\.\d*|\.\d+|\d+)(?:e[+-]?\d+)?/gi,token=>{
      if(token.startsWith("'"))return token;
      const value=Number(token),options=[token,String(value).replace(/^0\./,'.'),value.toExponential().replace('e+','e')];
      return options.filter(s=>Number(s)===value).sort((a,b)=>a.length-b.length)[0];
    });
    return result.replace(/'[^']*'|(?<![\w.])\(((?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\)/gi,(token,number)=>number??token);
  };
  run.roots=roots;
  return run;
}
