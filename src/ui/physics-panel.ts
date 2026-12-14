import { PHYSICS_MODE_ID, PLUGIN_ID, isSupportedProject } from '../constants';
import {
  CLOTH_PRESETS,
  CURVE_CHAIN_PRESETS,
  COLLISION_PRESETS,
  COLLISION_SHAPE_LABELS,
  RIGID_BODY_PRESETS,
  SOFT_BODY_PRESETS
} from '../presets/physics-presets';
import { physicsStore } from '../state/store';
import { curveChainAdvice } from '../runtime/curve-chain';
import type { CurveChainConfig, CurveChainEndpoint, CurveChainReference, GroupPhysicsComponentType, Vec3 } from '../types/physics';
import { getPhysicsPreviewHook } from '../hooks/preview';
import { defineVueComponent } from './vue-component';
import { runAuthoringTool, weightLabels, editFx } from './authoring-tools';
import { openBakeDialog, applyReferenceShape } from './bake-actions';

const COMPONENT_TABS: Array<{
  key: GroupPhysicsComponentType;
  label: string;
  icon: string;
}> = [
  { key: 'rigid_body', label: '刚体', icon: 'sports_baseball' },
  { key: 'cloth', label: '布料', icon: 'flag' },
  { key: 'soft_body', label: '软体', icon: 'blur_circular' },
  { key: 'curve_chain', label: '曲线链', icon: 'gesture' },
  { key: 'collision', label: '碰撞', icon: 'shield' }
];

const PHYSICS_HINTS = {
  rigidEnabled: '与同组布料、软体互斥',
  clothEnabled: '与同组刚体、软体互斥',
  softEnabled: '与同组刚体、布料互斥',
  collisionEnabled: '为柔体提供跟随骨骼动画的碰撞表面',
  preset: '',
  rigidType: '主动：自由受力运动；被动：固定障碍或仅由动画驱动',
  rigidMass: '质量（kg），越大惯性越大（不改变自由落体加速度）',
  rigidDynamic: '关闭后不受重力与碰撞推动，仍保留碰撞体',
  rigidAnimated: '由骨骼动画驱动姿态并可撞击其他物体',
  rigidShape: '盒体/球体/胶囊按整体近似；复合碰撞体保留各源方块',
  rigidFriction: '接触滑动摩擦系数',
  rigidBounce: '碰撞弹性恢复系数（接触双方取较大值）',
  linearDamping: '移动速度随时间衰减系数',
  angularDamping: '旋转速度随时间衰减系数',
  margin: '碰撞体外扩边距（米，1 米 = 16 单位）',
  deactivation: '静止时自动休眠以稳定堆叠',
  startDeactivated: '模拟开始时先休眠，受外力或撞击后唤醒',
  sleepLinear: '休眠线速度阈值（m/s），低于阈值约 0.5 秒进入休眠',
  sleepAngular: '休眠角速度阈值（rad/s），低于阈值约 0.5 秒进入休眠',
  collections: '刚体碰撞分组（1–8）；至少共享一个编号才会互撞',
  clothPlane: '布料网格所在平面；自动按方块最薄方向选取',
  clothSubdivisions: 'U / V 网格段数（全模型最多 256 个柔体点）',
  clothU: '横向 U 网格段数（全模型最多 256 个柔体点）',
  clothV: '纵向 V 网格段数（全模型最多 256 个柔体点）',
  clothMass: '单个网格点质量（kg）',
  airDamping: '空气阻尼系数（s⁻¹），越大摆动越快停下',
  edgePin: '固定对应边缘带的点（仅作用于顶层归属方块）',
  pinDepth: '边缘钉固带占平面尺寸的比例',
  pinTarget: '边缘钉固跟随的骨骼，默认跟随父级分组',
  clothZone: '绑定此钉固或权重区域',
  clothQuality: '约束迭代候选值（实际取世界与柔体设定中的较大值）',
  tension: '网格边抗拉伸刚度',
  clothBending: '跨段抗弯折刚度（需对应方向细分 ≥ 2）',
  tensionDamping: '抑制拉伸振荡的阻尼',
  objectCollisions: '与碰撞体及刚体碰撞（不影响地面碰撞）',
  clothSelf: '检测同组布料点间穿透',
  selfBudget: '每子步轮询的点对数上限，越大越少漏检但越耗时',
  softZone: '绑定此钉固或权重区域',
  softSubdivisions: '每边段数 n，每块约 (n+1)³ 点（全模型最多 256 点）',
  volume: '抗体积压缩/膨胀强度，0 为关闭',
  softMass: '整组总质量（kg）',
  softFriction: '与地面接触的滑动摩擦',
  goal: '向骨骼动画位置回归（已钉固点优先走钉固）',
  goalStrength: '向骨骼动画回归的基准权重',
  goalStiffness: '向骨骼动画回归的刚度，越大回归越快',
  pull: '边约束抗拉伸强度',
  push: '边约束抗压缩强度',
  softDamping: '边振荡阻尼',
  softBending: '跨段抗弯强度（需细分 > 1）',
  softSelf: '检测同组软体点间穿透',
  collisionShape: '模型方块保留各源方块；其余形状按归属骨骼近似',
  collisionDamping: '柔体接触时的法向减速阻尼',
  collisionFriction: '柔体接触时的切向滑动摩擦',
  thickness: '碰撞表面外扩厚度（米，1 米 = 16 单位）',
  colliderPosition: '碰撞体局部偏移（模型单位，不影响可见模型）',
  colliderRotation: '碰撞体局部旋转（度，不影响可见模型）'
};

const FIELD_WEIGHT_HINTS = {
  all: '所有持续力场的总倍率（不含重力）',
  gravity: '世界重力倍率（0 不受重力）',
  wind: '风力场影响倍率',
  force: '力场影响倍率',
  drag: '阻力场影响倍率',
  turbulence: '湍流场影响倍率',
  vortex: '漩涡场影响倍率'
};

