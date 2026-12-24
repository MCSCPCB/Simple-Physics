import { A, If, Loop, axes, choose, dispatch } from './ragdoll/core/expression.mjs';

/**
 * A sleeping grid watches unique occupied/support *cells*, not particles.
 * Molang has no terrain revision notification: polling these cells every frame
 * is necessary to notice removed support or newly placed blocks without delay.
 * The registry is rebuilt only on sleep entry or rigid translation. No hash
 * collisions, periodic polling, or JS-only terrain assumptions are involved.
 */
type WatchPoint={position:string[];radius:string};

/** A small connected surface usually occupies a handful of air cells. Prove
 * that the complete point/support range is empty before dispatching contacts.
 * A solid cell or a wide range falls through to the original ordered probes.
 * This is a per-iteration broad phase, NOT a persistent terrain assumption. */
export function airBounds(ids:number[],radius:string,owner:number,solid:string,expand:any=[]) {
  const xyz=axes as string[],prefix=`v.dair${owner}_`;
  const bound=(a:string,op:string,list:number[]):string=>{
    if(list.length===1)return `v.dp${list[0]}${a}`;
    const n=list.length>>1;
    return `math.${op}(${bound(a,op,list.slice(0,n))},${bound(a,op,list.slice(n))})`;
  };
  const sample=frameTerrainCache(solid);
  return {clear:prefix+'clear',check:prefix+'check',probe:[
    xyz.map(a=>[
      A(`t.low${a}`,bound(a,'min',ids)),A(`t.high${a}`,bound(a,'max',ids))
    ]),
    expand,
    xyz.map(a=>[
      A(`t.low${a}`,`math.floor((t.low${a}${a==='y'?`-(${radius})-0.0001`:''})/v.dunits+v.dbase${a})`),
      A(`t.high${a}`,`math.floor(t.high${a}/v.dunits+v.dbase${a})`)
    ]),
    If(`!${prefix}clear||`+xyz.map(a=>`t.low${a}<${prefix}low${a}||t.high${a}>${prefix}high${a}`).join('||'),[
      A(`${prefix}clear`,0),
      If(xyz.map(a=>`t.high${a}-t.low${a}<=1`).join('&&'),[
        A('t.blockx','t.lowx'),A('t.solid',0),
        Loop('t.highx-t.lowx+1',[
          A('t.blockz','t.lowz'),
          Loop('t.highz-t.lowz+1',[
            A('t.blocky','t.lowy'),
            Loop('t.highy-t.lowy+1',[If('!t.solid',sample),A('t.blocky','t.blocky+1')]),
            A('t.blockz','t.blockz+1')
          ]),A('t.blockx','t.blockx+1')
        ]),
        If('!t.solid',[
          A(`${prefix}clear`,1),
          xyz.map(a=>[A(`${prefix}low${a}`,`t.low${a}`),A(`${prefix}high${a}`,`t.high${a}`)])
        ])
      ])
    ])
  ]};
}

/** Direct-mapped cache of exact integer block coordinates, valid for one
 * rendered frame only. Collisions in the hash replace a slot, never a result.
 * Like ClothPhysics's environment samples, reuse queries while solving; test
 * full coordinates and a frame stamp so moving particles and edited terrain
 * cannot reuse a different block or a result from a previous frame. */
