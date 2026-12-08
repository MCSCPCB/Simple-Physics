/**
 * Simple Physics 业务代码接入总入口
 *
 * 你后续实现业务时，只需要编辑同目录下的 3 个文件（或在外部注册覆盖）：
 * 1. preview.ts        -> 独立物理预览窗口与视口渲染、图层显示、播放控制
 * 2. package-io.ts     -> 整包导入（文件夹/zip/mcpack/mcaddon）与导出（mcpack/zip）
 * 3. config-storage.ts -> 随 .bbmodel 自动附带保存/读取物理配置文件
 */
export * from './preview';
export * from './package-io';
export * from './config-storage';
