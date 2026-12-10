import type { ReportAlarmEventParams } from '@stacktape/console-api/aws-identity';
import type { StacktapeFeature } from '../stage-runtime/contracts';
import type { StageSettingsRecord } from '../stage-runtime/stage-settings';
import type { FeatureState } from '../stage-runtime/stage-state';

/**
 * What `startRun` found out. `accepted`: a run with this ID is running, or already ran with the same action: AWS
 * starts nothing new for an ID it knows. `id-taken`: the ID was used with another action, so nothing started.
 */
export type StartRunOutcome = 'accepted' | 'id-taken';

export type StageCheckContext = {
  /**
   * When this tick began, by the function's own clock. Decide by this, for example whether it is time to sleep. It is
   * not the time in the event that started the tick: anyone who may invoke the function chooses that.
   */
  time: Date;
  /**
   * The deployed settings, with the stage type in effect (`withStageTypeInEffect`): `stageType.positivelyNonProduction`
   * is false once the state record says the stage is production, also when a rollback restored settings that say
   * otherwise. Decide everything that acts without asking by it.
   */
  settings: StageSettingsRecord;
  /** The generation of the state record this tick read. A feature binds its decisions to it. */
  generation: number;
  /** This feature's entry in the settings record: its options and the resources it may touch. */
  featureSettings: Record<string, unknown>;
  /** This feature's state as read at the start of the tick. `undefined` until the feature wrote one. */
  state: FeatureState | undefined;
  /**
   * Aborts when this check's share of the tick's time is used up. Pass it to every AWS call:
   * `client.send(command, { abortSignal: context.signal })`.
   */
  signal: AbortSignal;
  /** The epoch milliseconds at which `signal` aborts. */
  deadline: number;
  /** For `new XyzClient(context.clientConfig)`: the region, few retries and request timeouts. */
  clientConfig: {
    region: string;
    maxAttempts: number;
    requestHandler: { requestTimeout: number; connectionTimeout: number };
  };
  /**
   * Starts a run of this feature's workflow. A check decides, a run acts: the check never changes a resource itself.
   * `action` must be one the workflow knows. `subjectId` may name something the state record already holds (a
   * proposal, a stop): the workflow looks it up there and refuses an ID it does not find. The workflow reads everything
   * else from the settings and state records. The same `runId` starts at most one run, so derive it from what the run
   * is for (the cycle and an attempt number).
   *
   * The run is started for the state of the stack this tick read: its input carries the generation, and the run stops
   * if a deploy, rollback or delete ran before it got the lease. After the check's time is up, this starts nothing.
   */
  startRun: (run: { runId: string; action: string; subjectId?: string }) => Promise<StartRunOutcome>;
  /**
   * Writes this feature's state. Stops with `StaleGenerationError` when a deploy ran since the tick started. Return
   * `undefined` to leave the state as it is. A check writes what it decided or was asked (`phase`, `data`). It may not
   * change `operation` or `before`: those are what a restore needs, and only a run that holds the lease records them.
   */
  updateState: (update: (state: FeatureState | undefined) => FeatureState | undefined) => Promise<void>;
  /**
   * Reports a feature's own alert to the Stacktape Console, the path the foundation's failure alerts take, and returns
   * once the Console has it. For alerts such as spend protection's. `undefined` for a stack that is not connected to
   * the Console. The alert's `sourceEventId` is its identity: the Console ignores the same ID a second time.
   */
  reportAlert?: (alert: ReportAlarmEventParams) => Promise<void>;
  /** One structured log line. Never log settings values that could hold secrets, or AWS responses. */
  log: (message: string, details?: Record<string, string | number | boolean>) => void;
};

/** Why nothing may act in the stage, and the command that ends it. */
export type StagePause = {
  /** One sentence: what stopped without finishing, or which release is not in effect. */
  message: string;
  /** The command that ends the pause: it takes the stack's lease, finishes or recovers, and gives it back. */
  recovery?: string;
};

/**
 * What a check may use while the stage is paused. It cannot start a run: nothing may act in the stage. It may read,
 * write its own `phase` and `data`, and report its own alerts.
 */
export type PausedCheckContext = Omit<StageCheckContext, 'startRun'> & { pause: StagePause };

export type StageCheck = {
  /** The check runs only when this feature has an entry in the deployed settings record. */
  feature: StacktapeFeature;
  /** Short, for logs. */
  name: string;
  run: (context: StageCheckContext) => Promise<void>;
  /**
   * Runs instead of `run`, on every tick, while the stage is paused: a CLI operation stopped without finishing and left
   * the stack's lock, or the release in effect is not this function's. Nothing acts in the stage until someone runs
   * the command that ends the pause, so the context cannot start a run. Without it, the check does not run while the
   * stage is paused.
   *
   * Do here what needs no run: spend protection still reads its metrics and alerts. Return, in plain words, what the
   * pause is about to cost, such as queued messages that SQS will delete. The stage check sends it to the stage's alert
   * channels once per pause, with the command that ends the pause.
   */
  whilePaused?: (context: PausedCheckContext) => Promise<string | undefined>;
};
