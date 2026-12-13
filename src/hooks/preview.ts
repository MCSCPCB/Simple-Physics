import type {
  PhysicsProjectDocument,
  PreviewDisplayOptions,
  PreviewPlaybackState
} from '../types/physics';
import type { BakeOptions, BakedAnimation } from '../runtime/bake';

/**
 * 物理预览挂载目标
 * - modal_window: 独立弹出的物理预览窗口画布容器
 * - main_viewport: Blockbench 原生主 3D 视口（切入“物理”模式时联动）
 */
export type PreviewMountTarget = 'modal_window' | 'main_viewport';

/**
 * 测试扰动类型（预览栏上的快捷测试外力按钮）
 */
export type PreviewTestImpulseKind = 'shake' | 'wind_gust' | 'drop' | 'explode';

export interface PreviewMountContext {
  target: PreviewMountTarget;
  /** 独立预览窗口中的原生 Preview 容器。 */
  container: HTMLElement | null;
  /** 当前展示图层规范开关 */
  display: PreviewDisplayOptions;
  /** 当前文档配置（按需自行读取或替换） */
  document: PhysicsProjectDocument;
}

/**
 * 业务接入接口：实时物理预览
 *
 * 由 runtime/preview.ts 实现。播放和单步共享 onAdvance；渲染器不另开求解时钟。
 */
export interface IPhysicsPreviewHook {
  getInput?(key:string):number|undefined;
  setInput?(key:string,value:number):boolean;
  getCurveChainDiagnostics?():import('../types/physics').CurveChainDiagnostics[];
  getClothWarnings?(groupUuid:string):string[];
  exportGif?(options:import('../runtime/gif-export').GifExportOptions):Promise<void>;
  /** 唯一的模拟推进入口：固定时间步，播放与单步共用。 */
  onAdvance(dt: number, render?: boolean): void;
  /** Restore/recompute a fixed-step simulation state at the chosen time. */
  onSeek(time: number): void | Promise<void>;
  /** 独立预览窗口打开或物理模式激活时触发 */
  onMount(ctx: PreviewMountContext): void;
  /** 独立预览窗口关闭或退出物理模式时触发 */
  onUnmount(target: PreviewMountTarget): void;
  /** 预览容器尺寸变化时触发 */
  onResize(target: PreviewMountTarget, width: number, height: number): void;
  /** 播放 / 暂停 / 停止状态切换时触发 */
  onPlaybackChange(state: PreviewPlaybackState, speed: number): void;
  /** 重置物理状态到初始姿势时触发 */
  onReset(): void;
  /** 预览窗口显示图层开关变化时触发（规定好应显示/隐藏哪些可视化元素） */
  onDisplayOptionsChange(display: PreviewDisplayOptions): void;
  /** 用户点击快捷测试扰动按钮时触发（摇晃/阵风/释放下落/冲击） */
  onTriggerTestImpulse(kind: PreviewTestImpulseKind): void;
  /** 任意物理参数、虚拟对象或物理世界配置变更时触发 */
  onDocumentUpdated(document: PhysicsProjectDocument): void;
  /** Selection only redraws editing helpers, preserving the running solver. */
  onSelectionChange?(): void;
  /** Transient point drafts/highlights only; no solver reset or document transaction. */
  onPointEditChanged?(): void;
  onViewportHover?(event:PointerEvent):void;
  onViewportKeyDown?(event:KeyboardEvent):boolean;
  onViewportContextMenu?(event:MouseEvent):boolean;
  bake?(options:BakeOptions):Promise<BakedAnimation>;
  captureCurrentPose?():BakedAnimation;
  referencePoints?(groupUuid:string):Array<{key:string;position:[number,number,number]}>;
}

/**
 * 生命周期尚未挂载时允许重置/清理；执行模拟须先注册运行模块。
 */
export const defaultPhysicsPreviewHook: IPhysicsPreviewHook = {
  onAdvance() { throw new Error('物理预览尚未初始化。'); },
  onSeek() { throw new Error('物理预览尚未初始化。'); },
  onMount() {},
  onUnmount() {},
  onResize() {},
  onPlaybackChange(state) { if (state === 'playing') throw new Error('物理预览尚未初始化。'); },
  onReset() {},
  onDisplayOptionsChange() {},
  onTriggerTestImpulse() { throw new Error('物理预览尚未初始化。'); },
  onDocumentUpdated() {},
  onPointEditChanged() {},
  onViewportHover() {},
  onViewportContextMenu() { return false; },
  onViewportKeyDown() { return false; }
};

let activePreviewHook: IPhysicsPreviewHook = defaultPhysicsPreviewHook;

export function getPhysicsPreviewHook(): IPhysicsPreviewHook {
  return activePreviewHook;
}

export function setPhysicsPreviewHook(hook: IPhysicsPreviewHook): void {
  activePreviewHook = hook;
}
