import { build } from 'esbuild';
import Module from 'node:module';
import path from 'node:path';

const entry = process.argv[2] ?? 'tests/runtime.test.ts';
const result = await build({ entryPoints: [entry], bundle: true,
  platform: 'node', target: 'node24', format: 'cjs', write: false, logLevel: 'silent' });
const filename = path.resolve('tests/runtime.test.cjs');
const compiled = new Module(filename);
compiled.filename = filename;
compiled.paths = Module._nodeModulePaths(process.cwd());
compiled._compile(result.outputFiles[0].text, filename);
