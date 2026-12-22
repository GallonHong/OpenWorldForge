import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests',
  reporter: 'list',
  timeout: 45000,
  expect: { timeout: 15000 },
  projects: [
    {
      name: 'web',
      testMatch: 'web.spec.ts',
      use: {
        baseURL: 'http://127.0.0.1:1420',
        launchOptions: { args: ['--enable-unsafe-swiftshader'] },
        screenshot: 'only-on-failure',
      },
    },
    { name: 'desktop', testMatch: 'desktop.spec.ts' },
  ],
  webServer: process.argv.includes('--project=desktop')
    ? undefined
    : {
        command: 'pnpm dev:web',
        url: 'http://127.0.0.1:1420',
        reuseExistingServer: false,
        timeout: 45000,
      },
});
