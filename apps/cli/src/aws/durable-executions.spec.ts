import { describe, expect, test } from 'bun:test';
import type { LambdaClient } from '@aws-sdk/client-lambda';
import { CliError } from '@utils/errors';
import { AwsDurableExecutions, withoutRequestData } from './durable-executions';

type Sent = { command: string; input: Record<string, unknown> };
type Answer = (sent: Sent, calls: number) => unknown;

const FUNCTION = 'shop-prod-jobs';
const ALIAS = `arn:aws:lambda:eu-west-1:123456789012:function:${FUNCTION}:stp-live`;
const RUN_ARN = `arn:aws:lambda:eu-west-1:123456789012:function:${FUNCTION}:3/durable-execution/run-1/uuid-1`;
const OLDER_RUN_ARN = RUN_ARN.replace(':3/', ':2/');

/** The Lambda API is the only substitute: each command answers from the script, which sees how often it ran. */
const durableExecutions = (answer: Answer) => {
  const sent: Sent[] = [];
  const counts = new Map<string, number>();
  const client = {
    send: async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
      const entry = { command: command.constructor.name, input: command.input };
      sent.push(entry);
      counts.set(entry.command, (counts.get(entry.command) ?? 0) + 1);
      return answer(entry, counts.get(entry.command)!);
    }
  } as unknown as LambdaClient;
  const executions = new AwsDurableExecutions({
    createClient: () => client,
    getErrorHandler: (message) => (error) => {
      throw new CliError({
        category: 'AWS',
        code: 'AWS_REQUEST_FAILED',
        message: `${message}\n${error}`,
        cause: error
      });
    },
    readBackDelayMs: 1
  });
  return { executions, sent };
};

const awsError = (name: string, message = name) => {
  throw Object.assign(new Error(message), { name, $metadata: { httpStatusCode: 400 } });
};
const run = (arn: string, payload: string, startedAt = new Date()) => ({
  DurableExecutionArn: arn,
  DurableExecutionName: 'run-1',
  Status: 'RUNNING',
  StartTimestamp: startedAt,
  InputPayload: payload
});
const start = (executions: AwsDurableExecutions, payload = '{"userId":"u_1"}') =>
  executions.start({ qualifiedFunctionArn: ALIAS, functionName: FUNCTION, runName: 'run-1', payload });
const listed = (...arns: string[]) => ({
  DurableExecutions: arns.map((DurableExecutionArn) => ({ DurableExecutionArn }))
});

describe('start', () => {
  test('a new run: the read-back shows it started now', async () => {
    const { executions, sent } = durableExecutions(({ command }) => {
      if (command === 'ListDurableExecutionsByFunctionCommand') return listed();
      if (command === 'InvokeCommand') return { StatusCode: 202, DurableExecutionArn: RUN_ARN };
      return run(RUN_ARN, '{"userId":"u_1"}');
    });
    expect(await start(executions)).toMatchObject({ started: true, runArn: RUN_ARN });
    expect(sent.map(({ command }) => command)).toEqual([
      'ListDurableExecutionsByFunctionCommand',
      'InvokeCommand',
      'GetDurableExecutionCommand'
    ]);
  });

  test('a repeated start the list did not show yet reports the existing run, not a new one', async () => {
    // The run started 5 s ago; listing lags behind reading, so the check before the invoke missed it.
    const { executions } = durableExecutions(({ command }) => {
      if (command === 'ListDurableExecutionsByFunctionCommand') return listed();
      if (command === 'InvokeCommand') return { StatusCode: 202, DurableExecutionArn: RUN_ARN };
      return run(RUN_ARN, '{ "userId": "u_1" }', new Date(Date.now() - 5000));
    });
    expect(await start(executions)).toMatchObject({ started: false, runArn: RUN_ARN });
  });

  test('another payload under the ID is refused as soon as the read-back shows it', async () => {
    const { executions, sent } = durableExecutions(({ command }) => {
      if (command === 'ListDurableExecutionsByFunctionCommand') return listed();
      if (command === 'InvokeCommand') return { StatusCode: 202, DurableExecutionArn: RUN_ARN };
      return run(RUN_ARN, '{"userId":"u_9"}');
    });
    const error = await start(executions).catch((caught: CliError) => caught);
    expect(error).toMatchObject({ code: 'WORKFLOW_RUN_ID_TAKEN' });
    // No second, stale list call decides it.
    expect(sent.filter(({ command }) => command === 'ListDurableExecutionsByFunctionCommand')).toHaveLength(1);
  });

  test('numbers compare by their digits, so two IDs JSON.parse rounds to one value differ', async () => {
    const { executions } = durableExecutions(({ command }) => {
      if (command === 'ListDurableExecutionsByFunctionCommand') return listed();
      if (command === 'InvokeCommand') return { StatusCode: 202, DurableExecutionArn: RUN_ARN };
      return run(RUN_ARN, '{"id":9007199254740992}');
    });
    await expect(start(executions, '{"id":9007199254740993}')).rejects.toMatchObject({ code: 'WORKFLOW_RUN_ID_TAKEN' });
  });

  test('a run of the ID on older code is found by listing once it is visible', async () => {
    const { executions } = durableExecutions(({ command, input }, calls) => {
      if (command === 'ListDurableExecutionsByFunctionCommand') return calls < 3 ? listed() : listed(OLDER_RUN_ARN);
      if (command === 'InvokeCommand') return { StatusCode: 202, DurableExecutionArn: RUN_ARN };
      return input.DurableExecutionArn === OLDER_RUN_ARN
        ? run(OLDER_RUN_ARN, '{"userId":"u_1"}', new Date(Date.now() - 86_400_000))
        : awsError('ResourceNotFoundException');
    });
    expect(await start(executions)).toMatchObject({ started: false, runArn: OLDER_RUN_ARN });
  });

  test('a start AWS accepted but nobody can read back is unconfirmed, not started', async () => {
    const { executions, sent } = durableExecutions(({ command }) => {
      if (command === 'ListDurableExecutionsByFunctionCommand') return listed();
      if (command === 'InvokeCommand') return { StatusCode: 202, DurableExecutionArn: RUN_ARN };
      return awsError('ResourceNotFoundException');
    });
    await expect(start(executions)).rejects.toMatchObject({ code: 'WORKFLOW_RUN_UNCONFIRMED' });
    await start(executions).catch(() => undefined);
    expect(sent.filter(({ command }) => command === 'ListDurableExecutionsByFunctionCommand').length).toBeGreaterThan(
      4
    );
  });
});

