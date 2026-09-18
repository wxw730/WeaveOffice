import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  outputDir: 'test-results/production',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:4183',
    browserName: 'chromium',
    channel: 'chrome',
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
        PORT: '1238',
      },
      reuseExistingServer: false,
      timeout: 120_000,
      url: 'http://127.0.0.1:1238/health',
    },
    {
      command:
        'node_modules/.bin/vite preview --config apps/web/vite.config.ts --host 127.0.0.1 --port 4183 --mode test',
      env: {
        ...process.env,
        VITE_COLLABORATION_PROXY_TARGET: 'ws://127.0.0.1:1238',
      },
      reuseExistingServer: false,
      timeout: 120_000,
      url: 'http://127.0.0.1:4183',
    },
  ],
})
