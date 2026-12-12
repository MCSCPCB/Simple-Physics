import { PHYSICS_MODE_ID, isSupportedProject } from '../constants';
import { physicsStore } from '../state/store';
import type { PreviewPlaybackState } from '../types/physics';

// 保护插件内部对原生 Timeline 的采样调用，避免与用户主动拖动时间线产生递归重置。
let internal = 0;

export function withNativeTimeline<T>(run: () => T): T {
  internal++;
  try {
    return run();
  } finally {
    internal--;
  }
}

export function setPreviewTime(time: number): void {
  internal++;
  try {
    Timeline.setTime(time);
  } finally {
    internal--;
  }
}

export function pauseNativeTimeline(): void {
  internal++;
  try {
    if (Timeline.playing) Timeline.pause();
  } finally {
    internal--;
  }
}

function hasReadyCurveChain(): boolean {
  return Object.values(physicsStore.state.document.groups).some(g =>
    g.curveChain?.enabled && g.curveChain.references.length > 0 &&
      g.curveChain.segmentGroupUuids.length >= 4 && g.curveChain.segmentGroupUuids.length <= 64);
}

export function hasActivePhysicsSimulation(): boolean {
  const groups = Object.values(physicsStore.state.document.groups);
  return groups.some(g => g.rigidBody.enabled || g.cloth.enabled || g.softBody.enabled) || hasReadyCurveChain();
}

export function syncPlayButtonIcon(playback?: PreviewPlaybackState): void {
  const playAction = typeof BarItems !== 'undefined' ? (BarItems.play_animation as Action | undefined) : undefined;
  if (!playAction || typeof playAction.setIcon !== 'function') return;
  if (typeof Modes !== 'undefined' && Modes.id === PHYSICS_MODE_ID && isSupportedProject()) {
    if (playback !== undefined) {
      playAction.setIcon(playback === 'playing' ? 'pause' : 'play_arrow');
      return;
    }
    if (!hasActivePhysicsSimulation() && typeof Timeline !== 'undefined') {
      playAction.setIcon(Timeline.playing ? 'pause' : 'play_arrow');
      return;
    }
    playAction.setIcon(physicsStore.state.preview.playback === 'playing' ? 'pause' : 'play_arrow');
  }
}

function getNativeSpeedMultiplier(): number {
  if (typeof Timeline === 'undefined' || typeof Timeline.playback_speed !== 'number') return 1;
  const speed = Timeline.playback_speed / 100;
  return Number.isFinite(speed) && speed > 0 ? speed : 1;
}

/** 物理模式下禁止触发的动画/关键帧编辑动作，确保动画严格只读 */
const BLOCKED_ANIMATION_EDIT_ACTIONS = [
  'add_keyframe',
  'add_animation',
  'add_animation_controller',
  'load_animation_file',
  'import_animation',
  'add_marker',
  'delete_keyframe',
  'reverse_keyframes',
  'flip_animation',
  'mirror_animating',
  'copy_keyframe',
  'paste_keyframe',
  'keyframe_uniform',
  'timeline_graph_editor',
  'select_all_keyframes',
  'unselect_all_keyframes',
  'clear_timeline',
  'bring_up_all_animations',
  'add_all_to_timeline',
  'fold_all_animations',
  'select_effect_animator',
  'timeline_setups',
  'save_timeline_setup',
  'previous_keyframe',
  'next_keyframe'
];

