/**
 * 类型安全的 Vue 2 组件选项定义辅助函数。
 * 运行时原样返回纯配置对象（符合 Blockbench Panel/Dialog 内部的 new Vue(component) 调用方式），
 * 同时保留 TypeScript 中 data / computed / methods 的 this 推断。
 */
export function defineVueComponent<
  Data = Record<string, any>,
  Methods = Record<string, any>,
  Computed = Record<string, any>
>(options: {
  name?: string;
  template: string;
  data?: (this: Vue) => Data;
  computed?: { [K in keyof Computed]: (this: Vue & Data & Methods & Computed) => Computed[K] };
  watch?: Record<string, (this: Vue & Data & Methods & Computed, val: any, oldVal: any) => void>;
  methods?: Methods & ThisType<Vue & Data & Methods & Computed>;
  mounted?: (this: Vue & Data & Methods & Computed) => void;
  beforeDestroy?: (this: Vue & Data & Methods & Computed) => void;
}): Vue.Component {
  return options as unknown as Vue.Component;
}
