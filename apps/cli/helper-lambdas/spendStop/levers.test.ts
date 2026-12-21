import { describe, expect, test } from 'bun:test';
import type { SpendStopBefore } from './contract';
import {
  applyStop,
  type ChangeGuard,
  createExpirySchedule,
  directMutate,
  LeverCallRefusedError,
  type LeverClients,
  LeverOutcomeUnknownError,
  LeverRefusedError,
  otherWaysIn,
  restoreStop,
  retentionHeadroomHours,
  stopStatus
} from './levers';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const NOW = Date.parse('2026-12-01T12:00:00Z');
const HOUR = 3_600_000;
/** An event that started ten minutes before `NOW`. */
const RECENT = NOW - 10 * 60_000;

type Handler = (input: Record<string, unknown>) => unknown;

/** A fake AWS that answers each command with its handler and records the calls, with whether `mutate` sent it. */
const fake = (handlers: Record<string, Handler>) => {
  const calls: { name: string; input: Record<string, unknown>; throughMutate: boolean; signal: unknown }[] = [];
  const mutations: string[] = [];
  let inMutate = false;
  const signal = new AbortController().signal;
  const sender = {
    // The parameters an AWS SDK client's `send` takes: a command, and options with the abort signal.
    send: async (command: { constructor: { name: string }; input: object }, options?: unknown) => {
      const name = command.constructor.name.replace(/Command$/, '');
      const input = isRecord(command.input) ? command.input : {};
      calls.push({ name, input, throughMutate: inMutate, signal: isRecord(options) ? options.abortSignal : undefined });
      const handler = handlers[name];
      if (!handler) return {};
      return handler(input);
    }
  };
  const clients: LeverClients = {
    lambda: sender,
    sqs: sender,
    cloudWatch: sender,
    scheduler: sender
  };
  // `writer.mutate` as the CLI's `directMutate` implements it, recording each description.
  const guard: ChangeGuard = {
    signal: () => signal,
    mutate: async (description, call) => {
      mutations.push(description);
      inMutate = true;
      try {
        return await directMutate(signal)(description, call);
      } finally {
        inMutate = false;
      }
    }
  };
  const changes = () => calls.filter(({ name }) => !/^(Get|Describe|List)/.test(name));
  return { calls, changes, clients, guard, signal, mutations };
};

const notFound = () => {
  throw Object.assign(new Error('missing'), { name: 'ResourceNotFoundException', $metadata: { httpStatusCode: 404 } });
};
/** AWS's answer to the only attempt: not applied. */
const refusal = (name: string) =>
  Object.assign(new Error(name), { name, $metadata: { httpStatusCode: 400, attempts: 1 } });

describe('every call that changes a resource', () => {
  test('goes through mutate, one request each, with its signal and a description in plain words', async () => {
    const { changes, clients, guard, signal, mutations } = fake({
      GetEventSourceMapping: () => ({ State: 'Disabled' }),
      GetFunctionConcurrency: () => ({ ReservedConcurrentExecutions: 0 })
    });
    await applyStop(
      { lever: 'disable-trigger', mappings: [{ uuid: 'a', logicalId: 'A', state: 'Enabled', restored: false }] },
      clients,
      guard
    );
    await restoreStop(
      { lever: 'zero-concurrency', functionName: 'worker', reservedConcurrency: 5, restored: false },
      clients,
      guard
    );
    expect(changes().map(({ name }) => name)).toEqual(['UpdateEventSourceMapping', 'PutFunctionConcurrency']);
    expect(changes().every(({ throughMutate, signal: given }) => throughMutate && given === signal)).toBe(true);
    expect(mutations).toEqual(['disable the queue trigger a', 'restore the reserved concurrency of worker']);
  });

  test('a refusal carries AWS’s code; an unknown outcome stops before anything else is sent', async () => {
    const refused = fake({
      UpdateEventSourceMapping: () => {
        throw refusal('AccessDeniedException');
      }
    });
    const before: SpendStopBefore = {
      lever: 'disable-trigger',
      mappings: [
        { uuid: 'a', logicalId: 'A', state: 'Enabled', restored: false },
        { uuid: 'b', logicalId: 'B', state: 'Enabled', restored: false }
      ]
    };
    const refusedError = await applyStop(before, refused.clients, refused.guard).catch((error: unknown) => error);
    expect(refusedError).toBeInstanceOf(LeverCallRefusedError);
    expect((refusedError as Error).name).toBe('AccessDeniedException');
    // A timeout without an answer: AWS may still apply it. The second mapping is never sent.
    const unknown = fake({
      UpdateEventSourceMapping: () => {
        throw Object.assign(new Error('socket hang up'), { name: 'TimeoutError' });
      }
    });
    const unknownError = await applyStop(before, unknown.clients, unknown.guard).catch((error: unknown) => error);
    expect(unknownError).toBeInstanceOf(LeverOutcomeUnknownError);
    expect(unknown.changes().map(({ input }) => input.UUID)).toEqual(['a']);
    // A refusal after a retry is unknown too: the first attempt may still land.
    const retried = fake({
      UpdateEventSourceMapping: () => {
        throw Object.assign(new Error('throttled'), {
          name: 'ThrottlingException',
          $metadata: { httpStatusCode: 400, attempts: 2 }
        });
      }
    });
    expect(await applyStop(before, retried.clients, retried.guard).catch((error: unknown) => error)).toBeInstanceOf(
      LeverOutcomeUnknownError
    );
  });
});

