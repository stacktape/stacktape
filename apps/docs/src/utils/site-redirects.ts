import { V3_ARCHIVE_REDIRECTS, V3_REDIRECTS_TO_V4 } from './v3-archive-routes.ts';

/** Pages renamed or merged in v4. The old URLs are linked from older blog posts, issues and search results. */
export const V4_RENAMED_PAGES: Record<string, string> = {
  '/getting-started/deploy-your-first-stage/': '/getting-started/quickstart/',
  '/getting-started/use-the-dev-mode/': '/getting-started/develop-and-redeploy/',
  '/getting-started/using-console-ui/': '/stacktape-console/console-overview/',
  '/getting-started/open-source-cli/': '/without-an-account/overview/',
  '/cli/open-source-cli/': '/without-an-account/overview/',
  '/getting-started/aws-credentials/': '/without-an-account/aws-credentials/',
  '/getting-started/upgrading-from-v3/': '/deployment-and-lifecycle/upgrading-from-v3/',
  '/packaging/containers/nixpacks/': '/packaging/containers/buildpack/',
  '/packaging/containers/external-buildpack/': '/packaging/containers/buildpack/',
  '/packaging/containers/custom-dockerfile/': '/packaging/containers/dockerfile/',
  '/packaging/containers/stacktape-buildpack/': '/packaging/containers/js-bundle/',
  '/packaging/function/stacktape-buildpack/': '/packaging/function/js-bundle/',
  '/stacktape-console/aws-permissions/': '/for-ctos/aws-permissions/',
  '/stacktape-console/visual-config-editor/': '/stacktape-console/console-overview/',
  '/using-with-ai/config-generation-from-repository/': '/cli/init/',
  '/using-with-ai/ai-coding-assistant-integrations/': '/using-with-ai/mcp-server-setup/'
};

/**
 * Every redirect the site serves, keyed by old URL with a trailing slash. Astro renders each one as a meta-refresh page
 * and the production CDN answers the same paths with a 301 (`stacktape.ts`).
 *
 * v3 (3.7.1) pages whose topic has a v4 page land on it; the same map drives the v3 banner and the version switcher.
 * The other old v3 URLs, and links printed by the 3.7.1 CLI, go to the /v3/ archive.
 */
export const SITE_REDIRECTS: Record<string, string> = {
  '/resources/': '/configuration/resources/',
  ...V4_RENAMED_PAGES,
  ...V3_REDIRECTS_TO_V4,
  ...V3_ARCHIVE_REDIRECTS
};
