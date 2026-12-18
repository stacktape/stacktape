/**
 * Stacktape JSONL Output Protocol
 *
 * Machine-readable event stream emitted in `--agent` mode (NDJSON).
 * Each stdout line is one `JsonlEvent`. The stream ends with exactly one `result` event.
 *
 * The stream only grows by addition: new fields on existing records and new record `type`s. Consumers must ignore
 * record types and fields they do not know.
 *
 * - `plan`: work the command knows it will do, sent before that work starts (all of a deploy's builds and uploads are
 *   planned before the first build), and again when it ends. See `JsonlPlanEvent`.
 * - `event`: work that runs: `started`, any number of `running`, then exactly one `completed`.
 * - `output`: lines a running activity printed.
 * - `phase`: a phase begins (`running`) and ends (its result).
 * - `stack`: a CloudFormation operation begins, with the AWS resources it is known to touch.
 * - `resource`: one of those AWS resources changes.
 * - `log`, `result`: messages and the command's single final outcome.
 *
 * `plan`, `phase`, `stack` and `resource` records appear only on stdout. The stack operation log that Stacktape keeps
 * for the Console holds the other types, because the Console's deployment log shows records it does not know as text.
 *
 * Copy these types into any consumer that needs to parse the output.
 */

export type JsonlLevel = 'info' | 'warn' | 'error';

type JsonlStackAction = 'create' | 'update' | 'delete' | 'rollback';

/** Lifecycle status of a tracked operation. */
export type JsonlEventStatus = 'started' | 'running' | 'completed';

/** How an activity or a phase ended. `skipped`: it ended without doing its work. */
export type JsonlResult = 'success' | 'error' | 'warning' | 'skipped';

/**
 * The resource of the user's configuration an activity works for: `resource` is its name exactly as the configuration
 * writes it; `part` names something inside it, such as a container or one function of a web resource.
 */
export type JsonlSubject = { resource: string; part?: string };

/** What a finished activity made or found. Its human sentence is the `completed` event's `message`. */
export type JsonlOutcome =
  | {
      kind: 'artifact';
      artifact: 'lambda-zip' | 'container-image' | 'static-files' | 'layer';
      bytes?: number;
      zippedBytes?: number;
      digest?: string;
    }
  | { kind: 'unchanged' }
  | { kind: 'count'; unit: string; value: number };

/** A real count of work done so far on a running activity. */
export type JsonlProgress = { done: number; total: number; unit?: string };

type JsonlStackResourceAction = 'CREATE' | 'UPDATE' | 'DELETE';

// ---------------------------------------------------------------------------
// Event detail — discriminated union by `kind`
// ---------------------------------------------------------------------------

/**
 * Structured metadata attached to an event.
 * Used for CloudFormation progress updates and for the agent a starting dev session runs.
 * Discriminated by the `kind` field — consumers should ignore unknown kinds.
 */
export type JsonlEventDetail = JsonlCloudFormationDetail | JsonlDevAgentDetail | JsonlDevTargetDetail;

/** The project, stage and region a starting dev session resolved, reported before it deploys anything. */
type JsonlDevTargetDetail = {
  kind: 'dev-target';
  projectName: string;
  stage: string;
  region: string;
  /** The configuration file the session read. */
  configPath?: string;
};

/** The dev agent a starting `dev --agent` session runs, reported before it is ready. */
type JsonlDevAgentDetail = {
  kind: 'dev-agent';
  agentPort: number;
  /** File holding the agent's session token (never the token itself). */
  tokenFile: string;
};

/**
 * CloudFormation stack operation progress. With `--agent` it has no `status`: it counts the resources an update plans
 * to change (every resource of a create or delete), also during an update's cleanup, and the event's `message` is
 * `<completed>/<total> resources (<percent>%) | updating: <resources> | changes: +<created> ~<updated> -<deleted>`.
 * Other JSONL output has `status`, and during the cleanup counts the old resources it removes.
 */
type JsonlCloudFormationDetail = {
  kind: 'cloudformation-progress';
  stackAction: JsonlStackAction;
  status?: 'active' | 'cleanup';
  completedCount?: number;
  totalPlanned?: number;
  /** Estimated completion percentage (0-100). */
  percent?: number;
  inProgressCount?: number;
  inProgressResources?: string[];
  /** Optional rich per-resource rows (additive; consumers may ignore). */
  inProgressDetails?: Array<{
    name: string;
    action: 'CREATE' | 'UPDATE' | 'DELETE';
    resourceType?: string;
    since?: number;
  }>;
  /** Resources completed since the preceding progress event. */
  recentlyCompleted?: Array<{
    name: string;
    action: 'CREATE' | 'UPDATE' | 'DELETE';
    resourceType?: string;
  }>;
  waitingResources?: string[];
  changeCounts?: {
    created: number;
    updated: number;
    deleted: number;
  };
};

