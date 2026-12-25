import type { DomainConfiguration, EnvironmentVar, ReleaseCommand, ResourceAccessProps, ResourceOverrides } from './shared';
import type { DirectoryUploadFilter } from './buckets';
import type { LambdaFunctionLogging } from './functions';
import type { SsrWebCdnConfig, SsrWebServerLambdaRuntimeConfig } from './ssr-web-shared';
/**
 * #### Deploy a Next.js app with SSR on AWS Lambda, static assets on S3, and a CloudFront CDN.
 *
 * ---
 *
 * Handles ISR (Incremental Static Regeneration), image optimization, and middleware out of the box.
 * Optionally deploy to Lambda@Edge for lower latency or enable response streaming.
 *
 * **Example (YAML):**
 *
 * ```yaml
 * resources:
 *   # stp-focus
 *   web:
 *     type: nextjs-web
 *     properties:
 *       appDirectory: ./
 *   # stp-end-focus
 * ```
 *
 * **Example (TypeScript):**
 *
 * ```ts
 * import { NextjsWeb, defineConfig } from 'stacktape';
 *
 * export default defineConfig(() => {
 *   // stp-focus
 *   const web = new NextjsWeb({
 *     appDirectory: './'
 *   });
 *   // stp-end-focus
 *   return { resources: { web } };
 * });
 * ```
 */
export interface NextjsWeb {
  type: 'nextjs-web';
  properties: NextjsWebProps;
  overrides?: ResourceOverrides;
}


export interface NextjsWebProps extends ResourceAccessProps {
  /**
   * #### Directory containing your `next.config.js`. For monorepos, point to the Next.js workspace.
   */
  appDirectory: string;
  /**
   * #### Customize the SSR Lambda function (memory, timeout, VPC, logging).
   */
  serverLambda?: NextjsServerLambdaProperties;
  /**
   * #### Number of Lambda instances to keep warm (pre-initialized) to reduce cold starts.
   *
   * ---
   *
   * A separate "warmer" function periodically pings the SSR Lambda. Not available with `useEdgeLambda: true`.
   *
   * @default 0
   */
  warmServerInstances?: number;
  /**
   * #### Deprecated: runs SSR on Lambda@Edge. Leave it out to run SSR in your region instead.
   *
   * ---
   *
   * Lambda@Edge can't handle uploads or server responses over 1 MB. It cuts off a larger upload without an error, and
   * a larger response fails with a 502. The regional default has much higher limits.
   *
   * It also makes deploys slower and doesn't support `warmServerInstances` or response streaming.
   *
   * @default false
   * @deprecated Lambda@Edge cuts off uploads over 1 MB and fails server responses over 1 MB. Leave it out to run SSR in your region instead.
   */
  useEdgeLambda?: boolean;
  /**
   * #### Override the default `next build` command.
   */
  buildCommand?: string;
  /**
   * #### Dev server config for `stacktape dev`. Defaults to `next dev`.
   */
  dev?: {
    /**
     * #### Dev server command (e.g., `npm run dev`).
     *
     * @default "next dev"
     */
    command?: string;
  };
  /**
   * #### Set custom headers (e.g., `Cache-Control`) for static files matching a pattern.
   */
  fileOptions?: DirectoryUploadFilter[];
  /**
   * #### Environment variables for the SSR function. Use `$ResourceParam()` or `$Secret()` for dynamic values.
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
   */
  customDomains?: DomainConfiguration[];
  /**
   * #### Name of a `web-app-firewall` resource to protect this app. Firewall `scope` must be `cdn`.
   */
  useFirewall?: string;
  /**
   * #### Stream HTML as it renders. Lambda supports streamed responses up to 200 MB and buffered responses up to 6 MB.
   *
   * ---
   *
   * Not compatible with `useEdgeLambda: true`.
   *
   * @default false
   */
  streamingEnabled?: boolean;
  /**
   * #### CDN cache controls for SSR routes and specific path patterns.
   */
  cdn?: SsrWebCdnConfig;
}


export interface NextjsServerLambdaProperties extends SsrWebServerLambdaRuntimeConfig {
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
   * #### Logging config. Logs are sent to CloudWatch. View with `stacktape logs` or in the AWS console.
   */
  logging?: LambdaFunctionLogging;
  /**
   * #### Connect to VPC resources (databases, Redis). **Warning:** function loses direct internet access.
   *
   * ---
   *
   * S3 and DynamoDB remain accessible via auto-created VPC endpoints.
   */
  joinDefaultVpc?: boolean;
}
