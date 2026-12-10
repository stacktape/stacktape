import { describe, expect, it } from 'bun:test';
import { maybeUnneededReason, migrationRunnerOf, recommendedMigrationTiming, secretsToLeaveOut } from './first-deploy';

const fact = (name: string, file: string, required = true) => ({ name, required, evidence: [{ file }] });

describe('when the migration runs by default', () => {
  const resources = { 'web-app': { type: 'nextjs-web' }, api: { type: 'web-service' }, jobs: { type: 'function' } };

  it('finds how each service can run it, whatever the casing of its name', () => {
    expect(migrationRunnerOf(resources, 'webApp')).toBe('site');
    expect(migrationRunnerOf(resources, 'api')).toBe('container');
    expect(migrationRunnerOf(resources, 'jobs')).toBe('after-deploy');
    expect(migrationRunnerOf(resources, undefined)).toBe('after-deploy');
  });

  it('runs a site’s before the deploy goes live only where Docker can build its image', () => {
    expect(recommendedMigrationTiming('site', true)).toBe('release-command');
    expect(recommendedMigrationTiming('site', undefined)).toBe('release-command');
    expect(recommendedMigrationTiming('site', false)).toBe('deploy-hook');
    expect(recommendedMigrationTiming('container', false)).toBe('deploy-hook');
    expect(recommendedMigrationTiming('after-deploy', true)).toBe('deploy-hook');
  });
});

describe('secrets the first deploy leaves out', () => {
  it('leaves out what only a webhook or error reporting reads, and keeps the rest', () => {
    const uses = [
      { secret: 'stripe_secret_key', variable: 'STRIPE_SECRET_KEY' },
      { secret: 'stripe_webhook_secret', variable: 'STRIPE_WEBHOOK_SECRET' },
      { secret: 'sentry_dsn', variable: 'SENTRY_DSN' },
      { secret: 'cache_url', variable: 'CACHE_URL' }
    ];
    expect(
      secretsToLeaveOut(uses, [
        fact('STRIPE_SECRET_KEY', 'lib/payments/stripe.ts'),
        fact('STRIPE_WEBHOOK_SECRET', 'app/api/stripe/webhook/route.ts'),
        fact('SENTRY_DSN', 'compose.yml'),
        fact('CACHE_URL', 'lib/cache.ts', false)
      ])
    ).toEqual(['cache_url', 'sentry_dsn', 'stripe_webhook_secret']);
  });

  it('keeps one the app checks when it starts', () => {
    const uses = [{ secret: 'sentry_dsn', variable: 'SENTRY_DSN' }];
    for (const file of ['src/env.ts', 'app/utils/env.server.ts', 'app/core/config.py', 'config/settings.py']) {
      expect(secretsToLeaveOut(uses, [fact('SENTRY_DSN', file)])).toEqual([]);
    }
  });

  it('keeps a secret that anything else needs, and one the analysis knows nothing about', () => {
    expect(
      secretsToLeaveOut(
        [
          { secret: 'shared', variable: 'SENTRY_DSN' },
          { secret: 'shared', variable: 'PAYMENTS_KEY' },
          { secret: 'unknown', variable: 'STRIPE_WEBHOOK_SECRET' }
        ],
        [fact('SENTRY_DSN', 'app.ts'), fact('PAYMENTS_KEY', 'app.ts')]
      )
    ).toEqual([]);
  });
});

describe('maybeUnneededReason', () => {
  it('says nothing about a key the app needs', () => {
    expect(maybeUnneededReason('STRIPE_SECRET_KEY', { required: true }, { file: 'lib/stripe.ts' })).toBeUndefined();
  });
});
