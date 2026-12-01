import { describe, expect, test } from 'bun:test';
import {
  LONG_AGO,
  PRICES,
  TAKEN_AT,
  postgres,
  productionMain,
  series,
  service,
  snapshot,
  withMetric
} from './__fixtures__/snapshot';
import type { ChangeFinding, Finding } from './findings';
import { COST_RULES, runCostRules } from './rules';
import { metricSubjects, type StageSnapshot } from './snapshot';

const HOURS_PER_MONTH = 730;
const only = (findings: Finding[], ruleId: string) => findings.filter((finding) => finding.ruleId === ruleId);
const change = (finding: Finding | undefined) => {
  expect(finding?.kind).toBe('change');
  return finding as ChangeFinding;
};

const apiMetrics = (cpu: number | null, memory: number | null) =>
  withMetric(
    withMetric({}, metricSubjects.service('api'), 'cpuMaxPercent', series(cpu)),
    metricSubjects.service('api'),
    'memoryMaxPercent',
    series(memory)
  );

const natBytes = (perHour: number) =>
  withMetric(
    withMetric({}, metricSubjects.natGateway('nat-0abc'), 'bytesFromVpc', series(perHour / 2)),
    metricSubjects.natGateway('nat-0abc'),
    'bytesFromInternet',
    series(perHour / 2)
  );

const dbMetrics = (cpu: number, freeGib: number, connections: number) => {
  const subject = metricSubjects.databaseInstance('shop-dev-db');
  return withMetric(
    withMetric(
      withMetric({}, subject, 'cpuMaxPercent', series(cpu)),
      subject,
      'freeableMemoryMinBytes',
      series(freeGib * 1024 ** 3)
    ),
    subject,
    'connectionsMax',
    series(connections)
  );
};

