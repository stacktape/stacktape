import { CloudWatchClient } from '@aws-sdk/client-cloudwatch';
import { RDSClient } from '@aws-sdk/client-rds';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { checkResizeEligibility } from '@domain-services/database-resize/eligibility';
import { createResizeRdsApi } from '@domain-services/database-resize/rds-api';
import { parseDatabaseResizeRecord } from '@domain-services/database-resize/shared';
import {
  DATABASE_RESIZE_RECORD_S3_KEY,
  type DatabaseResizeRecord,
  type ResizeIo,
  type ResizePlan
} from '@domain-services/database-resize/types';
import {
  approvalRunId,
  AUTO_RESIZE_FEATURE,
  type AutoResizeData,
  type AutoResizeDatabase,
  type AutoResizeSettings,
  buildPlanId,
  buildProposalId,
  cleanupRunId,
  type DatabaseTrack,
  HEARTBEAT_STALE_MS,
  isOpenProposal,
  MAX_RESIZE_ATTEMPTS,
  needsApproval,
  productionMarkedIn,
  prunedProposals,
  readAutoResizeData,
  type ResizeProposal,
  resizeRunId,
  timingOf
} from '../../../databaseResize/contract';
import { createSizeReads, type SizeReads } from '../../../databaseResize/size-reads';
import { placeInBounds } from '../../../databaseResize/sizes';
import { STAGE_RUNTIME_ENV, STAGE_STATE_S3_KEY } from '../../../stage-runtime/contracts';
import type { StageCheck, StageCheckContext } from '../../types';
import { evaluateSize, monthlyChange, planOf, planProblem, scheduleMove, watchVerdict } from './decide';

/**
 * The `database-size` check of `autoResize`. Every five minutes it looks after the proposals of the stage's databases,
 * and once a day per database it reads 14 days of CPU, free memory and connections and may propose a move one size down
 * or up. It never changes a resource: the `database-resize` workflow does, started here at a proposal's due time.
 *
 * - A proposal that needs a person gets an approval run at once, which waits for the answer. A proposal whose size,
 *   bounds, policy, stage type or database changed is void.
 * - At its due time an approved proposal (or one that needs no approval) gets a resize run. A resize run that stopped
 *   showing it is alive gets a successor, which continues from what AWS shows.
 * - After a move down the database is watched; when it gets worse a move back is proposed, covered by the approval of
 *   the move down, and started at once.
 * - Once the watch of an RDS move has passed, a cleanup run deletes the previous instance the move kept.
 */

const MINUTE = 60_000;

export type DatabaseSizeDependencies = SizeReads & {
  /** The record of resizes in progress (`database-resize-state.json`), or `undefined` when there is none. */
  readResizeRecord: () => Promise<DatabaseResizeRecord | undefined>;
  /** Whether the short-pause steps can move this database now; a reason when they cannot. */
  shortPauseProblem: (plan: ResizePlan) => Promise<string | undefined>;
  /**
   * Whether any feature recorded that the stage counts as production now (`productionMarkedIn`). True when the record
   * cannot be read: the strictest signal wins.
   */
  productionMarked: () => Promise<boolean>;
};

type Run = { runId: string; action: 'approval' | 'resize' | 'cleanup'; subjectId: string };

const iso = (at: number) => new Date(at).toISOString();

/** The plan the resize steps run for a proposal: every instance of the database to one size. */
export const resizePlanOf = (database: AutoResizeDatabase, toClass: string): ResizePlan =>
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

const phaseOf = (data: AutoResizeData) =>
  data.proposals.some(({ state }) => state === 'running')
    ? 'resizing'
    : Object.values(data.databases).some(({ watch }) => watch)
      ? 'watching'
      : 'idle';

