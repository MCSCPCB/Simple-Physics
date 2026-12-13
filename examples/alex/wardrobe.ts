import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {alias,geometryId} from './model';
import {executor,expression} from '../../src/runtime/ragdoll/preview/evaluator.js';
import {parseMolang} from '../../tests/fragment-runtime';

const setting='simple_physics:wardrobe';
export const renderer='controller.render.aw.alex';
const third='controller.render.player.third_person';
const key='minecraft:client_entity';
const animationRoot='controller.animation.aw.movement';
const active='v.aw_outfit';

function playerTemplate(){
  const root=process.env.BEDROCK_RESOURCES??
    'D:/MINECRAFT/LeviLauncher/games/versions/1.26.40.05/data/resource_packs';
  const source=path.join(root,'vanilla_1.21.130/entity/player.entity.json');
  const player=JSON.parse(fs.readFileSync(source,'utf8').replace(/^\s*\/\/.*$/gm,''));
  assert.equal(player[key].description.identifier,'minecraft:player');
  player.format_version='1.26.30';
  return player;
}

function movement(){
  const states:any={};
  const conditions={
    sit:'q.is_riding',
    run:'!q.is_riding&&v.aw_moving&&q.is_sprinting',
    walk:'!q.is_riding&&v.aw_moving&&!q.is_sprinting',
    idle:'!q.is_riding&&!v.aw_moving'
  };
  for(const name of Object.keys(conditions)){
    states[name]={
      ...(name==='idle'?{}:{animations:['aw_'+name]}),
      transitions:Object.entries(conditions).filter(([s])=>s!==name).map(([s,test])=>({[s]:test})),
      blend_transition:.13
    };
  }
  return {format_version:'1.10.0',animation_controllers:{
    [animationRoot]:{initial_state:'idle',states}
  }};
}

const language={
  en_US:['Alex Wardrobe | Simple Physics','Local third-person outfit. Select an outfit in pack settings.',
    'Player outfit','Vanilla player','Alex · Original motion','Alex · Live physics'],
  zh_CN:['Alex 换装 | Simple Physics','仅改变本地玩家第三人称外观。请在资源包设置中选择。',
    '玩家换装','原版玩家','Alex · 原动画','Alex · 实时物理']
};

