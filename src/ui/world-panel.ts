import { PHYSICS_MODE_ID, PLUGIN_ID, isSupportedProject } from '../constants';
import { terrainOriginOffset } from '../runtime/terrain';
import { physicsStore } from '../state/store';
import { defineVueComponent } from './vue-component';
import { editFx } from './authoring-tools';
import { fxPlan } from '../runtime/fx';
import { getPhysicsPreviewHook } from '../hooks/preview';

export interface WorldPanelCallbacks {
  onOpenModel: () => void;
  onOpenExportDialog: () => void;
}

const WORLD_PANEL_TEMPLATE = /* html */ `
<div class="sp_panel_shell">
  <div class="sp_panel_toolbar">
    <div style="flex:1;"></div>
    <div class="sp_tool_icon" title="重置世界设置" @click="resetWorld">
      <i class="material-icons">restart_alt</i>
    </div>
  </div>

  <div class="sp_panel_body">
    <div class="sp_bar" title="重力加速度（m/s²），负 Y 向下">
      <label>重力</label>
      <div class="sp_field">
        <input type="checkbox" v-model="ui.document.world.useGravity" @change="onParamChange" />
        <button v-if="ui.document.world.useGravity" class="sp_fx" :class="{active:ui.document.world.fx.gravity}" :title="ui.document.world.fx.gravity || '世界重力倍率表达式'" @click="editFx('world','gravity','世界重力倍率')">fx</button>
      </div>
    </div>

    <div class="sp_subblock" v-if="ui.document.world.useGravity">
      <div class="sp_bar" title="重力加速度（m/s²），负 Y 向下">
        <label>向量</label>
        <div class="sp_field sp_vec3">
          <div class="sp_vec3_item"><span class="sp_vec3_axis x">X</span><input type="number" step="0.1" v-model.number="ui.document.world.gravity[0]" @change="onParamChange" /></div>
          <div class="sp_vec3_item"><span class="sp_vec3_axis y">Y</span><input type="number" step="0.1" v-model.number="ui.document.world.gravity[1]" @change="onParamChange" /></div>
          <div class="sp_vec3_item"><span class="sp_vec3_axis z">Z</span><input type="number" step="0.1" v-model.number="ui.document.world.gravity[2]" @change="onParamChange" /></div>
        </div>
      </div>
    </div>

    <div class="sp_bar" title="预览碰撞地面（游戏内使用真实方块）">
      <label>地面</label>
      <div class="sp_field">
        <input type="checkbox" v-model="ui.document.world.virtualGround.enabled" @change="onParamChange" />
      </div>
    </div>

    <div class="sp_subblock" v-if="ui.document.world.virtualGround.enabled">
      <div class="sp_bar" title="平面：平坦碰撞面；地形面：噪声模拟方块地形">
        <label>类型</label>
        <div class="sp_field">
          <select class="bb_select_native" v-model="ui.document.world.virtualGround.mode" @change="onParamChange">
            <option value="plane">平面</option>
            <option value="terrain">地形面</option>
          </select>
        </div>
      </div>

      <div class="sp_bar" title="地面基准高度（模型单位，16 单位 = 1 米）">
        <label>高度</label>
        <div class="sp_field">
          <input class="dark_bordered" type="number" step="1" v-model.number="ui.document.world.virtualGround.heightY" @change="onParamChange" />
          <button v-if="ui.document.world.virtualGround.mode === 'terrain'" type="button"
            title="对齐原点：将中心网格的地表移到 Y=0" @click="alignTerrain"
            style="flex:none;min-width:0;padding:0 6px;white-space:nowrap">对齐原点</button>
        </div>
      </div>

      <template v-if="ui.document.world.virtualGround.mode === 'terrain'">
        <div class="sp_bar">
          <label>随机种子</label>
          <div class="sp_field">
            <input class="dark_bordered" type="number" step="1" min="0" max="1000000" v-model.number="ui.document.world.virtualGround.terrain.seed" @change="onParamChange" />
          </div>
        </div>
        <div class="sp_bar" title="地形起伏幅度（方块高度）">
          <label>高度起伏</label>
          <div class="sp_field">
            <input class="dark_bordered" type="number" step="1" min="0" max="128" v-model.number="ui.document.world.virtualGround.terrain.amplitude" @change="onParamChange" />
          </div>
        </div>
        <div class="sp_bar" title="水平采样尺度，越大丘陵越平缓">
          <label>噪波缩放</label>
          <div class="sp_field">
            <input class="dark_bordered" type="number" step="1" min="1" max="256" v-model.number="ui.document.world.virtualGround.terrain.scale" @change="onParamChange" />
          </div>
        </div>
        <div class="sp_bar" title="地形高频细节权重，越大越崎岖">
          <label>粗糙度</label>
          <div class="sp_field sp_range_row">
            <input type="range" min="0" max="1" step="0.05" v-model.number="ui.document.world.virtualGround.terrain.roughness" @input="onParamChange" />
            <input class="dark_bordered" type="number" min="0" max="1" step="0.05" v-model.number="ui.document.world.virtualGround.terrain.roughness" @change="onParamChange" />
          </div>
        </div>
      </template>
    </div>

    <div class="sp_bar">
      <label>解算品质</label>
      <div class="sp_field">
        <select class="bb_select_native" :value="ui.document.world.qualityPreset" @change="onQualityChange($event.target.value)">
          <option value="draft">低</option>
          <option value="standard">标准</option>
          <option value="high">高</option>
          <option value="custom">自定义</option>
        </select>
      </div>
    </div>

    <div class="sp_section" v-if="inputKeys.length">
      <div class="sp_section_head" @click="foldInputs = !foldInputs">
        <i class="material-icons">{{ foldInputs ? 'expand_more' : 'chevron_right' }}</i>
        <span>预览输入 · {{ui.preview.playback==='stopped'?'初值':'临时调试'}}</span>
      </div>
      <template v-if="foldInputs">
        <div class="sp_bar sp_fx_input" v-for="key in inputKeys" :key="key">
          <label :title="key">{{key}}</label>
          <div class="sp_field">
            <input type="number" step="any" class="dark_bordered" :value="inputValue(key)"
              @input="inputDraft={key:key,text:$event.target.value}" @blur="inputDraft=null"
              @change="setInput(key,$event.target)" />
          </div>
        </div>
      </template>
    </div>
    <div class="sp_section">
      <div class="sp_section_head" @click="foldMotion = !foldMotion">
        <i class="material-icons">{{ foldMotion ? 'expand_more' : 'chevron_right' }}</i>
        <span>运动交接</span>
      </div>
      <template v-if="foldMotion">
        <div class="sp_bar" title="实时导出时继承物理接管前的实体速度">
          <label>继承速度</label>
          <div class="sp_field"><input type="checkbox" v-model="ui.document.world.motion.inherit" @change="onParamChange" /></div>
        </div>
        <template v-if="ui.document.world.motion.inherit">
          <div class="sp_bar"><label>继承倍率</label><div class="sp_field">
            <input class="dark_bordered" type="number" min="0" max="10" step="0.1" v-model.number="ui.document.world.motion.multiplier" @change="onParamChange" />
          </div></div>
          <div class="sp_bar" title="最大继承速度（格/秒），限制向量长度"><label>速度上限</label><div class="sp_field">
            <input class="dark_bordered" type="number" min="0.01" max="80" step="1" v-model.number="ui.document.world.motion.maxSpeed" @change="onParamChange" />
          </div></div>
          <div class="sp_bar" title="接管后继续短暂观察实体速度，用于迟到的运动变化。默认关闭。"><label>延迟捕获</label><div class="sp_field">
            <select class="bb_select_native" v-model.number="ui.document.world.motion.captureSeconds" @change="onParamChange">
              <option value="0">关闭</option><option value="0.15">0.15 秒</option><option value="0.2">0.2 秒</option><option value="0.25">0.25 秒</option>
            </select>
          </div></div>
        </template>
      </template>
    </div>
    <div class="sp_section">
      <div class="sp_section_head" @click="foldSolver = !foldSolver">
        <i class="material-icons">{{ foldSolver ? 'expand_more' : 'chevron_right' }}</i>
        <span>求解器</span>
      </div>
      <template v-if="foldSolver">
        <div class="sp_bar" title="物理时间倍率，0 为暂停（不影响时间线播速）">
          <label>速率</label>
          <div class="sp_field">
            <input class="dark_bordered" type="number" step="0.1" min="0" max="2" v-model.number="ui.document.world.timeScale" @change="onParamChange" />
          </div>
        </div>
        <div class="sp_bar" title="每 1/20 秒细分的物理步数，越大越稳但开销更高">
          <label>子步数</label>
          <div class="sp_field">
            <input class="dark_bordered" type="number" step="1" min="1" max="3" v-model.number="ui.document.world.substepsPerFrame" @change="markCustom" />
          </div>
        </div>
        <div class="sp_bar" title="每步约束与接触迭代次数，越大越稳但越耗时">
          <label>求解器迭代</label>
          <div class="sp_field">
            <input class="dark_bordered" type="number" step="1" min="1" max="12" v-model.number="ui.document.world.solverIterations" @change="markCustom" />
          </div>
        </div>
        <div class="sp_bar" title="分离刚体穿透修正与速度，减少防穿模带来的弹跳">
          <label>分离冲量</label>
          <div class="sp_field">
            <input type="checkbox" v-model="ui.document.world.useSplitImpulse" @change="onParamChange" />
          </div>
        </div>
      </template>
    </div>
  </div>
</div>
`;