export const runDatabaseSizeCheck = async (context: StageCheckContext, dependencies: DatabaseSizeDependencies) => {
  const { time, settings, featureSettings, state, startRun, updateState, log } = context;
  const now = time.getTime();
  const autoResize = featureSettings as AutoResizeSettings;
  const timing = timingOf(autoResize);
  // The settings say what the stage was at its last deploy. A production mark recorded since then wins.
  const positivelyNonProduction =
    settings.stageType.positivelyNonProduction && !(await dependencies.productionMarked().catch(() => true));
  const read = readAutoResizeData(state?.data);
  if (!read) {
    log('database-size: the state has a format this version does not know');
    return;
  }
  const data = structuredClone(read);
  const record = await dependencies.readResizeRecord();
  const runs: Run[] = [];
  const live = new Map<string, Record<string, string> | undefined>();
  const liveOf = async (database: AutoResizeDatabase) => {
    if (!live.has(database.resourceName)) live.set(database.resourceName, await dependencies.liveClasses(database));
    return live.get(database.resourceName);
  };
  const databaseOf = (resourceName: string) =>
    autoResize.databases.find((database) => database.resourceName === resourceName);
  const trackOf = (resourceName: string): DatabaseTrack => (data.databases[resourceName] ??= {});
  const end = (proposal: ResizeProposal, endedBy: ResizeProposal['endedBy'], note: string | null) =>
    Object.assign(proposal, { state: 'ended', endedAt: iso(now), endedBy, note, awaiting: null });
  const startResize = (proposal: ResizeProposal) => {
    const attempt = (proposal.attempts ?? 0) + 1;
    Object.assign(proposal, { attempts: attempt, lastRunStartedAt: iso(now), runGeneration: context.generation });
    runs.push({ runId: resizeRunId(proposal.proposalId, attempt), action: 'resize', subjectId: proposal.proposalId });
  };
  const lastSign = (proposal: ResizeProposal) =>
    Math.max(Date.parse(proposal.heartbeatAt ?? '') || 0, Date.parse(proposal.lastRunStartedAt ?? '') || 0);

  // 1. Open proposals: void what no longer holds, end what is past its time, start what is due.
  let moving = data.proposals.find(({ state: proposalState }) => proposalState === 'running');
  for (const proposal of data.proposals.filter(isOpenProposal)) {
    const database = databaseOf(proposal.resourceName);
    if (proposal.state === 'running') {
      // A move that started is never voided here: AWS may be half-way. Its run, or the next one, finishes it. After a
      // deploy, whose reconcile stopped the run, the next one starts at once.
      const ended =
        now - lastSign(proposal) > HEARTBEAT_STALE_MS ||
        (proposal.runGeneration !== undefined && proposal.runGeneration !== context.generation);
      if (!ended) continue;
      if ((proposal.attempts ?? 0) >= MAX_RESIZE_ATTEMPTS) {
        end(
          proposal,
          'failed',
          `${MAX_RESIZE_ATTEMPTS} runs could not finish the move. Run \`stacktape database resize --finish\` to finish it with your credentials, and check the database in the AWS console.`
        );
      } else {
        startResize(proposal);
      }
      continue;
    }
    const problem = planProblem({
      proposal,
      database,
      liveClasses: database ? await liveOf(database) : undefined,
      positivelyNonProduction
    });
    if (problem) {
      end(proposal, 'void', `Not carried out: ${problem}.`);
      continue;
    }
    const approvalNeeded = needsApproval(database!.approval, positivelyNonProduction);
    if (now >= Date.parse(proposal.expiresAt)) {
      end(
        proposal,
        approvalNeeded && proposal.approval === 'pending' ? 'not-answered' : 'expired',
        approvalNeeded && proposal.approval === 'pending'
          ? 'Nobody approved it before its time. Stacktape proposes it again when it still fits.'
          : 'It could not start before its time ended. Stacktape proposes it again when it still fits.'
      );
      continue;
    }
    if (!approvalNeeded && proposal.approval === 'pending') proposal.approval = 'not-needed';
    if (approvalNeeded && proposal.approval === 'pending' && !proposal.approvalRunArn) {
      runs.push({ runId: approvalRunId(proposal.proposalId), action: 'approval', subjectId: proposal.proposalId });
    }
    const cleared = proposal.approval === 'approved' || proposal.approval === 'not-needed';
    const waitedOut = now - lastSign(proposal) > HEARTBEAT_STALE_MS;
    if (cleared && now >= Date.parse(proposal.dueAt) && (!moving || moving === proposal) && waitedOut) {
      // A resize someone started of this database, or a database that is not running (a sleeping stage), holds the
      // move back. It keeps its approval and starts once it can, until it expires.
      const heldBack =
        record?.databases[proposal.resourceName]?.phase === 'in-progress' ||
        Boolean(await dependencies.notRunning(database!));
      if (!heldBack) {
        // One move at a time in a stage: the resize steps record one operation for the feature.
        moving = proposal;
        startResize(proposal);
      }
    }
  }

  // 2. Per database: the watch after a move down, the cleanup of a kept instance, and the daily evaluation.
  for (const database of autoResize.databases) {
    const { resourceName } = database;
    const track = trackOf(resourceName);
    const open = data.proposals.find((proposal) => proposal.resourceName === resourceName && isOpenProposal(proposal));
    const entry = record?.databases[resourceName];
    if (open || entry?.phase === 'in-progress') continue;

    if (track.watch) {
      if (now >= Date.parse(track.watch.until)) {
        delete track.watch;
      } else {
        const samples = await dependencies.readSamples({
          instanceIds: database.instanceIds,
          start: Date.parse(track.watch.since),
          end: now,
          periodSeconds: timing.watchPeriodSeconds
        });
        const step = database.ladder.find(({ instanceClass }) => instanceClass === track.watch!.movedTo);
        const worse = watchVerdict({
          samples,
          memoryGib: step?.memoryGib ?? null,
          engineType: database.engineType
        });
        if (worse && placeInBounds(track.watch.backTo, database) !== 'inside') {
          // The move was down from above `largest`: autoResize may not move it back there.
          track.lastEvaluation = {
            at: iso(now),
            outcome: 'cannot-move',
            note: `Since the move to ${track.watch.movedTo}, ${worse}. It stays on ${track.watch.movedTo}: ${track.watch.backTo} is above the largest size autoResize allows (${database.largest}). Raise largest to let it move back.`
          };
          delete track.watch;
        } else if (worse) {
          const proposal = moveBack({ database, track, worse });
          if (proposal) {
            data.proposals.unshift(proposal);
            delete track.watch;
            if (proposal.approval === 'pending') {
              runs.push({
                runId: approvalRunId(proposal.proposalId),
                action: 'approval',
                subjectId: proposal.proposalId
              });
            } else if (!moving) {
              moving = proposal;
              startResize(proposal);
            }
          }
        }
        continue;
      }
    }

    // The previous RDS instance a move kept: deleted once its watch window passed.
    if (entry?.phase === 'watching' && entry.kept && now >= Date.parse(entry.kept.deleteAfter)) {
      const cleanup = (track.cleanup ??= {
        cleanupId: `cleanup-${resourceName.slice(0, 40)}-${Date.parse(entry.kept.deleteAfter).toString(36)}`,
        attempts: 0,
        startedAt: iso(0)
      });
      if (now - Date.parse(cleanup.startedAt) > HEARTBEAT_STALE_MS) {
        cleanup.attempts += 1;
        cleanup.startedAt = iso(now);
        runs.push({
          runId: cleanupRunId(cleanup.cleanupId, cleanup.attempts),
          action: 'cleanup',
          subjectId: cleanup.cleanupId
        });
      }
      continue;
    }
    if (entry) continue;
    delete track.cleanup;

    if (track.evaluatedAt && now - Date.parse(track.evaluatedAt) < timing.evaluateEveryMinutes * MINUTE) continue;
    const proposal = await evaluate(database, track);
    if (proposal) {
      data.proposals.unshift(proposal);
      if (proposal.approval === 'pending') {
        runs.push({ runId: approvalRunId(proposal.proposalId), action: 'approval', subjectId: proposal.proposalId });
      }
    }
  }

  data.proposals = prunedProposals(data.proposals);
  if (JSON.stringify(data) !== JSON.stringify(read) || state?.phase !== phaseOf(data)) {
    await updateState((current) => {
      // The record may have changed since the tick read it: a run claimed a proposal or recorded an answer. Merge
      // field by field what this tick decided into the newest state instead of writing the tick's copy over it.
      const newest = readAutoResizeData(current?.data);
      if (!newest) return undefined;
      const merged = mergeCheckDecisions({ read, decided: data, newest });
      return { ...current, phase: current?.operation ? (current.phase ?? 'resizing') : phaseOf(merged), data: merged };
    });
  }
  for (const run of runs) {
    const outcome = await startRun(run);
    log('database-size run', { runId: run.runId, action: run.action, outcome });
  }

  /** The daily look at one database. Returns a new proposal, or nothing; writes the outcome to the track. */
  async function evaluate(database: AutoResizeDatabase, track: DatabaseTrack): Promise<ResizeProposal | undefined> {
    const note = (outcome: NonNullable<DatabaseTrack['lastEvaluation']>['outcome'], text: string) => {
      track.evaluatedAt = iso(now);
      track.lastEvaluation = { at: iso(now), outcome, note: text };
      log('database-size evaluation', { resourceName: database.resourceName, outcome });
      return undefined;
    };
    const classes = await liveOf(database);
    if (!classes || !Object.keys(classes).length) {
      return note('cannot-move', 'AWS does not show the database. A move is proposed again once it does.');
    }
    const sizes = [...new Set(Object.values(classes))];
    if (sizes.length !== 1) {
      return note(
        'cannot-move',
        `Its instances run on different sizes (${sizes.join(', ')}). autoResize moves them together.`
      );
    }
    const currentClass = sizes[0]!;
    const since = Math.max(now - timing.windowMinutes * MINUTE, Date.parse(track.lastMoveAt ?? '') || 0);
    const samples = await dependencies.readSamples({
      instanceIds: database.instanceIds,
      start: since,
      end: now,
      periodSeconds: timing.periodSeconds
    });
    const evaluation = evaluateSize({ database, currentClass, samples, since, now, timing });
    if (evaluation.kind === 'none') return note(evaluation.outcome, evaluation.note);
    const cooldownEnds = (Date.parse(track.lastPlannedMoveAt ?? '') || 0) + timing.cooldownMinutes * MINUTE;
    if (now < cooldownEnds) {
      return note(
        'no-change',
        `${evaluation.reason} It moved less than ${Math.round(timing.cooldownMinutes / 60 / 24) || 1} days ago, so the next move waits until ${iso(cooldownEnds).slice(0, 16)}Z.`
      );
    }
    const problem = await dependencies.shortPauseProblem(resizePlanOf(database, evaluation.toClass));
    if (problem) return note('cannot-move', `${evaluation.reason} It cannot be moved with a short pause: ${problem}`);
    const approvalNeeded = needsApproval(database.approval, positivelyNonProduction);
    const { dueAt, expiresAt } = scheduleMove({
      direction: evaluation.direction,
      samples,
      now,
      timing,
      approvalNeeded
    });
    note('proposed', evaluation.reason);
    return newProposal({
      database,
      direction: evaluation.direction,
      fromClasses: classes,
      fromClass: currentClass,
      toClass: evaluation.toClass,
      reason: evaluation.reason,
      facts: evaluation.facts,
      dueAt,
      expiresAt,
      approval: approvalNeeded ? 'pending' : 'not-needed'
    });
  }

  /** The move back after a move down made the database worse. Due now; covered by the approval of the move down. */
  function moveBack({
    database,
    track,
    worse
  }: {
    database: AutoResizeDatabase;
    track: DatabaseTrack;
    worse: string;
  }): ResizeProposal | undefined {
    const watch = track.watch!;
    const down = data.proposals.find(({ proposalId }) => proposalId === watch.proposalId);
    const fromClasses = Object.fromEntries(database.instanceIds.map((instanceId) => [instanceId, watch.movedTo]));
    const coveredByPerson = down?.approval === 'approved' && down.plan.coversMoveBack;
    const approvalNeeded = needsApproval(database.approval, positivelyNonProduction);
    const startWindow = timing.startWindowMinutes * MINUTE;
    return newProposal({
      database,
      direction: 'back',
      fromClasses,
      fromClass: watch.movedTo,
      toClass: watch.backTo,
      reason: `Since the move to ${watch.movedTo}, ${worse}. Moving back to ${watch.backTo}.`,
      facts: { movedTo: watch.movedTo, backTo: watch.backTo },
      dueAt: now,
      expiresAt: now + startWindow,
      approval: coveredByPerson ? 'approved' : approvalNeeded ? 'pending' : 'not-needed',
      undoes: watch.proposalId
    });
  }

  function newProposal({
    database,
    direction,
    fromClasses,
    fromClass,
    toClass,
    reason,
    facts,
    dueAt,
    expiresAt,
    approval,
    undoes
  }: {
    database: AutoResizeDatabase;
    direction: ResizeProposal['direction'];
    fromClasses: Record<string, string>;
    fromClass: string;
    toClass: string;
    reason: string;
    facts: Record<string, number | string>;
    dueAt: number;
    expiresAt: number;
    approval: ResizeProposal['approval'];
    undoes?: string;
  }): ResizeProposal {
    const planWithoutId = planOf({ database, fromClasses, toClass, expiresAt, direction });
    const planId = buildPlanId(planWithoutId);
    return {
      proposalId: buildProposalId(database.resourceName, now),
      resourceName: database.resourceName,
      direction,
      fromClass,
      toClass,
      reason,
      facts,
      planId,
      plan: { ...planWithoutId, planId },
      proposedAt: iso(now),
      dueAt: iso(dueAt),
      expiresAt: iso(expiresAt),
      approval,
      state: 'proposed',
      approvalRunArn: null,
      awaiting: null,
      approvedAt: approval === 'approved' ? iso(now) : null,
      resizeRunArn: null,
      heartbeatAt: null,
      startedAt: null,
      endedAt: null,
      endedBy: null,
      note: null,
      monthlyUsdChange: monthlyChange(database, fromClass, toClass),
      ...(undoes ? { undoes } : {})
    };
  }
};

