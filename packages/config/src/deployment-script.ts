import type { EnvironmentVar, ResourceAccessProps, ResourceOverrides } from './shared';
import type { LambdaPackaging } from './deployment-artifacts';
import type { LambdaRuntime } from './primitives';
/**
 * #### Run a script during deploy or delete — database migrations, seed data, cleanup tasks.
 *
 * ---
 *
 * Executes as a Lambda function. Use `after:deploy` to run migrations after resources are ready,
 * or `before:delete` for cleanup. Can also be triggered manually with `stacktape deployment-script run`.
 *
 * **Example (YAML):**
 *
 * ```yaml
 * resources:
 *   # stp-focus
 *   runMigrations:
 *     type: deployment-script
 *     properties:
 *       trigger: after:deploy
 *       packaging:
 *         type: js-bundle
 *         properties:
 *           entryfilePath: ./scripts/migrate.ts
 *       connectTo:
 *         - mainDatabase
 *       joinDefaultVpc: true
 *       timeout: 120
 *       memory: 512
 *   # stp-end-focus
 *   mainDatabase:
 *     type: relational-database
 *     properties:
 *       credentials:
 *         masterUserPassword: $Secret('db-password')
 *       engine:
 *         type: postgres
 *         properties:
 *           primaryInstance:
 *             instanceSize: db.t4g.micro
 *           version: '16'
 * ```
 *
 * **Example (TypeScript):**
 *
 * ```ts
 * import { defineConfig, DeploymentScript, RelationalDatabase, RdsEnginePostgres, $Secret, JsBundleLambdaPackaging } from 'stacktape';
 *
 * export default defineConfig(() => {
 *   const mainDatabase = new RelationalDatabase({
 *     credentials: { masterUserPassword: $Secret('db-password') },
 *     engine: new RdsEnginePostgres({
 *       primaryInstance: { instanceSize: 'db.t4g.micro' },
 *       version: '16'
 *     })
 *   });
 *
 *   // stp-focus
 *   const runMigrations = new DeploymentScript({
 *     trigger: 'after:deploy',
 *     packaging: new JsBundleLambdaPackaging({ entryfilePath: './scripts/migrate.ts' }),
 *     connectTo: ['mainDatabase'],
 *     joinDefaultVpc: true,
 *     timeout: 120,
 *     memory: 512
 *   });
 *   // stp-end-focus
 *
 *   return { resources: { mainDatabase, runMigrations } };
 * });
 * ```
 */
export interface DeploymentScript {
  type: 'deployment-script';
  properties: DeploymentScriptProps;
  overrides?: ResourceOverrides;
}


export interface DeploymentScriptProps extends ResourceAccessProps {
  /**
   * #### Run on resource creation or update (`after:deploy`) or during stack deletion (`before:delete`).
   *
   * ---
   *
   * An unhandled error fails the CloudFormation operation. A failed update rolls back only if rollback is enabled.
   * A failed cleanup can leave the stack in `DELETE_FAILED` after unrelated resources have been deleted.
   */
  trigger: 'after:deploy' | 'before:delete';
  /**
   * #### How the script code is packaged. Use `js-bundle` for auto-bundling.
   */
  packaging: LambdaPackaging;
  /**
   * #### Lambda runtime. Auto-detected from file extension if not specified.
   */
  runtime?: LambdaRuntime;
  /**
   * #### Environment variables injected at runtime. Use `$ResourceParam()` or `$Secret()` for dynamic values.
   */
  environment?: EnvironmentVar[];
  /**
   * #### Structured data passed to the handler function as the event payload. Not for secrets — use `environment`.
   */
  parameters?: { [name: string]: unknown };
  /**
   * #### Memory in MB (128–10,240). CPU scales proportionally — 1,769 MB = 1 vCPU.
   */
  memory?: number;
  /**
   * #### Script timeout in seconds. During deployment or deletion, keep it below 900 seconds so Stacktape's service Lambda has time to report the result to CloudFormation.
   *
   * @default 3
   */
  timeout?: number;
  /**
   * #### Connect to VPC resources (databases, Redis). **Warning:** function loses direct internet access.
   */
  joinDefaultVpc?: boolean;
  /**
   * #### Ephemeral `/tmp` storage in MB (512–10,240).
   *
   * @default 512
   */
  storage?: number;
}
