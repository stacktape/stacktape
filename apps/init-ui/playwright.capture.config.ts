import config from './playwright.config';

// Release captures (`e2e/*.capture.ts`): screenshots for the website and the release notes, not tests. They write
// to `apps/website/media/out/`, so they run only on request: `pnpm --filter @stacktape/init-ui capture`.
export default {
  ...config,
  testMatch: '**/*.capture.ts',
  testIgnore: '**/sweep/**',
  workers: 1,
  retries: 0
};
