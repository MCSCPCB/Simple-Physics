import { PHYSICS_MODE_ID, PLUGIN_ID, isSupportedProject } from '../constants';
import {
  CLOTH_PRESETS,
  COLLISION_PRESETS,
  COLLISION_SHAPE_LABELS,
  RIGID_BODY_PRESETS,
  SOFT_BODY_PRESETS
} from '../presets/physics-presets';
import { physicsStore } from '../state/store';
import type { GroupPhysicsComponentType } from '../types/physics';
import { defineVueComponent } from './vue-component';
import { runAuthoringTool } from './authoring-tools';
import { openBakeDialog, applyReferenceShape } from './bake-actions';

const COMPONENT_TABS: Array<{
  key: GroupPhysicsComponentType;
  label: string;
  icon: string;
}> = [
  { key: 'rigid_body', label: '刚体', icon: 'sports_baseball' },
  { key: 'cloth', label: '布料', icon: 'flag' },
  { key: 'soft_body', label: '软体', icon: 'blur_circular' },
  { key: 'collision', label: '碰撞', icon: 'shield' }
];

const PANEL_TEMPLATE = /* html */ `
<div class="sp_panel_shell">
 <div class="sp_panel_body">
  <!-- 当前选中分组信息 -->
  <div class="sp_group_header" v-if="selectedSummary">
    <i class="material-icons">folder</i>
    <span class="sp_group_name" :title="selectedSummary.name">{{ selectedSummary.name }}</span>
    <span class="sp_group_meta">{{ selectedSummary.cubeCount }} 个方块</span>
  </div>

  <div class="sp_empty_note" v-if="!selectedGroupConfig">
    请在大纲中选择分组
  </div>

  <template v-else>
    <div class="sp_inherited_bar" v-if="inheritedOwner">
      <span>已随「<strong>{{ inheritedOwner.ownerName }}</strong>」启用{{ inheritedOwner.componentLabel }}</span>
      <button @click="selectOwnerGroup(inheritedOwner.ownerUuid)">选中父组</button>
    </div>

    <!-- 4 项物理类型切换条（小蓝点表示该属性已开启，同一分组支持同时开启多项） -->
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

    <!-- ==================== 1. 刚体 ==================== -->
    <template v-if="ui.activeObjectSection === 'rigid_body'">
      <div class="sp_bar">
        <label>启用刚体</label>
        <div class="sp_field">
          <input
            type="checkbox"
            :checked="selectedGroupConfig.rigidBody.enabled"
            @change="toggleComponent('rigid_body')"
          />
        </div>
      </div>

      <template v-if="selectedGroupConfig.rigidBody.enabled">
        <div class="sp_bar">
          <label>预设</label>
          <div class="sp_field">
            <select
              class="bb_select_native"
              :value="selectedGroupConfig.rigidBody.preset"
              @change="applyPreset('rigid_body', $event.target.value)"
            >
              <option v-for="p in rigidBodyPresets" :key="p.id" :value="p.id">{{ p.label }}</option>
            </select>
          </div>
        </div>

        <div class="sp_bar">
          <label>类型</label>
          <div class="sp_field">
            <select class="bb_select_native" v-model="selectedGroupConfig.rigidBody.type" @change="onParamChange">
              <option value="active">主动</option>
              <option value="passive">被动</option>
            </select>
          </div>
        </div>

        <div class="sp_bar">
          <label>质量</label>
          <div class="sp_field">
            <input class="dark_bordered" type="number" step="0.1" min="0.01" v-model.number="selectedGroupConfig.rigidBody.mass" @change="onParamChange" />
          </div>
        </div>

        <div class="sp_bar">
          <label>动态</label>
          <div class="sp_field">
            <input type="checkbox" v-model="selectedGroupConfig.rigidBody.dynamic" @change="onParamChange" />
          </div>
        </div>

        <div class="sp_bar">
          <label>动画</label>
          <div class="sp_field">
            <input type="checkbox" v-model="selectedGroupConfig.rigidBody.animated" @change="onParamChange" />
          </div>
        </div>

        <div class="sp_bar">
          <label>碰撞形状</label>
          <div class="sp_field">
            <select class="bb_select_native" v-model="selectedGroupConfig.rigidBody.collisionShape" @change="onParamChange">
              <option v-for="(label, val) in collisionShapeLabels" :key="val" :value="val">{{ label }}</option>
            </select>
          </div>
        </div>

        <div class="sp_bar">
          <label>摩擦力</label>
          <div class="sp_field sp_range_row">
            <input type="range" min="0" max="1" step="0.01" v-model.number="selectedGroupConfig.rigidBody.friction" @input="onParamChange" />
            <input class="dark_bordered" type="number" step="0.01" min="0" max="1" v-model.number="selectedGroupConfig.rigidBody.friction" @change="onParamChange" />
          </div>
        </div>

        <div class="sp_bar">
          <label>反弹</label>
          <div class="sp_field sp_range_row">
            <input type="range" min="0" max="1" step="0.01" v-model.number="selectedGroupConfig.rigidBody.bounciness" @input="onParamChange" />
            <input class="dark_bordered" type="number" step="0.01" min="0" max="1" v-model.number="selectedGroupConfig.rigidBody.bounciness" @change="onParamChange" />
          </div>
        </div>

        <div class="sp_section">
          <div class="sp_section_head" @click="fold.rigidAdv = !fold.rigidAdv">
            <i class="material-icons">{{ fold.rigidAdv ? 'expand_more' : 'chevron_right' }}</i>
            <span>高级选项</span>
          </div>
          <template v-if="fold.rigidAdv">
            <div class="sp_bar">
              <label>平动阻尼</label>
              <div class="sp_field">
                <input class="dark_bordered" type="number" step="0.01" min="0" max="1" v-model.number="selectedGroupConfig.rigidBody.dampingTranslation" @change="onParamChange" />
              </div>
            </div>
            <div class="sp_bar">
              <label>转动阻尼</label>
              <div class="sp_field">
                <input class="dark_bordered" type="number" step="0.01" min="0" max="1" v-model.number="selectedGroupConfig.rigidBody.dampingRotation" @change="onParamChange" />
              </div>
            </div>
            <div class="sp_bar">
              <label>碰撞边距</label>
              <div class="sp_field">
                <input type="checkbox" v-model="selectedGroupConfig.rigidBody.useMargin" @change="onParamChange" />
                <input class="dark_bordered" type="number" step="0.005" min="0" :disabled="!selectedGroupConfig.rigidBody.useMargin" v-model.number="selectedGroupConfig.rigidBody.collisionMargin" @change="onParamChange" />
              </div>
            </div>
            <div class="sp_bar">
              <label>停用</label>
              <div class="sp_field">
                <input type="checkbox" v-model="selectedGroupConfig.rigidBody.useDeactivation" @change="onParamChange" />
              </div>
            </div>
            <div class="sp_bar">
              <label>初始停用</label>
              <div class="sp_field"><input type="checkbox" v-model="selectedGroupConfig.rigidBody.startDeactivated" @change="onParamChange" /></div>
            </div>
            <div class="sp_bar" v-if="selectedGroupConfig.rigidBody.useDeactivation">
              <label>线速度阈值</label>
              <div class="sp_field"><input class="dark_bordered" type="number" min="0" step="0.01" v-model.number="selectedGroupConfig.rigidBody.deactivateLinearVelocity" @change="onParamChange" /></div>
            </div>
            <div class="sp_bar" v-if="selectedGroupConfig.rigidBody.useDeactivation">
              <label>角速度阈值</label>
              <div class="sp_field"><input class="dark_bordered" type="number" min="0" step="0.01" v-model.number="selectedGroupConfig.rigidBody.deactivateAngularVelocity" @change="onParamChange" /></div>
            </div>
            <div class="sp_bar">
              <label>碰撞集合</label>
              <div class="sp_field sp_coll_row">
                <div
                  v-for="bit in 8"
                  :key="bit"
                  class="sp_coll_cell"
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
      <div class="sp_bar">
        <label>启用布料</label>
        <div class="sp_field">
          <input
            type="checkbox"
            :checked="selectedGroupConfig.cloth.enabled"
            @change="toggleComponent('cloth')"
          />
        </div>
      </div>

      <template v-if="selectedGroupConfig.cloth.enabled">
        <div class="sp_bar">
          <label>预设</label>
          <div class="sp_field">
            <select
              class="bb_select_native"
              :value="selectedGroupConfig.cloth.preset"
              @change="applyPreset('cloth', $event.target.value)"
            >
              <option v-for="p in clothPresets" :key="p.id" :value="p.id">{{ p.label }}</option>
            </select>
          </div>
        </div>

        <div class="sp_bar"><label>尺寸</label><div class="sp_field" style="color:var(--color-subtle_text);">自动</div></div>

        <div class="sp_bar">
          <label>平面方向</label>
          <div class="sp_field">
            <select class="bb_select_native" v-model="selectedGroupConfig.cloth.planeAxis" @change="onParamChange">
              <option value="auto">自动</option>
              <option value="xy">XY 平面</option>
              <option value="yz">YZ 平面</option>
              <option value="xz">XZ 平面</option>
            </select>
          </div>
        </div>

        <div class="sp_bar">
          <label>细分段数</label>
          <div class="sp_field">
            <input class="dark_bordered" type="number" step="1" min="1" max="64" v-model.number="selectedGroupConfig.cloth.subdivisionsU" @change="onParamChange" title="横向段数" />
            <input class="dark_bordered" type="number" step="1" min="1" max="64" v-model.number="selectedGroupConfig.cloth.subdivisionsV" @change="onParamChange" title="纵向段数" />
          </div>
        </div>

        <div class="sp_bar">
          <label>顶点质量</label>
          <div class="sp_field">
            <input class="dark_bordered" type="number" step="0.05" min="0.01" v-model.number="selectedGroupConfig.cloth.vertexMass" @change="onParamChange" />
          </div>
        </div>

        <div class="sp_bar">
          <label>空气粘度</label>
          <div class="sp_field">
            <input class="dark_bordered" type="number" step="0.1" min="0" v-model.number="selectedGroupConfig.cloth.airDamping" @change="onParamChange" />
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
                :class="{ active: selectedGroupConfig.cloth.edgePins.topCorners }"
                @click="selectedGroupConfig.cloth.edgePins.topCorners = !selectedGroupConfig.cloth.edgePins.topCorners; onParamChange()"
              >顶两角</div>
              <div
                class="sp_pin_toggle"
                :class="{ active: selectedGroupConfig.cloth.edgePins.top }"
                @click="selectedGroupConfig.cloth.edgePins.top = !selectedGroupConfig.cloth.edgePins.top; onParamChange()"
              >上边</div>
              <div></div>

              <div
                class="sp_pin_toggle"
                :class="{ active: selectedGroupConfig.cloth.edgePins.left }"
                @click="selectedGroupConfig.cloth.edgePins.left = !selectedGroupConfig.cloth.edgePins.left; onParamChange()"
              >左边</div>
              <div style="display:flex;align-items:center;justify-content:center;color:var(--color-subtle_text);font-size:12px;">
                {{ selectedGroupConfig.cloth.subdivisionsU }}×{{ selectedGroupConfig.cloth.subdivisionsV }}
              </div>
              <div
                class="sp_pin_toggle"
                :class="{ active: selectedGroupConfig.cloth.edgePins.right }"
                @click="selectedGroupConfig.cloth.edgePins.right = !selectedGroupConfig.cloth.edgePins.right; onParamChange()"
              >右边</div>

              <div></div>
              <div
                class="sp_pin_toggle"
                :class="{ active: selectedGroupConfig.cloth.edgePins.bottom }"
                @click="selectedGroupConfig.cloth.edgePins.bottom = !selectedGroupConfig.cloth.edgePins.bottom; onParamChange()"
              >下边</div>
              <div></div>
            </div>

            <div class="sp_bar">
              <label>钉固深度</label>
              <div class="sp_field sp_range_row">
                <input type="range" min="0.02" max="0.5" step="0.01" v-model.number="selectedGroupConfig.cloth.edgePins.depthRatio" @input="onParamChange" />
                <input class="dark_bordered" type="number" min="0.02" max="0.5" step="0.01" v-model.number="selectedGroupConfig.cloth.edgePins.depthRatio" @change="onParamChange" />
              </div>
            </div>

            <div class="sp_bar">
              <label>钉固目标</label>
              <div class="sp_field">
                <select class="bb_select_native" v-model="selectedGroupConfig.cloth.edgePins.targetGroupUuid" @change="onParamChange">
                  <option value="">父级分组</option>
                  <option v-for="g in ui.groupsList" :key="g.uuid" :value="g.uuid">{{ g.name }}</option>
                </select>
              </div>
            </div>

            <div class="sp_bar" v-if="pinZoneObjects.length > 0">
              <label>钉固区域</label>
              <div class="sp_field" style="flex-wrap: wrap;">
                <label
                  v-for="pz in pinZoneObjects"
                  :key="pz.id"
                  style="width:auto;display:inline-flex;align-items:center;gap:2px;cursor:pointer;margin-right:8px;"
                >
                  <input
                    type="checkbox"
                    :checked="selectedGroupConfig.cloth.pinZoneIds.includes(pz.id)"
                    @change="toggleClothPinZone(pz.id)"
                  />
                  <span>{{ pz.name }}</span>
                </label>
              </div>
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
            <div class="sp_bar">
              <label>品质步数</label>
              <div class="sp_field">
                <input class="dark_bordered" type="number" min="1" max="12" step="1" v-model.number="selectedGroupConfig.cloth.qualitySteps" @change="onParamChange" />
              </div>
            </div>
            <div class="sp_bar">
              <label>拉伸刚度</label>
              <div class="sp_field">
                <input class="dark_bordered" type="number" step="1" min="0" v-model.number="selectedGroupConfig.cloth.stiffness.tension" @change="onParamChange" />
              </div>
            </div>
            <div class="sp_bar">
              <label>弯曲刚度</label>
              <div class="sp_field">
                <input class="dark_bordered" type="number" step="0.1" min="0" v-model.number="selectedGroupConfig.cloth.stiffness.bending" @change="onParamChange" />
              </div>
            </div>
            <div class="sp_bar">
              <label>拉伸阻尼</label>
              <div class="sp_field">
                <input class="dark_bordered" type="number" step="0.5" min="0" v-model.number="selectedGroupConfig.cloth.damping.tension" @change="onParamChange" />
              </div>
            </div>
            <div class="sp_bar">
              <label>对象碰撞</label>
              <div class="sp_field">
                <input type="checkbox" v-model="selectedGroupConfig.cloth.collisions.objectCollisions" @change="onParamChange" />
              </div>
            </div>
            <div class="sp_bar">
              <label>自碰撞</label>
              <div class="sp_field">
                <input type="checkbox" v-model="selectedGroupConfig.cloth.collisions.selfCollisions" @change="onParamChange" />
                <input v-if="selectedGroupConfig.cloth.collisions.selfCollisions" title="每子步检测上限" class="dark_bordered" type="number" min="1" max="2048" step="1" v-model.number="selectedGroupConfig.cloth.collisions.selfBudget" @change="onParamChange" />
              </div>
            </div>
          </template>
        </div>
      </template>
    </template>

    <!-- ==================== 3. 软体 ==================== -->
    <template v-else-if="ui.activeObjectSection === 'soft_body'">
      <div class="sp_bar">
        <label>启用软体</label>
        <div class="sp_field">
          <input
            type="checkbox"
            :checked="selectedGroupConfig.softBody.enabled"
            @change="toggleComponent('soft_body')"
          />
        </div>
      </div>

      <template v-if="selectedGroupConfig.softBody.enabled">
        <details class="sp_section" open>
          <summary>局部绑定与区域权重</summary>
          <div class="sp_hint">父子分组关系提供动画参考。用固定点或区域指定软体挂住的位置。</div>
          <div class="sp_hint">组内零厚度薄片自动跟随实体变形；需要独立摆动时，将薄片单独设为布料，并把固定点的附着方式设为“跟随软体变形”。</div>
          <div class="sp_bar" v-for="zone in pinZoneObjects" :key="zone.id">
            <label>{{ zone.name }}</label>
            <input type="checkbox" :checked="selectedGroupConfig.softBody.pinZoneIds.includes(zone.id)" @change="toggleSoftPinZone(zone.id)" />
          </div>
          <button @click="runTool('top_pins')">上沿附着到父骨骼</button>
          <button @click="runTool('weights')">选择点并设置权重</button>
        </details>
        <div class="sp_bar">
          <label>细分段数</label>
          <div class="sp_field">
            <input class="dark_bordered" type="number" min="1" max="4" step="1" v-model.number="selectedGroupConfig.softBody.subdivisions" @change="onParamChange" />
          </div>
        </div>
        <div class="sp_bar">
          <label>体积保持</label>
          <div class="sp_field">
            <input class="dark_bordered" type="number" min="0" max="1" step="0.05" v-model.number="selectedGroupConfig.softBody.volumeStiffness" @change="onParamChange" />
          </div>
        </div>
        <div class="sp_bar">
          <label>预设</label>
          <div class="sp_field">
            <select
              class="bb_select_native"
              :value="selectedGroupConfig.softBody.preset"
              @change="applyPreset('soft_body', $event.target.value)"
            >
              <option v-for="p in softBodyPresets" :key="p.id" :value="p.id">{{ p.label }}</option>
            </select>
          </div>
        </div>
        <div class="sp_bar">
          <label>质量</label>
          <div class="sp_field">
            <input class="dark_bordered" type="number" step="0.1" min="0.01" v-model.number="selectedGroupConfig.softBody.mass" @change="onParamChange" />
          </div>
        </div>
        <div class="sp_bar">
          <label>摩擦力</label>
          <div class="sp_field">
            <input class="dark_bordered" type="number" step="0.05" min="0" max="50" v-model.number="selectedGroupConfig.softBody.friction" @change="onParamChange" />
          </div>
        </div>
        <div class="sp_bar">
          <label>目标</label>
          <div class="sp_field">
            <input type="checkbox" v-model="selectedGroupConfig.softBody.useGoal" @change="onParamChange" />
          </div>
        </div>
        <div class="sp_subblock" v-if="selectedGroupConfig.softBody.useGoal">
          <div class="sp_bar">
            <label>默认强度</label>
            <div class="sp_field sp_range_row">
              <input type="range" min="0" max="1" step="0.01" v-model.number="selectedGroupConfig.softBody.goalStrengthDefault" @input="onParamChange" />
              <input class="dark_bordered" type="number" min="0" max="1" step="0.01" v-model.number="selectedGroupConfig.softBody.goalStrengthDefault" @change="onParamChange" />
            </div>
          </div>
          <div class="sp_bar">
            <label>刚度</label>
            <div class="sp_field">
              <input class="dark_bordered" type="number" step="0.05" min="0" max="1" v-model.number="selectedGroupConfig.softBody.goalStiffness" @change="onParamChange" />
            </div>
          </div>
        </div>

        <div class="sp_section">
          <div class="sp_section_head" @click="fold.softAdv = !fold.softAdv">
            <i class="material-icons">{{ fold.softAdv ? 'expand_more' : 'chevron_right' }}</i>
            <span>高级选项</span>
          </div>
          <template v-if="fold.softAdv">
            <div class="sp_bar">
              <label>拉</label>
              <div class="sp_field">
                <input class="dark_bordered" type="number" step="0.05" min="0" max="1" v-model.number="selectedGroupConfig.softBody.pull" @change="onParamChange" />
              </div>
            </div>
            <div class="sp_bar">
              <label>推</label>
              <div class="sp_field">
                <input class="dark_bordered" type="number" step="0.05" min="0" max="1" v-model.number="selectedGroupConfig.softBody.push" @change="onParamChange" />
              </div>
            </div>
            <div class="sp_bar">
              <label>阻尼</label>
              <div class="sp_field">
                <input class="dark_bordered" type="number" step="0.05" min="0" max="1" v-model.number="selectedGroupConfig.softBody.damp" @change="onParamChange" />
              </div>
            </div>
            <div class="sp_bar">
              <label>弯曲</label>
              <div class="sp_field">
                <input class="dark_bordered" type="number" step="0.05" min="0" max="1" v-model.number="selectedGroupConfig.softBody.bending" @change="onParamChange" />
              </div>
            </div>
            <div class="sp_bar">
              <label>自碰撞</label>
              <div class="sp_field">
                <input type="checkbox" v-model="selectedGroupConfig.softBody.useSelfCollision" @change="onParamChange" />
                <input v-if="selectedGroupConfig.softBody.useSelfCollision" title="每子步检测上限" class="dark_bordered" type="number" min="1" max="2048" step="1" v-model.number="selectedGroupConfig.softBody.selfCollisionBudget" @change="onParamChange" />
              </div>
            </div>
          </template>
        </div>
      </template>
    </template>

    <!-- ==================== 4. 碰撞 ==================== -->
    <template v-else>
      <div class="sp_bar">
        <label>启用碰撞</label>
        <div class="sp_field">
          <input
            type="checkbox"
            :checked="selectedGroupConfig.collision.enabled"
            @change="toggleComponent('collision')"
          />
        </div>
      </div>

      <template v-if="selectedGroupConfig.collision.enabled">
        <div class="sp_hint">覆盖未单独启用物理组件的子骨骼；各部分跟随自己的动画。子骨骼启用碰撞可单独设置。</div>
        <div class="sp_bar">
          <label>预设</label>
          <div class="sp_field">
            <select
              class="bb_select_native"
              :value="selectedGroupConfig.collision.preset"
              @change="applyPreset('collision', $event.target.value)"
            >
              <option v-for="p in collisionPresets" :key="p.id" :value="p.id">{{ p.label }}</option>
            </select>
          </div>
        </div>
        <div class="sp_bar">
          <label>碰撞形状</label>
          <div class="sp_field">
            <select class="bb_select_native" v-model="selectedGroupConfig.collision.shape" @change="onParamChange">
              <option value="auto_cubes">模型方块</option>
              <option value="box">盒体</option>
              <option value="sphere">球体</option>
              <option value="capsule">胶囊</option>
            </select>
          </div>
        </div>
        <div class="sp_bar">
          <label>阻尼</label>
          <div class="sp_field sp_range_row">
            <input type="range" min="0" max="1" step="0.01" v-model.number="selectedGroupConfig.collision.damping" @input="onParamChange" />
            <input class="dark_bordered" type="number" min="0" max="1" step="0.01" v-model.number="selectedGroupConfig.collision.damping" @change="onParamChange" />
          </div>
        </div>
        <div class="sp_bar">
          <label>摩擦力</label>
          <div class="sp_field">
            <input class="dark_bordered" type="number" step="0.5" min="0" max="80" v-model.number="selectedGroupConfig.collision.friction" @change="onParamChange" />
          </div>
        </div>
        <div class="sp_bar">
          <label>外厚度</label>
          <div class="sp_field">
            <input class="dark_bordered" type="number" step="0.005" min="0.001" v-model.number="selectedGroupConfig.collision.thicknessOuter" @change="onParamChange" />
          </div>
        </div>
      </template>
    </template>
    <div class="sp_section" v-if="selectedCollider">
      <div class="sp_section_head" @click="fold.colliderTransform = !fold.colliderTransform">
        <i class="material-icons">{{ fold.colliderTransform ? 'expand_more' : 'chevron_right' }}</i><span>碰撞体变换</span>
      </div>
      <template v-if="fold.colliderTransform">
        <div class="sp_bar" v-for="(label, key) in colliderTransformLabels" :key="key">
          <label>{{ label }}</label>
          <div class="sp_field sp_vec3">
            <div class="sp_vec3_item" v-for="(axis, i) in ['x','y','z']" :key="axis">
              <span class="sp_vec3_axis" :class="axis">{{ axis.toUpperCase() }}</span>
              <input type="number" :step="key === 'colliderRotation' ? 5 : 0.5" v-model.number="selectedCollider[key][i]" @change="onParamChange" />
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
        <div class="sp_bar" v-for="(label, key) in fieldWeightLabels" :key="key">
          <label>{{ label }}</label><div class="sp_field">
            <input class="dark_bordered" type="number" min="0" max="100" step="0.1" v-model.number="selectedFieldWeights[key]" @change="onParamChange" />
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
        componentTabs: COMPONENT_TABS,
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
          softAdv: false,
          fields: false,
          colliderTransform:false
        }
      };
    },
    computed: {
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
      selectedFieldWeights() {
        const config=physicsStore.getSelectedGroupConfig();
        return this.ui.activeObjectSection==='cloth'&&config?.cloth.enabled?config.cloth.fieldWeights
          :this.ui.activeObjectSection==='soft_body'&&config?.softBody.enabled?config.softBody.fieldWeights
          :this.ui.activeObjectSection==='rigid_body'&&config?.rigidBody.enabled?config.rigidBody.fieldWeights:null;
      },
      authoringTools(){
        const cfg=physicsStore.getSelectedGroupConfig();
        return {
          materials:'完整材质与接触参数',interactions:'碰撞与力场筛选',batch:'批量应用材质',presets:'用户材质预设',
          ...(cfg?.rigidBody.enabled||cfg?.cloth.enabled||cfg?.softBody.enabled?{parameters:'物理参数动画',density:'按密度估算质量'}:{}),
          ...(cfg?.cloth.enabled||cfg?.softBody.enabled?{top_pins:'上沿附着到父骨骼',weights:'网格点权重',seams:'连接网格点',reference:'将当前柔体形状设为参考',clear_reference:'恢复原参考形状'}:{}),
          ...(cfg?.rigidBody.enabled?{compound:'混合复合碰撞体'}:{}),chain:'按父子关系生成关节链',clear_cache:'清除预览缓存',
          bake:'烘焙为骨骼关键帧',pose:'应用／导出当前姿态'
        };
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
