import { describe, expect, test } from 'bun:test';
import { natInstancesMonthlyUsage } from '@stacktape/config/instance-footprint';
import {
  LONG_AGO,
  PRICES,
  allOptions,
  postgres,
  productionMain,
  series,
  service,
  snapshot,
  withMetric
} from './__fixtures__/snapshot';
import type { ChangeFinding, Finding } from './findings';
import { COST_RULES, type HistorySkip, runCostRules, type RunCostRulesOptions } from './rules';
import { metricSubjects, type StageSnapshot } from './snapshot';
import { awakeHoursShare } from './sleep-plan';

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
      expect(rule.label.length).toBeGreaterThan(5);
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

describe('rules with too little history', () => {
  test('say which rule stayed silent, what it needs and what the stage or resource has', () => {
    // A stage deployed two hours ago whose service changed size 3 days into a week-old stack would be the same; here
    // the stage is new and its database is as old as the stage.
    const fresh = '2026-12-01T10:00:00.000Z';
    const skips: HistorySkip[] = [];
    const findings = run(
      {
        stackCreatedAt: fresh,
        containerServices: [service({ createdAt: fresh, sizeSince: fresh })],
        databases: [
          postgres({
            instances: [{ ...postgres().instances[0]!, createdAt: fresh, classSince: fresh }]
          })
        ],
        natGateways: [{ natGatewayId: 'nat-1', createdAt: fresh, managedByStacktape: true }]
      },
      { ...allOptions, onTooLittleHistory: (skip) => skips.push(skip) }
    );
    expect(findings.filter((finding) => finding.ruleId.startsWith('oversized'))).toEqual([]);
    expect(skips).toEqual(
      expect.arrayContaining([
        { ruleId: 'oversized-database', label: 'oversized database', minimumDays: 7, observedDays: 0 },
        { ruleId: 'oversized-fargate-service', label: 'oversized Fargate service', minimumDays: 7, observedDays: 0 },
        {
          ruleId: 'nat-gateway-low-traffic',
          label: 'NAT gateway with little traffic',
          minimumDays: 7,
          observedDays: 0
        },
        {
          ruleId: 'non-production-always-on',
          label: 'non-production stage that runs all day',
          minimumDays: 7,
          observedDays: 0
        }
      ])
    );
  });

  test('name the resource when it is younger than the stage, and nothing when the history is long enough', () => {
    const skips: HistorySkip[] = [];
    run(
      {
        databases: [postgres({ instances: [{ ...postgres().instances[0]!, classSince: '2026-11-28T12:00:00.000Z' }] })]
      },
      { ...allOptions, onTooLittleHistory: (skip) => skips.push(skip) }
    );
    expect(skips).toEqual([
      { ruleId: 'oversized-database', label: 'oversized database', minimumDays: 7, observedDays: 3, resourceName: 'db' }
    ]);
    const none: HistorySkip[] = [];
    run({ databases: [postgres()] }, { ...allOptions, onTooLittleHistory: (skip) => none.push(skip) });
    expect(none).toEqual([]);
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
    // AWS's price files list no Fargate Spot rate: the only ceiling is AWS's own "up to 70%".
    expect(spot.savingUpTo).toEqual({ basis: 'aws-stated-maximum', percent: 70 });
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
  probe.path[1] !== 'sleep' || JSON.stringify(probe.value) === JSON.stringify({ whenIdle: true });
const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'];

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
    expect(sleep.edits[0]).toMatchObject({ path: ['stackConfig', 'sleep'], expect: [{ state: 'absent' }] });
    expect(sleep.edits[0]?.set).toEqual({
      state: 'present',
      value: { awakeHours: { timezone: 'UTC', days: WEEKDAYS, from: '07:00', to: '19:00' } }
    });
    // 12 awake hours on 5 days, each with 8 minutes of waking before them and 2 of going to sleep after them.
    const awake = (5 * (12 + 10 / 60)) / 168;
    const stoppable = HOURS_PER_MONTH * (0.04048 + 2 * 0.004445);
    const runs = (HOURS_PER_MONTH * 60) / 5;
    // The deployed check has 256 MB; WakeSeconds publishes once a wake, so it bills about 5 × 30/7 hours a month.
    const check = runs * 0.25 * 0.0000166667 + runs * 0.0000002;
    const metrics = (0.3 * (5 * 30)) / 7 / HOURS_PER_MONTH;
    expect(sleep.monthlySavingUsd).toBeCloseTo(stoppable * (1 - awake) - check - metrics, 2);
    const added = Object.fromEntries(
      sleep.effects.flatMap((effect) => (effect.kind === 'add-line' ? [[effect.line.id, effect.line]] : []))
    );
    // Astra P0 10: the check runs at 256 MB, and only WakeSeconds bills, in the hours it publishes.
    expect(added['sleep:stage-check']?.quantityPerMonth).toBeCloseTo(2160, 6);
    const metricLine = added['sleep:metrics'];
    expect((metricLine?.quantityPerMonth ?? 0) * (metricLine?.unitPriceUsd ?? 0)).toBeCloseTo(0.0089, 4);
    expect(sleep.warnings.join(' ')).toContain('costs less, not nothing');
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
      value: { awakeHours: { timezone: 'UTC', days: WEEKDAYS, from: '00:00', to: '24:00' } }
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
    const [finding] = sleepOf(run(stage(), { supportsEdit: (probe) => probe.path[1] !== 'sleep' }));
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

  test('sleep also stops the database and the bastion; storage keeps billing', () => {
    const findings = sleepOf(
      run(
        stage({
          databases: [postgres({}, 'db.t4g.micro')],
          bastions: [{ resourceName: 'jump', instanceTypes: ['t3.micro'] }]
        })
      )
    );
    const sleep = change(findings[0]);
    const stopped = new Set(
      sleep.effects.flatMap((effect) => (effect.kind === 'scale-quantity' ? [effect.lineId] : []))
    );
    expect([...stopped].toSorted()).toEqual([
      'api:fargate-memory',
      'api:fargate-vcpu',
      'db:instance:shop-dev-db',
      'jump:bastion:0',
      'jump:bastion:0:public-ip',
      'jump:bastion:0:root-volume'
    ]);
    expect(sleep.warnings.join(' ')).toContain('20 GB gp3 storage of db');
    expect(sleep.warnings).toContain(
      'AWS starts a stopped database again after 7 days. Sleep stops it again at its next check, within about 5 minutes.'
    );
  });

  test('a service on EC2 keeps the database it connects to awake, so it is not in the figure', () => {
    const ec2 = service({
      resourceName: 'legacy',
      serviceName: 'legacy',
      capacity: 'ec2',
      cpuVcpu: null,
      memoryMiB: null
    });
    const sleep = change(
      sleepOf(
        run(
          stage({
            containerServices: [service(), ec2],
            databases: [postgres()],
            connections: { connectTo: { api: [], legacy: ['db'], db: [] }, keepAwake: [] }
          })
        )
      )[0]
    );
    expect(sleep.effects.some((effect) => effect.kind === 'scale-quantity' && effect.lineId.startsWith('db:'))).toBe(
      false
    );
    expect(sleep.warnings.join(' ')).toContain('db (`legacy`, which is kept awake, connects to it');
    expect(sleep.warnings.join(' ')).not.toContain('7 days');
  });

  test('a database with a read replica in another stack keeps running, and with nothing else to stop there is no saving (Astra P0 1)', () => {
    // An HTTP API in front, nothing on Fargate: the database is the only capacity sleep could stop.
    const noon = series((_, at) =>
      at.getUTCDay() >= 1 && at.getUTCDay() <= 5 && at.getUTCHours() >= 8 && at.getUTCHours() < 18 ? 400 : 0
    );
    const database = { ...postgres({}, 'db.t4g.medium'), cannotStop: 'it has read replicas' };
    const findings = sleepOf(
      run(
        stage({
          containerServices: [],
          loadBalancers: [],
          httpApis: [api],
          databases: [database],
          metrics: withMetric({}, metricSubjects.httpApi('api1'), 'requests', noon)
        })
      )
    );
    expect(findings).toEqual([]);
  });

  test('a Fargate workload an EC2 service connects to stays awake, so it is not in the figure (Astra P0 2)', () => {
    const ec2 = service({ resourceName: 'web', serviceName: 'web', capacity: 'ec2', cpuVcpu: null, memoryMiB: null });
    const worker = service({ resourceName: 'jobs', serviceName: 'jobs', publicIp: true });
    const findings = sleepOf(
      run(
        stage({
          containerServices: [ec2, worker],
          connections: { connectTo: { web: ['jobs'], jobs: [] }, keepAwake: [] }
        })
      )
    );
    // Before: $24.25 for the three Fargate charges of `jobs`. Nothing else stops, so nothing is offered.
    expect(findings).toEqual([]);
  });

  test('a missing price for anything sleep stops leaves no figure (Astra P0 7)', () => {
    const { 'ECS-cpu-AMD64-Linux': _cpu, ...prices } = PRICES;
    const [finding] = sleepOf(run(stage({ containerServices: [service({ publicIp: true })], prices })));
    expectInvestigation(finding);
    expect(finding?.evidence.summary).toContain('a price of api:fargate-vcpu is not in the price list');
  });

  test('task registrations scale with the awake hours; the hosted zone keeps billing (Astra P0 6)', () => {
    const sleep = change(sleepOf(run(stage({ containerServices: [service({ serviceDiscovery: 'cloud-map' })] })))[0]);
    const scaled = sleep.effects.flatMap((effect) => (effect.kind === 'scale-quantity' ? [effect.lineId] : []));
    expect(scaled).toContain('api:cloud-map');
    expect(scaled).not.toContain('service-discovery:hosted-zone');
    expect(sleep.warnings.join(' ')).toContain('Route 53 hosted zone');
  });

  test('a stage whose deployed config was not read gets no sleep figure', () => {
    expect(sleepOf(run(stage({ connections: null })))).toEqual([]);
  });

  test('a stage that already sleeps, or a region without sleep, gets nothing', () => {
    expect(sleepOf(run(stage({ sleepConfigured: true })))).toEqual([]);
    expect(sleepOf(run(stage({ region: 'me-south-1' })))).toEqual([]);
  });
});

const gateway = (natGatewayId: string, managedByStacktape = true) => ({
  natGatewayId,
  createdAt: LONG_AGO,
  managedByStacktape
});

describe('nat-gateway-low-traffic (P0-5, P0-6)', () => {
  /** Byte counts of each gateway, and its peaks when given. */
  const natStage = (
    ids: string[],
    { bytesPerHour = 0.1 * GIB, peakBytesPerSecond = 50_000, connections = 40 } = {},
    withPeaks = true
  ) => {
    let metrics = {};
    for (const id of ids) {
      metrics = Object.assign(metrics, natMetrics(id, bytesPerHour));
      if (!withPeaks) continue;
      const subject = metricSubjects.natGateway(id);
      metrics = withMetric(metrics, subject, 'peakBytesPerSecond', series(peakBytesPerSecond));
      metrics = withMetric(metrics, subject, 'activeConnectionsMax', series(connections));
    }
    return { natGateways: ids.map((id) => gateway(id)), metrics };
  };
  const natOf = (findings: Finding[]) => only(findings, 'nat-gateway-low-traffic');

  test('two quiet gateways whose peaks fit a t4g.nano are priced as ha-ec2, with disks and the failover check', () => {
    const nat = change(natOf(run(natStage(['nat-1', 'nat-2'])))[0]);
    expect(nat.edits).toEqual([
      {
        path: ['stackConfig', 'nat'],
        expect: [
          { state: 'absent' },
          { state: 'present', value: 'gateway' },
          { state: 'present', value: { type: 'gateway' } },
          { state: 'present', value: { type: 'gateway', availabilityZones: 2 } }
        ],
        set: { state: 'present', value: 'ha-ec2' },
        stageScoped: true
      }
    ]);
    const gateways = 2 * (HOURS_PER_MONTH * (0.048 + 0.005) + 0.1 * HOURS_PER_MONTH * 0.048);
    const instances = 2 * HOURS_PER_MONTH * (0.0046 + 0.005) + 2 * 8 * 0.088;
    const probe = HOURS_PER_MONTH * 60 * (2 * 0.0000166667 + 0.0000002);
    expect(nat.monthlySavingUsd).toBeCloseTo(gateways - instances - probe, 2);
    expect(nat.evidence.facts).toMatchObject({ natGateways: 2, peakActiveConnections: 40, peakMbps: 0.4 });
    expect(nat.warnings.join(' ')).toContain('new IP addresses');
    // Astra P1 2: a gateway's peak is a CloudWatch period's, so shorter bursts are not visible.
    expect(nat.warnings.join(' ')).toContain('bursts shorter than a period are not visible');
    // Astra P0 8: the same quantities the deploy estimate prices for `ha-ec2`.
    const usage = natInstancesMonthlyUsage({ type: 'ha-ec2', zones: 2, hoursPerMonth: HOURS_PER_MONTH });
    const added = Object.fromEntries(
      nat.effects.flatMap((effect) =>
        effect.kind === 'add-line' ? [[effect.line.id, effect.line.quantityPerMonth]] : []
      )
    );
    expect(added).toEqual({
      'nat-instance:proposed': usage.instanceHours,
      'nat-instance:proposed:public-ip': usage.publicIpHours,
      'nat-instance:proposed:volume': usage.rootVolumeGb,
      'nat-instance:proposed:failover-check': usage.failoverCheck!.gbSeconds,
      'nat-instance:proposed:failover-check-requests': usage.failoverCheck!.runs
    });
  });

  test('three gateways become three NAT instances', () => {
    const nat = change(natOf(run(natStage(['nat-1', 'nat-2', 'nat-3'])))[0]);
    expect(nat.edits[0]?.set).toEqual({ state: 'present', value: { type: 'ha-ec2', availabilityZones: 3 } });
    expect(nat.edits[0]?.expect).toEqual([{ state: 'present', value: { type: 'gateway', availabilityZones: 3 } }]);
  });

  test('without its peaks a gateway stays worth a look, with no figure and no claim of full coverage', () => {
    const [finding] = natOf(run(natStage(['nat-1', 'nat-2'], {}, false)));
    expectInvestigation(finding);
    expect(finding?.evidence.coverage).toBe(0);
    expect(finding?.evidence.summary).toContain('could not be read for every hour');
  });

  test('a busy hour above half the baseline of a t4g.nano leaves it worth a look', () => {
    // 10 GB in an hour is about 24 Mbit/s on average, above 16 Mbit/s.
    const [finding] = natOf(run(natStage(['nat-1', 'nat-2'], { bytesPerHour: 10 * GIB })));
    expectInvestigation(finding);
    expect(finding?.evidence.summary).toContain('more than half the 32 Mbit/s');
  });

  test('more connections than half the connection table of a t4g.nano leave it worth a look', () => {
    const [finding] = natOf(run(natStage(['nat-1', 'nat-2'], { connections: 70_000 })));
    expectInvestigation(finding);
    expect(finding?.evidence.summary).toContain('65,536 connections');
  });

  test('a gateway declared by hand in the template is never proposed for replacement', () => {
    expect(natOf(run({ natGateways: [gateway('nat-2', false)], metrics: natMetrics('nat-2', 0) }))).toEqual([]);
  });

  test('unread NAT metrics are unknown, not idle (reviewer: $31.68 from two empty series before)', () => {
    expect(natOf(run({ natGateways: [gateway('nat-1')] }))).toEqual([]);
  });
});

/** What decides a smaller class: CPU averages, storage throughput (MB/s) and IOPS, read and write together. */
const storageMetrics = (metrics: ReturnType<typeof dbMetrics>, { cpuAvg = 5, throughputMBps = 2, iops = 100 } = {}) => {
  const subject = metricSubjects.databaseInstance('shop-dev-db');
  let result = withMetric(metrics, subject, 'cpuAvgPercent', series(cpuAvg));
  result = withMetric(result, subject, 'readThroughputMaxBytes', series((throughputMBps / 2) * 1_000_000));
  result = withMetric(result, subject, 'writeThroughputMaxBytes', series((throughputMBps / 2) * 1_000_000));
  result = withMetric(result, subject, 'readIopsMax', series(iops / 2));
  return withMetric(result, subject, 'writeIopsMax', series(iops / 2));
};
/** Recorded from DescribeInstanceTypes (eu-west-1, 2 Dec 2026): the EBS-optimized baseline of each EC2 equivalent. */
const EBS = {
  'db.m6g.xlarge': { throughputMBps: 148.5, iops: 6000 },
  'db.m6g.large': { throughputMBps: 78.75, iops: 3600 },
  'db.t4g.small': { throughputMBps: 21.75, iops: 1000 },
  'db.t4g.micro': { throughputMBps: 10.875, iops: 500 }
} as const;
const smaller = (instanceClass: keyof typeof EBS | 'db.m6g.medium', orderable = true) => ({
  instanceClass,
  orderable,
  ebsBaseline: instanceClass === 'db.m6g.medium' ? null : EBS[instanceClass]
});
const withClasses = (instanceClass: string, classes: ReturnType<typeof smaller>[]) => {
  const database = postgres({}, instanceClass);
  database.instances[0]!.smallerClasses = classes;
  return database;
};

/** A Multi-AZ database on a stage that already sleeps (review P1 6). */
const sleeping = (existingSleep: StageSnapshot['existingSleep'], keepAwake: string[] = []) => {
  const database = postgres({}, 'db.t4g.micro');
  database.instances[0]!.multiAz = true;
  return {
    databases: [database],
    sleepConfigured: true,
    ...(existingSleep ? { existingSleep } : {}),
    connections: { connectTo: { db: [] }, keepAwake }
  };
};

describe('databases (P0-8, P1-2, P1-8)', () => {
  const dbOf = (findings: Finding[]) => only(findings, 'oversized-database');

  test('without its smaller classes read, a database that fits the next one is an investigation that names the unchecked I/O limits', () => {
    const [finding] = dbOf(run({ ...productionMain, databases: [postgres()], metrics: dbMetrics(10, 12, 20) }));
    expectInvestigation(finding);
    expect(finding?.warnings[0]).toContain('storage throughput and IOPS');
    // No monthly difference anywhere: the smaller class may not sustain the I/O (reviewer P2).
    expect(Object.keys(finding?.evidence.facts ?? {}).join()).not.toContain('Usd');
    expect([finding?.title, finding?.evidence.summary, ...(finding?.warnings ?? [])].join(' ')).not.toMatch(/\$\d/);
  });

  test('a quiet db.m6g.2xlarge moves to the smallest class that keeps every limit, in production too', () => {
    const database = withClasses('db.m6g.2xlarge', [
      smaller('db.m6g.xlarge'),
      smaller('db.m6g.large'),
      smaller('db.m6g.medium', false)
    ]);
    const db = change(
      dbOf(run({ ...productionMain, databases: [database], metrics: storageMetrics(dbMetrics(5, 28, 20)) }))[0]
    );
    expect(db.title).toBe('Move the database db from db.m6g.2xlarge to db.m6g.large.');
    expect(db.edits).toEqual([
      {
        resourceName: 'db',
        path: ['resources', 'db', 'properties', 'engine', 'properties', 'primaryInstance', 'instanceSize'],
        expect: [{ state: 'present', value: 'db.m6g.2xlarge' }],
        set: { state: 'present', value: 'db.m6g.large' },
        stageScoped: true
      }
    ]);
    expect(db.effects).toEqual([
      {
        kind: 'set-unit-price',
        lineId: 'db:instance:shop-dev-db',
        unitPriceUsd: 0.17,
        productName: 'RDS-instance-db.m6g.large-postgres'
      }
    ]);
    expect(db.monthlySavingUsd).toBeCloseTo((0.704 - 0.17) * HOURS_PER_MONTH, 2);
    expect(db.risk).toBe('needs-approval');
    expect(db.evidence.summary).toContain('A class smaller still does not fit: AWS does not offer db.m6g.medium');
    // `stacktape cost` replaces this warning with what the database's own resize check says.
    expect(db.warnings[0]).toStartWith('A plain resize restarts the database');
    expect(db.warnings.join(' ')).toContain('pause of about 15 seconds');
    expect(db.warnings.join(' ')).toContain('autoResize: { smallest: db.m6g.large, largest: db.m6g.2xlarge }');
  });

  test('storage throughput above 70% of the smaller class’s baseline keeps the class: nothing to show', () => {
    // 60 MB/s is above 70% of the 78.75 MB/s of db.m6g.large.
    const database = withClasses('db.m6g.xlarge', [smaller('db.m6g.large')]);
    const metrics = storageMetrics(dbMetrics(10, 12, 20), { throughputMBps: 60 });
    expect(dbOf(run({ databases: [database], metrics }))).toEqual([]);
  });

  test('IOPS above 70% of the smaller class’s baseline keeps the class', () => {
    const database = withClasses('db.m6g.xlarge', [smaller('db.m6g.large')]);
    const metrics = storageMetrics(dbMetrics(10, 12, 20), { iops: 3000 });
    expect(dbOf(run({ databases: [database], metrics }))).toEqual([]);
  });

  test('a burstable class is proposed only when every hour’s CPU stays at its baseline', () => {
    const database = withClasses('db.t4g.medium', [smaller('db.t4g.small'), smaller('db.t4g.micro')]);
    // 15% on average at most: under the 20% of db.t4g.small, above the 10% of db.t4g.micro.
    const metrics = storageMetrics(dbMetrics(30, 3.6, 10), { cpuAvg: 15, throughputMBps: 1, iops: 50 });
    const db = change(dbOf(run({ databases: [database], metrics }))[0]);
    expect(db.edits[0]?.set).toEqual({ state: 'present', value: 'db.t4g.small' });
    expect(db.monthlySavingUsd).toBeCloseTo((0.069 - 0.035) * HOURS_PER_MONTH, 2);
    expect(db.evidence.summary).toContain('at or under its 20% baseline');
    expect(db.evidence.summary).toContain('above the 10% db.t4g.micro sustains');
    const busier = storageMetrics(dbMetrics(30, 3.6, 10), { cpuAvg: 25, throughputMBps: 1, iops: 50 });
    expect(dbOf(run({ databases: [database], metrics: busier }))).toEqual([]);
  });

  test('MySQL connections are checked against the limit of what RDS leaves of the memory (Astra P1 1)', () => {
    // 40 connections at the peak. A db.t4g.micro has 1 GiB; AWS allows about 60 MySQL connections on it, not the 85
    // its whole memory gives, so 40 is above half of its limit and the class stays.
    const database = withClasses('db.t4g.small', [smaller('db.t4g.micro')]);
    database.engineType = 'mysql';
    const prices = {
      ...PRICES,
      'RDS-instance-db.t4g.small-mysql': { unitPriceUsd: 0.034, unit: 'Hrs', vcpu: 2, memoryGib: 2 },
      'RDS-instance-db.t4g.micro-mysql': { unitPriceUsd: 0.016, unit: 'Hrs', vcpu: 2, memoryGib: 1 }
    };
    const busy = storageMetrics(dbMetrics(4, 1.4, 40), { cpuAvg: 4, throughputMBps: 1, iops: 20 });
    expect(dbOf(run({ databases: [database], prices, metrics: busy }))).toEqual([]);
    // With 15 connections the same database moves.
    const quiet = storageMetrics(dbMetrics(4, 1.4, 15), { cpuAvg: 4, throughputMBps: 1, iops: 20 });
    expect(change(dbOf(run({ databases: [database], prices, metrics: quiet }))[0]).edits[0]?.set).toEqual({
      state: 'present',
      value: 'db.t4g.micro'
    });
  });

  test('Aurora MySQL connections are checked against AWS’s Aurora table, not the RDS MySQL formula', () => {
    // 60 connections at the peak: half of the 341 RDS MySQL allows on a 4 GiB class, but two thirds of the 90 that
    // Aurora MySQL allows on db.t4g.medium, so the class stays.
    const database = postgres(
      { kind: 'aurora', engineType: 'aurora-mysql', auroraStorage: 'standard' },
      'db.t4g.large'
    );
    database.instances[0]!.storage = null;
    const prices = {
      ...PRICES,
      'RDS-instance-db.t4g.large-aurora-mysql': { unitPriceUsd: 0.146, unit: 'Hrs', vcpu: 2, memoryGib: 8 },
      'RDS-instance-db.t4g.medium-aurora-mysql': { unitPriceUsd: 0.073, unit: 'Hrs', vcpu: 2, memoryGib: 4 }
    };
    const metrics = (connections: number) =>
      storageMetrics(dbMetrics(10, 6, connections), { cpuAvg: 4, throughputMBps: 1, iops: 20 });
    expect(dbOf(run({ databases: [database], prices, metrics: metrics(60) }))).toEqual([]);
    // With 30 connections the smaller class is worth a look.
    expectInvestigation(dbOf(run({ databases: [database], prices, metrics: metrics(30) }))[0]);
  });

  test('a class AWS does not offer for the engine version is never proposed', () => {
    const database = withClasses('db.m6g.xlarge', [smaller('db.m6g.large', false)]);
    expect(dbOf(run({ databases: [database], metrics: storageMetrics(dbMetrics(10, 12, 20)) }))).toEqual([]);
  });

  test('storage metrics that could not be read leave it an investigation', () => {
    const database = withClasses('db.m6g.xlarge', [smaller('db.m6g.large')]);
    const [finding] = dbOf(run({ databases: [database], metrics: dbMetrics(10, 12, 20) }));
    expectInvestigation(finding);
    expect(finding?.evidence.summary).toContain('storage throughput and IOPS of db.m6g.large could not be checked');
  });

  test('a database whose config sets autoResize is left to it', () => {
    const database = { ...withClasses('db.m6g.xlarge', [smaller('db.m6g.large')]), autoResize: true };
    expect(dbOf(run({ databases: [database], metrics: storageMetrics(dbMetrics(10, 12, 20)) }))).toEqual([]);
  });

  test('a CLI without autoResize gets the instanceSize edit alone', () => {
    const database = withClasses('db.m6g.xlarge', [smaller('db.m6g.large')]);
    const metrics = storageMetrics(dbMetrics(10, 12, 20));
    const db = change(
      dbOf(run({ databases: [database], metrics }, { supportsEdit: (probe) => probe.path.at(-1) !== 'autoResize' }))[0]
    );
    expect(db.warnings.join(' ')).not.toContain('autoResize');
  });

  test('RDS events that could not be read completely leave the class history unknown', () => {
    const database = postgres();
    database.instances[0]!.classSince = null;
    expect(dbOf(run({ databases: [database], metrics: dbMetrics(10, 12, 20) }))).toEqual([]);
  });

  test('removing a standby is priced from the Multi-AZ and Single-AZ rates of instance and storage', () => {
    const database = postgres({}, 'db.t4g.micro');
    database.instances[0]!.multiAz = true;
    const standby = change(only(run({ databases: [database] }), 'non-production-multi-az-database')[0]);
    expect(standby.monthlySavingUsd).toBeCloseTo((0.034 - 0.017) * HOURS_PER_MONTH + 20 * (0.254 - 0.127), 2);
  });

  describe('on a stage that already sleeps (review P1 6)', () => {
    test('the instance saves only for the hours the awake hours run it; storage saves all month', () => {
      // 120 billable hours a month: $2.04 of instance and $2.54 of storage, not $14.78.
      const standby = change(
        only(
          run(sleeping({ awakeShare: 120 / HOURS_PER_MONTH, whenIdle: false })),
          'non-production-multi-az-database'
        )[0]
      );
      expect(standby.monthlySavingUsd).toBeCloseTo(4.58, 2);
      expect(standby.evidence.summary).toContain('about 120 hours a month; storage bills all month');
    });

    test('a database the sleep keeps running saves all month', () => {
      const standby = change(
        only(
          run(sleeping({ awakeShare: 120 / HOURS_PER_MONTH, whenIdle: false }, ['db'])),
          'non-production-multi-az-database'
        )[0]
      );
      expect(standby.monthlySavingUsd).toBeCloseTo(14.78, 2);
    });

    test('sleep by hand or when unused only: the hours are unknown, so there is no figure', () => {
      for (const existingSleep of [{ awakeShare: null, whenIdle: true }, undefined]) {
        const [finding] = only(run(sleeping(existingSleep)), 'non-production-multi-az-database');
        expect(finding).toMatchObject({ kind: 'investigate', monthlySavingUsd: null });
      }
    });
  });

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
    // 1,000,000 GB-seconds a month at $0.0000166667 on x86 and $0.0000133334 on arm64.
    expect(finding?.savingUpTo).toEqual({ basis: 'list-price', monthlyUsd: 3.33 });
  });

  test('an x86 Fargate service states the list-price difference as the most arm64 can save', () => {
    const [finding] = only(run({ containerServices: [service()] }), 'x86-may-run-on-arm64');
    expectInvestigation(finding);
    // 1 vCPU and 2 GB for 720 hours: x86 (0.04048 + 2 × 0.004445) × 720 = $35.55, arm64 (0.03238 + 2 × 0.00356) × 720
    // = $28.44.
    expect(finding?.savingUpTo).toEqual({ basis: 'list-price', monthlyUsd: 7.11 });
  });
});
