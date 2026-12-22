import type { ConfigResources } from '../../config-resources';
import {
  CONNECT_PHASE,
  descendantsOf,
  epoch,
  type ActivityStatus,
  type DeployActivity,
  type DeployModel,
  type DeployOutcome,
  type DeployPhase,
  type DeployResource,
  type StepStatus
} from '../../deploy-model';
import { resourceOrder } from '../../part-names';
import { waitNoun } from './aws-types';

/**
 * The deploy as the Deploying screen lists it: every step, and in each the resources of the configuration it works on,
 * in the order every screen lists them, then the rest of its work. All of it from the stream's facts
 * (`deploy-model.ts`): a row's state from its activities' results and its AWS resources' states, its counts from those
 * resources and from the plan, what it made from its outcome.
 */

/**
 * Where one row is. `unchanged`: the deploy had nothing to do for it (an unchanged build, a resource an update does not
 * touch). `stopped`: the deploy ended before it got there or while it ran, without this row failing.
 */
export type RowStatus = 'waiting' | 'running' | 'done' | 'unchanged' | 'warning' | 'failed' | 'stopped';

/** One resource of the configuration in one step. */
export type PartRow = {
  /** Its name in the configuration. */
  name: string;
  status: RowStatus;
  startedAt?: number;
  endedAt?: number;
  /** Of its uploads or its AWS resources, how many are over, when there is more than one. */
  count?: { done: number; total: number };
  /** What it made, from its outcome. */
  made?: DeployOutcome;
  /** Its build's latest line of output, while it runs. */
  output?: string;
  /** A running step of its build, in the CLI's words, while it has printed nothing. */
  doing?: string;
  /** A real count of the work it is doing now: an upload's percent. */
  progress?: { done: number; total: number; unit?: string };
  /** The AWS resource it waits for the longest: the one in progress with the longest usual time. */
  waitsFor?: DeployResource;
  /** What went wrong: AWS's reason, or the CLI's error. */
  failure?: string;
  /** One level down: its AWS resources in this step. */
  aws: DeployResource[];
  /** One level down: the parts of it built on their own (the functions of a web app), as rows. */
  parts: PartRow[];
};

/** Work of a step that is for no one resource: loading credentials, preparing the template. */
export type WorkRow = {
  id: string;
  /** What the CLI calls the activity. */
  eventType: string;
  title: string;
  status: RowStatus;
  startedAt?: number;
  endedAt?: number;
  failure?: string;
  /** Its count, when it reported one. */
  outcome?: DeployOutcome;
};

export type StepView = {
  phase: DeployPhase;
  parts: PartRow[];
  work: WorkRow[];
  /** How far the step is, from its plan or its AWS resources. Absent for steps that count nothing. */
  count?: { done: number; total: number };
  /** The AWS resources the stack operation makes for the stack itself, not for one resource of the configuration. */
  stackOwn: DeployResource[];
};

type Context = {
  resources: ConfigResources;
  /** The deploy changes a stack that exists. */
  update: boolean;
  /** The deploy is over: what never ran stopped, and nothing runs any more. */
  stopped?: 'succeeded' | 'failed';
};

/**
 * AWS's reason as a person reads it: without CloudFormation's wrapper around a resource handler's message and without
 * its request tokens and error codes.
 */
export const awsReason = (reason: string): string =>
  reason
    .replace(/^Resource handler returned message:\s*"([\s\S]*)"\s*(?=\(|$)/, '$1 ')
    .replace(/\s*\((?:RequestToken|HandlerErrorCode|Service|Status Code|Request ID):[^)]*\)/g, '')
    .trim();

const isOver = (status: ActivityStatus) => status !== 'pending' && status !== 'running';

const RESOURCE_OVER: ReadonlySet<DeployResource['status']> = new Set(['complete', 'failed', 'skipped']);

export const isResourceOver = (resource: DeployResource) => RESOURCE_OVER.has(resource.status);

/** AWS stopped or never started it because another resource failed: nothing more happens to it, and it is not done. */
export const isResourceCancelled = (resource: DeployResource) => resource.status === 'cancelled';

