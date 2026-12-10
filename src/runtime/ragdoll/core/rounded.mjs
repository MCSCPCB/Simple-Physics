import {A,If,Loop,axes,vector,rotate,dot,copy,sub,choose} from './expression.mjs';

// Sphere/box clamp and inside-face projection follow Cutlass SphereBoxDetector.
// A capsule adds a line segment: segment/segment closest points are analytic;
// segment/box minimizes the convex squared distance to the clamped box using
// 16 bounded derivative bisections (parameter error <= 1/65536).
export function roundedContact(bodies,appendContact){
  const part=[...bodies,null],center=side=>axes.map(k=>A(`t.cr${side}${k}`,`t.p${side}${k}-(${choose(`t.${side}body`,part.map((_,i)=>`v.d${i}.${k}`))})`));
  const segment=side=>[
    vector(`t.${side}axis`,[0,1,0]),rotate(`t.${side}axis`,`t.${side}q`,`t.${side}axis`),
    A(`t.${side}length`,`t.${side}kind==2?math.max(0,t.${side}hy-t.${side}hx):0`),
    axes.map(k=>[
      A(`t.${side}start${k}`,`t.${side}${k}-t.${side}axis${k}*t.${side}length`),
      A(`t.${side}dir${k}`,`2*t.${side}axis${k}*t.${side}length`)
    ])
  ];
  const pair=[
    segment('a'),segment('b'),sub('t.r','t.astart','t.bstart'),
    A('t.aa',dot('t.adir','t.adir')),A('t.ee',dot('t.bdir','t.bdir')),
    A('t.bb',dot('t.adir','t.bdir')),A('t.cc',dot('t.adir','t.r')),A('t.ff',dot('t.bdir','t.r')),
    A('t.ss',0),A('t.tt',0),
    If('t.aa<=0.00000001',A('t.tt','math.clamp(t.ff/math.max(t.ee,0.00000001),0,1)'),[
      If('t.ee<=0.00000001',A('t.ss','math.clamp(-t.cc/t.aa,0,1)'),[
        A('t.den','t.aa*t.ee-t.bb*t.bb'),
        A('t.ss','t.den>0.00000001?math.clamp((t.bb*t.ff-t.cc*t.ee)/t.den,0,1):0'),
        A('t.tt','math.clamp((t.bb*t.ss+t.ff)/t.ee,0,1)'),
        A('t.ss','math.clamp((t.bb*t.tt-t.cc)/t.aa,0,1)')
      ])
    ]),
    axes.map(k=>[A('t.pa'+k,`t.astart${k}+t.adir${k}*t.ss`),A('t.pb'+k,`t.bstart${k}+t.bdir${k}*t.tt`)]),
    sub('t.cn','t.pb','t.pa'),A('t.distance',`math.sqrt(${dot('t.cn','t.cn')})`),
    If('t.distance<=0.000001',[
      sub('t.cn','t.b','t.a'),A('t.normal_length',`math.sqrt(${dot('t.cn','t.cn')})`),
      If('t.normal_length<=0.000001',[vector('t.cn',[1,0,0]),A('t.normal_length',1)])
    ],A('t.normal_length','t.distance')),
    axes.map(k=>A('t.cn'+k,`t.cn${k}/t.normal_length`)),
    A('t.cg','t.distance-t.ahx-t.bhx'),
    axes.map(k=>[A('t.pa'+k,`t.pa${k}+t.cn${k}*t.ahx`),A('t.pb'+k,`t.pb${k}-t.cn${k}*t.bhx`)])
  ];
  const box=[
    // r is the round shape, o is the oriented box; retain sorted a/b ordering.
    ...['kind','hx','hy',...axes,...['x','y','z','w'].map(k=>'q'+k)].map(k=>A('t.round'+k,`t.akind?t.a${k}:t.b${k}`)),
    ...[...axes,...axes.map(k=>'h'+k),...['x','y','z','w'].map(k=>'q'+k)].map(k=>A('t.box'+k,`t.akind?t.b${k}:t.a${k}`)),
    axes.map((_,j)=>[vector('t.unit',axes.map((_,k)=>Number(j===k))),rotate('t.boxaxis'+j,'t.boxq','t.unit')]),
    vector('t.roundaxis',[0,1,0]),rotate('t.roundaxis','t.roundq','t.roundaxis'),
    sub('t.offset','t.round','t.box'),
    A('t.roundlength','t.roundkind==2?math.max(0,t.roundhy-t.roundhx):0'),
    axes.map((k,j)=>[
      A('t.local'+k,dot('t.offset','t.boxaxis'+j)),
      A('t.direction'+k,`(${dot('t.roundaxis','t.boxaxis'+j)})*t.roundlength`)
    ]),
    A('t.low',-1),A('t.high',1),
    Loop(16,[
      A('t.middle','(t.low+t.high)*.5'),
      axes.map(k=>A('t.test'+k,`t.local${k}+t.direction${k}*t.middle`)),
      A('t.derivative',axes.map(k=>`t.direction${k}*(t.test${k}-math.clamp(t.test${k},-t.boxh${k},t.boxh${k}))`).join('+')),
      If('t.derivative>0',A('t.high','t.middle'),A('t.low','t.middle'))
    ]),
    A('t.middle','(t.low+t.high)*.5'),
    axes.map(k=>[
      A('t.core'+k,`t.local${k}+t.direction${k}*t.middle`),
      A('t.closest'+k,`math.clamp(t.core${k},-t.boxh${k},t.boxh${k})`),
      A('t.normal'+k,`t.closest${k}-t.core${k}`)
    ]),
    A('t.distance',`math.sqrt(${dot('t.normal','t.normal')})`),
    If('t.distance>0.000001',[
      axes.map(k=>A('t.normal'+k,`t.normal${k}/t.distance`)),
      A('t.cg','t.distance-t.roundhx')
    ],[
      axes.map(k=>A('t.pen'+k,`t.boxh${k}+math.abs(t.direction${k})+t.roundhx-math.abs(t.local${k})`)),
      A('t.axis','t.penx<t.peny?(t.penx<t.penz?0:2):(t.peny<t.penz?1:2)'),
      axes.map((k,j)=>A('t.normal'+k,`t.axis==${j}?(t.local${k}<0?1:-1):0`)),
      A('t.cg','-(t.axis==0?t.penx:t.axis==1?t.peny:t.penz)'),
      A('t.side',`(${dot('t.normal','t.direction')})<0?-1:1`),
      axes.map(k=>A('t.core'+k,`t.local${k}+t.direction${k}*t.side`))
    ]),
    axes.map(k=>[
      A('t.worldnormal'+k,axes.map((a,j)=>`t.normal${a}*t.boxaxis${j}${k}`).join('+')),
      A('t.roundpoint'+k,`t.box${k}+(${axes.map((a,j)=>`t.core${a}*t.boxaxis${j}${k}`).join('+')})+t.worldnormal${k}*t.roundhx`),
      A('t.boxpoint'+k,`t.roundpoint${k}+t.worldnormal${k}*t.cg`),
      A('t.pa'+k,`t.akind?t.roundpoint${k}:t.boxpoint${k}`),
      A('t.pb'+k,`t.akind?t.boxpoint${k}:t.roundpoint${k}`),
      A('t.cn'+k,`t.worldnormal${k}*(t.akind?1:-1)`)
    ])
  ];
  return [If('t.akind&&t.bkind',pair,box),If('t.cg<=0',[
    A('t.cia','t.abody'),A('t.cib','t.bbody'),center('a'),center('b'),appendContact()
  ])];
}
