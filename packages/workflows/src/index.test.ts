import { afterEach, describe, expect, test } from 'bun:test';
import type { LambdaClient } from '@aws-sdk/client-lambda';
import { injectedParameterEnvVarName } from '@stacktape/naming/injected-parameter-names';
import { approve, getRun, reject, start, workflowEnvVarName } from './index.js';

type Sent = { command: string; input: Record<string, unknown> };

/** A Lambda client that records commands and answers from a script; the AWS boundary is the only substitute. */
const fakeClient = (answer: (sent: Sent) => unknown = () => ({})) => {
  const sent: Sent[] = [];
  const client = {
    send: async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
      const entry = { command: command.constructor.name, input: command.input };
      sent.push(entry);
      return answer(entry);
    }
  } as unknown as LambdaClient;
  return { client, sent };
};

const decode = (value: unknown) => new TextDecoder().decode(value as Uint8Array);
const ALIAS_ARN = 'arn:aws:lambda:eu-west-1:123456789012:function:shop-prod-onboarding:stp-live';

afterEach(() => {
  delete process.env.STP_ONBOARDING_ARN;
});

describe('workflow environment variable', () => {
  test('matches the name connectTo injects', () => {
    for (const name of ['onboarding', 'myWorkflow', 'sendEmails2', 'XMLImport', 'order_fulfilment', 'a.b']) {
      expect(workflowEnvVarName(name)).toBe(injectedParameterEnvVarName(name, 'arn'));
    }
  });
});

const RUN_ARN = `${ALIAS_ARN.replace(':stp-live', ':3')}/durable-execution/onboarding-u_1/abc`;
const OLDER_RUN_ARN = RUN_ARN.replace(':3/', ':2/');
const FUNCTION_ARN = 'arn:aws:lambda:eu-west-1:123456789012:function:shop-prod-onboarding';
const awsError = (name: string) => () => {
  throw Object.assign(new Error(name), { name });
};
const notFound = awsError('ResourceNotFoundException');
type Answer = (input: Record<string, unknown>) => unknown;
/** Answers the invoke with RUN_ARN; GET and list answer from the given scripts. */
const startClient = ({ get, list }: { get: Answer; list?: Answer }) =>
  fakeClient(({ command, input }) => {
    if (command === 'InvokeCommand') return { StatusCode: 202, DurableExecutionArn: RUN_ARN };
    if (command === 'ListDurableExecutionsByFunctionCommand') return list!(input);
    if (command === 'GetDurableExecutionCommand') return get(input);
    throw new Error(`unexpected ${command}`);
  });
const storedRun = (payload: string) => (input: Record<string, unknown>) => ({
  DurableExecutionArn: input.DurableExecutionArn,
  InputPayload: payload
});
/** The run lives on an older version: the returned ARN 404s and the listed older run answers. */
const olderRun =
  (payload: string): Answer =>
  (input) =>
    input.DurableExecutionArn === OLDER_RUN_ARN ? storedRun(payload)(input) : notFound();
const listedOlder = () => ({ DurableExecutions: [{ DurableExecutionArn: OLDER_RUN_ARN }] });

