import { describe, expect, test } from 'bun:test';
import {
  awakeHoursShare,
  estimateWithSleep,
  NAT_KEPT_AWAKE_REASON,
  notBilledWhileAsleepUsd,
  planSleep,
  planSleepOfConfig,
  scheduledWakeLeadMinutes,
  sleepingDatabasesMonthlyUsd,
  sleepStoppedMonthlyUsd,
  stoppedMonthlyUsdOf,
  type SleepEstimateShape,
  type SleepPlanInput
} from './sleep-plan';

/**
 * `sleep.whenIdle` in the one plan the deploy, the stage-power workflow and `stacktape cost` share: what keeps running
 * while the stage sleeps keeps running what it connects to.
 */

const stage = (overrides: Partial<SleepPlanInput> = {}): SleepPlanInput => ({
  connectTo: { app: ['db'], orders: ['db'], db: [], jobs: [] },
  keepAwake: [],
  services: [{ resourceName: 'app' }],
  databases: [{ resourceName: 'db', aurora: false, pausing: false, readReplicas: false }],
  bastions: [],
  nat: 'none',
  ...overrides
});

describe('whenIdle: what functions connect to keeps running', () => {
  test("the review's case: a database a function connects to keeps running, with the reason and the deploy's line", () => {
    const plan = planSleep(stage({ whenIdle: true }));
    expect(plan.services).toEqual(['app']);
    expect(plan.databases).toEqual([]);
    expect(plan.stillBilling).toEqual([
      {
        resourceName: 'db',
        reason: '`orders` connects to it and keeps running while the stage sleeps, so it keeps running too.'
      }
    ]);
    expect(plan.usedWhileAsleep).toEqual([{ resourceName: 'db', users: ['orders'] }]);
  });

  test('twelve functions on one database: the reason names two and counts the rest (review P1 5)', () => {
    const functions = Array.from(
      { length: 12 },
      (_, index) => `orderWebhookHandler${String(index + 1).padStart(2, '0')}`
    );
    const plan = planSleep(
      stage({
        whenIdle: true,
        connectTo: { app: [], db: [], ...Object.fromEntries(functions.map((name) => [name, ['db']])) }
      })
    );
    expect(plan.services).toEqual(['app']);
    const [db] = plan.stillBilling;
    expect(db).toEqual({
      resourceName: 'db',
      reason:
        '`orderWebhookHandler01`, `orderWebhookHandler02` and 10 more connect to it and keep running while the stage sleeps, so it keeps running too.'
    });
    // The Console reads at most 300 characters of a reason.
    expect(db!.reason.length).toBeLessThanOrEqual(300);
    expect(plan.usedWhileAsleep).toEqual([{ resourceName: 'db', users: functions }]);
  });

  test('without whenIdle the awake hours stop it: someone chose them', () => {
    const plan = planSleep(stage());
    expect(plan.databases).toEqual([{ resourceName: 'db', kind: 'instance' }]);
    expect(plan.usedWhileAsleep).toEqual([]);
  });

  test('a container service a function connects to keeps running, and what it uses with it', () => {
    const plan = planSleep(
      stage({
        whenIdle: true,
        connectTo: { app: ['db'], caller: ['app', 'app'], db: [] },
        services: [{ resourceName: 'app' }]
      })
    );
    expect(plan.services).toEqual([]);
    expect(plan.databases).toEqual([]);
    expect(plan.stillBilling.map(({ resourceName, reason }) => `${resourceName}: ${reason}`)).toEqual([
      'app: `caller` connects to it and keeps running while the stage sleeps, so it keeps running too.',
      'db: `app`, which is kept awake, connects to it, so it keeps running.'
    ]);
    expect(plan.usedWhileAsleep).toEqual([{ resourceName: 'app', users: ['caller'] }]);
  });

  test('several users are named together', () => {
    const plan = planSleep(stage({ whenIdle: true, connectTo: { orders: ['db'], report: ['db'], db: [] } }));
    expect(plan.stillBilling[0]!.reason).toBe(
      '`orders`, `report` connect to it and keep running while the stage sleeps, so it keeps running too.'
    );
  });

  test("the deploy's line leaves out what keeps running anyway", () => {
    const listed = planSleep(stage({ whenIdle: true, keepAwake: ['db'] }));
    expect(listed.stillBilling[0]!.reason).toBe('It is listed in `keepAwake`, so it keeps running.');
    expect(listed.usedWhileAsleep).toEqual([]);
    const pausing = planSleep(
      stage({ whenIdle: true, databases: [{ resourceName: 'db', aurora: true, pausing: true, readReplicas: false }] })
    );
    expect(pausing.usedWhileAsleep).toEqual([]);
  });

  test('NAT instances keep running for functions in the VPC that reach the internet through them', () => {
    const nothingKept = { connectTo: { app: [], fetcher: [] }, databases: [], nat: 'instances' as const };
    const plan = planSleep(stage({ ...nothingKept, whenIdle: true, natFunctions: ['fetcher'] }));
    expect(plan.natInstancesStop).toBe(false);
    expect(plan.stillBilling).toEqual([
      {
        resourceName: 'NAT instance',
        reason:
          '`fetcher` reaches the internet through it and keeps running while the stage sleeps, so it keeps running.'
      }
    ]);
    expect(planSleep(stage({ ...nothingKept, natFunctions: ['fetcher'] })).natInstancesStop).toBe(true);
    const kept = planSleep(stage({ whenIdle: true, nat: 'instances', natFunctions: ['fetcher'] }));
    expect(kept.stillBilling.at(-1)).toEqual({ resourceName: 'NAT instance', reason: NAT_KEPT_AWAKE_REASON });
  });
});

