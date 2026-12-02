import { type StacktapeFeature, isStacktapeFeature } from '@helper-lambdas/stage-runtime/contracts';
import type { RunStep } from './run-history';

/** AWS accepts 1–64 letters, digits, `-` and `_` as a durable execution name. */
export const RUN_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

/** The alias Stacktape points at a workflow's current version. Runs start only on it. */
export const WORKFLOW_ALIAS = 'stp-live';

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
    // `waitForCallback('approval', ...)` names its context, not the callback in it: "approval" means that callback.
    const byName = callbacks.filter(
      (step) =>
        step.name === requestedStep ||
        step.displayName === requestedStep ||
        step.displayName === `${requestedStep} (callback)`
    );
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

/** What to use instead of the `workflow` commands, for the workflow of each feature that acts inside the stack. */
const STACKTAPE_WORKFLOW_HINTS: Record<StacktapeFeature, string> = {
  example: "It exists only for Stacktape's own tests.",
  'stage-power':
    'Stacktape puts the stage to sleep and wakes it with this workflow. Use `stacktape stage sleep`, `stacktape stage wake` and `stacktape stage status` instead.',
  'database-resize':
    'Stacktape resizes the database with this workflow. Use `stacktape database proposals|approve|reject` instead, and `autoResize` on the database in the config.',
  'spend-stop':
    'Spend protection stops and undoes with this workflow. Use `stacktape spend list|approve|reject|undo` instead, and `stackConfig.spendProtection` in the config.'
};

/**
 * Why a command that changes runs is refused on a workflow Stacktape added itself for a feature, or `undefined` for a
 * user's workflow. Such a workflow changes the stage's resources, and a run started, stopped or answered by hand could
 * leave them half-changed. Listing and showing its runs stays allowed.
 */
export const stacktapeWorkflowRefusal = ({
  workflowName,
  stacktapeFeature,
  command
}: {
  workflowName: string;
  /** The stack info's `outputs.stacktapeFeature`. A value this version does not know is refused as well. */
  stacktapeFeature: string | undefined;
  command: string;
}): { message: string; hint: string } | undefined => {
  if (!stacktapeFeature) return undefined;
  return {
    message: `"${workflowName}" is a workflow that Stacktape runs itself, so \`workflow ${command}\` cannot be used on it.`,
    hint: isStacktapeFeature(stacktapeFeature)
      ? STACKTAPE_WORKFLOW_HINTS[stacktapeFeature]
      : 'It belongs to a feature of a newer Stacktape version. Update Stacktape to manage it.'
  };
};