// ---------------------------------------------------------------------------
// Data payload (shared by log and result events)
// ---------------------------------------------------------------------------

/**
 * When a payload exceeds the size guard or is unserializable, the emitter
 * replaces it with a truncation marker so consumers know data was present.
 */
type JsonlTruncatedData = {
  truncated: true;
  reason: 'data_too_large' | 'data_unserializable';
  keys?: string[];
  size?: number;
};

export type JsonlData = Record<string, unknown> | JsonlTruncatedData;

// ---------------------------------------------------------------------------
// Event types
// ---------------------------------------------------------------------------

/**
 * Tracked operation lifecycle event (start → update → finish).
 *
 * Every event belongs to a named operation (`eventType`) and carries a `status`
 * indicating where in the lifecycle it is. Related messages share the same
 * `eventType` (and `instanceId` when there are parallel instances).
 *
 * `detail` carries structured metadata when available (e.g. CloudFormation
 * resource counts during a DEPLOY phase update).
 */
export type JsonlEventEvent = {
  type: 'event';
  /** ISO-8601 timestamp of emission. */
  ts: string;
  /** High-level command phase: INITIALIZE, BUILD_AND_PACKAGE, UPLOAD, DEPLOY, POST_DEPLOY, etc. */
  phase: string;
  /** Identifies which tracked operation this belongs to (e.g. LOAD_AWS_CREDENTIALS, BUILD_CODE, UPDATE_STACK). */
  eventType: string;
  /**
   * Lifecycle position:
   * - `started`: operation just began
   * - `running`: intermediate update (additional info, progress tick)
   * - `completed`: operation finished (success or failure)
   */
  status: JsonlEventStatus;
  /** Human-readable progress text (ANSI stripped). */
  message: string;
  /**
   * Disambiguates parallel instances of the same `eventType`.
   * Not always a workload name — can be a hook name, metadata task, container, etc.
   */
  instanceId?: string;
  /** Parent tracked operation (for nested events), if known. */
  parentEventType?: string;
  /** Parent instance identifier for nested hierarchies, if known. */
  parentInstanceId?: string;
  /** Structured metadata — discriminated by `kind`. */
  detail?: JsonlEventDetail;
  /** Unique within the stream. A `plan` record with the same `id` announced this activity, when it was planned. */
  id?: string;
  /** The `id` of the enclosing activity or group (see `JsonlPlanEvent`), when nested. */
  parentId?: string;
  /** The configuration resource this activity works for. */
  subject?: JsonlSubject;
  /** On `running` events that count their work. */
  progress?: JsonlProgress;
  /** On `completed`: how the activity ended. */
  result?: JsonlResult;
  /** On `completed`: what it made or found, as data. */
  outcome?: JsonlOutcome;
  /** On `completed` with result `error`: the first line of what went wrong, without a stack trace. */
  error?: string;
};

/**
 * Work the command knows it will do. Each planned activity has two `plan` records: one when it is planned
 * (`pending`), and one when it ends, with its result (`skipped` when it never ran). Between them, an activity that
 * runs has `event` records with the same `id`. Activities that run without being planned have no `plan` records.
 *
 * A `group` is the work for one configuration resource, such as packaging a function. It has no `event` records:
 * its steps are the events, and their `parentId` is the group's `id`. A group always has `plan` records: one that was
 * not planned, such as a part of a web resource, gets its `pending` record when it starts.
 */
export type JsonlPlanEvent = {
  type: 'plan';
  ts: string;
  id: string;
  parentId?: string;
  phase: string;
  eventType: string;
  /** What the activity will do. */
  title: string;
  instanceId?: string;
  subject?: JsonlSubject;
  /** The work for one configuration resource, whose steps are the events. */
  group?: boolean;
  status: 'pending' | JsonlResult;
  /** On the end: how it ended, in words, when known. */
  message?: string;
  /** On the end: what it made or found, such as `{ kind: 'unchanged' }`. */
  outcome?: JsonlOutcome;
  /** On an `error` end: the first line of what went wrong. */
  error?: string;
};