/** The state of several activities together, as one row. */
const statusOfActivities = (activities: readonly DeployActivity[], stopped: Context['stopped']): RowStatus => {
  if (activities.length === 0) return 'waiting';
  if (activities.some((activity) => activity.status === 'error')) return 'failed';
  if (activities.every((activity) => isOver(activity.status))) {
    if (activities.every((activity) => activity.status === 'skipped')) return 'unchanged';
    return activities.some((activity) => activity.status === 'warning') ? 'warning' : 'done';
  }
  if (stopped !== undefined) return 'stopped';
  return activities.some((activity) => activity.status !== 'pending') ? 'running' : 'waiting';
};

const span = (
  items: ReadonlyArray<{ startedAt?: number | undefined; endedAt?: number | undefined }>,
  over: boolean
) => {
  const starts = items.flatMap((item) => (item.startedAt === undefined ? [] : [item.startedAt]));
  const ends = items.flatMap((item) => (item.endedAt === undefined ? [] : [item.endedAt]));
  return {
    ...(starts.length === 0 ? {} : { startedAt: Math.min(...starts) }),
    ...(!over || ends.length === 0 ? {} : { endedAt: Math.max(...ends) })
  };
};

/** The most telling outcome among a row's activities: an image or a bundle over "unchanged". */
const madeOf = (activities: readonly DeployActivity[]): DeployOutcome | undefined => {
  const outcomes = activities.flatMap((activity) => (activity.outcome === undefined ? [] : [activity.outcome]));
  return (
    outcomes.find((outcome) => outcome.kind === 'artifact') ?? outcomes.find((outcome) => outcome.kind === 'count')
  );
};

/** Of the AWS resources in progress, the one AWS usually takes longest with; without times, the one started first. */
export const slowestRunning = (resources: readonly DeployResource[]): DeployResource | undefined =>
  resources
    .filter((resource) => resource.status === 'in-progress')
    .toSorted(
      (left, right) =>
        (right.expectedSeconds ?? 0) - (left.expectedSeconds ?? 0) ||
        (left.startedAt ?? '').localeCompare(right.startedAt ?? '')
    )[0];

/** A row for one resource of the configuration from its activities in one step: a build, its uploads. */
const activityRow = (
  name: string,
  own: readonly DeployActivity[],
  model: DeployModel,
  context: Context,
  isPart = false
): PartRow => {
  const ids = new Set(own.map((activity) => activity.id));
  // The topmost of its activities: a build's group, each of its uploads.
  const units = own.filter(
    (activity) => activity.parentId === undefined || !ids.has(activity.parentId) || activity.subject?.part !== undefined
  );
  const wholes = units.filter((activity) => activity.subject?.part === undefined);
  // A part is its own group; a resource is its group, or its uploads when it has no whole.
  const counted = isPart ? units.slice(0, 1) : wholes.length > 0 ? wholes : units;
  const status = statusOfActivities(counted, context.stopped);
  const inside = counted.flatMap((activity) => [activity, ...descendantsOf(model, activity.id)]);
  const running = inside.filter((activity) => activity.status === 'running' && !activity.group);
  const failed = inside.find((activity) => activity.status === 'error' && activity.error !== undefined);
  const made = madeOf(inside);
  const output = counted.findLast((activity) => activity.lastOutput !== undefined)?.lastOutput;
  const progress = running.findLast((activity) => activity.progress !== undefined)?.progress;
  // A part is one level down, once: its own row has no parts.
  const parts = isPart
    ? []
    : own.flatMap((activity) => {
        const part = activity.group ? activity.subject?.part : undefined;
        return part === undefined
          ? []
          : [activityRow(part, [activity, ...descendantsOf(model, activity.id)], model, context, true)];
      });
  const doing = running.at(-1)?.title;
  return {
    name,
    status,
    ...span(counted, status !== 'running' && status !== 'waiting'),
    ...(counted.length > 1
      ? { count: { done: counted.filter((activity) => isOver(activity.status)).length, total: counted.length } }
      : {}),
    ...(made === undefined ? {} : { made }),
    ...(status === 'running' && output !== undefined ? { output } : {}),
    ...(status === 'running' && doing !== undefined ? { doing } : {}),
    ...(status === 'running' && progress !== undefined ? { progress } : {}),
    ...(failed?.error === undefined ? {} : { failure: failed.error }),
    aws: [],
    parts
  };
};

