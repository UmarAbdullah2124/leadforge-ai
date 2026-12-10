import { copyFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'esbuild';

await build({
  entryPoints: {
    http: 'apps/api/src/vercel-http.ts',
    worker: 'apps/worker/src/vercel-handler.ts',
    'work-tick': 'apps/api/src/vercel-tick.ts',
  },
  alias: { '@leadforge/shared': resolve('packages/shared/src/index.ts') },
  outdir: 'dist/vercel',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  packages: 'external',
  sourcemap: true,
});
await copyFile('apps/api/src/openapi.json', 'dist/vercel/openapi.json');
