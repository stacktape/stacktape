import { describe, expect, test } from 'bun:test';
import type { FeatureState } from '@helper-lambdas/stage-runtime/stage-state';
import type { StagePowerSettings } from '@helper-lambdas/stagePower/contract';
import type { PricedStage } from './amounts';
import { buildStageStatus, formatStageStatus } from './status';

const settings: StagePowerSettings = {
  awakeHours: {
    timezone: 'Europe/Prague',
    days: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'],
    from: '08:00',
    to: '19:00'
  },
  targets: [
    { kind: 'service', resourceName: 'api', logicalId: 'ApiService' },
    { kind: 'instance', resourceName: 'mainDb', logicalId: 'MainDbDbInstance' }
  ],
  stillBilling: [
    {
      resourceName: 'api.loadBalancer',
      reason: 'AWS bills a load balancer by the hour, used or not. It cannot be stopped.',
      monthlyUsd: null
    }
  ]
};

const status = (
  state: FeatureState | undefined,
  now: string,
  extra: { settings?: StagePowerSettings | null; priced?: PricedStage } = {}
) =>
  buildStageStatus({
    stage: 'staging',
    settings: extra.settings === null ? undefined : (extra.settings ?? settings),
    positivelyNonProduction: true,
    state,
    ...(extra.priced && { priced: extra.priced }),
    nowMs: Date.parse(now)
  });

const product = (name: string, pricePerMonth: number, stopsWithCompute = false) => ({
  name,
  description: name,
  priceModel: 'flat',
  pricePerMonth,
  ...(stopsWithCompute && { stopsWithCompute })
});
/** The price estimate of the deployed configuration, as the local estimator names its products. */
const priced: PricedStage = {
  pricesAsOf: '2026-11-28T04:00:00.000Z',
  unreliable: [],
  estimate: {
    flatMonthlyCost: 39.97,
    incomplete: false,
    unpricedResources: [],
    resourcesBreakdown: {
      mainDb: {
        priceInfo: {
          totalMonthlyFlat: 14.54,
          incomplete: false,
          costBreakdown: [
            product('RDS-instance-db.t4g.micro-postgres', 12.24, true),
            product('RDS-gp3-storage-postgres', 2.3)
          ]
        }
      },
      api: {
        priceInfo: {
          totalMonthlyFlat: 25.43,
          incomplete: false,
          costBreakdown: [product('ECS-cpu-AMD64-Linux', 7.29, true), product('EC2-load-balancer-application', 18.14)]
        }
      }
    }
  }
};

const asleep: FeatureState = {
  phase: 'asleep',
  before: {
    services: [{ resourceName: 'api', cluster: 'c', service: 'arn', desiredCount: 2 }],
    clusters: [],
    instances: [{ resourceName: 'mainDb', instanceId: 'shop-staging-maindb' }],
    groups: []
  },
  data: {
    since: '2026-12-01T18:02:10.000Z',
    why: 'schedule',
    sleeps: [
      { from: '2026-11-30T18:01:00.000Z', to: '2026-12-01T07:01:00.000Z' },
      { from: '2026-12-01T18:02:10.000Z' }
    ],
    lastWakeSeconds: 400,
    stillBilling: [
      // The records never hold an amount. The CLI adds it when it shows the list.
      { resourceName: 'mainDb', reason: 'It is stopped. Its storage and backups keep billing.', monthlyUsd: null },
      ...settings.stillBilling
    ]
  }
};

