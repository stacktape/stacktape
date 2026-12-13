import { expect, test } from 'bun:test';
import { ANALYTICS_SCHEMA_VERSION } from './events';
import { POSTHOG_UI_HOST } from './posthog';
import { getPublicSitePostHogConfig } from './web';

// The docs and website pass this configuration to posthog-js unchanged.
const config = getPublicSitePostHogConfig({
  apiHost: 'https://eu.i.posthog.com',
  app: 'docs',
  capturePageview: 'history_change',
  environment: 'preview'
});

test('browser events carry the app and environment and are scrubbed before they leave the page', () => {
  const registered: Record<string, unknown>[] = [];
  config.loaded({ register: (properties) => registered.push(properties) });
  expect(registered).toEqual([{ app: 'docs', environment: 'preview', schema_version: ANALYTICS_SCHEMA_VERSION }]);

  expect(config.before_send(null)).toBeNull();
  expect(
    config.before_send({
      event: '$pageview',
      properties: {
        $current_url: 'https://console.stacktape.com/after-gitlab-app-install?code=oauth-code&state=oauth-state',
        $referrer: 'https://user:hunter2@git.example.com/repo'
      }
    })
  ).toEqual({
    event: '$pageview',
    properties: {
      $current_url: 'https://console.stacktape.com/after-gitlab-app-install?code=[REDACTED]&state=[REDACTED]',
      $referrer: 'https://[REDACTED]@git.example.com/repo'
    }
  });
  // posthog-js adds the token to every event and the flag to a cookieless one. PostHog drops an event without its token,
  // and answers 400 to a masked flag.
  const routing = { token: 'phc_public', $cookieless_mode: true };
  expect(config.before_send({ event: '$pageview', properties: routing })?.properties).toEqual(routing);
  expect(config.before_send({ event: '$exception', properties: routing })?.properties).toEqual(routing);
  // Exceptions get the stricter error masking: identifiers and home paths, not only credentials.
  expect(
    config.before_send({
      event: '$exception',
      properties: {
        $exception_list: [
          {
            value: 'Failed for user@example.com in account 123456789012',
            stacktrace: { frames: [{ filename: '/home/jane/site/index.ts' }] }
          }
        ]
      }
    })
  ).toEqual({
    event: '$exception',
    properties: {
      $exception_list: [
        {
          value: 'Failed for [redacted:email]@example.com in account [REDACTED_AWS_ACCOUNT_ID]',
          stacktrace: { frames: [{ filename: '/home/[user]/site/index.ts' }] }
        }
      ]
    }
  });
});

test('the sites keep the anonymous visitor ID where the Console reads it, and record nothing else', () => {
  // The Console starts posthog-js with the same three identity settings, so its sign-up joins the visitor's page views.
  expect(config).toMatchObject({
    api_host: 'https://eu.i.posthog.com',
    ui_host: POSTHOG_UI_HOST,
    person_profiles: 'identified_only',
    cross_subdomain_cookie: true,
    persistence: 'localStorage+cookie',
    autocapture: false,
    capture_pageview: 'history_change',
    disable_session_recording: true
  });
});
