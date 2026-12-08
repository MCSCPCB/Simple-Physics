import { getPhysicsPreviewHook, type PreviewTestImpulseKind } from '../hooks/preview';
import { PREVIEW_LAYER_LABELS } from '../presets/physics-presets';
import { physicsStore } from '../state/store';
import type { PreviewDisplayOptions } from '../types/physics';
import { defineVueComponent } from './vue-component';

const PREVIEW_DIALOG_TEMPLATE = /* html */ `
<div class="sp_preview_wrap">
  <div class="sp_preview_bar">
    <div style="display:flex;align-items:center;gap:4px;">
      <div class="sp_tool_icon" @click="togglePlay" :title="ui.preview.playback === 'playing' ? '暂停' : '播放'">
        <i class="material-icons">{{ ui.preview.playback === 'playing' ? 'pause' : 'play_arrow' }}</i>
      </div>
      <div class="sp_tool_icon" @click="stepFrame" title="下一帧">
        <i class="material-icons">skip_next</i>
      </div>
      <div class="sp_tool_icon" @click="resetSim" title="重置">
        <i class="material-icons">replay</i>
      </div>
      <span style="font-family:var(--font-code);padding:0 6px;color:var(--color-text);">
        {{ ui.preview.elapsedTime.toFixed(2) }}s · f{{ ui.preview.frame }}
      </span>
      <select
        style="height:26px;padding:0 6px;background:var(--color-button);color:var(--color-text);border:1px solid var(--color-border);border-radius:4px;"
        v-model.number="ui.preview.playbackSpeed"
        @change="onSpeedChange"
        title="播放速度"
      >
        <option :value="0.25">0.25x</option>
        <option :value="0.5">0.5x</option>
        <option :value="1">1.0x</option>
        <option :value="2">2.0x</option>
      </select>
    </div>

    <div style="display:flex;align-items:center;gap:4px;">
      <div class="sp_tool_icon" @click="triggerTest('shake')" title="抖动测试">
        <i class="material-icons">vibration</i>
      </div>
      <div class="sp_tool_icon" @click="triggerTest('wind_gust')" title="阵风测试">
        <i class="material-icons">air</i>
      </div>
      <div class="sp_tool_icon" @click="triggerTest('drop')" title="下落测试">
        <i class="material-icons">south</i>
      </div>
      <div class="sp_tool_icon" @click="triggerTest('explode')" title="冲击测试">
        <i class="material-icons">flare</i>
      </div>
    </div>
  </div>

  <div class="sp_preview_stage">
    <div class="sp_preview_viewport" ref="canvasHost">
      <div style="text-align:center;color:var(--color-subtle_text);pointer-events:none;">
        <i class="material-icons" style="font-size:40px;opacity:0.45;display:block;margin-bottom:6px;">view_in_ar</i>
        <div>物理预览视口</div>
      </div>
    </div>

    <div class="sp_preview_layers">
      <div class="sp_preview_layers_title">视图叠加层</div>
      <div class="sp_preview_layers_body">
        <label
          v-for="(meta, key) in layerLabels"
          :key="key"
          class="sp_layer_row"
        >
          <input
            type="checkbox"
            :checked="ui.preview.display[key]"
            @change="toggleLayer(key, $event.target.checked)"
          />
          <span>{{ meta.label }}</span>
        </label>
      </div>
    </div>
  </div>
</div>
`;

let activePreviewDialog: Dialog | null = null;
let resizeObserver: ResizeObserver | null = null;

export function openPhysicsPreviewDialog(): void {
  if (activePreviewDialog) {
    activePreviewDialog.show();
    return;
  }

  const component = defineVueComponent({
    name: 'simple-physics-preview-window',
    template: PREVIEW_DIALOG_TEMPLATE,
    data() {
      return {
        ui: physicsStore.state,
        layerLabels: PREVIEW_LAYER_LABELS
      };
    },
    mounted() {
      const host = this.$refs.canvasHost as HTMLElement | undefined;
      physicsStore.state.preview.windowOpen = true;
      getPhysicsPreviewHook().onMount({
        target: 'modal_window',
        container: host ?? null,
        display: { ...physicsStore.state.preview.display },
        document: physicsStore.getDocumentSnapshot()
      });

      if (host && typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(entries => {
          const rect = entries[0]?.contentRect;
          if (rect) {
            getPhysicsPreviewHook().onResize('modal_window', rect.width, rect.height);
          }
        });
        resizeObserver.observe(host);
      }
    },
    beforeDestroy() {
      if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver = null;
      }
      physicsStore.state.preview.windowOpen = false;
      getPhysicsPreviewHook().onUnmount('modal_window');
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
      toggleLayer(key: keyof PreviewDisplayOptions, checked: boolean) {
        physicsStore.updatePreviewDisplay({ [key]: checked });
      },
      triggerTest(kind: PreviewTestImpulseKind) {
        getPhysicsPreviewHook().onTriggerTestImpulse(kind);
        Blockbench.showQuickMessage('已施加测试外力');
      }
    }
  });

  activePreviewDialog = new Dialog({
    id: 'simple_physics_preview_dialog',
    title: '物理预览',
    icon: 'play_circle',
    width: 820,
    resizable: 'xy',
    darken: false,
    cancel_on_click_outside: false,
    singleButton: true,
    buttons: ['关闭'],
    component,
    onClose() {
      if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver = null;
      }
      physicsStore.state.preview.windowOpen = false;
      getPhysicsPreviewHook().onUnmount('modal_window');
      activePreviewDialog = null;
    }
  });

  activePreviewDialog.show();
}

export function closePhysicsPreviewDialog(): void {
  if (activePreviewDialog) {
    activePreviewDialog.close();
    activePreviewDialog = null;
  }
}
