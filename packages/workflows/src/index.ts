import type { GetDurableExecutionResponse } from '@aws-sdk/client-lambda';
import {
  GetDurableExecutionCommand,
  InvokeCommand,
  LambdaClient,
  ListDurableExecutionsByFunctionCommand,
  SendDurableExecutionCallbackFailureCommand,
  SendDurableExecutionCallbackSuccessCommand
} from '@aws-sdk/client-lambda';
import { samePayload } from './payload.js';

/**
 * Start runs of Stacktape durable workflows and answer their callbacks from application code.
 *
 * A workflow is found through the environment variable that `connectTo` gives the calling resource. Outside Stacktape,
 * set that variable by hand to the workflow's alias ARN. A full Lambda ARN in place of the name also works.
 */

/** The marker AWS's durable SDK leaves on the invocation input of a handler wrapped by `withDurableExecution`. */
type WrappedHandlerInput = { DurableExecutionArn: string; CheckpointToken: string };

type WrappedHandlerHint =
  'Use the type of the function you pass to withDurableExecution, or the payload type itself. The wrapped handler does not carry the payload type.';

/**
 * The payload a workflow accepts. `T` is the workflow function (the one passed to `withDurableExecution`) or the
 * payload type itself.
 */
export type WorkflowPayload<T> = T extends (event: infer Event, ...rest: never[]) => unknown
  ? Event extends WrappedHandlerInput
    ? WrappedHandlerHint
    : Event
  : T;

export type ClientOptions = {
  /** A Lambda client to use instead of the default one (region and credentials from the environment). */
  client?: LambdaClient;
};

export type StartOptions = ClientOptions & {
  /**
   * The run id: 1–64 letters, digits, `-` or `_`. Starting the same id with the same payload again returns the same
   * run instead of starting a second one. A random id is used when omitted.
   */
  id?: string;
};

const KNOWN_RUN_STATUSES = [
  'RUNNING',
  'PAUSING',
  'PAUSED',
  'SUCCEEDED',
  'FAILED',
  'TIMED_OUT',
  'STOPPED',
  'DELETING'
] as const;

/**
 * The run statuses AWS returns. `PAUSING` and `PAUSED` runs can continue (`PAUSED` after a resume); `DELETING` runs are
 * being deleted. `UNKNOWN` stands for a status this version does not know yet; `Run.awsStatus` then holds it.
 */
export type RunStatus = (typeof KNOWN_RUN_STATUSES)[number] | 'UNKNOWN';

export type Run<Output = unknown> = {
  id: string;
  arn: string;
  status: RunStatus;
  /** The status as AWS returned it, set only when `status` is `UNKNOWN`. */
  awsStatus?: string;
  startedAt: Date;
  endedAt?: Date;
  input?: unknown;
  output?: Output;
  error?: { type?: string; message?: string };
};

const RUN_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
/** The `connectTo` parameter that holds the workflow's alias ARN. */
const WORKFLOW_ENV_PARAMETER = 'ARN';
/** The alias Stacktape points at a workflow's current version. */
const WORKFLOW_ALIAS = 'stp-live';
const QUALIFIED_FUNCTION_ARN = /^(arn:aws[a-z-]*:lambda:[a-z0-9-]+:\d{12}:function:[A-Za-z0-9_-]{1,140}):([^:/]+)$/;
/** Read-back attempts after an invoke. A new run is readable at once, but listing it takes up to about a second. */
const READ_BACK_ATTEMPTS = 4;
const READ_BACK_DELAY_MS = 400;

let defaultClient: LambdaClient | undefined;
const getClient = (options: ClientOptions | undefined) => options?.client ?? (defaultClient ??= new LambdaClient({}));

/**
 * The variable `connectTo` sets for a resource parameter, the same rule as Stacktape's injected parameter names:
 * `STP_` + the resource name in upper snake case + `_` + the parameter.
 */
export const workflowEnvVarName = (workflowName: string) =>
  `STP_${toSnakeCase(workflowName.replaceAll('.', '_'))}_${WORKFLOW_ENV_PARAMETER}`.toUpperCase();

const toSnakeCase = (value: string) =>
  value
    .replace(/([\p{Ll}\d])(\p{Lu})/gu, '$1\0$2')
    .replace(/(\p{Lu})([\p{Lu}][\p{Ll}])/gu, '$1\0$2')
    .split(/[^\p{L}\d]+/u)
    .filter(Boolean)
    .join('_');

type ResolvedWorkflow = { label: string; arn: string; functionArn: string };

/**
 * The workflow's ARN, which must name the `stp-live` alias or a version. A run started on `$LATEST` (or on another
 * mutable alias) continues on whatever code is deployed when it wakes up; AWS refuses an unqualified ARN.
 */
