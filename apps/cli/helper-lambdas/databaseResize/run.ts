import { advanceKeptInstanceCleanup } from '@domain-services/database-resize/blue-green';
import { advanceResize } from '@domain-services/database-resize/run';
import type { ResizeIo, ResizePlan, StepResult } from '@domain-services/database-resize/types';
import { authorizedGenerationOf } from '../stage-runtime/contracts';
import { ChangeOutcomeUnknownError, type RuntimeWriter } from '../stage-runtime/runtime-writer';
import type { StageSettingsRecord } from '../stage-runtime/stage-settings';
import { type FeatureState, type StageOperation, StaleGenerationError } from '../stage-runtime/stage-state';
import { fitsSmaller, pressureOf, planProblem } from '../stageCheck/checks/database-size/decide';
import {
  AUTO_RESIZE_ACTIONS,
  AUTO_RESIZE_CALLBACK,
  type AutoResizeAction,
  type AutoResizeCallbackResult,
  type AutoResizeData,
  type AutoResizeDatabase,
  type AutoResizeSettings,
  HEARTBEAT_STALE_MS,
  KEPT_EVENTS,
  needsApproval,
  PROPOSAL_ID,
  prunedProposals,
  readAutoResizeData,
  RESIZE_OPERATION_MINUTES,
  type ResizeEvent,
  type ResizeProposal,
  timingOf
} from './contract';
import { ResizeOutcomeUnknownError, ResizeRecordConflictError } from './resize-io';
import { placeInBounds } from './sizes';
import type { SizeReads } from './size-reads';

/**
 * The logic of one `database-resize` run, with the durable context and AWS clients passed in so tests can drive it.
 *
 * - `approval`: claims one proposal, waits on its `approval` callback until the proposal's time ends, and records the
 *   answer. Only an answer that names the proposal's plan approves it. It changes no resource, so it records the answer
 *   like the stage check records a decision: in the feature's data, without the stack's lease.
 * - `resize`: at the proposal's due time, checks again that the plan holds (the sizes, the bounds, the database, the
 *   policy and the approval, and for a move down the last day's metrics), records the move as the feature's operation,
 *   and then runs the short-pause steps one at a time. Each step takes the stack's lease, makes at most one change
 *   through `writer.mutate`, and gives the lease back, so a deploy can come in between: it then finishes or refuses the
 *   move (`refuseOverUnfinishedResize`, the deploy's resize hook), and the stage check starts a run that continues
 *   from what AWS shows.
 * - `cleanup`: deletes the previous RDS instance a move kept for its watch window, keeping its automated backups.
 */

export type AutoResizeRunResult =
  | { outcome: 'refused'; reason: string }
  | { outcome: 'feature-off' | 'backed-off' | 'superseded' }
  | { outcome: 'approved' | 'rejected' | 'not-answered'; proposalId: string }
  | { outcome: 'moved'; proposalId: string; event: ResizeEvent }
  | { outcome: 'cleaned-up'; subjectId: string }
  | { outcome: 'failed'; subjectId: string; reason: string };

export type CallbackAnswer = { outcome: 'answered'; result: string } | { outcome: 'failed' };

export type AutoResizeRunDependencies = {
  settings: StageSettingsRecord | null;
  holderId: string;
  openWriter: (options: { expectedGeneration?: number }) => Promise<RuntimeWriter>;
  isBackOffError: (error: unknown) => boolean;
  states: {
    withOperationStarted: (
      state: FeatureState | undefined,
      options: { phase: string; operation: StageOperation; before?: Record<string, unknown> }
    ) => FeatureState;
    withOperationFinished: (state: FeatureState | undefined, options: { phase: string; at?: string }) => FeatureState;
    withOperationFailed: (
      state: FeatureState | undefined,
      options: { phase: string; message: string; at: string }
    ) => FeatureState;
  };
  /**
   * Changes the feature's data without the lease, the way the stage check does: never `operation` or `before`. For the
   * approval run, which changes no resource. Return `undefined` to leave it.
   */
  updateData: (update: (data: AutoResizeData) => AutoResizeData | undefined) => Promise<void>;
  /** The resize steps' access to AWS for a writer that holds the lease. */
  resizeIo: (writer: RuntimeWriter) => ResizeIo;
  sizeReads: SizeReads;
  /**
   * Whether any feature recorded that the stage counts as production now, although the settings in effect may say
   * otherwise: sleep marks it after CloudFormation or a rollback brought back an older release. True when it cannot be
   * read. The strictest signal wins.
   */
  productionMarked: () => Promise<boolean>;
  /** Writes `ResizeEvents` to the `Stacktape/Cost` metrics. */
  putResizeEvent: (event: ResizeEvent) => Promise<void>;
  now: () => number;
};

