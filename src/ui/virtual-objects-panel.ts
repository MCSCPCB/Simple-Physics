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
<div class="sp_panel_shell">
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

 <div class="sp_panel_body">
  <!-- 列表与属性共用滚动区域，短面板中不会互相挤占可用高度 -->
  <div class="sp_object_list" v-if="ui.document.virtualObjects.length > 0">
    <ul class="sp_list">
      <li
        v-for="v in ui.document.virtualObjects"
        :key="v.id"
        class="sp_list_item"
        :class="{ selected: ui.selectedVirtualId === v.id }"
        @click="selectVirtual(v.id)"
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
  <div v-if="selectedVirtual">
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
        <label>形状</label>
        <div class="sp_field">
          <select class="bb_select_native" v-model="selectedVirtual.shape" @change="onParamChange">
            <option value="point">点</option>
            <option value="plane">平面</option>
            <option value="line">线</option>
          </select>
        </div>
      </div>
      <div class="sp_bar">
        <label>强度</label>
        <div class="sp_field">
          <input class="dark_bordered" type="number" step="0.5" v-model.number="selectedVirtual.strength" @change="onParamChange" />
        </div>
      </div>
      <div class="sp_bar" v-if="selectedVirtual.fieldType === 'wind'">
        <label>流</label>
        <div class="sp_field">
          <input class="dark_bordered" type="number" step="0.1" min="0" v-model.number="selectedVirtual.flow" @change="onParamChange" />
        </div>
      </div>
      <div class="sp_bar" v-if="selectedVirtual.fieldType === 'wind'">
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
        <label>衰减幂</label>
        <div class="sp_field">
          <input class="dark_bordered" type="number" min="0" max="100" step="0.1" v-model.number="selectedVirtual.falloffPower" @change="onParamChange" />
        </div>
      </div>
      <div class="sp_bar">
        <label>最小距离</label>
        <div class="sp_field">
          <input type="checkbox" v-model="selectedVirtual.useMinDistance" @change="onParamChange" />
          <input class="dark_bordered" type="number" min="0" step="1" :disabled="!selectedVirtual.useMinDistance" v-model.number="selectedVirtual.minDistance" @change="onParamChange" />
        </div>
      </div>
      <div class="sp_bar">
        <label>最大距离</label>
        <div class="sp_field">
          <input type="checkbox" v-model="selectedVirtual.useMaxDistance" @change="onParamChange" />
          <input class="dark_bordered" type="number" step="1" min="0" :disabled="!selectedVirtual.useMaxDistance" v-model.number="selectedVirtual.maxDistance" @change="onParamChange" />
        </div>
      </div>
      <div class="sp_bar">
        <label>随机种子</label>
        <div class="sp_field">
          <input class="dark_bordered" type="number" min="0" max="1000000" step="1" v-model.number="selectedVirtual.seed" @change="onParamChange" />
        </div>
      </div>
      <div class="sp_bar" v-if="selectedVirtual.fieldType === 'turbulence'">
        <label>噪波尺寸</label>
        <div class="sp_field">
          <input class="dark_bordered" type="number" min="0.001" step="0.1" v-model.number="selectedVirtual.turbulenceSize" @change="onParamChange" />
        </div>
      </div>
      <div class="sp_bar" v-if="selectedVirtual.fieldType === 'vortex'">
        <label>向心</label>
        <div class="sp_field">
          <input class="dark_bordered" type="number" min="0" step="0.1" v-model.number="selectedVirtual.vortexInflow" @change="onParamChange" />
        </div>
      </div>
      <div class="sp_bar">
        <label>影响位置</label>
        <div class="sp_field">
          <input type="checkbox" v-model="selectedVirtual.affectLocation" @change="onParamChange" />
        </div>
      </div>
    </template>

    <!-- 刚体约束专属属性 -->
    <template v-else-if="selectedVirtual.kind === 'constraint'">
      <div class="sp_bar">
        <label>类型</label>
        <div class="sp_field">
          <select class="bb_select_native" v-model="selectedVirtual.constraintType" @change="changeConstraintType">
            <option v-for="(label, key) in constraintLabels" :key="key" :value="key">{{ label }}</option>
          </select>
        </div>
      </div>
      <div class="sp_bar">
        <label>对象 1</label>
        <div class="sp_field">
          <select class="bb_select_native" v-model="selectedVirtual.objectAUuid" @change="onParamChange">
            <option value="">未设置</option>
            <option v-for="g in ui.groupsList" :key="g.uuid" :value="g.uuid">{{ g.name }}</option>
          </select>
        </div>
      </div>
      <div class="sp_bar">
        <label>对象 2</label>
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
      <div class="sp_section" v-if="selectedVirtual.constraintType === 'point' || selectedVirtual.constraintType === 'hinge'">
        <div class="sp_section_head" @click="foldLimits = !foldLimits">
          <i class="material-icons">{{ foldLimits ? 'expand_more' : 'chevron_right' }}</i>
          <span>角度限制</span>
        </div>
        <template v-if="foldLimits">
          <div class="sp_bar" v-for="axis in (selectedVirtual.constraintType === 'point' ? ['x', 'y'] : ['y'])" :key="axis">
            <label>{{ selectedVirtual.constraintType === 'point' ? (axis === 'x' ? '最大摆角' : '最大扭转角') : 'Y 轴限位' }}</label>
            <div class="sp_field">
              <input type="checkbox" v-model="selectedVirtual.angularLimits[axis].enabled" @change="onParamChange" />
              <input v-if="selectedVirtual.constraintType === 'hinge'" class="dark_bordered" type="number" step="5" min="-180" max="180" :disabled="!selectedVirtual.angularLimits[axis].enabled" v-model.number="selectedVirtual.angularLimits[axis].lower" @change="onParamChange" />
              <input class="dark_bordered" type="number" step="5" :min="selectedVirtual.constraintType === 'point' ? 0 : -180" max="180" :disabled="!selectedVirtual.angularLimits[axis].enabled" v-model.number="selectedVirtual.angularLimits[axis].upper" @change="changeAngularLimit(axis)" />
            </div>
          </div>
        </template>
      </div>
      <template v-if="selectedVirtual.constraintType === 'slider' || selectedVirtual.constraintType === 'generic_spring'">
        <div class="sp_bar" v-for="axis in (selectedVirtual.constraintType === 'slider' ? ['y'] : ['x','y','z'])" :key="'linear_' + axis">
          <label>{{ axis.toUpperCase() }} 位移限位</label>
          <div class="sp_field">
            <input type="checkbox" v-model="selectedVirtual.linearLimits[axis].enabled" @change="onParamChange" />
            <input class="dark_bordered" type="number" step="0.5" :disabled="!selectedVirtual.linearLimits[axis].enabled" v-model.number="selectedVirtual.linearLimits[axis].lower" @change="onParamChange" />
            <input class="dark_bordered" type="number" step="0.5" :disabled="!selectedVirtual.linearLimits[axis].enabled" v-model.number="selectedVirtual.linearLimits[axis].upper" @change="onParamChange" />
          </div>
        </div>
      </template>
      <template v-if="selectedVirtual.constraintType === 'generic_spring'">
        <div class="sp_bar" v-for="axis in ['x','y','z']" :key="'spring_' + axis">
          <label>{{ axis.toUpperCase() }} 弹簧</label><div class="sp_field">
            <input type="checkbox" v-model="selectedVirtual.linearSprings[axis].enabled" @change="onParamChange" />
            <input title="刚度 N/m" class="dark_bordered" type="number" min="0" step="1" :disabled="!selectedVirtual.linearSprings[axis].enabled" v-model.number="selectedVirtual.linearSprings[axis].stiffness" @change="onParamChange" />
            <input title="阻尼 N·s/m" class="dark_bordered" type="number" min="0" step="0.1" :disabled="!selectedVirtual.linearSprings[axis].enabled" v-model.number="selectedVirtual.linearSprings[axis].damping" @change="onParamChange" />
          </div>
        </div>
      </template>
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
      <div class="sp_bar" v-if="selectedVirtual.shape === 'box'">
        <label>尺寸</label>
        <div class="sp_field sp_vec3">
          <div class="sp_vec3_item"><span class="sp_vec3_axis x">X</span><input type="number" step="0.5" min="0.1" v-model.number="selectedVirtual.scale[0]" @change="onParamChange" /></div>
          <div class="sp_vec3_item"><span class="sp_vec3_axis y">Y</span><input type="number" step="0.5" min="0.1" v-model.number="selectedVirtual.scale[1]" @change="onParamChange" /></div>
          <div class="sp_vec3_item"><span class="sp_vec3_axis z">Z</span><input type="number" step="0.5" min="0.1" v-model.number="selectedVirtual.scale[2]" @change="onParamChange" /></div>
        </div>
      </div>
      <div class="sp_bar" v-if="selectedVirtual.shape !== 'box'">
        <label>半径</label>
        <div class="sp_field">
          <input class="dark_bordered" type="number" step="0.5" min="0.5" v-model.number="selectedVirtual.radius" @change="onParamChange" />
        </div>
      </div>
      <div class="sp_bar" v-if="selectedVirtual.shape === 'capsule'">
        <label>高度</label>
        <div class="sp_field">
          <input class="dark_bordered" type="number" step="0.5" min="0.1" v-model.number="selectedVirtual.scale[1]" @change="onParamChange" />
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
    点击上方图标添加物理对象
  </div>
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
      changeConstraintType() {
        const v=physicsStore.getSelectedVirtualObject();if(v?.kind!=='constraint')return;
        for(const group of [v.angularLimits,v.linearLimits,v.linearSprings,v.angularSprings])
          for(const item of Object.values(group))item.enabled=false;
        if(v.constraintType==='generic_spring')v.linearSprings.y.enabled=true;
        physicsStore.notifyDocumentChanged();
      },
      changeAngularLimit(axis:'x'|'y'|'z') {
        const v=physicsStore.getSelectedVirtualObject();if(v?.kind!=='constraint')return;
        if(v.constraintType==='point')v.angularLimits[axis].lower=-v.angularLimits[axis].upper;
        physicsStore.notifyDocumentChanged();
      },
      selectVirtual(id: string) {
        physicsStore.selectVirtualObject(id);
      },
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
    min_height: 160,
    insert_after: 'animations',
    condition: {
      modes: [PHYSICS_MODE_ID],
      method: () => isSupportedProject()
    },
    default_position: {
      slot: 'left_bar',
      float_position: [0, 200],
      float_size: [280, 280],
      height: 280,
      fixed_height: false,
      folded: false,
      sidebar_index: 1
    },
    mode_positions: {
      [PHYSICS_MODE_ID]: {
        slot: 'left_bar',
        height: 280,
        fixed_height: false,
        folded: false,
        sidebar_index: 1
      }
    },
    component
  });
}
