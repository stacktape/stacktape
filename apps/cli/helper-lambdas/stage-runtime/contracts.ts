/**
 * What the CLI and the functions Stacktape adds to a stack agree on: the features, where their records live in the
 * stack's deployment bucket, and the variables the functions read.
 *
 * Everything here is read by code that already runs in customers' accounts. A run of a workflow keeps the version that
 * started it, so a change must stay readable by the previous version until its runs have ended.
 */

/**
 * The features that act inside the customer's stack. A feature's workflow carries its name in the stack info
 * (`outputs.stacktapeFeature`), and its state and settings are stored under it. `example` exists for tests and the
 * foundation's real-AWS scenario only: no real stack gets it.
 */
export const STACKTAPE_FEATURES = ['example', 'stage-power', 'database-resize', 'spend-stop'] as const;
export type StacktapeFeature = (typeof STACKTAPE_FEATURES)[number];

export const isStacktapeFeature = (value: unknown): value is StacktapeFeature =>
  typeof value === 'string' && (STACKTAPE_FEATURES as readonly string[]).includes(value);

/**
 * The state record's key. It sits beside the stack's lock (`stack-operation-lock.json`) at the bucket's root: keys with
 * one folder level are release artifacts, which retention deletes.
 */
export const STAGE_STATE_S3_KEY = 'stacktape-feature-state.json';

/** One settings record per revision. A record is never changed, so a rollback finds the record of its release. */
export const STAGE_SETTINGS_S3_KEY_PREFIX = 'stage-settings-';
export const stageSettingsS3Key = (revision: string) => `${STAGE_SETTINGS_S3_KEY_PREFIX}${revision}.json`;

/** Environment variables of the stage check and of every internal workflow. Set by the deploy, never by a run's input. */
export const STAGE_RUNTIME_ENV = {
  stackName: 'STP_STACK_NAME',
  /** The stack's CloudFormation ID. A delivery for an earlier stack of the same name is dropped. */
  stackId: 'STP_STACK_ID',
  deploymentBucket: 'STP_DEPLOYMENT_BUCKET',
  /** The settings revision of the deployed template. */
  settingsRevision: 'STP_STAGE_SETTINGS_REVISION',
  /** The stack's service function, which delivers alarm notifications. Stage check only. */
  serviceFunctionName: 'STP_SERVICE_FUNCTION_NAME',
  /** JSON: the `stp-live` alias ARN of each deployed internal workflow, by feature. Stage check only. */
  workflowAliasArns: 'STP_INTERNAL_WORKFLOW_ALIAS_ARNS'
} as const;

/** What the scheduled rule sends the stage check. Settings are never in it: only which revision the rule belongs to. */
export type StageCheckEvent = {
  stacktapeStageCheck: {
    stackId: string;
    settingsRevision: string;
    /** The scheduled event's time (ISO 8601), filled in by EventBridge. */
    time: string;
  };
};

export const isStageCheckEvent = (event: unknown): event is StageCheckEvent => {
  const check = (event as Partial<StageCheckEvent> | undefined)?.stacktapeStageCheck;
  return (
    typeof check?.stackId === 'string' && typeof check.settingsRevision === 'string' && typeof check.time === 'string'
  );
};

/** How often the stage check runs. */
export const STAGE_CHECK_INTERVAL_MINUTES = 5;
