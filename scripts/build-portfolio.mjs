import { copyFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'esbuild';

await build({
  entryPoints: { api: 'apps/api/src/server.ts', worker: 'apps/worker/src/worker.ts' },
  alias: { '@leadforge/shared': resolve('packages/shared/src/index.ts') },
  outdir: 'dist/portfolio',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  packages: 'external',
  sourcemap: true,
});
await copyFile('apps/api/src/openapi.json', 'dist/portfolio/openapi.json');
