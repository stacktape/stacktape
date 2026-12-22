/**
 * The CLI's `--agent` stream, as something a person can watch.
 *
 * The stream is the documented JSONL protocol (`apps/cli/src/app/tui-manager/output/jsonl-types.ts`). Everything here
 * comes from its own identity and facts, never from its sentences:
 *
 * - activities by `id` and `parentId`, planned ahead by `plan` records (`pending`, then their result) and run as
 *   `event` records (`started`, `running`, `completed` with a `result`);
 * - which resource of the configuration an activity works for, from its `subject`;
 * - what it made, from its `outcome`, and how far it is, from its `progress`;
 * - the phases from `phase` records, and the stack operation from the `stack` record;
 * - the AWS resources from `stack` and `resource` records, which the CLI server folds into one entry per resource
 *   (`deployment.resources`, see `apps/cli/src/init/server/deploy-resources.ts`): the record list it sends is capped.
 *
 * From these it builds the deploy's phases, its activities and its log. `steps/run/deploy-view.ts` turns them into the
 * rows the page shows.
 */

export type DeploySubject = { resource: string; part?: string };

export type DeployOutcome =
  | {
      kind: 'artifact';
      artifact: 'lambda-zip' | 'container-image' | 'static-files' | 'layer';
      bytes?: number;
      zippedBytes?: number;
      digest?: string;
    }
  | { kind: 'unchanged' }
  | { kind: 'count'; unit: string; value: number };

export type DeployProgress = { done: number; total: number; unit?: string };

type DeployResult = 'success' | 'error' | 'warning' | 'skipped';

/** One record of the stream as the page gets it: the fields of every record type, each optional. */
export type DeployRecord = {
  type: string;
  ts?: string;
  id?: string;
  parentId?: string;
  phase?: string;
  eventType?: string;
  /** `event`: started, running, completed; `plan`: pending or a result; `phase`: running or a result. */
  status?: string;
  message?: string;
  title?: string;
  instanceId?: string;
  subject?: DeploySubject;
  group?: boolean;
  progress?: DeployProgress;
  result?: DeployResult;
  outcome?: DeployOutcome;
  error?: string;
  /** `stack`: what the CloudFormation operation does. */
  action?: string;
  level?: string;
  source?: string;
  lines?: string[];
  ok?: boolean;
  code?: string;
};

/** One AWS resource of the stack operation at its latest state (`DeployResource` in `deploy-resources.ts`). */
export type DeployResource = {
  id: string;
  type?: string;
  action: 'CREATE' | 'UPDATE' | 'DELETE';
  status: 'planned' | 'in-progress' | 'complete' | 'failed' | 'cancelled' | 'skipped';
  /** The resource of the configuration it belongs to; absent for the stack's own resources. */
  owner?: string;
  expectedSeconds?: number;
  reason?: string;
  startedAt?: string;
  endedAt?: string;
};

export type ActivityStatus = 'pending' | 'running' | DeployResult;

/** One piece of work: planned, running or over. A group is the work for one resource; its steps are its children. */
export type DeployActivity = {
  id: string;
  parentId?: string;
  phase?: string;
  eventType: string;
  title: string;
  subject?: DeploySubject;
  group: boolean;
  /** A `plan` record announced it before it ran. */
  planned: boolean;
  status: ActivityStatus;
  /** How it ended, in the CLI's words. */
  message?: string;
  outcome?: DeployOutcome;
  /** The first line of what went wrong, when it failed. */
  error?: string;
  progress?: DeployProgress;
  /** Epoch milliseconds. A group starts with its first step. */
  startedAt?: number;
  endedAt?: number;
  /** The latest line it or one of its steps printed. */
  lastOutput?: string;
  children: string[];
};

export type StepStatus = 'pending' | 'running' | 'done' | 'warning' | 'failed' | 'skipped';

export type DeployPhase = {
  id: string;
  label: string;
  status: StepStatus;
  /** Epoch milliseconds, from its `phase` records. */
  startedAt?: number;
  endedAt?: number;
};

export type StackAction = 'create' | 'update' | 'delete' | 'rollback';

export type LogLevel = 'info' | 'success' | 'warn' | 'error' | 'output';

