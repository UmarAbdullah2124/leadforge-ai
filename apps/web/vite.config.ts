import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('.', import.meta.url));
const envDir = fileURLToPath(new URL('../..', import.meta.url));
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, envDir, '');
  const target = 'http://127.0.0.1:' + (env.PORT || '4000');
  return { root, envDir, plugins: [react(), tailwindcss()],
    server: { port: Number(env.WEB_PORT || '5173'), strictPort: true, proxy: { '/api': target, '/auth': target } },
    build: { outDir: 'dist', rollupOptions: { output: { manualChunks(moduleId) {
      const path = moduleId.replaceAll('\\','/');
      if (path.includes('/node_modules/@supabase/')) return 'supabase';
      if (path.includes('/node_modules/@tanstack/')) return 'query';
      if (/\/node_modules\/(recharts|d3-[^/]+|victory-vendor)\//.test(path)) return 'charts';
    } } } } };
});
