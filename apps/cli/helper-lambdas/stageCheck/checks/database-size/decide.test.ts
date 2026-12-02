import { describe, expect, test } from 'bun:test';
import { type AutoResizeDatabase, DEFAULT_TIMING, type ResizeProposal } from '../../../databaseResize/contract';
import { sizeLadder } from '../../../databaseResize/sizes';
import {
  defaultMaxConnections,
  evaluateSize,
  hourOfWeek,
  planProblem,
  quietestStart,
  type Sample,
  scheduleMove,
  watchVerdict
} from './decide';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const GIB = 1024 ** 3;
const NOW = Date.parse('2026-12-01T12:00:00Z');

const DATABASE: AutoResizeDatabase = {
  resourceName: 'main',
  kind: 'rds',
  engineType: 'postgres',
  databaseId: 'shop-prod-main',
  instanceIds: ['shop-prod-main'],
  smallest: 'db.t4g.micro',
  largest: 'db.t4g.large',
  approval: 'production',
  ladder: [
    { instanceClass: 'db.t4g.micro', vcpu: 2, memoryGib: 1, usdPerHour: 0.017 },
    { instanceClass: 'db.t4g.small', vcpu: 2, memoryGib: 2, usdPerHour: 0.035 },
    { instanceClass: 'db.t4g.medium', vcpu: 2, memoryGib: 4, usdPerHour: 0.069 },
    { instanceClass: 'db.t4g.large', vcpu: 2, memoryGib: 8, usdPerHour: 0.138 }
  ]
};

/** Hourly samples of the last `days`, each from `sample(hourIndex)`. */
const hours = (days: number, sample: (index: number) => Partial<Sample> = () => ({})): Sample[] =>
  Array.from({ length: days * 24 }, (_, index) => ({
    at: NOW - (days * 24 - index) * HOUR,
    cpuPercent: 12,
    freeableBytes: 3 * GIB,
    connections: 8,
    ...sample(index)
  }));

const evaluate = (samples: Sample[], currentClass = 'db.t4g.medium', since = NOW - 14 * DAY) =>
  evaluateSize({ database: DATABASE, currentClass, samples, since, now: NOW, timing: DEFAULT_TIMING });

