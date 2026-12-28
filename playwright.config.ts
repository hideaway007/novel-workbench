import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  testIgnore: ['**/._*'],
  timeout: 45_000,
  expect: {
    timeout: 10_000,
  },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  use: {
    baseURL: 'http://127.0.0.1:3499',
    channel: process.env.PW_HEADLESS_SHELL ? undefined : process.env.PW_CHANNEL || (process.platform === 'darwin' ? 'chrome' : undefined),
    launchOptions: process.env.PW_HEADLESS_SHELL ? { executablePath: process.env.PW_HEADLESS_SHELL } : {},
    trace: 'retain-on-failure',
    viewport: { width: 1440, height: 900 },
  },
  webServer: {
    command: 'node tests/e2e/start-server.mjs',
    url: 'http://127.0.0.1:3499/api/system/status',
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
