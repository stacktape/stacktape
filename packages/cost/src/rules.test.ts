import { describe, expect, test } from 'bun:test';
import {
  LONG_AGO,
  allOptions,
  postgres,
  productionMain,
  series,
  service,
  snapshot,
  withMetric
} from './__fixtures__/snapshot';
import type { ChangeFinding, Finding } from './findings';
import { COST_RULES, runCostRules, type RunCostRulesOptions } from './rules';
import { metricSubjects, type StageSnapshot } from './snapshot';

const HOURS_PER_MONTH = 720;
const GIB = 1024 ** 3;
const run = (overrides: Partial<StageSnapshot>, options: RunCostRulesOptions = allOptions) =>
  runCostRules(snapshot(overrides), options);
const only = (findings: Finding[], ruleId: string) => findings.filter((finding) => finding.ruleId === ruleId);
const change = (finding: Finding | undefined) => {
  expect(finding?.kind).toBe('change');
  return finding as ChangeFinding;
};
const expectInvestigation = (finding: Finding | undefined) => {
  expect(finding).toMatchObject({ kind: 'investigate', monthlySavingUsd: null });
  expect(finding && 'edits' in finding).toBe(false);
};

const cpuMetrics = (cpu: number | null | ((hour: number) => number | null)) =>
  withMetric({}, metricSubjects.service('api'), 'cpuMaxPercent', series(cpu));

const natMetrics = (id: string, bytesPerHour: number) =>
  withMetric(
    withMetric({}, metricSubjects.natGateway(id), 'bytesFromVpc', series(bytesPerHour / 2)),
    metricSubjects.natGateway(id),
    'bytesFromInternet',
    series(bytesPerHour / 2)
  );

const dbMetrics = (cpu: number, freeGib: number, connections: number) => {
  const subject = metricSubjects.databaseInstance('shop-dev-db');
  return withMetric(
    withMetric(
      withMetric({}, subject, 'cpuMaxPercent', series(cpu)),
      subject,
      'freeableMemoryMinBytes',
      series(freeGib * GIB)
    ),
    subject,
    'connectionsMax',
    series(connections)
  );
};

