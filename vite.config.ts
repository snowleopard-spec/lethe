import { defineConfig, type Plugin } from 'vite';

/** The dev server injects inline styles for hot reload, which the CSP forbids; drop the meta tag in dev only. */
const devOnlyNoCsp: Plugin = {
  name: 'lethe-dev-no-csp',
  apply: 'serve',
  transformIndexHtml: (html) => html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, ''),
};

export default defineConfig({
  base: '/',
  plugins: [devOnlyNoCsp],
  build: {
    target: 'esnext',
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    assetsInlineLimit: 0, // never inline assets as data: URIs into JS/CSS
    chunkSizeWarningLimit: 4000,
  },
  worker: { format: 'es' },
  server: { host: '127.0.0.1', port: 5173 },
  preview: { host: '127.0.0.1', port: 4173 },
});