const PANEL_TEMPLATE = /* html */ `
<div class="sp_panel_shell">
 <div class="sp_panel_body">
  <!-- 当前选中分组信息 -->
  <div class="sp_group_header" v-if="selectedSummary">
    <i class="material-icons">folder</i>
    <span class="sp_group_name" :title="selectedSummary.name + '（' + selectedSummary.cubeCount + ' 个方块）'">{{ selectedSummary.name }}</span>
  </div>

  <div class="sp_point_edit" v-if="ui.pointEdit.active">
    <template v-if="ui.pointEdit.mode === 'weights'">
      <div class="sp_point_edit_header">
        <strong>网格点权重</strong>
        <span>已选 {{ ui.pointEdit.selectedKeys.length }} 点</span>
      </div>
      <div class="sp_point_edit_hint" title="左键点选，Shift 多选，Esc 退出">左键点选 · Shift 多选 · Esc 退出</div>
      <div class="sp_bar">
        <label>名称</label>
        <div class="sp_field"><input class="dark_bordered" type="text" v-model="ui.pointEdit.draftName" /></div>
      </div>
      <div class="sp_bar">
        <label>作用参数</label>
        <div class="sp_field">
          <select class="bb_select_native" v-model="ui.pointEdit.draftChannel">
            <option v-for="(label, key) in weightLabels" :key="key" :value="key">{{ label }}</option>
          </select>
        </div>
      </div>
      <template v-if="ui.pointEdit.draftChannel === 'pin'">
        <div class="sp_bar">
          <label>附着方式</label>
          <div class="sp_field">
            <select class="bb_select_native" v-model="ui.pointEdit.draftFollowMode">
              <option value="bone">跟随骨骼动画</option>
              <option value="soft_body">跟随软体变形</option>
            </select>
          </div>
        </div>
        <div class="sp_bar" title="变形附着需要选择另一个已启用软体的分组">
          <label>目标分组</label>
          <div class="sp_field">
            <select class="bb_select_native" v-model="ui.pointEdit.draftTargetGroupUuid">
              <option value="">父级分组</option>
              <option v-for="g in ui.groupsList" :key="g.uuid" :value="g.uuid">{{ g.name }}</option>
            </select>
          </div>
        </div>
      </template>
      <div class="sp_bar" title="所选网格点受此规则影响的权重，范围 0–1">
        <label>影响权重</label>
        <div class="sp_field"><input class="dark_bordered" type="number" min="0" max="1" step="0.05" v-model.number="ui.pointEdit.draftWeight" /></div>
      </div>
      <div class="sp_bar" v-if="ui.pointEdit.draftChannel !== 'pin'" title="局部参数倍率；质量倍率须大于 0">
        <label>参数倍率</label>
        <div class="sp_field"><input title="局部参数倍率；质量倍率须大于 0" class="dark_bordered" type="number" min="0" max="100" step="0.1" v-model.number="ui.pointEdit.draftMultiplier" /></div>
      </div>
      <div class="sp_action_row">
        <button @click="clearPointSelection">清空选点</button>
        <button @click="stopPointEdit">取消</button>
        <button @click="savePointWeights">保存权重</button>
      </div>
    </template>
    <template v-else>
      <div class="sp_point_edit_header"><strong>连接网格点</strong></div>
      <div class="sp_point_edit_hint" title="依次点击两点连线，点击已有连线可选中删除，Esc 退出">
        <template v-if="ui.pointEdit.seamStartKey">起点 {{ ui.pointEdit.seamStartKey }} · 点击终点</template>
        <template v-else>依次点击两点连线 · Esc 退出</template>
      </div>
      <div class="sp_bar" title="模型单位；-1 保留原距，0 缝合到一起">
        <label>目标长度</label>
        <div class="sp_field"><input title="模型单位；-1 保留原距，0 缝合到一起" class="dark_bordered" type="number" min="-1" step="0.1" v-model.number="ui.pointEdit.draftSeamLength" /></div>
      </div>
      <div class="sp_bar" title="越大越抵抗连接长度变化">
        <label>连接刚度</label>
        <div class="sp_field"><input title="越大越抵抗连接长度变化" class="dark_bordered" type="number" min="0" max="10000" step="1" v-model.number="ui.pointEdit.draftSeamStiffness" /></div>
      </div>
      <div class="sp_bar" title="越大越快抑制连接振荡">
        <label>连接阻尼</label>
        <div class="sp_field"><input title="越大越快抑制连接振荡" class="dark_bordered" type="number" min="0" max="10000" step="0.1" v-model.number="ui.pointEdit.draftSeamDamping" /></div>
      </div>
      <div class="sp_action_row">
        <button v-if="ui.pointEdit.selectedSeamIndex !== null" @click="removeSelectedSeam">删除连线</button>
        <button v-if="ui.pointEdit.seamStartKey" @click="cancelSeamStart">取消起点</button>
        <button @click="stopPointEdit">完成</button>
      </div>
    </template>
  </div>

  <div class="sp_empty_note" v-if="!selectedGroupConfig">
    请在大纲中选择分组
  </div>

  <template v-else>
    <div class="sp_inherited_bar" v-if="inheritedOwner">
      <span>已随「<strong>{{ inheritedOwner.ownerName }}</strong>」启用{{ inheritedOwner.componentLabel }}</span>
      <button @click="selectOwnerGroup(inheritedOwner.ownerUuid)">选中父组</button>
    </div>

    <!-- 小蓝点表示已启用；刚体、布料、软体互斥，碰撞可独立启用 -->
    <div class="sp_component_strip">
      <div
        v-for="tab in componentTabs"
        :key="tab.key"
        class="sp_component_btn"
        :class="{ selected: ui.activeObjectSection === tab.key }"
        @click="ui.activeObjectSection = tab.key"
      >
        <span class="sp_dot" v-if="isEnabled(tab.key)" title="已启用"></span>
        <i class="material-icons">{{ tab.icon }}</i>
        <span>{{ tab.label }}</span>
      </div>
    </div>

    <template v-if="ui.activeObjectSection === 'curve_chain'">
      <div class="sp_bar">
        <label>启用曲线链</label>
        <div class="sp_field sp_curve_enable">
          <input type="checkbox" :checked="curveChain.enabled" @change="enableCurve($event.target.checked)" />
          <select v-if="curveChain.enabled" class="bb_select_native" :value="curvePreset" @change="applyCurvePreset($event.target.value)">
            <option value="" disabled>预设</option>
            <option v-for="p in curvePresets" :key="p.id" :value="p.id" :title="p.description">{{ p.label }}</option>
          </select>
        </div>
      </div>
      <template v-if="curveChain.enabled">
        <div v-if="curveWarning" class="sp_warn_bar" :title="curveWarning"><i class="material-icons">warning</i><span>{{ curveWarning }}</span></div>
        <div class="sp_bar">
          <label>目标骨骼段</label>
          <div class="sp_field sp_curve_segments">
            <span>{{ curveChain.mode === 'chain' ? '父子链' : '同级段' }} · {{ curveChain.segmentGroupUuids.length }} 段</span>
            <small v-if="curveChain.segmentGroupUuids.length < 4 || curveChain.segmentGroupUuids.length > 64">需 4–64 段</small>
            <button @click="extractCurve">自动提取</button>
          </div>
        </div>
        <div class="sp_action_row">
          <button v-for="side in curveSides" :key="side.key" :class="{selected: ui.selectedCurveEndpoint === side.key}"
            @click="selectCurveEndpoint(side.key)">编辑{{ side.label }}</button>
        </div>
        <template v-for="side in curveSides">
          <div class="sp_bar" :key="side.key + 'parent'">
            <label>{{ side.label }}父骨骼</label><div class="sp_field">
              <select class="bb_select_native" :value="curveChain[side.key + 'Endpoint'].parentGroupUuid"
                @change="editCurveEndpoint(side.key, {parentGroupUuid: $event.target.value})">
                <option value="">选择骨骼</option>
                <option v-for="g in curveParents(side.key)" :key="g.uuid" :value="g.uuid">{{ g.name }}</option>
              </select>
            </div>
          </div>
          <div class="sp_bar" :key="side.key + 'length'" title="端部沿切线保持刚直的长度（模型单位），自适应时随整条曲线链伸缩">
            <label>{{ side.label }}固定长</label><div class="sp_field">
              <input class="dark_bordered" type="number" min="0" step="0.1" :value="curveChain[side.key + 'Endpoint'].fixedLength"
                @change="editCurveEndpoint(side.key, {fixedLength: Number($event.target.value)})" />
            </div>
          </div>
        </template>
        <div class="sp_section">
          <div class="sp_section_head" @click="fold.curveTransform = !fold.curveTransform">
            <i class="material-icons">{{ fold.curveTransform ? 'expand_more' : 'chevron_right' }}</i><span>接口变换</span>
          </div>
          <template v-if="fold.curveTransform">
            <template v-for="side in curveSides">
              <div class="sp_bar" v-for="field in curveTransforms" :key="side.key + field.key">
                <label>{{ side.label }}{{ field.label }}</label><div class="sp_field sp_vec3">
                  <div class="sp_vec3_item" v-for="(axis, i) in ['x','y','z']" :key="axis">
                    <span class="sp_vec3_axis" :class="axis">{{ axis.toUpperCase() }}</span>
                    <input type="number" :step="field.key === 'rotation' ? 5 : 0.1" :value="curveChain[side.key + 'Endpoint'][field.key][i]"
                      @change="editCurveVector(side.key, field.key, i, Number($event.target.value))" />
                  </div>
                </div>
              </div>
            </template>
            <div class="sp_bar"><label>校准模式</label><div class="sp_field">
              <select class="bb_select_native" :value="curveChain.calibrationMode" @change="editCurve({calibrationMode: $event.target.value})">
                <option value="joint">联合校准</option><option value="explicit">手动指定</option>
              </select>
            </div></div>
          </template>
        </div>
        <div class="sp_action_row">
          <button :disabled="curveChain.references.length >= 2" title="最多录制 2 个参考姿态" @click="recordCurve">录制参考姿态</button>
        </div>
        <div class="sp_curve_reference" v-for="ref in curveChain.references" :key="ref.id">
          <span class="sp_curve_reference_name" :title="ref.name">{{ ref.name }}</span><small>{{ ref.recordedTime.toFixed(2) }}s</small>
          <small v-if="curveError(ref)" class="sp_curve_error" :title="curveError(ref)">{{ curveError(ref) }}</small>
          <button class="sp_inline_btn" title="重命名参考姿态" @click="renameCurve(ref)"><i class="material-icons">edit</i></button>
          <button class="sp_inline_btn" title="删除参考姿态" @click="deleteCurve(ref.id)"><i class="material-icons">delete</i></button>
        </div>
        <div class="sp_bar" title="自适应时，整条曲线链随两端距离伸缩，各段仍按参考姿态解算">
          <label>长度模式</label><div class="sp_field">
            <select class="bb_select_native" :value="curveChain.lengthMode" @change="editCurve({lengthMode: $event.target.value})">
              <option value="fixed">固定</option><option value="adaptive">自适应</option>
            </select>
          </div>
        </div>
        <div class="sp_bar" v-if="curveChain.lengthMode === 'adaptive' && curveChain.references.length === 2"
          title="从 0 到展开距离，对应两端由近到远的两个参考姿态。单位为模型单位，0 为自动">
          <label>展开距离</label><div class="sp_field">
            <input class="dark_bordered" type="number" min="0" max="1000000" step="1" :value="curveChain.extensionDistance"
              @change="editCurve({extensionDistance: Number($event.target.value)})" />
          </div>
        </div>
        <div class="sp_bar" title="越高越贴近参考曲线造型，越低越顺应端点拉直">
          <label>形状保持</label><div class="sp_field sp_range_row">
            <input type="range" min="0" max="1" step="0.01" :value="curveChain.shapeRetention" @change="editCurve({shapeRetention: Number($event.target.value)})" />
            <input class="dark_bordered" type="number" min="0" max="1" step="0.01" :value="curveChain.shapeRetention" @change="editCurve({shapeRetention: Number($event.target.value)})" />
          </div>
        </div>
        <div class="sp_bar" v-for="field in curveNumbers" :key="field.key" :title="field.hint">
          <label>{{ field.label }}</label><div class="sp_field">
            <input class="dark_bordered" type="number" :min="field.min" :max="field.max" :step="field.step"
              :value="curveChain[field.key]" @change="editCurveNumber(field.key, Number($event.target.value))" />
          </div>
        </div>
        <div class="sp_bar"><label>解算品质</label><div class="sp_field">
          <select class="bb_select_native" :value="curveChain.quality" @change="editCurve({quality: $event.target.value})">
            <option value="low">低</option><option value="medium">中</option><option value="high">高</option>
          </select>
        </div></div>
        <div class="sp_bar" title="同名驱动组内的多条曲线链共享参考姿态插值权重"><label>驱动组</label><div class="sp_field">
          <input class="dark_bordered" type="text" placeholder="留空则独立计算" :value="curveChain.driveGroup" @change="editCurve({driveGroup: $event.target.value})" />
        </div></div>
      </template>
    </template>

    <!-- ==================== 1. 刚体 ==================== -->
    <template v-if="ui.activeObjectSection === 'rigid_body'">
      <div :title="hints.rigidEnabled" class="sp_bar">
        <label :title="hints.rigidEnabled">启用刚体</label>
        <div class="sp_field">
          <input :title="hints.rigidEnabled"
            type="checkbox"
            :checked="selectedGroupConfig.rigidBody.enabled"
            @change="toggleComponent('rigid_body')"
          />
        </div>
      </div>

      <template v-if="selectedGroupConfig.rigidBody.enabled">
        <div :title="hints.preset" class="sp_bar">
          <label :title="hints.preset">预设</label>
          <div class="sp_field">
            <select :title="hints.preset"
              class="bb_select_native"
              :value="selectedGroupConfig.rigidBody.preset"
              @change="applyPreset('rigid_body', $event.target.value)"
            >
              <option v-for="p in rigidBodyPresets" :key="p.id" :value="p.id" :title="p.description">{{ p.label }}</option>
            </select>
          </div>
        </div>

        <div :title="hints.rigidType" class="sp_bar">
          <label :title="hints.rigidType">类型</label>
          <div class="sp_field">
            <select :title="hints.rigidType" class="bb_select_native" v-model="selectedGroupConfig.rigidBody.type" @change="onParamChange">
              <option value="active">主动</option>
              <option value="passive">被动</option>
            </select>
          </div>
        </div>

        <div :title="hints.rigidMass" class="sp_bar">
          <label :title="hints.rigidMass">质量</label>
          <div class="sp_field">
            <input :title="hints.rigidMass" class="dark_bordered" type="number" step="0.1" min="0.01" v-model.number="selectedGroupConfig.rigidBody.mass" @change="onParamChange" />
          </div>
        </div>

        <div :title="hints.rigidDynamic" class="sp_bar">
          <label :title="hints.rigidDynamic">动态</label>
          <div class="sp_field">
            <input :title="hints.rigidDynamic" type="checkbox" v-model="selectedGroupConfig.rigidBody.dynamic" @change="onParamChange" />
          </div>
        </div>

        <div :title="hints.rigidAnimated" class="sp_bar">
          <label :title="hints.rigidAnimated">动画</label>
          <div class="sp_field">
            <input :title="hints.rigidAnimated" type="checkbox" v-model="selectedGroupConfig.rigidBody.animated" @change="onParamChange" />
          </div>
        </div>

        <div :title="hints.rigidShape" class="sp_bar">
          <label :title="hints.rigidShape">碰撞形状</label>
          <div class="sp_field">
            <select :title="hints.rigidShape" class="bb_select_native" v-model="selectedGroupConfig.rigidBody.collisionShape" @change="onParamChange">
              <option v-for="(label, val) in collisionShapeLabels" :key="val" :value="val">{{ label }}</option>
            </select>
          </div>
        </div>

        <div :title="hints.rigidFriction" class="sp_bar">
          <label :title="hints.rigidFriction">摩擦力</label>
          <div class="sp_field sp_range_row">
            <input :title="hints.rigidFriction" type="range" min="0" max="1" step="0.01" v-model.number="selectedGroupConfig.rigidBody.friction" @input="onParamChange" />
            <input :title="hints.rigidFriction" class="dark_bordered" type="number" step="0.01" min="0" max="1" v-model.number="selectedGroupConfig.rigidBody.friction" @change="onParamChange" />
          </div>
        </div>

        <div :title="hints.rigidBounce" class="sp_bar">
          <label :title="hints.rigidBounce">反弹</label>
          <div class="sp_field sp_range_row">
            <input :title="hints.rigidBounce" type="range" min="0" max="1" step="0.01" v-model.number="selectedGroupConfig.rigidBody.bounciness" @input="onParamChange" />
            <input :title="hints.rigidBounce" class="dark_bordered" type="number" step="0.01" min="0" max="1" v-model.number="selectedGroupConfig.rigidBody.bounciness" @change="onParamChange" />
          </div>
        </div>

        <div class="sp_section">
          <div class="sp_section_head" @click="fold.rigidAdv = !fold.rigidAdv">
            <i class="material-icons">{{ fold.rigidAdv ? 'expand_more' : 'chevron_right' }}</i>
            <span>高级选项</span>
          </div>
          <template v-if="fold.rigidAdv">
            <div :title="hints.linearDamping" class="sp_bar">
              <label :title="hints.linearDamping">平动阻尼</label>
              <div class="sp_field">
                <input :title="hints.linearDamping" class="dark_bordered" type="number" step="0.01" min="0" max="1" v-model.number="selectedGroupConfig.rigidBody.dampingTranslation" @change="onParamChange" />
              </div>
            </div>
            <div :title="hints.angularDamping" class="sp_bar">
              <label :title="hints.angularDamping">转动阻尼</label>
              <div class="sp_field">
                <input :title="hints.angularDamping" class="dark_bordered" type="number" step="0.01" min="0" max="1" v-model.number="selectedGroupConfig.rigidBody.dampingRotation" @change="onParamChange" />
              </div>
            </div>
            <div :title="hints.margin" class="sp_bar">
              <label :title="hints.margin">碰撞边距</label>
              <div class="sp_field">
                <input :title="hints.margin" type="checkbox" v-model="selectedGroupConfig.rigidBody.useMargin" @change="onParamChange" />
                <input :title="hints.margin" class="dark_bordered" type="number" step="0.005" min="0" v-if="selectedGroupConfig.rigidBody.useMargin" v-model.number="selectedGroupConfig.rigidBody.collisionMargin" @change="onParamChange" />
              </div>
            </div>
            <div :title="hints.deactivation" class="sp_bar">
              <label :title="hints.deactivation">停用</label>
              <div class="sp_field">
                <input :title="hints.deactivation" type="checkbox" v-model="selectedGroupConfig.rigidBody.useDeactivation" @change="onParamChange" />
              </div>
            </div>
            <div :title="hints.startDeactivated" class="sp_bar">
              <label :title="hints.startDeactivated">初始停用</label>
              <div class="sp_field"><input :title="hints.startDeactivated" type="checkbox" v-model="selectedGroupConfig.rigidBody.startDeactivated" @change="onParamChange" /></div>
            </div>
            <div :title="hints.sleepLinear" class="sp_bar" v-if="selectedGroupConfig.rigidBody.useDeactivation">
              <label :title="hints.sleepLinear">线速度阈值</label>
              <div class="sp_field"><input :title="hints.sleepLinear" class="dark_bordered" type="number" min="0" step="0.01" v-model.number="selectedGroupConfig.rigidBody.deactivateLinearVelocity" @change="onParamChange" /></div>
            </div>
            <div :title="hints.sleepAngular" class="sp_bar" v-if="selectedGroupConfig.rigidBody.useDeactivation">
              <label :title="hints.sleepAngular">角速度阈值</label>
              <div class="sp_field"><input :title="hints.sleepAngular" class="dark_bordered" type="number" min="0" step="0.01" v-model.number="selectedGroupConfig.rigidBody.deactivateAngularVelocity" @change="onParamChange" /></div>
            </div>
            <div :title="hints.collections" class="sp_bar">
              <label :title="hints.collections">碰撞集合</label>
              <div class="sp_field sp_coll_row">
                <div
                  v-for="bit in 8"
                  :key="bit"
                  class="sp_coll_cell"
                  :title="'集合 ' + bit + '：' + hints.collections"
                  :class="{ active: selectedGroupConfig.rigidBody.collisionCollections.includes(bit) }"
                  @click="toggleCollisionCollection(bit)"
                >
                  {{ bit }}
                </div>
              </div>
            </div>
          </template>
        </div>
      </template>
    </template>

    <!-- ==================== 2. 布料（参数生成型） ==================== -->
    <template v-else-if="ui.activeObjectSection === 'cloth'">
      <div :title="hints.clothEnabled" class="sp_bar">
        <label :title="hints.clothEnabled">启用布料</label>
        <div class="sp_field">
          <input :title="hints.clothEnabled"
            type="checkbox"
            :checked="selectedGroupConfig.cloth.enabled"
            @change="toggleComponent('cloth')"
          />
        </div>
      </div>

      <template v-if="selectedGroupConfig.cloth.enabled">
        <div v-if="clothWarning" class="sp_warn_bar" :title="clothWarning"><i class="material-icons">warning</i><span>{{ clothWarning }}</span></div>
        <div :title="hints.preset" class="sp_bar">
          <label :title="hints.preset">预设</label>
          <div class="sp_field">
            <select :title="hints.preset"
              class="bb_select_native"
              :value="selectedGroupConfig.cloth.preset"
              @change="applyPreset('cloth', $event.target.value)"
            >
              <option v-for="p in clothPresets" :key="p.id" :value="p.id" :title="p.description">{{ p.label }}</option>
            </select>
          </div>
        </div>

        <div :title="hints.clothPlane" class="sp_bar">
          <label :title="hints.clothPlane">平面方向</label>
          <div class="sp_field">
            <select :title="hints.clothPlane" class="bb_select_native" v-model="selectedGroupConfig.cloth.planeAxis" @change="onParamChange">
              <option value="auto">自动</option>
              <option value="xy">XY 平面</option>
              <option value="yz">YZ 平面</option>
              <option value="xz">XZ 平面</option>
            </select>
          </div>
        </div>

        <div :title="hints.clothSubdivisions" class="sp_bar">
          <label :title="hints.clothSubdivisions">细分段数</label>
          <div class="sp_field">
            <input :title="hints.clothU" class="dark_bordered" type="number" step="1" min="1" max="64" v-model.number="selectedGroupConfig.cloth.subdivisionsU" @change="onParamChange" />
            <input :title="hints.clothV" class="dark_bordered" type="number" step="1" min="1" max="64" v-model.number="selectedGroupConfig.cloth.subdivisionsV" @change="onParamChange" />
          </div>
        </div>

        <div class="sp_bar" title="连接同组布片相接或小幅重叠的边界。关闭后只保留手动连接。">
          <label>自动缝合</label>
          <div class="sp_field"><input type="checkbox" v-model="selectedGroupConfig.cloth.autoStitch" @change="onParamChange" /></div>
        </div>
        <div :title="hints.clothMass" class="sp_bar">
          <label :title="hints.clothMass">顶点质量</label>
          <div class="sp_field">
            <input :title="hints.clothMass" class="dark_bordered" type="number" step="0.05" min="0.01" v-model.number="selectedGroupConfig.cloth.vertexMass" @change="onParamChange" />
          </div>
        </div>

        <div :title="hints.airDamping" class="sp_bar">
          <label :title="hints.airDamping">空气粘度</label>
          <div class="sp_field">
            <input :title="hints.airDamping" class="dark_bordered" type="number" step="0.1" min="0" v-model.number="selectedGroupConfig.cloth.airDamping" @change="onParamChange" />
          </div>
        </div>

        <!-- 钉固设置 -->
        <div class="sp_section">
          <div class="sp_section_head" @click="fold.clothPin = !fold.clothPin">
            <i class="material-icons">{{ fold.clothPin ? 'expand_more' : 'chevron_right' }}</i>
            <span>形状与钉固</span>
          </div>
          <template v-if="fold.clothPin">
            <div class="sp_pin_grid">
              <div
                class="sp_pin_toggle"
                :title="'顶两角：' + hints.edgePin"
                :class="{ active: selectedGroupConfig.cloth.edgePins.topCorners }"
                @click="selectedGroupConfig.cloth.edgePins.topCorners = !selectedGroupConfig.cloth.edgePins.topCorners; onParamChange()"
              >顶两角</div>
              <div
                class="sp_pin_toggle"
                :title="'上边：' + hints.edgePin"
                :class="{ active: selectedGroupConfig.cloth.edgePins.top }"
                @click="selectedGroupConfig.cloth.edgePins.top = !selectedGroupConfig.cloth.edgePins.top; onParamChange()"
              >上边</div>
              <div></div>

              <div
                class="sp_pin_toggle"
                :title="'左边：' + hints.edgePin"
                :class="{ active: selectedGroupConfig.cloth.edgePins.left }"
                @click="selectedGroupConfig.cloth.edgePins.left = !selectedGroupConfig.cloth.edgePins.left; onParamChange()"
              >左边</div>
              <div></div>
              <div
                class="sp_pin_toggle"
                :title="'右边：' + hints.edgePin"
                :class="{ active: selectedGroupConfig.cloth.edgePins.right }"
                @click="selectedGroupConfig.cloth.edgePins.right = !selectedGroupConfig.cloth.edgePins.right; onParamChange()"
              >右边</div>

              <div></div>
              <div
                class="sp_pin_toggle"
                :title="'下边：' + hints.edgePin"
                :class="{ active: selectedGroupConfig.cloth.edgePins.bottom }"
                @click="selectedGroupConfig.cloth.edgePins.bottom = !selectedGroupConfig.cloth.edgePins.bottom; onParamChange()"
              >下边</div>
              <div></div>
            </div>

            <div :title="hints.pinDepth" class="sp_bar" v-if="hasClothEdgePins">
              <label :title="hints.pinDepth">钉固深度</label>
              <div class="sp_field sp_range_row">
                <input :title="hints.pinDepth" type="range" min="0.02" max="0.5" step="0.01" v-model.number="selectedGroupConfig.cloth.edgePins.depthRatio" @input="onParamChange" />
                <input :title="hints.pinDepth" class="dark_bordered" type="number" min="0.02" max="0.5" step="0.01" v-model.number="selectedGroupConfig.cloth.edgePins.depthRatio" @change="onParamChange" />
              </div>
            </div>

            <div :title="hints.pinTarget" class="sp_bar" v-if="hasClothEdgePins">
              <label :title="hints.pinTarget">钉固目标</label>
              <div class="sp_field">
                <select :title="hints.pinTarget" class="bb_select_native" v-model="selectedGroupConfig.cloth.edgePins.targetGroupUuid" @change="onParamChange">
                  <option value="">父级分组</option>
                  <option v-for="g in ui.groupsList" :key="g.uuid" :value="g.uuid">{{ g.name }}</option>
                </select>
              </div>
            </div>

            <div :title="hints.clothZone" class="sp_bar" v-if="pinZoneObjects.length > 0">
              <label :title="hints.clothZone">钉固区域</label>
              <div class="sp_field" style="flex-wrap: wrap;">
                <label :title="hints.clothZone"
                  v-for="pz in pinZoneObjects"
                  :key="pz.id"
                  style="width:auto;display:inline-flex;align-items:center;gap:2px;cursor:pointer;margin-right:8px;"
                >
                  <input :title="hints.clothZone"
                    type="checkbox"
                    :checked="selectedGroupConfig.cloth.pinZoneIds.includes(pz.id)"
                    @change="toggleClothPinZone(pz.id)"
                  />
                  <span>{{ pz.name }}</span>
                </label>
              </div>
            </div>
            <div class="sp_action_row">
              <button title="在视口选择网格点并编辑局部固定或参数权重" @click="runTool('weights')">网格点权重</button>
              <button title="在视口依次点击两点创建连接" @click="runTool('seams')">连接网格点</button>
            </div>
          </template>
        </div>

        <!-- 刚度、阻尼、碰撞高级选项 -->
        <div class="sp_section">
          <div class="sp_section_head" @click="fold.clothAdv = !fold.clothAdv">
            <i class="material-icons">{{ fold.clothAdv ? 'expand_more' : 'chevron_right' }}</i>
            <span>高级选项</span>
          </div>
          <template v-if="fold.clothAdv">
            <div :title="hints.clothQuality" class="sp_bar">
              <label :title="hints.clothQuality">品质步数</label>
              <div class="sp_field">
                <input :title="hints.clothQuality" class="dark_bordered" type="number" min="1" max="12" step="1" v-model.number="selectedGroupConfig.cloth.qualitySteps" @change="onParamChange" />
              </div>
            </div>
            <div :title="hints.tension" class="sp_bar">
              <label :title="hints.tension">拉伸刚度</label>
              <div class="sp_field">
                <input :title="hints.tension" class="dark_bordered" type="number" step="1" min="0" v-model.number="selectedGroupConfig.cloth.stiffness.tension" @change="onParamChange" />
              </div>
            </div>
            <div :title="hints.clothBending" class="sp_bar" v-if="selectedGroupConfig.cloth.subdivisionsU > 1 || selectedGroupConfig.cloth.subdivisionsV > 1">
              <label :title="hints.clothBending">弯曲刚度</label>
              <div class="sp_field">
                <input :title="hints.clothBending" class="dark_bordered" type="number" step="0.1" min="0" v-model.number="selectedGroupConfig.cloth.stiffness.bending" @change="onParamChange" />
              </div>
            </div>
            <div :title="hints.tensionDamping" class="sp_bar">
              <label :title="hints.tensionDamping">拉伸阻尼</label>
              <div class="sp_field">
                <input :title="hints.tensionDamping" class="dark_bordered" type="number" step="0.5" min="0" v-model.number="selectedGroupConfig.cloth.damping.tension" @change="onParamChange" />
              </div>
            </div>
            <div :title="hints.objectCollisions" class="sp_bar">
              <label :title="hints.objectCollisions">对象碰撞</label>
              <div class="sp_field">
                <input :title="hints.objectCollisions" type="checkbox" v-model="selectedGroupConfig.cloth.collisions.objectCollisions" @change="onParamChange" />
              </div>
            </div>
            <div :title="hints.clothSelf" class="sp_bar">
              <label :title="hints.clothSelf">自碰撞</label>
              <div class="sp_field">
                <input :title="hints.clothSelf" type="checkbox" v-model="selectedGroupConfig.cloth.collisions.selfCollisions" @change="onParamChange" />
                <input :title="hints.selfBudget" v-if="selectedGroupConfig.cloth.collisions.selfCollisions" class="dark_bordered" type="number" min="1" max="2048" step="1" v-model.number="selectedGroupConfig.cloth.collisions.selfBudget" @change="onParamChange" />
              </div>
            </div>
          </template>
        </div>
      </template>
    </template>

    <!-- ==================== 3. 软体 ==================== -->
    <template v-else-if="ui.activeObjectSection === 'soft_body'">
      <div :title="hints.softEnabled" class="sp_bar">
        <label :title="hints.softEnabled">启用软体</label>
        <div class="sp_field">
          <input :title="hints.softEnabled"
            type="checkbox"
            :checked="selectedGroupConfig.softBody.enabled"
            @change="toggleComponent('soft_body')"
          />
        </div>
      </div>

      <template v-if="selectedGroupConfig.softBody.enabled">
        <div class="sp_section">
          <div class="sp_section_head" @click="fold.softBind = !fold.softBind">
            <i class="material-icons">{{ fold.softBind ? 'expand_more' : 'chevron_right' }}</i>
            <span>附着与权重</span>
          </div>
          <template v-if="fold.softBind">
            <div :title="hints.softZone" class="sp_bar" v-for="zone in pinZoneObjects" :key="zone.id">
              <label :title="hints.softZone">{{ zone.name }}</label>
              <div class="sp_field">
                <input :title="hints.softZone" type="checkbox" :checked="selectedGroupConfig.softBody.pinZoneIds.includes(zone.id)" @change="toggleSoftPinZone(zone.id)" />
              </div>
            </div>
            <div class="sp_action_row">
              <button title="将当前软体上沿网格点固定到父骨骼" @click="runTool('top_pins')">固定上沿</button>
              <button title="在视口选择网格点并编辑局部固定或参数权重" @click="runTool('weights')">网格点权重</button>
              <button title="在视口依次点击两点创建连接" @click="runTool('seams')">连接网格点</button>
            </div>
          </template>
        </div>
        <div :title="hints.softSubdivisions" class="sp_bar">
          <label :title="hints.softSubdivisions">细分段数</label>
          <div class="sp_field">
            <input :title="hints.softSubdivisions" class="dark_bordered" type="number" min="1" max="4" step="1" v-model.number="selectedGroupConfig.softBody.subdivisions" @change="onParamChange" />
          </div>
        </div>
        <div :title="hints.volume" class="sp_bar">
          <label :title="hints.volume">体积保持</label>
          <div class="sp_field">
            <input :title="hints.volume" class="dark_bordered" type="number" min="0" max="1" step="0.05" v-model.number="selectedGroupConfig.softBody.volumeStiffness" @change="onParamChange" />
          </div>
        </div>
        <div :title="hints.preset" class="sp_bar">
          <label :title="hints.preset">预设</label>
          <div class="sp_field">
            <select :title="hints.preset"
              class="bb_select_native"
              :value="selectedGroupConfig.softBody.preset"
              @change="applyPreset('soft_body', $event.target.value)"
            >
              <option v-for="p in softBodyPresets" :key="p.id" :value="p.id" :title="p.description">{{ p.label }}</option>
            </select>
          </div>
        </div>
        <div :title="hints.softMass" class="sp_bar">
          <label :title="hints.softMass">质量</label>
          <div class="sp_field">
            <input :title="hints.softMass" class="dark_bordered" type="number" step="0.1" min="0.01" v-model.number="selectedGroupConfig.softBody.mass" @change="onParamChange" />
          </div>
        </div>
        <div :title="hints.softFriction" class="sp_bar">
          <label :title="hints.softFriction">摩擦力</label>
          <div class="sp_field">
            <input :title="hints.softFriction" class="dark_bordered" type="number" step="0.05" min="0" max="50" v-model.number="selectedGroupConfig.softBody.friction" @change="onParamChange" />
          </div>
        </div>
        <div :title="hints.goal" class="sp_bar">
          <label :title="hints.goal">目标</label>
          <div class="sp_field">
            <input :title="hints.goal" type="checkbox" v-model="selectedGroupConfig.softBody.useGoal" @change="onParamChange" />
          </div>
        </div>
        <div class="sp_subblock" v-if="selectedGroupConfig.softBody.useGoal">
          <div :title="hints.goalStrength" class="sp_bar">
            <label :title="hints.goalStrength">默认强度</label>
            <div class="sp_field sp_range_row">
              <input :title="hints.goalStrength" type="range" min="0" max="1" step="0.01" v-model.number="selectedGroupConfig.softBody.goalStrengthDefault" @input="onParamChange" />
              <input :title="hints.goalStrength" class="dark_bordered" type="number" min="0" max="1" step="0.01" v-model.number="selectedGroupConfig.softBody.goalStrengthDefault" @change="onParamChange" />
            </div>
          </div>
          <div :title="hints.goalStiffness" class="sp_bar">
            <label :title="hints.goalStiffness">刚度</label>
            <div class="sp_field">
              <input :title="hints.goalStiffness" class="dark_bordered" type="number" step="0.05" min="0" max="1" v-model.number="selectedGroupConfig.softBody.goalStiffness" @change="onParamChange" />
            </div>
          </div>
        </div>

        <div class="sp_section">
          <div class="sp_section_head" @click="fold.softAdv = !fold.softAdv">
            <i class="material-icons">{{ fold.softAdv ? 'expand_more' : 'chevron_right' }}</i>
            <span>高级选项</span>
          </div>
          <template v-if="fold.softAdv">
            <div :title="hints.pull" class="sp_bar">
              <label :title="hints.pull">拉</label>
              <div class="sp_field">
                <input :title="hints.pull" class="dark_bordered" type="number" step="0.05" min="0" max="1" v-model.number="selectedGroupConfig.softBody.pull" @change="onParamChange" />
              </div>
            </div>
            <div :title="hints.push" class="sp_bar">
              <label :title="hints.push">推</label>
              <div class="sp_field">
                <input :title="hints.push" class="dark_bordered" type="number" step="0.05" min="0" max="1" v-model.number="selectedGroupConfig.softBody.push" @change="onParamChange" />
              </div>
            </div>
            <div :title="hints.softDamping" class="sp_bar">
              <label :title="hints.softDamping">阻尼</label>
              <div class="sp_field">
                <input :title="hints.softDamping" class="dark_bordered" type="number" step="0.05" min="0" max="1" v-model.number="selectedGroupConfig.softBody.damp" @change="onParamChange" />
              </div>
            </div>
            <div :title="hints.softBending" class="sp_bar" v-if="selectedGroupConfig.softBody.useEdges && selectedGroupConfig.softBody.subdivisions > 1">
              <label :title="hints.softBending">弯曲</label>
              <div class="sp_field">
                <input :title="hints.softBending" class="dark_bordered" type="number" step="0.05" min="0" max="1" v-model.number="selectedGroupConfig.softBody.bending" @change="onParamChange" />
              </div>
            </div>
            <div :title="hints.softSelf" class="sp_bar">
              <label :title="hints.softSelf">自碰撞</label>
              <div class="sp_field">
                <input :title="hints.softSelf" type="checkbox" v-model="selectedGroupConfig.softBody.useSelfCollision" @change="onParamChange" />
                <input :title="hints.selfBudget" v-if="selectedGroupConfig.softBody.useSelfCollision" class="dark_bordered" type="number" min="1" max="2048" step="1" v-model.number="selectedGroupConfig.softBody.selfCollisionBudget" @change="onParamChange" />
              </div>
            </div>
          </template>
        </div>
      </template>
    </template>

    <!-- ==================== 4. 碰撞 ==================== -->
    <template v-else>
      <div :title="hints.collisionEnabled" class="sp_bar">
        <label :title="hints.collisionEnabled">启用碰撞</label>
        <div class="sp_field">
          <input :title="hints.collisionEnabled"
            type="checkbox"
            :checked="selectedGroupConfig.collision.enabled"
            @change="toggleComponent('collision')"
          />
        </div>
      </div>

      <template v-if="selectedGroupConfig.collision.enabled">
        <div :title="hints.preset" class="sp_bar">
          <label :title="hints.preset">预设</label>
          <div class="sp_field">
            <select :title="hints.preset"
              class="bb_select_native"
              :value="selectedGroupConfig.collision.preset"
              @change="applyPreset('collision', $event.target.value)"
            >
              <option v-for="p in collisionPresets" :key="p.id" :value="p.id" :title="p.description">{{ p.label }}</option>
            </select>
          </div>
        </div>
        <div :title="hints.collisionShape" class="sp_bar">
          <label :title="hints.collisionShape">碰撞形状</label>
          <div class="sp_field">
            <select :title="hints.collisionShape" class="bb_select_native" v-model="selectedGroupConfig.collision.shape" @change="onParamChange">
              <option value="auto_cubes">模型方块</option>
              <option value="box">盒体</option>
              <option value="sphere">球体</option>
              <option value="capsule">胶囊</option>
            </select>
          </div>
        </div>
        <div :title="hints.collisionDamping" class="sp_bar">
          <label :title="hints.collisionDamping">阻尼</label>
          <div class="sp_field sp_range_row">
            <input :title="hints.collisionDamping" type="range" min="0" max="1" step="0.01" v-model.number="selectedGroupConfig.collision.damping" @input="onParamChange" />
            <input :title="hints.collisionDamping" class="dark_bordered" type="number" min="0" max="1" step="0.01" v-model.number="selectedGroupConfig.collision.damping" @change="onParamChange" />
          </div>
        </div>
        <div :title="hints.collisionFriction" class="sp_bar">
          <label :title="hints.collisionFriction">摩擦力</label>
          <div class="sp_field">
            <input :title="hints.collisionFriction" class="dark_bordered" type="number" step="0.5" min="0" max="80" v-model.number="selectedGroupConfig.collision.friction" @change="onParamChange" />
          </div>
        </div>
        <div :title="hints.thickness" class="sp_bar">
          <label :title="hints.thickness">外厚度</label>
          <div class="sp_field">
            <input :title="hints.thickness" class="dark_bordered" type="number" step="0.005" min="0.001" v-model.number="selectedGroupConfig.collision.thicknessOuter" @change="onParamChange" />
          </div>
        </div>
      </template>
    </template>
    <div class="sp_section" v-if="selectedCollider">
      <div class="sp_section_head" @click="fold.colliderTransform = !fold.colliderTransform">
        <i class="material-icons">{{ fold.colliderTransform ? 'expand_more' : 'chevron_right' }}</i><span>碰撞体变换</span>
      </div>
      <template v-if="fold.colliderTransform">
        <div :title="hints[key]" class="sp_bar" v-for="(label, key) in colliderTransformLabels" :key="key">
          <label :title="hints[key]">{{ label }}</label>
          <div class="sp_field sp_vec3">
            <div class="sp_vec3_item" v-for="(axis, i) in ['x','y','z']" :key="axis">
              <span class="sp_vec3_axis" :class="axis">{{ axis.toUpperCase() }}</span>
              <input :title="hints[key]" type="number" :step="key === 'colliderRotation' ? 5 : 0.5" v-model.number="selectedCollider[key][i]" @change="onParamChange" />
            </div>
          </div>
        </div>
      </template>
    </div>
    <div class="sp_section" v-if="selectedFieldWeights">
      <div class="sp_section_head" @click="fold.fields = !fold.fields">
        <i class="material-icons">{{ fold.fields ? 'expand_more' : 'chevron_right' }}</i><span>力场权重</span>
      </div>
      <template v-if="fold.fields">
        <div :title="fieldWeightHints[key]" class="sp_bar" v-for="(label, key) in fieldWeightLabels" :key="key">
          <label :title="fieldWeightHints[key]">{{ label }}</label><div class="sp_field">
            <input :title="fieldWeightHints[key]" class="dark_bordered" type="number" min="0" max="100" step="0.1" v-model.number="selectedFieldWeights[key]" :disabled="key==='gravity' && !!selectedGroupConfig.fx.gravity" @change="onParamChange" />
            <button v-if="key==='gravity'" class="sp_fx" :class="{active:selectedGroupConfig.fx.gravity}" :title="selectedGroupConfig.fx.gravity || '重力倍率表达式'" @click="editFx('group','gravity','重力倍率')">fx</button>
          </div>
        </div>
      </template>
    </div>
    <div class="sp_section" v-if="selectedFieldWeights">
      <div class="sp_section_head" @click="fold.fx = !fold.fx">
        <i class="material-icons">{{ fold.fx ? 'expand_more' : 'chevron_right' }}</i><span>动态参数与瞬时速度</span>
      </div>
      <template v-if="fold.fx">
        <div class="sp_bar" v-for="(label,key) in dynamicLabels" :key="key">
          <label :title="label">{{label}}</label>
          <div class="sp_field">
            <button class="sp_fx_value" :title="selectedGroupConfig.fx[key] || label" @click="editFx('group',key,label)">{{selectedGroupConfig.fx[key] || (key==='impulse'?'启动时':'默认')}}</button>
            <button class="sp_fx" :class="{active:selectedGroupConfig.fx[key]}" :title="label+'表达式'" @click="editFx('group',key,label)">fx</button>
          </div>
        </div>
        <div class="sp_bar" v-for="(axis,i) in ['x','y','z']" :key="'dv'+axis">
          <label title="世界空间速度增量（格/秒）">速度增量 {{axis.toUpperCase()}}</label>
          <div class="sp_field">
            <input class="dark_bordered" type="number" min="-100" max="100" step="0.1" v-model.number="selectedGroupConfig.impulse[i]" :disabled="!!selectedGroupConfig.fx['v'+axis]" @change="onParamChange" />
            <button class="sp_fx" :title="selectedGroupConfig.fx['v'+axis] || '速度增量表达式'" :class="{active:selectedGroupConfig.fx['v'+axis]}" @click="editFx('group','v'+axis,'速度增量 '+axis.toUpperCase())">fx</button>
          </div>
        </div>
      </template>
    </div>
  </template>
 </div>
</div>
`;

