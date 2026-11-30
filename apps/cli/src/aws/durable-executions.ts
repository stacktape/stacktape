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
  SendDurableExecutionCallbackFailureCommand,
  SendDurableExecutionCallbackSuccessCommand,
  StopDurableExecutionCommand
} from '@aws-sdk/client-lambda';
import { fromUtf8 } from '@smithy/util-utf8';
import { CliError } from '@utils/errors';

type ErrorHandlerFactory = (message: string) => (error: Error) => never;

const errorName = (error: unknown) => (error as { name?: string } | undefined)?.name;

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
   * Starts a run asynchronously. The same name with the same payload returns the existing run; the same name with a
   * different payload is refused by AWS.
   */
  start = async ({
    qualifiedFunctionArn,
    runName,
    payload
  }: {
    qualifiedFunctionArn: string;
    runName: string;
    payload: string;
  }): Promise<{ runArn: string }> => {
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
        if (errorName(error) === 'DurableExecutionAlreadyStartedException') {
          throw new CliError({
            category: 'INPUT',
            code: 'WORKFLOW_RUN_ID_TAKEN',
            message: `A run with the id "${runName}" already exists with a different payload.`,
            hints: [
              'Start it with the same payload to get the existing run, or choose another id.',
              'AWS keeps the id of a finished run until its history retention ends.'
            ],
            cause: error
          });
        }
        return this.#getErrorHandler(`Failed to start a run of ${qualifiedFunctionArn}.`)(error);
      });
    if (!response.DurableExecutionArn) {
      throw new CliError({
        category: 'UNSUPPORTED_RESOURCE',
        code: 'WORKFLOW_NOT_DURABLE',
        message: `AWS did not return a run for ${qualifiedFunctionArn}. The function is not a durable function.`
      });
    }
    return { runArn: response.DurableExecutionArn };
  };

  /** Runs of a function, newest first. `statuses` filters on the AWS side. */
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