export function frameTerrainCache(solid:string,slots=8) {
  const xyz=axes as string[],ids=Array.from({length:slots},(_,i)=>i);
  return [
    A('t.dcellslot',`math.mod(t.blockx+3*t.blocky+5*t.blockz,${slots})`),
    If('t.dcellslot<0',A('t.dcellslot',`t.dcellslot+${slots}`)),
    dispatch('t.dcellslot',ids,(i:number)=>{
      const prefix=`v.dcell${i}`;
      return [
        If(`${prefix}stamp!=v.dcellstamp||${xyz.map(a=>`${prefix}${a}!=t.block${a}`).join('||')}`,[
          A(`${prefix}s`,solid),A(`${prefix}stamp`,'v.dcellstamp'),
          xyz.map(a=>A(prefix+a,'t.block'+a))
        ]),
        A('t.solid',`${prefix}s`)
      ];
    })
  ];
}
export function sleepTerrainWatch(points:WatchPoint[],solid:string):{build:any[];check:any[]} {
  // Keep each nested registry loop comfortably below the carrier size limit.
  // Otherwise splitting a large outer loop duplicates thousands of ordered
  // animation calls. Pages retain exact coverage (cells shared across pages
  // can be polled more than once), with no capacity eviction or missed wake.
  if(points.length>32){
    const pages=Array.from({length:Math.ceil(points.length/32)},(_,i)=>{
      const page=sleepTerrainWatch(points.slice(i*32,(i+1)*32),solid),prefix=`v.dwatchpage${i}_`;
      const rename=(value:any):any=>typeof value==='string'?value.replace(/v\.dwatch/g,prefix):
        Array.isArray(value)?value.map(rename):value&&typeof value==='object'
          ?Object.fromEntries(Object.entries(value).map(([k,v])=>[k,rename(v)])):value;
      return {prefix,build:rename(page.build),check:rename(page.check)};
    });
    return {build:[
      A('v.dwatchcount',0),A('v.dwatchsolid',0),
      pages.map(page=>[page.build,A('v.dwatchcount',`v.dwatchcount+${page.prefix}count`),
        A('v.dwatchsolid',`v.dwatchsolid||${page.prefix}solid`)]),A('v.dwatchvalid',1)
    ],check:pages.map(page=>page.check)};
  }
  const xyz=axes as string[],slots=Array.from({length:points.length*2},(_,i)=>i);
  if(!slots.length)return {build:[A('v.dwatchcount',0),A('v.dwatchsolid',0),A('v.dwatchvalid',1)],check:[]};
  const read=(key:string)=>choose('v.dwatchcursor',slots.map(i=>`v.dwatch${i}${key}`));
  const load=xyz.map(a=>A(`t.block${a}`,read(a)));
  const insert=[
    A('v.dwatchfound',0),A('v.dwatchcursor',0),
    Loop('v.dwatchcount',[
      If(xyz.map(a=>`t.block${a}==(${read(a)})`).join('&&'),A('v.dwatchfound',1)),
      A('v.dwatchcursor','v.dwatchcursor+1')
    ]),
    If('!v.dwatchfound',[
      A('t.solid',solid),
      dispatch('v.dwatchcount',slots,(i:number)=>[
        xyz.map(a=>A(`v.dwatch${i}${a}`,`t.block${a}`)),A(`v.dwatch${i}s`,'t.solid')
      ]),
      A('v.dwatchsolid','v.dwatchsolid||t.solid'),
      A('v.dwatchcount','v.dwatchcount+1')
    ])
  ];
  return {
    build:[
      A('v.dwatchcount',0),A('v.dwatchsolid',0),A('v.dwatchpoint',0),
      Loop(points.length,[
        xyz.map((a,k)=>A(`t.block${a}`,`math.floor(((${choose('v.dwatchpoint',points.map(point=>point.position[k]))})+v.dcarry${a})/v.dunits+v.dbase${a})`)),
        insert,
        A('t.blocky',`math.floor(((${choose('v.dwatchpoint',points.map(point=>point.position[1]))})+v.dcarryy-(${choose('v.dwatchpoint',points.map(point=>point.radius))})-0.0001)/v.dunits+v.dbasey)`),
        insert,A('v.dwatchpoint','v.dwatchpoint+1')
      ]),
      A('v.dwatchvalid',1)
    ],
    check:[
      A('v.dwatchcursor',0),
      Loop('v.dwatchcount',[
        load,A('t.solid',solid),
        If(`t.solid!=(${read('s')})`,A('v.dchanged',1)),
        A('v.dwatchcursor','v.dwatchcursor+1')
      ])
    ]
  };
}