/** One row of the deploy log. A section row starts a phase; the rows after it belong to it. */
export type LogEntry = {
  key: string;
  kind: 'section' | 'line';
  /** Epoch milliseconds, when the stream said. */
  time?: number;
  level: LogLevel;
  /** The phase the row belongs to. */
  phase?: string;
  /** What wrote it: a resource of the configuration, an AWS resource's type, or nothing for the CLI itself. */
  source?: string;
  text: string;
};

export type DeployModel = {
  /** Every phase of a deploy, in order, the ones still ahead pending. */
  phases: DeployPhase[];
  /** The phase running now, or the last one that started. */
  current?: DeployPhase;
  activities: ReadonlyMap<string, DeployActivity>;
  /** Activities without a parent, in the order the stream first named them. */
  roots: readonly string[];
  /** The CloudFormation operation, once it started. `id` is the activity that runs it. */
  stack?: { id: string; action: StackAction };
  /** The stack operation's AWS resources, in its plan's order. */
  resources: DeployResource[];
  /** Warnings and errors, which are the log lines a person actually needs during a deploy. */
  notices: Array<{ level: string; message: string }>;
  log: LogEntry[];
  /** When the first record arrived and when the last did, in epoch milliseconds. */
  startedAt?: number;
  endedAt?: number;
};

/** The phase that connects the AWS account to the person's organization, when the deploy began with it. */
export const CONNECT_PHASE = 'CONNECT';

/** The phases of a deploy, in order. All are listed from the start, so the whole path is visible. */
export const DEPLOY_PHASES = ['INITIALIZE', 'BUILD_AND_PACKAGE', 'UPLOAD', 'DEPLOY', 'POST_DEPLOY'];

const PHASE_LABELS: Record<string, string> = {
  INITIALIZE: 'Getting ready',
  BUILD_AND_PACKAGE: 'Building your code',
  UPLOAD: 'Uploading to AWS',
  DEPLOY: 'Creating AWS resources',
  POST_DEPLOY: 'Finishing up'
};

const humanize = (value: string): string => {
  const words = value.toLowerCase().replaceAll('_', ' ');
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
};

/**
 * What a phase is called. The CloudFormation phase says what it does to the app: create it, change it, or undo it. A
 * deploy that changes only code (no `stack` record) updates it too.
 */
export const labelForPhase = (phase: string, action: StackAction | undefined, update = false): string => {
  if (phase !== 'DEPLOY') return PHASE_LABELS[phase] ?? humanize(phase);
  if (action === 'rollback' || action === 'delete') return 'Undoing AWS changes';
  return action === 'update' || (action === undefined && update)
    ? 'Updating AWS resources'
    : (PHASE_LABELS.DEPLOY ?? humanize(phase));
};

/**
 * The model with the connection of the AWS account as its first phase. The CLI's own stream does not say it: the
 * wizard connects before it starts the deploy.
 */
export const withConnectionPhase = (
  model: DeployModel,
  connection: { status: 'running' | 'connected' | 'failed'; startedAt: string; endedAt?: string } | undefined,
  label: string
): DeployModel => {
  if (connection === undefined) return model;
  const phase: DeployPhase = {
    id: CONNECT_PHASE,
    label,
    status: connection.status === 'running' ? 'running' : connection.status === 'connected' ? 'done' : 'failed',
    startedAt: Date.parse(connection.startedAt),
    ...(connection.endedAt === undefined ? {} : { endedAt: Date.parse(connection.endedAt) })
  };
  return {
    ...model,
    phases: [phase, ...model.phases],
    ...(connection.status === 'running' ? { current: phase } : {})
  };
};

const timeOf = (record: { ts?: string }): number | undefined => {
  if (record.ts === undefined) return undefined;
  const time = Date.parse(record.ts);
  return Number.isNaN(time) ? undefined : time;
};

export const epoch = (iso: string | undefined): number | undefined => {
  if (iso === undefined) return undefined;
  const time = Date.parse(iso);
  return Number.isNaN(time) ? undefined : time;
};

const phaseStatusOf = (status: string | undefined): StepStatus =>
  status === 'running'
    ? 'running'
    : status === 'error'
      ? 'failed'
      : status === 'warning'
        ? 'warning'
        : status === 'skipped'
          ? 'skipped'
          : 'done';

/** The level of a finished activity's log line: what its result says. */
const completionLevel = (result: DeployResult | undefined): LogLevel =>
  result === 'error' ? 'error' : result === 'warning' ? 'warn' : 'success';

const isEnded = (status: ActivityStatus) => status !== 'pending' && status !== 'running';

