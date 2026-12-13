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
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   cleanup:
   *     type: deployment-script
   *     properties:
   *       # stp-focus
   *       trigger: before:delete
   *       # stp-end-focus
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: ./scripts/cleanup.ts
   *       timeout: 300
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { defineConfig, DeploymentScript, JsBundleLambdaPackaging } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const cleanup = new DeploymentScript({
   *     // stp-focus
   *     trigger: 'before:delete',
   *     // stp-end-focus
   *     packaging: new JsBundleLambdaPackaging({ entryfilePath: './scripts/cleanup.ts' }),
   *     timeout: 300
   *   });
   *
   *   return { resources: { cleanup } };
   * });
   * ```
   */
  trigger: 'after:deploy' | 'before:delete';
  /**
   * #### How the script code is packaged. Use `js-bundle` for auto-bundling.
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   seedData:
   *     type: deployment-script
   *     properties:
   *       trigger: after:deploy
   *       # stp-focus
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: ./scripts/seed.ts
   *       # stp-end-focus
   *       timeout: 120
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { defineConfig, DeploymentScript, JsBundleLambdaPackaging } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const seedData = new DeploymentScript({
   *     trigger: 'after:deploy',
   *     // stp-focus
   *     packaging: new JsBundleLambdaPackaging({ entryfilePath: './scripts/seed.ts' }),
   *     // stp-end-focus
   *     timeout: 120
   *   });
   *
   *   return { resources: { seedData } };
   * });
   * ```
   */
  packaging: LambdaPackaging;
  /**
   * #### Lambda runtime. Auto-detected from file extension if not specified.
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   runMigrations:
   *     type: deployment-script
   *     properties:
   *       trigger: after:deploy
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: ./scripts/migrate.ts
   *       # stp-focus
   *       runtime: nodejs22.x
   *       # stp-end-focus
   *       timeout: 120
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { defineConfig, DeploymentScript, JsBundleLambdaPackaging } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const runMigrations = new DeploymentScript({
   *     trigger: 'after:deploy',
   *     packaging: new JsBundleLambdaPackaging({ entryfilePath: './scripts/migrate.ts' }),
   *     // stp-focus
   *     runtime: 'nodejs22.x',
   *     // stp-end-focus
   *     timeout: 120
   *   });
   *
   *   return { resources: { runMigrations } };
   * });
   * ```
   */
  runtime?: LambdaRuntime;
  /**
   * #### Environment variables injected at runtime. Use `$ResourceParam()` or `$Secret()` for dynamic values.
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   seedData:
   *     type: deployment-script
   *     properties:
   *       trigger: after:deploy
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: ./scripts/seed.ts
   *       # stp-focus
   *       environment:
   *         - name: STAGE
   *           value: $Stage()
   *         - name: ADMIN_API_KEY
   *           value: $Secret('admin-api-key')
   *       # stp-end-focus
   *       timeout: 120
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { defineConfig, DeploymentScript, $Stage, $Secret, JsBundleLambdaPackaging } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const seedData = new DeploymentScript({
   *     trigger: 'after:deploy',
   *     packaging: new JsBundleLambdaPackaging({ entryfilePath: './scripts/seed.ts' }),
   *     // stp-focus
   *     environment: [
   *       { name: 'STAGE', value: $Stage() },
   *       { name: 'ADMIN_API_KEY', value: $Secret('admin-api-key') }
   *     ],
   *     // stp-end-focus
   *     timeout: 120
   *   });
   *
   *   return { resources: { seedData } };
   * });
   * ```
   */
  environment?: EnvironmentVar[];
  /**
   * #### Structured data passed to the handler function as the event payload. Not for secrets — use `environment`.
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   seedData:
   *     type: deployment-script
   *     properties:
   *       trigger: after:deploy
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: ./scripts/seed.ts
   *       # stp-focus
   *       parameters:
   *         seedCount: 100
   *         truncateFirst: true
   *         adminEmail: admin@example.com
   *       # stp-end-focus
   *       timeout: 120
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { defineConfig, DeploymentScript, JsBundleLambdaPackaging } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const seedData = new DeploymentScript({
   *     trigger: 'after:deploy',
   *     packaging: new JsBundleLambdaPackaging({ entryfilePath: './scripts/seed.ts' }),
   *     // stp-focus
   *     parameters: {
   *       seedCount: 100,
   *       truncateFirst: true,
   *       adminEmail: 'admin@example.com'
   *     },
   *     // stp-end-focus
   *     timeout: 120
   *   });
   *
   *   return { resources: { seedData } };
   * });
   * ```
   */
  parameters?: { [name: string]: any };
  /**
   * #### Memory in MB (128–10,240). CPU scales proportionally — 1,769 MB = 1 vCPU.
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   runMigrations:
   *     type: deployment-script
   *     properties:
   *       trigger: after:deploy
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: ./scripts/migrate.ts
   *       # stp-focus
   *       memory: 1024
   *       # stp-end-focus
   *       timeout: 120
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { defineConfig, DeploymentScript, JsBundleLambdaPackaging } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const runMigrations = new DeploymentScript({
   *     trigger: 'after:deploy',
   *     packaging: new JsBundleLambdaPackaging({ entryfilePath: './scripts/migrate.ts' }),
   *     // stp-focus
   *     memory: 1024,
   *     // stp-end-focus
   *     timeout: 120
   *   });
   *
   *   return { resources: { runMigrations } };
   * });
   * ```
   */
  memory?: number;
  /**
   * #### Script timeout in seconds. During deployment or deletion, keep it below 900 seconds so Stacktape's service Lambda has time to report the result to CloudFormation.
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   longSeed:
   *     type: deployment-script
   *     properties:
   *       trigger: after:deploy
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: ./scripts/seed.ts
   *       # stp-focus
   *       timeout: 600
   *       # stp-end-focus
   *       memory: 1024
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { defineConfig, DeploymentScript, JsBundleLambdaPackaging } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const longSeed = new DeploymentScript({
   *     trigger: 'after:deploy',
   *     packaging: new JsBundleLambdaPackaging({ entryfilePath: './scripts/seed.ts' }),
   *     // stp-focus
   *     timeout: 600,
   *     // stp-end-focus
   *     memory: 1024
   *   });
   *
   *   return { resources: { longSeed } };
   * });
   * ```
   *
   * @default 3
   */
  timeout?: number;
  /**
   * #### Connect to VPC resources (databases, Redis). **Warning:** function loses direct internet access.
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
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
   *       # stp-focus
   *       joinDefaultVpc: true
   *       # stp-end-focus
   *       timeout: 120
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
   *   const runMigrations = new DeploymentScript({
   *     trigger: 'after:deploy',
   *     packaging: new JsBundleLambdaPackaging({ entryfilePath: './scripts/migrate.ts' }),
   *     connectTo: ['mainDatabase'],
   *     // stp-focus
   *     joinDefaultVpc: true,
   *     // stp-end-focus
   *     timeout: 120
   *   });
   *
   *   return { resources: { mainDatabase, runMigrations } };
   * });
   * ```
   */
  joinDefaultVpc?: boolean;
  /**
   * #### Ephemeral `/tmp` storage in MB (512–10,240).
   *
   * ---
   *
   * **Example (YAML):**
   *
   * ```yaml
   * resources:
   *   exportData:
   *     type: deployment-script
   *     properties:
   *       trigger: before:delete
   *       packaging:
   *         type: js-bundle
   *         properties:
   *           entryfilePath: ./scripts/export.ts
   *       # stp-focus
   *       storage: 2048
   *       # stp-end-focus
   *       timeout: 600
   * ```
   *
   * **Example (TypeScript):**
   *
   * ```ts
   * import { defineConfig, DeploymentScript, JsBundleLambdaPackaging } from 'stacktape';
   *
   * export default defineConfig(() => {
   *   const exportData = new DeploymentScript({
   *     trigger: 'before:delete',
   *     packaging: new JsBundleLambdaPackaging({ entryfilePath: './scripts/export.ts' }),
   *     // stp-focus
   *     storage: 2048,
   *     // stp-end-focus
   *     timeout: 600
   *   });
   *
   *   return { resources: { exportData } };
   * });
   * ```
   *
   * @default 512
   */
  storage?: number;
}