/**
 * What this tick decided, applied over the newest record. A proposal a run changed since the tick read it (claimed it,
 * recorded an answer, started or finished the move) keeps the run's fields; the tick's decision for it is dropped. New
 * proposals and per-database tracks are taken from the tick.
 */
export const mergeCheckDecisions = ({
  read,
  decided,
  newest
}: {
  read: AutoResizeData;
  decided: AutoResizeData;
  newest: AutoResizeData;
}): AutoResizeData => {
  const before = new Map(read.proposals.map((proposal) => [proposal.proposalId, JSON.stringify(proposal)]));
  const fromNewest = new Map(newest.proposals.map((proposal) => [proposal.proposalId, proposal]));
  const proposals = decided.proposals.map((proposal) => {
    const current = fromNewest.get(proposal.proposalId);
    if (!current) return proposal;
    // Someone else changed it after the tick read it: theirs wins.
    return JSON.stringify(current) !== before.get(proposal.proposalId) ? current : proposal;
  });
  for (const proposal of newest.proposals) {
    if (!proposals.some(({ proposalId }) => proposalId === proposal.proposalId)) proposals.push(proposal);
  }
  const databases = { ...newest.databases };
  for (const [name, track] of Object.entries(decided.databases)) {
    const readTrack = JSON.stringify(read.databases[name] ?? {});
    const newestTrack = newest.databases[name];
    // A run that finished a move wrote the track (the watch, the last move): it wins over the tick's copy.
    databases[name] = newestTrack && JSON.stringify(newestTrack) !== readTrack ? newestTrack : track;
  }
  return {
    formatVersion: 1,
    databases,
    proposals: prunedProposals(proposals.toSorted((a, b) => Date.parse(b.proposedAt) - Date.parse(a.proposedAt))),
    history: newest.history
  };
};