export function wardrobe(model){
  const manifest={
    format_version:3,
    header:{name:'pack.name',description:'pack.description',uuid:'9eb86969-01bc-47ff-95c8-68b39d175b07',
      version:'1.0.0',min_engine_version:'1.26.40'},
    modules:[{type:'resources',uuid:'55058b65-2504-439a-ac91-a83997f914ce',version:'1.0.0'}],
    settings:[{type:'dropdown',text:'aw.setting',name:setting,default:'vanilla',
      options:['vanilla','classic','live'].map(name=>({name,text:'aw.'+name}))}]
  };
  const files=new Map<string,any>();
  files.set('manifest.json',manifest);
  files.set('texts/languages.json',Object.keys(language));
  for(const [lang,values] of Object.entries(language)){
    files.set(`texts/${lang}.lang`,['pack.name','pack.description','aw.setting','aw.vanilla','aw.classic','aw.live']
      .map((k,i)=>k+'='+values[i]).join('\n')+'\n');
  }
  const player=playerTemplate(),d=player[key].description;
  const {scripts}=d;
  d.geometry[alias]=geometryId;
  d.textures[alias]='textures/entity/wardrobe_alex';
  // Do not redefine geometry.humanoid.custom or any player locator.
  const thirdRow=d.render_controllers.find(row=>row[third]);
  const visible=thirdRow[third];
  thirdRow[third]=`(${visible})&&!${active}`;
  d.render_controllers.push({'controller.render.aw.sockets':active},{[renderer]:active});
  const renderers={
    'controller.render.aw.sockets':{geometry:'Geometry.default',textures:['Texture.default'],
      materials:[{'*':'Material.default'}],part_visibility:[{'*':false}]},
    [renderer]:{geometry:`Geometry.${alias}`,textures:[`Texture.${alias}`],materials:[{'*':'Material.default'}]}
  };
  const choose=`v.aw_outfit=0;v.aw_live=0;v.aw_moving=0;`+
    `(!q.is_in_ui&&!(v.is_paperdoll??0)&&q.is_local_player&&(${visible}))?{`+
    `v.aw_live=q.is_pack_setting_selected('${setting}','live');`+
    `v.aw_outfit=v.aw_live||q.is_pack_setting_selected('${setting}','classic');`+
    'v.aw_moving=q.ground_speed>0.08&&!q.is_gliding&&!q.is_swimming&&!q.is_sleeping;};';
  scripts.initialize.push('v.aw_outfit=0;v.aw_live=0;v.aw_moving=0;');
  scripts.pre_animation.push(choose);
  d.animations.aw_move=animationRoot;
  for(const clip of ['walk','run','sit','fist','pose'])d.animations['aw_'+clip]='animation.aw.'+clip;
  scripts.animate.push({aw_move:active},{aw_pose:active},
    {aw_fist:`${active}&&!q.is_riding&&!v.aw_moving&&q.is_item_equipped(0)`});
  const clips={...model.animations,'animation.aw.pose':{
    loop:true,bones:{
      aw_head:{rotation:['math.clamp(q.target_x_rotation,-60,60)','math.clamp(q.target_y_rotation,-70,70)',0]},
      aw_main:{position:[0,'q.is_swimming||q.is_gliding||q.is_crawling?6:(q.is_riding?v.riding_y_offset:(q.is_sneaking?-1.5:0))','q.is_swimming||q.is_gliding||q.is_crawling?16:0'],
        rotation:['q.is_swimming||q.is_gliding||q.is_crawling?80:0',0,0]},
      aw_upper:{rotation:['q.is_sneaking&&!q.is_riding?18:0',0,0]},
      aw_arm_right:{rotation:['-65*math.sin(180*math.sqrt(math.clamp(v.attack_time,0,1)))',0,0]}
    }
  }};
  const geo=structuredClone(model.geometry);
  const geometries=[geo];
  files.set('entity/player.entity.json',player);
  files.set('render_controllers/wardrobe.render_controllers.json',{format_version:'1.10.0',render_controllers:renderers});
  files.set('models/entity/wardrobe.geo.json',{format_version:'1.21.0','minecraft:geometry':geometries});
  files.set('textures/entity/wardrobe_alex.png',model.texture);
  files.set('animations/wardrobe.animation.json',{format_version:'1.20.60',animations:clips});
  files.set('animation_controllers/wardrobe.animation_controllers.json',movement());
  return {d,files,geo,geometries,renderers,choose,clips};
}

export function checkWardrobe(pack){
  const {d,clips,geo,files}=pack;
  const options=files.get('manifest.json').settings[0];
  assert.equal(options.default,'vanilla');
  assert.equal(d.geometry.default,'geometry.humanoid.custom');
  assert.equal(d.scripts.animate[0],'root');
  for(const clip of Object.values<any>(clips)){
    for(const bone of Object.keys(clip.bones))assert(geo.bones.some(b=>b.name===bone),bone);
  }
  const render=d.render_controllers.flatMap(r=>typeof r==='string'?[]:Object.entries(r));
  const choose=executor()(parseMolang(pack.choose));
  for(const {name} of options.options){
    for(const mode of ['world','remote','ui','paper','first','map','spectator']){
      const q={is_in_ui:+(mode==='ui'),is_local_player:+(mode!=='remote'),is_spectator:+(mode==='spectator'),
        is_pack_setting_selected:(id,n)=>+(setting===id&&name===n),ground_speed:1};
      const v:any={aw_outfit:1,aw_live:1,aw_moving:1,
        is_paperdoll:+(mode==='paper'),is_first_person:+(mode==='first'),map_face_icon:+(mode==='map')};
      const scope={v,q,t:{},math:{},c:{}};
      choose(scope);
      const selected=render.filter(([,c])=>expression(c)(scope)).map(([k])=>k);
      const outfit=mode==='world'&&name!=='vanilla';
      assert.equal(selected.includes(renderer),outfit);
      assert.equal(!!v.aw_live,outfit&&name==='live');
      assert.equal(selected.filter(k=>k.startsWith('controller.render.player.')||k===renderer).length,1);
    }
  }
  console.log('Wardrobe: 3 choices x 7 player views; all ordinary animation bones resolved.');
}
