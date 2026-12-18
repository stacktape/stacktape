import { scrubSensitiveText } from '@stacktape/console-api/sensitive-text';
import { describeErrorWithoutMessage } from '@utils/errors';
import type { OperationJournal } from './journal';
import type { OperationStore } from './store';
import { plainOperationText, safeCapturedOutput } from './text';
import type {
  ActivityDetail,
  ActivityOutcome,
  ActivityProgress,
  ActivityResult,
  ActivitySubject,
  DeploymentPhase,
  LoggableEventType,
  OperationActivity,
  PlannedStackResource,
  StackAction,
  StackResourceAction,
  StackResourceStatus
} from './types';

/** What a new activity is. */
export type ActivitySpec = {
  kind: LoggableEventType;
  title: string;
  /** The configuration resource it works for. A child of a group inherits the group's. */
  subject?: ActivitySubject;
  /** The name the wire's old `instanceId` carries. A child of a group inherits the group's. */
  instance?: string;
  label?: string;
  /** Its phase; the current one when omitted, the parent's for a child. */
  phase?: DeploymentPhase;
  detail?: ActivityDetail;
  /** It groups the work of one resource; see `OperationActivity.group`. */
  group?: boolean;
};

export type ChildActivitySpec = Omit<ActivitySpec, 'phase'> & {
  /**
   * Work the parent starts but does not wait for, such as a layer's publication that an upload starts: the parent's end
   * leaves it running, and it can begin after the parent ended. It ends with its own work.
   */
  outlivesParent?: boolean;
};
export type ActivityUpdate = {
  title?: string;
  note?: string;
  label?: string;
  progress?: ActivityProgress;
  detail?: ActivityDetail;
};
export type ActivityEnd = { message?: string | undefined; outcome?: ActivityOutcome | undefined };

/**
 * The only way to touch an activity. It holds the activity's ID, so nothing is looked up again, and it makes the
 * activity's children. An activity ends exactly once: ending it again is a programming error (ignored in production,
 * thrown in tests), and updating an ended one is ignored. Ending a parent ends its open children with its own status.
 */
export interface Activity {
  readonly id: string;
  readonly instance: string | undefined;
  readonly subject: ActivitySubject | undefined;
  readonly ended: boolean;
  /** Pending to running. */
  begin(): void;
  update(change: ActivityUpdate): void;
  /** Says whether the activity took the lines: output for one that ended is dropped. */
  output(lines: string[], stream?: 'stdout' | 'stderr' | 'diagnostic'): boolean;
  /** A running child. */
  child(spec: ChildActivitySpec): Activity;
  /** A pending child, begun later. */
  declare(spec: ChildActivitySpec): Activity;
  /** A child that ends as success when `work` returns and as error when it throws (and rethrows). */
  run<T>(spec: ChildActivitySpec, work: (activity: Activity) => Promise<T> | T): Promise<T>;
  succeed(end?: ActivityEnd): void;
  warn(end?: ActivityEnd): void;
  skip(end?: ActivityEnd): void;
  /** Records a short plain message of `error` on this activity. Never a stack trace. */
  fail(error?: unknown, end?: { message?: string | undefined }): void;
}

/** The subject of work for the configuration resource at `nameChain`: its top-level name, the rest as the part. */
export const subjectOfNameChain = (nameChain: string[] | undefined): ActivitySubject | undefined =>
  nameChain?.length
    ? { resource: nameChain[0]!, ...(nameChain.length > 1 && { part: nameChain.slice(1).join('.') }) }
    : undefined;

const MAX_ERROR_MESSAGE_LENGTH = 300;
const MAX_REASON_LENGTH = 500;

const STACK_FRAME_LINE = /^at\s+\S/;

/**
 * Failure text as the journal keeps it, and with it the `--agent` stream: without terminal sequences or stack frames,
 * with secrets masked the way failure text sent to the Console is (`scrubSensitiveText`), and at most `maxLength`
 * characters. It is masked before it is cut, so a cut never leaves part of a secret unrecognized.
 */
const journalFailureText = (lines: string[], maxLength: number): string | undefined => {
  const text = scrubSensitiveText(lines.join(' '));
  if (!text) return undefined;
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
};

const plainLines = (text: string) =>
  plainOperationText(text)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !STACK_FRAME_LINE.test(line));

/** What an error says, for the journal. An error without a message is described without where it was thrown. */
const describeError = (error: unknown): string => {
  if (!(error instanceof Error)) return String(error);
  if (error.message) return error.message;
  return describeErrorWithoutMessage(error).replace(/, thrown at [\s\S]*$/, '');
};

