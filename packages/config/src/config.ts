import type { BastionScript, DeploymentConfig, DirectiveDefinition, Hooks, LocalScript, LocalScriptWithBastionTunneling, StackConfig, StacktapeResourceDefinition } from './shared';
import type { AnyCloudFormationResource } from '@stacktape/cloudformation/resource';
import type { MongoDbAtlasProvider, UpstashProvider } from './providers';
import type { SupportedAWSRegion } from './aws-regions';
export interface StacktapeConfig {
  /**
   * #### Project name
   *
   * ---
   *
   * Identifies the Stacktape project. Together with the selected stage, this determines the
   * CloudFormation stack name: `{projectName}-{stage}`.
   *
   * Must contain only lowercase letters, numbers and dashes. The CLI's `--project` option overrides
   * this value for one command. The CLI reads it from the file without running the config, so it
   * must be a plain string: in TypeScript, declare it in the first argument of `defineConfig`.
   */
  projectName?: string;
  /**
   * #### Region
   *
   * ---
   *
   * AWS region this project deploys to. With `projectName` and `region` in the config, most commands
   * need only `--stage`. The CLI's `--region` option overrides this value for one command. Without it,
   * the region comes from `AWS_DEFAULT_REGION`, the machine-wide default or the AWS profile.
   *
   * The CLI reads it from the file without running the config, so it must be a plain string: in
   * TypeScript, declare it in the first argument of `defineConfig`.
   */
  region?: SupportedAWSRegion;
  /**
   * #### Credentials and settings for 3rd-party services (MongoDB Atlas, Upstash).
   *
   * ---
   *
   * Required only if you use `mongo-db-atlas-cluster` or `upstash-redis` resources in your stack.
   */
  providerConfig?: {
    mongoDbAtlas?: MongoDbAtlasProvider;
    upstash?: UpstashProvider;
  };
  /**
   * #### Reusable values you can reference anywhere in the config with `$Var().variableName`.
   *
   * ---
   *
   * Useful for avoiding repetition. For example, use `$Var().appPort` for both your web service's listening port and
   * its health check port. Changing the value in one place keeps the two ports in sync.
   */
  variables?: { [variableName: string]: unknown };
  /**
   * #### Run scripts automatically before/after deploy, delete, or dev commands.
   *
   * ---
   *
   * Each hook references a script defined in the `scripts` section.
   * Common uses: seed a database after deploy, build frontend before deploy,
   * clean up resources after delete.
   */
  hooks?: Hooks;
  /**
   * #### Custom shell commands or code you can run manually or as lifecycle hooks.
   *
   * ---
   *
   * Use `connectTo` in a script to auto-inject database URLs, API keys, etc. as environment variables.
   * Run scripts with `stacktape script run myScript` or attach them to `hooks`.
   *
   * **Script types:**
   * - **`local-script`**: Runs on your machine (or CI). Good for migrations, builds, seed scripts.
   * - **`local-script-with-bastion-tunneling`**: Runs locally but tunnels connections to VPC-only
   *   resources (e.g., private databases) through a bastion host.
   * - **`bastion-script`**: Runs remotely on the bastion host inside your VPC.
   *
   * Scripts can be shell commands or JS/TS/Python files.
   */
  scripts?: { [scriptName: string]: LocalScript | BastionScript | LocalScriptWithBastionTunneling };
  /**
   * #### Register custom functions that dynamically compute config values at deploy time.
   *
   * ---
   *
   * Define a directive by pointing to a JS/TS/Python file, then use it anywhere in the config
   * like a built-in directive (`$MyDirective()`). Useful for fetching external data,
   * computing dynamic values, or conditional logic.
   */
  directives?: DirectiveDefinition[];
  /**
   * #### Advanced deployment settings: rollback behavior, termination protection, artifact retention.
   *
   * ---
   *
   * Most projects don't need to change these. Useful for production stacks where you want
   * extra safety (termination protection, rollback alarms) or cost control (artifact cleanup).
   */
  deploymentConfig?: DeploymentConfig;
  /**
   * #### Stack-wide settings: custom outputs, tags, VPC configuration, and stack info saving.
   */
  stackConfig?: StackConfig;
  /**
   * #### Your app's infrastructure: APIs, databases, containers, functions, buckets, and more.
   *
   * ---
   *
   * Each entry is a named resource (e.g., `myApi`, `myDatabase`). Stacktape creates and manages
   * the underlying AWS resources for you. Use `stacktape status` to inspect them.
   */
  resources: { [resourceName: string]: StacktapeResourceDefinition };
  /**
   * #### Escape hatch: add raw AWS CloudFormation resources alongside Stacktape-managed ones.
   *
   * ---
   *
   * For advanced use cases where Stacktape doesn't have a built-in resource type.
   * These are merged into the CloudFormation template as-is. Use `stacktape status`
   * to check existing logical names and avoid conflicts.
   *
   * Does not count towards your resource limit.
   */
  cloudformationResources?: { [resourceName: string]: AnyCloudFormationResource };
}
