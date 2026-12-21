import type {
  Event,
  Execution,
  ExecutionStatus,
  GetDurableExecutionResponse,
  LambdaClient
} from '@aws-sdk/client-lambda';
import {
  GetDurableExecutionCommand,
  GetDurableExecutionHistoryCommand,
  InvokeCommand,
  ListDurableExecutionsByFunctionCommand,
  ResumeDurableExecutionCommand,
  SendDurableExecutionCallbackFailureCommand,
  SendDurableExecutionCallbackSuccessCommand,
  StopDurableExecutionCommand
} from '@aws-sdk/client-lambda';
import { randomBytes } from 'node:crypto';
import { fromUtf8 } from '@smithy/util-utf8';
import { samePayload } from '@stacktape/workflows/payload';
import { CliError } from '@utils/errors';
import { requireAwsField } from './response';

type ErrorHandlerFactory = (message: string) => (error: Error) => never;

const errorName = (error: unknown) => (error as { name?: string } | undefined)?.name;

/**
 * AWS errors whose message names only ARNs, IAM principals, limits or states. Other messages, validation errors above
 * all, can quote what the request carried: a run's payload, a callback ID or answer, a reason someone typed.
 */
const ERRORS_WITH_SAFE_MESSAGES =
  /AccessDenied|NotAuthorized|Unauthorized|ExpiredToken|InvalidSignature|UnrecognizedClient|Throttl|TooManyRequests|ServiceUnavailable|ServiceException|ResourceNotFound|ResourceConflict|KMS/;
/** A callback request carries only the callback ID and the answer; a "not found" message could quote the ID. */
const CALLBACK_ERRORS_WITH_SAFE_MESSAGES =
  /AccessDenied|NotAuthorized|Unauthorized|ExpiredToken|InvalidSignature|UnrecognizedClient|Throttl|TooManyRequests|ServiceUnavailable/;

/**
 * The AWS error of a request that carried run data, with its message only when the message cannot quote that data. CLI
 * errors reach the terminal, agent transcripts and, as an operation's outcome, the Stacktape Console.
 */
export const withoutRequestData = (error: unknown, safeMessages = ERRORS_WITH_SAFE_MESSAGES): Error => {
  const name = errorName(error) ?? 'Error';
  if (safeMessages.test(name) && error instanceof Error) {
    return Object.assign(new Error(error.message), { name });
  }
  const status = (error as { $metadata?: { httpStatusCode?: number } } | undefined)?.$metadata?.httpStatusCode;
  return Object.assign(
    new Error(
      `AWS refused the request${status ? ` (HTTP ${status})` : ''}. Its message is left out because it can quote the request's payload.`
    ),
    { name }
  );
};

/**
 * A run with this name that started this long before the invoke is older than the invoke. The server time of the
 * response has whole seconds, and a run AWS starts for the invoke starts while the request is handled. Used only when
 * the run carries no trace ID to compare.
 */
const CLEARLY_OLDER_MS = 2000;
/** Read-back attempts after an invoke. A new run is readable at once, but listing it takes up to about a second. */
const READ_BACK_ATTEMPTS = 4;

/**
 * What a named start found out (the Console's named start reports the same strings):
 * - `started`: this start created the run.
 * - `existing`: a run with this ID and the same input existed already, or another start created it at the same
 *   moment. Nothing new started.
 * - `started-or-existing`: a run with this ID and the same input runs, and the start cannot tell which of the two.
 */
export type StartOutcome = 'started' | 'existing' | 'started-or-existing';

/** A fresh X-Ray trace root, `1-<epoch seconds in 8 hex digits>-<24 random hex digits>`. */
export const newTraceRoot = () =>
  `1-${Math.floor(Date.now() / 1000)
    .toString(16)
    .padStart(8, '0')}-${randomBytes(12).toString('hex')}`;
/** The `Root` of an `X-Amzn-Trace-Id` value, lowercased: AWS echoes the header lowercased. */
const traceRootOf = (header: string | undefined) => header?.match(/(?:^|;)\s*root=([^;\s]+)/iu)?.[1]?.toLowerCase();
const READ_BACK_DELAY_MS = 400;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs of Lambda durable functions: start, read, stop, and answer callbacks. */
export class AwsDurableExecutions {
  readonly #createClient: () => LambdaClient;
  readonly #getErrorHandler: ErrorHandlerFactory;
  readonly #readBackDelayMs: number;
  readonly #createTraceRoot: () => string;