export type BuildOptions = {
  /** Raw lines the CLI printed outside the protocol. */
  lines?: readonly string[];
  /** How the deploy stopped, once it has: phases it never reached did not run. */
  stopped?: 'succeeded' | 'failed';
  resources?: readonly DeployResource[];
  /** The deploy changes a stack that exists: the CloudFormation phase is named for it before the stack says. */
  update?: boolean;
};

export const buildDeployModel = (records: readonly DeployRecord[], options: BuildOptions = {}): DeployModel => {
  const { lines = [], stopped, resources = [], update = false } = options;
  const phases = new Map<string, DeployPhase>();
  const activities = new Map<string, DeployActivity>();
  const roots: string[] = [];
  const notices: Array<{ level: string; message: string }> = [];
  const log: LogEntry[] = [];
  let stack: DeployModel['stack'];
  let latestPhase: string | undefined;
  let logPhase: string | undefined;
  let firstTime: number | undefined;
  let lastTime: number | undefined;

  const line = (entry: Omit<LogEntry, 'key' | 'kind' | 'phase'>, phase = logPhase) => {
    const last = log.at(-1);
    // The CLI says the same more than once: once is enough. A build's output stays whole.
    if (entry.level !== 'output' && last?.kind === 'line' && last.text === entry.text && last.source === entry.source) {
      return;
    }
    log.push({ key: `l${log.length}`, kind: 'line', ...(phase === undefined ? {} : { phase }), ...entry });
  };

  const section = (phase: string, time: number | undefined) => {
    if (logPhase === phase) return;
    logPhase = phase;
    log.push({
      key: `s${log.length}`,
      kind: 'section',
      phase,
      level: 'info',
      ...(time === undefined ? {} : { time }),
      text: labelForPhase(phase, undefined, update)
    });
  };

  /** The activity of a record, made the first time the stream names it. */
  const activityOf = (record: DeployRecord, id: string): DeployActivity => {
    const existing = activities.get(id);
    if (existing !== undefined) return existing;
    const activity: DeployActivity = {
      id,
      ...(record.parentId === undefined ? {} : { parentId: record.parentId }),
      ...(record.phase === undefined ? {} : { phase: record.phase }),
      eventType: record.eventType ?? '',
      title: record.title ?? record.message ?? humanize(record.eventType ?? ''),
      ...(record.subject === undefined ? {} : { subject: record.subject }),
      group: record.group === true,
      planned: record.type === 'plan',
      status: 'pending',
      children: []
    };
    activities.set(id, activity);
    const parent = record.parentId === undefined ? undefined : activities.get(record.parentId);
    if (parent === undefined) roots.push(id);
    else parent.children.push(id);
    return activity;
  };

  /** Who wrote a line: the resource of the configuration its activity works for. */
  /** The resource an activity works for: its own subject, or the nearest of its parents'. */
  const sourceOf = (activity: DeployActivity | undefined): string | undefined => {
    for (
      let at = activity;
      at !== undefined;
      at = at.parentId === undefined ? undefined : activities.get(at.parentId)
    ) {
      if (at.subject !== undefined) return at.subject.resource;
    }
    return undefined;
  };

  for (const record of records) {
    const time = timeOf(record);
    if (time !== undefined) {
      firstTime ??= time;
      lastTime = time;
    }

    switch (record.type) {
      case 'phase': {
        if (record.phase === undefined) break;
        const existing = phases.get(record.phase);
        const phase: DeployPhase = existing ?? {
          id: record.phase,
          label: PHASE_LABELS[record.phase] ?? humanize(record.phase),
          status: 'running'
        };
        phases.set(record.phase, phase);
        phase.status = phaseStatusOf(record.status);
        if (record.status === 'running') {
          if (time !== undefined) phase.startedAt ??= time;
          latestPhase = record.phase;
          section(record.phase, time);
        } else if (time !== undefined) {
          phase.endedAt = time;
        }
        break;
      }
      case 'plan': {
        if (record.id === undefined) break;
        const activity = activityOf(record, record.id);
        activity.planned = true;
        if (record.title !== undefined) activity.title = record.title;
        if (record.status === 'pending' || record.status === undefined) break;
        activity.status = record.status as DeployResult;
        if (record.message !== undefined) activity.message = record.message;
        if (record.outcome !== undefined) activity.outcome = record.outcome;
        if (record.error !== undefined) activity.error = record.error;
        if (time !== undefined) activity.endedAt = time;
        break;
      }
      case 'event': {
        if (record.id === undefined) break;
        const activity = activityOf(record, record.id);
        if (record.phase !== undefined) {
          activity.phase ??= record.phase;
          section(record.phase, time);
        }
        if (record.subject !== undefined) activity.subject ??= record.subject;
        if (record.status === 'started') {
          if (!isEnded(activity.status)) activity.status = 'running';
          if (time !== undefined) activity.startedAt ??= time;
          if (!activity.planned && record.message !== undefined) activity.title = record.message;
          // The start of a step inside a resource's build says little; its end says what it did.
          if (record.message !== undefined && activity.parentId === undefined) {
            line({ ...(time === undefined ? {} : { time }), level: 'info', text: record.message });
          }
        } else if (record.status === 'running') {
          if (record.progress !== undefined) activity.progress = record.progress;
        } else if (record.status === 'completed') {
          activity.status = record.result ?? 'success';
          if (record.message !== undefined) activity.message = record.message;
          if (record.outcome !== undefined) activity.outcome = record.outcome;
          if (record.error !== undefined) activity.error = record.error;
          if (time !== undefined) {
            activity.startedAt ??= time;
            activity.endedAt = time;
          }
          const source = sourceOf(activity);
          line({
            ...(time === undefined ? {} : { time }),
            level: completionLevel(record.result),
            ...(source === undefined ? {} : { source }),
            text: record.error ?? record.message ?? activity.title
          });
        }
        break;
      }
      case 'output': {
        const activity = record.id === undefined ? undefined : activities.get(record.id);
        const source = sourceOf(activity);
        for (const text of record.lines ?? []) {
          if (text.trim() === '') continue;
          if (activity !== undefined) activity.lastOutput = text.trim();
          line({
            ...(time === undefined ? {} : { time }),
            level: 'output',
            ...(source === undefined ? {} : { source }),
            text
          });
        }
        break;
      }
      case 'log': {
        if (record.message === undefined) break;
        const level: LogLevel = record.level === 'warn' ? 'warn' : record.level === 'error' ? 'error' : 'info';
        if (level === 'warn' || level === 'error') notices.push({ level, message: record.message });
        line({ ...(time === undefined ? {} : { time }), level, text: record.message });
        break;
      }
      case 'stack': {
        const action = record.action;
        if (record.id === undefined) break;
        if (action === 'create' || action === 'update' || action === 'delete' || action === 'rollback') {
          stack = { id: record.id, action };
        }
        break;
      }
      case 'result': {
        line({
          ...(time === undefined ? {} : { time }),
          level: record.ok === true ? 'success' : 'error',
          text: record.ok === true ? 'Deploy finished' : (record.message ?? 'Deploy failed')
        });
        break;
      }
      default:
        break;
    }
  }

  // A group's time is its steps' time, and a step's output is its group's latest line too.
  const spanOf = (activity: DeployActivity): void => {
    for (const childId of activity.children) {
      const child = activities.get(childId);
      if (child === undefined) continue;
      spanOf(child);
      if (child.startedAt !== undefined && (activity.startedAt === undefined || child.startedAt < activity.startedAt)) {
        activity.startedAt = child.startedAt;
      }
      if (child.lastOutput !== undefined && child.status === 'running') activity.lastOutput = child.lastOutput;
    }
    if (activity.status === 'pending' && activity.startedAt !== undefined) activity.status = 'running';
  };
  for (const id of roots) {
    const root = activities.get(id);
    if (root !== undefined) spanOf(root);
  }

  // The AWS resources' own lines in the log, where they happened.
  const merged = mergeByTime(log, resourceLines(resources));
  for (const text of lines) {
    if (text.trim() !== '') merged.push({ key: `x${merged.length}`, kind: 'line', level: 'output', text });
  }

  // Every phase of a deploy, the ones ahead pending; once it stopped, those never reached did not run.
  const listed = [...new Set([...DEPLOY_PHASES, ...phases.keys()])].map(
    (id): DeployPhase =>
      phases.get(id) ?? {
        id,
        label: PHASE_LABELS[id] ?? humanize(id),
        status: stopped === undefined ? 'pending' : 'skipped'
      }
  );
  for (const phase of listed) {
    phase.label = labelForPhase(phase.id, stack?.action, update);
    // The deploy ended while a phase ran: it ended there, with the deploy's outcome.
    if (stopped !== undefined && phase.status === 'running') {
      phase.status = stopped === 'failed' ? 'failed' : 'done';
      if (phase.endedAt === undefined && lastTime !== undefined) phase.endedAt = lastTime;
    }
  }
  for (const entry of merged) {
    if (entry.kind === 'section' && entry.phase !== undefined) {
      entry.text = listed.find((phase) => phase.id === entry.phase)?.label ?? entry.text;
    }
  }
  const current =
    listed.find((phase) => phase.status === 'running') ??
    (latestPhase === undefined ? undefined : listed.find((phase) => phase.id === latestPhase));

  return {
    phases: listed,
    ...(current === undefined ? {} : { current }),
    activities,
    roots,
    ...(stack === undefined ? {} : { stack }),
    resources: [...resources],
    notices,
    log: merged,
    ...(firstTime === undefined ? {} : { startedAt: firstTime }),
    ...(lastTime === undefined ? {} : { endedAt: lastTime })
  };
};