/**
 * `estimateWithSleep`: the deploy estimate and `stacktape cost` price a sleeping stage with it. Only what the plan stops
 * is scaled, and of that only the charges that end while it is stopped.
 */
type Product = SleepEstimateShape['resourcesBreakdown'][string]['priceInfo']['costBreakdown'][number] & {
  name: string;
};
const flat = (name: string, pricePerMonth: number, stopsWithCompute = false): Product => ({
  name,
  priceModel: 'flat',
  pricePerMonth,
  ...(stopsWithCompute ? { stopsWithCompute } : {})
});
const resource = (...costBreakdown: Product[]) => ({
  priceInfo: {
    totalMonthlyFlat: costBreakdown.reduce((sum, { pricePerMonth }) => sum + (pricePerMonth || 0), 0),
    costBreakdown
  }
});
/** The B10 rehearsal's `staging`, in the estimator's shape: what each resource bills, and which charges stop. */
const estimate = () => ({
  flatMonthlyCost: 0,
  resourcesBreakdown: {
    web: resource(
      flat('ECS-cpu-ARM-Linux', 20, true),
      flat('ECS-memory-ARM-Linux', 4, true),
      flat('EC2-load-balancer-application', 16)
    ),
    worker: resource({ ...flat('ECS-cpu-AMD64-Linux', 10, true), pricePerMonthUpper: 40 }),
    db: resource(flat('RDS-instance-db.t4g.micro-postgres', 12, true), flat('RDS-gp3-storage-postgres', 2.3)),
    jump: resource(flat('EC2-instance-t3.micro-Linux', 7.5, true), flat('EC2-public-ip', 3.6, true)),
    'vpc nat': resource(
      flat('EC2-instance-t4g.nano-Linux', 3, true),
      flat('EC2-public-ip', 3.6),
      flat('EC2-ebs-gp3-storage', 0.7, true)
    ),
    hello: resource({ name: 'Lambda-execution-time', priceModel: 'pay-per-use' })
  }
});
const config = (sleep: unknown, extra: Record<string, unknown> = {}) => ({
  stackConfig: { nat: 'ec2', sleep },
  resources: {
    web: { type: 'web-service', properties: { connectTo: ['db'] } },
    worker: { type: 'worker-service', properties: { usePrivateSubnetsWithNAT: true } },
    db: { type: 'relational-database', properties: { engine: { type: 'postgres', properties: {} } } },
    jump: { type: 'bastion', properties: {} },
    hello: { type: 'function', properties: {} },
    ...extra
  }
});
const everyDay = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const rehearsal = { timezone: 'UTC', days: everyDay, from: '06:00', to: '23:30' };
// 17.5 hours every day, the wake that starts 12 minutes before them (`db` has to start) and 7 minutes of going to sleep.
const share = (7 * (17.5 + 19 / 60)) / 168;
// The same when nothing the sleep stops is a database: 8 minutes before, 2 after.
const containersShare = (7 * (17.5 + 10 / 60)) / 168;
const amounts = (result: ReturnType<typeof estimateWithSleep<SleepEstimateShape>>) =>
  Object.fromEntries(
    Object.entries(result!.estimate.resourcesBreakdown).map(([key, { priceInfo }]) => [
      key,
      priceInfo.costBreakdown.map(({ pricePerMonth }) => pricePerMonth)
    ])
  );