// ---------------------------------------------------------------------------------------------------------------------
// AWS

export const createDatabaseSizeDependencies = (context: StageCheckContext): DatabaseSizeDependencies => {
  const { clientConfig, signal } = context;
  const rdsClient = new RDSClient(clientConfig);
  const rds = createResizeRdsApi({
    send: (command: never) => rdsClient.send(command, { abortSignal: signal })
  } as never);
  const cloudWatch = new CloudWatchClient(clientConfig);
  const s3 = new S3Client(clientConfig);
  const bucketName = process.env[STAGE_RUNTIME_ENV.deploymentBucket];
  const readResizeRecord = async () => {
    try {
      const response = await s3.send(new GetObjectCommand({ Bucket: bucketName, Key: DATABASE_RESIZE_RECORD_S3_KEY }), {
        abortSignal: signal
      });
      return parseDatabaseResizeRecord(await response.Body?.transformToString());
    } catch (error) {
      // The role may not list the bucket, so S3 answers a read of a missing key with 403 instead of 404.
      const { name, $metadata } = error as { name?: string; $metadata?: { httpStatusCode?: number } };
      if (name === 'NoSuchKey' || name === 'AccessDenied' || [403, 404].includes($metadata?.httpStatusCode ?? 0)) {
        return undefined;
      }
      throw error;
    }
  };
  const readOnlyIo: ResizeIo = {
    rds,
    record: {
      read: readResizeRecord,
      write: async () => {
        throw new Error('The stage check changes nothing.');
      }
    },
    now: () => Date.now(),
    sleep: async () => {},
    confirmLock: async () => {
      throw new Error('The stage check changes nothing.');
    }
  };
  const productionMarked = async () => {
    const response = await s3.send(new GetObjectCommand({ Bucket: bucketName, Key: STAGE_STATE_S3_KEY }), {
      abortSignal: signal
    });
    return productionMarkedIn(JSON.parse((await response.Body?.transformToString()) ?? '{}'));
  };
  return {
    ...createSizeReads({ rds, cloudWatch, signal }),
    productionMarked,
    readResizeRecord,
    shortPauseProblem: async (plan) => {
      const eligibility = await checkResizeEligibility({ plan, io: readOnlyIo });
      return eligibility.eligible === false ? eligibility.reason : undefined;
    }
  };
};

export const databaseSizeCheck: StageCheck = {
  feature: AUTO_RESIZE_FEATURE,
  name: 'database-size',
  run: (context) => runDatabaseSizeCheck(context, createDatabaseSizeDependencies(context))
};