describe('stage status', () => {
  test('a sleeping stage: since when, why, what stopped, what keeps billing, and the next wake-up', () => {
    const result = status(asleep, '2026-12-01T20:02:10Z', { priced });
    expect(result).toMatchObject({
      contractVersion: 2,
      sleepConfigured: true,
      state: 'asleep',
      since: '2026-12-01T18:02:10.000Z',
      why: 'schedule',
      // The last wake took 6 min 40 s: the next one starts 13 minutes before the awake hours, so the stage is up then.
      nextChange: { at: '2026-12-02T06:47:00.000Z', to: 'awake', upBy: '2026-12-02T07:00:00.000Z' },
      stopped: [
        { resourceName: 'api', kind: 'containers' },
        { resourceName: 'mainDb', kind: 'database' }
      ],
      stillBilling: [
        { resourceName: 'mainDb', monthlyUsd: 2.3 },
        { resourceName: 'api.loadBalancer', monthlyUsd: 18.14 }
      ],
      pricesAsOf: '2026-11-28T04:00:00.000Z',
      asleepHoursLast7Days: 15,
      // 15 hours of api's tasks and mainDb's instance, $19.53 a month together: 15 × 19.53 / 720.
      notBilledLast7DaysUsd: 0.41,
      lastWakeSeconds: 400,
      problem: null
    });
    expect(formatStageStatus(result)).toBe(
      [
        'Stage staging is asleep since Tue 1 Dec 19:02 (Europe/Prague).',
        'It is outside the awake hours (Monday to Friday, 08:00 to 19:00, Europe/Prague).',
        'Next: it is up at Wed 2 Dec 08:00 (Europe/Prague), when its awake hours start. Waking starts at 07:47.',
        '',
        'Stopped: api (containers), mainDb (database).',
        '',
        'What keeps billing while it sleeps:',
        '  mainDb: It is stopped. Its storage and backups keep billing. (about $2.30 a month)',
        '  api.loadBalancer: AWS bills a load balancer by the hour, used or not. It cannot be stopped. (about $18 a month)',
        '  Each amount is an estimate of the charge named, at AWS list prices of 28 Nov 2026. Charges by use come on top.',
        '',
        'Asleep 15 hours in the last 7 days: about $0.41 not billed. That is an estimate: the hours times the price of what the sleep stops, at AWS list prices of 28 Nov 2026. The last wake took 6 min 40 s.'
      ].join('\n')
    );
  });

  test('without prices, or with a target sized by a directive, the hours asleep have no amount', () => {
    for (const result of [
      status(asleep, '2026-12-01T20:02:10Z'),
      status(asleep, '2026-12-01T20:02:10Z', { priced: { ...priced, unreliable: ['mainDb'] } })
    ]) {
      expect(result.asleepHoursLast7Days).toBe(15);
      expect(result.notBilledLast7DaysUsd).toBeNull();
      expect(formatStageStatus(result)).toContain('Asleep 15 hours in the last 7 days. The last wake took 6 min 40 s.');
    }
  });

  test('an awake stage shows what would keep billing, and when it goes to sleep', () => {
    const result = status(undefined, '2026-12-01T10:00:00Z');
    expect(result).toMatchObject({
      state: 'awake',
      why: null,
      whyText: 'It is inside the awake hours (Monday to Friday, 08:00 to 19:00, Europe/Prague).',
      nextChange: { at: '2026-12-01T18:00:00.000Z', to: 'asleep' },
      stopped: []
    });
    expect(result.stillBilling.map(({ resourceName }) => resourceName)).toEqual([
      'mainDb',
      'api.loadBalancer',
      'Everything else'
    ]);
    const text = formatStageStatus(result);
    expect(text).toContain('Next: it goes to sleep Tue 1 Dec 19:00 (Europe/Prague).');
    // Without a price estimate (the deployed configuration or the prices could not be read) the list has no amounts.
    expect(result.pricesAsOf).toBeNull();
    expect(result.stillBilling.every(({ monthlyUsd }) => monthlyUsd === null)).toBe(true);
    expect(text).toContain('Stacktape could not estimate monthly amounts for these.');
    // Never "costs nothing".
    expect(text).not.toMatch(/nothing|\$0|free/i);
  });

  test('a stage woken by hand says until when it stays awake', () => {
    const result = status(
      {
        phase: 'awake',
        data: {
          since: '2026-12-01T21:04:00.000Z',
          why: 'manual',
          heldAwakeUntil: '2026-12-01T23:00:00.000Z',
          request: {
            id: 'awake-manual-20261201T210000Z',
            target: 'awake',
            source: 'manual',
            at: '2026-12-01T21:00:00.000Z'
          }
        }
      },
      '2026-12-01T21:10:00Z'
    );
    expect(result.whyText).toBe('Someone woke it by hand. It stays awake until at least Wed 2 Dec 00:00.');
    expect(result.nextChange).toEqual({ at: '2026-12-01T23:00:00.000Z', to: 'asleep' });
  });

  test('a failed sleep shows the problem and what is not stopped yet', () => {
    const result = status(
      {
        ...asleep,
        phase: 'going-to-sleep',
        failure: {
          operationId: 'op',
          kind: 'sleep',
          at: '2026-12-01T18:05:00.000Z',
          message: 'AWS refused to stop the database mainDb (AccessDenied).'
        }
      },
      '2026-12-01T18:06:00Z'
    );
    expect(result.notThereYet).toEqual(['api', 'mainDb']);
    expect(formatStageStatus(result)).toContain(
      'Problem: AWS refused to stop the database mainDb (AccessDenied). Stacktape tries again by itself.'
    );
  });

  test('a stage without sleep is always awake', () => {
    const result = status(undefined, '2026-12-01T10:00:00Z', { settings: null });
    expect(result).toMatchObject({ sleepConfigured: false, state: 'awake', stillBilling: [] });
    expect(formatStageStatus(result)).toBe(
      'Stage staging is awake. This stage does not use `sleep`, so it is always awake.'
    );
  });
});

describe('stage status without a readable record (PR #587 review, finding 11)', () => {
  test('says that nobody can tell where the stage is, and how to get the record back', () => {
    const result = buildStageStatus({
      stage: 'staging',
      settings,
      positivelyNonProduction: true,
      state: undefined,
      recordProblem: 'missing',
      nowMs: Date.parse('2026-12-01T20:00:00Z')
    });
    expect(result).toMatchObject({ state: 'unknown', recordProblem: 'missing', since: null, stillBilling: [] });
    expect(result.problem).toContain('Run `stacktape deploy`');
    const text = formatStageStatus(result);
    expect(text).toContain('Stage staging is in an unknown state.');
    expect(text).toContain('stacktape-feature-state.json');
    expect(text).not.toContain('is awake');
  });

  test('a record without an entry for sleep is an awake stage, not a missing record', () => {
    const result = buildStageStatus({
      stage: 'staging',
      settings,
      positivelyNonProduction: true,
      state: undefined,
      nowMs: Date.parse('2026-12-01T10:00:00Z')
    });
    expect(result).toMatchObject({ state: 'awake', recordProblem: null });
  });
});