describe('a price estimate with sleep', () => {
  test('awake hours: what stops is priced for the awake hours, what keeps billing in full', () => {
    const result = estimateWithSleep({ config: config({ awakeHours: rehearsal }), estimate: estimate() });
    expect(result!.sleep).toEqual({
      kind: 'schedule',
      awakeShare: share,
      asleepHours: 24 * (1 - share),
      per: 'day',
      minimum: false
    });
    expect(result!.sleep.kind === 'schedule' && result!.sleep.asleepHours).toBeCloseTo(6.5 - 19 / 60, 6);
    const scaled = amounts(result);
    expect(scaled.web![0]).toBeCloseTo(20 * share, 6);
    expect(scaled.web![1]).toBeCloseTo(4 * share, 6);
    // The load balancer, the database's storage and the NAT instance's Elastic IP keep billing all month.
    expect(scaled.web![2]).toBe(16);
    expect(scaled.db).toEqual([12 * share, 2.3]);
    expect(scaled.jump).toEqual([7.5 * share, 3.6 * share]);
    expect(scaled['vpc nat']).toEqual([3 * share, 3.6, 0.7 * share]);
    expect(result!.estimate.resourcesBreakdown.worker!.priceInfo.costBreakdown[0]!.pricePerMonthUpper).toBeCloseTo(
      40 * share,
      6
    );
    expect(result!.estimate.resourcesBreakdown.web!.priceInfo.totalMonthlyFlat).toBeCloseTo(24 * share + 16, 6);
    const stopped = 20 + 4 + 10 + 12 + 7.5 + 3.6 + 3 + 0.7;
    expect(result!.estimate.flatMonthlyCost).toBeCloseTo(-stopped * (1 - share), 6);
  });

  test('awake hours on some days only: hours asleep a week', () => {
    const result = estimateWithSleep({
      config: config({ awakeHours: { timezone: 'Europe/Prague', from: '08:00', to: '19:00' } }),
      estimate: estimate()
    });
    const weekdays = (5 * (11 + 19 / 60)) / 168;
    expect(result!.sleep).toEqual({
      kind: 'schedule',
      awakeShare: weekdays,
      asleepHours: 168 * (1 - weekdays),
      per: 'week',
      minimum: false
    });
  });

  test('awake hours with whenIdle: the awake hours plus afterMinutes each, the lowest the bill can be', () => {
    // After its awake hours the stage stays up at least `afterMinutes` before it can sleep, and a visit wakes it.
    const tenMinutes = estimateWithSleep({
      config: config({ awakeHours: rehearsal, whenIdle: { afterMinutes: 10 } }),
      estimate: estimate()
    });
    const withTen = (7 * (17.5 + 19 / 60 + 10 / 60)) / 168;
    expect(tenMinutes!.sleep).toEqual({
      kind: 'schedule',
      awakeShare: withTen,
      asleepHours: 24 * (1 - withTen),
      per: 'day',
      minimum: true
    });
    expect(amounts(tenMinutes).web![0]).toBeCloseTo(20 * withTen, 6);
    // `whenIdle: true`, as a preview gets it, waits 30 minutes.
    const preview = estimateWithSleep({
      config: config({ awakeHours: rehearsal, whenIdle: true }),
      estimate: estimate()
    });
    const withThirty = (7 * (18 + 19 / 60)) / 168;
    expect(preview!.sleep).toMatchObject({ kind: 'schedule', awakeShare: withThirty, minimum: true });
    expect(preview!.sleep.kind === 'schedule' && preview!.sleep.asleepHours).toBeCloseTo(6 - 19 / 60, 6);
  });

  test('what keeping a sleeping database awake costs: its instance for a whole month, not its storage', () => {
    // The deploy names this price next to `sleep.keepAwake`, whatever the schedule.
    expect(sleepingDatabasesMonthlyUsd({ config: config({ whenIdle: true }), estimate: estimate() })).toEqual([
      { resourceName: 'db', monthlyUsd: 12 }
    ]);
    expect(sleepingDatabasesMonthlyUsd({ config: config({ keepAwake: ['db'] }), estimate: estimate() })).toEqual([]);
  });

  test('whenIdle alone, and sleep by hand only: the full price, nothing guessed', () => {
    for (const sleep of [{ whenIdle: true }, {}, { keepAwake: ['worker'] }]) {
      const original = estimate();
      const result = estimateWithSleep({ config: config(sleep), estimate: original });
      expect(result).toEqual({ estimate: original, sleep: { kind: 'unscheduled' } });
    }
  });

  test('a preview gets whenIdle: the same as sleep when unused', () => {
    // The deploy writes `whenIdle: true` into a preview's config before it is priced (`preview-defaults.ts`).
    const result = estimateWithSleep({ config: config({ whenIdle: true }), estimate: estimate() });
    expect(result!.sleep).toEqual({ kind: 'unscheduled' });
  });

  test('what sleep keeps running is not scaled: keepAwake, what it connects to, EC2 services, and the NAT with them', () => {
    const result = estimateWithSleep({
      config: config(
        { awakeHours: rehearsal, keepAwake: ['web'] },
        {
          worker: {
            type: 'worker-service',
            properties: { usePrivateSubnetsWithNAT: true, resources: { instanceTypes: ['t3.small'] } }
          }
        }
      ),
      estimate: estimate()
    });
    const scaled = amounts(result);
    expect(scaled.web).toEqual([20, 4, 16]);
    expect(scaled.db).toEqual([12, 2.3]);
    expect(scaled.worker).toEqual([10]);
    expect(scaled['vpc nat']).toEqual([3, 3.6, 0.7]);
    // `db` keeps running, so the wake starts only 8 minutes early.
    expect(scaled.jump).toEqual([7.5 * containersShare, 3.6 * containersShare]);
  });

  test('whenIdle with awake hours keeps what functions connect to running', () => {
    const result = estimateWithSleep({
      config: config(
        { awakeHours: rehearsal, whenIdle: true },
        { hello: { type: 'function', properties: { connectTo: ['db'] } } }
      ),
      estimate: estimate()
    });
    expect(amounts(result).db).toEqual([12, 2.3]);
    // `whenIdle: true` adds its 30 minutes to each awake period. `db` keeps running, so the wake starts 8 minutes early.
    expect(amounts(result).web![0]).toBeCloseTo((20 * 7 * (18 + 10 / 60)) / 168, 6);
  });

  test('no sleep, sleep: false, or a sleep that stops nothing the estimate prices: no change', () => {
    expect(estimateWithSleep({ config: config(undefined), estimate: estimate() })).toBeUndefined();
    expect(estimateWithSleep({ config: config(false), estimate: estimate() })).toBeUndefined();
    const functionsOnly = {
      stackConfig: { sleep: { awakeHours: rehearsal } },
      resources: { hello: { type: 'function' } }
    };
    expect(estimateWithSleep({ config: functionsOnly, estimate: estimate() })).toBeUndefined();
    const alwaysAwake = { ...rehearsal, from: '00:00', to: '24:00' };
    expect(estimateWithSleep({ config: config({ awakeHours: alwaysAwake }), estimate: estimate() })).toBeUndefined();
  });

  test("the plan from a config matches the deploy's rules for databases", () => {
    const plan = planSleepOfConfig({
      stackConfig: { sleep: {} },
      resources: {
        replicated: {
          type: 'relational-database',
          properties: { engine: { type: 'postgres', properties: { readReplicas: [{ instanceSize: 'db.t4g.micro' }] } } }
        },
        pausing: {
          type: 'relational-database',
          properties: { engine: { type: 'aurora-postgresql-serverless-v2', properties: {} } }
        },
        aurora: {
          type: 'relational-database',
          properties: { engine: { type: 'aurora-postgresql', properties: { instances: [] } } }
        }
      }
    });
    expect(plan!.databases).toEqual([{ resourceName: 'aurora', kind: 'cluster' }]);
    expect(plan!.stillBilling.map(({ resourceName }) => resourceName)).toEqual(['replicated', 'pausing']);
  });
});