/** One line per AWS resource for the log: the one that says it ended takes the place of the one that said it started. */
const resourceLines = (resources: readonly DeployResource[]): LogEntry[] =>
  resources.flatMap((resource): LogEntry[] => {
    const verb =
      resource.action === 'DELETE'
        ? ['Deleting', 'Deleted']
        : resource.action === 'UPDATE'
          ? ['Updating', 'Updated']
          : ['Creating', 'Created'];
    const started = epoch(resource.startedAt);
    const ended = epoch(resource.endedAt);
    const source = resource.type;
    const common = { kind: 'line' as const, phase: 'DEPLOY', ...(source === undefined ? {} : { source }) };
    if (resource.status === 'in-progress' && started !== undefined) {
      return [{ ...common, key: `r-${resource.id}`, time: started, level: 'info', text: `${verb[0]} ${resource.id}` }];
    }
    if (ended === undefined) return [];
    if (resource.status === 'failed') {
      return [
        {
          ...common,
          key: `r-${resource.id}`,
          time: ended,
          level: 'error',
          text: `${resource.id} failed${resource.reason === undefined ? '' : `: ${resource.reason}`}`
        }
      ];
    }
    if (resource.status !== 'complete') return [];
    return [
      {
        ...common,
        key: `r-${resource.id}`,
        time: ended,
        level: 'success',
        text: `${verb[1]} ${resource.id}${started === undefined || ended - started < 1000 ? '' : ` in ${clock(ended - started)}`}`
      }
    ];
  });