const resolveWorkflow = (workflow: string): ResolvedWorkflow => {
  const fromVariable = !workflow.startsWith('arn:');
  const variable = workflowEnvVarName(workflow);
  const arn = fromVariable ? process.env[variable] : workflow;
  if (!arn) {
    throw new Error(
      `Workflow "${workflow}" is not connected to this code: ${variable} is not set. Add the workflow to connectTo of this resource in the Stacktape config and deploy, or set ${variable} to the workflow's alias ARN.`
    );
  }
  const source = fromVariable ? `${variable} (${arn})` : `"${arn}"`;
  const match = QUALIFIED_FUNCTION_ARN.exec(arn);
  if (!match) {
    throw new Error(
      `${source} is not the ARN of a workflow's ${WORKFLOW_ALIAS} alias. Use the alias ARN Stacktape sets in ${variable}, for example arn:aws:lambda:eu-west-1:123456789012:function:shop-prod-onboarding:${WORKFLOW_ALIAS}.`
    );
  }
  const functionArn = match[1]!;
  const qualifier = match[2]!;
  if (qualifier !== WORKFLOW_ALIAS && !/^\d+$/.test(qualifier)) {
    throw new Error(
      `${source} points at "${qualifier}". Runs start only on the ${WORKFLOW_ALIAS} alias or a version number: a run started on ${qualifier === '$LATEST' ? '$LATEST' : 'another alias'} would continue on newly deployed code after a deploy.`
    );
  }
  return { label: fromVariable ? workflow : arn, arn, functionArn };
};

const errorName = (error: unknown) => (error as { name?: string } | undefined)?.name;
const isAccessDenied = (error: unknown) => /AccessDenied|NotAuthorized/.test(errorName(error) ?? '');
const encode = (value: string) => new TextEncoder().encode(value);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const parse = (value: string | undefined) => {
  if (value === undefined) return undefined;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
};

/**
 * Starts a run and returns its id. The run starts asynchronously; this does not wait for it.
 *
 * Starting an id again with the same payload returns the id without starting a second run. The same id with a
 * different payload throws. Payloads are compared as JSON: whitespace and key order do not matter, numbers compare by
 * their exact digits.
 *
 * ```ts
 * import type { onboarding } from './workflows/onboarding';
 * await start<typeof onboarding>('onboarding', { userId }, { id: `onboarding-${userId}` });
 * ```
 */
export const start = async <T = unknown>(
  workflow: string,
  payload: WorkflowPayload<T>,
  options?: StartOptions
): Promise<string> => {
  const id = options?.id ?? crypto.randomUUID();
  if (!RUN_ID_PATTERN.test(id)) {
    throw new Error(`Run id "${id}" is not valid. Use 1–64 letters, digits, "-" or "_".`);
  }
  const target = resolveWorkflow(workflow);
  const client = getClient(options);
  const body = JSON.stringify(payload ?? null);
  const conflict = (cause?: unknown) =>
    new Error(
      `A run of "${target.label}" with id "${id}" already exists with a different payload. Use the same payload to get the existing run, or another id.`,
      cause === undefined ? undefined : { cause }
    );
  let runArn: string | undefined;
  try {
    ({ DurableExecutionArn: runArn } = await client.send(
      new InvokeCommand({
        FunctionName: target.arn,
        InvocationType: 'Event',
        DurableExecutionName: id,
        Payload: encode(body)
      })
    ));
  } catch (error) {
    if (errorName(error) === 'DurableExecutionAlreadyStartedException') throw conflict(error);
    throw error;
  }
  if (!runArn) {
    throw new Error(`AWS started no run of "${target.label}": ${target.arn} is not a durable function.`);
  }
  // AWS answers a start with an id that exists with 202 and an ARN even when nothing starts, so read the run back.
  let run: GetDurableExecutionResponse | undefined;
  for (let attempt = 1; !run && attempt <= 2; attempt++) {
    // oxlint-disable-next-line no-await-in-loop -- read-back attempts wait for each other.
    if (attempt > 1) await sleep(READ_BACK_DELAY_MS);
    // oxlint-disable-next-line no-await-in-loop -- read-back attempts wait for each other.
    run = await readRun(client, runArn, target);
  }
  if (run) {
    if (!samePayload(run.InputPayload, body)) throw conflict();
    return id;
  }
  // The returned ARN names the version the alias points at now, and no run has this id there: the id belongs to a run
  // on older code, and nothing new started. Find that run to compare its payload.
  const existing = await findRunOnOtherVersion(client, target, id);
  if (!samePayload(existing.InputPayload, body)) throw conflict();
  return id;
};

/** The run, or `undefined` when AWS has no run at this ARN. */
const readRun = async (client: LambdaClient, runArn: string, target: ResolvedWorkflow) => {
  try {
    return await client.send(
      new GetDurableExecutionCommand({ DurableExecutionArn: runArn, IncludeExecutionData: true })
    );
  } catch (error) {
    if (errorName(error) === 'ResourceNotFoundException') return undefined;
    if (isAccessDenied(error)) {
      throw new Error(
        `Reading runs of "${target.label}" needs lambda:GetDurableExecution on ${target.functionArn}:* (every version's runs). connectTo grants it.`,
        { cause: error }
      );
    }
    throw error;
  }
};

