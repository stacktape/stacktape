import {
  GetDurableExecutionCommand,
  InvokeCommand,
  LambdaClient,
  ListDurableExecutionsByFunctionCommand,
  SendDurableExecutionCallbackFailureCommand,
  SendDurableExecutionCallbackSuccessCommand
} from '@aws-sdk/client-lambda';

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

export type RunStatus = 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'TIMED_OUT' | 'STOPPED';

export type Run<Output = unknown> = {
  id: string;
  arn: string;
  status: RunStatus;
  startedAt: Date;
  endedAt?: Date;
  input?: unknown;
  output?: Output;
  error?: { type?: string; message?: string };
};

const RUN_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
/** The `connectTo` parameter that holds the workflow's alias ARN. */
const WORKFLOW_ENV_PARAMETER = 'ARN';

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

const resolveWorkflowArn = (workflow: string) => {
  if (workflow.startsWith('arn:')) return workflow;
  const variable = workflowEnvVarName(workflow);
  const arn = process.env[variable];
  if (!arn) {
    throw new Error(
      `Workflow "${workflow}" is not connected to this code: ${variable} is not set. Add the workflow to connectTo of this resource in the Stacktape config and deploy, or set ${variable} to the workflow's alias ARN.`
    );
  }
  return arn;
};

const errorName = (error: unknown) => (error as { name?: string } | undefined)?.name;
const encode = (value: string) => new TextEncoder().encode(value);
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
 * different payload throws.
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
  const functionArn = resolveWorkflowArn(workflow);
  const client = getClient(options);
  const body = JSON.stringify(payload ?? null);
  const conflict = (cause?: unknown) =>
    new Error(
      `A run of "${workflow}" with id "${id}" already exists with a different payload. Use the same payload to get the existing run, or another id.`,
      cause === undefined ? undefined : { cause }
    );
  let runArn: string | undefined;
  try {
    ({ DurableExecutionArn: runArn } = await client.send(
      new InvokeCommand({
        FunctionName: functionArn,
        InvocationType: 'Event',
        DurableExecutionName: id,
        Payload: encode(body)
      })
    ));
  } catch (error) {
    if (errorName(error) === 'DurableExecutionAlreadyStartedException') throw conflict(error);
    throw error;
  }
  // AWS answers a start with an id that exists with 202 and an ARN even when nothing starts, so read the run back.
  const run = runArn ? await getIfExists(client, runArn) : undefined;
  if (run) {
    if (!samePayload(run.InputPayload, body)) throw conflict();
    return id;
  }
  // The id belongs to a run on an older code version, where the returned ARN does not point.
  let existingInput: string | undefined;
  try {
    const listed = await client.send(
      new ListDurableExecutionsByFunctionCommand({
        FunctionName: unqualified(functionArn),
        DurableExecutionName: id,
        MaxItems: 1
      })
    );
    const existingArn = listed.DurableExecutions?.[0]?.DurableExecutionArn;
    if (!existingArn) throw new Error(`AWS accepted run "${id}" of "${workflow}", but the run cannot be found.`);
    existingInput = (await getIfExists(client, existingArn))?.InputPayload;
  } catch (error) {
    if (errorName(error) !== 'AccessDeniedException') throw error;
    throw new Error(
      `A run of "${workflow}" with id "${id}" already exists, and its payload cannot be compared without lambda:ListDurableExecutionsByFunction. Nothing new started.`,
      { cause: error }
    );
  }
  if (!samePayload(existingInput, body)) throw conflict();
  return id;
};

const unqualified = (functionArn: string) =>
  functionArn.replace(/^(arn:[^:]+:lambda:[^:]+:\d+:function:[^:]+).*$/, '$1');

const getIfExists = async (client: LambdaClient, runArn: string) => {
  try {
    return await client.send(
      new GetDurableExecutionCommand({ DurableExecutionArn: runArn, IncludeExecutionData: true })
    );
  } catch (error) {
    if (errorName(error) === 'ResourceNotFoundException') return undefined;
    throw error;
  }
};

const canonicalJson = (value: string | undefined) => {
  try {
    return JSON.stringify(JSON.parse(value ?? 'null'));
  } catch {
    return value;
  }
};

const samePayload = (stored: string | undefined, sent: string) => canonicalJson(stored) === canonicalJson(sent);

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

/**
 * Reads a run by its id, or `undefined` when there is none. Needs `lambda:ListDurableExecutionsByFunction` on the
 * workflow function and `lambda:GetDurableExecution` on its runs.
 */
export const getRun = async <Output = unknown>(
  workflow: string,
  id: string,
  options?: ClientOptions
): Promise<Run<Output> | undefined> => {
  const client = getClient(options);
  const functionName = unqualified(resolveWorkflowArn(workflow));
  const listed = await client.send(
    new ListDurableExecutionsByFunctionCommand({ FunctionName: functionName, DurableExecutionName: id, MaxItems: 1 })
  );
  const arn = listed.DurableExecutions?.[0]?.DurableExecutionArn;
  if (!arn) return undefined;
  const run = await client.send(
    new GetDurableExecutionCommand({ DurableExecutionArn: arn, IncludeExecutionData: true })
  );
  return {
    id: run.DurableExecutionName ?? id,
    arn,
    status: run.Status as RunStatus,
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