describe('start', () => {
  test('invokes the alias asynchronously with the run id and payload, then reads the run back', async () => {
    process.env.STP_ONBOARDING_ARN = ALIAS_ARN;
    const { client, sent } = startClient({ get: storedRun('{"userId":"u_1"}') });
    const id = await start('onboarding', { userId: 'u_1' }, { id: 'onboarding-u_1', client });
    expect(id).toBe('onboarding-u_1');
    expect(sent.map(({ command }) => command)).toEqual(['InvokeCommand', 'GetDurableExecutionCommand']);
    const { input } = sent[0]!;
    expect(input).toMatchObject({
      FunctionName: ALIAS_ARN,
      InvocationType: 'Event',
      DurableExecutionName: 'onboarding-u_1'
    });
    expect(JSON.parse(decode(input.Payload))).toEqual({ userId: 'u_1' });
    expect(sent[1]!.input).toEqual({ DurableExecutionArn: RUN_ARN, IncludeExecutionData: true });
  });

  test('generates an id and accepts an ARN instead of a name', async () => {
    const { client, sent } = startClient({ get: storedRun('null') });
    const id = await start(ALIAS_ARN, null, { client });
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent[0]!.input).toMatchObject({ FunctionName: ALIAS_ARN, DurableExecutionName: id });
    // A version number is immutable too.
    const versioned = startClient({ get: storedRun('null') });
    await start(ALIAS_ARN.replace(':stp-live', ':7'), null, { client: versioned.client });
    expect(versioned.sent[0]!.input.FunctionName).toBe(ALIAS_ARN.replace(':stp-live', ':7'));
  });

  test('explains a missing connection and an invalid id before calling AWS', async () => {
    const { client, sent } = fakeClient();
    await expect(start('onboarding', {}, { client })).rejects.toThrow(
      'Workflow "onboarding" is not connected to this code: STP_ONBOARDING_ARN is not set.'
    );
    process.env.STP_ONBOARDING_ARN = ALIAS_ARN;
    await expect(start('onboarding', {}, { client, id: 'has space' })).rejects.toThrow(
      'Run id "has space" is not valid.'
    );
    expect(sent).toEqual([]);
  });

  test.each([
    ['$LATEST', `${FUNCTION_ARN}:$LATEST`, 'a run started on $LATEST would continue on newly deployed code'],
    ['another alias', `${FUNCTION_ARN}:live`, 'a run started on another alias would continue'],
    ['an unqualified ARN', FUNCTION_ARN, "is not the ARN of a workflow's stp-live alias"],
    ['a malformed ARN', 'arn:nonsense', "is not the ARN of a workflow's stp-live alias"]
  ])('refuses %s from the variable and as a direct ARN, before calling AWS', async (_, arn, message) => {
    const { client, sent } = fakeClient();
    process.env.STP_ONBOARDING_ARN = arn;
    await expect(start('onboarding', {}, { client })).rejects.toThrow(message);
    await expect(start('onboarding', {}, { client })).rejects.toThrow('STP_ONBOARDING_ARN');
    await expect(start(arn, {}, { client })).rejects.toThrow(message);
    await expect(getRun(arn, 'any', { client })).rejects.toThrow(message);
    expect(sent).toEqual([]);
  });

  test('the same id with another payload throws as soon as the read-back shows it', async () => {
    process.env.STP_ONBOARDING_ARN = ALIAS_ARN;
    const { client, sent } = startClient({ get: storedRun('{"userId":"u_1"}') });
    await expect(start('onboarding', { userId: 'u_2' }, { client, id: 'onboarding-u_1' })).rejects.toThrow(
      'A run of "onboarding" with id "onboarding-u_1" already exists with a different payload.'
    );
    expect(sent.map(({ command }) => command)).toEqual(['InvokeCommand', 'GetDurableExecutionCommand']);
  });

  test('payloads compare as JSON without losing number digits', async () => {
    process.env.STP_ONBOARDING_ARN = ALIAS_ARN;
    const reordered = startClient({ get: storedRun('{ "b": 2, "a": 1 }') });
    await expect(start('onboarding', { a: 1, b: 2 }, { client: reordered.client, id: 'x' })).resolves.toBe('x');
    const precise = startClient({ get: storedRun('{"id":9007199254740993}') });
    await expect(start('onboarding', { id: 9007199254740992 }, { client: precise.client, id: 'x' })).rejects.toThrow(
      'different payload'
    );
  });

  test('a run of the id on older code is found by listing, and compared', async () => {
    process.env.STP_ONBOARDING_ARN = ALIAS_ARN;
    const same = startClient({ get: olderRun('null'), list: listedOlder });
    await expect(start('onboarding', null, { client: same.client, id: 'onboarding-u_1' })).resolves.toBe(
      'onboarding-u_1'
    );
    expect(same.sent.map(({ command }) => command)).toEqual([
      'InvokeCommand',
      'GetDurableExecutionCommand',
      'GetDurableExecutionCommand',
      'ListDurableExecutionsByFunctionCommand',
      'GetDurableExecutionCommand'
    ]);
    expect(same.sent[3]!.input).toEqual({
      FunctionName: FUNCTION_ARN,
      DurableExecutionName: 'onboarding-u_1',
      MaxItems: 1
    });
    const different = startClient({ get: olderRun('null'), list: listedOlder });
    await expect(
      start('onboarding', { userId: 'u_2' }, { client: different.client, id: 'onboarding-u_1' })
    ).rejects.toThrow('already exists with a different payload');
  });

  test('without the list permission it fails closed and names that permission', async () => {
    process.env.STP_ONBOARDING_ARN = ALIAS_ARN;
    const { client } = startClient({ get: notFound, list: awsError('AccessDeniedException') });
    await expect(start('onboarding', {}, { client, id: 'onboarding-u_1' })).rejects.toThrow(
      `its payload could not be compared. Nothing new started. Listing runs needs lambda:ListDurableExecutionsByFunction on ${FUNCTION_ARN}.`
    );
  });

  test('a denied read of the older run names the read permission, not the list permission', async () => {
    process.env.STP_ONBOARDING_ARN = ALIAS_ARN;
    const get: Answer = (input) =>
      input.DurableExecutionArn === OLDER_RUN_ARN ? awsError('AccessDeniedException')() : notFound();
    const { client } = startClient({ get, list: listedOlder });
    const error = await start('onboarding', {}, { client, id: 'onboarding-u_1' }).catch((caught: Error) => caught);
    expect(String(error)).toContain(`needs lambda:GetDurableExecution on ${FUNCTION_ARN}:*`);
    expect(String(error)).not.toContain('ListDurableExecutionsByFunction');
  });

  test('a listed run that is gone when read is unverified, even for a null payload', async () => {
    process.env.STP_ONBOARDING_ARN = ALIAS_ARN;
    const { client } = startClient({ get: notFound, list: listedOlder });
    await expect(start('onboarding', null, { client, id: 'onboarding-u_1' })).rejects.toThrow(
      'its payload could not be compared. Nothing new started. The run disappeared while it was read'
    );
  });

  test('a run that cannot be found after the read-back attempts is reported, not assumed', async () => {
    process.env.STP_ONBOARDING_ARN = ALIAS_ARN;
    const { client, sent } = startClient({ get: notFound, list: () => ({ DurableExecutions: [] }) });
    await expect(start('onboarding', {}, { client, id: 'onboarding-u_1' })).rejects.toThrow(
      'AWS accepted the start of run "onboarding-u_1" of "onboarding", but the run cannot be found. Nothing was verified'
    );
    expect(sent.filter(({ command }) => command === 'ListDurableExecutionsByFunctionCommand')).toHaveLength(4);
  });
});

