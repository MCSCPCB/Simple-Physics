/**
 * UI 与运行模块的接口。index.ts 在插件加载时注册 runtime/preview 和
 * io/package-runtime；配置存储使用同步的 bbmodel 保存事件。
 */
export * from './preview';
export * from './package-io';
export * from './config-storage';