type Step = <T>(name: string, work: () => Promise<T>) => Promise<T>;
type Wait = (name: string, seconds: number) => Promise<void>;

const MINUTE = 60_000;
/** The lease ends 150 s after the writer's last renewal; a fresh writer can open after that. */
export const UNKNOWN_WAIT_SECONDS = 170;
const BUSY_WAIT_SECONDS = 30;
const BUSY_ATTEMPTS = 8;
const ACTED_WAIT_SECONDS = 5;
const ERROR_ATTEMPTS = 3;
/** Longer than any move measured (40 minutes); then the run ends and the check starts another that continues. */
const MAX_RUN_MS = 150 * MINUTE;
const MAX_STEPS = 400;
/** A move down is checked against the metrics of this last part of the look once more before it starts. */
const RECHECK_MS = 24 * 60 * MINUTE;

const iso = (at: number) => new Date(at).toISOString();
const errorName = (error: unknown) => (error as { name?: string } | undefined)?.name ?? 'Error';
const operationIdOf = (subjectId: string) => `move-${subjectId}`.slice(0, 120);

/** The plan the short-pause steps run: every instance of the database to one size. */
export const resizePlanFor = (database: AutoResizeDatabase, toClass: string): ResizePlan =>
  database.kind === 'aurora'
    ? {
        kind: 'aurora',
        resourceName: database.resourceName,
        clusterId: database.databaseId,
        instances: database.instanceIds.map((instanceId) => ({ instanceId, targetClass: toClass }))
      }
    : {
        kind: 'rds',
        resourceName: database.resourceName,
        instanceId: database.databaseId,
        targetClass: toClass,
        replicas: database.instanceIds
          .filter((instanceId) => instanceId !== database.databaseId)
          .map((instanceId) => ({ instanceId, targetClass: toClass }))
      };

type Opened = { writer: RuntimeWriter } | { busy: true } | { superseded: true };