describe('list', () => {
  test('uses AWS order (newest first) and stops at the limit, so the newest runs are returned', async () => {
    const runs = Array.from({ length: 30 }, (_, index) => ({
      DurableExecutionArn: `${RUN_ARN}-${index}`,
      StartTimestamp: new Date(Date.UTC(2026, 10, 30, 12, 0, 30 - index))
    }));
    const { executions, sent } = durableExecutions(({ input }) => {
      const from = input.Marker ? Number(input.Marker) : 0;
      const page = runs.slice(from, from + Math.min(Number(input.MaxItems), 10));
      const next = from + page.length;
      return { DurableExecutions: page, ...(next < runs.length && { NextMarker: String(next) }) };
    });
    const listedRuns = await executions.list({ functionName: FUNCTION, limit: 25 });
    expect(listedRuns.map(({ DurableExecutionArn }) => DurableExecutionArn)).toEqual(
      runs.slice(0, 25).map(({ DurableExecutionArn }) => DurableExecutionArn)
    );
    expect(sent.every(({ input }) => input.ReverseOrder === undefined)).toBe(true);
    // Without a limit every page is read.
    expect(await executions.list({ functionName: FUNCTION })).toHaveLength(30);
  });
});

describe('errors never carry run data', () => {
  const callbackId = 'Ab9hZXiH-synthetic-callback-token';
  const secret = 'synthetic-payload-value';
  /** AWS validation messages can quote the request; this client quotes all of it. */
  const echoing = durableExecutions(({ command, input }) => {
    if (command === 'ListDurableExecutionsByFunctionCommand') return listed();
    const decode = (value: unknown) => (value instanceof Uint8Array ? new TextDecoder().decode(value) : value);
    return awsError(
      command === 'SendDurableExecutionCallbackSuccessCommand' ? 'ResourceNotFoundException' : 'ValidationException',
      `Invalid request: ${JSON.stringify({ ...input, Payload: decode(input.Payload), Result: decode(input.Result) })}`
    );
  }).executions;
  const everything = (error: unknown) =>
    JSON.stringify(error, Object.getOwnPropertyNames(error)) +
    String((error as Error).cause) +
    JSON.stringify((error as Error).cause, Object.getOwnPropertyNames((error as Error).cause ?? {}));

  test.each([
    [
      'approve',
      () => echoing.approveCallback({ callbackId, step: 'step "approval" of run r-1', result: `"${secret}"` })
    ],
    ['reject', () => echoing.rejectCallback({ callbackId, step: 'step "approval" of run r-1', message: secret })],
    [
      'start',
      () =>
        echoing.start({
          qualifiedFunctionArn: ALIAS,
          functionName: FUNCTION,
          runName: 'r-1',
          payload: `{"s":"${secret}"}`
        })
    ],
    ['resume', () => echoing.resume({ runArn: RUN_ARN, reason: secret })]
  ])('%s', async (_, action) => {
    const error = await action().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CliError);
    expect(everything(error)).not.toContain(callbackId);
    expect(everything(error)).not.toContain(secret);
  });

  test('keeps the messages that name only ARNs and principals', () => {
    const denied = Object.assign(new Error('User arn:aws:iam::1:role/x is not authorized'), {
      name: 'AccessDeniedException'
    });
    expect(withoutRequestData(denied).message).toBe('User arn:aws:iam::1:role/x is not authorized');
    expect(withoutRequestData(Object.assign(new Error(secret), { name: 'ValidationException' })).message).not.toContain(
      secret
    );
  });
});
