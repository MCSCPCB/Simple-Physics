import type {
  PhysicsProjectDocument,
  PreviewDisplayOptions,
  PreviewPlaybackState
} from '../types/physics';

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
  /** 留空预览窗口内的画布挂载 DOM 容器（你可以在里面挂 Three.js / WebGL / Canvas） */
  container: HTMLElement | null;
  /** 当前展示图层规范开关 */
  display: PreviewDisplayOptions;
  /** 当前文档配置（按需自行读取或替换） */
  document: PhysicsProjectDocument;
}

/**
 * 业务接入接口：实时物理预览
 *
 * 当前为空壳实现，所有 UI 按钮、独立预览空窗口、显示图层开关、播放控制条均已接通到这里。
 * 你后续只需要填充下方方法，无需修改任何界面代码。
 */
export interface IPhysicsPreviewHook {
  /** 独立预览窗口打开或物理模式激活时触发 */
  onMount(ctx: PreviewMountContext): void;
  /** 独立预览窗口关闭或退出物理模式时触发 */
  onUnmount(target: PreviewMountTarget): void;
  /** 预览容器尺寸变化时触发 */
  onResize(target: PreviewMountTarget, width: number, height: number): void;
  /** 播放 / 暂停 / 停止状态切换时触发 */
  onPlaybackChange(state: PreviewPlaybackState, speed: number): void;
  /** 单步前进一帧时触发 */
  onStepFrame(frame: number): void;
  /** 重置物理状态到初始姿势时触发 */
  onReset(): void;
  /** 预览窗口显示图层开关变化时触发（规定好应显示/隐藏哪些可视化元素） */
  onDisplayOptionsChange(display: PreviewDisplayOptions): void;
  /** 用户点击快捷测试扰动按钮时触发（摇晃/阵风/释放下落/冲击） */
  onTriggerTestImpulse(kind: PreviewTestImpulseKind): void;
  /** 任意物理参数、虚拟对象或物理世界配置变更时触发 */
  onDocumentUpdated(document: PhysicsProjectDocument): void;
}

/**
 * 默认留空实现（直接在此处填写你的预览实现，或通过 setPhysicsPreviewHook 替换）
 */
export const defaultPhysicsPreviewHook: IPhysicsPreviewHook = {
  onMount(_ctx) {
    // TODO: 在此挂载你的实时物理预览渲染器
  },
  onUnmount(_target) {
    // TODO: 在此释放预览渲染资源与事件监听
  },
  onResize(_target, _width, _height) {
    // TODO: 在此同步预览画布与相机宽高比
  },
  onPlaybackChange(_state, _speed) {
    // TODO: 在此控制物理预览循环播放 / 暂停 / 停止
  },
  onStepFrame(_frame) {
    // TODO: 在此推进单步预览模拟
  },
  onReset() {
    // TODO: 在此重置物理模拟状态
  },
  onDisplayOptionsChange(_display) {
    // TODO: 根据 display 开关控制模型、布料小块、碰撞体、约束、力场、钉固区、虚拟地面、调试矢量的可见性
  },
  onTriggerTestImpulse(_kind) {
    // TODO: 在此给预览场景施加一个测试扰动
  },
  onDocumentUpdated(_document) {
    // TODO: 在此响应参数面板的最新物理配置变更
  }
};

let activePreviewHook: IPhysicsPreviewHook = defaultPhysicsPreviewHook;

export function getPhysicsPreviewHook(): IPhysicsPreviewHook {
  return activePreviewHook;
}

export function setPhysicsPreviewHook(hook: IPhysicsPreviewHook): void {
  activePreviewHook = hook;
}
