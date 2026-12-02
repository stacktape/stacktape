/**
 * What the CLI, the `database-size` stage check and the `database-resize` workflow share for `autoResize`. Kept apart
 * from the workflow's code, which the CLI must not load.
 *
 * `autoResize` keeps a database's instance size right within the bounds of its config: a daily check proposes a move,
 * a person approves it where the policy asks for that, and the workflow moves the database at the proposal's due time
 * with the short-pause steps of `src/domain/database-resize` (Aurora: a temporary instance and two fail-overs; RDS:
 * Blue/Green). After a move down the check watches the database and moves it back when it gets worse.
 *
 * Everything here is read by code that already runs in customers' accounts. A run keeps the version that started it,
 * so a change must stay readable by the previous version until its runs have ended.
 */

import { createHash } from 'node:crypto';
import type { StageStateRecord } from '../stage-runtime/stage-state';

export const AUTO_RESIZE_FEATURE = 'database-resize' as const;

/**
 * What a run may be started with. Every action is the stage check's own and needs its generation (`authorizedBy`):
 * a run started by hand with any input is refused before it reads anything. Nothing in a run's input approves a move:
 * a person does that by answering the `approval` callback of the proposal's approval run, which needs the separate IAM
 * permission `lambda:SendDurableExecutionCallbackSuccess`, and the answer must name the proposal's plan.
 *
 * - `approval`: waits for a person's answer to one proposal and records it. Changes no resource.
 * - `resize`: moves the database of a due proposal, or continues a move a run before it left half-way.
 * - `cleanup`: deletes the RDS instance a move kept for its watch window, once that window has passed.
 */
export const AUTO_RESIZE_ACTIONS = ['approval', 'resize', 'cleanup'] as const;
export type AutoResizeAction = (typeof AUTO_RESIZE_ACTIONS)[number];

/** The callback the approval run waits on. The CLI and the Console answer it; the result names the plan. */
export const AUTO_RESIZE_CALLBACK = 'approval' as const;

/** What a person sends as the callback's result: the plan they saw. A result for another plan approves nothing. */
export type AutoResizeCallbackResult = { planId: string };

/** IDs of proposals: also run subjects. */
export const PROPOSAL_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

export type AutoResizeApproval = 'always' | 'production' | 'never';

/** One size the database may run on, smallest first, with what the deploy's price list said about it. */
export type SizeStep = {
  instanceClass: string;
  vcpu: number | null;
  memoryGib: number | null;
  /** List price per hour of one instance, in the region, at deploy time. */
  usdPerHour: number | null;
};

/** One database with `autoResize`, as the deploy describes it in the settings record. */
export type AutoResizeDatabase = {
  /** The config's resource name. */
  resourceName: string;
  kind: 'rds' | 'aurora';
  /** The config's engine type (`postgres`, `aurora-postgresql`, …). */
  engineType: string;
  /** RDS: the primary instance's identifier. Aurora: the cluster's. */
  databaseId: string;
  /** Every instance that moves: RDS the primary and its read replicas, Aurora the cluster's instances. */
  instanceIds: string[];
  smallest: string;
  largest: string;
  approval: AutoResizeApproval;
  /** The sizes between `smallest` and `largest`, smallest first. A move goes one step at a time. */
  ladder: SizeStep[];
};

/**
 * How long things take. The defaults are what customers get; a real-AWS test shortens them through a test-only setting
 * of the deploy instead of waiting days.
 */
export type AutoResizeTiming = {
  /** How often the check evaluates a database's size. */
  evaluateEveryMinutes: number;
  /** How far back it looks. */
  windowMinutes: number;
  /** The metric period of that look. */
  periodSeconds: number;
  /** The least data it needs since the last move before it proposes anything. */
  minimumDataMinutes: number;
  /** A proposal that needs a person is due no sooner than this. */
  approvalLeadMinutes: number;
  /** A test sets this: the proposal is due after these minutes instead of at the quietest hour. */
  dueInMinutes?: number;
  /** How long after its due time a proposal may still start. */
  startWindowMinutes: number;
  /** How long a move down is watched. On RDS the previous instance is kept as long. */
  watchMinutes: number;
  /** The metric period of the watch. */
  watchPeriodSeconds: number;
  /** At most one planned move in this time. A move back does not count. */
  cooldownMinutes: number;
};

export const DEFAULT_TIMING: AutoResizeTiming = {
  evaluateEveryMinutes: 24 * 60,
  windowMinutes: 14 * 24 * 60,
  periodSeconds: 3600,
  minimumDataMinutes: 7 * 24 * 60,
  approvalLeadMinutes: 12 * 60,
  startWindowMinutes: 120,
  watchMinutes: 24 * 60,
  watchPeriodSeconds: 300,
  cooldownMinutes: 3 * 24 * 60
};

/** The settings entry of the feature (`settingsFields`). */
export type AutoResizeSettings = {
  databases: AutoResizeDatabase[];
  /** Only in a Stacktape test: shorter times. */
  testTiming?: Partial<AutoResizeTiming>;
};
export const AUTO_RESIZE_SETTINGS_FIELDS = ['databases', 'testTiming'] as const;

