import { getPhysicsPreviewHook } from '../hooks/preview';
import { physicsStore } from '../state/store';
import { defaultPhysicsFileName } from './package-dialogs';
import { validateGifOptions, type GifExportOptions } from '../runtime/gif-export';

export function openGifExportDialog(): void {
  const project = physicsStore.getCurrentProjectKey();
  const error = (e: unknown) => Blockbench.showMessageBox({
    title: '导出 GIF', message: e instanceof Error ? e.message : String(e), icon: 'error'
  });
  new Dialog({
    id: 'simple_physics_gif_dialog', title: '导出 GIF', icon: 'gif_box', width: 440,
    buttons: ['导出 GIF', '取消'],
    form: {
      name: { label: '文件名', type: 'text', value: defaultPhysicsFileName() },
      duration: { label: '时长（秒）', type: 'number', min: .2, max: 30, step: .1,
        value: Math.max(.2, Math.min(30, Animator.selected?.length || 3)) },
      fps: { label: '帧率', type: 'select', options: {10:'10',15:'15',20:'20',30:'30'}, value:'20' },
      resolution: { label: '分辨率（长边）', type: 'select', options: {480:'480',640:'640',800:'800'}, value:'480' },
      loop: { label: '循环播放', type: 'checkbox', value: true }
    },
    onConfirm(values) {
      try {
        if (physicsStore.getCurrentProjectKey() !== project) throw new Error('项目已切换，请重新打开导出窗口。');
        const options: GifExportOptions = {
          name: String(values.name ?? '').trim() || defaultPhysicsFileName(),
          duration: Number(values.duration), fps: Number(values.fps),
          resolution: Number(values.resolution), loop: Boolean(values.loop)
        };
        validateGifOptions(options);
        const hook = getPhysicsPreviewHook();
        if (!hook.exportGif) throw new Error('物理预览尚未初始化。');
        void hook.exportGif(options).catch(error);
      } catch (e) { error(e); return false; }
    }
  }).show();
}
