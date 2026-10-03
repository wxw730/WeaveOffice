import { defineConfig } from '@playwright/test'

// Real editors and WS with per-test in-memory auth. No user database is changed.
export default defineConfig({
  testDir: './e2e', testMatch: 'access-refresh.spec.ts',
  outputDir: 'test-results/access-refresh', workers: 1, retries: 0,
  timeout: 90_000, expect: { timeout: 15_000 }, reporter: [['list']],
  use: { baseURL: 'http://127.0.0.1:4473', browserName: 'chromium', channel: 'chrome',
    screenshot: 'only-on-failure', trace: 'retain-on-failure' },
  webServer: {
    command: 'node_modules/.bin/vite --config apps/web/vite.config.ts --host 127.0.0.1 --port 4473 --mode auth-e2e',
    env: { ...process.env, VITE_DISABLE_AUTH: 'false', VITE_ENABLE_E2E_DRIVER: 'true' },
    reuseExistingServer: false, timeout: 120_000, url: 'http://127.0.0.1:4473',
  },
})