export const timingOf = (settings: Pick<AutoResizeSettings, 'testTiming'> | undefined): AutoResizeTiming => ({
  ...DEFAULT_TIMING,
  ...settings?.testTiming
});

/** What a proposal's approval is bound to. A change of any of it makes the proposal void. */
export type AutoResizePlan = {
  planId: string;
  resourceName: string;
  databaseId: string;
  /** The size of each instance when the move was proposed. */
  fromClasses: Record<string, string>;
  toClass: string;
  expiresAt: string;
  /**
   * After a move down: the approval also covers moving back to the size before it, if the watch finds the database
   * worse. The approval text says so.
   */
  coversMoveBack: boolean;
};

export type ProposalEnd =
  | 'done'
  /** A person refused it. */
  | 'rejected'
  /** Nobody answered before its time. */
  | 'not-answered'
  /** It could not start before its start window ended. */
  | 'expired'
  /** What it was about changed: the size, the bounds, the policy, the stage type, the database. */
  | 'void'
  /** The move started and stopped before its end; see `note`. */
  | 'failed'
  /** The run refused it: the answer named another plan, or the database no longer fits the smaller size. */
  | 'refused'
  /** `autoResize` was turned off or the stage was deleted. */
  | 'feature-off';

export type ResizeProposal = {
  proposalId: string;
  resourceName: string;
  /** `back`: the move back after a move down that made the database worse. */
  direction: 'down' | 'up' | 'back';
  fromClass: string;
  toClass: string;
  /** One or two plain sentences with the numbers. */
  reason: string;
  /** Scalars only. */
  facts: Record<string, number | string>;
  /** The same as `plan.planId`, for readers that look at the proposal only. */
  planId: string;
  plan: AutoResizePlan;
  proposedAt: string;
  /** When the move is to start: the quietest hour seen. */
  dueAt: string;
  /** Until when it may start (and be approved). */
  expiresAt: string;
  approval: 'pending' | 'approved' | 'rejected' | 'not-needed';
  state: 'proposed' | 'running' | 'done' | 'ended';
  /** The run that waits for a person's answer, and whether it waits now. */
  approvalRunArn: string | null;
  awaiting: 'approval' | null;
  approvedAt: string | null;
  /** The run that moves the database now, and when it last showed it is alive. */
  resizeRunArn: string | null;
  heartbeatAt: string | null;
  /** How many resize runs the check started for it, and when it started the last one. */
  attempts?: number;
  lastRunStartedAt?: string | null;
  /** The stack's generation the check started the last resize run for. After a deploy the next run starts at once. */
  runGeneration?: number;
  /**
   * The generation of the run that last showed it is alive, written by that run. A run of an earlier generation stopped
   * at the deploy that moved it, so the next run takes the move over at once.
   */
  heartbeatGeneration?: number;
  startedAt: string | null;
  endedAt: string | null;
  endedBy: ProposalEnd | null;
  note: string | null;
  /** A move back names the move it undoes. */
  undoes?: string;
  /** Monthly list price difference of the move, positive when it costs more. Null when unknown. */
  monthlyUsdChange: number | null;
};

/** One finished move, for the stage's history. */
export type ResizeEvent = {
  at: string;
  resourceName: string;
  fromClass: string;
  toClass: string;
  direction: 'down' | 'up' | 'back';
  proposalId: string;
  /** `person`: approved by a person. `earlier-approval`: a move back covered by the move's approval. */
  approvedBy: 'person' | 'not-needed' | 'earlier-approval';
  /** The longest pause of writes is not measured here; the minutes the whole move took are. */
  minutes: number;
};

/** What the check keeps per database between ticks. */
export type DatabaseTrack = {
  /** When the size was last evaluated. */
  evaluatedAt?: string;
  /** The outcome of that evaluation, in plain words, for `status` views. */
  lastEvaluation?: { at: string; outcome: 'no-change' | 'proposed' | 'not-enough-data' | 'cannot-move'; note: string };
  /** The last move that was not a move back: the next planned move waits `cooldownMinutes` after it. */
  lastPlannedMoveAt?: string;
  /** The last move of any kind: evaluations look only at data after it. */
  lastMoveAt?: string;
  /** After a move down: until when the database is watched, and the size to move back to. */
  watch?: { proposalId: string; since: string; until: string; backTo: string; movedTo: string };
  /** The cleanup of the previous RDS instance a move kept: the run subject, and the runs started for it. */
  cleanup?: { cleanupId: string; attempts: number; startedAt: string };
};

export type AutoResizeData = {
  formatVersion: 1;
  databases: Record<string, DatabaseTrack>;
  /** Newest first: every open proposal, plus at most `KEPT_ENDED_PROPOSALS` ended ones. */
  proposals: ResizeProposal[];
  /** Newest first, at most `KEPT_EVENTS`. */
  history: ResizeEvent[];
};

export const KEPT_ENDED_PROPOSALS = 30;
export const KEPT_EVENTS = 50;

export const emptyAutoResizeData = (): AutoResizeData => ({
  formatVersion: 1,
  databases: {},
  proposals: [],
  history: []
});

