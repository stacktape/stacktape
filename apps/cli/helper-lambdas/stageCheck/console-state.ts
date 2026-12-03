import type { ReportStageFeatureStateParams } from '@stacktape/console-api/aws-identity';
import type { StacktapeFeature } from '../stage-runtime/contracts';
import type { FeatureState, StageStateRecord } from '../stage-runtime/stage-state';

/**
 * What the stage check tells the Stacktape Console about the stage's Stacktape-owned workflows, so the Console's
 * Savings page and its count read a stored copy instead of reading every stage's AWS account whenever someone opens it.
 *
 * What leaves the account: the state record's phases, the operation in progress (its ID, kind and start), the last
 * failure's message, and each feature's `data` (sleep times and reasons, what keeps billing, resize proposals and
 * history, spend events and stops). What stays: what a sleep changed and must put back (`before`), what a stop must
 * restore, the plans behind proposals and stops beyond their IDs and the number of tasks a container stop limits to, and the spend baselines and resource identities
 * that only the workflows use.
 */

const omit = (value: unknown, keys: string[]) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)))
    : value;

/** Each feature's `data` without what only the workflows use. */
const consoleData = (feature: string, data: Record<string, unknown> | undefined) => {
  if (!data) return undefined;
  if (feature === 'spend-stop') {
    const stops = Array.isArray(data.stops) ? data.stops : [];
    return {
      ...(omit(data, ['baselines', 'firstSeen', 'identities', 'stops']) as Record<string, unknown>),
      stops: stops.map((stop) => {
        const { plan, ...rest } = omit(stop, ['before']) as { plan?: { planId?: unknown; capTo?: unknown } };
        return {
          ...rest,
          ...(plan && { plan: { planId: plan.planId, ...(plan.capTo !== undefined && { capTo: plan.capTo }) } })
        };
      })
    };
  }
  if (feature === 'database-resize') {
    const proposals = Array.isArray(data.proposals) ? data.proposals : [];
    return {
      ...(omit(data, ['databases', 'proposals']) as Record<string, unknown>),
      proposals: proposals.map((proposal) => omit(proposal, ['plan', 'facts']))
    };
  }
  return data;
};

const consoleEntry = (feature: string, state: FeatureState) => ({
  phase: state.phase,
  ...(state.operation && {
    operation: { id: state.operation.id, kind: state.operation.kind, startedAt: state.operation.startedAt }
  }),
  ...(state.failure && { failure: { message: state.failure.message } }),
  ...(state.finishedAt && { finishedAt: state.finishedAt }),
  ...(state.data && { data: consoleData(feature, state.data) })
});

/** The report for the Console. `record` undefined: the state record is missing or could not be read. */
export const consoleStateReport = ({
  stackName,
  region,
  readAt,
  workflows,
  record,
  recordProblem
}: {
  stackName: string;
  region: string;
  readAt: Date;
  workflows: { feature: StacktapeFeature; functionName: string }[];
  record: StageStateRecord | undefined;
  recordProblem?: 'missing' | 'unreadable';
}): ReportStageFeatureStateParams => ({
  stackName,
  region,
  readAt: readAt.toISOString(),
  workflows,
  record: record
    ? {
        formatVersion: record.formatVersion,
        features: Object.fromEntries(
          Object.entries(record.features).map(([feature, state]) => [feature, consoleEntry(feature, state)])
        )
      }
    : null,
  ...(!record && { recordProblem: recordProblem ?? 'missing' })
});

/** How long the same state is not sent again: the Console treats a stage it has not heard from in 3 hours as silent. */
export const UNCHANGED_REPORT_INTERVAL_MS = 55 * 60_000;

/**
 * Whether to send a report: when what it says changed since the last one this function instance sent, or after
 * `UNCHANGED_REPORT_INTERVAL_MS`. A new instance always sends, so a cold start is never a reason to stay silent.
 */
export const createReportGate = () => {
  let last: { digest: string; atMs: number } | undefined;
  const digestOf = (report: ReportStageFeatureStateParams) => JSON.stringify({ ...report, readAt: undefined });
  return {
    shouldSend: (report: ReportStageFeatureStateParams, nowMs: number) =>
      !last || last.digest !== digestOf(report) || nowMs - last.atMs >= UNCHANGED_REPORT_INTERVAL_MS,
    sent: (report: ReportStageFeatureStateParams, nowMs: number) => {
      last = { digest: digestOf(report), atMs: nowMs };
    }
  };
};