describe('a queue trigger’s stop (P0-4, P0-7)', () => {
  const queue = (retentionSeconds: number, ageSeconds: number | null, ageAt = NOW - 60_000, waiting = 40) =>
    fake({
      GetQueueAttributes: () => ({
        Attributes: { MessageRetentionPeriod: String(retentionSeconds), ApproximateNumberOfMessages: String(waiting) }
      }),
      GetMetricData: () => ({
        MetricDataResults: [
          ageSeconds === null ? { Values: [], Timestamps: [] } : { Values: [ageSeconds], Timestamps: [new Date(ageAt)] }
        ]
      })
    });

  test('lasts until well before the oldest message would expire, and at most 24 hours', async () => {
    // Four days of retention, oldest message one hour old: capped at 24 hours.
    expect(
      (
        await retentionHeadroomHours({
          queueUrl: 'https://sqs/1/q',
          clients: queue(4 * 24 * 3600, 3600).clients,
          now: NOW,
          eventSince: RECENT
        })
      ).hours
    ).toBe(24);
    // Ten hours of retention, one hour waited, a quarter of the retention as margin: 6.5 hours.
    expect(
      (
        await retentionHeadroomHours({
          queueUrl: 'https://sqs/1/q',
          clients: queue(10 * 3600, 3600).clients,
          now: NOW,
          eventSince: RECENT
        })
      ).hours
    ).toBe(6.5);
    // An empty queue: messages that arrive during the stop are younger than the stop.
    expect(
      (
        await retentionHeadroomHours({
          queueUrl: 'https://sqs/1/q',
          clients: queue(4 * 3600, null, NOW, 0).clients,
          now: NOW,
          eventSince: RECENT
        })
      ).hours
    ).toBe(2);
  });

  // The final review's P0-1: retried messages are left out of the metric, which then shows only the newest arrivals.
  test('does not take the metric alone for the oldest message: a 12-hour queue paused at noon ends before 20:00', async () => {
    const at = (time: string) => Date.parse(`2026-12-01T${time}:00Z`);
    const { clients } = fake({
      GetQueueAttributes: () => ({
        Attributes: { MessageRetentionPeriod: String(12 * 3600), ApproximateNumberOfMessages: '600' }
      }),
      GetMetricData: () => ({
        // A minute before the event the oldest message was a minute old; at noon the metric shows 18 minutes.
        MetricDataResults: [{ Values: [60, 18 * 60], Timestamps: [new Date(at('07:59')), new Date(at('11:59'))] }]
      })
    });
    const { hours, oldestAgeSeconds } = await retentionHeadroomHours({
      queueUrl: 'https://sqs/1/jobs',
      clients,
      now: at('12:00'),
      eventSince: at('08:00')
    });
    // The first message of the event was sent at 08:00 and expires at 20:00.
    expect(oldestAgeSeconds).toBe(4 * 3600 + 60);
    expect(at('12:00') + hours * HOUR).toBeLessThan(at('20:00'));
  });

  test('a queue that is another queue’s dead-letter queue is not paused', async () => {
    const { clients } = fake({
      GetQueueAttributes: () => ({ Attributes: { MessageRetentionPeriod: String(4 * 24 * 3600) } }),
      ListDeadLetterSourceQueues: () => ({ queueUrls: ['https://sqs/1/orders'] })
    });
    const refused = await retentionHeadroomHours({
      queueUrl: 'https://sqs/1/dlq',
      clients,
      now: NOW,
      eventSince: RECENT
    }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(LeverRefusedError);
    expect((refused as Error).message).toContain('dead-letter queue of another queue');
  });

  test('needs a fresh age of the oldest message when messages wait', async () => {
    for (const clients of [queue(10 * 3600, null).clients, queue(10 * 3600, 60, NOW - 10 * 60_000).clients]) {
      await expect(
        retentionHeadroomHours({ queueUrl: 'https://sqs/1/q', clients, now: NOW, eventSince: RECENT })
      ).rejects.toBeInstanceOf(LeverRefusedError);
    }
  });

  test('a mapping that is still changing its state is tried again, item by item', async () => {
    const states: Record<string, string> = { a: 'Disabled', b: 'Disabling' };
    const { clients, changes, guard } = fake({
      GetEventSourceMapping: ({ UUID }) => ({ State: typeof UUID === 'string' ? states[UUID] : undefined }),
      UpdateEventSourceMapping: ({ UUID, Enabled }) => {
        if (typeof UUID === 'string') states[UUID] = Enabled ? 'Enabled' : 'Disabled';
        return {};
      }
    });
    const before: SpendStopBefore = {
      lever: 'disable-trigger',
      mappings: [
        { uuid: 'a', logicalId: 'A', state: 'Enabled', restored: false },
        { uuid: 'b', logicalId: 'B', state: 'Enabled', restored: false }
      ]
    };
    const first = await restoreStop(before, clients, guard).catch((error: { before: SpendStopBefore }) => error.before);
    expect(first).toMatchObject({
      mappings: [
        { uuid: 'a', restored: true },
        { uuid: 'b', restored: false }
      ]
    });
    expect(await stopStatus(first as SpendStopBefore, clients)).toEqual(['changed', 'in-effect']);
    states.b = 'Disabled';
    const second = await restoreStop(first as SpendStopBefore, clients, guard);
    expect(second.done).toBe(true);
    expect(changes().map(({ input }) => input.UUID)).toEqual(['a', 'b']);
  });

  test('a schedule left behind by an earlier stop of the same resource is replaced', async () => {
    let existing = true;
    const { clients, calls, guard } = fake({
      CreateSchedule: () => {
        if (existing) throw refusal('ConflictException');
        return {};
      },
      DeleteSchedule: () => {
        existing = false;
        return {};
      }
    });
    await createExpirySchedule({
      clients,
      groupName: 'shop-staging-spend',
      name: 'spend-worker',
      at: NOW + HOUR,
      mappingUuid: 'uuid-worker',
      roleArn: 'arn:aws:iam::1:role/r',
      guard
    });
    expect(calls.map(({ name }) => name)).toEqual(['CreateSchedule', 'DeleteSchedule', 'CreateSchedule']);
    expect(calls[2]!.input).toMatchObject({
      ScheduleExpression: 'at(2026-12-01T13:00:00)',
      ActionAfterCompletion: 'DELETE'
    });
  });
});

describe('a reserved concurrency that cannot be set back (final review)', () => {
  test('is removed instead, so the function is unreserved rather than at 0, and the record says so', async () => {
    let concurrency: number | undefined = 0;
    const { clients, guard, changes } = fake({
      GetFunctionConcurrency: () => ({ ReservedConcurrentExecutions: concurrency }),
      PutFunctionConcurrency: () => {
        throw refusal('InvalidParameterValueException');
      },
      DeleteFunctionConcurrency: () => {
        concurrency = undefined;
        return {};
      }
    });
    const { before, done } = await restoreStop(
      { lever: 'zero-concurrency', functionName: 'shop-api', reservedConcurrency: 900, restored: false },
      clients,
      guard
    );
    expect(done).toBe(true);
    expect(concurrency).toBeUndefined();
    expect(changes().map(({ name }) => name)).toEqual(['PutFunctionConcurrency', 'DeleteFunctionConcurrency']);
    expect(before).toMatchObject({
      restored: true,
      fallback: expect.stringContaining('the function is unreserved now')
    });
  });
});

describe('what else invokes a function (P0-3)', () => {
  test('another trigger or any resource-policy statement, on the function or its alias, counts', async () => {
    const quiet = fake({
      ListEventSourceMappings: () => ({ EventSourceMappings: [{ UUID: 'uuid-worker' }] }),
      GetPolicy: notFound
    });
    expect(
      await otherWaysIn({ functionName: 'shop-worker', mappingUuids: ['uuid-worker'], clients: quiet.clients })
    ).toEqual([]);
    const busy = fake({
      ListEventSourceMappings: ({ FunctionName }) => ({
        EventSourceMappings:
          typeof FunctionName === 'string' && FunctionName.endsWith(':stp-live')
            ? [{ UUID: 'uuid-2', EventSourceArn: 'arn:aws:kinesis:s' }]
            : [{ UUID: 'uuid-worker' }]
      }),
      GetPolicy: ({ Qualifier }) =>
        Qualifier
          ? {
              Policy: JSON.stringify({ Statement: [{ Principal: { Service: 'elasticloadbalancing.amazonaws.com' } }] })
            }
          : notFound()
    });
    expect(
      await otherWaysIn({ functionName: 'shop-worker', mappingUuids: ['uuid-worker'], clients: busy.clients })
    ).toEqual(['another trigger (arn:aws:kinesis:s)', 'a permission for elasticloadbalancing.amazonaws.com']);
  });
});
