import { defineConfig } from 'vite';
export default defineConfig({ root: __dirname, base: './', build: { target: 'esnext', outDir: 'dist', emptyOutDir: true }, worker: { format: 'es' } });