export const runAutoResize = async ({
  event,
  dependencies,
  step,
  wait,
  callback
}: {
  event: unknown;
  dependencies: AutoResizeRunDependencies;
  step: Step;
  wait: Wait;
  /** Waits on the run's callback until it is answered, failed or timed out. */
  callback: (name: typeof AUTO_RESIZE_CALLBACK, timeoutSeconds: number) => Promise<CallbackAnswer>;
}): Promise<AutoResizeRunResult> => {
  const input = (event ?? {}) as { action?: unknown; subjectId?: unknown };
  const action = input.action as AutoResizeAction;
  if (!AUTO_RESIZE_ACTIONS.includes(action))
    return { outcome: 'refused', reason: 'The action is not one autoResize knows.' };
  if (typeof input.subjectId !== 'string' || !PROPOSAL_ID.test(input.subjectId)) {
    return { outcome: 'refused', reason: 'The run does not name a proposal.' };
  }
  const subjectId = input.subjectId;
  const authorizedGeneration = authorizedGenerationOf(event);
  // Every action is the stage check's: it decides, a run acts. A run started by hand does nothing.
  if (authorizedGeneration === undefined)
    return { outcome: 'refused', reason: 'Only the stage check starts these runs.' };
  const { settings, holderId, isBackOffError, states, now } = dependencies;
  const autoResize = settings?.features['database-resize'] as AutoResizeSettings | undefined;
  if (!settings || !autoResize) return { outcome: 'feature-off' };
  const timing = timingOf(autoResize);
  // The settings say what the stage was at its last deploy. A production mark recorded since then wins.
  let nonProduction: Promise<boolean> | undefined;
  const positivelyNonProductionNow = () =>
    (nonProduction ??= settings.stageType.positivelyNonProduction
      ? dependencies.productionMarked().then(
          (marked) => !marked,
          () => false
        )
      : Promise.resolve(false));
  const databaseOf = (resourceName: string) =>
    autoResize.databases.find((database) => database.resourceName === resourceName);
  const proposalOf = (data: AutoResizeData | undefined) =>
    data?.proposals.find((proposal) => proposal.proposalId === subjectId);

  const open = async (expectedGeneration: number | undefined): Promise<Opened> => {
    try {
      return { writer: await dependencies.openWriter({ expectedGeneration }) };
    } catch (error) {
      if (error instanceof StaleGenerationError) return { superseded: true };
      if (isBackOffError(error)) return { busy: true };
      throw error;
    }
  };

  /** Writes the feature's data under the writer, and with it, optionally, the start or end of the operation. */
  const writeData = (
    writer: RuntimeWriter,
    change: (data: AutoResizeData) => void,
    operation?:
      | { started: { phase: string; operation: StageOperation; before: Record<string, unknown> } }
      | { finished: { phase: string } }
      | { failed: { phase: string; message: string } }
  ) =>
    writer.update((state) => {
      const data = readAutoResizeData(state?.data);
      if (!data) throw new Error('The state of autoResize has a format this version does not know.');
      change(data);
      data.proposals = prunedProposals(data.proposals);
      const next = { ...state, phase: state?.phase ?? 'idle', data: data as unknown as Record<string, unknown> };
      if (!operation) return next;
      if ('started' in operation) return states.withOperationStarted(next, operation.started);
      if ('finished' in operation) return states.withOperationFinished(next, { ...operation.finished, at: iso(now()) });
      return states.withOperationFailed(next, { ...operation.failed, at: iso(now()) });
    });

  if (action === 'approval') return runApproval();
  if (action === 'cleanup') return runCleanup();
  return runResize();

  // -------------------------------------------------------------------------------------------------------------------

  async function runApproval(): Promise<AutoResizeRunResult> {
    // Claim: the proposal must wait for a person and have no other approval run.
    const claimed = await step('claim', async () => {
      let found: ResizeProposal | undefined;
      let reason: string | undefined;
      await dependencies.updateData((data) => {
        const proposal = proposalOf(data);
        found = proposal;
        if (!proposal) return void (reason = 'autoResize has no proposal with this ID.');
        if (proposal.state !== 'proposed' || proposal.approval !== 'pending') {
          return void (reason = 'This proposal is not waiting for approval.');
        }
        if (proposal.approvalRunArn && proposal.approvalRunArn !== holderId) {
          return void (reason = 'Another run waits for the approval of this proposal.');
        }
        if (Date.parse(proposal.expiresAt) <= now()) return void (reason = 'This proposal is past its time.');
        reason = undefined;
        Object.assign(proposal, { approvalRunArn: holderId, awaiting: 'approval' });
        return data;
      });
      return reason ? { refused: reason } : { planId: found!.plan.planId, expiresAt: found!.expiresAt };
    });
    if ('refused' in claimed) return { outcome: 'refused', reason: claimed.refused };

    const timeoutSeconds = Math.max(60, Math.ceil((Date.parse(claimed.expiresAt) - now()) / 1000));
    const answer = await callback(AUTO_RESIZE_CALLBACK, timeoutSeconds);
    const decided = await step('answer', async () => {
      const at = now();
      const named = answer.outcome === 'answered' ? parseAnswer(answer.result) : undefined;
      let outcome: 'approved' | 'rejected' | 'not-answered' | 'refused' | 'gone' = 'gone';
      await dependencies.updateData((data) => {
        const proposal = proposalOf(data);
        // Voided or ended meanwhile: the answer changes nothing.
        if (!proposal || proposal.state !== 'proposed' || proposal.approvalRunArn !== holderId) return undefined;
        proposal.awaiting = null;
        if (answer.outcome === 'answered' && named?.planId === proposal.plan.planId) {
          outcome = 'approved';
          Object.assign(proposal, { approval: 'approved', approvedAt: iso(at) });
          return data;
        }
        if (answer.outcome === 'answered') {
          outcome = 'refused';
          Object.assign(proposal, {
            state: 'ended',
            endedAt: iso(at),
            endedBy: 'refused',
            note: 'The answer named another plan, so nothing was approved. The proposal may have changed since it was read.'
          });
          return data;
        }
        outcome = at < Date.parse(proposal.expiresAt) - MINUTE ? 'rejected' : 'not-answered';
        Object.assign(proposal, {
          state: 'ended',
          approval: outcome === 'rejected' ? 'rejected' : proposal.approval,
          endedAt: iso(at),
          endedBy: outcome,
          note:
            outcome === 'rejected'
              ? 'A person refused it.'
              : 'Nobody approved it before its time. Stacktape proposes it again when it still fits.'
        });
        return data;
      });
      return outcome;
    });
    if (decided === 'gone') return { outcome: 'refused', reason: 'The proposal ended before the answer came.' };
    if (decided === 'refused') return { outcome: 'refused', reason: 'The answer named another plan.' };
    return { outcome: decided, proposalId: subjectId };
  }

  // -------------------------------------------------------------------------------------------------------------------

  async function runResize(): Promise<AutoResizeRunResult> {
    // 1. Begin: check the plan again under the lease and record the move as the feature's operation.
    type Begun = { generation: number; resourceName: string; toClass: string } | { done: AutoResizeRunResult };
    let begun: Begun | { busy: true } = { busy: true };
    for (let attempt = 1; attempt <= BUSY_ATTEMPTS && 'busy' in begun; attempt++) {
      begun = await step(`begin-${attempt}`, () => begin());
      if ('busy' in begun && attempt < BUSY_ATTEMPTS) await wait(`begin-busy-${attempt}`, BUSY_WAIT_SECONDS);
    }
    if ('busy' in begun) return { outcome: 'backed-off' };
    if ('done' in begun) return begun.done;
    const { generation, resourceName, toClass } = begun;
    const database = databaseOf(resourceName)!;
    const plan = resizePlanFor(database, toClass);

    // 2. The steps, one per durable step, each under the lease.
    const startedAt = now();
    let busyInARow = 0;
    let errorsInARow = 0;
    for (let index = 0; index < MAX_STEPS && now() - startedAt < MAX_RUN_MS; index++) {
      const outcome = await step(`move-${index}`, () => moveOnce({ generation, database, plan }));
      if ('result' in outcome) {
        if (outcome.result.outcome === 'moved') {
          await step('metric', async () => {
            try {
              await dependencies.putResizeEvent((outcome.result as { event: ResizeEvent }).event);
            } catch {
              // The move is recorded in the state; the metric is for long-term numbers only.
            }
            return true;
          });
        }
        return outcome.result;
      }
      if ('superseded' in outcome) return { outcome: 'superseded' };
      busyInARow = 'busy' in outcome ? busyInARow + 1 : 0;
      errorsInARow = 'error' in outcome ? errorsInARow + 1 : 0;
      if (busyInARow > BUSY_ATTEMPTS) return { outcome: 'backed-off' };
      if (errorsInARow >= ERROR_ATTEMPTS) {
        const failed = await step(`fail-${index}`, () =>
          fail({
            generation,
            resourceName,
            message: `The move stopped on an error: ${(outcome as { error: string }).error}`
          })
        );
        return failed;
      }
      const seconds =
        'unknown' in outcome
          ? UNKNOWN_WAIT_SECONDS
          : 'busy' in outcome || 'error' in outcome
            ? BUSY_WAIT_SECONDS
            : 'waitSeconds' in outcome
              ? outcome.waitSeconds
              : ACTED_WAIT_SECONDS;
      await wait(`after-${index}`, seconds);
    }
    // The check sees the heartbeat stop and starts a run that continues from what AWS shows.
    return { outcome: 'backed-off' };
  }

  async function begin(): Promise<
    { generation: number; resourceName: string; toClass: string } | { done: AutoResizeRunResult } | { busy: true }
  > {
    const opened = await open(authorizedGeneration);
    if ('superseded' in opened) return { done: { outcome: 'superseded' } };
    if ('busy' in opened) return opened;
    const { writer } = opened;
    try {
      const data = readAutoResizeData(writer.state()?.data);
      const proposal = proposalOf(data);
      if (!data || !proposal)
        return { done: { outcome: 'refused', reason: 'autoResize has no proposal with this ID.' } };
      const operationId = operationIdOf(subjectId);
      const inFlight = writer.state()?.operation;
      if (inFlight && inFlight.id !== operationId) {
        return { done: { outcome: 'refused', reason: 'Another move of this stage is still recorded as in flight.' } };
      }
      const database = databaseOf(proposal.resourceName);
      const at = now();
      const started = {
        phase: 'resizing',
        operation: {
          id: operationId,
          kind: proposal.direction === 'back' ? 'move-back' : 'resize',
          startedAt: iso(at),
          dueBy: iso(at + RESIZE_OPERATION_MINUTES * MINUTE),
          runId: holderId
        },
        before: { classes: proposal.plan.fromClasses, toClass: proposal.toClass }
      };
      if (proposal.state === 'running') {
        // A run before this one started the move. Continue it unless that run is still alive.
        // A run of the same generation that showed it is alive carries it. One of an earlier generation stopped at the
        // CLI operation that moved the generation.
        const heartbeat = Date.parse(proposal.heartbeatAt ?? '') || 0;
        // The check writes `runGeneration` when it starts a run; only the run's own `heartbeatGeneration` says alive.
        const alive = at - heartbeat < HEARTBEAT_STALE_MS && proposal.heartbeatGeneration === writer.generation;
        if (proposal.resizeRunArn && proposal.resizeRunArn !== holderId && alive) {
          return { done: { outcome: 'refused', reason: 'Another run carries this move.' } };
        }
        if (!database) {
          return {
            done: { outcome: 'refused', reason: 'autoResize is off for this database; the deploy finishes the move.' }
          };
        }
        await writeData(
          writer,
          (current) =>
            Object.assign(proposalOf(current)!, {
              resizeRunArn: holderId,
              heartbeatAt: iso(at),
              heartbeatGeneration: writer.generation
            }),
          { started }
        );
        return { generation: writer.generation, resourceName: proposal.resourceName, toClass: proposal.toClass };
      }
      if (proposal.state !== 'proposed') {
        return { done: { outcome: 'refused', reason: 'This move is not waiting to be carried out.' } };
      }
      const resizeEntry = database
        ? (await dependencies.resizeIo(writer).record.read())?.databases[database.resourceName]
        : undefined;
      const refusal = await whyNotNow({ proposal, data, database, at, resizeEntry });
      if (refusal) {
        if (refusal.end) {
          await writeData(writer, (current) =>
            Object.assign(proposalOf(current)!, {
              state: 'ended',
              endedAt: iso(at),
              endedBy: refusal.end,
              note: `Not carried out: ${refusal.reason}.`,
              awaiting: null
            })
          );
        }
        return { done: { outcome: 'refused', reason: refusal.reason } };
      }
      await writeData(
        writer,
        (current) => {
          const claimed = proposalOf(current)!;
          Object.assign(claimed, {
            state: 'running',
            startedAt: iso(at),
            resizeRunArn: holderId,
            heartbeatAt: iso(at),
            heartbeatGeneration: writer.generation,
            awaiting: null,
            ...(claimed.approval === 'pending' ? { approval: 'not-needed' } : {})
          });
        },
        { started }
      );
      return { generation: writer.generation, resourceName: proposal.resourceName, toClass: proposal.toClass };
    } catch (error) {
      if (isBackOffError(error) || isOutcomeUnknown(error)) return { busy: true };
      throw error;
    } finally {
      await writer.close();
    }
  }

  /** Why a proposed move may not start now; `end` when the proposal is over for good. */
  async function whyNotNow({
    proposal,
    data,
    database,
    at,
    resizeEntry
  }: {
    proposal: ResizeProposal;
    data: AutoResizeData;
    database: AutoResizeDatabase | undefined;
    at: number;
    /** The resize record's entry of the database: a resize someone started that is not finished yet. */
    resizeEntry: { phase: string } | undefined;
  }): Promise<{ reason: string; end?: ResizeProposal['endedBy'] } | undefined> {
    if (!database) return { reason: 'autoResize is off for this database now', end: 'void' };
    if (at >= Date.parse(proposal.expiresAt)) return { reason: 'its time ended', end: 'expired' };
    if (at < Date.parse(proposal.dueAt) - MINUTE) return { reason: 'it is not due yet' };
    // Not ended: the proposal keeps its approval and starts once the database can move, until it expires.
    if (resizeEntry?.phase === 'in-progress') {
      return { reason: 'a resize of this database that someone started is not finished; this move waits for it' };
    }
    const notRunning = await dependencies.sizeReads.notRunning(database);
    if (notRunning) return { reason: `${notRunning}; the move waits until it runs again` };
    const positivelyNonProduction = await positivelyNonProductionNow();
    const liveClasses = await dependencies.sizeReads.liveClasses(database);
    const problem = planProblem({ proposal, database, liveClasses, positivelyNonProduction });
    if (problem) return { reason: problem, end: 'void' };
    const approvalNeeded = needsApproval(database.approval, positivelyNonProduction);
    if (approvalNeeded && proposal.approval !== 'approved') return { reason: 'it waits for a person’s approval' };
    if (approvalNeeded && proposal.direction === 'back' && !proposal.approvalRunArn) {
      // Not answered by a person itself: it is approved by the move it undoes, whose approval said it covers this.
      const undone = data.proposals.find(({ proposalId }) => proposalId === proposal.undoes);
      if (!(undone?.approval === 'approved' && undone.plan.coversMoveBack)) {
        return { reason: 'the move it undoes was not approved by a person' };
      }
    }
    const track = data.databases[database.resourceName];
    if (proposal.direction !== 'back' && track?.lastPlannedMoveAt) {
      const cooldownEnds = Date.parse(track.lastPlannedMoveAt) + timing.cooldownMinutes * MINUTE;
      if (at < cooldownEnds)
        return { reason: `the database moved less than ${timing.cooldownMinutes / 60 / 24} days ago`, end: 'void' };
    }
    if (proposal.direction === 'down') {
      const samples = await dependencies.sizeReads.readSamples({
        instanceIds: database.instanceIds,
        start: at - Math.min(RECHECK_MS, timing.windowMinutes * MINUTE),
        end: at,
        periodSeconds: timing.periodSeconds
      });
      const current = database.ladder.find(({ instanceClass }) => instanceClass === proposal.fromClass);
      const smaller = database.ladder.find(({ instanceClass }) => instanceClass === proposal.toClass);
      if (!samples.length)
        return { reason: 'CloudWatch has no metrics of the database for the last day', end: 'refused' };
      const pressure = pressureOf({ samples, memoryGib: current?.memoryGib ?? null, engineType: database.engineType });
      if (pressure) return { reason: `it got busier since the proposal: ${pressure}`, end: 'refused' };
      // A move from above `largest` into the bounds is what the config asks for: only a move between two sizes inside
      // the bounds must also fit the smaller size. The size above the bounds is not on the ladder.
      const intoBounds = placeInBounds(proposal.fromClass, database) === 'above';
      if (
        !intoBounds &&
        (!current || !smaller || !fitsSmaller({ samples, current, smaller, engineType: database.engineType }))
      ) {
        return { reason: `${proposal.toClass} would no longer fit the last day's peaks`, end: 'refused' };
      }
    }
    return undefined;
  }

  type MoveOutcome =
    | { result: AutoResizeRunResult }
    | { superseded: true }
    | { busy: true }
    | { unknown: true }
    | { error: string }
    | { acted: true }
    | { waitSeconds: number };

  /** One step of the move under the lease: at most one change, then the lease goes back. */
  async function moveOnce({
    generation,
    database,
    plan
  }: {
    generation: number;
    database: AutoResizeDatabase;
    plan: ResizePlan;
  }): Promise<MoveOutcome> {
    const opened = await open(generation);
    if ('superseded' in opened) return { superseded: true };
    if ('busy' in opened) return { busy: true };
    const { writer } = opened;
    try {
      const proposal = proposalOf(readAutoResizeData(writer.state()?.data));
      if (!proposal || proposal.state !== 'running' || proposal.resizeRunArn !== holderId) return { superseded: true };
      await writeData(writer, (current) => Object.assign(proposalOf(current)!, { heartbeatAt: iso(now()) }));
      const io = dependencies.resizeIo(writer);
      const entry = (await io.record.read())?.databases[database.resourceName];
      const liveClasses = await dependencies.sizeReads.liveClasses(database);
      const atTarget =
        !!liveClasses &&
        database.instanceIds.length > 0 &&
        database.instanceIds.every((instanceId) => liveClasses[instanceId] === proposal.toClass);
      const otherTargets =
        entry?.phase === 'in-progress'
          ? Object.values(entry.targets).filter((target) => target !== proposal.toClass)
          : [];
      if (otherTargets.length) {
        // A resize of another size is recorded: someone else's. It is never moved to this move's size.
        const note = `A resize of ${database.resourceName} to ${[...new Set(otherTargets)].join(', ')} that someone else started is not finished. This move ended without changing it; finish that resize with \`stacktape database resize --finish\`.`;
        await writeData(
          writer,
          (current) =>
            Object.assign(proposalOf(current)!, { state: 'ended', endedAt: iso(now()), endedBy: 'void', note }),
          { finished: { phase: 'idle' } }
        );
        return { result: { outcome: 'refused', reason: note } };
      }
      let result: StepResult;
      if (atTarget && entry?.phase !== 'in-progress') {
        result = { status: 'done', message: `${database.resourceName} runs on ${proposal.toClass}.` };
      } else if (entry?.phase === 'watching' && entry.kept) {
        // The instance an earlier RDS move kept: a new move waits until it is deleted.
        result = await advanceKeptInstanceCleanup({ resourceName: database.resourceName, io, evenIfEarly: true });
        if (result.status === 'done') return { acted: true };
      } else {
        result = await advanceResize({ plan, io });
      }
      if (result.status === 'acted') return { acted: true };
      if (result.status === 'waiting') return { waitSeconds: Math.min(60, Math.max(10, result.retryInSeconds)) };
      if (result.status === 'blocked') {
        const message = [result.reason, ...result.whatToDo].join(' ');
        await writeData(
          writer,
          (current) =>
            Object.assign(proposalOf(current)!, {
              state: 'ended',
              endedAt: iso(now()),
              endedBy: 'failed',
              note: message
            }),
          { failed: { phase: 'idle', message: `The move of ${database.resourceName} stopped: ${message}` } }
        );
        return { result: { outcome: 'failed', subjectId, reason: message } };
      }
      // Read again: the step that ended the move may have changed what the read before it saw.
      return {
        result: await finish({
          writer,
          database,
          proposal,
          liveClasses: await dependencies.sizeReads.liveClasses(database)
        })
      };
    } catch (error) {
      if (isOutcomeUnknown(error)) return { unknown: true };
      if (error instanceof StaleGenerationError) return { superseded: true };
      if (isBackOffError(error) || error instanceof ResizeRecordConflictError) return { busy: true };
      return { error: `${errorName(error)}: ${(error as Error)?.message ?? ''}`.slice(0, 300) };
    } finally {
      await writer.close();
    }
  }

  /** The move is done: record it, start the watch after a move down, and end the operation. */
  async function finish({
    writer,
    database,
    proposal,
    liveClasses
  }: {
    writer: RuntimeWriter;
    database: AutoResizeDatabase;
    proposal: ResizeProposal;
    liveClasses: Record<string, string> | undefined;
  }): Promise<AutoResizeRunResult> {
    const at = now();
    const differing = database.instanceIds.filter((instanceId) => liveClasses?.[instanceId] !== proposal.toClass);
    if (differing.length) {
      const message = `The move of ${database.resourceName} ended with ${differing.join(', ')} not on ${proposal.toClass}.`;
      await writeData(
        writer,
        (current) =>
          Object.assign(proposalOf(current)!, { state: 'ended', endedAt: iso(at), endedBy: 'failed', note: message }),
        { failed: { phase: 'idle', message } }
      );
      return { outcome: 'failed', subjectId, reason: message };
    }
    const event: ResizeEvent = {
      at: iso(at),
      resourceName: database.resourceName,
      fromClass: proposal.fromClass,
      toClass: proposal.toClass,
      direction: proposal.direction,
      proposalId: proposal.proposalId,
      approvedBy:
        proposal.approval === 'approved'
          ? proposal.direction === 'back' && !proposal.approvalRunArn
            ? 'earlier-approval'
            : 'person'
          : 'not-needed',
      minutes: Math.max(1, Math.round((at - (Date.parse(proposal.startedAt ?? '') || at)) / MINUTE))
    };
    await writeData(
      writer,
      (current) => {
        Object.assign(proposalOf(current)!, { state: 'done', endedAt: iso(at), endedBy: 'done', heartbeatAt: iso(at) });
        current.history = [event, ...current.history].slice(0, KEPT_EVENTS);
        const track = (current.databases[database.resourceName] ??= {});
        track.lastMoveAt = iso(at);
        if (proposal.direction !== 'back') track.lastPlannedMoveAt = iso(at);
        if (proposal.direction === 'down') {
          track.watch = {
            proposalId: proposal.proposalId,
            since: iso(at),
            until: iso(at + timing.watchMinutes * MINUTE),
            backTo: proposal.fromClass,
            movedTo: proposal.toClass
          };
        } else {
          delete track.watch;
        }
      },
      { finished: { phase: proposal.direction === 'down' ? 'watching' : 'idle' } }
    );
    return { outcome: 'moved', proposalId: subjectId, event };
  }

  async function fail({
    generation,
    resourceName,
    message
  }: {
    generation: number;
    resourceName: string;
    message: string;
  }): Promise<AutoResizeRunResult> {
    const opened = await open(generation);
    if (!('writer' in opened)) return { outcome: 'backed-off' };
    try {
      // The proposal stays `running`: AWS may be half-way, and the next run continues from what it shows.
      await writeData(opened.writer, () => {}, {
        failed: { phase: 'resizing', message: `The move of ${resourceName} stopped: ${message}` }
      });
    } catch (error) {
      if (!isBackOffError(error) && !isOutcomeUnknown(error)) throw error;
    } finally {
      await opened.writer.close();
    }
    return { outcome: 'failed', subjectId, reason: message };
  }

  // -------------------------------------------------------------------------------------------------------------------

  async function runCleanup(): Promise<AutoResizeRunResult> {
    const startedAt = now();
    let busyInARow = 0;
    for (let index = 0; index < MAX_STEPS && now() - startedAt < MAX_RUN_MS; index++) {
      const outcome = await step(`cleanup-${index}`, () => cleanupOnce(index === 0));
      if ('result' in outcome) return outcome.result;
      if ('superseded' in outcome) return { outcome: 'superseded' };
      busyInARow = 'busy' in outcome ? busyInARow + 1 : 0;
      if (busyInARow > BUSY_ATTEMPTS) return { outcome: 'backed-off' };
      await wait(
        `cleanup-after-${index}`,
        'unknown' in outcome
          ? UNKNOWN_WAIT_SECONDS
          : 'waitSeconds' in outcome
            ? outcome.waitSeconds
            : 'busy' in outcome
              ? BUSY_WAIT_SECONDS
              : ACTED_WAIT_SECONDS
      );
    }
    return { outcome: 'backed-off' };
  }

  async function cleanupOnce(first: boolean): Promise<MoveOutcome> {
    const opened = await open(authorizedGeneration);
    if ('superseded' in opened) return { superseded: true };
    if ('busy' in opened) return { busy: true };
    const { writer } = opened;
    try {
      const data = readAutoResizeData(writer.state()?.data);
      const [resourceName] =
        Object.entries(data?.databases ?? {}).find(([, track]) => track.cleanup?.cleanupId === subjectId) ?? [];
      if (!resourceName || !databaseOf(resourceName)) {
        return { result: { outcome: 'refused', reason: 'autoResize has no cleanup with this ID.' } };
      }
      const operationId = operationIdOf(subjectId);
      const inFlight = writer.state()?.operation;
      if (inFlight && inFlight.id !== operationId) {
        return { result: { outcome: 'refused', reason: 'Another move of this stage is still recorded as in flight.' } };
      }
      const io = dependencies.resizeIo(writer);
      const entry = (await io.record.read())?.databases[resourceName];
      if (first && entry?.kept) {
        const at = now();
        await writeData(writer, () => {}, {
          started: {
            phase: 'cleaning-up',
            operation: {
              id: operationId,
              kind: 'delete-previous-instance',
              startedAt: iso(at),
              dueBy: iso(at + 60 * MINUTE),
              runId: holderId
            },
            before: {
              kept: entry.kept.instances.map(({ instanceId, dbiResourceId }) => ({ instanceId, dbiResourceId }))
            }
          }
        });
      }
      const result: StepResult = entry?.kept
        ? await advanceKeptInstanceCleanup({ resourceName, io })
        : { status: 'done', message: 'Nothing is kept.' };
      if (result.status === 'acted') return { acted: true };
      if (result.status === 'waiting') {
        if (entry?.kept && now() < Date.parse(entry.kept.deleteAfter)) {
          return {
            result: { outcome: 'refused', reason: 'The previous instance is kept until its watch window ends.' }
          };
        }
        return { waitSeconds: Math.min(60, Math.max(10, result.retryInSeconds)) };
      }
      if (result.status === 'blocked') {
        const message = [result.reason, ...result.whatToDo].join(' ');
        await writeData(
          writer,
          (current) => {
            delete current.databases[resourceName]!.cleanup;
          },
          { failed: { phase: 'idle', message: `The previous instance of ${resourceName} was not deleted: ${message}` } }
        );
        return { result: { outcome: 'failed', subjectId, reason: message } };
      }
      await writeData(
        writer,
        (current) => {
          delete current.databases[resourceName]!.cleanup;
        },
        writer.state()?.operation?.id === operationId ? { finished: { phase: 'idle' } } : undefined
      );
      return { result: { outcome: 'cleaned-up', subjectId } };
    } catch (error) {
      if (isOutcomeUnknown(error)) return { unknown: true };
      if (error instanceof StaleGenerationError) return { superseded: true };
      if (isBackOffError(error) || error instanceof ResizeRecordConflictError) return { busy: true };
      throw error;
    } finally {
      await writer.close();
    }
  }
};

const isOutcomeUnknown = (error: unknown) =>
  error instanceof ResizeOutcomeUnknownError || error instanceof ChangeOutcomeUnknownError;

const parseAnswer = (result: string): AutoResizeCallbackResult | undefined => {
  try {
    const parsed = JSON.parse(result) as Partial<AutoResizeCallbackResult>;
    return typeof parsed?.planId === 'string' ? { planId: parsed.planId } : undefined;
  } catch {
    return undefined;
  }
};
