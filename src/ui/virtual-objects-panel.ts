import { PHYSICS_MODE_ID, PLUGIN_ID, isSupportedProject } from '../constants';
import {
  CONSTRAINT_TYPE_LABELS,
  FORCE_FIELD_TYPE_LABELS,
  VIRTUAL_OBJECT_KIND_LABELS
} from '../presets/physics-presets';
import { physicsStore } from '../state/store';
import type { VirtualObjectKind, VirtualPhysicsObject } from '../types/physics';
import { defineVueComponent } from './vue-component';

const VIRTUAL_PANEL_TEMPLATE = /* html */ `
<div style="display:flex;flex-direction:column;height:100%;">
  <!-- 原生风格图标工具栏（对齐“动画”面板顶栏） -->
  <div class="sp_panel_toolbar">
    <div class="sp_tool_icon" title="添加力场" @click="addVirtual('force_field')">
      <i class="material-icons">air</i>
    </div>
    <div class="sp_tool_icon" title="添加刚体约束" @click="addVirtual('constraint')">
      <i class="material-icons">link</i>
    </div>
    <div class="sp_tool_icon" title="添加钉固区域" @click="addVirtual('pin_zone')">
      <i class="material-icons">push_pin</i>
    </div>
    <div style="flex:1;"></div>
    <div class="sp_tool_icon" v-if="selectedVirtual" title="复制" @click="duplicateVirtual(selectedVirtual.id)">
      <i class="material-icons">content_copy</i>
    </div>
    <div class="sp_tool_icon" v-if="selectedVirtual" title="删除" @click="deleteVirtual(selectedVirtual.id)">
      <i class="material-icons">delete</i>
    </div>
  </div>

  <!-- 虚拟对象列表 -->
  <div style="overflow-y:auto;max-height:190px;border-bottom:1px solid var(--color-border);" v-if="ui.document.virtualObjects.length > 0">
    <ul class="sp_list">
      <li
        v-for="v in ui.document.virtualObjects"
        :key="v.id"
        class="sp_list_item"
        :class="{ selected: ui.selectedVirtualId === v.id }"
        @click="ui.selectedVirtualId = v.id"
      >
        <i class="material-icons" style="font-size:17px;">{{ kindIcon(v.kind) }}</i>
        <span class="sp_list_item_name" :style="{ opacity: v.enabled ? 1 : 0.45 }">{{ v.name }}</span>
        <span class="sp_list_item_sub">{{ kindLabel(v.kind) }}</span>
        <div
          class="sp_tool_icon"
          :title="v.visible ? '隐藏' : '显示'"
          @click.stop="v.visible = !v.visible; onParamChange()"
        >
          <i class="material-icons">{{ v.visible ? 'visibility' : 'visibility_off' }}</i>
        </div>
      </li>
    </ul>
  </div>

  <!-- 选中项属性区 -->
  <div class="sp_panel_body" v-if="selectedVirtual">
    <div class="sp_bar">
      <label>启用</label>
      <div class="sp_field">
        <input type="checkbox" v-model="selectedVirtual.enabled" @change="onParamChange" />
      </div>
    </div>

    <div class="sp_bar">
      <label>名称</label>
      <div class="sp_field">
        <input class="dark_bordered" type="text" v-model="selectedVirtual.name" @change="onParamChange" />
      </div>
    </div>

    <div class="sp_bar">
      <label>父级</label>
      <div class="sp_field">
        <select class="bb_select_native" v-model="selectedVirtual.parentGroupUuid" @change="onParamChange">
          <option value="">无</option>
          <option v-for="g in ui.groupsList" :key="g.uuid" :value="g.uuid">{{ g.name }}</option>
        </select>
      </div>
    </div>

    <div class="sp_bar">
      <label>位置</label>
      <div class="sp_field sp_vec3">
        <div class="sp_vec3_item"><span class="sp_vec3_axis x">X</span><input type="number" step="0.5" v-model.number="selectedVirtual.position[0]" @change="onParamChange" /></div>
        <div class="sp_vec3_item"><span class="sp_vec3_axis y">Y</span><input type="number" step="0.5" v-model.number="selectedVirtual.position[1]" @change="onParamChange" /></div>
        <div class="sp_vec3_item"><span class="sp_vec3_axis z">Z</span><input type="number" step="0.5" v-model.number="selectedVirtual.position[2]" @change="onParamChange" /></div>
      </div>
    </div>

    <div class="sp_bar">
      <label>旋转</label>
      <div class="sp_field sp_vec3">
        <div class="sp_vec3_item"><span class="sp_vec3_axis x">X</span><input type="number" step="5" v-model.number="selectedVirtual.rotation[0]" @change="onParamChange" /></div>
        <div class="sp_vec3_item"><span class="sp_vec3_axis y">Y</span><input type="number" step="5" v-model.number="selectedVirtual.rotation[1]" @change="onParamChange" /></div>
        <div class="sp_vec3_item"><span class="sp_vec3_axis z">Z</span><input type="number" step="5" v-model.number="selectedVirtual.rotation[2]" @change="onParamChange" /></div>
      </div>
    </div>

    <!-- 力场专属属性 -->
    <template v-if="selectedVirtual.kind === 'force_field'">
      <div class="sp_bar">
        <label>类型</label>
        <div class="sp_field">
          <select class="bb_select_native" v-model="selectedVirtual.fieldType" @change="onParamChange">
            <option v-for="(label, key) in forceFieldLabels" :key="key" :value="key">{{ label }}</option>
          </select>
        </div>
      </div>
      <div class="sp_bar">
        <label>强度</label>
        <div class="sp_field">
          <input class="dark_bordered" type="number" step="0.5" v-model.number="selectedVirtual.strength" @change="onParamChange" />
        </div>
      </div>
      <div class="sp_bar">
        <label>流</label>
        <div class="sp_field">
          <input class="dark_bordered" type="number" step="0.1" min="0" v-model.number="selectedVirtual.flow" @change="onParamChange" />
        </div>
      </div>
      <div class="sp_bar">
        <label>噪波量</label>
        <div class="sp_field">
          <input class="dark_bordered" type="number" step="0.1" min="0" v-model.number="selectedVirtual.noiseAmount" @change="onParamChange" />
        </div>
      </div>
      <div class="sp_bar">
        <label>衰减</label>
        <div class="sp_field">
          <select class="bb_select_native" v-model="selectedVirtual.falloffType" @change="onParamChange">
            <option value="sphere">球形</option>
            <option value="tube">管状</option>
            <option value="cone">圆锥</option>
          </select>
        </div>
      </div>
      <div class="sp_bar">
        <label>最大距离</label>
        <div class="sp_field">
          <input class="dark_bordered" type="number" step="1" min="0" v-model.number="selectedVirtual.maxDistance" @change="onParamChange" />
        </div>
      </div>
    </template>

    <!-- 刚体约束专属属性 -->
    <template v-else-if="selectedVirtual.kind === 'constraint'">
      <div class="sp_bar">
        <label>类型</label>
        <div class="sp_field">
          <select class="bb_select_native" v-model="selectedVirtual.constraintType" @change="onParamChange">
            <option v-for="(label, key) in constraintLabels" :key="key" :value="key">{{ label }}</option>
          </select>
        </div>
      </div>
      <div class="sp_bar">
        <label>对象 A</label>
        <div class="sp_field">
          <select class="bb_select_native" v-model="selectedVirtual.objectAUuid" @change="onParamChange">
            <option value="">未设置</option>
            <option v-for="g in ui.groupsList" :key="g.uuid" :value="g.uuid">{{ g.name }}</option>
          </select>
        </div>
      </div>
      <div class="sp_bar">
        <label>对象 B</label>
        <div class="sp_field">
          <select class="bb_select_native" v-model="selectedVirtual.objectBUuid" @change="onParamChange">
            <option value="">未设置</option>
            <option v-for="g in ui.groupsList" :key="g.uuid" :value="g.uuid">{{ g.name }}</option>
          </select>
        </div>
      </div>
      <div class="sp_bar">
        <label>禁用碰撞</label>
        <div class="sp_field">
          <input type="checkbox" v-model="selectedVirtual.disableCollisions" @change="onParamChange" />
        </div>
      </div>
      <div class="sp_bar">
        <label>可断裂</label>
        <div class="sp_field">
          <input type="checkbox" v-model="selectedVirtual.breakable" @change="onParamChange" />
          <input class="dark_bordered" v-if="selectedVirtual.breakable" type="number" step="1" min="0" v-model.number="selectedVirtual.breakThreshold" @change="onParamChange" title="断裂阈值" />
        </div>
      </div>

      <div class="sp_section">
        <div class="sp_section_head" @click="foldLimits = !foldLimits">
          <i class="material-icons">{{ foldLimits ? 'expand_more' : 'chevron_right' }}</i>
          <span>角度限制</span>
        </div>
        <template v-if="foldLimits">
          <div class="sp_bar" v-for="axis in ['x', 'y', 'z']" :key="axis">
            <label>{{ axis.toUpperCase() }} 轴</label>
            <div class="sp_field">
              <input type="checkbox" v-model="selectedVirtual.angularLimits[axis].enabled" @change="onParamChange" />
              <input class="dark_bordered" type="number" step="5" :disabled="!selectedVirtual.angularLimits[axis].enabled" v-model.number="selectedVirtual.angularLimits[axis].lower" @change="onParamChange" />
              <input class="dark_bordered" type="number" step="5" :disabled="!selectedVirtual.angularLimits[axis].enabled" v-model.number="selectedVirtual.angularLimits[axis].upper" @change="onParamChange" />
            </div>
          </div>
        </template>
      </div>
    </template>

    <!-- 钉固区域专属属性 -->
    <template v-else-if="selectedVirtual.kind === 'pin_zone'">
      <div class="sp_bar">
        <label>形状</label>
        <div class="sp_field">
          <select class="bb_select_native" v-model="selectedVirtual.shape" @change="onParamChange">
            <option value="box">盒体</option>
            <option value="sphere">球体</option>
            <option value="capsule">胶囊</option>
          </select>
        </div>
      </div>
      <div class="sp_bar">
        <label>半径</label>
        <div class="sp_field">
          <input class="dark_bordered" type="number" step="0.5" min="0.5" v-model.number="selectedVirtual.radius" @change="onParamChange" />
        </div>
      </div>
      <div class="sp_bar">
        <label>权重</label>
        <div class="sp_field sp_range_row">
          <input type="range" min="0" max="1" step="0.05" v-model.number="selectedVirtual.weight" @input="onParamChange" />
          <input class="dark_bordered" type="number" min="0" max="1" step="0.05" v-model.number="selectedVirtual.weight" @change="onParamChange" />
        </div>
      </div>
      <div class="sp_bar">
        <label>目标分组</label>
        <div class="sp_field">
          <select class="bb_select_native" v-model="selectedVirtual.followGroupUuid" @change="onParamChange">
            <option value="">无</option>
            <option v-for="g in ui.groupsList" :key="g.uuid" :value="g.uuid">{{ g.name }}</option>
          </select>
        </div>
      </div>
    </template>
  </div>

  <div class="sp_empty_note" v-else>
    点击上方图标添加力场、刚体约束或钉固区域。
  </div>
</div>
`;