describe('every rule', () => {
  test('states what it reads, its minimum history, when it prices, when it investigates and when it is silent', () => {
    for (const rule of COST_RULES) {
      expect(rule.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(rule.reads.length).toBeGreaterThan(10);
      expect(rule.investigates.length).toBeGreaterThan(5);
      expect(rule.exclusions.length).toBeGreaterThan(0);
      if (rule.kind === 'investigate') expect(rule.prices).toBe('');
    }
    expect(new Set(COST_RULES.map((rule) => rule.id)).size).toBe(COST_RULES.length);
  });

  test('an empty stage has no findings', () => {
    expect(run({})).toEqual([]);
  });

  test('investigations never carry a figure or an edit', () => {
    const findings = run({
      containerServices: [service()],
      natGateways: [{ natGatewayId: 'nat-1', createdAt: LONG_AGO, managedByStacktape: true }],
      metrics: { ...cpuMetrics(80), ...natMetrics('nat-1', 1024 ** 2) }
    });
    for (const finding of findings.filter((candidate) => candidate.kind === 'investigate'))
      expectInvestigation(finding);
  });
});

describe('stage type (P0-3)', () => {
  test('a stage whose deployed stage type could not be read gets no change allowed only outside production', () => {
    const database = postgres({}, 'db.t4g.micro');
    database.instances[0]!.multiAz = true;
    const findings = run({
      stageType: { type: 'production', source: 'unreadable', detail: 'the deployed config could not be read' },
      containerServices: [service()],
      databases: [database]
    });
    expect(only(findings, 'non-production-multi-az-database')).toEqual([]);
    expect(only(findings, 'non-production-container-on-demand')).toEqual([]);
    expect(only(findings, 'non-production-always-on')).toEqual([]);
  });
});

describe('oversized-fargate-service (P0-7)', () => {
  const prod = { stageType: { type: 'production', source: 'explicit' } } as const;

  test('a quiet task gets less CPU and keeps its memory, priced on CPU alone', () => {
    const [finding] = only(
      run({ ...prod, containerServices: [service()], metrics: cpuMetrics(10) }),
      'oversized-fargate-service'
    );
    const resize = change(finding);
    expect(resize.edits).toEqual([
      {
        resourceName: 'api',
        path: ['resources', 'api', 'properties', 'resources', 'cpu'],
        expect: [{ state: 'present', value: 1 }],
        set: { state: 'present', value: 0.25 },
        stageScoped: true
      }
    ]);
    expect(resize.monthlySavingUsd).toBeCloseTo(0.75 * HOURS_PER_MONTH * 0.04048, 2);
    expect(resize.evidence.summary).toContain('Memory stays as it is');
  });

  test('a sidecar that reserves 512 CPU units keeps the task at 0.5 vCPU at least (reviewer: 0.25 before)', () => {
    // 1 vCPU, 2 GB, 10% peak: 0.25 vCPU would fit the load, but ECS cannot register 256 units for 512 reserved.
    const [finding] = only(
      run({ ...prod, containerServices: [service({ containerCpuUnits: 512 })], metrics: cpuMetrics(10) }),
      'oversized-fargate-service'
    );
    const resize = change(finding);
    expect(resize.edits[0]?.set).toEqual({ state: 'present', value: 0.5 });
    expect(resize.monthlySavingUsd).toBeCloseTo(0.5 * HOURS_PER_MONTH * 0.04048, 2);
    // Reservations of the whole task leave nothing smaller.
    expect(
      only(
        run({ ...prod, containerServices: [service({ containerCpuUnits: 1024 })], metrics: cpuMetrics(10) }),
        'oversized-fargate-service'
      )
    ).toEqual([]);
  });

  test('memory that 0.25 vCPU cannot have keeps the CPU too', () => {
    // 0.25 vCPU allows at most 2 GB; 0.5 vCPU at most 4 GB; 8 GB needs 1 vCPU.
    expect(
      only(
        run({ ...prod, containerServices: [service({ memoryMiB: 8192 })], metrics: cpuMetrics(5) }),
        'oversized-fargate-service'
      )
    ).toEqual([]);
  });

  test.each([
    ['the size history could not be read', { sizeSince: null }],
    ['the containers’ CPU reservations could not be read', { containerCpuUnits: null }],
    ['the size changed 3 days ago (an older revision redeployed counts)', { sizeSince: '2026-11-28T12:00:00.000Z' }],
    ['the service scales', { autoscaling: true, minCount: 1 }],
    ['two tasks share the service average', { desiredCount: 2 }],
    ['it runs on Spot', { capacity: 'fargate-spot' as const }]
  ])('says nothing when %s', (_, overrides) => {
    expect(
      only(
        run({ ...prod, containerServices: [service(overrides)], metrics: cpuMetrics(10) }),
        'oversized-fargate-service'
      )
    ).toEqual([]);
  });

  test('says nothing when a tenth of the hours have no CPU data', () => {
    const metrics = cpuMetrics((hour) => (hour % 10 === 0 ? null : 10));
    expect(only(run({ ...prod, containerServices: [service()], metrics }), 'oversized-fargate-service')).toEqual([]);
  });

  test('says nothing when the CPU metric could not be read', () => {
    expect(only(run({ ...prod, containerServices: [service()] }), 'oversized-fargate-service')).toEqual([]);
  });
});

describe('non-production-container-on-demand (P1-3)', () => {
  test('proposes Spot outside production without guessing a Spot price', () => {
    const spot = change(only(run({ containerServices: [service()] }), 'non-production-container-on-demand')[0]);
    expect(spot.monthlySavingUsd).toBeNull();
    expect(spot.edits[0]?.set).toEqual({ state: 'present', value: true });
    expect(spot.warnings.join(' ')).toContain('two minutes');
  });

  test('a stage that is non-production only by its name says so and how to correct it (accepted P0-3)', () => {
    const byName = change(
      only(
        run({ stageType: { type: 'non-production', source: 'name' }, containerServices: [service()] }),
        'non-production-container-on-demand'
      )[0]
    );
    expect(byName.evidence.summary).toContain(
      'This stage is treated as non-production because of its name; set `stageType` if that is wrong.'
    );
    const explicit = change(
      only(
        run({ stageType: { type: 'non-production', source: 'explicit' }, containerServices: [service()] }),
        'non-production-container-on-demand'
      )[0]
    );
    expect(explicit.evidence.summary).not.toContain('because of its name');
  });

  test('a config that does not accept useSpotInstances gets nothing', () => {
    expect(
      only(run({ containerServices: [service()] }, { supportsEdit: () => false }), 'non-production-container-on-demand')
    ).toEqual([]);
  });

  test.each([
    ['a stage called main', { ...productionMain, containerServices: [service()] }],
    ['gradual deployments', { containerServices: [service({ deploymentController: 'code-deploy' })] }],
    ['arm64', { containerServices: [service({ architecture: 'arm64' })] }]
  ])('says nothing for %s', (_, overrides) => {
    expect(only(run(overrides), 'non-production-container-on-demand')).toEqual([]);
  });
});

/** A config that accepts `sleep` only as `{ whenIdle: true }`. */
const whenIdleOnly = (probe: { path: Array<string | number>; value: unknown }) =>
  probe.path[0] !== 'sleep' || JSON.stringify(probe.value) === JSON.stringify({ whenIdle: true });

describe('non-production-always-on (P0-4, P1-3)', () => {
  const lb = {
    resourceName: 'web',
    resourceType: 'application-load-balancer',
    arn: 'arn:aws:elasticloadbalancing:eu-west-1:111111111111:loadbalancer/app/shop-dev/abc',
    metricDimension: 'app/shop-dev/abc',
    kind: 'application' as const,
    createdAt: LONG_AGO
  };
  const api = { resourceName: 'api', apiId: 'api1', createdAt: LONG_AGO };
  /** 400 requests an hour on weekdays 08:00–17:59 UTC, 12 an hour (an uptime check) otherwise. */
  const officeHours = series((_, at) => {
    const weekday = at.getUTCDay() >= 1 && at.getUTCDay() <= 5;
    return weekday && at.getUTCHours() >= 8 && at.getUTCHours() <= 17 ? 400 : 12;
  });
  const lbMetrics = (requests = officeHours) => {
    const subject = metricSubjects.loadBalancer(lb.metricDimension);
    let metrics = withMetric({}, subject, 'requests', requests);
    for (const metric of ['redirects', 'fixedResponses', 'loadBalancer4xx', 'loadBalancer5xx'] as const) {
      metrics = withMetric(metrics, subject, metric, series(null));
    }
    return metrics;
  };
  const stage = (overrides: Partial<StageSnapshot> = {}) => ({
    containerServices: [service()],
    loadBalancers: [lb],
    metrics: lbMetrics(),
    ...overrides
  });
  const sleepOf = (findings: Finding[]) => only(findings, 'non-production-always-on');

  test('with every entry point measured and nothing working in the background, it prices awake hours', () => {
    const sleep = change(sleepOf(run(stage()))[0]);
    expect(sleep.edits[0]?.set).toEqual({
      state: 'present',
      value: { awakeHours: { timezone: 'UTC', days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '07:00', to: '19:00' } }
    });
    const awake = (5 * 12) / 168;
    const stoppable = HOURS_PER_MONTH * (0.04048 + 2 * 0.004445);
    const runs = (HOURS_PER_MONTH * 60) / 5;
    const check = runs * 0.125 * 0.0000166667 + runs * 0.0000002;
    expect(sleep.monthlySavingUsd).toBeCloseTo(stoppable * (1 - awake) - check, 2);
  });

  test('an entry point discovery could have missed leaves it an investigation (reviewer: $31.52 with ALB discovery denied)', () => {
    // The load balancer could not be described, so only the API is left, with 150 requests at noon.
    const noon = series((_, at) => (at.getUTCHours() === 12 ? 150 : 0));
    const [finding] = sleepOf(
      run(
        stage({
          loadBalancers: [],
          httpApis: [api],
          entryPointGaps: ['a load balancer could not be read'],
          metrics: withMetric({}, metricSubjects.httpApi('api1'), 'requests', noon)
        })
      )
    );
    expectInvestigation(finding);
    expect(finding?.evidence.coverage).toBe(0);
    expect(finding?.evidence.summary).toContain('may have missed an entry point: a load balancer could not be read');
  });

  test('a second API whose requests could not be read leaves it an investigation (reviewer: $31.52 before)', () => {
    // 150 noon requests a day on the measured API; the unread one may serve night traffic.
    const noon = series((_, at) => (at.getUTCHours() === 12 ? 150 : 0));
    const metrics = withMetric({}, metricSubjects.httpApi('api1'), 'requests', noon);
    const findings = sleepOf(
      run(
        stage({
          loadBalancers: [],
          httpApis: [api, { resourceName: 'night', apiId: 'api2', createdAt: LONG_AGO }],
          metrics
        })
      )
    );
    expectInvestigation(findings[0]);
    expect(findings[0]?.evidence.summary).toContain('requests of night could not be read completely');
  });

  test('a queue worker that can be busy overnight leaves it an investigation', () => {
    const [finding] = sleepOf(run(stage({ backgroundWork: ['emails'] })));
    expectInvestigation(finding);
    expect(finding?.evidence.summary).toContain('emails can work without a request');
  });

  test('30 genuine requests an hour above an idle background keep those hours awake', () => {
    // Weekends are idle (0); weekday nights carry 30 real requests. The quiet limit is 0 + 2, so weekday nights count
    // as used: the stage stays awake all weekday and sleeps only at weekends.
    const busyNights = series((_, at) => {
      if (at.getUTCDay() === 0 || at.getUTCDay() === 6) return 0;
      return at.getUTCHours() >= 8 && at.getUTCHours() <= 17 ? 400 : 30;
    });
    const sleep = change(sleepOf(run(stage({ metrics: lbMetrics(busyNights) })))[0]);
    expect(sleep.edits[0]?.set).toEqual({
      state: 'present',
      value: { awakeHours: { timezone: 'UTC', days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '00:00', to: '24:00' } }
    });
  });

  test('requests in every hour above the background mean it is used around the clock', () => {
    const busy = series((_, at) =>
      at.getUTCHours() >= 8 && at.getUTCHours() <= 17 ? 400 : 30 + (at.getUTCHours() % 2) * 10
    );
    expect(sleepOf(run(stage({ metrics: lbMetrics(busy) })))).toEqual([]);
  });

  test('a new endpoint on an old stack counts only from its own creation', () => {
    const young = { ...lb, createdAt: '2026-11-28T12:00:00.000Z' };
    const [finding] = sleepOf(run(stage({ loadBalancers: [young] })));
    expectInvestigation(finding);
    expect(finding?.evidence.summary).toContain('less than a week of requests');
  });

  test('a CLI whose config does not accept sleep offers no edit and no figure', () => {
    const [finding] = sleepOf(run(stage(), { supportsEdit: (probe) => probe.path[0] !== 'sleep' }));
    expectInvestigation(finding);
    expect(finding?.evidence.summary).toContain('cannot configure sleep');
  });

  test('a config that accepts only `sleep.whenIdle` does not enable an `awakeHours` edit (reviewer P1-3)', () => {
    const [finding] = sleepOf(run(stage(), { supportsEdit: whenIdleOnly }));
    expectInvestigation(finding);
    expect(finding?.evidence.summary).toContain('cannot configure sleep with awake hours');
  });

  test('a stage named main counts as production and gets nothing', () => {
    expect(sleepOf(run(stage(productionMain)))).toEqual([]);
  });
});

describe('nat-gateway-low-traffic (P0-5, P0-6)', () => {
  const managed = { natGatewayId: 'nat-1', createdAt: LONG_AGO, managedByStacktape: true };

  test('quiet Stacktape gateways are an investigation with the replacement’s list price in the evidence', () => {
    const [finding] = only(
      run({ natGateways: [managed], metrics: natMetrics('nat-1', 0.1 * GIB) }),
      'nat-gateway-low-traffic'
    );
    expectInvestigation(finding);
    expect(finding?.evidence.facts.gatewaysMonthlyUsd).toBeCloseTo(
      HOURS_PER_MONTH * (0.048 + 0.005) + 0.1 * HOURS_PER_MONTH * 0.048,
      1
    );
    expect(finding?.evidence.facts.instanceWithAddressMonthlyUsd).toBeCloseTo(HOURS_PER_MONTH * (0.0046 + 0.005), 2);
    expect(finding?.warnings.join(' ')).toContain('no limit on its connections');
  });

  test('with its peak metrics unreadable the note does not claim full coverage (reviewer P2)', () => {
    const [partial] = only(
      run({ natGateways: [managed], metrics: natMetrics('nat-1', 0.1 * GIB) }),
      'nat-gateway-low-traffic'
    );
    expect(partial?.evidence.coverage).toBe(0.5);
    expect(partial?.evidence.summary).toContain('could not be read');
    const subject = metricSubjects.natGateway('nat-1');
    const complete = withMetric(
      withMetric(natMetrics('nat-1', 0.1 * GIB), subject, 'peakBytesPerSecond', series(1000)),
      subject,
      'activeConnectionsMax',
      series(5)
    );
    const [full] = only(run({ natGateways: [managed], metrics: complete }), 'nat-gateway-low-traffic');
    expect(full?.evidence.coverage).toBe(1);
    expect(full?.evidence.summary).not.toContain('could not be read');
  });

  test('a gateway declared by hand in the template is never proposed for replacement', () => {
    const custom = { natGatewayId: 'nat-2', createdAt: LONG_AGO, managedByStacktape: false };
    expect(only(run({ natGateways: [custom], metrics: natMetrics('nat-2', 0) }), 'nat-gateway-low-traffic')).toEqual(
      []
    );
  });

  test('unread NAT metrics are unknown, not idle (reviewer: $31.68 from two empty series before)', () => {
    expect(only(run({ natGateways: [managed] }), 'nat-gateway-low-traffic')).toEqual([]);
  });
});

describe('databases (P0-8, P1-2, P1-8)', () => {
  test('a database that fits the next smaller class is an investigation that names the unchecked I/O limits', () => {
    const [finding] = only(
      run({ ...productionMain, databases: [postgres()], metrics: dbMetrics(10, 12, 20) }),
      'oversized-database'
    );
    expectInvestigation(finding);
    expect(finding?.warnings[0]).toContain('storage throughput and IOPS');
    // No monthly difference anywhere: the smaller class may not sustain the I/O (reviewer P2).
    expect(Object.keys(finding?.evidence.facts ?? {}).join()).not.toContain('Usd');
    expect([finding?.title, finding?.evidence.summary, ...(finding?.warnings ?? [])].join(' ')).not.toMatch(/\$\d/);
    // `autoResize` is not in this CLI's config, so it is not suggested.
    expect(
      only(
        run(
          { ...productionMain, databases: [postgres()], metrics: dbMetrics(10, 12, 20) },
          { supportsEdit: () => false }
        ),
        'oversized-database'
      )[0]?.warnings.join(' ')
    ).not.toContain('autoResize');
  });

  test('RDS events that could not be read completely leave the class history unknown', () => {
    const database = postgres();
    database.instances[0]!.classSince = null;
    expect(only(run({ databases: [database], metrics: dbMetrics(10, 12, 20) }), 'oversized-database')).toEqual([]);
  });

  test('removing a standby is priced from the Multi-AZ and Single-AZ rates of instance and storage', () => {
    const database = postgres({}, 'db.t4g.micro');
    database.instances[0]!.multiAz = true;
    const standby = change(only(run({ databases: [database] }), 'non-production-multi-az-database')[0]);
    expect(standby.monthlySavingUsd).toBeCloseTo((0.034 - 0.017) * HOURS_PER_MONTH + 20 * (0.254 - 0.127), 2);
  });

  test('an Aurora I/O-Optimized cluster gets no break-even from standard rates', () => {
    const aurora = postgres(
      { kind: 'aurora', engineType: 'aurora-postgresql', auroraStorage: 'io-optimized' },
      'db.r6g.large'
    );
    aurora.instances[0]!.storage = null;
    const metrics = withMetric({}, metricSubjects.databaseInstance('shop-dev-db'), 'cpuMaxPercent', series(20));
    expect(only(run({ databases: [aurora], metrics }), 'aurora-serverless-v2-candidate')).toEqual([]);
    const standard = { ...aurora, auroraStorage: 'standard' as const };
    const [finding] = only(run({ databases: [standard], metrics }), 'aurora-serverless-v2-candidate');
    expect(finding?.evidence.facts.breakEvenAcu).toBeCloseTo(0.32 / 0.14, 2);
  });
});

describe('previews need a trusted source (P1-5)', () => {
  const protectedDb = postgres({ deletionProtection: true });

  test('a name with "preview" or "pr" is not enough', () => {
    for (const stage of ['customer-preview', 'pr-12']) {
      const findings = run({ stage, databases: [protectedDb], lastInfrastructureChangeAt: '2026-11-01T00:00:00.000Z' });
      expect(only(findings, 'preview-database-deletion-protection')).toEqual([]);
      expect(only(findings, 'preview-stage-stale')).toEqual([]);
    }
  });

  test('a trusted preview gets investigations, never an edit that drops the protection', () => {
    const findings = run({
      stage: 'pr-12',
      preview: true,
      databases: [protectedDb],
      lastInfrastructureChangeAt: '2026-11-01T00:00:00.000Z'
    });
    expectInvestigation(only(findings, 'preview-database-deletion-protection')[0]);
    expectInvestigation(only(findings, 'preview-stage-stale')[0]);
  });
});

const counted = (dimension: string, redirects: number | null, loadBalancer4xx: number | null = null) => {
  const subject = metricSubjects.loadBalancer(dimension);
  let metrics = withMetric({}, subject, 'requests', series(null));
  metrics = withMetric(metrics, subject, 'redirects', series(redirects));
  metrics = withMetric(metrics, subject, 'fixedResponses', series(null));
  metrics = withMetric(metrics, subject, 'loadBalancer4xx', series(loadBalancer4xx));
  return withMetric(metrics, subject, 'loadBalancer5xx', series(null));
};

describe('load-balancer-no-requests (P1-6, P1-7)', () => {
  const albs = ['a', 'b'].map((name) => ({
    arn: `arn:aws:elasticloadbalancing:eu-west-1:111111111111:loadbalancer/app/${name}/1`,
    metricDimension: `app/${name}/1`,
    kind: 'application' as const,
    createdAt: LONG_AGO
  }));

  test('two load balancers no resource owns get findings with their own keys', () => {
    const findings = only(
      run({ loadBalancers: albs, metrics: { ...counted('app/a/1', null), ...counted('app/b/1', null) } }),
      'load-balancer-no-requests'
    );
    expect(findings).toHaveLength(2);
    expect(new Set(findings.map((finding) => finding.key)).size).toBe(2);
  });

  test('a redirect-only load balancer is not idle', () => {
    expect(
      only(run({ loadBalancers: [albs[0]!], metrics: counted('app/a/1', 50) }), 'load-balancer-no-requests')
    ).toEqual([]);
  });

  test('a load balancer that only answers 401 from its authentication is not idle (reviewer P1-6)', () => {
    expect(
      only(run({ loadBalancers: [albs[0]!], metrics: counted('app/a/1', null, 40) }), 'load-balancer-no-requests')
    ).toEqual([]);
  });

  test('two load balancers of one owner get their own keys (reviewer P1-7)', () => {
    const owner = { resourceName: 'web', resourceType: 'web-service' };
    const owned = [Object.assign({}, albs[0], owner), Object.assign({}, albs[1], owner)];
    const findings = only(
      run({ loadBalancers: owned, metrics: { ...counted('app/a/1', null), ...counted('app/b/1', null) } }),
      'load-balancer-no-requests'
    );
    expect(findings).toHaveLength(2);
    expect(new Set(findings.map((finding) => finding.key)).size).toBe(2);
  });
});

describe('log-retention-long (P0-9)', () => {
  test('is an investigation without a figure, never called safe', () => {
    const logGroup = {
      logGroupName: '/aws/lambda/shop-dev-worker',
      resourceName: 'worker',
      retentionConfigPath: ['resources', 'worker', 'properties', 'logging', 'retentionDays'],
      retentionDays: 90,
      storedBytes: 100 * GIB,
      createdAt: '2026-08-31T00:00:00.000Z',
      logClass: 'standard' as const
    };
    const [finding] = only(run({ logGroups: [logGroup] }), 'log-retention-long');
    expectInvestigation(finding);
    expect(finding?.risk).toBe('needs-approval');
    expect(finding?.warnings[0]).toContain('deletes older logs for good');
  });
});

describe('x86-may-run-on-arm64 (P1-4)', () => {
  test('a busy x86 function gets an investigation with the difference in its evidence, and no edit for any stage', () => {
    const fn = {
      resourceName: 'worker',
      resourceType: 'function',
      functionName: 'shop-dev-worker',
      memoryMiB: 1024,
      architecture: 'x86_64' as const
    };
    const perHour = (1_000_000 * 1000) / HOURS_PER_MONTH;
    const metrics = withMetric(
      withMetric({}, metricSubjects.function('shop-dev-worker'), 'durationMs', series(perHour)),
      metricSubjects.function('shop-dev-worker'),
      'invocations',
      series(10)
    );
    const [finding] = only(run({ functions: [fn], metrics }), 'x86-may-run-on-arm64');
    expectInvestigation(finding);
    expect(finding?.title).not.toContain('$');
  });
});
