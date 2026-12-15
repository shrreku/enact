import { defineConfig } from 'vite';
export default defineConfig({
  root: 'web',
  server: { port: 5175, host: '127.0.0.1', proxy: { '/api': { target: 'http://127.0.0.1:8787', changeOrigin: true } } },
  build: { outDir: '../dist', emptyOutDir: true },
});