/** A short plain message of an error for the journal: its first line, without a stack, secrets masked, bounded. */
export const shortErrorMessage = (error: unknown): string | undefined => {
  if (error === undefined || error === null) return undefined;
  return journalFailureText(plainLines(describeError(error)).slice(0, 1), MAX_ERROR_MESSAGE_LENGTH);
};

/** CloudFormation's reason for a resource's status, for the journal: plain, secrets masked, bounded. */
export const stackResourceReason = (reason: string): string | undefined =>
  journalFailureText(plainLines(reason), MAX_REASON_LENGTH);

const isTestRun = () => process.env.NODE_ENV === 'test';

type SessionPort = { journal: OperationJournal; store: OperationStore };

class ActivityHandle implements Activity {
  private state: 'pending' | 'running' | 'ended';
  private children: ActivityHandle[] = [];

  constructor(
    private progress: OperationProgress,
    private epoch: number,
    readonly id: string,
    readonly instance: string | undefined,
    readonly subject: ActivitySubject | undefined,
    private phase: DeploymentPhase,
    private isGroup: boolean,
    begun: boolean
  ) {
    this.state = begun ? 'running' : 'pending';
  }

  get ended() {
    return this.state === 'ended';
  }

  /** The session was reset or the reporter was silent when this was made: it records nothing. */
  private get detached() {
    return this.epoch !== this.progress.epoch || this.epoch < 0;
  }

  begin() {
    if (this.state !== 'pending') return;
    this.state = 'running';
    if (this.detached) return;
    this.progress.beginActivity(this.id);
  }

  update(change: ActivityUpdate) {
    if (this.state === 'ended' || this.detached) return;
    this.progress.journalFor(this.epoch)?.append({
      type: 'activity-updated',
      activityId: this.id,
      ...(change.title !== undefined && { description: plainOperationText(change.title) }),
      ...(change.note !== undefined && { additionalMessage: plainOperationText(change.note) }),
      ...(change.label !== undefined && { label: plainOperationText(change.label) }),
      ...(change.progress !== undefined && { progress: change.progress }),
      ...(change.detail !== undefined && { detail: change.detail })
    });
  }

  output(lines: string[], stream: 'stdout' | 'stderr' | 'diagnostic' = 'diagnostic') {
    if (this.state === 'ended' || this.detached) return false;
    if (lines.length === 0) return true;
    this.progress.journalFor(this.epoch)?.append({
      type: 'activity-output',
      activityId: this.id,
      lines: lines.map((line) => safeCapturedOutput(line, stream === 'stdout' || stream === 'stderr')),
      stream
    });
    return true;
  }

  private makeChild({ outlivesParent, ...spec }: ChildActivitySpec, begun: boolean): ActivityHandle {
    const inherited = this.isGroup
      ? {
          ...(spec.instance === undefined && this.instance !== undefined && { instance: this.instance }),
          ...(spec.subject === undefined && this.subject !== undefined && { subject: this.subject })
        }
      : {};
    const handle = this.progress.createActivity(
      { ...spec, ...inherited, phase: this.phase },
      { begun, parentId: this.id, epoch: this.state === 'ended' && !outlivesParent ? -1 : this.epoch }
    );
    if (this.state !== 'ended' && !outlivesParent) this.children.push(handle);
    return handle;
  }

  child(spec: ChildActivitySpec): Activity {
    // A child of declared work means the work has begun.
    this.begin();
    return this.makeChild(spec, true);
  }

  declare(spec: ChildActivitySpec): Activity {
    return this.makeChild(spec, false);
  }

  run<T>(spec: ChildActivitySpec, work: (activity: Activity) => Promise<T> | T): Promise<T> {
    return runActivity(this.child(spec), work);
  }

  succeed(end?: ActivityEnd) {
    this.end('success', end);
  }

  warn(end?: ActivityEnd) {
    this.end('warning', end);
  }

  skip(end?: ActivityEnd) {
    this.end('skipped', end);
  }

  fail(error?: unknown, end?: { message?: string | undefined }) {
    this.end('error', end, shortErrorMessage(error));
  }

  /**
   * Ends this activity and, first, its open children: pending ones as skipped, running ones with `status`. Only skipped
   * work can end without having begun; any other end of declared work means it ran, so it begins first.
   */
  private end(status: ActivityResult, end: ActivityEnd | undefined, error?: string) {
    if (this.state === 'ended') {
      if (isTestRun()) throw new Error(`Activity ${this.id} was ended twice.`);
      return;
    }
    if (status !== 'skipped') this.begin();
    for (const child of this.children) {
      if (child.state === 'ended') continue;
      child.end(child.state === 'pending' ? 'skipped' : status, undefined);
    }
    this.state = 'ended';
    // The session's last-resort sweep may have ended it already.
    if (this.detached || !this.progress.isOpen(this.id)) return;
    this.progress.journalFor(this.epoch)?.append({
      type: 'activity-finished',
      activityId: this.id,
      status,
      ...(end?.message !== undefined && { finalMessage: plainOperationText(end.message) }),
      ...(end?.outcome !== undefined && { outcome: end.outcome }),
      ...(error !== undefined && { error })
    });
  }
}

