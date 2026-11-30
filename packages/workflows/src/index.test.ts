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
const notFound = () => {
  throw Object.assign(new Error('not found'), { name: 'ResourceNotFoundException' });
};
/** Answers the invoke with an ARN and the read-back with a stored run (or 404). */
const startClient = ({ stored, listed }: { stored?: unknown; listed?: () => unknown }) =>
  fakeClient(({ command, input }) => {
    if (command === 'InvokeCommand') return { StatusCode: 202, DurableExecutionArn: RUN_ARN };
    if (command === 'ListDurableExecutionsByFunctionCommand') return listed!();
    if (command === 'GetDurableExecutionCommand') {
      if (input.DurableExecutionArn === RUN_ARN && stored === undefined) return notFound();
      return { DurableExecutionArn: input.DurableExecutionArn, InputPayload: JSON.stringify(stored) };
    }
    throw new Error(`unexpected ${command}`);
  });

describe('start', () => {
  test('invokes the alias asynchronously with the run id and payload, then reads the run back', async () => {
    process.env.STP_ONBOARDING_ARN = ALIAS_ARN;
    const { client, sent } = startClient({ stored: { userId: 'u_1' } });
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
    const { client, sent } = startClient({ stored: null });
    const id = await start(ALIAS_ARN, null, { client });
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent[0]!.input).toMatchObject({ FunctionName: ALIAS_ARN, DurableExecutionName: id });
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

  test('the same id with another payload throws, although AWS accepted the invoke', async () => {
    process.env.STP_ONBOARDING_ARN = ALIAS_ARN;
    const { client } = startClient({ stored: { userId: 'u_1' } });
    await expect(start('onboarding', { userId: 'u_2' }, { client, id: 'onboarding-u_1' })).rejects.toThrow(
      'A run of "onboarding" with id "onboarding-u_1" already exists with a different payload.'
    );
  });

  test('a run of the id on older code is found by listing, and compared', async () => {
    process.env.STP_ONBOARDING_ARN = ALIAS_ARN;
    const olderArn = RUN_ARN.replace(':3/', ':2/');
    const listed = () => ({ DurableExecutions: [{ DurableExecutionArn: olderArn }] });
    const same = startClient({ stored: undefined, listed });
    // The older run's read-back answers with the payload stored under `stored`, which is undefined → "null".
    await expect(start('onboarding', null, { client: same.client, id: 'onboarding-u_1' })).resolves.toBe(
      'onboarding-u_1'
    );
    expect(same.sent.map(({ command }) => command)).toEqual([
      'InvokeCommand',
      'GetDurableExecutionCommand',
      'ListDurableExecutionsByFunctionCommand',
      'GetDurableExecutionCommand'
    ]);
    expect(same.sent[2]!.input).toEqual({
      FunctionName: 'arn:aws:lambda:eu-west-1:123456789012:function:shop-prod-onboarding',
      DurableExecutionName: 'onboarding-u_1',
      MaxItems: 1
    });
    const different = startClient({ stored: undefined, listed });
    await expect(
      start('onboarding', { userId: 'u_2' }, { client: different.client, id: 'onboarding-u_1' })
    ).rejects.toThrow('already exists with a different payload');
  });

  test('without the list permission it fails closed', async () => {
    process.env.STP_ONBOARDING_ARN = ALIAS_ARN;
    const { client } = startClient({
      stored: undefined,
      listed: () => {
        throw Object.assign(new Error('denied'), { name: 'AccessDeniedException' });
      }
    });
    await expect(start('onboarding', {}, { client, id: 'onboarding-u_1' })).rejects.toThrow(
      'its payload cannot be compared without lambda:ListDurableExecutionsByFunction. Nothing new started.'
    );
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

  test('returns undefined for an unknown id', async () => {
    const { client } = fakeClient(() => ({ DurableExecutions: [] }));
    expect(await getRun(ALIAS_ARN, 'nope', { client })).toBeUndefined();
  });
});
