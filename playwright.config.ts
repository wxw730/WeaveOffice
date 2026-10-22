import { defineConfig } from '@playwright/test'

const isContinuousIntegration = Boolean(process.env.CI)

export default defineConfig({
  testDir: './e2e',
  testIgnore: ['**/mobile-production/**', '**/access-refresh.spec.ts', '**/host-login/**'],
  outputDir: 'test-results',
  fullyParallel: false,
  workers: 1,
  retries: isContinuousIntegration ? 1 : 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: 'playwright-report' }],
  ],
  use: {
    baseURL: 'http://127.0.0.1:4173',
    browserName: 'chromium',
    channel: isContinuousIntegration ? undefined : 'chrome',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    viewport: { width: 1440, height: 960 },
  },
  webServer: [
    {
      command: 'node_modules/.bin/tsx apps/collaboration/src/main.ts',
      env: {
        ...process.env,
        HOST: '127.0.0.1',
        PORT: '1236',
      },
      reuseExistingServer: false,
      timeout: 120_000,
      url: 'http://127.0.0.1:1236/health',
    },
    {
      command:
        'node_modules/.bin/vite --config apps/web/vite.config.ts --host 127.0.0.1 --port 4173 --mode test',
      env: {
        ...process.env,
        VITE_DISABLE_AUTH: 'true',
        VITE_ENABLE_E2E_DRIVER: 'true',
        VITE_COLLABORATION_PROXY_TARGET: 'ws://127.0.0.1:1236',
      },
      reuseExistingServer: false,
      timeout: 120_000,
      url: 'http://127.0.0.1:4173',
    },
  ],
})
