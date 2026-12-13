import { getCommonEventProperties, type AnalyticsApp } from './events';
import { POSTHOG_UI_HOST } from './posthog';
import { sanitizeExceptionTelemetryValue, sanitizeTelemetryValue } from './privacy';

type CapturedWebEvent = {
  event?: string;
  properties?: Record<string, unknown>;
};

/**
 * posthog-js settings for the website and the docs. They keep the visitor's anonymous ID the way the Console does: in
 * PostHog's cookie on the parent domain. The Console therefore reads the same ID, and a sign-up there joins the
 * visitor's earlier page views on the sites. Anonymous visitors get no person profile.
 */
export const getPublicSitePostHogConfig = ({
  apiHost,
  app,
  capturePageview,
  environment
}: {
  apiHost: string;
  app: AnalyticsApp;
  capturePageview: boolean | 'history_change';
  environment: string;
}) => ({
  api_host: apiHost,
  ui_host: POSTHOG_UI_HOST,
  defaults: '2026-05-30' as const,
  person_profiles: 'identified_only' as const,
  cross_subdomain_cookie: true,
  persistence: 'localStorage+cookie' as const,
  autocapture: false,
  capture_pageview: capturePageview,
  capture_pageleave: true,
  capture_exceptions: true,
  disable_session_recording: true,
  before_send: <Event extends CapturedWebEvent>(event: Event | null): Event | null => {
    if (!event) return null;
    return {
      ...event,
      properties: (event.event === '$exception' ? sanitizeExceptionTelemetryValue : sanitizeTelemetryValue)(
        event.properties
      ) as Event['properties']
    };
  },
  loaded: (client: { register: (properties: Record<string, unknown>) => void }) => {
    client.register(getCommonEventProperties({ app, environment }));
  }
});