/** A phase begins (`running`) or ends. Every phase that begins ends with its own record. */
export type JsonlPhaseEvent = {
  type: 'phase';
  ts: string;
  phase: string;
  status: 'running' | JsonlResult;
};

/** A CloudFormation operation begins (`started`), changes its action (a failed update that rolls back), or cleans up. */
export type JsonlStackEvent = {
  type: 'stack';
  ts: string;
  /** The `id` of the activity that runs the operation. */
  id: string;
  action: JsonlStackAction;
  /** `cleanup`: the update finished its changes, and CloudFormation removes the resources it replaced. */
  status: 'started' | 'cleanup';
  /** On `started`: the AWS resources the operation is known to touch. Others may appear as `resource` records. */
  resources?: Array<{
    logicalId: string;
    resourceType?: string;
    action: JsonlStackResourceAction;
    /** The configuration resource it belongs to; absent for resources the stack owns itself. */
    owner?: string;
    /** How long such a resource usually takes, when known. */
    expectedSeconds?: number;
  }>;
};

/** One AWS resource of the stack operation changes. */
export type JsonlResourceEvent = {
  type: 'resource';
  ts: string;
  logicalId: string;
  resourceType?: string;
  action: JsonlStackResourceAction;
  /**
   * `cancelled`: CloudFormation stopped the resource, or never started it, because another resource failed; it is not
   * a cause of the failure. `skipped`: CloudFormation left the resource as it was.
   */
  status: 'in-progress' | 'complete' | 'failed' | 'cancelled' | 'skipped';
  /** The configuration resource it belongs to; absent for resources the stack owns itself. */
  owner?: string;
  /** CloudFormation's reason, on a failure. */
  reason?: string;
  /**
   * The removal of the old copy of a resource the update replaced, during the update's cleanup. Its `action` is
   * `DELETE`, but the resource itself stays the update the plan announced.
   */
  cleanup?: true;
};

/**
 * Informational, warning, or error log line.
 *
 * `data` is only populated for error logs (carries `{ hints: string[] }`).
 */
export type JsonlLogEvent = {
  type: 'log';
  /** ISO-8601 timestamp of emission. */
  ts: string;
  /** Log severity. */
  level: JsonlLevel;
  /** Logical source: "cli", "console", or a command-specific identifier. */
  source: string;
  /** Log message text (ANSI stripped). */
  message: string;
  /** Optional structured payload (e.g. error hints). */
  data?: JsonlData;
};

/**
 * Child-process output (script hooks, builds, etc.).
 *
 * Consumers that don't care about build output can ignore events where `type === 'output'`.
 * When `eventType` is present, the output belongs to that tracked operation.
 */
export type JsonlOutputEvent = {
  type: 'output';
  /** ISO-8601 timestamp. */
  ts: string;
  /** Original child stream, when known. */
  stream?: 'stdout' | 'stderr';
  /** The tracked operation that produced this output, if known. */
  eventType?: string;
  /** Disambiguates parallel instances (same as on the parent event). */
  instanceId?: string;
  /** Parent tracked operation (for nested outputs), if known. */
  parentEventType?: string;
  /** Parent instance identifier for nested hierarchies, if known. */
  parentInstanceId?: string;
  /** The `id` of the activity that printed the lines. */
  id?: string;
  /** Output lines (ANSI stripped). */
  lines: string[];
};

/**
 * Exactly one per CLI invocation — the final command outcome.
 *
 * `data` carries the command return value on success, or `{ errorId?, hints? }` on failure.
 */
export type JsonlResultEvent = {
  /** ISO-8601 timestamp. */
  ts: string;
  type: 'result';
  /** Whether the command succeeded. */
  ok: boolean;
  /** Stable result code for programmatic branching (e.g. "OK", "CONFIG_ERROR"). */
  code: string;
  /** Human-readable outcome summary. */
  message: string;
  /** Command result payload (success) or error details (failure). */
  data?: JsonlData;
};

/** Union of all JSONL event types. Discriminate on the `type` field. */
export type JsonlEvent =
  | JsonlEventEvent
  | JsonlLogEvent
  | JsonlOutputEvent
  | JsonlResultEvent
  | JsonlPlanEvent
  | JsonlPhaseEvent
  | JsonlStackEvent
  | JsonlResourceEvent;