/** What running an activity needs of it; the packaging package's activities have this shape too. */
type Endable = {
  readonly ended: boolean;
  begin?(): void;
  succeed(): void;
  fail(error?: unknown): void;
};

const runActivity = async <A extends Endable, T>(activity: A, work: (activity: A) => Promise<T> | T): Promise<T> => {
  try {
    const result = await work(activity);
    if (!activity.ended) activity.succeed();
    return result;
  } catch (error) {
    if (!activity.ended) activity.fail(error);
    throw error;
  }
};

/** Begins declared work and runs it: success when `work` returns, error when it throws (and rethrows). */
export const runDeclared = <A extends Endable, T>(activity: A, work: (activity: A) => Promise<T> | T): Promise<T> => {
  activity.begin?.();
  return runActivity(activity, work);
};

/** `runDeclared` for several activities one piece of work serves, such as functions built in one bundle. */
export const runDeclaredTogether = async <T>(activities: Endable[], work: () => Promise<T>): Promise<T> => {
  for (const activity of activities) activity.begin?.();
  try {
    const result = await work();
    for (const activity of activities) if (!activity.ended) activity.succeed();
    return result;
  } catch (error) {
    for (const activity of activities) if (!activity.ended) activity.fail(error);
    throw error;
  }
};

type SessionHooks = {
  setPhase(phase: DeploymentPhase): void;
  finishPhase(phase?: DeploymentPhase): void;
};

/**
 * Reports the progress of one CLI operation into its journal. One per session; handles carry everything else.
 * While silent (a nested operation whose progress nobody watches), it hands out handles that record nothing.
 */
export class OperationProgress {
  /** Changes on every session reset; handles from an earlier session record nothing. */
  epoch = 0;
  private activityCounter = 0;
  private detachedCounter = 0;
  private silent = false;

  constructor(
    private session: SessionPort,
    private hooks: SessionHooks
  ) {}

  /** @internal Called by the session on reset. */
  resetSession() {
    this.epoch++;
    this.activityCounter = 0;
  }

  setSilentMode(silent: boolean) {
    this.silent = silent;
  }

  get isSilent() {
    return this.silent;
  }

  setPhase(phase: DeploymentPhase) {
    if (!this.silent) this.hooks.setPhase(phase);
  }

  finishPhase(phase?: DeploymentPhase) {
    if (!this.silent) this.hooks.finishPhase(phase);
  }

  /** Work known before it runs. Begin it later, or let it end as skipped. A given `parent` makes it that one's child. */
  declare(spec: ActivitySpec, parent?: Activity): Activity {
    return parent ? parent.declare(spec) : this.createActivity(spec, { begun: false });
  }

  /** `declare` and `begin` in one. */
  start(spec: ActivitySpec, parent?: Activity): Activity {
    return parent ? parent.child(spec) : this.createActivity(spec, { begun: true });
  }

  /**
   * Begins work a caller declared in its plan, with the title, label and detail `spec` gives it now that they are known,
   * or starts `spec` as new work when nothing was declared.
   */
  begin(declared: Activity | undefined, spec: ActivitySpec): Activity {
    if (!declared) return this.start(spec);
    declared.update({
      title: spec.title,
      ...(spec.label !== undefined && { label: spec.label }),
      ...(spec.detail !== undefined && { detail: spec.detail })
    });
    declared.begin();
    return declared;
  }

  /** Ends as success when `work` returns, as error when it throws (and rethrows). */
  run<T>(spec: ActivitySpec, work: (activity: Activity) => Promise<T> | T, parent?: Activity): Promise<T> {
    return runActivity(this.start(spec, parent), work);
  }

  /** The CloudFormation operation `activity` runs, with the resources it is known to touch. */
  stackOperation(activity: Activity, action: StackAction, resources: PlannedStackResource[] = []) {
    if (this.silent || !this.isLive(activity)) return;
    this.session.journal.append({ type: 'stack-operation', activityId: activity.id, action, resources });
  }

  /** An update finished its changes; CloudFormation now removes the resources it replaced. */
  stackCleanupStarted(activity: Activity) {
    if (this.silent || !this.isLive(activity)) return;
    this.session.journal.append({ type: 'stack-cleanup-started' });
  }