/**
 * A resource of the configuration with nothing planned for it: the deploy leaves it as it is. What the step will do is
 * known once the stack operation planned it, or once the step is over.
 */
const unplannedStatus = (model: DeployModel, context: Context, phase: DeployPhase): RowStatus =>
  model.stack !== undefined || phase.status === 'done' || phase.status === 'warning' || phase.status === 'failed'
    ? 'unchanged'
    : context.stopped === undefined
      ? 'waiting'
      : 'stopped';

/** How a resource of the configuration stands while CloudFormation works. */
const stackRowStatus = (
  aws: readonly DeployResource[],
  fromActivities: PartRow | undefined,
  model: DeployModel,
  context: Context,
  phase: DeployPhase,
  resourceFailed: boolean
): RowStatus => {
  if (resourceFailed || fromActivities?.status === 'failed') return 'failed';
  if (aws.length === 0 && fromActivities === undefined) return unplannedStatus(model, context, phase);
  const started = aws.some((resource) => resource.status !== 'planned');
  // AWS gave up on the rest of it after another resource failed, and works on none of it any more.
  const gaveUp = aws.some(isResourceCancelled) && !aws.some((resource) => resource.status === 'in-progress');
  return aws.every(isResourceOver) && (fromActivities === undefined || isDoneStatus(fromActivities.status))
    ? aws.length === 0 && fromActivities?.status === 'unchanged'
      ? 'unchanged'
      : 'done'
    : context.stopped !== undefined || (gaveUp && fromActivities?.status !== 'running')
      ? 'stopped'
      : started || fromActivities?.status === 'running'
        ? 'running'
        : 'waiting';
};

/** A resource of the configuration while CloudFormation works: its AWS resources, and what else the step ran for it. */
const stackRow = (
  name: string,
  aws: readonly DeployResource[],
  own: readonly DeployActivity[],
  model: DeployModel,
  context: Context,
  phase: DeployPhase
): PartRow => {
  const done = aws.filter(isResourceOver).length;
  const failedResource = aws.find((resource) => resource.status === 'failed');
  const fromActivities = own.length === 0 ? undefined : activityRow(name, own, model, context);
  const status = stackRowStatus(aws, fromActivities, model, context, phase, failedResource !== undefined);
  const timed = aws.map((resource) => ({ startedAt: epoch(resource.startedAt), endedAt: epoch(resource.endedAt) }));
  const waitsFor = status === 'running' ? slowestRunning(aws) : undefined;
  const failure = failedResource?.reason === undefined ? fromActivities?.failure : awsReason(failedResource.reason);
  return {
    name,
    status,
    ...span([...timed, ...(fromActivities === undefined ? [] : [fromActivities])], status !== 'running'),
    ...(aws.length > 0
      ? { count: { done, total: aws.length } }
      : fromActivities?.count === undefined
        ? {}
        : { count: fromActivities.count }),
    ...(fromActivities?.doing === undefined || status !== 'running' ? {} : { doing: fromActivities.doing }),
    ...(waitsFor === undefined ? {} : { waitsFor }),
    ...(failure === undefined ? {} : { failure }),
    aws: [...aws],
    parts: []
  };
};

const isDoneStatus = (status: RowStatus) => status === 'done' || status === 'unchanged' || status === 'warning';

const workStatus = (activity: DeployActivity, stopped: Context['stopped']): RowStatus => {
  const status = statusOfActivities([activity], stopped);
  // A step that ended without doing anything (nothing to clean up) is over all the same.
  return status === 'unchanged' ? 'done' : status;
};

const workRow = (activity: DeployActivity, stopped: Context['stopped']): WorkRow => {
  const row: WorkRow = {
    id: activity.id,
    eventType: activity.eventType,
    title: activity.title,
    status: workStatus(activity, stopped)
  };
  if (activity.startedAt !== undefined) row.startedAt = activity.startedAt;
  if (activity.endedAt !== undefined) row.endedAt = activity.endedAt;
  if (activity.error !== undefined) row.failure = activity.error;
  if (activity.outcome !== undefined) row.outcome = activity.outcome;
  return row;
};

