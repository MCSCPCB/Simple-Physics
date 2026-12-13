export const PLUGIN_STYLES = /* css */ `
/* ==========================================================================
   Simple Physics - 仅做布局补充，所有控件外观直接继承 Blockbench 5.x 原生样式
   ========================================================================== */

/* 物理模式下锁定原生时间线与动画列表为只读查看：禁止操作关键帧与修改动画，保留滚动查看与播放头拖动 */
body.sp_physics_mode #timeline_body_inner,
body.sp_physics_mode #timeline_body_inner *,
body.sp_physics_mode #timeline_endbracket,
body.sp_physics_mode #timeline_graph_editor {
  pointer-events: none !important;
}

body.sp_physics_mode #timeline_body .channel_head .text_button,
body.sp_physics_mode #timeline_body .animator_close_button,
body.sp_physics_mode #panel_animations .toolbar_wrapper,
body.sp_physics_mode #panel_animations .animation > .tool,
body.sp_physics_mode #panel_animations .animation > .in_list_button {
  display: none !important;
}

body.sp_physics_mode #timeline_body .keyframe {
  opacity: 0.65;
}

/* Blockbench Panel.update() keeps a fixed sidebar height even when folded.
   Let the native tab bar determine the folded height, including native panels
   and panels used as tab hosts. Floating/top/bottom sizes stay under Panel control. */
body.sp_physics_mode .sidebar > .panel_container.folded {
  flex: 0 0 auto;
  height: auto !important;
  min-height: 0;
}

/* Panel adds panel_vue_wrapper to the Vue root itself. The native grow rule
   makes that root a clipped flex column; only its child should own scrolling. */
.sp_panel_shell {
  min-width: 0;
}

/* 通用面板内边距（对齐 .panel > .form 的 8px 边距） */
.sp_panel_body {
  padding: 6px 8px 10px;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior-y: contain;
  flex: 1;
  min-height: 0;
  min-width: 0;
}

/* 对齐 Blockbench 原生 .dialog_bar.form_bar 的单行参数 */
.sp_bar {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 30px;
  margin-bottom: 6px;
}

.sp_bar > label {
  width: 84px;
  flex-shrink: 0;
  color: var(--color-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sp_bar > .sp_field {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 4px;
}

.sp_bar input.dark_bordered,
.sp_bar select.bb_select_native {
  width: 100%;
  min-width: 0;
  height: 30px;
  box-sizing: border-box;
}

/* 原生 select 在暗/亮主题下保持清晰可读 */
.sp_panel_body select,
.sp_dialog_wrap select {
  background-color: var(--color-button);
  color: var(--color-text);
  border: 1px solid var(--color-border);
  border-radius: 5px;
  height: 30px;
  padding: 0 8px;
}

/* 三轴数值行（复用 Blockbench 原生 --color-axis-x/y/z 轴色，对齐关键帧面板风格） */
.sp_vec3 {
  display: flex;
  gap: 4px;
  width: 100%;
}

.sp_vec3_item {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  background-color: var(--color-back);
  border: 1px solid var(--color-border);
  border-radius: 5px;
  overflow: hidden;
  height: 30px;
}

.sp_vec3_axis {
  width: 20px;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  font-weight: 600;
  background-color: var(--color-elevated);
  flex-shrink: 0;
}

.sp_vec3_axis.x { color: var(--color-axis-x); }
.sp_vec3_axis.y { color: var(--color-axis-y); }
.sp_vec3_axis.z { color: var(--color-axis-z); }

.sp_vec3_item input {
  width: 100%;
  min-width: 0;
  height: 28px;
  border: none;
  background: transparent;
  color: var(--color-text);
  padding: 0 5px;
}

.sp_inherited_bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 8px;
  margin-bottom: 8px;
  border-left: 2px solid var(--color-accent);
  background-color: var(--color-back);
  color: var(--color-subtle_text);
  font-size: 12px;
}

.sp_inherited_bar strong {
  color: var(--color-light);
  font-weight: 500;
}

.sp_inherited_bar button {
  height: 22px;
  line-height: 20px;
  padding: 0 8px;
  font-size: 11px;
  flex-shrink: 0;
}

/* 视口点编辑草稿：沿用原生表单控件，仅压缩布局。 */
.sp_point_edit {
  margin-bottom: 8px;
  padding: 6px;
  border: 1px solid var(--color-border);
  border-left: 2px solid var(--color-accent);
}

.sp_point_edit_header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px;
}

.sp_point_edit_header strong {
  font-weight: 500;
}

.sp_point_edit_header > span,
.sp_point_edit_hint {
  color: var(--color-subtle_text);
  font-size: 11px;
}

.sp_point_edit_hint {
  margin: 3px 0 6px;
  overflow-wrap: anywhere;
}

.sp_point_edit .sp_bar {
  min-height: 26px;
  margin-bottom: 4px;
}

.sp_point_edit .sp_bar > label {
  width: 64px;
}

.sp_point_edit .sp_bar input,
.sp_point_edit .sp_bar select {
  height: 26px;
}

.sp_point_edit .sp_action_row {
  margin-top: 6px;
}

/* 滑条 + 数值并排（复用 Blockbench 原生 input[type=range] 与 .dark_bordered） */
.sp_range_row {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
}

.sp_range_row input[type="range"] {
  flex: 1;
  min-width: 0;
}

.sp_range_row input[type="number"] {
  width: 64px;
  flex-shrink: 0;
}

/* 顶部对象物理类型切换栏（复用 Blockbench 风格分节图标条） */
.sp_component_strip {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 4px;
  margin-bottom: 8px;
}

.sp_component_btn {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  padding: 6px 4px;
  border-radius: 5px;
  background-color: var(--color-back);
  border: 1px solid var(--color-border);
  color: var(--color-subtle_text);
  cursor: pointer;
  position: relative;
}

.sp_component_btn:hover {
  color: var(--color-light);
  background-color: var(--color-elevated);
}

.sp_component_btn.selected {
  background-color: var(--color-selected);
  color: var(--color-light);
  border-color: var(--color-accent);
}

.sp_component_btn .sp_dot {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background-color: var(--color-accent);
}

.sp_component_btn i.material-icons {
  font-size: 18px;
}

.sp_component_btn span {
  font-size: 12px;
}

/* 选中分组信息栏（单行克制提示） */
.sp_group_header {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  margin-bottom: 8px;
  background-color: var(--color-back);
  border-radius: 5px;
  min-height: 32px;
}

.sp_group_header i.material-icons {
  font-size: 18px;
  color: var(--color-subtle_text);
}

.sp_group_name {
  font-weight: 600;
  color: var(--color-light);
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sp_group_meta {
  font-size: 12px;
  color: var(--color-subtle_text);
  white-space: nowrap;
}

/* 条件子参数块（对齐 Blender 子属性缩进与 Blockbench 边框令牌，避免多余折叠层） */
.sp_subblock {
  margin: 2px 0 8px 10px;
  padding: 2px 0 0 10px;
  border-left: 2px solid var(--color-border);
}

.sp_subblock > .sp_bar:last-child {
  margin-bottom: 0;
}

/* 分组折叠节（对齐 Blockbench 原生极简分隔线与小标题） */
.sp_section {
  border-top: 1px solid var(--color-border);
  margin-top: 8px;
  padding-top: 6px;
}

.sp_section_head {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  color: var(--color-subtle_text);
  cursor: pointer;
  font-size: 13px;
}

.sp_section_head:hover {
  color: var(--color-light);
}

.sp_section_head i.material-icons {
  font-size: 18px;
}

/* 空状态提示（贴近 Blockbench 面板留白风格） */
.sp_empty_note {
  padding: 18px 12px;
  text-align: center;
  color: var(--color-subtle_text);
  line-height: 1.6;
}

/* 面板列表（复用 Blockbench 原生 .animation 列表项风格） */
.sp_object_list {
  margin: -6px -8px 8px;
  border-bottom: 1px solid var(--color-border);
}

.sp_list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.sp_list_item {
  height: 34px;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 8px;
  cursor: pointer;
  border-left: 3px solid transparent;
}

.sp_list_item:hover {
  color: var(--color-light);
  background-color: rgba(255, 255, 255, 0.03);
}

.sp_list_item.selected {
  background-color: var(--color-selected);
  border-left-color: var(--color-accent);
  color: var(--color-light);
}

.sp_list_item_name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sp_list_item_sub {
  font-size: 11px;
  color: var(--color-subtle_text);
}

/* 列表操作小图标（模仿大纲与动画列表工具图标） */
.sp_tool_icon {
  width: 26px;
  height: 26px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
  color: var(--color-subtle_text);
  cursor: pointer;
}

.sp_tool_icon:hover {
  color: var(--color-light);
  background-color: var(--color-elevated);
}

.sp_tool_icon i.material-icons {
  font-size: 17px;
}

/* 面板内紧凑操作按钮行 */
.sp_action_row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 6px 0 4px;
}

.sp_action_row button {
  flex: 1 1 auto;
  min-width: 0;
  height: 26px;
  line-height: 24px;
  padding: 0 8px;
  font-size: 12px;
}

.sp_action_row button.selected {
  background: var(--color-accent);
  color: var(--color-light);
}
.sp_warn_bar {
  display: flex;
  align-items: center;
  gap: 4px;
  margin: 4px 0;
  color: var(--color-warning, #e7b86b);
  font-size: 11px;
}
.sp_warn_bar i { font-size: 15px; flex-shrink: 0; }
.sp_warn_bar span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sp_curve_enable, .sp_curve_segments, .sp_curve_reference {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.sp_curve_enable select { flex: 1; }
.sp_curve_segments { flex-wrap: wrap; font-size: 11px; }
.sp_curve_segments button { margin-left: auto; padding: 0 5px; }
.sp_curve_reference { margin: 2px 0; }
.sp_curve_reference_name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sp_curve_reference small { flex-shrink: 0; color: var(--color-subtle_text); font-size: 10px; }
.sp_curve_reference .sp_curve_error { color: var(--color-warning, #e7b86b); }
.sp_curve_reference .sp_inline_btn { flex-shrink: 0; width: 22px; height: 22px; }
.sp_curve_reference .material-icons { font-size: 15px; }

.sp_inline_btn {
  width: 26px;
  height: 26px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
  color: var(--color-subtle_text);
  cursor: pointer;
  flex-shrink: 0;
}

.sp_inline_btn:hover {
  color: var(--color-light);
  background-color: var(--color-elevated);
}

.sp_inline_btn i.material-icons {
  font-size: 16px;
}
.sp_panel_shell button.sp_fx {
  flex: 0 0 26px;
  min-width: 0;
  padding: 0;
  font-weight: bold;
  font-style: italic;
  color: var(--color-subtle_text);
}
.sp_panel_shell button.sp_fx.active {
  background: var(--color-accent);
  color: var(--color-accent_text);
}
.sp_panel_shell button.sp_fx_value {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-align: left;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.sp_bar.sp_fx_input > label { width: 60%; }

/* 布料选边钉固（简洁 4 边 + 顶两角勾选网格） */
.sp_pin_grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 4px;
  margin-bottom: 6px;
}

.sp_pin_toggle {
  height: 28px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 5px;
  background-color: var(--color-back);
  border: 1px solid var(--color-border);
  color: var(--color-subtle_text);
  cursor: pointer;
  font-size: 12px;
}

.sp_pin_toggle.active {
  background-color: var(--color-selected);
  border-color: var(--color-accent);
  color: var(--color-light);
}

/* 碰撞集合 1~8 格 */
.sp_bar > .sp_coll_row {
  display: grid;
  grid-template-columns: repeat(8, minmax(0, 1fr));
  gap: 3px;
  width: 100%;
}

.sp_coll_cell {
  height: 26px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
  background-color: var(--color-back);
  border: 1px solid var(--color-border);
  color: var(--color-subtle_text);
  cursor: pointer;
  font-size: 12px;
}

.sp_coll_cell.active {
  background-color: var(--color-accent);
  border-color: var(--color-accent);
  color: var(--color-accent_text);
}

/* 物理预览窗口 */
#simple_physics_preview_dialog {
  min-width: 480px;
  min-height: 320px;
}

#simple_physics_preview_dialog .dialog_content {
  display: flex;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

#simple_physics_preview_dialog .dialog_content > div {
  display: flex;
  flex: 1;
  min-height: 0;
  min-width: 0;
}

.sp_preview_wrap {
  display: flex;
  flex-direction: column;
  height: 520px;
  flex: 1;
  min-height: 0;
  max-height: 100%;
  gap: 8px;
}

.sp_preview_bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 8px;
  background-color: var(--color-ui);
  border: 1px solid var(--color-border);
  border-radius: 5px;
}

.sp_preview_stage {
  flex: 1;
  min-height: 0;
  display: flex;
  gap: 8px;
}

.sp_preview_viewport {
  flex: 1;
  min-width: 0;
  position: relative;
  background-color: var(--color-back);
  border: 1px solid var(--color-border);
  border-radius: 5px;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}

.sp_preview_layers {
  width: 190px;
  flex-shrink: 0;
  background-color: var(--color-ui);
  border: 1px solid var(--color-border);
  border-radius: 5px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.sp_preview_layers_title {
  padding: 6px 10px;
  border-bottom: 1px solid var(--color-border);
  color: var(--color-light);
  font-weight: 600;
}

.sp_preview_layers_body {
  flex: 1;
  overflow-y: auto;
  padding: 6px 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.sp_layer_row {
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: 26px;
  cursor: pointer;
}

/* 原生面板顶部工具栏容器微调 */
.sp_panel_toolbar {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 2px;
  padding: 2px 6px;
  border-bottom: 1px solid var(--color-border);
  min-height: 32px;
}

/* 弹窗选项卡片（遵循 Blockbench 原生 dark_bordered 与 --color-selected） */
.sp_import_grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 8px;
  margin: 8px 0;
}

.sp_import_option {
  padding: 10px 12px;
  border-radius: 5px;
  background-color: var(--color-back);
  border: 1px solid var(--color-border);
  cursor: pointer;
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.sp_import_option:hover {
  background-color: var(--color-selected);
  border-color: var(--color-accent);
  color: var(--color-light);
}

.sp_import_option i.material-icons {
  font-size: 22px;
  color: var(--color-accent);
  margin-top: 1px;
}

.sp_import_option_title {
  font-weight: 600;
  color: var(--color-light);
  margin-bottom: 2px;
}

.sp_import_option_desc {
  font-size: 12px;
  color: var(--color-subtle_text);
  line-height: 1.4;
}
`;