export function createPhysicsWorldPanel(callbacks: WorldPanelCallbacks): Panel {
  const component = defineVueComponent({
    name: 'simple-physics-world',
    template: WORLD_PANEL_TEMPLATE,
    data() {
      return {
        ui: physicsStore.state,
        inputDraft: null as {key:string;text:string}|null,
        foldInputs: false,
        foldMotion: false,
        foldSolver: false
      };
    },
    computed: {
      inputKeys():string[]{
        void this.ui.revision;
        return [...fxPlan(this.ui.document).keys];
      }
    },
    methods: {
      editFx,
      inputValue(key:string):number|string{
        if(this.inputDraft?.key===key)return this.inputDraft.text;
        void this.ui.preview.frame;
        const live=this.ui.preview.playback!=='stopped'?getPhysicsPreviewHook().getInput?.(key):undefined;
        return live??this.ui.document.world.previewInputs.find(v=>v.key===key)?.value??0;
      },
      setInput(key:string,input:HTMLInputElement){
        this.inputDraft=null;
        const value=input.valueAsNumber;
        if(!Number.isFinite(value)){input.value=String(this.inputValue(key));return;}
        if(this.ui.preview.playback!=='stopped'){
          if(!getPhysicsPreviewHook().setInput?.(key,value))input.value=String(this.inputValue(key));
          return;
        }
        const world=this.ui.document.world;
        world.previewInputs=[...world.previewInputs.filter(v=>v.key!==key),{key,value}];
        physicsStore.notifyDocumentChanged();
      },
      onQualityChange(val: string) {
        if (val === 'draft' || val === 'standard' || val === 'high') {
          physicsStore.applyWorldQualityPreset(val);
        } else {
          this.ui.document.world.qualityPreset = 'custom';
          physicsStore.notifyDocumentChanged();
        }
      },
      markCustom() {
        this.ui.document.world.qualityPreset = 'custom';
        physicsStore.notifyDocumentChanged();
      },
      resetWorld() {
        physicsStore.resetWorldDefaults();
        Blockbench.showQuickMessage('已重置物理世界');
      },
      alignTerrain() {
        const ground = this.ui.document.world.virtualGround;
        ground.heightY = terrainOriginOffset(ground);
        physicsStore.notifyDocumentChanged();
      },
      onParamChange() {
        physicsStore.notifyDocumentChanged();
      },
      openModel() {
        callbacks.onOpenModel();
      },
      openExport() {
        callbacks.onOpenExportDialog();
      }
    }
  });

  return new Panel('simple_physics_world', {
    id: 'simple_physics_world',
    name: '物理世界',
    icon: 'public',
    plugin: PLUGIN_ID,
    growable: true,
    resizable: true,
    min_height: 160,
    insert_after: 'simple_physics_objects',
    condition: {
      modes: [PHYSICS_MODE_ID],
      method: () => isSupportedProject()
    },
    default_position: {
      slot: 'left_bar',
      float_position: [0, 490],
      float_size: [280, 260],
      height: 260,
      fixed_height: true,
      folded: false,
      sidebar_index: 2
    },
    mode_positions: {
      [PHYSICS_MODE_ID]: {
        slot: 'left_bar',
        height: 260,
        fixed_height: true,
        folded: false,
        sidebar_index: 2
      }
    },
    component
  });
}
