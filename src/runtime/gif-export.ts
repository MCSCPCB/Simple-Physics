export interface GifExportOptions {
  name: string;
  duration: number;
  fps: number;
  resolution: number;
  loop: boolean;
}

export function validateGifOptions(options: GifExportOptions): void {
  if (!Number.isFinite(options.duration) || options.duration < .2 || options.duration > 30)
    throw new Error('GIF 时长须为 0.2–30 秒。');
  if (![10, 15, 20, 30].includes(options.fps)) throw new Error('请选择 10、15、20 或 30 FPS。');
  if (![480, 640, 800].includes(options.resolution)) throw new Error('请选择有效的 GIF 分辨率。');
}

/** Stream frames into the built-in encoder; never retain a sequence of full RGBA canvases. */
export async function encodePhysicsGif(options: GifExportOptions, viewport: Preview,
  renderFrame: (time: number) => void, check: () => void = () => {}): Promise<Uint8Array> {
  validateGifOptions(options);
  if (typeof GIFEnc === 'undefined') throw new Error('当前 Blockbench 未提供 GIF 编码器。');
  const canvas = document.createElement('canvas');
  const scale = options.resolution / Math.max(1, viewport.canvas.width, viewport.canvas.height);
  canvas.width = Math.max(1, Math.round(viewport.canvas.width * scale));
  canvas.height = Math.max(1, Math.round(viewport.canvas.height * scale));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('无法读取 GIF 画布。');
  const encoder = GIFEnc.GIFEncoder(), frames = Math.ceil(options.duration * options.fps);
  try {
    for (let frame = 0; frame < frames; frame++) {
      check();
      renderFrame(frame / options.fps);
      // WebGL buffers must be copied immediately after render(), before yielding.
      viewport.render();
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(viewport.canvas, 0, 0, canvas.width, canvas.height);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      const palette = GIFEnc.quantize(pixels, 256, { format: 'rgba4444', oneBitAlpha: true });
      const indexed = GIFEnc.applyPalette(pixels, palette, 'rgba4444');
      const transparentIndex = palette.findIndex((color: number[]) => color[3] === 0);
      // GIF has 10 ms ticks; distribute rounding error instead of accelerating 15/30 FPS.
      const delay = (Math.round((frame + 1) * 100 / options.fps) - Math.round(frame * 100 / options.fps)) * 10;
      encoder.writeFrame(indexed, canvas.width, canvas.height, {
        palette, delay, repeat: options.loop ? 0 : -1, dispose: 2,
        transparent: transparentIndex >= 0, transparentIndex: Math.max(0, transparentIndex)
      });
      Blockbench.setProgress((frame + 1) / frames);
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
    check();
    encoder.finish();
    return encoder.bytes();
  } finally {
    canvas.width = canvas.height = 1;
    Blockbench.setProgress(0);
  }
}
// blockbench-types 5.2's generated libs.d.ts does not expose this global to tsc.
// Match the built-in gifenc API without bundling a second encoder.
declare const GIFEnc: {
  GIFEncoder(): {
    writeFrame(index: Uint8Array, width: number, height: number, options: {
      palette: number[][]; delay: number; repeat: number; dispose: number;
      transparent: boolean; transparentIndex: number
    }): void;
    finish(): void;
    bytes(): Uint8Array;
  };
  quantize(data: Uint8ClampedArray, colors: number, options: {format:string;oneBitAlpha:boolean}): number[][];
  applyPalette(data: Uint8ClampedArray, palette: number[][], format: string): Uint8Array;
};