describe('the daily look at a database’s size', () => {
  test('proposes the next smaller size when it would keep CPU, memory and connections within their limits', () => {
    const result = evaluate(hours(14));
    expect(result).toMatchObject({ kind: 'propose', direction: 'down', toClass: 'db.t4g.small' });
    expect(result.kind === 'propose' && result.reason).toContain('peaked at 12% CPU');
  });

  test('keeps the size when the smaller one would not leave a quarter of its memory free', () => {
    // 4 GB, 2.4 GB used at the lowest point: on 2 GB that is more than all of it.
    expect(evaluate(hours(14, () => ({ freeableBytes: 1.6 * GIB })))).toMatchObject({
      kind: 'none',
      outcome: 'no-change'
    });
  });

  test('keeps the size when connections would pass half the smaller size’s default limit', () => {
    // db.t4g.small: about 225 connections by default.
    expect(defaultMaxConnections('postgres', 2)).toBe(225);
    expect(evaluate(hours(14, (index) => (index === 100 ? { connections: 120 } : {})))).toMatchObject({ kind: 'none' });
  });

  test('a peak once in two weeks decides: one busy hour keeps the size', () => {
    expect(evaluate(hours(14, (index) => (index === 200 ? { cpuPercent: 70 } : {})))).toMatchObject({
      kind: 'none',
      outcome: 'no-change'
    });
  });

  test('proposes the next larger size when CPU was high in three periods of the last 3 days', () => {
    const result = evaluate(
      hours(14, (index) => (index >= 14 * 24 - 5 && index < 14 * 24 - 2 ? { cpuPercent: 92 } : {}))
    );
    expect(result).toMatchObject({ kind: 'propose', direction: 'up', toClass: 'db.t4g.large' });
  });

  test('proposes the next larger size when free memory fell under a tenth', () => {
    const result = evaluate(hours(14, (index) => (index === 14 * 24 - 3 ? { freeableBytes: 0.2 * GIB } : {})));
    expect(result).toMatchObject({ kind: 'propose', direction: 'up' });
  });

  test('at the largest size it says the database needs more, and proposes nothing', () => {
    const result = evaluate(
      hours(14, (index) => (index >= 14 * 24 - 4 ? { cpuPercent: 99 } : {})),
      'db.t4g.large'
    );
    expect(result).toMatchObject({ kind: 'none', outcome: 'cannot-move' });
  });

  test('at the smallest size it proposes nothing', () => {
    expect(
      evaluate(
        hours(14, () => ({ freeableBytes: 0.7 * GIB })),
        'db.t4g.micro'
      )
    ).toMatchObject({
      kind: 'none',
      outcome: 'no-change'
    });
  });

  test('hours without metrics never count as idle: a paused or stopped database gets no proposal', () => {
    // Asleep 12 hours of every day: half the periods have no data.
    const paused = hours(14).map((sample, index) =>
      index % 24 < 12 ? { ...sample, cpuPercent: null, freeableBytes: null, connections: null } : sample
    );
    expect(evaluate(paused)).toMatchObject({ kind: 'none', outcome: 'not-enough-data' });
    expect(evaluate(hours(14).filter((_, index) => index % 24 >= 12))).toMatchObject({ outcome: 'not-enough-data' });
  });

  test('a database younger than the look counts from its first metric', () => {
    // Created 9 days ago: no data for the first 5 days of the 14, then every hour.
    expect(evaluate(hours(9))).toMatchObject({ kind: 'propose', direction: 'down' });
    // Stopped every night after it was created: still not enough.
    const nightly = hours(9).map((sample, index) =>
      index % 24 < 6 ? { ...sample, cpuPercent: null, freeableBytes: null, connections: null } : sample
    );
    expect(evaluate(nightly)).toMatchObject({ outcome: 'not-enough-data' });
  });

  test('only the data after the last move counts, and a week of it is needed', () => {
    expect(evaluate(hours(14), 'db.t4g.medium', NOW - 3 * DAY)).toMatchObject({ outcome: 'not-enough-data' });
    expect(evaluate(hours(14), 'db.t4g.medium', NOW - 8 * DAY)).toMatchObject({ kind: 'propose', direction: 'down' });
  });

  test('a size outside the bounds is moved to the nearest bound; another family is never moved', () => {
    expect(evaluate(hours(14), 'db.t4g.xlarge')).toMatchObject({
      kind: 'propose',
      direction: 'down',
      toClass: 'db.t4g.large'
    });
    expect(evaluate([], 'db.r6g.large')).toMatchObject({ kind: 'none', outcome: 'cannot-move' });
  });

  test('a busy database above the bounds is not proposed down: it stays until it is quieter', () => {
    const busy = evaluate(
      hours(14, (index) => ({ cpuPercent: index >= 14 * 24 - 6 ? 95 : 12 })),
      'db.t4g.xlarge'
    );
    expect(busy).toMatchObject({ kind: 'none', outcome: 'cannot-move' });
    expect(busy.kind === 'none' && busy.note).toContain('above the largest size autoResize allows (db.t4g.large)');
  });

  test('without the sizes of the smaller class in the price list it never guesses', () => {
    const unknown = { ...DATABASE, ladder: DATABASE.ladder.map((step) => ({ ...step, memoryGib: null })) };
    expect(
      evaluateSize({
        database: unknown,
        currentClass: 'db.t4g.medium',
        samples: hours(14),
        since: NOW - 14 * DAY,
        now: NOW,
        timing: DEFAULT_TIMING
      })
    ).toMatchObject({ kind: 'none' });
  });
});

describe('the watch after a move down', () => {
  const fiveMinutes = (count: number, sample: (index: number) => Partial<Sample>) =>
    Array.from({ length: count }, (_, index) => ({
      at: NOW - (count - index) * 300_000,
      cpuPercent: 20,
      freeableBytes: 1.5 * GIB,
      connections: 10,
      ...sample(index)
    }));

  test('three periods in a row of high CPU are worse; two are not', () => {
    expect(
      watchVerdict({
        samples: fiveMinutes(12, (i) => (i >= 5 && i < 8 ? { cpuPercent: 90 } : {})),
        memoryGib: 2,
        engineType: 'postgres'
      })
    ).toContain('CPU');
    expect(
      watchVerdict({
        samples: fiveMinutes(12, (i) => (i === 5 || i === 7 ? { cpuPercent: 90 } : {})),
        memoryGib: 2,
        engineType: 'postgres'
      })
    ).toBeUndefined();
  });

  test('connections near the default limit are worse at once; missing data is not worse', () => {
    expect(
      watchVerdict({
        samples: fiveMinutes(6, (i) => (i === 3 ? { connections: 200 } : {})),
        memoryGib: 2,
        engineType: 'postgres'
      })
    ).toContain('connections');
    expect(
      watchVerdict({
        samples: fiveMinutes(6, () => ({ cpuPercent: null, freeableBytes: null, connections: null })),
        memoryGib: 2,
        engineType: 'postgres'
      })
    ).toBeUndefined();
  });
});