  /** One AWS resource of the current stack operation changes. */
  stackResource(
    activity: Activity,
    change: {
      logicalId: string;
      resourceType?: string;
      action: StackResourceAction;
      status: Exclude<StackResourceStatus, 'planned'>;
      reason?: string;
      owner?: string;
      at?: number;
    }
  ) {
    if (this.silent || !this.isLive(activity)) return;
    const { reason, ...withoutReason } = change;
    const shownReason = reason === undefined ? undefined : stackResourceReason(reason);
    this.session.journal.append({
      type: 'stack-resource',
      ...withoutReason,
      ...(shownReason !== undefined && { reason: shownReason })
    });
  }

  /**
   * Closes the resources of a finished create or update that CloudFormation's events left open. After a success, a
   * resource still in progress is complete and a planned one needed no change. After a failure, a planned one was never
   * started. Resources an update removes stay as they are: CloudFormation deletes them after the update has ended.
   */
  stackOperationSettled(activity: Activity, outcome: 'succeeded' | 'failed') {
    if (this.silent || !this.isLive(activity)) return;
    const stack = this.session.store.getSnapshot().stack;
    if (stack?.activityId !== activity.id) return;
    for (const logicalId of stack.resourceOrder) {
      const resource = stack.resources[logicalId];
      if (!resource || resource.action === 'DELETE') continue;
      const status =
        resource.status === 'planned'
          ? outcome === 'succeeded'
            ? 'skipped'
            : 'cancelled'
          : resource.status === 'in-progress' && outcome === 'succeeded'
            ? 'complete'
            : undefined;
      if (!status) continue;
      this.session.journal.append({
        type: 'stack-resource',
        logicalId,
        action: resource.action,
        status,
        ...(resource.type !== undefined && { resourceType: resource.type }),
        ...(resource.owner !== undefined && { owner: resource.owner })
      });
    }
  }

  private isLive(activity: Activity) {
    return !!this.session.store.getSnapshot().activities[activity.id];
  }

  /** @internal */
  journalFor(epoch: number): OperationJournal | undefined {
    return epoch === this.epoch ? this.session.journal : undefined;
  }

  /** @internal */
  isOpen(id: string) {
    const status = this.session.store.getSnapshot().activities[id]?.status;
    return status === 'pending' || status === 'running';
  }

  /** @internal */
  beginActivity(id: string) {
    const activity = this.session.store.getSnapshot().activities[id];
    if (activity?.status !== 'pending') return;
    this.session.journal.append({
      type: 'activity-started',
      activity: { ...activity, status: 'running', begun: true, startTime: Date.now() }
    });
  }

  /** @internal */
  createActivity(
    spec: ActivitySpec,
    { begun, parentId, epoch = this.epoch }: { begun: boolean; parentId?: string; epoch?: number }
  ): ActivityHandle {
    const state = this.session.store.getSnapshot();
    const detached = this.silent || epoch !== this.epoch;
    const id = detached
      ? `detached:activity:${++this.detachedCounter}`
      : `${state.sessionId}:activity:${++this.activityCounter}`;
    const phase =
      spec.phase ?? (parentId ? state.activities[parentId]?.phase : undefined) ?? state.currentPhase ?? 'INITIALIZE';
    const handle = new ActivityHandle(
      this,
      detached ? -1 : epoch,
      id,
      spec.instance,
      spec.subject,
      phase,
      !!spec.group,
      begun
    );
    if (detached) return handle;
    const activity: OperationActivity = {
      id,
      eventType: spec.kind,
      description: plainOperationText(spec.title),
      phase,
      status: begun ? 'running' : 'pending',
      begun,
      startTime: Date.now(),
      outputLines: [],
      ...(parentId !== undefined && { parentActivityId: parentId }),
      ...(spec.group && { group: true }),
      ...(spec.instance !== undefined && { instanceId: spec.instance }),
      ...(spec.label !== undefined && { label: plainOperationText(spec.label) }),
      ...(spec.subject !== undefined && { subject: spec.subject }),
      ...(spec.detail !== undefined && { detail: spec.detail })
    };
    this.session.journal.append(
      { type: begun ? 'activity-started' : 'activity-declared', activity },
      activity.startTime
    );
    return handle;
  }
}

/** A handle that records nothing, for code that runs outside any reported operation. */
export const createDetachedActivity = (): Activity => {
  const ended = { value: false };
  const detached: Activity = {
    id: 'detached',
    instance: undefined,
    subject: undefined,
    get ended() {
      return ended.value;
    },
    begin: () => {},
    update: () => {},
    output: () => false,
    child: () => createDetachedActivity(),
    declare: () => createDetachedActivity(),
    run: (_spec, work) => runActivity(createDetachedActivity(), work),
    succeed: () => {
      ended.value = true;
    },
    warn: () => {
      ended.value = true;
    },
    skip: () => {
      ended.value = true;
    },
    fail: () => {
      ended.value = true;
    }
  };
  return detached;
};
