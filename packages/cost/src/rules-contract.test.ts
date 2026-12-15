import { describe, expect, test } from 'bun:test';
import { LONG_AGO, postgres, series, service, snapshot, withMetric } from './__fixtures__/snapshot';
import type { ChangeFinding, InvestigateFinding } from './findings';
import { costRulesInputOf, settleFindings, type ConfigEditProbe } from './rules-contract';
import { metricSubjects } from './snapshot';

/** The rules themselves are tested where they run, in the Console API. */

describe('what leaves the machine', () => {
  const stage = snapshot({
    stageType: { type: 'production', source: 'unreadable', detail: 'the deployed config could not be read' },
    asleepAtScan: ['api'],
    notScanned: [{ resourceName: 'queue', resourceType: 'sqs-queue' }],
    unreadable: ['metrics of api: AccessDenied'],
    containerServices: [service({ publicIp: true, serviceDiscovery: 'cloud-map' })],
    databases: [postgres()],
    functions: [
      {
        resourceName: 'worker',
        resourceType: 'function',
        functionName: 'shop-dev-worker',
        memoryMiB: 1024,
        architecture: 'x86_64'
      }
    ],
    logGroups: [
      {
        logGroupName: '/aws/lambda/shop-dev-worker',
        resourceName: 'worker',
        retentionDays: 90,
        storedBytes: 1024 ** 3,
        createdAt: LONG_AGO,
        logClass: 'standard'
      }
    ],
    metrics: withMetric(
      withMetric(
        withMetric(
          withMetric({}, metricSubjects.service('api'), 'cpuMaxPercent', series(10)),
          metricSubjects.function('shop-dev-worker'),
          'durationMs',
          series(1000)
        ),
        metricSubjects.function('shop-dev-worker'),
        'invocations',
        series(10)
      ),
      metricSubjects.logGroup('/aws/lambda/shop-dev-worker'),
      'incomingBytes',
      series(1024)
    )
  });

  test('is exactly the fields the rules read', () => {
    const input = costRulesInputOf(stage);
    expect(Object.keys(input).toSorted()).toEqual([
      'awsAccountId',
      'backgroundWork',
      'bastions',
      'connections',
      'containerServices',
      'databases',
      'deploymentVersion',
      'entryPointGaps',
      'functions',
      'httpApis',
      'lastInfrastructureChangeAt',
      'loadBalancers',
      'logGroups',
      'metrics',
      'natGateways',
      'natInstances',
      'preview',
      'priced',
      'prices',
      'projectName',
      'region',
      'sleepConfigured',
      'stackCreatedAt',
      'stackId',
      'stackName',
      'stage',
      'stageType',
      'takenAt',
      'windowDays'
    ]);
    expect(input.stageType).toEqual({ type: 'production', source: 'unreadable' });
    for (const field of ['clusterName', 'serviceName', 'publicIp', 'serviceDiscovery'])
      expect(input.containerServices[0]).not.toHaveProperty(field);
    expect(input.databases[0]!.instances[0]).not.toHaveProperty('createdAt');
    expect(input.functions[0]).not.toHaveProperty('memoryMiB');
  });

  test('has what functions and logs use as priced lines, not as hourly series', () => {
    const input = costRulesInputOf(stage);
    expect(Object.keys(input.metrics)).toEqual(['service:api|cpuMaxPercent']);
    expect(input.priced.lines.map(({ id }) => id)).toEqual(
      expect.arrayContaining(['worker:lambda-compute', 'log:/aws/lambda/shop-dev-worker:ingestion'])
    );
  });
});

describe('settling what the rules propose', () => {
  const base = {
    ruleVersion: 1,
    awsAccountId: '111111111111',
    region: 'eu-west-1',
    stackName: 'shop-dev',
    stackId: 'stack',
    projectName: 'shop',
    stage: 'dev',
    deploymentVersion: '1',
    title: 'Title.',
    evidence: { windowDays: 14, coverage: 1, facts: {}, summary: '' },
    risk: 'needs-approval' as const,
    warnings: []
  };
  const change = (key: string, saving: number | null, edits: ChangeFinding['edits'] = []): ChangeFinding => ({
    ...base,
    ruleId: key,
    key,
    resourceType: 'relational-database',
    kind: 'change',
    monthlySavingUsd: saving,
    edits,
    effects: []
  });
  const investigation = (key: string): InvestigateFinding => ({
    ...base,
    ruleId: key,
    key,
    kind: 'investigate',
    monthlySavingUsd: null
  });
  const resize: ChangeFinding['edits'][number] = {
    path: ['resources', 'db', 'properties', 'size'],
    expect: [{ state: 'absent' }],
    set: { state: 'present', value: 'small' },
    stageScoped: true
  };

  test('a change is probed with its value, its resource type and what the schema needs next to it', () => {
    const probes: ConfigEditProbe[] = [];
    const alongside = [{ path: ['resources', 'db', 'properties', 'engine'], value: 'postgres' }];
    const proposed = [{ finding: change('a', 5, [resize]), alongside }];
    const findings = settleFindings(proposed, (probe) => {
      probes.push(probe);
      return true;
    });
    expect(findings.map(({ key }) => key)).toEqual(['a']);
    expect(probes).toEqual([{ resourceType: 'relational-database', path: resize.path, value: 'small', alongside }]);
  });

  test('a change the installed config refuses is dropped, or becomes the investigation the rule named for it', () => {
    const proposed = [
      { finding: change('dropped', 5, [resize]) },
      { finding: change('sleep', 9, [resize]), otherwise: investigation('sleep') }
    ];
    expect(settleFindings(proposed, () => false)).toEqual([investigation('sleep')]);
    // Taking an option away needs nothing the config could refuse.
    const removal = change('removal', 2, [{ ...resize, set: { state: 'absent' } }]);
    expect(settleFindings([{ finding: removal }], () => false)).toEqual([removal]);
  });

  test('the largest saving comes first, then changes without one, then investigations', () => {
    const proposed = [investigation('b'), change('c', null), change('d', 2), investigation('a'), change('e', 7)];
    const findings = settleFindings(
      proposed.map((finding) => ({ finding })),
      () => true
    );
    expect(findings.map(({ key }) => key)).toEqual(['e', 'd', 'c', 'a', 'b']);
  });
});