/** The Sleep row's projection: hours asleep times the hourly price of what the sleep stops. */
describe('what a sleep did not bill', () => {
  test('counts only the charges that end while stopped, of what the plan stops', () => {
    // Containers (web, worker), the database instance, the bastion and the NAT instance with its disk. The load
    // balancer, the database's storage and the NAT's Elastic IP keep billing.
    const stopped = 20 + 4 + 10 + 12 + 7.5 + 3.6 + 3 + 0.7;
    expect(sleepStoppedMonthlyUsd({ config: config({ awakeHours: rehearsal }), estimate: estimate() })).toBeCloseTo(
      stopped,
      6
    );
    // Whatever the schedule: sleep by hand stops the same resources.
    expect(sleepStoppedMonthlyUsd({ config: config({}), estimate: estimate() })).toBeCloseTo(stopped, 6);
  });

  test('a resource kept awake is not counted', () => {
    // Keeping `web` awake keeps the database it connects to and the NAT instance awake too.
    expect(sleepStoppedMonthlyUsd({ config: config({ keepAwake: ['web'] }), estimate: estimate() })).toBeCloseTo(
      10 + 7.5 + 3.6,
      6
    );
  });

  test('a config without sleep has no figure', () => {
    expect(sleepStoppedMonthlyUsd({ config: config(undefined), estimate: estimate() })).toBeUndefined();
    expect(sleepStoppedMonthlyUsd({ config: config(false), estimate: estimate() })).toBeUndefined();
  });

  test('by estimate key: unknown keys add nothing, a key named twice counts once', () => {
    expect(stoppedMonthlyUsdOf({ estimate: estimate(), stopping: ['web', 'web', 'gone', 'hello'] })).toBe(24);
  });

  test('hours asleep times the hourly price, from a 720-hour month', () => {
    expect(notBilledWhileAsleepUsd({ asleepHours: 72, stoppedMonthlyUsd: 144 })).toBeCloseTo(14.4, 6);
    expect(notBilledWhileAsleepUsd({ asleepHours: 0, stoppedMonthlyUsd: 144 })).toBe(0);
    expect(notBilledWhileAsleepUsd({ asleepHours: -3, stoppedMonthlyUsd: 144 })).toBe(0);
  });
});

