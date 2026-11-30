import { createHash } from 'node:crypto';
import type { RunStep } from './run-history';

/** AWS accepts 1–64 letters, digits, `-` and `_` as a durable execution name. */
export const RUN_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

/** The alias Stacktape points at a workflow's current version. Runs start only on it. */
export const WORKFLOW_ALIAS = 'stp-live';

const RERUN_SUFFIX = /-rerun-[a-z0-9]{6}$/;

/**
 * The id of the new run that repeats the run `originalArn`. AWS keeps a finished run's id until its retention ends and
 * answers a new start with that id with the old run, so a rerun needs a new id. The id is derived from the original
 * run, so repeating a rerun (or a batch that stopped halfway) finds the rerun that already started instead of starting
 * a second one. Rerunning a rerun replaces its suffix instead of stacking another one.
 */
export const rerunRunId = ({ runId, originalArn }: { runId: string; originalArn: string }) => {
  const digest = createHash('sha256').update(originalArn).digest();
  const suffix = `-rerun-${BigInt(`0x${digest.subarray(0, 8).toString('hex')}`)
    .toString(36)
    .padStart(6, '0')
    .slice(-6)}`;
  const base = runId.replace(RERUN_SUFFIX, '').slice(0, 64 - suffix.length);
  return `${base}${suffix}`;
};

/** `30m`, `24h`, `7d`, `90s`, or anything `Date` parses. Undefined when the value cannot be read. */
export const parseSince = (value: string | number, now = Date.now()): Date | undefined => {
  const relative = String(value)
    .trim()
    .match(/^(\d+)\s*([smhd])$/);
  if (relative) {
    const unitMs = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[relative[2] as 's' | 'm' | 'h' | 'd'];
    return new Date(now - Number(relative[1]) * unitMs);
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
};

export type FunctionIdentity = { region: string; accountId: string; functionName: string };

/** `arn:aws:lambda:<region>:<account>:function:<name>[:<qualifier>]`. */
const FUNCTION_ARN = /^arn:aws[a-z-]*:lambda:([a-z0-9-]+):(\d{12}):function:([A-Za-z0-9_-]{1,140})(?::([^:/]+))?$/;
/** `arn:aws:lambda:<region>:<account>:function:<name>:<version>/durable-execution/<run id>/<uuid>`. */
const RUN_ARN =
  /^arn:aws[a-z-]*:lambda:([a-z0-9-]+):(\d{12}):function:([A-Za-z0-9_-]{1,140}):([^:/]+)\/durable-execution\/([A-Za-z0-9_-]{1,64})\/([^/]+)$/;

export const parseFunctionArn = (arn: string): (FunctionIdentity & { qualifier?: string }) | undefined => {
  const match = FUNCTION_ARN.exec(arn);
  if (!match) return undefined;
  const [, region = '', accountId = '', functionName = '', qualifier] = match;
  return { region, accountId, functionName, ...(qualifier !== undefined && { qualifier }) };
};

export type RunArn = FunctionIdentity & {
  /** The version the run is pinned to, or `$LATEST` for a run started outside Stacktape on unpublished code. */
  qualifier: string;
  runId: string;
};

export const parseRunArn = (arn: string): RunArn | undefined => {
  const match = RUN_ARN.exec(arn);
  if (!match) return undefined;
  const [, region = '', accountId = '', functionName = '', qualifier = '', runId = ''] = match;
  return { region, accountId, functionName, qualifier, runId };
};

/** Whether a run ARN belongs to this function. A run of another function, account or region is never acted on. */
export const isRunOfFunction = (runArn: string, workflow: FunctionIdentity) => {
  const run = parseRunArn(runArn);
  return (
    !!run &&
    run.functionName === workflow.functionName &&
    run.accountId === workflow.accountId &&
    run.region === workflow.region
  );
};

/** A run started on `$LATEST` continues on whatever code is deployed when it wakes up. */
export const isMutableRunQualifier = (qualifier: string) => !/^\d+$/.test(qualifier);

export type CallbackChoice =
  | { ok: true; step: RunStep & { callbackId: string } }
  | { ok: false; reason: 'none-waiting' | 'several-waiting' | 'not-waiting' | 'ambiguous'; waiting: RunStep[] };

/**
 * Picks the callback step to answer: the step given (by its ID, name or display name), or the only one the run waits
 * for. The callback ID itself never leaves this choice: it is a bearer token for answering the run.
 */
export const chooseCallback = (waiting: RunStep[], requestedStep?: string): CallbackChoice => {
  const callbacks = waiting.filter((step): step is RunStep & { callbackId: string } => !!step.callbackId);
  if (requestedStep) {
    const byId = callbacks.find((step) => step.id === requestedStep);
    if (byId) return { ok: true, step: byId };
    const byName = callbacks.filter((step) => step.name === requestedStep || step.displayName === requestedStep);
    if (byName.length === 1) return { ok: true, step: byName[0]! };
    return { ok: false, reason: byName.length ? 'ambiguous' : 'not-waiting', waiting: callbacks };
  }
  if (callbacks.length === 1) return { ok: true, step: callbacks[0]! };
  return { ok: false, reason: callbacks.length ? 'several-waiting' : 'none-waiting', waiting: callbacks };
};

/**
 * What a workflow command that changes a run does before it acts: nothing outside production, otherwise ask the person
 * at the terminal, or refuse when nobody can answer. `--yes` confirms.
 */
export const productionConfirmation = ({
  production,
  autoConfirmOperation,
  canAsk
}: {
  production: boolean;
  autoConfirmOperation?: boolean;
  canAsk: boolean;
}): 'none' | 'ask' | 'refuse' => {
  if (!production || autoConfirmOperation) return 'none';
  return canAsk ? 'ask' : 'refuse';
};
