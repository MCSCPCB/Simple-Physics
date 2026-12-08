import esbuild from 'esbuild';
import process from 'node:process';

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
    js: '// Simple Physics - Blockbench 5.x 基岩版实体物理插件（前端交互空壳）'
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