describe('every rule', () => {
  test('states what it reads, its minimum history and its exclusions', () => {
    for (const rule of COST_RULES) {
      expect(rule.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(rule.reads.length).toBeGreaterThan(10);
      expect(rule.exclusions.length).toBeGreaterThan(0);
    }
    expect(new Set(COST_RULES.map((rule) => rule.id)).size).toBe(COST_RULES.length);
  });

  test('an empty stage has no findings', () => {
    expect(runCostRules(snapshot())).toEqual([]);
  });
});

describe('oversized-fargate-service', () => {
  const run = (overrides: Partial<StageSnapshot>) =>
    only(
      runCostRules(snapshot({ stageType: { type: 'production', source: 'explicit' }, ...overrides })),
      'oversized-fargate-service'
    );

  test('one task that peaked at 10% CPU and 20% memory of 1 vCPU and 2 GB fits 0.25 vCPU and 1 GB', () => {
    const [finding] = run({ containerServices: [service()], metrics: apiMetrics(10, 20) });
    const resize = change(finding);
    // 0.1 vCPU used needs 0.25 at 70%; 410 MB needs 1,024 MB at 75%.
    expect(resize.edits.map((edit) => [edit.path.at(-1), edit.expect, edit.set])).toEqual([
      ['cpu', [{ state: 'present', value: 1 }], { state: 'present', value: 0.25 }],
      ['memory', [{ state: 'present', value: 2048 }], { state: 'present', value: 1024 }]
    ]);
    const saving = 0.75 * HOURS_PER_MONTH * 0.04048 + 1 * HOURS_PER_MONTH * 0.004445;
    expect(resize.monthlySavingUsd).toBeCloseTo(saving, 2);
    expect(resize.evidence.facts).toMatchObject({ peakCpuPercent: 10, peakMemoryPercent: 20 });
    expect(resize.risk).toBe('needs-approval');
    expect(resize.edits.every((edit) => edit.stageScoped)).toBe(true);
  });

  test.each([
    ['the service scales', { containerServices: [service({ autoscaling: true })] }],
    ['two tasks share the service average', { containerServices: [service({ desiredCount: 2 })] }],
    ['the size changed 3 days ago', { containerServices: [service({ sizeSince: '2026-11-28T12:00:00.000Z' })] }],
    [
      'half of the hours have no data',
      {
        containerServices: [service()],
        metrics: apiMetrics(null, null)
      }
    ]
  ])('says nothing when %s', (_, overrides) => {
    expect(run({ metrics: apiMetrics(10, 20), ...overrides })).toEqual([]);
  });

  test('says nothing when the peak already needs the current size', () => {
    expect(run({ containerServices: [service()], metrics: apiMetrics(80, 70) })).toEqual([]);
  });
});

describe('non-production-container-on-demand', () => {
  test('proposes Spot outside production without guessing a Spot price', () => {
    const [finding] = only(
      runCostRules(snapshot({ containerServices: [service()] })),
      'non-production-container-on-demand'
    );
    const spot = change(finding);
    expect(spot.monthlySavingUsd).toBeNull();
    expect(spot.effects).toEqual([]);
    expect(spot.risk).toBe('non-production');
    expect(spot.edits[0]).toMatchObject({
      path: ['resources', 'api', 'properties', 'resources', 'useSpotInstances'],
      set: { state: 'present', value: true },
      stageScoped: true
    });
    expect(spot.warnings.join(' ')).toContain('two minutes');
  });

  test.each([
    ['a stage called main', { ...productionMain, containerServices: [service()] }],
    ['gradual deployments', { containerServices: [service({ deploymentController: 'code-deploy' })] }],
    ['arm64', { containerServices: [service({ architecture: 'arm64' })] }],
    ['a service already on Spot', { containerServices: [service({ capacity: 'fargate-spot' })] }]
  ])('says nothing for %s', (_, overrides) => {
    expect(only(runCostRules(snapshot(overrides)), 'non-production-container-on-demand')).toEqual([]);
  });
});

describe('non-production-always-on', () => {
  const lb = {
    resourceName: 'web',
    resourceType: 'application-load-balancer',
    arn: 'arn:aws:elasticloadbalancing:eu-west-1:111111111111:loadbalancer/app/shop-dev/abc',
    metricDimension: 'app/shop-dev/abc',
    kind: 'application' as const,
    createdAt: LONG_AGO
  };
  /** 400 requests an hour on weekdays 08:00–17:59 UTC, 12 an hour (an uptime check) otherwise. */
  const officeHours = series((_, at) => {
    const weekday = at.getUTCDay() >= 1 && at.getUTCDay() <= 5;
    return weekday && at.getUTCHours() >= 8 && at.getUTCHours() <= 17 ? 400 : 12;
  });
  const stage = (overrides: Partial<StageSnapshot> = {}) =>
    snapshot({
      containerServices: [service()],
      loadBalancers: [lb],
      metrics: withMetric({}, metricSubjects.loadBalancer(lb.metricDimension), 'requests', officeHours),
      ...overrides
    });

  test('proposes awake hours from the request pattern and prices only what sleep stops', () => {
    const [finding] = only(runCostRules(stage()), 'non-production-always-on');
    const sleep = change(finding);
    expect(sleep.edits).toEqual([
      {
        path: ['sleep'],
        expect: [{ state: 'absent' }],
        set: {
          state: 'present',
          value: {
            awakeHours: { timezone: 'UTC', days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '07:00', to: '19:00' }
          }
        },
        stageScoped: true
      }
    ]);
    // 5 days × 12 hours awake of 168; the load balancer keeps billing; the stage check is added.
    const awake = (5 * 12) / 168;
    const stoppable = HOURS_PER_MONTH * (0.04048 + 2 * 0.004445);
    const check = ((HOURS_PER_MONTH * 60) / 5) * 0.125 * 0.0000166667;
    expect(sleep.monthlySavingUsd).toBeCloseTo(stoppable * (1 - awake) - check, 2);
    expect(sleep.warnings.join(' ')).toContain('still bills');
    expect(sleep.warnings.join(' ')).toContain('load balancer');
    expect(sleep.evidence.summary).toContain('non-production: its name `dev` says non-production');
  });

  test('a stage named main counts as production and gets nothing', () => {
    expect(only(runCostRules(stage(productionMain)), 'non-production-always-on')).toEqual([]);
  });

  test('main marked non-production in the config gets it, and the output says why', () => {
    const [finding] = only(
      runCostRules(stage({ stage: 'main', stageType: { type: 'non-production', source: 'explicit' } })),
      'non-production-always-on'
    );
    expect(finding?.evidence.summary).toContain('`stackConfig.stageType` marks it non-production');
  });

  test.each([500, 200])('a stage with %i requests every hour is used around the clock and gets nothing', (perHour) => {
    const busy = withMetric({}, metricSubjects.loadBalancer(lb.metricDimension), 'requests', series(perHour));
    expect(only(runCostRules(stage({ metrics: busy })), 'non-production-always-on')).toEqual([]);
  });

  test('a stage with no traffic above background gets whenIdle, without a guessed saving', () => {
    const quiet = withMetric({}, metricSubjects.loadBalancer(lb.metricDimension), 'requests', series(12));
    const [finding] = only(runCostRules(stage({ metrics: quiet })), 'non-production-always-on');
    const idle = change(finding);
    expect(idle.monthlySavingUsd).toBeNull();
    expect(idle.edits[0]?.set).toEqual({ state: 'present', value: { whenIdle: true } });
  });

  test('a stage that already sleeps, or is younger than a week, gets nothing', () => {
    expect(only(runCostRules(stage({ sleepConfigured: true })), 'non-production-always-on')).toEqual([]);
    expect(
      only(runCostRules(stage({ stackCreatedAt: '2026-11-29T00:00:00.000Z' })), 'non-production-always-on')
    ).toEqual([]);
  });
});

describe('nat-gateway-low-traffic', () => {
  const gateway = { natGatewayId: 'nat-0abc', createdAt: LONG_AGO };

  test('replaces one quiet gateway with a NAT instance and names the address change', () => {
    const gbPerHour = 0.1;
    const [finding] = only(
      runCostRules(snapshot({ natGateways: [gateway], metrics: natBytes(gbPerHour * 1024 ** 3) })),
      'nat-gateway-low-traffic'
    );
    const nat = change(finding);
    const gatewayUsd = HOURS_PER_MONTH * (0.048 + 0.005) + gbPerHour * HOURS_PER_MONTH * 0.048;
    const instanceUsd = HOURS_PER_MONTH * (0.0046 + 0.005);
    expect(nat.monthlySavingUsd).toBeCloseTo(gatewayUsd - instanceUsd, 2);
    expect(nat.edits).toEqual([
      {
        path: ['stackConfig', 'nat'],
        expect: [{ state: 'absent' }, { state: 'present', value: 'gateway' }],
        set: { state: 'present', value: 'ec2' },
        stageScoped: true
      }
    ]);
    expect(nat.warnings[0]).toContain('new IP address');
    expect(nat.warnings.join(' ')).toContain('ha-ec2');
    expect(nat.risk).toBe('needs-approval');
  });

  test('busy gateways stay', () => {
    // 20 GB in one hour is about 48 Mbit/s.
    const busy = series((hour) => (hour === 5 ? 20 * 1024 ** 3 : 0));
    const metrics = withMetric(
      withMetric({}, metricSubjects.natGateway('nat-0abc'), 'bytesFromVpc', busy),
      metricSubjects.natGateway('nat-0abc'),
      'bytesFromInternet',
      series(0)
    );
    expect(only(runCostRules(snapshot({ natGateways: [gateway], metrics })), 'nat-gateway-low-traffic')).toEqual([]);
  });

  test('without readable metrics it says nothing', () => {
    expect(only(runCostRules(snapshot({ natGateways: [gateway] })), 'nat-gateway-low-traffic')).toEqual([]);
  });
});

describe('databases', () => {
  test('an xlarge that used 4 of 16 GB and 10% CPU moves to large, priced from both classes', () => {
    const [finding] = only(
      runCostRules(snapshot({ ...productionMain, databases: [postgres()], metrics: dbMetrics(10, 12, 20) })),
      'oversized-database'
    );
    const resize = change(finding);
    expect(resize.edits[0]).toMatchObject({
      path: ['resources', 'db', 'properties', 'engine', 'properties', 'primaryInstance', 'instanceSize'],
      set: { state: 'present', value: 'db.m6g.large' }
    });
    expect(resize.monthlySavingUsd).toBeCloseTo((0.34 - 0.17) * HOURS_PER_MONTH, 2);
    expect(resize.warnings.join(' ')).toContain('autoResize');
  });

  test.each([
    ['memory is what limits it', 12 - 10, 10, 20],
    ['connections would pass half the smaller default', 12, 10, 600],
    ['CPU would pass 60% on half the vCPUs', 12, 40, 20]
  ])('stays when %s', (_, freeGib, cpu, connections) => {
    expect(
      only(
        runCostRules(snapshot({ databases: [postgres()], metrics: dbMetrics(cpu, freeGib, connections) })),
        'oversized-database'
      )
    ).toEqual([]);
  });

  test('a Multi-AZ instance outside production loses its standby, saving half of instance and storage', () => {
    const database = postgres({}, 'db.t4g.micro');
    database.instances[0]!.multiAz = true;
    const [finding] = only(runCostRules(snapshot({ databases: [database] })), 'non-production-multi-az-database');
    const standby = change(finding);
    expect(standby.monthlySavingUsd).toBeCloseTo(0.017 * HOURS_PER_MONTH + 20 * 0.127, 2);
    expect(standby.edits[0]?.set).toEqual({ state: 'present', value: false });
    expect(
      only(runCostRules(snapshot({ ...productionMain, databases: [database] })), 'non-production-multi-az-database')
    ).toEqual([]);
  });

  test('a provisioned Aurora instance shows the Serverless v2 break-even, not a saving', () => {
    const aurora = postgres({ kind: 'aurora', engineType: 'aurora-postgresql', storageGib: null }, 'db.r6g.large');
    const subject = metricSubjects.databaseInstance('shop-dev-db');
    const [finding] = only(
      runCostRules(snapshot({ databases: [aurora], metrics: withMetric({}, subject, 'cpuMaxPercent', series(20)) })),
      'aurora-serverless-v2-candidate'
    );
    expect(finding?.kind).toBe('investigate');
    expect(finding?.monthlySavingUsd).toBeNull();
    expect(finding?.evidence.facts.breakEvenAcu).toBeCloseTo(0.32 / 0.14, 2);
  });

  test('a protected database on a preview stage blocks its delete', () => {
    const [finding] = only(
      runCostRules(snapshot({ stage: 'pr-12', databases: [postgres({ deletionProtection: true })] })),
      'preview-database-deletion-protection'
    );
    expect(change(finding).edits[0]?.set).toEqual({ state: 'present', value: false });
    expect(
      only(
        runCostRules(snapshot({ databases: [postgres({ deletionProtection: true })] })),
        'preview-database-deletion-protection'
      )
    ).toEqual([]);
  });
});

describe('investigations', () => {
  test('a load balancer without requests for the whole window', () => {
    const lb = {
      arn: 'arn:aws:elasticloadbalancing:eu-west-1:111111111111:loadbalancer/app/shop-dev/abc',
      metricDimension: 'app/shop-dev/abc',
      kind: 'application' as const,
      createdAt: LONG_AGO
    };
    const metrics = withMetric({}, metricSubjects.loadBalancer(lb.metricDimension), 'requests', series(null));
    const [finding] = only(runCostRules(snapshot({ loadBalancers: [lb], metrics })), 'load-balancer-no-requests');
    expect(finding).toMatchObject({ kind: 'investigate', monthlySavingUsd: null });
    expect(finding?.evidence.facts.monthlyUsd).toBeCloseTo(0.0252 * HOURS_PER_MONTH, 2);
  });

  test('a preview stage untouched for 20 days says what CloudFormation cannot see', () => {
    const [finding] = only(
      runCostRules(snapshot({ stage: 'pr-12', lastInfrastructureChangeAt: '2026-11-11T12:00:00.000Z' })),
      'preview-stage-stale'
    );
    expect(finding?.title).toContain('no infrastructure deploy since 2026-11-11');
    expect(finding?.evidence.summary).toContain('Code-only deploys do not show');
  });

  test('a busy x86 function shows the arm64 difference in its evidence only', () => {
    const fn = {
      resourceName: 'worker',
      resourceType: 'function',
      functionName: 'shop-dev-worker',
      memoryMiB: 1024,
      architecture: 'x86_64' as const
    };
    // 1,000,000 GB-seconds a month.
    const perHour = (1_000_000 * 1000) / HOURS_PER_MONTH;
    const metrics = withMetric({}, metricSubjects.function('shop-dev-worker'), 'durationMs', series(perHour));
    const [finding] = only(runCostRules(snapshot({ functions: [fn], metrics })), 'x86-may-run-on-arm64');
    expect(finding).toMatchObject({ kind: 'investigate', monthlySavingUsd: null });
    expect(Number(finding?.evidence.facts.x86MonthlyUsd) - Number(finding?.evidence.facts.arm64MonthlyUsd)).toBeCloseTo(
      1_000_000 * (0.0000166667 - 0.0000133334),
      1
    );
    expect(finding?.edits?.[0]?.set).toEqual({ state: 'present', value: 'arm64' });
  });
});

describe('log-retention-long', () => {
  const logGroup = {
    logGroupName: '/aws/lambda/shop-dev-worker',
    resourceName: 'worker',
    retentionConfigPath: ['resources', 'worker', 'properties', 'logging', 'retentionDays'],
    retentionDays: 90,
    storedBytes: 100 * 1024 ** 3,
    createdAt: LONG_AGO,
    logClass: 'standard' as const
  };

  test('outside production keeps 14 days, saving the share of stored logs older than that', () => {
    const [finding] = only(runCostRules(snapshot({ logGroups: [logGroup] })), 'log-retention-long');
    const retention = change(finding);
    expect(retention.monthlySavingUsd).toBeCloseTo(100 * 0.03 * (1 - 14 / 90), 2);
    expect(retention.edits[0]?.expect).toEqual([{ state: 'absent' }, { state: 'present', value: 90 }]);
    expect(retention.warnings[0]).toContain('billed when they arrive');
    expect(retention.risk).toBe('none');
  });

  test('a small log group is not worth a finding', () => {
    expect(
      only(runCostRules(snapshot({ logGroups: [{ ...logGroup, storedBytes: 1024 ** 3 }] })), 'log-retention-long')
    ).toEqual([]);
  });
});

test('findings carry only identity, evidence and edits: no field outside the format', () => {
  const findings = runCostRules(
    snapshot({ containerServices: [service()], natGateways: [{ natGatewayId: 'nat-0abc', createdAt: LONG_AGO }] })
  );
  for (const finding of findings) {
    expect(
      Object.keys(finding).every((key) =>
        [
          'ruleId',
          'ruleVersion',
          'key',
          'awsAccountId',
          'region',
          'stackName',
          'stackId',
          'projectName',
          'stage',
          'deploymentVersion',
          'resourceName',
          'resourceType',
          'physicalResourceId',
          'title',
          'evidence',
          'risk',
          'warnings',
          'alternativeGroup',
          'kind',
          'monthlySavingUsd',
          'edits',
          'effects'
        ].includes(key)
      )
    ).toBe(true);
    expect(finding.key.startsWith(`${finding.ruleId}:111111111111:eu-west-1:arn:aws:cloudformation:`)).toBe(true);
  }
  expect(PRICES).toBeDefined();
  expect(TAKEN_AT).toBe('2026-12-01T12:00:00.000Z');
});
