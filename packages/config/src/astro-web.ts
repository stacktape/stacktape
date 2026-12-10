import type { DomainConfiguration, EnvironmentVar, ReleaseCommand, ResourceAccessProps, ResourceOverrides } from './shared';
import type { DirectoryUploadFilter } from './buckets';
import type { SsrWebCdnConfig, SsrWebDevConfig, SsrWebServerLambdaConfig } from './ssr-web-shared';
/**
 * #### Deploy an Astro SSR app with Lambda for server rendering, S3 for static assets, and CloudFront CDN.
 *
 * ---
 *
 * For static-only Astro sites, use `hosting-bucket` with `hostingContentType: 'astro-static-website'` instead.
 */
export interface AstroWeb {
  type: 'astro-web';
  properties: AstroWebProps;
  overrides?: ResourceOverrides;
}


export interface AstroWebProps extends ResourceAccessProps {
  /**
   * #### Directory containing your `astro.config.mjs`. For monorepos, point to the Astro workspace.
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   web:
   *     type: astro-web
   *     properties:
   *       # stp-focus
   *       appDirectory: packages/storefront
   *       # stp-end-focus
   *       buildCommand: npm run build
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { AstroWeb, defineConfig } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const web = new AstroWeb({
   *     // stp-focus
   *     appDirectory: 'packages/storefront',
   *     // stp-end-focus
   *     buildCommand: 'npm run build'
   *   });
   *   return { resources: { web } };
   * });
   * ```
   *
   * @default "."
   */
  appDirectory?: string;
  /**
   * #### Override the default `astro build` command.
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   web:
   *     type: astro-web
   *     properties:
   *       appDirectory: .
   *       # stp-focus
   *       buildCommand: npm run build:production
   *       # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { AstroWeb, defineConfig } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const web = new AstroWeb({
   *     appDirectory: '.',
   *     // stp-focus
   *     buildCommand: 'npm run build:production'
   *     // stp-end-focus
   *   });
   *   return { resources: { web } };
   * });
   * ```
   */
  buildCommand?: string;
  /**
   * #### Environment variables for the SSR function. Use `$ResourceParam()` or `$Secret()` for dynamic values.
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   marketingDb:
   *     type: relational-database
   *     properties:
   *       engine:
   *         type: postgres
   *         properties:
   *           version: '16'
   *           primaryInstance:
   *             instanceSize: db.t3.micro
   *       credentials:
   *         masterUserPassword: $Secret('db', 'password')
   *   web:
   *     type: astro-web
   *     properties:
   *       # stp-focus
   *       environment:
   *         - name: PUBLIC_SITE_NAME
   *           value: My Store
   *         - name: DATABASE_URL
   *           value: $ResourceParam('marketingDb', 'connectionString')
   *         - name: STRIPE_SECRET
   *           value: $Secret('stripe', 'secretKey')
   *       # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { AstroWeb, RelationalDatabase, defineConfig, $ResourceParam, $Secret } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const marketingDb = new RelationalDatabase({
   *     engine: {
   *       type: 'postgres',
   *       properties: {
   *         version: '16',
   *         primaryInstance: { instanceSize: 'db.t3.micro' }
   *       }
   *     },
   *     credentials: { masterUserPassword: $Secret('db', 'password') }
   *   });
   *   const web = new AstroWeb({
   *     // stp-focus
   *     environment: [
   *       { name: 'PUBLIC_SITE_NAME', value: 'My Store' },
   *       { name: 'DATABASE_URL', value: $ResourceParam('marketingDb', 'connectionString') },
   *       { name: 'STRIPE_SECRET', value: $Secret('stripe', 'secretKey') }
   *     ]
   *     // stp-end-focus
   *   });
   *   return { resources: { marketingDb, web } };
   * });
   * ```
   */
  environment?: EnvironmentVar[];
  /**
   * #### Run a command once on each deploy, inside the VPC, before any workload gets the new code.
   *
   * ---
   *
   * Use it for database migrations. The site's server functions hold only bundled code, so Stacktape builds an image of
   * the whole project and runs the command in a one-off ECS task, with this resource's environment variables and its
   * access to the resources in `connectTo`. The command runs from the project root. The deploy waits for the task,
   * prints its logs, and stops if the command fails, so the running version keeps serving.
   *
   * Set `runWhenChanged` to your migration folder. Without it, each change of the project builds the image and runs the
   * command. Building the image needs Docker on the machine that deploys.
   *
   * The old code keeps running against the new schema until the deploy finishes, so migrations must stay compatible
   * with it. A retry runs the command again, so it must be idempotent. Neither a failed deploy nor `stacktape rollback`
   * reverses what the command changed.
   */
  releaseCommand?: string | ReleaseCommand;
  /**
   * #### Attach custom domains with auto-managed DNS records and TLS certificates.
   *
   * ---
   *
   * **Prerequisite:** A Route 53 hosted zone for your domain must exist in your AWS account.
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   web:
   *     type: astro-web
   *     properties:
   *       # stp-focus
   *       customDomains:
   *         - domainName: shop.example.com
   *       # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { AstroWeb, defineConfig } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const web = new AstroWeb({
   *     // stp-focus
   *     customDomains: [{ domainName: 'shop.example.com' }]
   *     // stp-end-focus
   *   });
   *   return { resources: { web } };
   * });
   * ```
   */
  customDomains?: DomainConfiguration[];
  /**
   * #### Customize the SSR Lambda function (memory, timeout, VPC, logging).
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   web:
   *     type: astro-web
   *     properties:
   *       # stp-focus
   *       serverLambda:
   *         memory: 2048
   *         timeout: 20
   *       # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { AstroWeb, defineConfig } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const web = new AstroWeb({
   *     // stp-focus
   *     serverLambda: {
   *       memory: 2048,
   *       timeout: 20
   *     }
   *     // stp-end-focus
   *   });
   *   return { resources: { web } };
   * });
   * ```
   */
  serverLambda?: SsrWebServerLambdaConfig;
  /**
   * #### Name of a `web-app-firewall` resource to protect this app. Firewall `scope` must be `cdn`.
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   storefrontFirewall:
   *     type: web-app-firewall
   *     properties:
   *       scope: cdn
   *   web:
   *     type: astro-web
   *     properties:
   *       # stp-focus
   *       useFirewall: storefrontFirewall
   *       # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { AstroWeb, WebAppFirewall, defineConfig } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const storefrontFirewall = new WebAppFirewall({ scope: 'cdn' });
   *   const web = new AstroWeb({
   *     // stp-focus
   *     useFirewall: 'storefrontFirewall'
   *     // stp-end-focus
   *   });
   *   return { resources: { storefrontFirewall, web } };
   * });
   * ```
   */
  useFirewall?: string;
  /**
   * #### Dev server config for `stacktape dev`. Defaults to `astro dev`.
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   web:
   *     type: astro-web
   *     properties:
   *       # stp-focus
   *       dev:
   *         command: npm run dev
   *         workingDirectory: packages/storefront
   *       # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { AstroWeb, defineConfig } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const web = new AstroWeb({
   *     // stp-focus
   *     dev: {
   *       command: 'npm run dev',
   *       workingDirectory: 'packages/storefront'
   *     }
   *     // stp-end-focus
   *   });
   *   return { resources: { web } };
   * });
   * ```
   */
  dev?: SsrWebDevConfig;
  /**
   * #### Set custom headers (e.g., `Cache-Control`) for static files matching a pattern.
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   web:
   *     type: astro-web
   *     properties:
   *       # stp-focus
   *       fileOptions:
   *         - includePattern: '_astro/**'
   *           headers:
   *             - key: Cache-Control
   *               value: 'public, max-age=31536000, immutable'
   *       # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { AstroWeb, defineConfig } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const web = new AstroWeb({
   *     // stp-focus
   *     fileOptions: [
   *       {
   *         includePattern: '_astro/**',
   *         headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }]
   *       }
   *     ]
   *     // stp-end-focus
   *   });
   *   return { resources: { web } };
   * });
   * ```
   */
  fileOptions?: DirectoryUploadFilter[];
  /**
   * #### CDN cache controls for SSR routes and specific path patterns.
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   web:
   *     type: astro-web
   *     properties:
   *       # stp-focus
   *       cdn:
   *         disableInvalidationAfterDeploy: false
   *         defaultCachingOptions:
   *           minTTL: 0
   *           defaultTTL: 60
   *           maxTTL: 86400
   *         pathCachingOverrides:
   *           - path: /_server-islands/*
   *             cachingOptions:
   *               defaultTTL: 0
   *       # stp-end-focus
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { AstroWeb, defineConfig } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const web = new AstroWeb({
   *     // stp-focus
   *     cdn: {
   *       disableInvalidationAfterDeploy: false,
   *       defaultCachingOptions: {
   *         minTTL: 0,
   *         defaultTTL: 60,
   *         maxTTL: 86400
   *       },
   *       pathCachingOverrides: [
   *         { path: '/_server-islands/*', cachingOptions: { defaultTTL: 0 } }
   *       ]
   *     }
   *     // stp-end-focus
   *   });
   *   return { resources: { web } };
   * });
   * ```
   */
  cdn?: SsrWebCdnConfig;
}


