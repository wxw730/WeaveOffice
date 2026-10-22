import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e/host-login',
  outputDir: 'test-results/host-login',
  workers: 1,
  retries: 0,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:4373',
    browserName: 'chromium',
    channel: process.env.CI ? undefined : 'chrome',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node_modules/.bin/vite --config apps/web/vite.config.ts --host 127.0.0.1 --port 4373 --mode host-login-e2e',
    env: { ...process.env, VITE_DISABLE_AUTH: 'false', VITE_ENABLE_E2E_DRIVER: 'false' },
    reuseExistingServer: false,
    timeout: 120_000,
    url: 'http://127.0.0.1:4373',
  },
})
