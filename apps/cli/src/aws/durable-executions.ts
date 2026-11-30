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
import { fromUtf8 } from '@smithy/util-utf8';
import { CliError } from '@utils/errors';

type ErrorHandlerFactory = (message: string) => (error: Error) => never;

const errorName = (error: unknown) => (error as { name?: string } | undefined)?.name;

/** Inputs compared as JSON, so whitespace and number formatting do not matter. */
const canonicalJson = (value: string | undefined) => {
  try {
    return JSON.stringify(JSON.parse(value ?? 'null'));
  } catch {
    return value;
  }
};

export const samePayload = (stored: string | undefined, sent: string) => canonicalJson(stored) === canonicalJson(sent);

/** Runs of Lambda durable functions: start, read, stop, and answer callbacks. */
export class AwsDurableExecutions {
  readonly #createClient: () => LambdaClient;
  readonly #getErrorHandler: ErrorHandlerFactory;

  constructor({
    createClient,
    getErrorHandler
  }: {
    createClient: () => LambdaClient;
    getErrorHandler: ErrorHandlerFactory;
  }) {
    this.#createClient = createClient;
    this.#getErrorHandler = getErrorHandler;
  }

  /**
   * Starts a run unless a run with this name exists already. AWS answers an async invoke of an existing name with 202
   * and an ARN even when nothing starts (whatever the old run's status or input), and that ARN can point at a version
   * where the run does not exist. So the run is looked up by name before the invoke and read back after it.
   *
   * - `started: true`: a new run started with this input.
   * - `started: false`: a run with this name and the same input exists; nothing new started.
   * - A run with this name and a different input: `WORKFLOW_RUN_ID_TAKEN`.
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
  }): Promise<{ runArn: string; started: boolean; execution: GetDurableExecutionResponse }> => {
    const existing = await this.#findByName({ functionName, runName });
    if (existing) return this.#sameInputOrThrow({ execution: existing, runName, payload });

    const response = await this.#createClient()
      .send(
        new InvokeCommand({
          FunctionName: qualifiedFunctionArn,
          InvocationType: 'Event',
          DurableExecutionName: runName,
          Payload: fromUtf8(payload)
        })
      )
      .catch((error) => {
        if (errorName(error) === 'DurableExecutionAlreadyStartedException') throw this.#runIdTaken(runName, error);
        return this.#getErrorHandler(`Failed to start a run of ${qualifiedFunctionArn}.`)(error);
      });
    if (!response.DurableExecutionArn) {
      throw new CliError({
        category: 'UNSUPPORTED_RESOURCE',
        code: 'WORKFLOW_NOT_DURABLE',
        message: `AWS did not return a run for ${qualifiedFunctionArn}. The function is not a durable function.`
      });
    }
    const execution = await this.#getIfExists(response.DurableExecutionArn);
    if (execution && samePayload(execution.InputPayload, payload)) {
      return { runArn: response.DurableExecutionArn, started: true, execution };
    }
    // Another start with this name won the race, or the name belongs to a run on another version.
    const other = await this.#findByName({ functionName, runName });
    if (!other) {
      throw new CliError({
        category: 'AWS',
        code: 'WORKFLOW_RUN_NOT_STARTED',
        message: `AWS accepted the start of run "${runName}" but the run cannot be found.`,
        hints: 'Check the run list in a few seconds; start it again with the same ID if it does not appear.'
      });
    }
    return this.#sameInputOrThrow({ execution: other, runName, payload });
  };

  #findByName = async ({ functionName, runName }: { functionName: string; runName: string }) => {
    const [listed] = await this.list({ functionName, runName, limit: 1 });
    return listed?.DurableExecutionArn ? this.get({ runArn: listed.DurableExecutionArn }) : undefined;
  };

  #getIfExists = async (runArn: string) =>
    this.#createClient()
      .send(new GetDurableExecutionCommand({ DurableExecutionArn: runArn, IncludeExecutionData: true }))
      .catch((error) => {
        if (errorName(error) === 'ResourceNotFoundException') return undefined;
        return this.#getErrorHandler(`Failed to read the run ${runArn}.`)(error);
      });

  #sameInputOrThrow = ({
    execution,
    runName,
    payload
  }: {
    execution: GetDurableExecutionResponse;
    runName: string;
    payload: string;
  }) => {
    if (!samePayload(execution.InputPayload, payload)) throw this.#runIdTaken(runName);
    return { runArn: execution.DurableExecutionArn, started: false, execution };
  };

  #runIdTaken = (runName: string, cause?: unknown) =>
    new CliError({
      category: 'INPUT',
      code: 'WORKFLOW_RUN_ID_TAKEN',
      message: `A run with the ID "${runName}" already exists with a different payload.`,
      hints: [
        'Start it with the same payload to get the existing run, or choose another ID.',
        'AWS keeps the ID of a finished run until its history retention ends. To run the same work again, use `workflow rerun`.'
      ],
      ...(cause !== undefined && { cause })
    });

  /** Runs of a function, newest first. `statuses` filters on the AWS side, one call per status. */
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
    limit: number;
  }): Promise<Execution[]> => {
    // AWS filters by one status per call.
    if (statuses && statuses.length > 1) {
      const perStatus = await Promise.all(
        statuses.map((status) => this.list({ functionName, statuses: [status], runName, startedAfter, limit }))
      );
      return perStatus
        .flat()
        .sort((a, b) => (b.StartTimestamp?.getTime() ?? 0) - (a.StartTimestamp?.getTime() ?? 0))
        .slice(0, limit);
    }
    const errorHandler = this.#getErrorHandler(`Failed to list the runs of ${functionName}.`);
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
            ReverseOrder: true,
            MaxItems: Math.min(1000, limit - runs.length),
            Marker: marker
          })
        )
        .catch(errorHandler);
      runs.push(...(response.DurableExecutions ?? []));
      marker = response.NextMarker;
    } while (marker && runs.length < limit);
    return runs.sort((a, b) => (b.StartTimestamp?.getTime() ?? 0) - (a.StartTimestamp?.getTime() ?? 0)).slice(0, limit);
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
      .catch(this.#getErrorHandler(`Failed to stop the run ${runArn}.`));
  };

  /** Continues a paused run. It runs on the code version that started it. */
  resume = async ({ runArn, reason }: { runArn: string; reason?: string }) => {
    await this.#createClient()
      .send(new ResumeDurableExecutionCommand({ DurableExecutionArn: runArn, ...(reason && { Reason: reason }) }))
      .catch(this.#getErrorHandler(`Failed to resume the run ${runArn}.`));
  };

  approveCallback = async ({ callbackId, result }: { callbackId: string; result?: string }) => {
    await this.#createClient()
      .send(
        new SendDurableExecutionCallbackSuccessCommand({
          CallbackId: callbackId,
          ...(result !== undefined && { Result: fromUtf8(result) })
        })
      )
      .catch(this.#callbackErrorHandler(callbackId));
  };

  rejectCallback = async ({ callbackId, message, type }: { callbackId: string; message?: string; type?: string }) => {
    await this.#createClient()
      .send(
        new SendDurableExecutionCallbackFailureCommand({
          CallbackId: callbackId,
          Error: { ErrorType: type ?? 'Rejected', ...(message && { ErrorMessage: message }) }
        })
      )
      .catch(this.#callbackErrorHandler(callbackId));
  };

  #callbackErrorHandler = (callbackId: string) => (error: Error) => {
    if (errorName(error) === 'CallbackTimeoutException' || errorName(error) === 'ResourceNotFoundException') {
      throw new CliError({
        category: 'INPUT',
        code: 'WORKFLOW_CALLBACK_NOT_WAITING',
        message: `The callback ${callbackId} is not waiting for an answer. It was answered already, timed out, or its run ended.`,
        cause: error
      });
    }
    return this.#getErrorHandler(`Failed to answer the callback ${callbackId}.`)(error);
  };
}
