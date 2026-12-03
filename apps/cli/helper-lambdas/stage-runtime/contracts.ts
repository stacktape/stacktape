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

/**
 * A copy of the state record, written after every write of it. The CLI restores the record from it when the record was
 * deleted or cannot be read, so that losing one object does not lose what a restore of the stage needs.
 */
export const STAGE_STATE_BACKUP_S3_KEY = 'stacktape-feature-state.backup.json';

/**
 * Every S3 request of code that knows these records carries this in its `User-Agent`. While a stack has a feature, its
 * deployment bucket refuses writes of the lock and the records without it, so a Stacktape version from before these
 * features cannot start an operation on the stack: it would change the stack without bringing back what a feature
 * changed.
 */
export const STAGE_PROTOCOL_USER_AGENT = 'stp-stage-protocol/1';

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
  /**
   * The Stacktape Console's API, where the stage check reports a failed operation. Stage check only, and only for a
   * stack that is connected to the Console.
   */
  consoleApiEndpoint: 'STACKTAPE_TRPC_API_ENDPOINT',
  /** JSON: the `stp-live` alias ARN of each deployed internal workflow, by feature. Stage check only. */
  workflowAliasArns: 'STP_INTERNAL_WORKFLOW_ALIAS_ARNS'
} as const;

/**
 * What a run of an internal workflow is started with. `action` is one of the workflow's fixed actions. `subjectId` may
 * name something the state record already holds. `authorizedBy` says which state of the stack the starter decided on:
 * the run stops when the stack has moved on since. It can only make a run stop, never make it do more.
 */
export type InternalRunInput = {
  action: string;
  subjectId?: string;
  authorizedBy?: { generation: number };
};

/** The generation a run was started for, when its input names one. Pass it to the run's first writer. */
export const authorizedGenerationOf = (event: unknown): number | undefined => {
  const generation = (event as InternalRunInput | null)?.authorizedBy?.generation;
  return Number.isInteger(generation) ? generation : undefined;
};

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

/**
 * On every answer of the waker, the function that answers a sleeping stage's requests: `asleep`, or `waking` while a
 * wake runs. Stacktape's uptime prober reports an answer with it as asleep, and the Console then counts the probe
 * neither as a failure nor as a success.
 */
export const STAGE_POWER_HEADER = 'x-stacktape-stage';
