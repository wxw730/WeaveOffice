import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  testMatch: 'authentication.spec.ts',
  outputDir: 'test-results/authentication',
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:4273',
    browserName: 'chromium',
    channel: 'chrome',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  webServer: [
    {
      command: 'node --env-file=.env --import tsx apps/api/src/main.ts',
      env: {
        ...process.env,
        API_HOST: '127.0.0.1',
        API_PORT: '3100',
        COLLABORATION_INTERNAL_URL: 'http://127.0.0.1:1334',
      },
      reuseExistingServer: false,
      timeout: 120_000,
      url: 'http://127.0.0.1:3100/ready',
    },
    {
      command:
        'node --env-file=.env --import tsx apps/collaboration/src/main.ts',
      env: { ...process.env, HOST: '127.0.0.1', PORT: '1334' },
      reuseExistingServer: false,
      timeout: 120_000,
      url: 'http://127.0.0.1:1334/health',
    },
    {
      command:
        'node_modules/.bin/vite --config apps/web/vite.config.ts --host 127.0.0.1 --port 4273 --mode auth-e2e',
      env: {
        ...process.env,
        VITE_API_PROXY_TARGET: 'http://127.0.0.1:3100',
        VITE_COLLABORATION_WS_URL:
          'ws://127.0.0.1:1334/collaboration',
        VITE_ENABLE_E2E_DRIVER: 'true',
      },
      reuseExistingServer: false,
      timeout: 120_000,
      url: 'http://127.0.0.1:4273',
    },
  ],
})
