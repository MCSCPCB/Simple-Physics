import esbuild from 'esbuild';
import process from 'node:process';
import { readFileSync } from 'node:fs';

const isWatch = process.argv.includes('--watch');

/** @type {import('esbuild').BuildOptions} */
const buildOptions = {
  entryPoints: ['src/index.ts'],
  outfile: 'dist/simple_physics.js',
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2020'],
  charset: 'utf8',
  sourcemap: false,
  minify: false,
  banner: {
    js: '// Simple Physics - Blockbench 5.x 基岩版 Molang 物理插件\n/*!\n'
      + readFileSync(new URL('./src/runtime/TEN_MINUTE_PHYSICS_LICENSE.txt', import.meta.url), 'utf8') + '\n*/'
  },
  logLevel: 'info'
};

if (isWatch) {
  const ctx = await esbuild.context(buildOptions);
  await ctx.watch();
  console.log('[Simple Physics] 监听模式已启动，输出路径: dist/simple_physics.js');
} else {
  await esbuild.build(buildOptions);
}
