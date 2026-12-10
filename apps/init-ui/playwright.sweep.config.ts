import { fileURLToPath } from 'node:url';
import type { PlaywrightTestConfig } from '@playwright/test';
import config from './playwright.config';

const path = (name: string) => fileURLToPath(new URL(name, import.meta.url));

// Pictures of every state of the wizard for design reviews (`e2e/sweep/*.capture.ts`), not tests: they run only on
// request, with `pnpm --filter @stacktape/init-ui sweep:shoot`. `e2e/sweep/shoot.ts` says where the pictures go.
export default {
  ...config,
  testDir: './e2e/sweep',
  testMatch: '**/*.capture.ts',
  globalSetup: path('./e2e/sweep/setup.ts'),
  globalTeardown: path('./e2e/sweep/teardown.ts'),
  workers: Number(process.env.SWEEP_WORKERS ?? 2),
  retries: 0,
  timeout: 300_000,
  expect: { timeout: 8_000 },
  use: { ...config.use, trace: 'off', screenshot: 'off', actionTimeout: 8_000 },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1440, height: 900 } } },
    { name: 'narrow', use: { viewport: { width: 1100, height: 800 } } },
    {
      name: 'phone',
      use: {
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1'
      }
    }
  ]
} satisfies PlaywrightTestConfig;
