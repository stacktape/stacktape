import type { ConfigManager } from '@domain-services/config-manager';
import type { DeployPriceV1 } from '@domain-services/price-estimate/deploy-price';
import type { StackContext } from '@domain-services/stack-context';
import type { StacktapeFeature } from '@helper-lambdas/stage-runtime/contracts';
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import type { EnvironmentVar, StpIamRoleStatement } from '@stacktape/config/shared';
import { autoResizeFeature } from './database-resize/feature';
import { exampleFeature } from './example-feature';
import { stagePowerFeature } from './stage-power-feature';
import { spendProtectionFeature } from './spend-protection/feature';

/** The config and the stack it is deployed as. A definition reads both and nothing else. */
export type FeatureContext = { config: ConfigManager; stack: StackContext };

/**
 * A feature that acts inside the customer's stack: what the deploy adds to the stack for it.
 *
 * A stack gets something only for the features its config uses. With none, it gets no new resource and its template
 * stays byte for byte what it was.
 */
export type StacktapeFeatureDefinition = {
  feature: StacktapeFeature;
  /**
   * The feature's entry in the stage's settings record when this stack uses the feature, or `undefined` when it does
   * not. The stage check and the workflow read it at run time, so put here the options from the config and the
   * resources the feature may touch, as plain values: names and ARNs built from names. No secrets, and no
   * CloudFormation references (the record is plain JSON; pass those through `workflow.environment`).
   *
   * Throw a `CliError` for a config the feature cannot work with.
   */
  settings: (context: FeatureContext) => Record<string, unknown> | undefined;
  /**
   * The top-level fields `settings` may return. The record of a release stays in the bucket for as long as the stack
   * exists, so a feature says here, on purpose, what it stores. Anything else in the entry stops the deploy, and so
   * does a value that is a CloudFormation reference, an unresolved directive, or under a name that says "credential".
   */
  settingsFields: readonly string[];
  /**
   * The feature's durable workflow, when it has one. Its prebuilt artifact is named like the function, `stp_<feature>`
   * in camel case (`internalWorkflowResourceName`), and is registered under that name in `HELPER_LAMBDA_NAMES`.
   */
  workflow?: {
    /** MB. */
    memory: number;
    /** Seconds one invocation may take. */
    timeout: number;
    /** Seconds a whole run may take, waits included. Runs are short: one transition, then the run ends. */
    runTimeout: number;
    /** What the workflow may change. Every statement comes from `role-statements.ts`. */
    iamRoleStatements: (context: FeatureContext) => StpIamRoleStatement[];
    /**
     * More environment variables, set by the deploy. A value may be a CloudFormation reference to a resource of the
     * stack, which is how the workflow learns an ID that only CloudFormation knows.
     */
    environment?: (context: FeatureContext) => EnvironmentVar[];
  };
  /**
   * What the feature's check may read, beyond the settings and state records. Only `allowReadOnly` and
   * `allowCostMetrics` statements: the stage check never changes a resource.
   */
  checkIamRoleStatements?: (context: FeatureContext) => StpIamRoleStatement[];
  /**
   * Changes the finished template, for what the feature needs on the stack's own resources (spend protection tags the
   * scalable targets its role may change, and adds the schedule group and role that end its stops). Called only when
   * the feature is on, before the workflow's role statements are checked, so they may name what it adds. Never change a
   * property that replaces a resource.
   */
  templateOverride?: (context: FeatureContext, template: CloudFormationTemplate) => void;
  /**
   * Objects in the stack's deployment bucket that the feature keeps besides the state record, by key at the bucket's
   * root (the database resize keeps `database-resize-state.json`, which the CLI's `database resize` shares). The
   * workflow may read each, replace it only with `If-Match` and create it only with `If-None-Match`; the stage check may
   * read it. Write them only under the lease, after `writer.confirm()`: a run that still runs while a stack delete
   * empties the bucket then finds no state record and writes nothing.
   */
  recordKeys?: readonly string[];
  /** What the deploy prints when the feature is on, before the stack is updated: a line or a few. */
  deployNotice?: (input: {
    settings: Record<string, unknown>;
    context: FeatureContext;
    template: CloudFormationTemplate;
    /** The deploy's price estimate; absent when it failed or took too long. */
    price?: DeployPriceV1;
    /** The settings of every feature this deploy turns on, by feature. */
    featureSettings: Partial<Record<StacktapeFeature, Record<string, unknown>>>;
    /** The features the stack had before this deploy: none for a new stack. */
    deployedFeatures: readonly StacktapeFeature[];
  }) => string | undefined;
};

/** Every feature. To add one, write its definition and list it here. */
export const STACKTAPE_FEATURE_DEFINITIONS: StacktapeFeatureDefinition[] = [
  exampleFeature,
  stagePowerFeature,
  spendProtectionFeature,
  autoResizeFeature
];
