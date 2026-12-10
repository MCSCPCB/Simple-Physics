# Simple Physics（Blockbench 5.x Bedrock 版实体物理插件前端空壳）

对齐 Blockbench 5.x 原生 UI 规范、官方中文用语及动画模式三栏布局习惯，参考 Blender 物理工作流设计的插件前端交互空壳（兼容桌面版与网页版，仅在新版 Bedrock 版实体 `bedrock` 格式下启用）。

## 布局结构（进入顶部「物理模式」后自动切换）

- **左侧栏**：原生 `动画`（上，选择参考动画）+ `物理对象`（中，力场 / 刚体约束 / 钉固区域）+ `物理世界`（下，重力 / 平面与地形面 / 求解器 / 资源包来源）
- **右侧栏**：原生 `大纲`（上，按分组选择）+ `物理属性`（下，当前选中分组的刚体 / 布料 / 软体 / 碰撞）
- **底部栏**：原生 `时间线`（唯一时间线，播放时自动随当前动画解算物理；物理模式下不编辑骨骼关键帧）
- **菜单入口**：`文件 → 导入`（导入资源包 / 导入物理配置）、`文件 → 导出`（导出物理包 / 导出物理配置）；进入物理模式后顶栏显示上下文 `物理` 菜单

## 打包与加载

```bash
# 类型检查
node node_modules/typescript/bin/tsc --noEmit

# 打包单文件插件 -> dist/simple_physics.js
node esbuild.config.mjs
```

在 Blockbench 桌面版或网页版中，通过 **文件 → 插件 → 从文件加载插件** 选择 `dist/simple_physics.js` 即可。

## 业务代码留空位置（只需编辑这 3 个文件）

- `src/hooks/preview.ts`：独立物理预览窗口与主视口渲染、播放控制、8 项预览显示图层开关
- `src/hooks/package-io.ts`：整包导入（文件夹 / `.mcpack` / `.mcaddon` / `.zip`）与导出（`.mcpack` / `.zip`）
- `src/hooks/config-storage.ts`：保存/打开 `.bbmodel` 自动附带存取物理配置文件
