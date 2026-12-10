import { trackCtaClicks, trackInstallCopy, type TrackMarketingEvent } from '@stacktape/analytics/marketing';
import { getPublicSitePostHog } from '@stacktape/analytics/posthog';
import type { PostHog } from 'posthog-js';

const loadPostHog = async (): Promise<PostHog | null> => {
  const settings = getPublicSitePostHog({
    hostname: window.location.hostname,
    productionHosts: ['stacktape.com', 'www.stacktape.com'],
    isProductionBuild: import.meta.env.PROD,
    explicitToken: import.meta.env.PUBLIC_POSTHOG_PROJECT_TOKEN,
    explicitHost: import.meta.env.PUBLIC_POSTHOG_HOST,
    explicitEnvironment: import.meta.env.PUBLIC_POSTHOG_ENVIRONMENT
  });
  if (!settings) return null;
  const [{ default: posthog }, { getPublicSitePostHogConfig }] = await Promise.all([
    import('posthog-js'),
    import('@stacktape/analytics/web')
  ]);
  posthog.init(
    settings.token,
    getPublicSitePostHogConfig({
      apiHost: settings.apiHost,
      app: 'website',
      capturePageview: 'history_change',
      environment: settings.environment
    })
  );
  return posthog;
};

let loading: Promise<PostHog | null> | undefined;
/** PostHog, loaded at most once. `null` where the site must not report, or when a content blocker stops the download. */
const getPostHog = () => (loading ??= loadPostHog().catch(() => null));

/** An event before PostHog has loaded loads it, and is sent as soon as it has. */
const track: TrackMarketingEvent = (eventName, properties) => {
  void getPostHog().then((posthog) => posthog?.capture(eventName, properties));
};

type InstallCopy = Parameters<typeof trackInstallCopy>[0];

/** Reports copied code when it is an install command. */
export const trackCopiedCode = (copy: Pick<InstallCopy, 'code' | 'element' | 'method'>) =>
  trackInstallCopy({ ...copy, track, defaultPlacement: 'content' });

/** Measures this page. PostHog loads, and counts the page view, once the page has loaded and the browser is idle. */
export const startAnalytics = () => {
  trackCtaClicks({ track, defaultPlacement: 'content' });
  const loadWhenIdle = () => {
    // Safari has no `requestIdleCallback`.
    if ('requestIdleCallback' in window) window.requestIdleCallback(getPostHog, { timeout: 2000 });
    else setTimeout(getPostHog, 500);
  };
  if (document.readyState === 'complete') loadWhenIdle();
  else window.addEventListener('load', loadWhenIdle, { once: true });
};