const findRunOnOtherVersion = async (client: LambdaClient, target: ResolvedWorkflow, id: string) => {
  const unverified = `A run of "${target.label}" with id "${id}" already exists on older code, and its payload could not be compared. Nothing new started.`;
  let existingArn: string | undefined;
  for (let attempt = 1; !existingArn && attempt <= READ_BACK_ATTEMPTS; attempt++) {
    // oxlint-disable-next-line no-await-in-loop -- read-back attempts wait for each other.
    if (attempt > 1) await sleep(READ_BACK_DELAY_MS);
    try {
      // oxlint-disable-next-line no-await-in-loop -- read-back attempts wait for each other.
      const listed = await client.send(
        new ListDurableExecutionsByFunctionCommand({
          FunctionName: target.functionArn,
          DurableExecutionName: id,
          MaxItems: 1
        })
      );
      existingArn = listed.DurableExecutions?.[0]?.DurableExecutionArn;
    } catch (error) {
      if (!isAccessDenied(error)) throw error;
      throw new Error(
        `${unverified} Listing runs needs lambda:ListDurableExecutionsByFunction on ${target.functionArn}.`,
        {
          cause: error
        }
      );
    }
  }
  if (!existingArn) {
    throw new Error(
      `AWS accepted the start of run "${id}" of "${target.label}", but the run cannot be found. Nothing was verified; check with getRun() or start it again with the same id and payload.`
    );
  }
  const existing = await readRun(client, existingArn, target);
  if (!existing) throw new Error(`${unverified} The run disappeared while it was read; it was probably deleted.`);
  return existing;
};

/** Answers a callback that waits for approval. `result` is passed to the workflow as JSON. */
export const approve = async (callbackId: string, result?: unknown, options?: ClientOptions): Promise<void> => {
  await getClient(options).send(
    new SendDurableExecutionCallbackSuccessCommand({
      CallbackId: callbackId,
      ...(result !== undefined && { Result: encode(JSON.stringify(result)) })
    })
  );
};

/** Rejects a callback; the workflow's `waitForCallback` throws with this error. */
export const reject = async (
  callbackId: string,
  error?: string | Error | { type?: string; message?: string },
  options?: ClientOptions
): Promise<void> => {
  const details =
    typeof error === 'string'
      ? { type: 'Rejected', message: error }
      : error instanceof Error
        ? { type: error.name, message: error.message }
        : { type: error?.type ?? 'Rejected', message: error?.message };
  await getClient(options).send(
    new SendDurableExecutionCallbackFailureCommand({
      CallbackId: callbackId,
      Error: { ErrorType: details.type, ...(details.message !== undefined && { ErrorMessage: details.message }) }
    })
  );
};

const toRunStatus = (status: string | undefined): Pick<Run, 'status' | 'awsStatus'> =>
  KNOWN_RUN_STATUSES.includes(status as (typeof KNOWN_RUN_STATUSES)[number])
    ? { status: status as RunStatus }
    : { status: 'UNKNOWN', awsStatus: status ?? '' };

/**
 * Reads a run by its id, or `undefined` when there is none. Needs `lambda:ListDurableExecutionsByFunction` on the
 * workflow function and `lambda:GetDurableExecution` on its runs (`function:<name>:*`); `connectTo` grants both.
 */
export const getRun = async <Output = unknown>(
  workflow: string,
  id: string,
  options?: ClientOptions
): Promise<Run<Output> | undefined> => {
  const client = getClient(options);
  const target = resolveWorkflow(workflow);
  let listed;
  try {
    listed = await client.send(
      new ListDurableExecutionsByFunctionCommand({
        FunctionName: target.functionArn,
        DurableExecutionName: id,
        MaxItems: 1
      })
    );
  } catch (error) {
    if (!isAccessDenied(error)) throw error;
    throw new Error(
      `Listing runs of "${target.label}" needs lambda:ListDurableExecutionsByFunction on ${target.functionArn}.`,
      {
        cause: error
      }
    );
  }
  const arn = listed.DurableExecutions?.[0]?.DurableExecutionArn;
  if (!arn) return undefined;
  const run = await readRun(client, arn, target);
  if (!run) return undefined;
  return {
    id: run.DurableExecutionName ?? id,
    arn,
    ...toRunStatus(run.Status),
    startedAt: run.StartTimestamp ?? new Date(0),
    ...(run.EndTimestamp && { endedAt: run.EndTimestamp }),
    ...(run.InputPayload !== undefined && { input: parse(run.InputPayload) }),
    ...(run.Result !== undefined && { output: parse(run.Result) as Output }),
    ...(run.Error && {
      error: {
        ...(run.Error.ErrorType !== undefined && { type: run.Error.ErrorType }),
        ...(run.Error.ErrorMessage !== undefined && { message: run.Error.ErrorMessage })
      }
    })
  };
};
