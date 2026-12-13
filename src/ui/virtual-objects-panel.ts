import { PHYSICS_MODE_ID, PLUGIN_ID, isSupportedProject } from '../constants';
import {
  CONSTRAINT_TYPE_LABELS,
  FORCE_FIELD_TYPE_LABELS,
  VIRTUAL_OBJECT_KIND_LABELS
} from '../presets/physics-presets';
import { physicsStore } from '../state/store';
import type { VirtualObjectKind, VirtualPhysicsObject } from '../types/physics';
import { defineVueComponent } from './vue-component';
import { parameterDialog, editPointWeights, changeDocument, weightLabels, editFx } from './authoring-tools';

const VIRTUAL_HINTS = {
  enabled: '参与物理模拟（隐藏仅影响视图显示）',
  name: '',
  parent: '局部坐标参考骨骼，无父级时以模型原点为参考',
  position: '相对父级的位置（模型单位）',
  rotation: '相对父级的旋转（度）；力场、铰链与滑块的主轴为局部 Y',
  fieldType: '风力：定向吹动；力：径向/轴向推拉；阻力：减速；湍流：随机扰动；漩涡：绕轴旋转',
  fieldShape: '决定施力方向与距离衰减度量（中心、离轴或轴向距离）',
  quadraticDrag: '随速度平方增大的阻力项（m⁻¹），越大高速减速越明显',
  flow: '风速趋近率（s⁻¹）；> 0 时趋近目标风速，0 时强度为恒定加速度',
  noise: '风力相对噪波幅度；0 为恒定风，> 1 可能瞬时反向',
  falloffType: '球形按形状度量；管状按离轴距离；圆锥仅作用于局部 +Y 锥内',
  coneAngle: '圆锥半角（度）',
  axialDistance: '限制局部 Y 轴方向的最大作用距离（模型单位）',
  falloffPower: '距离衰减指数；0 不随距离衰减，越大远处衰减越快',
  minDistance: '衰减起始距离（模型单位），范围内保持满强度',
  maxDistance: '最大作用距离（模型单位），超出即失效',
  seed: '',
  turbulenceSize: '湍流空间尺度（模型单位），越大越平缓、越小越细碎',
  vortexInflow: '朝局部 Y 轴收拢的向心加速度（m/s²），0 仅旋转',
  constraintType: '刚体连接方式；切换类型会重置限位与弹簧',
  constraintObject: '仅已启用刚体的分组有效',
  disableCollisions: '禁止这对相连刚体互相碰撞',
  hingeLimit: '限制绕约束局部 Y 轴的转角范围（度）',
  swingLimit: '偏离约束主轴的最大摆角（度）',
  twistLimit: '绕约束主轴的最大扭转角（度）',
  angleLower: '转角下限（度）',
  angleUpper: '转角上限（度）',
  linearLimit: '限制沿约束局部轴的位移范围（模型单位）',
  linearLower: '位移下限（模型单位）',
  linearUpper: '位移上限（模型单位）',
  linearSpring: '沿局部轴的线性弹簧恢复',
  angularSpring: '绕局部轴的角度弹簧恢复',
  springStiffness: '弹簧刚度，越大恢复越强',
  springDamping: '弹簧阻尼，越大振荡越快收敛',
  channel: '选择固定点或局部参数倍率；需绑定到布料或软体',
  multiplier: '局部参数倍率（1 不变；软体质量仅重分配比例）',
  falloff: '区域外缘的权重过渡宽度（模型单位），0 为硬边界',
  selectedPoints: '显式选点模式（忽略几何区域尺寸与衰减）',
  zoneShape: '几何区域筛选形状，胶囊沿局部 Y',
  zoneSize: '盒体各轴完整尺寸（模型单位）',
  radius: '球体或胶囊半径（模型单位）',
  height: '胶囊中间柱段长度（模型单位，总高 = 高度 + 2×半径）',
  weight: '作用权重（0 不生效，1 满强度）',
  followMode: '钉固点跟随骨骼动画或目标软体变形',
  followGroup: '钉固跟随目标，无时回退父级骨骼或自身'
};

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
        @contextmenu.prevent="openVirtualMenu(v.id, $event)"
      >
        <i class="material-icons" style="font-size:17px;">{{ kindIcon(v.kind) }}</i>
        <span class="sp_list_item_name" :style="{ opacity: v.enabled && (v.kind !== 'force_field' || v.affectLocation) ? 1 : 0.45 }">{{ v.name }}</span>
        <span class="sp_list_item_sub">{{ kindLabel(v.kind) }}</span>
        <div
          class="sp_tool_icon"
          :title="v.visible ? '隐藏' : '显示'"
          @click.stop="toggleVisibility(v.id)"
        >
          <i class="material-icons">{{ v.visible ? 'visibility' : 'visibility_off' }}</i>
        </div>
      </li>
    </ul>
  </div>

  <!-- 选中项属性区 -->
  <div v-if="selectedVirtual">
    <div :title="hints.enabled" class="sp_bar">
      <label :title="hints.enabled">启用</label>
      <div class="sp_field">
        <input :title="hints.enabled" type="checkbox" :checked="selectedVirtual.enabled && (selectedVirtual.kind !== 'force_field' || selectedVirtual.affectLocation)" @change="setEnabled($event.target.checked)" />
      </div>
    </div>

    <div :title="hints.name" class="sp_bar">
      <label :title="hints.name">名称</label>
      <div class="sp_field">
        <input :title="hints.name" class="dark_bordered" type="text" v-model="selectedVirtual.name" @change="onParamChange" />
      </div>
    </div>

    <div :title="hints.parent" class="sp_bar">
      <label :title="hints.parent">父级</label>
      <div class="sp_field">
        <select :title="hints.parent" class="bb_select_native" v-model="selectedVirtual.parentGroupUuid" @change="onParamChange">
          <option value="">无</option>
          <option v-for="g in ui.groupsList" :key="g.uuid" :value="g.uuid">{{ g.name }}</option>
        </select>
      </div>
    </div>

    <div :title="hints.position" class="sp_bar">
      <label :title="hints.position">位置</label>
      <div class="sp_field sp_vec3">
        <div class="sp_vec3_item"><span class="sp_vec3_axis x">X</span><input :title="hints.position" type="number" step="0.5" v-model.number="selectedVirtual.position[0]" @change="onParamChange" /></div>
        <div class="sp_vec3_item"><span class="sp_vec3_axis y">Y</span><input :title="hints.position" type="number" step="0.5" v-model.number="selectedVirtual.position[1]" @change="onParamChange" /></div>
        <div class="sp_vec3_item"><span class="sp_vec3_axis z">Z</span><input :title="hints.position" type="number" step="0.5" v-model.number="selectedVirtual.position[2]" @change="onParamChange" /></div>
      </div>
    </div>

    <div :title="hints.rotation" class="sp_bar">
      <label :title="hints.rotation">旋转</label>
      <div class="sp_field sp_vec3">
        <div class="sp_vec3_item"><span class="sp_vec3_axis x">X</span><input :title="hints.rotation" type="number" step="5" v-model.number="selectedVirtual.rotation[0]" @change="onParamChange" /></div>
        <div class="sp_vec3_item"><span class="sp_vec3_axis y">Y</span><input :title="hints.rotation" type="number" step="5" v-model.number="selectedVirtual.rotation[1]" @change="onParamChange" /></div>
        <div class="sp_vec3_item"><span class="sp_vec3_axis z">Z</span><input :title="hints.rotation" type="number" step="5" v-model.number="selectedVirtual.rotation[2]" @change="onParamChange" /></div>
      </div>
    </div>

    <!-- 力场专属属性 -->
    <template v-if="selectedVirtual.kind === 'force_field'">
      <div :title="hints.fieldType" class="sp_bar">
        <label :title="hints.fieldType">类型</label>
        <div class="sp_field">
          <select :title="hints.fieldType" class="bb_select_native" v-model="selectedVirtual.fieldType" @change="onParamChange">
            <option v-for="(label, key) in forceFieldLabels" :key="key" :value="key">{{ label }}</option>
          </select>
        </div>
      </div>
      <div :title="hints.fieldShape" class="sp_bar">
        <label :title="hints.fieldShape">形状</label>
        <div class="sp_field">
          <select :title="hints.fieldShape" class="bb_select_native" v-model="selectedVirtual.shape" @change="onParamChange">
            <option value="point">点</option>
            <option value="plane">平面</option>
            <option value="line">线</option>
          </select>
        </div>
      </div>
      <div :title="fieldStrengthHint" class="sp_bar">
        <label :title="fieldStrengthHint">{{ selectedVirtual.fieldType === 'wind' && selectedVirtual.flow > 0 ? '目标风速' : '强度' }}</label>
        <div class="sp_field">
          <input :title="fieldStrengthHint" class="dark_bordered" type="number" step="0.5" :disabled="!!selectedVirtual.fx.field_strength" v-model.number="selectedVirtual.strength" @change="onParamChange" />
          <button class="sp_fx" :class="{active:selectedVirtual.fx.field_strength}" :title="selectedVirtual.fx.field_strength || '强度表达式'" @click="editFx('field','field_strength','力场强度')">fx</button>
          <div class="sp_inline_btn" title="强度动画..." @click="parameterCurve">
            <i class="material-icons">timeline</i>
          </div>
        </div>
      </div>
      <div :title="hints.quadraticDrag" class="sp_bar" v-if="selectedVirtual.fieldType === 'drag'">
        <label :title="hints.quadraticDrag">二次阻力</label>
        <div class="sp_field">
          <input :title="hints.quadraticDrag" class="dark_bordered" type="number" min="0" max="100" step="0.1" :disabled="!!selectedVirtual.fx.quadraticDrag" v-model.number="selectedVirtual.quadraticDrag" @change="onParamChange" />
          <button class="sp_fx" :class="{active:selectedVirtual.fx.quadraticDrag}" :title="selectedVirtual.fx.quadraticDrag || '二次阻力表达式'" @click="editFx('field','quadraticDrag','二次阻力')">fx</button>
        </div>
      </div>
      <div :title="hints.flow" class="sp_bar" v-if="selectedVirtual.fieldType === 'wind'">
        <label :title="hints.flow">流速趋近率</label>
        <div class="sp_field">
          <input :title="hints.flow" class="dark_bordered" type="number" step="0.1" min="0" :disabled="!!selectedVirtual.fx.flow" v-model.number="selectedVirtual.flow" @change="onParamChange" />
          <button class="sp_fx" :class="{active:selectedVirtual.fx.flow}" :title="selectedVirtual.fx.flow || '流速趋近率表达式'" @click="editFx('field','flow','流速趋近率')">fx</button>
        </div>
      </div>
      <div :title="hints.noise" class="sp_bar" v-if="selectedVirtual.fieldType === 'wind'">
        <label :title="hints.noise">噪波量</label>
        <div class="sp_field">
          <input :title="hints.noise" class="dark_bordered" type="number" step="0.1" min="0" v-model.number="selectedVirtual.noiseAmount" @change="onParamChange" />
        </div>
      </div>
      <div class="sp_bar" title="以力场中心为界，沿力场箭头方向为正侧">
        <label>作用区域</label>
        <div class="sp_field">
          <select class="bb_select_native" v-model="selectedVirtual.side" @change="onParamChange">
            <option value="both">两侧</option><option value="positive">仅正侧</option><option value="negative">仅负侧</option>
          </select>
          <button class="sp_fx" :class="{active:selectedVirtual.fx.weight}" :title="selectedVirtual.fx.weight || '逐点权重表达式'" @click="editFx('field','weight','逐点权重')">fx</button>
        </div>
      </div>
      <div :title="hints.falloffType" class="sp_bar">
        <label :title="hints.falloffType">衰减</label>
        <div class="sp_field">
          <select :title="hints.falloffType" class="bb_select_native" v-model="selectedVirtual.falloffType" @change="onParamChange">
            <option value="sphere">球形</option>
            <option value="tube">管状</option>
            <option value="cone">圆锥</option>
          </select>
        </div>
      </div>
      <div :title="hints.coneAngle" class="sp_bar" v-if="selectedVirtual.falloffType === 'cone'">
        <label :title="hints.coneAngle">锥体半角</label>
        <div class="sp_field">
          <input :title="hints.coneAngle" class="dark_bordered" type="number" min="0.1" max="89.9" step="1" v-model.number="selectedVirtual.coneAngle" @change="onParamChange" />
        </div>
      </div>
      <div :title="hints.axialDistance" class="sp_bar">
        <label :title="hints.axialDistance">轴向距离</label>
        <div class="sp_field">
          <input :title="hints.axialDistance" type="checkbox" v-model="selectedVirtual.useAxialDistance" @change="onParamChange" />
          <input :title="hints.axialDistance" class="dark_bordered" type="number" min="0" step="1" v-if="selectedVirtual.useAxialDistance" v-model.number="selectedVirtual.axialDistance" @change="onParamChange" />
        </div>
      </div>
      <div :title="hints.falloffPower" class="sp_bar">
        <label :title="hints.falloffPower">衰减幂</label>
        <div class="sp_field">
          <input :title="hints.falloffPower" class="dark_bordered" type="number" min="0" max="100" step="0.1" v-model.number="selectedVirtual.falloffPower" @change="onParamChange" />
        </div>
      </div>
      <div :title="hints.minDistance" class="sp_bar" v-if="selectedVirtual.falloffPower > 0">
        <label :title="hints.minDistance">最小距离</label>
        <div class="sp_field">
          <input :title="hints.minDistance" type="checkbox" v-model="selectedVirtual.useMinDistance" @change="onParamChange" />
          <input :title="hints.minDistance" class="dark_bordered" type="number" min="0" step="1" v-if="selectedVirtual.useMinDistance" v-model.number="selectedVirtual.minDistance" @change="onParamChange" />
        </div>
      </div>
      <div :title="hints.maxDistance" class="sp_bar">
        <label :title="hints.maxDistance">最大距离</label>
        <div class="sp_field">
          <input :title="hints.maxDistance" type="checkbox" v-model="selectedVirtual.useMaxDistance" @change="onParamChange" />
          <input :title="hints.maxDistance" class="dark_bordered" type="number" step="1" min="0" v-if="selectedVirtual.useMaxDistance" v-model.number="selectedVirtual.maxDistance" @change="onParamChange" />
        </div>
      </div>
      <div :title="hints.seed" class="sp_bar" v-if="selectedVirtual.fieldType === 'turbulence' || (selectedVirtual.fieldType === 'wind' && selectedVirtual.noiseAmount > 0)">
        <label :title="hints.seed">随机种子</label>
        <div class="sp_field">
          <input :title="hints.seed" class="dark_bordered" type="number" min="0" max="1000000" step="1" v-model.number="selectedVirtual.seed" @change="onParamChange" />
        </div>
      </div>
      <div :title="hints.turbulenceSize" class="sp_bar" v-if="selectedVirtual.fieldType === 'turbulence'">
        <label :title="hints.turbulenceSize">噪波尺寸</label>
        <div class="sp_field">
          <input :title="hints.turbulenceSize" class="dark_bordered" type="number" min="0.001" step="0.1" v-model.number="selectedVirtual.turbulenceSize" @change="onParamChange" />
        </div>
      </div>
      <div :title="hints.vortexInflow" class="sp_bar" v-if="selectedVirtual.fieldType === 'vortex'">
        <label :title="hints.vortexInflow">向心</label>
        <div class="sp_field">
          <input :title="hints.vortexInflow" class="dark_bordered" type="number" min="0" step="0.1" v-model.number="selectedVirtual.vortexInflow" @change="onParamChange" />
        </div>
      </div>
    </template>

    <!-- 刚体约束专属属性 -->
    <template v-else-if="selectedVirtual.kind === 'constraint'">
      <div :title="hints.constraintType" class="sp_bar">
        <label :title="hints.constraintType">类型</label>
        <div class="sp_field">
          <select :title="hints.constraintType" class="bb_select_native" v-model="selectedVirtual.constraintType" @change="changeConstraintType">
            <option v-for="(label, key) in constraintLabels" :key="key" :value="key">{{ label }}</option>
          </select>
        </div>
      </div>
      <div :title="hints.constraintObject" class="sp_bar">
        <label :title="hints.constraintObject">对象 1</label>
        <div class="sp_field">
          <select :title="hints.constraintObject" class="bb_select_native" v-model="selectedVirtual.objectAUuid" @change="onParamChange">
            <option value="">未设置</option>
            <option v-for="g in constraintGroups" :key="g.uuid" :value="g.uuid" :title="g.rigidEnabled ? '已启用刚体' : '未启用刚体，当前不能参与约束'">{{ g.name }}{{ g.rigidEnabled ? '' : '（未启用刚体）' }}</option>
          </select>
        </div>
      </div>
      <div :title="hints.constraintObject" class="sp_bar">
        <label :title="hints.constraintObject">对象 2</label>
        <div class="sp_field">
          <select :title="hints.constraintObject" class="bb_select_native" v-model="selectedVirtual.objectBUuid" @change="onParamChange">
            <option value="">未设置</option>
            <option v-for="g in constraintGroups" :key="g.uuid" :value="g.uuid" :title="g.rigidEnabled ? '已启用刚体' : '未启用刚体，当前不能参与约束'">{{ g.name }}{{ g.rigidEnabled ? '' : '（未启用刚体）' }}</option>
          </select>
        </div>
      </div>
      <div :title="hints.disableCollisions" class="sp_bar">
        <label :title="hints.disableCollisions">禁用碰撞</label>
        <div class="sp_field">
          <input :title="hints.disableCollisions" type="checkbox" v-model="selectedVirtual.disableCollisions" @change="onParamChange" />
        </div>
      </div>
      <div class="sp_section" v-if="selectedVirtual.constraintType === 'point' || selectedVirtual.constraintType === 'hinge'">
        <div class="sp_section_head" @click="foldLimits = !foldLimits">
          <i class="material-icons">{{ foldLimits ? 'expand_more' : 'chevron_right' }}</i>
          <span>角度限制</span>
        </div>
        <template v-if="foldLimits">
          <div :title="selectedVirtual.constraintType === 'hinge' ? hints.hingeLimit : axis === 'x' ? hints.swingLimit : hints.twistLimit" class="sp_bar" v-for="axis in (selectedVirtual.constraintType === 'point' ? ['x', 'y'] : ['y'])" :key="axis">
            <label :title="selectedVirtual.constraintType === 'hinge' ? hints.hingeLimit : axis === 'x' ? hints.swingLimit : hints.twistLimit">{{ selectedVirtual.constraintType === 'point' ? (axis === 'x' ? '最大摆角' : '最大扭转角') : 'Y 轴限位' }}</label>
            <div class="sp_field">
              <input :title="selectedVirtual.constraintType === 'hinge' ? hints.hingeLimit : axis === 'x' ? hints.swingLimit : hints.twistLimit" type="checkbox" v-model="selectedVirtual.angularLimits[axis].enabled" @change="onParamChange" />
              <input :title="hints.angleLower" v-if="selectedVirtual.constraintType === 'hinge'" class="dark_bordered" type="number" step="5" min="-180" max="180" :disabled="!selectedVirtual.angularLimits[axis].enabled" v-model.number="selectedVirtual.angularLimits[axis].lower" @change="onParamChange" />
              <input :title="selectedVirtual.constraintType === 'hinge' ? hints.angleUpper : axis === 'x' ? hints.swingLimit : hints.twistLimit" class="dark_bordered" type="number" step="5" :min="selectedVirtual.constraintType === 'point' ? 0 : -180" max="180" :disabled="!selectedVirtual.angularLimits[axis].enabled" v-model.number="selectedVirtual.angularLimits[axis].upper" @change="changeAngularLimit(axis)" />
            </div>
          </div>
        </template>
      </div>
      <template v-if="selectedVirtual.constraintType === 'slider' || selectedVirtual.constraintType === 'generic_spring'">
        <div :title="hints.linearLimit" class="sp_bar" v-for="axis in (selectedVirtual.constraintType === 'slider' ? ['y'] : ['x','y','z'])" :key="'linear_' + axis">
          <label :title="hints.linearLimit">{{ axis.toUpperCase() }} 位移限位</label>
          <div class="sp_field">
            <input :title="hints.linearLimit" type="checkbox" v-model="selectedVirtual.linearLimits[axis].enabled" @change="onParamChange" />
            <input :title="hints.linearLower" class="dark_bordered" type="number" step="0.5" :disabled="!selectedVirtual.linearLimits[axis].enabled" v-model.number="selectedVirtual.linearLimits[axis].lower" @change="onParamChange" />
            <input :title="hints.linearUpper" class="dark_bordered" type="number" step="0.5" :disabled="!selectedVirtual.linearLimits[axis].enabled" v-model.number="selectedVirtual.linearLimits[axis].upper" @change="onParamChange" />
          </div>
        </div>
      </template>
      <template v-if="selectedVirtual.constraintType === 'generic_spring'">
        <div :title="hints.linearSpring" class="sp_bar" v-for="axis in ['x','y','z']" :key="'spring_' + axis">
          <label :title="hints.linearSpring">{{ axis.toUpperCase() }} 弹簧</label>
          <div class="sp_field">
            <input :title="hints.linearSpring" type="checkbox" v-model="selectedVirtual.linearSprings[axis].enabled" @change="onParamChange" />
            <input :title="hints.springStiffness" class="dark_bordered" type="number" min="0" step="1" :disabled="!selectedVirtual.linearSprings[axis].enabled" v-model.number="selectedVirtual.linearSprings[axis].stiffness" @change="onParamChange" />
            <input :title="hints.springDamping" class="dark_bordered" type="number" min="0" step="0.1" :disabled="!selectedVirtual.linearSprings[axis].enabled" v-model.number="selectedVirtual.linearSprings[axis].damping" @change="onParamChange" />
          </div>
        </div>
      </template>
      <div class="sp_section" v-if="['hinge','point','generic_spring'].includes(selectedVirtual.constraintType)">
        <div class="sp_section_head" @click="foldSprings = !foldSprings">
          <i class="material-icons">{{ foldSprings ? 'expand_more' : 'chevron_right' }}</i>
          <span>角度弹簧</span>
        </div>
        <template v-if="foldSprings">
          <div :title="hints.angularSpring" class="sp_bar" v-for="axis in (selectedVirtual.constraintType === 'hinge' ? ['y'] : ['x','y','z'])" :key="'ang_spring_' + axis">
            <label :title="hints.angularSpring">{{ axis.toUpperCase() }} 轴</label>
            <div class="sp_field">
              <input :title="hints.angularSpring" type="checkbox" v-model="selectedVirtual.angularSprings[axis].enabled" @change="onParamChange" />
              <input :title="hints.springStiffness" class="dark_bordered" type="number" min="0" max="1000000" step="0.1" :disabled="!selectedVirtual.angularSprings[axis].enabled" v-model.number="selectedVirtual.angularSprings[axis].stiffness" @change="onParamChange" />
              <input :title="hints.springDamping" class="dark_bordered" type="number" min="0" max="1000000" step="0.1" :disabled="!selectedVirtual.angularSprings[axis].enabled" v-model.number="selectedVirtual.angularSprings[axis].damping" @change="onParamChange" />
            </div>
          </div>
        </template>
      </div>
    </template>

    <!-- 钉固区域专属属性 -->
    <template v-else-if="selectedVirtual.kind === 'pin_zone'">
      <div :title="hints.channel" class="sp_bar">
        <label :title="hints.channel">作用参数</label>
        <div class="sp_field">
          <select :title="hints.channel" class="bb_select_native" v-model="selectedVirtual.channel" @change="onParamChange">
            <option v-for="(label,key) in weightLabels" :key="key" :value="key">{{ label }}</option>
          </select>
        </div>
      </div>
      <div :title="hints.multiplier" class="sp_bar" v-if="selectedVirtual.channel !== 'pin'">
        <label :title="hints.multiplier">参数倍率</label>
        <div class="sp_field">
          <input :title="hints.multiplier" class="dark_bordered" type="number" min="0" max="100" step="0.1" v-model.number="selectedVirtual.value" @change="onParamChange" />
        </div>
      </div>
      <div :title="hints.falloff" class="sp_bar" v-if="selectedVirtual.pointKeys.length === 0">
        <label :title="hints.falloff">衰减距离</label>
        <div class="sp_field">
          <input :title="hints.falloff" class="dark_bordered" type="number" min="0" step="0.1" v-model.number="selectedVirtual.falloff" @change="onParamChange" />
        </div>
      </div>
      <div :title="hints.selectedPoints" class="sp_bar" v-if="selectedVirtual.pointKeys.length">
        <label :title="hints.selectedPoints">已选点数</label>
        <div class="sp_field" style="color:var(--color-subtle_text);">{{ selectedVirtual.pointKeys.length }} 个网格点</div>
      </div>
      <div class="sp_action_row">
        <button title="将此区域的规则应用到当前已启用布料或软体的分组" @click="attachZone">绑定到当前分组</button>
        <button title="在 3D 视口选择网格点，改用选点而非几何区域筛选" @click="editPoints">在视口选点</button>
        <button v-if="selectedVirtual.pointKeys.length" title="清除显式选点，恢复按几何区域及衰减距离筛选" @click="useRegion">改用区域</button>
      </div>
      <div :title="hints.zoneShape" class="sp_bar" v-if="selectedVirtual.pointKeys.length === 0">
        <label :title="hints.zoneShape">形状</label>
        <div class="sp_field">
          <select :title="hints.zoneShape" class="bb_select_native" v-model="selectedVirtual.shape" @change="onParamChange">
            <option value="box">盒体</option>
            <option value="sphere">球体</option>
            <option value="capsule">胶囊</option>
          </select>
        </div>
      </div>
      <div :title="hints.zoneSize" class="sp_bar" v-if="selectedVirtual.pointKeys.length === 0 && selectedVirtual.shape === 'box'">
        <label :title="hints.zoneSize">尺寸</label>
        <div class="sp_field sp_vec3">
          <div class="sp_vec3_item"><span class="sp_vec3_axis x">X</span><input :title="hints.zoneSize" type="number" step="0.5" min="0.1" v-model.number="selectedVirtual.scale[0]" @change="onParamChange" /></div>
          <div class="sp_vec3_item"><span class="sp_vec3_axis y">Y</span><input :title="hints.zoneSize" type="number" step="0.5" min="0.1" v-model.number="selectedVirtual.scale[1]" @change="onParamChange" /></div>
          <div class="sp_vec3_item"><span class="sp_vec3_axis z">Z</span><input :title="hints.zoneSize" type="number" step="0.5" min="0.1" v-model.number="selectedVirtual.scale[2]" @change="onParamChange" /></div>
        </div>
      </div>
      <div :title="hints.radius" class="sp_bar" v-if="selectedVirtual.pointKeys.length === 0 && selectedVirtual.shape !== 'box'">
        <label :title="hints.radius">半径</label>
        <div class="sp_field">
          <input :title="hints.radius" class="dark_bordered" type="number" step="0.5" min="0.5" v-model.number="selectedVirtual.radius" @change="onParamChange" />
        </div>
      </div>
      <div :title="hints.height" class="sp_bar" v-if="selectedVirtual.pointKeys.length === 0 && selectedVirtual.shape === 'capsule'">
        <label :title="hints.height">高度</label>
        <div class="sp_field">
          <input :title="hints.height" class="dark_bordered" type="number" step="0.5" min="0.1" v-model.number="selectedVirtual.scale[1]" @change="onParamChange" />
        </div>
      </div>
      <div :title="hints.weight" class="sp_bar">
        <label :title="hints.weight">权重</label>
        <div class="sp_field sp_range_row">
          <input :title="hints.weight" type="range" min="0" max="1" step="0.05" v-model.number="selectedVirtual.weight" @input="onParamChange" />
          <input :title="hints.weight" class="dark_bordered" type="number" min="0" max="1" step="0.05" v-model.number="selectedVirtual.weight" @change="onParamChange" />
        </div>
      </div>
      <div :title="hints.followMode" class="sp_bar" v-if="selectedVirtual.channel === 'pin'">
        <label :title="hints.followMode">附着方式</label>
        <div class="sp_field">
          <select :title="hints.followMode" class="bb_select_native" v-model="selectedVirtual.followMode" @change="onParamChange">
            <option value="bone">跟随骨骼动画</option>
            <option value="soft_body">跟随软体变形</option>
          </select>
        </div>
      </div>
      <div :title="hints.followGroup" class="sp_bar" v-if="selectedVirtual.channel === 'pin'">
        <label :title="hints.followGroup">目标分组</label>
        <div class="sp_field">
          <select :title="hints.followGroup" class="bb_select_native" v-model="selectedVirtual.followGroupUuid" @change="onParamChange">
            <option value="">无</option>
            <option v-for="g in ui.groupsList" :key="g.uuid" :value="g.uuid">{{ g.name }}</option>
          </select>
        </div>
      </div>
    </template>
  </div>

  <div class="sp_empty_note" v-else>
    {{ ui.document.virtualObjects.length === 0 ? '点击上方图标添加物理对象' : '在上方列表中选择物理对象' }}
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
        hints: VIRTUAL_HINTS,
        forceFieldLabels: FORCE_FIELD_TYPE_LABELS,
        constraintLabels: CONSTRAINT_TYPE_LABELS,
        weightLabels,
        foldLimits: false,
        foldSprings: false
      };
    },
    computed: {
      constraintGroups() {
        const groups = this.ui.groupsList.map(group => ({
          ...group,
          rigidEnabled: Boolean(this.ui.document.groups[group.uuid]?.rigidBody.enabled)
        }));
        const selected = this.selectedVirtual;
        if (selected?.kind === 'constraint') {
          for (const uuid of [selected.objectAUuid, selected.objectBUuid]) {
            if (uuid && !groups.some(group => group.uuid === uuid)) {
              groups.push({ uuid, name: '缺失分组', parentName: '', cubeCount: 0, estimatedSize: [0, 0, 0], badges: [], rigidEnabled: false });
            }
          }
        }
        return groups.sort((a, b) => Number(b.rigidEnabled) - Number(a.rigidEnabled));
      },
      fieldStrengthHint(): string {
        const field = this.selectedVirtual;
        if (field?.kind !== 'force_field') return '';
        switch (field.fieldType) {
          case 'wind':
            return field.flow > 0
              ? '目标风速（m/s）；绝对值越大目标越快，正值沿局部 +Y，负值反向（受噪波影响）'
              : '持续风加速度（m/s²）；绝对值越大加速越强，正值沿局部 +Y，负值反向（流速趋近率为 0）';
          case 'force':
            return '持续作用力（N）；绝对值越大推动越强，质量越大越难推动；正值向点或轴外推，平面沿 +Y，负值反向';
          case 'drag':
            return '线性速度衰减系数（s⁻¹）；越大减速越快，0 关闭线性项，负值按 0 处理（二次阻力独立生效）';
          case 'turbulence':
            return '各轴湍流加速度幅度（m/s²）；绝对值越大扰动越强，负值反转扰动方向';
          case 'vortex':
            return '绕局部 Y 轴的切向加速度（m/s²）；绝对值越大旋转推动越强，正负值控制相反旋向';
          default:
            return '当前引擎不支持此力场类型，请先选择已支持的类型';
        }
      },
      selectedVirtual(): VirtualPhysicsObject | null {
        const _rev = this.ui.revision;
        void _rev;
        return physicsStore.getSelectedVirtualObject();
      }
    },
    methods: {
      editFx,
      toggleVisibility(id: string) {
        physicsStore.toggleVirtualObjectVisibility(id);
      },
      setEnabled(enabled: boolean) {
        const object = physicsStore.getSelectedVirtualObject();
        if (!object) return;
        object.enabled = enabled;
        // Merge the legacy location switch into the single simulation toggle.
        if (object.kind === 'force_field') object.affectLocation = enabled;
        physicsStore.notifyDocumentChanged();
      },
      parameterCurve(){const v=physicsStore.getSelectedVirtualObject();if(v?.kind==='force_field')parameterDialog(v.id);},
      editPoints(){const v=physicsStore.getSelectedVirtualObject();if(v?.kind==='pin_zone')try{editPointWeights(v.id);}catch(e){Blockbench.showQuickMessage(String(e),3000);}},
      useRegion(){const v=physicsStore.getSelectedVirtualObject();if(v?.kind==='pin_zone'){v.pointKeys=[];physicsStore.notifyDocumentChanged();}},
      attachZone(){
        const v=physicsStore.getSelectedVirtualObject(),g=physicsStore.getSelectedGroupConfig();
        if(v?.kind!=='pin_zone'||!g||!g.cloth.enabled&&!g.softBody.enabled){Blockbench.showQuickMessage('请先选择已启用布料或软体的分组。',3000);return;}
        if(v.pointKeys.length&&Object.values(physicsStore.state.document.groups).some(other=>other.groupUuid!==g.groupUuid&&
          (other.cloth.pinZoneIds.includes(v.id)||other.softBody.pinZoneIds.includes(v.id)))){
          Blockbench.showQuickMessage('点权重绑定在各自的网格上，请复制区域后为另一个分组选择网格点。',4000);return;
        }
        changeDocument(d=>{const c=d.groups[g.groupUuid];const list=(c.cloth.enabled?c.cloth:c.softBody).pinZoneIds;if(!list.includes(v.id))list.push(v.id);});
      },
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
      openVirtualMenu(id: string, event: MouseEvent) {
        physicsStore.selectVirtualObject(id);
        const item = physicsStore.state.document.virtualObjects.find(v => v.id === id);
        if (!item || typeof Menu === 'undefined') return;
        new Menu([
          { name: '复制', icon: 'content_copy', click: () => physicsStore.duplicateVirtualObject(id) },
          { name: item.visible ? '隐藏' : '显示', icon: item.visible ? 'visibility_off' : 'visibility', click: () => physicsStore.toggleVirtualObjectVisibility(id) },
          '_',
          { name: '删除', icon: 'delete', click: () => physicsStore.deleteVirtualObject(id) }
        ]).open(event);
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
