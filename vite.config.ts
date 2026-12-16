import { defineConfig, type Plugin } from 'vite';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/** Version shown in the help dialog: package version + short git commit (+ ".dirty" if uncommitted). */
function versionStamp(): string {
  const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };
  try {
    const sha = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
    const dirty = execSync('git status --porcelain', { encoding: 'utf8' }).trim() ? '.dirty' : '';
    return `${pkg.version}+${sha}${dirty}`;
  } catch {
    return `${pkg.version}+unknown`;
  }
}

/** The dev server injects inline styles for hot reload, which the CSP forbids; drop the meta tag in dev only. */
const devOnlyNoCsp: Plugin = {
  name: 'lethe-dev-no-csp',
  apply: 'serve',
  transformIndexHtml: (html) => html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, ''),
};

export default defineConfig({
  base: '/',
  define: { __LETHE_VERSION__: JSON.stringify(versionStamp()) },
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
