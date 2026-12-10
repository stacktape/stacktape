import { trackInstallCopy, type TrackMarketingEvent } from '@stacktape/analytics/marketing';
import posthog from 'posthog-js';

export const trackMarketingAnalyticsEvent: TrackMarketingEvent = (eventName, properties) =>
  void posthog.capture(eventName, properties);

/** Reports copied code when it is an install command. */
export const trackCopiedCode = (code: string, element: Element | null) =>
  trackInstallCopy({ track: trackMarketingAnalyticsEvent, code, element, defaultPlacement: 'docs_content' });