export function attachNativeTimeline(): () => void {
  const restores: Array<() => void> = [];
  const physics = () => typeof Modes !== 'undefined' && Modes.id === PHYSICS_MODE_ID && isSupportedProject();
  const simActive = () => physics() && hasActivePhysicsSimulation();

  const extendCondition = (item: any) => {
    if (!item) return;
    const original = item.condition;
    const inPhysics =
      original && typeof original === 'object' ? { ...original, modes: [PHYSICS_MODE_ID] } : original;
    item.condition = () => (physics() ? Condition(inPhysics) : Condition(original));
    restores.push(() => {
      item.condition = original;
    });
  };

  const blockInPhysics = (item: any) => {
    if (!item) return;
    const original = item.condition;
    item.condition = () => (physics() ? false : Condition(original));
    restores.push(() => {
      item.condition = original;
    });
  };

  // 将原生「时间线」与「动画」面板引入物理模式（仅用于查看动画和拖动播放头），同时隐藏关键帧编辑面板
  extendCondition(Panels.timeline);
  extendCondition(Panels.animations);
  blockInPhysics(Panels.keyframe);

  // 为原生面板补充物理模式默认槽位，但不破坏已有折叠状态或写入互相打架的 sidebar_index
  const setModeSlot = (panel: Panel | undefined, pos: any) => {
    if (!panel) return;
    const prevLive = panel.mode_position_data?.[PHYSICS_MODE_ID];
    const prevDef = panel.default_configuration?.mode_positions?.[PHYSICS_MODE_ID];
    // Panel.position_data merges defaults with the user's saved layout lazily.
    // Pre-filling its live cache would skip that merge on each plugin load.
    if (panel.default_configuration) {
      if (!panel.default_configuration.mode_positions) panel.default_configuration.mode_positions = {};
      if (!panel.default_configuration.mode_positions[PHYSICS_MODE_ID]) {
        panel.default_configuration.mode_positions[PHYSICS_MODE_ID] = { ...pos };
      }
    }
    restores.push(() => {
      if (panel.mode_position_data) {
        if (prevLive) panel.mode_position_data[PHYSICS_MODE_ID] = prevLive;
        else delete panel.mode_position_data[PHYSICS_MODE_ID];
      }
      if (panel.default_configuration?.mode_positions) {
        if (prevDef) panel.default_configuration.mode_positions[PHYSICS_MODE_ID] = prevDef;
        else delete panel.default_configuration.mode_positions[PHYSICS_MODE_ID];
      }
    });
  };

  setModeSlot(Panels.timeline, {
    slot: 'bottom',
    float_position: [80, 420],
    float_size: [720, 180],
    height: 180,
    folded: false,
    fixed_height: false,
    sidebar_index: 0
  });
  setModeSlot(Panels.animations, {
    slot: 'left_bar',
    float_position: [0, 0],
    float_size: [280, 190],
    height: 190,
    folded: false,
    fixed_height: true,
    sidebar_index: 0
  });

  // 仅保留物理模式中合理的时间线查看与播放控件
  for (const id of [
    'timeline_focus',
    'jump_to_timeline_start',
    'play_animation',
    'jump_to_timeline_end',
    'slider_animation_speed',
    'looped_animation_playback',
    'set_timeline_range_start',
    'set_timeline_range_end',
    'disable_timeline_range'
  ]) {
    extendCondition(BarItems[id]);
  }

  // 彻底隐藏/禁用动画与关键帧编辑动作，确保物理模式下无法修改动画
  for (const id of BLOCKED_ANIMATION_EDIT_ACTIONS) {
    blockInPhysics(BarItems[id]);
  }

  // 拦截关键帧右键菜单与全局删除/复制/粘贴/剪切共享动作对关键帧或动画的修改
  const blockedSharedIds = ['delete', 'duplicate', 'copy', 'paste', 'cut'];
  for (const id of blockedSharedIds) {
    const action = typeof BarItems !== 'undefined' ? (BarItems[id] as any) : undefined;
    if (!action || typeof action.onClick !== 'function') continue;
    const origClick = action.onClick;
    action.onClick = function (...args: any[]) {
      if (physics()) {
        const edit=physicsStore.state.pointEdit;
        if(id==='delete'&&edit.active&&edit.mode==='seams'&&edit.selectedSeamIndex!==null){
          physicsStore.removeSelectedSeam();
          return;
        }
        const panel = typeof Prop !== 'undefined' ? Prop.active_panel : '';
        if (panel === 'timeline' || panel === 'animations' || panel === 'keyframe') {
          return;
        }
        const selectedVirtualId = physicsStore.state.selectedVirtualId;
        if (id === 'delete') {
          if (selectedVirtualId) physicsStore.deleteVirtualObject(selectedVirtualId);
          return;
        }
        if (id === 'duplicate') {
          if (selectedVirtualId) physicsStore.duplicateVirtualObject(selectedVirtualId);
          return;
        }
        return;
      }
      return origClick.apply(this, args);
    };
    restores.push(() => {
      action.onClick = origClick;
    });
  }

  // 捕获阶段阻止对时间线关键帧、动画轨道头和动画列表项右键/双击/拖拽的编辑操作，
  // 仅放行原生时间尺（#timeline_time）和动画切换点击
  let scrub: { playback: PreviewPlaybackState; project: ModelProject; resume: boolean } | null = null;

  const restartPhysicsAtCurrentTime = (nextPlayback: PreviewPlaybackState) => {
    const targetTime = Timeline.time;
    withNativeTimeline(() => {
      physicsStore.resetPreview();
      Timeline.setTime(targetTime);
      Animator.preview();
    });
    if (nextPlayback !== 'stopped') {
      physicsStore.state.preview.syncWithAnimation = true;
      physicsStore.setPreviewSpeed(getNativeSpeedMultiplier());
      physicsStore.setPlayback('paused');
      if (withNativeTimeline(() => physicsStore.seekPreview(targetTime)) && nextPlayback === 'playing') {
        physicsStore.setPlayback('playing');
      }
    }
    syncPlayButtonIcon();
  };

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    const isInRuler = (target: EventTarget | null): boolean => {
      if (!(target instanceof Element)) return false;
      if (target.closest('.tool, button, input, select')) return false;
      // Match the native drag surface. Toolbar/timestamp clicks are not drags.
      return Boolean(target.closest('#timeline_time')) &&
        !target.closest('#timeline_endbracket, #timeline_onion_skin_point, .timeline_marker');
    };

    const isBlockedTimelineEditTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof Element)) return false;
      if (target.closest('#timeline_body')) {
        return true;
      }
      if (target.closest('#timeline_endbracket')) {
        return true;
      }
      return false;
    };

    const onPointerDown = (e: Event) => {
      if (!physics()) return;
      if (e.type === 'mousedown' && (e as MouseEvent).button !== 0) return;
      if (isInRuler(e.target)) {
        if (!scrub) {
          const playback = physicsStore.state.preview.playback;
          scrub = { playback, project: Project, resume: playback === 'playing' };
          if (playback === 'playing') physicsStore.setPlayback('paused');
        }
        return;
      }
      if (isBlockedTimelineEditTarget(e.target)) {
        e.stopImmediatePropagation();
        e.preventDefault();
        if (typeof Timeline !== 'undefined' && typeof Timeline.unselect === 'function') {
          Timeline.unselect();
        }
      }
    };

    const onPointerUp = (e: Event) => {
      const pending = scrub;
      if (!pending) return;
      // Native mouseup/touchend handlers finish first. A mode/project switch
      // or a new drag invalidates this continuation by identity.
      queueMicrotask(() => {
        if (scrub !== pending) return;
        scrub = null;
        if (!physics() || Project !== pending.project) return;
        if (e.type === 'blur' || e.type === 'touchcancel') {
          delete (Timeline as any).dragging_playhead;
        }
        if (pending.resume && e.type !== 'blur' && physicsStore.state.preview.playback === 'paused') {
          physicsStore.setPlayback('playing');
        }
        syncPlayButtonIcon();
      });
    };

    const onContextOrDblClick = (e: Event) => {
      if (!physics()) return;
      const target = e.target;
      if (!(target instanceof Element)) return;
      if (target.closest('#panel_timeline #timeline_body, #panel_animations .animation, #panel_animations #animations_list')) {
        e.stopImmediatePropagation();
        e.preventDefault();
      }
    };

    document.addEventListener('mousedown', onPointerDown, true);
    document.addEventListener('touchstart', onPointerDown, { capture: true, passive: false });
    // Bubble after the native document-level release handler clears its drag.
    window.addEventListener('mouseup', onPointerUp);
    window.addEventListener('touchend', onPointerUp);
    window.addEventListener('touchcancel', onPointerUp);
    window.addEventListener('blur', onPointerUp);
    document.addEventListener('contextmenu', onContextOrDblClick, true);
    document.addEventListener('dblclick', onContextOrDblClick, true);

    restores.push(() => {
      document.removeEventListener('mousedown', onPointerDown, true);
      document.removeEventListener('touchstart', onPointerDown, true);
      window.removeEventListener('mouseup', onPointerUp);
      window.removeEventListener('touchend', onPointerUp);
      window.removeEventListener('touchcancel', onPointerUp);
      window.removeEventListener('blur', onPointerUp);
      document.removeEventListener('contextmenu', onContextOrDblClick, true);
      document.removeEventListener('dblclick', onContextOrDblClick, true);
    });
  }

  // 在物理模式下，原生时间线的播放按钮直接驱动物理模拟（自动跟随当前选中动画实时解算）
  const playAction = BarItems.play_animation as Action | undefined;
  if (playAction) {
    const originalClick = playAction.onClick;
    const originalDirectClick = playAction.click;
    const runPlay = function (this: any, event?: Event) {
      if (!simActive()) {
        return originalClick ? originalClick.call(this, event) : originalDirectClick?.call(this, event);
      }
      physicsStore.state.preview.syncWithAnimation = true;
      physicsStore.setPreviewSpeed(getNativeSpeedMultiplier());
      physicsStore.togglePlayPause();
      syncPlayButtonIcon();
    };
    if (originalClick) playAction.onClick = runPlay;
    if (originalDirectClick) playAction.click = runPlay;
    restores.push(() => {
      playAction.onClick = originalClick;
      playAction.click = originalDirectClick;
      if (typeof playAction.setIcon === 'function') {
        playAction.setIcon(typeof Timeline !== 'undefined' && Timeline.playing ? 'pause' : 'play_arrow');
      }
    });
  }

  // 在物理模式下，时间线“跳回起点”按钮重置物理模拟并回到 0 秒（若原本在播放，从 0 秒继续物理模拟）
  const startAction = BarItems.jump_to_timeline_start as Action | undefined;
  if (startAction) {
    const originalClick = startAction.onClick;
    const originalDirectClick = startAction.click;
    const runStart = function (this: any, event?: Event) {
      if (!simActive()) {
        return originalClick ? originalClick.call(this, event) : originalDirectClick?.call(this, event);
      }
      setPreviewTime(0);
      restartPhysicsAtCurrentTime(physicsStore.state.preview.playback);
    };
    if (originalClick) startAction.onClick = runStart;
    if (originalDirectClick) startAction.click = runStart;
    restores.push(() => {
      startAction.onClick = originalClick;
      startAction.click = originalDirectClick;
    });
  }

  // 上一帧只改变动画输入时间；下一帧推进一帧物理模拟。
  const backAction = BarItems.timeline_frame_back as Action | undefined;
  if (backAction) {
    const condition = backAction.condition;
    const onClick = backAction.onClick;
    backAction.condition = () => physics() || Condition(condition);
    backAction.onClick = function (...args: any[]) {
      if (!physics()) return onClick.apply(this, args);
      const panel = Prop.active_panel;
      try {
        Prop.active_panel = 'timeline';
        return onClick.apply(this, args);
      } finally {
        Prop.active_panel = panel;
      }
    };
    restores.push(() => {
      backAction.condition = condition;
      backAction.onClick = onClick;
    });
  }

  const forthAction = BarItems.timeline_frame_forth as Action | undefined;
  if (forthAction) {
    const condition = forthAction.condition;
    const onClick = forthAction.onClick;
    forthAction.condition = () => physics() || Condition(condition);
    forthAction.onClick = function (...args: any[]) {
      if (!simActive()) {
        if (physics()) {
          const panel = Prop.active_panel;
          try {
            Prop.active_panel = 'timeline';
            return onClick.apply(this, args);
          } finally {
            Prop.active_panel = panel;
          }
        }
        return onClick.apply(this, args);
      }
      physicsStore.state.preview.syncWithAnimation = true;
      physicsStore.setPreviewSpeed(getNativeSpeedMultiplier());
      physicsStore.stepPreviewFrame();
      syncPlayButtonIcon();
    };
    restores.push(() => {
      forthAction.condition = condition;
      forthAction.onClick = onClick;
    });
  }

  // 监听原生速度滑块，物理播放期间同步倍速
  const speedSlider = BarItems.slider_animation_speed as BarSlider | undefined;
  if (speedSlider && typeof speedSlider.onChange === 'function') {
    const origSpeedChange = speedSlider.onChange;
    speedSlider.onChange = function (event: Event) {
      const res = origSpeedChange.call(this, event);
      if (physics()) {
        physicsStore.setPreviewSpeed(getNativeSpeedMultiplier());
      }
      return res;
    };
    restores.push(() => {
      speedSlider.onChange = origSpeedChange;
    });
  }

  const selection = Blockbench.on('select_animation', () => {
    if (internal || !(physics() || physicsStore.state.preview.windowOpen)) return;
    const playback = scrub?.playback ?? physicsStore.state.preview.playback;
    scrub = null;
    restartPhysicsAtCurrentTime(playback);
  });

  const displayed = Blockbench.on('display_animation_frame', () => {
    if (internal) return;
    if (physicsStore.state.preview.playback === 'stopped') {
      // A complete quasi-static chain can follow a stopped playhead immediately;
      // an unrecorded chain must leave native authoring completely untouched.
      if (!simActive() || !hasReadyCurveChain()) return;
      physicsStore.state.preview.syncWithAnimation = true;
      pauseNativeTimeline();
      physicsStore.setPlayback('paused');
    }
    if (physics() || physicsStore.state.preview.windowOpen) {
      const ok = withNativeTimeline(() => physicsStore.seekPreview(Timeline.time));
      if (!ok && scrub) scrub.resume = false;
    }
  });

  // Timeline.start() still draws one native frame after timeline_play. The
  // displayed handler reapplies the live physics result to that frame too.
  const onTimelinePlay = Blockbench.on('timeline_play', () => {
    if (internal || !simActive()) return;
    pauseNativeTimeline();
    physicsStore.state.preview.syncWithAnimation = true;
    physicsStore.setPreviewSpeed(getNativeSpeedMultiplier());
    if (physicsStore.state.preview.playback !== 'playing') {
      physicsStore.setPlayback('playing');
    }
    syncPlayButtonIcon();
  });
  const onTimelinePause = Blockbench.on('timeline_pause', () => {
    if (!internal && simActive() && physicsStore.state.preview.playback !== 'stopped') {
      physicsStore.setPlayback('paused');
    }
  });
  const cancelScrub = () => { scrub = null; };
  const unselectMode = Blockbench.on('unselect_mode', cancelScrub);
  const unselectProject = Blockbench.on('unselect_project', cancelScrub);

  const modifiers = Blockbench.on('update_pressed_modifier_keys', (keys: any) => {
    if (physics()) document.getElementById('timeline_time')?.classList.toggle('holding_ctrl', keys.now.ctrl);
  });

  restores.push(
    () => selection.delete(),
    () => displayed.delete(),
    () => onTimelinePlay.delete(),
    () => onTimelinePause.delete(),
    () => unselectMode.delete(),
    () => unselectProject.delete(),
    () => modifiers.delete()
  );

  return () => {
    scrub = null;
    while (restores.length) restores.pop()!();
  };
}