describe('how early a wake by the awake hours starts', () => {
  test('as long as a wake takes, plus 5 minutes until the check runs and a minute in reserve', () => {
    // Before the first wake: 100 s for containers, 320 s with a stopped database, both measured on AWS.
    expect(scheduledWakeLeadMinutes({ stopsDatabase: false })).toBe(8);
    expect(scheduledWakeLeadMinutes({ stopsDatabase: true })).toBe(12);
    // After one: the stage's own last wake, rounded up to a whole minute.
    expect(scheduledWakeLeadMinutes({ stopsDatabase: true, lastWakeSeconds: 343 })).toBe(12);
    expect(scheduledWakeLeadMinutes({ stopsDatabase: true, lastWakeSeconds: 541 })).toBe(16);
    expect(scheduledWakeLeadMinutes({ stopsDatabase: false, lastWakeSeconds: 200 })).toBe(10);
  });

  test('a quick last wake does not make the next one late, and a slow outlier does not wake the stage at dawn', () => {
    // A stage that had not finished going to sleep woke in 24 seconds: the usual time still counts.
    expect(scheduledWakeLeadMinutes({ stopsDatabase: true, lastWakeSeconds: 24 })).toBe(12);
    // A wake that waited an hour for Fargate Spot capacity counts as 20 minutes.
    expect(scheduledWakeLeadMinutes({ stopsDatabase: false, lastWakeSeconds: 3600 })).toBe(26);
  });
});

describe('awake hours', () => {
  test('awake hours become a share of the month, with the early wake and going to sleep', () => {
    // Containers only: the wake starts 8 minutes before `from`, and going to sleep takes 2 minutes after `to`.
    const containers = { stopsDatabase: false };
    expect(awakeHoursShare({ timezone: 'UTC', from: '08:00', to: '19:00' }, containers)).toBeCloseTo(
      (5 * (11 + 10 / 60)) / 168,
      6
    );
    expect(
      awakeHoursShare(
        {
          timezone: 'UTC',
          days: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'],
          from: '22:00',
          to: '06:00'
        },
        containers
      )
    ).toBeCloseTo((7 * (8 + 10 / 60)) / 168, 6);
    // With a stopped database: 12 minutes before and 7 after.
    expect(
      awakeHoursShare({ timezone: 'UTC', days: ['monday'], from: '00:00', to: '24:00' }, { stopsDatabase: true })
    ).toBeCloseTo((24 + 19 / 60) / 168, 6);
    expect(awakeHoursShare({ timezone: 'UTC', from: '8am', to: '19:00' }, containers)).toBeNull();
  });
});