/** Every step of the deploy, with its rows. The account connection, when there is one, is a step without rows. */
export const deploySteps = (model: DeployModel, context: Context): StepView[] => {
  const names = resourceOrder(context.resources).map(([name]) => name);
  const all = [...model.activities.values()];
  /** Activities that work for a resource of the configuration, or contain one that does. */
  const hasSubject = (activity: DeployActivity): boolean =>
    activity.subject !== undefined || descendantsOf(model, activity.id).some((child) => child.subject !== undefined);

  return model.phases.map((phase): StepView => {
    if (phase.id === CONNECT_PHASE) return { phase, parts: [], work: [], stackOwn: [] };
    const inPhase = all.filter((activity) => activity.phase === phase.id);
    const bySubject = new Map<string, DeployActivity[]>();
    for (const activity of inPhase) {
      const name = activity.subject?.resource;
      if (name === undefined) continue;
      bySubject.set(name, [...(bySubject.get(name) ?? []), activity]);
    }

    const isStack = phase.id === 'DEPLOY';
    const stackResources = isStack ? model.resources : [];
    const owned = (name: string) => stackResources.filter((resource) => resource.owner === name);
    // The CloudFormation step lists every resource of the app from its start; the others list what they work on.
    const listed = isStack
      ? names
      : names
          .filter((name) => bySubject.has(name))
          .concat([...bySubject.keys()].filter((name) => !names.includes(name)));
    const parts = listed.map((name) =>
      isStack
        ? stackRow(name, owned(name), bySubject.get(name) ?? [], model, context, phase)
        : activityRow(name, bySubject.get(name) ?? [], model, context)
    );

    // Work for no one resource: what started in this step and is not the container of the rows above or the stack.
    const isContainer = (activity: DeployActivity) => activity.id === model.stack?.id || hasSubject(activity);
    const shown = (activity: DeployActivity) => {
      if (activity.subject !== undefined || isContainer(activity)) return false;
      const parent = activity.parentId === undefined ? undefined : model.activities.get(activity.parentId);
      // A step of shown work is part of it; a step of a container (the shared code of the functions) is work itself.
      return parent === undefined || isContainer(parent);
    };
    const work = inPhase.filter(shown).map((activity) => workRow(activity, context.stopped));

    const stackOwn = stackResources.filter((resource) => resource.owner === undefined);
    // A stack operation counts its AWS resources; other steps (and a deploy that only updates code) their rows' work.
    const count =
      stackResources.length > 0
        ? { done: stackResources.filter(isResourceOver).length, total: stackResources.length }
        : unitCount(parts.filter((part) => bySubject.has(part.name)));
    return { phase, parts, work, stackOwn, ...(count === undefined ? {} : { count }) };
  });
};

/** How many of the rows are over, each counted by its own count when it has one (a web app's four uploads). */
const unitCount = (parts: readonly PartRow[]): { done: number; total: number } | undefined => {
  const total = parts.reduce((sum, part) => sum + (part.count?.total ?? 1), 0);
  if (total === 0) return undefined;
  const done = parts.reduce(
    (sum, part) => sum + (part.count?.done ?? (part.status === 'waiting' || part.status === 'running' ? 0 : 1)),
    0
  );
  return { done, total };
};

/**
 * The share of a step that is over, from 0 to 1: its count, or all of it once it ended. While the step waits for an AWS
 * resource that takes minutes (`wait`, from `longestWait`), it is no further than its time against AWS's usual time for
 * that resource: 76 of 77 resources in the first minute of a 16-minute database would fill the bar and then leave it
 * still until the end.
 */
export const stepShare = (step: StepView, wait?: DeployResource, now?: number): number => {
  if (step.phase.status === 'done' || step.phase.status === 'warning' || step.phase.status === 'skipped') return 1;
  if (step.phase.status === 'pending' || step.count === undefined || step.count.total === 0) return 0;
  const counted = Math.min(1, step.count.done / step.count.total);
  if (
    step.phase.status !== 'running' ||
    wait?.expectedSeconds === undefined ||
    now === undefined ||
    step.phase.startedAt === undefined
  ) {
    return counted;
  }
  const waited = Math.max(0, now - step.phase.startedAt) / (wait.expectedSeconds * 1000);
  // Late is not done: the last twentieth is the resource's own end.
  return Math.min(counted, waited, 0.95);
};