/** The feature's data from the state record. `undefined` for a format this code does not know. */
export const readAutoResizeData = (data: Record<string, unknown> | undefined): AutoResizeData | undefined => {
  if (!data) return emptyAutoResizeData();
  if (data.formatVersion !== 1) return undefined;
  return {
    formatVersion: 1,
    databases: (data.databases as AutoResizeData['databases']) ?? {},
    proposals: Array.isArray(data.proposals) ? (data.proposals as ResizeProposal[]) : [],
    history: Array.isArray(data.history) ? (data.history as ResizeEvent[]) : []
  };
};

export const isOpenProposal = (proposal: ResizeProposal) =>
  proposal.state === 'proposed' || proposal.state === 'running';

/**
 * The databases whose move a resize run has claimed (`running`). The run gives the stage's lease back between its
 * steps, so another workflow can act in between; sleep leaves these databases running until the move is done.
 */
export const databasesBeingMoved = (record: Pick<StageStateRecord, 'features'> | undefined): string[] =>
  (readAutoResizeData(record?.features[AUTO_RESIZE_FEATURE]?.data)?.proposals ?? [])
    .filter(({ state }) => state === 'running')
    .map(({ resourceName }) => resourceName);

/** Keeps the open proposals and the newest ended ones. */
/**
 * Whether the stage counts as production now, although the settings in effect may say it does not: the state record's
 * production mark (`StageStateRecord.production`), which a deploy or a rollback records and every feature reads.
 */
export const productionMarkedIn = (record: Pick<StageStateRecord, 'production'> | undefined) =>
  Boolean(record?.production);

/** The Console reads a proposal's `reason` and `note` up to this length; a longer one would hide the stage's controls. */
export const PROPOSAL_TEXT_MAX_LENGTH = 500;
const bounded = <Text extends string | null>(text: Text): Text =>
  typeof text === 'string' && text.length > PROPOSAL_TEXT_MAX_LENGTH
    ? (`${text.slice(0, PROPOSAL_TEXT_MAX_LENGTH - 1)}…` as Text)
    : text;

/**
 * The proposals every write keeps: the open ones and the newest ended ones, with texts the Console can read. A note
 * can carry what AWS said, which has no length limit.
 */
export const prunedProposals = (proposals: ResizeProposal[]) => {
  let ended = 0;
  return proposals
    .filter((proposal) => isOpenProposal(proposal) || ++ended <= KEPT_ENDED_PROPOSALS)
    .map((proposal) => ({
      ...proposal,
      reason: bounded(proposal.reason),
      note: bounded(proposal.note)
    }));
};

const shortHash = (value: string, length = 12) => createHash('sha256').update(value).digest('hex').slice(0, length);

export const buildPlanId = (plan: Omit<AutoResizePlan, 'planId'>) =>
  `plan-${shortHash(
    JSON.stringify([
      plan.resourceName,
      plan.databaseId,
      Object.entries(plan.fromClasses).toSorted(([a], [b]) => a.localeCompare(b)),
      plan.toClass,
      plan.expiresAt,
      plan.coversMoveBack
    ]),
    20
  )}`;

/** Unique per database and moment: two proposals of one database are never made in the same minute. */
export const buildProposalId = (resourceName: string, proposedAt: number) =>
  `resize-${shortHash(resourceName, 8)}-${Math.floor(proposedAt / 60_000).toString(36)}`;

/** Run names. AWS returns the existing run for a name it knows, so a new attempt gets a new name. */
export const approvalRunId = (proposalId: string) => `approval-${shortHash(proposalId)}`;
export const resizeRunId = (proposalId: string, attempt: number) => `resize-${shortHash(proposalId)}-${attempt}`;
export const cleanupRunId = (proposalId: string, attempt: number) => `cleanup-${shortHash(proposalId)}-${attempt}`;

/**
 * A resize run writes `heartbeatAt` at every step, at most a minute or two apart. A run that has not written it for
 * this long has ended, and the check starts another to continue.
 */
export const HEARTBEAT_STALE_MS = 10 * 60_000;

/**
 * After this many resize runs of one proposal stopped without finishing, the check starts no more and ends the
 * proposal. A move left half-way is then finished by a person (`stacktape database resize --finish`).
 */
export const MAX_RESIZE_ATTEMPTS = 8;

/** A move is a few API calls and up to 40 minutes of AWS work; after this the stage check reports it as stuck. */
export const RESIZE_OPERATION_MINUTES = 120;

/** Whether a move needs a person's approval under the policy and stage type in effect now. */
export const needsApproval = (approval: AutoResizeApproval, positivelyNonProduction: boolean) =>
  approval === 'always' || (approval === 'production' && !positivelyNonProduction);

/** The Console's and the CLI's text for an approval. */
export const describeApproval = (proposal: Pick<ResizeProposal, 'resourceName' | 'fromClass' | 'toClass' | 'plan'>) =>
  `Approve moving ${proposal.resourceName} from ${proposal.fromClass} to ${proposal.toClass}${
    proposal.plan.coversMoveBack
      ? `. This also approves moving it back to ${proposal.fromClass} if it gets worse in the 24 hours after the move`
      : ''
  }.`;