export function createVirtualObjectsPanel(): Panel {
  const component = defineVueComponent({
    name: 'simple-physics-virtual-objects',
    template: VIRTUAL_PANEL_TEMPLATE,
    data() {
      return {
        ui: physicsStore.state,
        forceFieldLabels: FORCE_FIELD_TYPE_LABELS,
        constraintLabels: CONSTRAINT_TYPE_LABELS,
        foldLimits: false
      };
    },
    computed: {
      selectedVirtual(): VirtualPhysicsObject | null {
        const _rev = this.ui.revision;
        void _rev;
        return physicsStore.getSelectedVirtualObject();
      }
    },
    methods: {
      addVirtual(kind: VirtualObjectKind) {
        physicsStore.createVirtualObject(kind);
      },
      duplicateVirtual(id: string) {
        physicsStore.duplicateVirtualObject(id);
      },
      deleteVirtual(id: string) {
        physicsStore.deleteVirtualObject(id);
      },
      kindIcon(kind: VirtualObjectKind): string {
        if (kind === 'force_field') return 'air';
        if (kind === 'constraint') return 'link';
        return 'push_pin';
      },
      kindLabel(kind: VirtualObjectKind): string {
        return VIRTUAL_OBJECT_KIND_LABELS[kind];
      },
      onParamChange() {
        physicsStore.notifyDocumentChanged();
      }
    }
  });

  return new Panel('simple_physics_objects', {
    id: 'simple_physics_objects',
    name: '物理对象',
    icon: 'hub',
    plugin: PLUGIN_ID,
    growable: true,
    resizable: true,
    condition: {
      modes: [PHYSICS_MODE_ID],
      method: () => isSupportedProject()
    },
    default_position: {
      slot: 'left_bar',
      float_position: [0, 0],
      float_size: [280, 360],
      height: 360,
      sidebar_index: 0
    },
    mode_positions: {
      [PHYSICS_MODE_ID]: {
        slot: 'left_bar',
        height: 360,
        sidebar_index: 0,
        folded: false
      }
    },
    component
  });
}
