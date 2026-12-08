import { PHYSICS_MODE_ID, PLUGIN_ID, isSupportedProject } from '../constants';
import { getPhysicsPreviewHook, type PreviewTestImpulseKind } from '../hooks/preview';
import { physicsStore } from '../state/store';
import { defineVueComponent } from './vue-component';

export interface SimbarCallbacks {
  onOpenPreviewWindow: () => void;
  onOpenExportDialog: () => void;
}

const SIMBAR_TEMPLATE = /* html */ `
<div class="sp_timeline_wrap">
  <div class="sp_timeline_head">
    <div class="sp_timeline_corner">
      <span>{{ ui.preview.elapsedTime.toFixed(2) }}</span>
      <span class="muted">f{{ ui.preview.frame }}</span>
    </div>

    <div class="sp_timeline_controls">
      <div class="sp_tool_icon" @click="togglePlay" :title="ui.preview.playback === 'playing' ? '暂停' : '播放'">
        <i class="material-icons">{{ ui.preview.playback === 'playing' ? 'pause' : 'play_arrow' }}</i>
      </div>
      <div class="sp_tool_icon" @click="stepFrame" title="下一帧">
        <i class="material-icons">skip_next</i>
      </div>
      <div class="sp_tool_icon" @click="resetSim" title="重置">
        <i class="material-icons">replay</i>
      </div>

      <select
        style="height:24px;padding:0 6px;margin:0 4px;background:var(--color-button);color:var(--color-text);border:1px solid var(--color-border);border-radius:4px;"
        v-model.number="ui.preview.playbackSpeed"
        @change="onSpeedChange"
        title="播放速度"
      >
        <option :value="0.25">0.25x</option>
        <option :value="0.5">0.5x</option>
        <option :value="1">1.0x</option>
        <option :value="2">2.0x</option>
      </select>

      <label style="display:inline-flex;align-items:center;gap:2px;margin:0 6px;cursor:pointer;white-space:nowrap;">
        <input type="checkbox" v-model="ui.preview.syncWithAnimation" />
        <span>同步动画</span>
      </label>

      <div style="width:1px;height:18px;background:var(--color-border);margin:0 4px;"></div>

      <div class="sp_tool_icon" @click="triggerTest('shake')" title="抖动测试">
        <i class="material-icons">vibration</i>
      </div>
      <div class="sp_tool_icon" @click="triggerTest('wind_gust')" title="阵风测试">
        <i class="material-icons">air</i>
      </div>
      <div class="sp_tool_icon" @click="triggerTest('explode')" title="冲击测试">
        <i class="material-icons">flare</i>
      </div>

      <div style="flex:1;"></div>

      <div class="sp_tool_icon" @click="openPreviewWindow" title="物理预览">
        <i class="material-icons">open_in_new</i>
      </div>
      <div class="sp_tool_icon" @click="openExportDialog" title="导出物理包...">
        <i class="material-icons">archive</i>
      </div>
    </div>
  </div>

  <div class="sp_timeline_body">
    <div style="white-space:nowrap;">
      刚体 {{ stats.rigidBodies }} · 布料 {{ stats.cloths }} · 软体 {{ stats.softBodies }} · 碰撞 {{ stats.collisions }} · 力场 {{ stats.forceFields }} · 约束 {{ stats.constraints }} · 钉固 {{ stats.pinZones }}
    </div>
    <div style="white-space:nowrap;">
      {{ ui.packageContext.active ? '资源包：' + ui.packageContext.displayName : '当前模型' }}
    </div>
  </div>
</div>
`;

export function createPhysicsSimbarPanel(callbacks: SimbarCallbacks): Panel {
  const component = defineVueComponent({
    name: 'simple-physics-timeline',
    template: SIMBAR_TEMPLATE,
    data() {
      return {
        ui: physicsStore.state
      };
    },
    computed: {
      stats() {
        const _rev = this.ui.revision;
        void _rev;
        return physicsStore.getStats();
      }
    },
    methods: {
      togglePlay() {
        physicsStore.togglePlayPause();
      },
      stepFrame() {
        physicsStore.stepPreviewFrame();
      },
      resetSim() {
        physicsStore.resetPreview();
      },
      onSpeedChange() {
        getPhysicsPreviewHook().onPlaybackChange(
          this.ui.preview.playback,
          this.ui.preview.playbackSpeed
        );
      },
      triggerTest(kind: PreviewTestImpulseKind) {
        getPhysicsPreviewHook().onTriggerTestImpulse(kind);
        const names: Record<PreviewTestImpulseKind, string> = {
          shake: '抖动',
          wind_gust: '阵风',
          drop: '下落',
          explode: '冲击'
        };
        Blockbench.showQuickMessage(`已触发${names[kind]}测试`);
      },
      openPreviewWindow() {
        callbacks.onOpenPreviewWindow();
      },
      openExportDialog() {
        callbacks.onOpenExportDialog();
      }
    }
  });

  return new Panel('simple_physics_timeline', {
    id: 'simple_physics_timeline',
    name: '时间线',
    icon: 'timeline',
    plugin: PLUGIN_ID,
    resizable: true,
    condition: {
      modes: [PHYSICS_MODE_ID],
      method: () => isSupportedProject()
    },
    default_position: {
      slot: 'bottom',
      height: 96,
      float_position: [80, 420],
      float_size: [720, 120]
    },
    mode_positions: {
      [PHYSICS_MODE_ID]: {
        slot: 'bottom',
        height: 96,
        folded: false
      }
    },
    component
  });
}