describe('callbacks', () => {
  test('approve sends the result as JSON', async () => {
    const { client, sent } = fakeClient();
    await approve('cb-1', { approvedBy: 'ana' }, { client });
    await approve('cb-2', undefined, { client });
    expect(sent.map(({ command }) => command)).toEqual([
      'SendDurableExecutionCallbackSuccessCommand',
      'SendDurableExecutionCallbackSuccessCommand'
    ]);
    expect(JSON.parse(decode(sent[0]!.input.Result))).toEqual({ approvedBy: 'ana' });
    expect(sent[1]!.input).toEqual({ CallbackId: 'cb-2' });
  });

  test('reject sends an error', async () => {
    const { client, sent } = fakeClient();
    await reject('cb-1', 'Budget too high', { client });
    await reject('cb-2', new TypeError('bad input'), { client });
    await reject('cb-3', undefined, { client });
    expect(sent.map(({ input }) => input)).toEqual([
      { CallbackId: 'cb-1', Error: { ErrorType: 'Rejected', ErrorMessage: 'Budget too high' } },
      { CallbackId: 'cb-2', Error: { ErrorType: 'TypeError', ErrorMessage: 'bad input' } },
      { CallbackId: 'cb-3', Error: { ErrorType: 'Rejected' } }
    ]);
  });
});

describe('getRun', () => {
  test('finds a run by id on the unqualified function', async () => {
    process.env.STP_ONBOARDING_ARN = ALIAS_ARN;
    const runArn = RUN_ARN;
    const { client, sent } = fakeClient(({ command }) =>
      command === 'ListDurableExecutionsByFunctionCommand'
        ? { DurableExecutions: [{ DurableExecutionArn: runArn }] }
        : {
            DurableExecutionName: 'onboarding-u_1',
            Status: 'SUCCEEDED',
            StartTimestamp: new Date('2026-11-30T10:00:00Z'),
            EndTimestamp: new Date('2026-11-30T10:00:02Z'),
            InputPayload: '{"userId":"u_1"}',
            Result: '{"welcomed":true}'
          }
    );
    const run = await getRun<{ welcomed: boolean }>('onboarding', 'onboarding-u_1', { client });
    expect(sent[0]!.input).toEqual({
      FunctionName: 'arn:aws:lambda:eu-west-1:123456789012:function:shop-prod-onboarding',
      DurableExecutionName: 'onboarding-u_1',
      MaxItems: 1
    });
    expect(run).toEqual({
      id: 'onboarding-u_1',
      arn: runArn,
      status: 'SUCCEEDED',
      startedAt: new Date('2026-11-30T10:00:00Z'),
      endedAt: new Date('2026-11-30T10:00:02Z'),
      input: { userId: 'u_1' },
      output: { welcomed: true }
    });
  });

  test('keeps paused statuses and marks a status this version does not know', async () => {
    const answer = (Status: string) =>
      fakeClient(({ command }) =>
        command === 'ListDurableExecutionsByFunctionCommand'
          ? { DurableExecutions: [{ DurableExecutionArn: RUN_ARN }] }
          : { Status, StartTimestamp: new Date('2026-11-30T10:00:00Z') }
      ).client;
    const statuses = ['PAUSING', 'PAUSED', 'DELETING'] as const;
    const runs = await Promise.all(statuses.map((status) => getRun(ALIAS_ARN, 'x', { client: answer(status) })));
    expect(runs.map((run) => run?.status)).toEqual([...statuses]);
    const future = await getRun(ALIAS_ARN, 'x', { client: answer('ARCHIVED') });
    expect(future).toMatchObject({ status: 'UNKNOWN', awsStatus: 'ARCHIVED' });
  });

  test('a run deleted between the list and the read is undefined', async () => {
    const { client } = fakeClient(({ command }) =>
      command === 'ListDurableExecutionsByFunctionCommand'
        ? { DurableExecutions: [{ DurableExecutionArn: RUN_ARN }] }
        : notFound()
    );
    expect(await getRun(ALIAS_ARN, 'x', { client })).toBeUndefined();
  });

  test('returns undefined for an unknown id', async () => {
    const { client } = fakeClient(() => ({ DurableExecutions: [] }));
    expect(await getRun(ALIAS_ARN, 'nope', { client })).toBeUndefined();
  });
});