/** The step a person is on: the one running, or where the deploy ended. */
export const currentStep = (steps: readonly StepView[]): StepView | undefined =>
  steps.find((step) => step.phase.status === 'running') ??
  steps.find((step) => step.phase.status === 'failed') ??
  steps.findLast((step) => step.phase.status !== 'pending' && step.phase.status !== 'skipped');

export type { StepStatus };

/** "about 16 min", "under a minute". */
export const aboutMinutes = (seconds: number) =>
  seconds < 60 ? 'under a minute' : `about ${Math.round(seconds / 60)} min`;

/** What each step does, said once under the meter while that step has nothing better to say. */
const STEP_DETAILS: Readonly<Record<string, string>> = {
  INITIALIZE: 'Stacktape is reading your config and checking your AWS account.',
  BUILD_AND_PACKAGE: 'The build runs on your computer.',
  UPLOAD: 'Stacktape is uploading the build to your AWS account.',
  POST_DEPLOY: "Stacktape is reading your app's addresses.",
  [CONNECT_PHASE]: 'Adding one IAM role in eu-west-1 for the Stacktape Console.'
};

/**
 * The AWS resource the stack operation waits for longest: of those not over, the one AWS usually takes longest with,
 * started or not. Only one that takes a minute or more is worth a sentence.
 */
export const longestWait = (resources: readonly DeployResource[]): DeployResource | undefined =>
  resources
    .filter(
      (resource) => !isResourceOver(resource) && !isResourceCancelled(resource) && (resource.expectedSeconds ?? 0) >= 60
    )
    .toSorted(
      (left, right) =>
        (right.expectedSeconds ?? 0) - (left.expectedSeconds ?? 0) ||
        Number(right.status === 'in-progress') - Number(left.status === 'in-progress')
    )[0];

/** A noun as it reads inside a sentence: "database server", but "CDN", "TLS certificate", "Redis" and "CloudFront distribution". */
export const midSentence = (noun: string) =>
  /^(?:[A-Z]{2,}|[A-Z][a-z]+[A-Z]|Redis\b)/.test(noun) ? noun : `${noun.charAt(0).toLowerCase()}${noun.slice(1)}`;

/** The step's real count ("12 of 19 AWS resources"), when it has more than one of something to do. */
const stepCount = (step: StepView | undefined, id: string): string | undefined => {
  const counted = step?.count !== undefined && id !== 'INITIALIZE' && step.count.total > 1 ? step.count : undefined;
  return counted === undefined
    ? undefined
    : `${counted.done} of ${counted.total} ${id === 'DEPLOY' ? 'AWS resources' : id === 'UPLOAD' ? 'uploads' : 'builds'}`;
};

/**
 * What to say about the step the deploy is on: its real count ("12 of 19 AWS resources"), and what it waits for with
 * AWS's usual time for it, or else what the step does. `late`: the slowest resource has taken half as long again as
 * AWS usually needs.
 */
export const stepNote = (
  step: StepView | undefined,
  model: DeployModel,
  now: number,
  rollingBack = false
): { count?: string; detail?: string; late?: DeployResource; wait?: DeployResource } => {
  const id = step?.phase.id ?? 'INITIALIZE';
  const count = stepCount(step, id);
  if (rollingBack) return { ...(count === undefined ? {} : { count }), detail: 'AWS is undoing the changes.' };
  const wait = id === 'DEPLOY' ? longestWait(model.resources) : undefined;
  const since = wait?.status === 'in-progress' ? epoch(wait.startedAt) : undefined;
  const isLate =
    wait?.expectedSeconds !== undefined && since !== undefined && now - since > wait.expectedSeconds * 1500;
  const detail =
    wait === undefined
      ? STEP_DETAILS[id]
      : `AWS usually needs ${aboutMinutes(wait.expectedSeconds ?? 0)} for the ${midSentence(waitNoun(wait.type))}.`;
  return {
    ...(count === undefined ? {} : { count }),
    ...(isLate || detail === undefined ? {} : { detail }),
    ...(isLate ? { late: wait } : {}),
    ...(wait === undefined ? {} : { wait })
  };
};
