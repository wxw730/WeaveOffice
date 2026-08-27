import { defineConfig } from '@playwright/test'

const isContinuousIntegration = Boolean(process.env.CI)

export default defineConfig({
  testDir: './e2e',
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
      command: 'node_modules/.bin/tsx server/collaboration-server.ts',
      env: {
        ...process.env,
        HOST: '127.0.0.1',
        PORT: '1234',
      },
      reuseExistingServer: !isContinuousIntegration,
      timeout: 120_000,
      url: 'http://127.0.0.1:1234/health',
    },
    {
      command:
        'node_modules/.bin/vite --host 127.0.0.1 --port 4173 --mode test',
      env: {
        ...process.env,
        VITE_ENABLE_E2E_DRIVER: 'true',
      },
      reuseExistingServer: !isContinuousIntegration,
      timeout: 120_000,
      url: 'http://127.0.0.1:4173',
    },
  ],
})
