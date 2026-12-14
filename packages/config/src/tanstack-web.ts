import type { DomainConfiguration, EnvironmentVar, ReleaseCommand, ResourceAccessProps, ResourceOverrides } from './shared';
import type { DirectoryUploadFilter } from './buckets';
import type { SsrWebCdnConfig, SsrWebDevConfig, SsrWebServerLambdaConfig } from './ssr-web-shared';
/**
 * #### Deploy a TanStack Start SSR app with Lambda (Nitro aws-lambda preset), S3 for static assets, and CloudFront CDN.
 */
export interface TanStackWeb {
  type: 'tanstack-web';
  properties: TanStackWebProps;
  overrides?: ResourceOverrides;
}


export interface TanStackWebProps extends ResourceAccessProps {
  /**
   * #### Directory of your TanStack Start app, the one with its `package.json` and Vite config. For monorepos, point to the TanStack Start workspace.
   *
   * @default "."
   */
  appDirectory?: string;
  /**
   * #### Override the default build command: `vite build`, or `vinxi build` when the app has an `app.config.*` file.
   */
  buildCommand?: string;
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
   * #### Customize the SSR Lambda function (memory, timeout, VPC, logging).
   */
  serverLambda?: SsrWebServerLambdaConfig;
  /**
   * #### Name of a `web-app-firewall` resource to protect this app. Firewall `scope` must be `cdn`.
   */
  useFirewall?: string;
  /**
   * #### Dev server config for `stacktape dev`. Defaults to `vite dev`, or `vinxi dev` when the app has an `app.config.*` file.
   */
  dev?: SsrWebDevConfig;
  /**
   * #### Set custom headers (e.g., `Cache-Control`) for static files matching a pattern.
   */
  fileOptions?: DirectoryUploadFilter[];
  /**
   * #### CDN cache controls for SSR routes and specific path patterns.
   */
  cdn?: SsrWebCdnConfig;
}
