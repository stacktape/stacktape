import { describe, expect, test } from 'bun:test';
import {
  getPostHogEnvironment,
  getPostHogIngestionHost,
  getPublicSitePostHog,
  POSTHOG_API_HOST,
  POSTHOG_DIRECT_API_HOST,
  POSTHOG_PRODUCTION_PROJECT_TOKEN
} from './posthog';

describe('PostHog environment selection', () => {
  test('keeps local and preview traffic out of production cohorts', () => {
    expect(getPostHogEnvironment({ version: 'dev' })).toBe('local');
    expect(getPostHogEnvironment({ version: '4.0.0-preview.7' })).toBe('preview');
    expect(getPostHogEnvironment({ version: '4.0.0-bench.20080e60' })).toBe('preview');
    expect(getPostHogEnvironment({ version: '4.0.0' })).toBe('production');
    expect(getPostHogEnvironment({ version: '4.0.0', explicitEnvironment: 'development' })).toBe('development');
  });

  test('uses the project-bound proxy only for production traffic', () => {
    expect(getPostHogIngestionHost('production')).toBe(POSTHOG_API_HOST);
    expect(getPostHogIngestionHost('preview')).toBe(POSTHOG_DIRECT_API_HOST);
    expect(getPostHogIngestionHost('dev')).toBe(POSTHOG_DIRECT_API_HOST);
    expect(getPostHogIngestionHost('local')).toBe(POSTHOG_DIRECT_API_HOST);
  });

  test('public sites report to production from their own production host only', () => {
    const site = { productionHosts: ['stacktape.com', 'www.stacktape.com'], isProductionBuild: true };
    const production = {
      token: POSTHOG_PRODUCTION_PROJECT_TOKEN,
      apiHost: POSTHOG_API_HOST,
      environment: 'production'
    };
    expect(getPublicSitePostHog({ ...site, hostname: 'stacktape.com' })).toEqual(production);
    expect(getPublicSitePostHog({ ...site, hostname: 'www.stacktape.com' })).toEqual(production);
    expect(getPublicSitePostHog({ ...site, hostname: 'preview-web.stacktape.com' })).toBeNull();
    expect(getPublicSitePostHog({ ...site, hostname: 'localhost' })).toBeNull();
    expect(getPublicSitePostHog({ ...site, hostname: 'stacktape.com', isProductionBuild: false })).toBeNull();
    // A preview reports only to a project named for it, and never through the production project's proxy.
    expect(getPublicSitePostHog({ ...site, hostname: 'localhost', explicitToken: 'phc_preview' })).toEqual({
      token: 'phc_preview',
      apiHost: POSTHOG_DIRECT_API_HOST,
      environment: 'preview'
    });
  });
});
