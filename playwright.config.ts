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
    command: 'python3 serve/serve.py --root dist --port 8766',
    url: 'http://127.0.0.1:8766/',
    reuseExistingServer: false,
    timeout: 30_000,
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
});