/** The record log and the resources' lines as one list in time order; lines without a time stay where they are. */
const mergeByTime = (base: LogEntry[], timed: LogEntry[]): LogEntry[] => {
  if (timed.length === 0) return [...base];
  const sorted = timed.toSorted((left, right) => (left.time ?? 0) - (right.time ?? 0));
  const result: LogEntry[] = [];
  let next = 0;
  let deploySeen = false;
  for (const entry of base) {
    if (entry.phase === 'DEPLOY') deploySeen = true;
    // Resource lines belong to the CloudFormation phase: never before its section starts.
    const before = entry.time;
    if (deploySeen && before !== undefined) {
      for (let waiting = sorted[next]; waiting !== undefined && (waiting.time ?? 0) < before; waiting = sorted[next]) {
        result.push(waiting);
        next += 1;
      }
    }
    result.push(entry);
  }
  return [...result, ...sorted.slice(next)];
};

/** The activities under one, depth first. */
export const descendantsOf = (model: Pick<DeployModel, 'activities'>, id: string): DeployActivity[] => {
  const found: DeployActivity[] = [];
  const visit = (parent: string) => {
    for (const child of model.activities.get(parent)?.children ?? []) {
      const activity = model.activities.get(child);
      if (activity === undefined) continue;
      found.push(activity);
      visit(child);
    }
  };
  visit(id);
  return found;
};

/** "4 s", "1 min 12 s", "1 h 2 min": how long something took, said aloud in a sentence. Under a second is "<1 s". */
export const spokenDuration = (milliseconds: number): string => {
  if (milliseconds < 1000) return '<1 s';
  const seconds = Math.round(milliseconds / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 === 0 ? `${minutes} min` : `${minutes} min ${seconds % 60} s`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
};

/** A time as a clock, the one way the deploy's steps write time: "0:04", "3:12", "1:02:05". */
export const clock = (milliseconds: number): string => {
  const total = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = String(total % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
};
