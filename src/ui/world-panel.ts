import { PHYSICS_MODE_ID, PLUGIN_ID, isSupportedProject } from '../constants';
import { getPackageIOHook } from '../hooks/package-io';
import { physicsStore } from '../state/store';
import { defineVueComponent } from './vue-component';

export interface WorldPanelCallbacks {
  onOpenImportDialog: () => void;
  onOpenExportDialog: () => void;
}

const WORLD_PANEL_TEMPLATE = /* html */ `
<div style="display:flex;flex-direction:column;height:100%;">
  <div class="sp_panel_toolbar">
    <div class="sp_tool_icon" title="导入资源包..." @click="openImport">
      <i class="material-icons">folder_zip</i>
    </div>
    <div class="sp_tool_icon" title="导出物理包..." @click="openExport">
      <i class="material-icons">archive</i>
    </div>
    <div class="sp_tool_icon" v-if="ui.packageContext.active" title="卸载资源包" @click="clearPackage">
      <i class="material-icons">link_off</i>
    </div>
    <div style="flex:1;"></div>
    <div class="sp_tool_icon" title="重置" @click="resetWorld">
      <i class="material-icons">restart_alt</i>
    </div>
  </div>

  <div class="sp_panel_body">
    <div class="sp_bar">
      <label>项目来源</label>
      <div class="sp_field" style="color:var(--color-subtle_text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
        <span v-if="ui.packageContext.active" style="color:var(--color-light);" :title="ui.packageContext.displayName">
          {{ ui.packageContext.displayName }}
        </span>
        <span v-else>当前模型</span>
      </div>
    </div>

    <div class="sp_bar">
      <label>启用重力</label>
      <div class="sp_field">
        <input type="checkbox" v-model="ui.document.world.useGravity" @change="onParamChange" />
      </div>
    </div>

    <div class="sp_bar" v-if="ui.document.world.useGravity">
      <label>重力</label>
      <div class="sp_field sp_vec3">
        <div class="sp_vec3_item"><span class="sp_vec3_axis x">X</span><input type="number" step="0.1" v-model.number="ui.document.world.gravity[0]" @change="onParamChange" /></div>
        <div class="sp_vec3_item"><span class="sp_vec3_axis y">Y</span><input type="number" step="0.1" v-model.number="ui.document.world.gravity[1]" @change="onParamChange" /></div>
        <div class="sp_vec3_item"><span class="sp_vec3_axis z">Z</span><input type="number" step="0.1" v-model.number="ui.document.world.gravity[2]" @change="onParamChange" /></div>
      </div>
    </div>

    <div class="sp_bar">
      <label>虚拟地面</label>
      <div class="sp_field">
        <input type="checkbox" v-model="ui.document.world.virtualGround.enabled" @change="onParamChange" />
      </div>
    </div>

    <div class="sp_bar" v-if="ui.document.world.virtualGround.enabled">
      <label>地面高度 Y</label>
      <div class="sp_field">
        <input class="dark_bordered" type="number" step="1" v-model.number="ui.document.world.virtualGround.heightY" @change="onParamChange" />
      </div>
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

    <div class="sp_section">
      <div class="sp_section_head" @click="foldSolver = !foldSolver">
        <i class="material-icons">{{ foldSolver ? 'expand_more' : 'chevron_right' }}</i>
        <span>求解器</span>
      </div>
      <template v-if="foldSolver">
        <div class="sp_bar">
          <label>速率</label>
          <div class="sp_field">
            <input class="dark_bordered" type="number" step="0.1" min="0.05" max="5" v-model.number="ui.document.world.timeScale" @change="onParamChange" />
          </div>
        </div>
        <div class="sp_bar">
          <label>每帧子步</label>
          <div class="sp_field">
            <input class="dark_bordered" type="number" step="1" min="1" max="60" v-model.number="ui.document.world.substepsPerFrame" @change="markCustom" />
          </div>
        </div>
        <div class="sp_bar">
          <label>求解器迭代</label>
          <div class="sp_field">
            <input class="dark_bordered" type="number" step="1" min="1" max="60" v-model.number="ui.document.world.solverIterations" @change="markCustom" />
          </div>
        </div>
        <div class="sp_bar">
          <label>单位缩放</label>
          <div class="sp_field">
            <input class="dark_bordered" type="number" step="1" min="1" v-model.number="ui.document.world.unitsPerMeter" @change="onParamChange" />
          </div>
        </div>
        <div class="sp_bar">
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
        foldSolver: false
      };
    },
    methods: {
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
        Blockbench.showQuickMessage('已重置默认设置');
      },
      clearPackage() {
        const prev = { ...physicsStore.state.packageContext };
        getPackageIOHook().clearLoadedPackage?.(prev);
        physicsStore.clearPackageContext();
        Blockbench.showQuickMessage('已卸载资源包');
      },
      onParamChange() {
        physicsStore.notifyDocumentChanged();
      },
      openImport() {
        callbacks.onOpenImportDialog();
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
    condition: {
      modes: [PHYSICS_MODE_ID],
      method: () => isSupportedProject()
    },
    default_position: {
      slot: 'left_bar',
      float_position: [0, 380],
      float_size: [280, 260],
      height: 260,
      sidebar_index: 1
    },
    mode_positions: {
      [PHYSICS_MODE_ID]: {
        slot: 'left_bar',
        height: 260,
        sidebar_index: 1,
        folded: false
      }
    },
    component
  });
}
