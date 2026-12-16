import type { CdnCachingOptions } from './cdn';
import type { LambdaFunctionLogging } from './functions';
/**
 * Shared types for SSR web resources (Astro, Nuxt, SvelteKit, SolidStart, TanStack Start, Remix)
 */

/**
 * Server Lambda configuration shared by all SSR web resources
 */
export interface SsrWebServerLambdaConfig extends SsrWebServerLambdaRuntimeConfig {
  /**
   * #### Memory in MB (128–10,240). CPU scales proportionally — 1,769 MB = 1 vCPU.
   *
   * @default 1024
   */
  memory?: number;
  /**
   * #### Max execution time in seconds. Max: 30.
   *
   * @default 30
   */
  timeout?: number;
  /**
   * #### Connect to VPC resources (databases, Redis). **Warning:** function loses direct internet access.
   */
  joinDefaultVpc?: boolean;
  /**
   * #### Logging config. Logs are sent to CloudWatch. View with `stacktape logs` or in the AWS console.
   */
  logging?: LambdaFunctionLogging;
}


/**
 * Runtime and scaling of the server function, shared by all SSR web resources including Next.js
 */
export interface SsrWebServerLambdaRuntimeConfig {
  /**
   * #### Node.js version of the server function.
   *
   * @default "nodejs24.x"
   */
  runtime?: 'nodejs22.x' | 'nodejs24.x' | 'nodejs26.x';
  /**
   * #### Maximum number of server function instances that can run at the same time.
   *
   * ---
   *
   * Requests above the limit fail with HTTP 429 (CloudFront returns 502 or 503) instead of scaling further. The limit
   * also reserves that many instances from the account's concurrency quota, so other functions can't use them.
   * Leave it unset to scale up to the account limit.
   */
  reservedConcurrency?: number;
}

/**
 * Dev server configuration shared by all SSR web resources
 */
export interface SsrWebDevConfig {
  /**
   * #### Override the default dev server command (e.g., `npm run dev`).
   */
  command?: string;
  /**
   * #### Stacktape runs the SSR dev command in `appDirectory` and ignores `dev.workingDirectory`.
   */
  workingDirectory?: string;
}


/**
 * CDN configuration shared by all SSR web resources
 */
export interface SsrWebCdnConfig {
  /**
   * #### Skip clearing the CDN cache after each deploy.
   *
   * ---
   *
   * By default, all cached content is flushed on every deploy so users see the latest version.
   * Set to `true` if you manage cache invalidation yourself or want to keep cached content between deploys.
   *
   * @default false
   */
  disableInvalidationAfterDeploy?: boolean;
  /**
   * #### Override default SSR caching behavior for all routes handled by the server.
   *
   * ---
   *
   * Useful when you want to cache SSR responses longer than the framework defaults.
   */
  defaultCachingOptions?: CdnCachingOptions;
  /**
   * #### Override caching for specific CDN path patterns.
   *
   * ---
   *
   * Matches existing framework-managed paths (e.g. `_astro/*`, `_next/data/*`) or adds
   * new server-path caching rules (e.g. `/_server-islands/*`) while preserving managed routing.
   */
  pathCachingOverrides?: SsrWebPathCachingOverride[];
  /**
   * #### Add common security headers to every response.
   *
   * ---
   *
   * Attaches the AWS managed `SecurityHeadersPolicy` to the CDN: `Strict-Transport-Security` (one year),
   * `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`
   * and `X-XSS-Protection: 1; mode=block`. Headers your app already sets are kept. `X-Frame-Options` stops other sites
   * from embedding your pages in a frame. Use `responseHeadersPolicyId` instead for your own policy, for example one
   * with a `Content-Security-Policy`.
   *
   * @default false
   */
  securityHeaders?: boolean;
  /**
   * #### ID of a CloudFront response headers policy to attach to every response.
   *
   * ---
   *
   * Use a policy you created, or an AWS managed policy such as `e61eb60c-9c35-4d20-a928-2b84e02af89c`
   * (`CORS-and-SecurityHeadersPolicy`). Can't be combined with `securityHeaders`.
   */
  responseHeadersPolicyId?: string;
}


export interface SsrWebPathCachingOverride {
  /**
   * #### URL path pattern to match (e.g., `/api/*`, `/_server-islands/*`).
   */
  path: string;
  /**
   * #### Caching behavior override for this path pattern.
   */
  cachingOptions: CdnCachingOptions;
}
