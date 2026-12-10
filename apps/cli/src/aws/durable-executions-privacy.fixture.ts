/**
 * Fails every workflow command that carries run data against a Lambda API that quotes its whole request in the error,
 * then sends what the CLI sends about a failed command: the completion event, the exception report and the arguments
 * of the Console operation record. `telemetry.spec.ts` runs it against a local PostHog collector and checks that no
 * callback ID, payload, answer or reason leaves.
 */
import type { LambdaClient } from '@aws-sdk/client-lambda';
import type { StacktapeArgs } from 'src/config/cli/types';
import { commandArgsForRecording } from '../app/stacktape-trpc-api-manager/recorded-command-args';
import { reportErrorToPostHog, reportTelemetryEvent } from '../utils/telemetry';
import { createAwsErrorHandler } from './client-instrumentation';
import { AwsDurableExecutions } from './durable-executions';

/** `telemetry.spec.ts` checks for the same values. */
const WORKFLOW_PRIVACY_SECRETS = {
  callbackId: 'Ab9hZXiHsyntheticCallbackToken0001',
  payload: 'synthetic-workflow-payload-value',
  answer: 'synthetic-approval-answer-value',
  reason: 'synthetic-rejection-reason-value'
};

const { callbackId, payload, answer, reason } = WORKFLOW_PRIVACY_SECRETS;
const RUN_ARN = 'arn:aws:lambda:eu-west-1:123456789012:function:shop-prod-jobs:3/durable-execution/run-1/uuid-1';
const decode = (value: unknown) => (value instanceof Uint8Array ? new TextDecoder().decode(value) : value);

const quotingClient = {
  send: async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
    if (command.constructor.name === 'ListDurableExecutionsByFunctionCommand') return { DurableExecutions: [] };
    const { input } = command;
    throw Object.assign(
      new Error(
        `Invalid request: ${JSON.stringify({ ...input, Payload: decode(input.Payload), Result: decode(input.Result) })}`
      ),
      { name: 'ValidationException', $metadata: { httpStatusCode: 400 } }
    );
  }
} as unknown as LambdaClient;

const executions = new AwsDurableExecutions({
  createClient: () => quotingClient,
  getErrorHandler: createAwsErrorHandler({
    credentials: () => ({ accessKeyId: 'AKIASYNTHETIC', secretAccessKey: 'synthetic', identity: {} }) as never,
    profile: () => 'default'
  }),
  readBackDelayMs: 1
});

const step = 'step "approval" of run run-1';
const failures: [string, () => Promise<unknown>][] = [
  ['workflow:approve', () => executions.approveCallback({ callbackId, step, result: JSON.stringify({ answer }) })],
  ['workflow:reject', () => executions.rejectCallback({ callbackId, step, message: reason })],
  [
    'workflow:start',
    () =>
      executions.start({
        qualifiedFunctionArn: 'arn:aws:lambda:eu-west-1:123456789012:function:shop-prod-jobs:stp-live',
        functionName: 'shop-prod-jobs',
        runName: 'run-1',
        payload: JSON.stringify({ payload })
      })
  ],
  ['workflow:resume', () => executions.resume({ runArn: RUN_ARN, reason })]
];

const run = async () => {
  const shown: unknown[] = [];
  for (const [command, fail] of failures) {
    const error = await fail().then(
      () => {
        throw new Error(`${command} did not fail`);
      },
      (caught: Error & { code?: string }) => caught
    );
    // Every flag the command could run with, as a person or an agent would pass them.
    const args = {
      resourceName: 'jobs',
      stage: 'prod',
      runId: 'run-1',
      step: 'approval',
      payload: JSON.stringify({ payload }),
      result: JSON.stringify({ answer }),
      reason
    } as unknown as StacktapeArgs;
    await reportTelemetryEvent({
      outcome: error.code ?? 'UNEXPECTED_ERROR',
      command: command as never,
      invocationId: 'synthetic-invocation',
      args,
      waitForDelivery: true
    });
    await reportErrorToPostHog({ error, mechanism: 'command_handler' });
    shown.push({
      command,
      code: error.code,
      // What the terminal and an agent show, and what the Console operation record stores (message and arguments).
      error: JSON.stringify(error, Object.getOwnPropertyNames(error)),
      cause: String(error.cause),
      message: error.message,
      recordedArgs: commandArgsForRecording({ args: args as unknown as Record<string, unknown>, stage: 'prod' })
    });
  }
  console.log(JSON.stringify(shown));
};

void run().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
