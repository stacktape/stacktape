// This managed first-party proxy belongs to the production PostHog project.
export const POSTHOG_API_HOST = 'https://form-submissions.stacktape.com';
export const POSTHOG_DIRECT_API_HOST = 'https://eu.i.posthog.com';
export const POSTHOG_UI_HOST = 'https://eu.posthog.com';

// PostHog project tokens identify an ingestion project and are intentionally public.
export const POSTHOG_PRODUCTION_PROJECT_TOKEN = 'phc_FZgbDY1hF9qM8u2qg2Y9Q0j65qniei5XSAvV62HZs3U';

export const getPostHogIngestionHost = (environment: string) =>
  environment === 'production' ? POSTHOG_API_HOST : POSTHOG_DIRECT_API_HOST;

/**
 * Where a public site (the website or the docs) reports to, or `null` when it must not report: only production builds
 * on the site's own host do, and any other build only to a project token given to it explicitly.
 */
export const getPublicSitePostHog = ({
  hostname,
  productionHosts,
  isProductionBuild,
  explicitToken,
  explicitHost,
  explicitEnvironment
}: {
  hostname: string;
  productionHosts: string[];
  isProductionBuild: boolean;
  explicitToken?: string | undefined;
  explicitHost?: string | undefined;
  explicitEnvironment?: string | undefined;
}) => {
  const isProductionHost = productionHosts.includes(hostname);
  if (!explicitToken && !(isProductionBuild && isProductionHost)) return null;
  const environment = explicitEnvironment || (isProductionHost ? 'production' : 'preview');
  return {
    token: explicitToken || POSTHOG_PRODUCTION_PROJECT_TOKEN,
    apiHost: explicitHost || getPostHogIngestionHost(environment),
    environment
  };
};

export const getPostHogEnvironment = ({
  explicitEnvironment,
  version,
  isDevelopment
}: {
  explicitEnvironment?: string;
  version?: string;
  isDevelopment?: boolean;
}) => {
  if (explicitEnvironment) return explicitEnvironment;
  if (isDevelopment || !version || version === 'dev') return 'local';
  // Any SemVer prerelease (`4.0.0-preview.7`, `4.0.0-bench.20080e60`) is kept out of production.
  if (version.includes('-')) return 'preview';
  return 'production';
};