export function createPhysicsInspectorPanel(): Panel {
  const component = defineVueComponent({
    name: 'simple-physics-inspector',
    template: PANEL_TEMPLATE,
    data() {
      return {
        ui: physicsStore.state,
        weightLabels,
        hints: PHYSICS_HINTS,
        fieldWeightHints: FIELD_WEIGHT_HINTS,
        componentTabs: COMPONENT_TABS,
        curvePresets: CURVE_CHAIN_PRESETS,
        curveSides: [{key:'start',label:'起点'}, {key:'end',label:'终点'}],
        curveTransforms: [{key:'position',label:'位置'}, {key:'rotation',label:'旋转'}],
        curveNumbers: [
          {key:'minStretch',label:'最小伸缩',min:.01,max:10,step:.01,hint:'允许单段相对参考长度的伸缩倍率范围'},
          {key:'maxStretch',label:'最大伸缩',min:.01,max:10,step:.01,hint:'允许单段相对参考长度的伸缩倍率范围'},
          {key:'maxBendAngle',label:'最大弯角',min:1,max:180,step:1,hint:'相邻段之间允许的最大折弯角度（度）'}
        ],
        rigidBodyPresets: RIGID_BODY_PRESETS,
        clothPresets: CLOTH_PRESETS,
        softBodyPresets: SOFT_BODY_PRESETS,
        collisionPresets: COLLISION_PRESETS,
        collisionShapeLabels: COLLISION_SHAPE_LABELS,
        fieldWeightLabels: { all: '全部', gravity: '重力', wind: '风力', force: '力', drag: '阻力', turbulence: '湍流', vortex: '漩涡' },
        colliderTransformLabels:{colliderPosition:'偏移',colliderRotation:'旋转'},
        authoringTool:'materials',
        fold: {
          rigidAdv: false,
          clothPin: true,
          clothAdv: false,
          softBind: false,
          softAdv: false,
          fields: false,
          fx: false,
          curveTransform: false,
          colliderTransform:false
        }
      };
    },
    computed: {
      dynamicLabels():Record<string,string>{
        const section=this.ui.activeObjectSection;
        return {damping:'阻尼倍率',...(section==='rigid_body'?{animated:'动画驱动'}:
          {pin:'钉固倍率',...(section==='soft_body'?{goal:'跟随倍率'}:{}),active:'模拟启停'}),impulse:'速度触发'};
      },
      curveChain(): CurveChainConfig | undefined {
        void this.ui.revision;
        return physicsStore.getSelectedGroupConfig()?.curveChain;
      },
      curvePreset(): string {
        const c = this.curveChain;
        return CURVE_CHAIN_PRESETS.find(p => c && Object.entries(p.values).every(([k,v]) => c[k as keyof CurveChainConfig] === v))?.id ?? '';
      },
      clothWarning():string {
        void this.ui.revision;
        return getPhysicsPreviewHook().getClothWarnings?.(this.ui.selectedGroupUuid).join('；')??'';
      },
      curveWarning(): string {
        void this.ui.revision;
        const d = getPhysicsPreviewHook().getCurveChainDiagnostics?.().find(d => d.groupUuid === this.ui.selectedGroupUuid);
        return this.curveChain?curveChainAdvice(this.curveChain,d).join(' · '):'';
      },
      selectedGroupConfig() {
        const _rev = this.ui.revision;
        void _rev;
        return physicsStore.getSelectedGroupConfig();
      },
      selectedSummary() {
        const _rev = this.ui.revision;
        void _rev;
        return physicsStore.getSelectedGroupSummary();
      },
      inheritedOwner() {
        const _rev = this.ui.revision;
        void _rev;
        return physicsStore.getInheritedOwnerInfo(this.ui.selectedGroupUuid);
      },
      hasClothEdgePins(): boolean {
        const pins = this.selectedGroupConfig?.cloth.edgePins;
        return Boolean(pins && (pins.top || pins.bottom || pins.left || pins.right || pins.topCorners));
      },
      selectedFieldWeights() {
        const config=physicsStore.getSelectedGroupConfig();
        return this.ui.activeObjectSection==='cloth'&&config?.cloth.enabled?config.cloth.fieldWeights
          :this.ui.activeObjectSection==='soft_body'&&config?.softBody.enabled?config.softBody.fieldWeights
          :this.ui.activeObjectSection==='rigid_body'&&config?.rigidBody.enabled?config.rigidBody.fieldWeights:null;
      },
      selectedCollider() {
        const config=physicsStore.getSelectedGroupConfig();
        return this.ui.activeObjectSection==='rigid_body'&&config?.rigidBody.enabled?config.rigidBody
          :this.ui.activeObjectSection==='collision'&&config?.collision.enabled?config.collision:null;
      },
      pinZoneObjects() {
        return this.ui.document.virtualObjects.filter(v => v.kind === 'pin_zone');
      }
    },
    methods: {
      editFx,
      curveAction(action: () => void) {
        try { action(); }
        catch (e) { Blockbench.showQuickMessage(e instanceof Error ? e.message : String(e), 4000); }
      },
      enableCurve(enabled: boolean) {
        this.curveAction(() => { physicsStore.setCurveChainEnabled(this.ui.selectedGroupUuid, enabled); });
      },
      editCurve(patch: Partial<Omit<CurveChainConfig,'references'|'enabled'>>) {
        this.curveAction(() => physicsStore.updateCurveChainConfig(this.ui.selectedGroupUuid, patch));
      },
      editCurveNumber(key: 'minStretch'|'maxStretch'|'maxBendAngle', value: number) { this.editCurve({[key]:value}); },
      applyCurvePreset(id: string) {
        const preset = CURVE_CHAIN_PRESETS.find(p => p.id === id);
        if (preset) this.editCurve(preset.values);
      },
      extractCurve() { this.curveAction(() => { physicsStore.extractCurveChainSegments(this.ui.selectedGroupUuid, true); }); },
      selectCurveEndpoint(side: 'start'|'end') {
        physicsStore.selectCurveChainEndpoint(this.ui.selectedCurveEndpoint === side ? null : side);
      },
      editCurveEndpoint(side: 'start'|'end', patch: Partial<CurveChainEndpoint>) {
        this.curveAction(() => physicsStore.updateCurveChainEndpoint(this.ui.selectedGroupUuid, side, patch));
      },
      editCurveVector(side: 'start'|'end', key: 'position'|'rotation', axis: number, value: number) {
        const vector = this.curveChain![`${side}Endpoint`][key].slice() as Vec3;
        vector[axis] = value;
        this.editCurveEndpoint(side, {[key]:vector});
      },
      curveParents(side: 'start'|'end'): Array<{uuid:string;name:string}> {
        const c = this.curveChain;
        if (!c) return [];
        const blocked = new Set(c.segmentGroupUuids), old = c[`${side}Endpoint`].parentGroupUuid;
        const groups = typeof Group !== 'undefined' ? Group.all : [];
        const options = groups.filter(g => {
          if (g.uuid === old) return true;
          let node: Group | undefined = g;
          const visited = new Set<string>();
          while (node && !visited.has(node.uuid)) {
            if (blocked.has(node.uuid)) return false;
            visited.add(node.uuid);
            node = node.parent instanceof Group ? node.parent : undefined;
          }
          return true;
        }).map(g => ({uuid:g.uuid,name:g.name}));
        if (old && !options.some(g => g.uuid === old)) options.push({uuid:old,name:`缺失骨骼 (${old})`});
        return options;
      },
      recordCurve() {
        this.curveAction(() => {
          const result = physicsStore.recordCurveChainReference();
          if (result.warnings.length) Blockbench.showQuickMessage('接口校准存在偏差，请检查参考姿态', 5000);
        });
      },
      curveError(ref: CurveChainReference): string {
        const errors = [ref.calibration.startError,ref.calibration.endError];
        const p = Math.max(...errors.map(e => e.position)), a = Math.max(...errors.flatMap(e => [e.tangentAngle,e.normalAngle]));
        return p > 1e-4 || a > .1 ? `Δ ${p.toFixed(3)} / ${a.toFixed(1)}°` : '';
      },
      renameCurve(ref: CurveChainReference) {
        const uuid = this.ui.selectedGroupUuid, project = physicsStore.getCurrentProjectKey();
        new Dialog({id:'simple_physics_rename_reference',title:'重命名参考姿态',
          form:{name:{label:'名称',type:'text',value:ref.name}},
          onConfirm: (values: {name:string}) => this.curveAction(() => {
            if (project === physicsStore.getCurrentProjectKey()) physicsStore.renameCurveChainReference(uuid,ref.id,values.name);
          })
        }).show();
      },
      deleteCurve(id: string) {
        this.curveAction(() => {
          const result = physicsStore.deleteCurveChainReference(this.ui.selectedGroupUuid,id);
          if (result.warnings.length) Blockbench.showQuickMessage(result.warnings.slice(0,2).join('；'),5000);
        });
      },
      clearPointSelection() {
        physicsStore.togglePointSelection('', false);
      },
      stopPointEdit() {
        physicsStore.stopPointEdit();
      },
      savePointWeights() {
        const result = physicsStore.commitPointWeightEdit();
        if (!result.ok) Blockbench.showQuickMessage(result.message || '保存失败', 3500);
      },
      removeSelectedSeam() {
        physicsStore.removeSelectedSeam();
      },
      cancelSeamStart() {
        physicsStore.setSeamStart(null);
      },
      runTool(tool?:string) {
        const key=typeof tool==='string'?tool:this.authoringTool;
        try{
          if(key==='bake'||key==='pose')openBakeDialog(key==='pose');
          else if(key==='reference')applyReferenceShape();
          else runAuthoringTool(key);
        }catch(e){Blockbench.showMessageBox({title:'物理编辑',message:String(e),icon:'error'});}
      },
      selectOwnerGroup(uuid: string) {
        physicsStore.selectGroupByUuid(uuid);
      },
      toggleSoftPinZone(id:string){
        const cfg=physicsStore.getSelectedGroupConfig();if(!cfg)return;
        const list=cfg.softBody.pinZoneIds,i=list.indexOf(id);
        if(i<0)list.push(id);else list.splice(i,1);
        physicsStore.notifyDocumentChanged();
      },
      isEnabled(key: GroupPhysicsComponentType): boolean {
        const cfg = physicsStore.getSelectedGroupConfig();
        if (!cfg) return false;
        if (key === 'rigid_body') return cfg.rigidBody.enabled;
        if (key === 'cloth') return cfg.cloth.enabled;
        if (key === 'soft_body') return cfg.softBody.enabled;
        if (key === 'curve_chain') return cfg.curveChain.enabled;
        return cfg.collision.enabled;
      },
      toggleComponent(key: GroupPhysicsComponentType) {
        const cfg = physicsStore.getSelectedGroupConfig();
        if (!cfg) return;
        physicsStore.toggleGroupComponent(cfg.groupUuid, key);
      },
      applyPreset(component: GroupPhysicsComponentType, presetId: string) {
        const cfg = physicsStore.getSelectedGroupConfig();
        if (!cfg) return;
        physicsStore.applyPreset(cfg.groupUuid, component, presetId);
      },
      toggleCollisionCollection(bit: number) {
        const cfg = physicsStore.getSelectedGroupConfig();
        if (!cfg) return;
        const arr = cfg.rigidBody.collisionCollections;
        const idx = arr.indexOf(bit);
        if (idx === -1) arr.push(bit);
        else if (arr.length > 1) arr.splice(idx, 1);
        physicsStore.notifyDocumentChanged();
      },
      toggleClothPinZone(pinId: string) {
        const cfg = physicsStore.getSelectedGroupConfig();
        if (!cfg) return;
        const arr = cfg.cloth.pinZoneIds;
        const idx = arr.indexOf(pinId);
        if (idx === -1) arr.push(pinId);
        else arr.splice(idx, 1);
        physicsStore.notifyDocumentChanged();
      },
      onParamChange() {
        physicsStore.notifyDocumentChanged();
      }
    }
  });

  return new Panel('simple_physics_properties', {
    id: 'simple_physics_properties',
    name: '物理属性',
    icon: 'science',
    plugin: PLUGIN_ID,
    growable: true,
    resizable: true,
    min_height: 180,
    insert_after: 'outliner',
    condition: {
      modes: [PHYSICS_MODE_ID],
      method: () => isSupportedProject()
    },
    default_position: {
      slot: 'right_bar',
      float_position: [0, 0],
      float_size: [300, 420],
      height: 420,
      fixed_height: false,
      folded: false,
      sidebar_index: 1
    },
    mode_positions: {
      [PHYSICS_MODE_ID]: {
        slot: 'right_bar',
        height: 420,
        fixed_height: false,
        folded: false,
        sidebar_index: 1
      }
    },
    component
  });
}