describe('when a move is due', () => {
  test('a move down is due at the quietest hour of the week seen, after the lead time', () => {
    // Quietest: Sundays at 03:00 UTC.
    const samples = hours(14, (index) => {
      const at = NOW - (14 * 24 - index) * HOUR;
      return { cpuPercent: new Date(at).getUTCDay() === 0 && new Date(at).getUTCHours() === 3 ? 1 : 30 };
    });
    const { dueAt, expiresAt } = scheduleMove({
      direction: 'down',
      samples,
      now: NOW,
      timing: DEFAULT_TIMING,
      approvalNeeded: true
    });
    expect(new Date(dueAt).getUTCDay()).toBe(0);
    expect(new Date(dueAt).getUTCHours()).toBe(3);
    expect(dueAt).toBeGreaterThanOrEqual(NOW + 12 * HOUR);
    expect(expiresAt - dueAt).toBe(2 * HOUR);
  });

  test('hours without data are never taken as quiet', () => {
    const samples = hours(14, () => ({ cpuPercent: 30 })).filter(
      (sample) => hourOfWeek(sample.at) !== hourOfWeek(NOW + 20 * HOUR)
    );
    const due = quietestStart({ samples, earliest: NOW, horizonMs: 7 * DAY, slotOf: hourOfWeek });
    expect(hourOfWeek(due)).not.toBe(hourOfWeek(NOW + 20 * HOUR));
  });

  test('a test timing replaces the quiet hour', () => {
    const { dueAt } = scheduleMove({
      direction: 'down',
      samples: [],
      now: NOW,
      timing: { ...DEFAULT_TIMING, dueInMinutes: 5 },
      approvalNeeded: true
    });
    expect(dueAt).toBe(NOW + 5 * 60_000);
  });
});

describe('whether a proposal still holds', () => {
  const proposal = (overrides: Partial<ResizeProposal> = {}): ResizeProposal =>
    ({
      proposalId: 'p',
      resourceName: 'main',
      direction: 'down',
      fromClass: 'db.t4g.medium',
      toClass: 'db.t4g.small',
      approval: 'not-needed',
      state: 'proposed',
      plan: {
        planId: 'plan-1',
        resourceName: 'main',
        databaseId: 'shop-prod-main',
        fromClasses: { 'shop-prod-main': 'db.t4g.medium' },
        toClass: 'db.t4g.small',
        expiresAt: new Date(NOW + HOUR).toISOString(),
        coversMoveBack: true
      },
      ...overrides
    }) as ResizeProposal;
  const live = { 'shop-prod-main': 'db.t4g.medium' };

  test.each([
    ['autoResize turned off', { database: undefined }, 'off'],
    ['the database replaced', { database: { ...DATABASE, databaseId: 'other' } }, 'replaced'],
    [
      'the bounds no longer include the target',
      { database: { ...DATABASE, ladder: DATABASE.ladder.slice(2) } },
      'no longer within'
    ],
    ['the size changed', { liveClasses: { 'shop-prod-main': 'db.t4g.large' } }, 'runs on db.t4g.large'],
    ['the stage became production while no approval was asked', { positivelyNonProduction: false }, 'approval']
  ])('is void when %s', (_label, change, reason) => {
    const problem = planProblem({
      proposal: proposal(),
      database: DATABASE,
      liveClasses: live,
      positivelyNonProduction: true,
      ...change
    } as Parameters<typeof planProblem>[0]);
    expect(problem).toContain(reason);
  });

  test('holds when nothing it is bound to changed', () => {
    expect(
      planProblem({ proposal: proposal(), database: DATABASE, liveClasses: live, positivelyNonProduction: true })
    ).toBeUndefined();
  });
});

describe('sizes', () => {
  test('one family, in order; anything else is not a ladder', () => {
    expect(sizeLadder('db.t4g.micro', 'db.t4g.large')).toEqual([
      'db.t4g.micro',
      'db.t4g.small',
      'db.t4g.medium',
      'db.t4g.large'
    ]);
    expect(sizeLadder('db.t4g.micro', 'db.r6g.large')).toBeUndefined();
    expect(sizeLadder('db.t4g.large', 'db.t4g.micro')).toBeUndefined();
    expect(sizeLadder('t4g.micro', 'db.t4g.large')).toBeUndefined();
  });
});
