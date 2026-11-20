import { defineConfig } from '@playwright/test'

// Real editor/UI and isolated WebSocket; business identity/access HTTP is mocked.
export default defineConfig({
  testDir: './e2e', testMatch: 'employee-row-protection.spec.ts',
  outputDir: 'test-results/employee-protection', workers: 1, retries: 0,
  timeout: 90_000, expect: { timeout: 15_000 }, reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:4180', browserName: 'chromium', channel: process.env.CI ? undefined : 'chrome',
    viewport: { width: 1440, height: 960 }, screenshot: 'only-on-failure', trace: 'retain-on-failure',
  },
  webServer: [
    {
      command: 'node_modules/.bin/tsx apps/collaboration/src/main.ts',
      env: { ...process.env, HOST: '127.0.0.1', PORT: '1236' },
      reuseExistingServer: false, timeout: 120_000, url: 'http://127.0.0.1:1236/health',
    },
    {
      command: 'node_modules/.bin/vite --config apps/web/vite.config.ts --host 127.0.0.1 --port 4180 --mode test',
      env: { ...process.env, VITE_DISABLE_AUTH: 'false', VITE_ENABLE_E2E_DRIVER: 'true', VITE_COLLABORATION_PROXY_TARGET: 'ws://127.0.0.1:1236' },
      reuseExistingServer: false, timeout: 120_000, url: 'http://127.0.0.1:4180',
    },
  ],
})
