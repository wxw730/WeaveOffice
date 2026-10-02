import { defineConfig } from '@playwright/test'

// Run after a production build with the optional test driver enabled.
// API responses are mocked; collaboration is a real isolated local WebSocket.
export default defineConfig({
  testDir: './e2e/mobile-production',
  outputDir: 'test-results/mobile-production',
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:4174',
    browserName: 'chromium',
    channel: process.env.CI ? undefined : 'chrome',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  webServer: [
    {
      command: 'node_modules/.bin/tsx apps/collaboration/src/main.ts',
      env: { ...process.env, HOST: '127.0.0.1', PORT: '1236' },
      reuseExistingServer: false,
      timeout: 120_000,
      url: 'http://127.0.0.1:1236/health',
    },
    {
      command: 'node_modules/.bin/vite preview --config apps/web/vite.config.ts --host 127.0.0.1 --port 4174',
      reuseExistingServer: false,
      timeout: 120_000,
      url: 'http://127.0.0.1:4174',
    },
  ],
})
