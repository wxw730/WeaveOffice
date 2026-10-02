import { defineConfig } from '@playwright/test'
import authenticationConfig from './playwright.auth.config'

// Reuse the real API/MySQL/S3 stack without running login/list-page cases.
export default defineConfig(authenticationConfig, {
  testMatch: 'detail-real-stack.spec.ts',
  outputDir: 'test-results/detail-regression-real',
  timeout: 180_000,
  use: { ...authenticationConfig.use, actionTimeout: 15_000 },
})
