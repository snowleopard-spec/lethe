import { defineConfig } from '@playwright/test';

// e2e runs against the production build, served by the real serve/serve.py (CSP header included).
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 180_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: 'http://127.0.0.1:8766', acceptDownloads: true, viewport: { width: 1440, height: 900 } },
  webServer: {
    // /usr/bin/python3: Homebrew's Python 3.15.1 HTTP server hangs (PROGRESS.md).
    command: '/usr/bin/python3 serve/serve.py --root dist --port 8766',
    url: 'http://127.0.0.1:8766/',
    reuseExistingServer: false,
    timeout: 30_000,
  },
  // SPEC_B B6.2: WebKit stands in for the app's WKWebView (close, not identical; downloads differ).
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
});