  constructor({
    createClient,
    getErrorHandler,
    readBackDelayMs = READ_BACK_DELAY_MS,
    createTraceRoot = newTraceRoot
  }: {
    createClient: () => LambdaClient;
    getErrorHandler: ErrorHandlerFactory;
    readBackDelayMs?: number;
    createTraceRoot?: () => string;
  }) {
    this.#createClient = createClient;
    this.#getErrorHandler = getErrorHandler;
    this.#readBackDelayMs = readBackDelayMs;
    this.#createTraceRoot = createTraceRoot;
  }

  /** The error handler for a request that carried run data: AWS's message only when it cannot quote that data. */
  #dataSafeErrorHandler =
    (message: string, safeMessages = ERRORS_WITH_SAFE_MESSAGES) =>
    (error: Error) =>
      this.#getErrorHandler(message)(withoutRequestData(error, safeMessages));

  /**
   * Starts a run unless a run with this name exists already. AWS answers an async invoke of an existing name with 202
   * and an ARN even when nothing starts (whatever the old run's status or input), and that ARN can point at a version
   * where the run does not exist. So the run is looked up by name before the invoke and read back after it.
   *
   * The invoke carries a fresh trace ID, and a run keeps the trace ID of the invoke that created it (tested on AWS on
   * 30 Nov 2026: a second invoke of the name gets the same ARN, and the run keeps the first trace ID). So the read-back
   * proves whether this call created the run, also when another start of the same name runs at the same moment.
   *
   * - `started`: the run carries this call's trace ID.
   * - `existing`: a run with this name and the same input existed before, or carries another start's trace ID.
   * - `started-or-existing`: the run carries no trace ID and started too recently to be clearly older.
   * - A run with this name and a different input: `WORKFLOW_RUN_ID_TAKEN`.
   * - AWS accepted the start, but the run cannot be read back: `WORKFLOW_RUN_UNCONFIRMED`.
   */
  start = async ({
    qualifiedFunctionArn,
    functionName,
    runName,
    payload
  }: {
    qualifiedFunctionArn: string;
    functionName: string;
    runName: string;
    payload: string;
  }): Promise<{
    runArn: string;
    started: boolean;
    outcome: StartOutcome;
    execution: GetDurableExecutionResponse;
  }> => {
    const existing = await this.#findByName({ functionName, runName });
    if (existing) return this.#existingOrThrow({ execution: existing, runName, payload });

    const command = new InvokeCommand({
      FunctionName: qualifiedFunctionArn,
      InvocationType: 'Event',
      DurableExecutionName: runName,
      Payload: fromUtf8(payload)
    });
    const traceRoot = this.#createTraceRoot();
    command.middlewareStack.add(
      (next) => (args) => {
        const request = args.request as { headers?: Record<string, string> };
        // Before the SDK's recursion detection, which keeps a trace header that is already set.
        if (request.headers) request.headers['x-amzn-trace-id'] = `Root=${traceRoot};Sampled=0`;
        return next(args);
      },
      { step: 'build', name: 'stacktapeStartTraceId', priority: 'high' }
    );
    let serverTime: number | undefined;
    command.middlewareStack.add(
      (next) => async (args) => {
        const result = await next(args);
        const date = (result.response as { headers?: Record<string, string> } | undefined)?.headers?.date;
        if (date && !Number.isNaN(Date.parse(date))) serverTime = Date.parse(date);
        return result;
      },
      { step: 'deserialize', name: 'stacktapeInvokeServerTime' }
    );
    const sentAt = Date.now();
    const response = await this.#createClient()
      .send(command)
      .catch((error) => {
        if (errorName(error) === 'DurableExecutionAlreadyStartedException') throw this.#runIdTaken(runName);
        return this.#dataSafeErrorHandler(`Failed to start run "${runName}" of ${qualifiedFunctionArn}.`)(error);
      });
    if (!response.DurableExecutionArn) {
      throw new CliError({
        category: 'UNSUPPORTED_RESOURCE',
        code: 'WORKFLOW_NOT_DURABLE',
        message: `AWS did not return a run for ${qualifiedFunctionArn}. The function is not a durable function.`
      });
    }
    let execution: GetDurableExecutionResponse | undefined;
    for (let attempt = 1; !execution && attempt <= 2; attempt++) {
      if (attempt > 1) await sleep(this.#readBackDelayMs);
      execution = await this.#getIfExists(response.DurableExecutionArn);
    }
    if (execution) {
      if (!samePayload(execution.InputPayload, payload)) throw this.#runIdTaken(runName);
      const runTraceRoot = traceRootOf(execution.TraceHeader?.XAmznTraceId);
      const startedAt = execution.StartTimestamp?.getTime();
      // Without the server's time (a substituted client), the local clock stands in.
      const clearlyOlder = startedAt !== undefined && startedAt < (serverTime ?? sentAt) - CLEARLY_OLDER_MS;
      const outcome: StartOutcome =
        runTraceRoot === traceRoot.toLowerCase()
          ? 'started'
          : runTraceRoot || clearlyOlder
            ? 'existing'
            : 'started-or-existing';
      return { runArn: response.DurableExecutionArn, started: outcome === 'started', outcome, execution };
    }
    // The returned ARN names the version the alias points at now, and no run has this name there: the name belongs to a
    // run on older code, and nothing new started. A run that started a moment ago can take a second to be listed.
    for (let attempt = 1; attempt <= READ_BACK_ATTEMPTS; attempt++) {
      if (attempt > 1) await sleep(this.#readBackDelayMs);
      const other = await this.#findByName({ functionName, runName });
      if (other) return this.#existingOrThrow({ execution: other, runName, payload });
    }
    throw new CliError({
      category: 'AWS',
      code: 'WORKFLOW_RUN_UNCONFIRMED',
      message: `AWS accepted the start of run "${runName}", but the run cannot be read back, so the CLI cannot confirm it started.`,
      hints: [
        'Check it in a few seconds with `workflow show`.',
        'Starting it again with the same ID and payload is safe: it never starts a second run.'
      ]
    });
  };

  #findByName = async ({ functionName, runName }: { functionName: string; runName: string }) => {
    const [listed] = await this.list({ functionName, runName, limit: 1 });
    return listed?.DurableExecutionArn ? this.#getIfExists(listed.DurableExecutionArn) : undefined;
  };

  #getIfExists = async (runArn: string) =>
    this.#createClient()
      .send(new GetDurableExecutionCommand({ DurableExecutionArn: runArn, IncludeExecutionData: true }))
      .catch((error) => {
        if (errorName(error) === 'ResourceNotFoundException') return undefined;
        return this.#getErrorHandler(`Failed to read the run ${runArn}.`)(error);
      });

  #existingOrThrow = ({
    execution,
    runName,
    payload
  }: {
    execution: GetDurableExecutionResponse;
    runName: string;
    payload: string;
  }) => {
    if (!samePayload(execution.InputPayload, payload)) throw this.#runIdTaken(runName);
    return {
      runArn: requireAwsField(execution.DurableExecutionArn, 'DurableExecutionArn'),
      started: false,
      outcome: 'existing' as const,
      execution
    };
  };

  #runIdTaken = (runName: string) =>
    new CliError({
      category: 'INPUT',
      code: 'WORKFLOW_RUN_ID_TAKEN',
      message: `A run with the ID "${runName}" already exists with a different payload.`,
      hints: [
        'Start it with the same payload to get the existing run, or choose another ID. Payloads are compared as JSON: whitespace and key order do not matter, numbers compare by their exact digits.',
        'AWS keeps the ID of a finished run until its history retention ends. To run the same work again, use `workflow rerun`.'
      ]
    });

  /**
   * Runs of a function, newest first (AWS's default order). `statuses` filters on the AWS side, one call per status.
   * Without `limit`, every page is read.
   */
  list = async ({
    functionName,
    statuses,
    runName,
    startedAfter,
    limit
  }: {
    functionName: string;
    statuses?: ExecutionStatus[];
    runName?: string;
    startedAfter?: Date;
    limit?: number;
  }): Promise<Execution[]> => {
    const newestFirst = (runs: Execution[]) =>
      runs.sort((a, b) => (b.StartTimestamp?.getTime() ?? 0) - (a.StartTimestamp?.getTime() ?? 0)).slice(0, limit);
    // AWS filters by one status per call.
    if (statuses && statuses.length > 1) {
      const perStatus = await Promise.all(
        statuses.map((status) => this.list({ functionName, statuses: [status], runName, startedAfter, limit }))
      );
      return newestFirst(perStatus.flat());
    }
    const errorHandler = this.#getErrorHandler(`Failed to list the runs of ${functionName}.`);
    const wanted = limit ?? Number.POSITIVE_INFINITY;
    const runs: Execution[] = [];
    let marker: string | undefined;
    do {
      const response = await this.#createClient()
        .send(
          new ListDurableExecutionsByFunctionCommand({
            FunctionName: functionName,
            ...(statuses?.length && { Statuses: statuses }),
            ...(runName && { DurableExecutionName: runName }),
            ...(startedAfter && { StartedAfter: startedAfter }),
            MaxItems: Math.min(1000, wanted - runs.length),
            Marker: marker
          })
        )
        .catch(errorHandler);
      runs.push(...(response.DurableExecutions ?? []));
      marker = response.NextMarker;
    } while (marker && runs.length < wanted);
    return newestFirst(runs);
  };

  get = async ({ runArn }: { runArn: string }): Promise<GetDurableExecutionResponse> =>
    this.#createClient()
      .send(new GetDurableExecutionCommand({ DurableExecutionArn: runArn, IncludeExecutionData: true }))
      .catch(this.#getErrorHandler(`Failed to read the run ${runArn}.`));

  /** Every event of the run's history, oldest first, with payloads. */
  history = async ({ runArn }: { runArn: string }): Promise<Event[]> => {
    const errorHandler = this.#getErrorHandler(`Failed to read the history of the run ${runArn}.`);
    const events: Event[] = [];
    let marker: string | undefined;
    do {
      const response = await this.#createClient()
        .send(
          new GetDurableExecutionHistoryCommand({
            DurableExecutionArn: runArn,
            IncludeExecutionData: true,
            MaxItems: 1000,
            Marker: marker
          })
        )
        .catch(errorHandler);
      events.push(...(response.Events ?? []));
      marker = response.NextMarker;
    } while (marker);
    return events;
  };

  stop = async ({ runArn, reason }: { runArn: string; reason?: string }) => {
    await this.#createClient()
      .send(
        new StopDurableExecutionCommand({
          DurableExecutionArn: runArn,
          ...(reason && { Error: { ErrorType: 'Stopped', ErrorMessage: reason } })
        })
      )
      .catch(this.#dataSafeErrorHandler(`Failed to stop the run ${runArn}.`));
  };

  /** Continues a paused run. It runs on the code version that started it. */
  resume = async ({ runArn, reason }: { runArn: string; reason?: string }) => {
    await this.#createClient()
      .send(new ResumeDurableExecutionCommand({ DurableExecutionArn: runArn, ...(reason && { Reason: reason }) }))
      .catch(this.#dataSafeErrorHandler(`Failed to resume the run ${runArn}.`));
  };

  /**
   * Answers the callback of a run's step. `step` names it for messages (`step "approval" of run r-1`). The callback ID
   * never appears in them, because anyone with it and the IAM permission can answer the run.
   */
  approveCallback = async ({ callbackId, step, result }: { callbackId: string; step: string; result?: string }) => {
    await this.#createClient()
      .send(
        new SendDurableExecutionCallbackSuccessCommand({
          CallbackId: callbackId,
          ...(result !== undefined && { Result: fromUtf8(result) })
        })
      )
      .catch(this.#callbackErrorHandler(step));
  };

  rejectCallback = async ({
    callbackId,
    step,
    message,
    type
  }: {
    callbackId: string;
    step: string;
    message?: string;
    type?: string;
  }) => {
    await this.#createClient()
      .send(
        new SendDurableExecutionCallbackFailureCommand({
          CallbackId: callbackId,
          Error: { ErrorType: type ?? 'Rejected', ...(message && { ErrorMessage: message }) }
        })
      )
      .catch(this.#callbackErrorHandler(step));
  };

  #callbackErrorHandler = (step: string) => (error: Error) => {
    if (errorName(error) === 'CallbackTimeoutException' || errorName(error) === 'ResourceNotFoundException') {
      throw new CliError({
        category: 'INPUT',
        code: 'WORKFLOW_CALLBACK_NOT_WAITING',
        message: `The ${step} is not waiting for an answer any more. It was answered already, timed out, or its run ended.`,
        cause: withoutRequestData(error, CALLBACK_ERRORS_WITH_SAFE_MESSAGES)
      });
    }
    return this.#dataSafeErrorHandler(`Failed to answer the ${step}.`, CALLBACK_ERRORS_WITH_SAFE_MESSAGES)(error);
  };
}
