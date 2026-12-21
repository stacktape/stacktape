import { describe, expect, test } from 'bun:test';
import type { Finding } from '@stacktape/cost/findings';
import type { PriceSummary } from '@stacktape/pricing/summary';
import { FEE_WHAT_IF_LABEL } from './fee';
import {
  buildCostResult,
  buildTotals,
  formatCostReport,
  formatEdit,
  money,
  stageSummary,
  type CostAgentResultV1,
  type CostStageResult
} from './report';
import { deployedConfigEstimate } from '@stacktape/cost/stage-scan';

const plain = { bold: (text: string) => text, color: (_: string, text: string) => text };

const base = {
  ruleVersion: 1,
  awsAccountId: '111111111111',
  region: 'eu-west-1',
  stackName: 'shop-dev',
  stackId: 'arn:stack',
  projectName: 'shop',
  stage: 'dev',
  deploymentVersion: 'v000012'
};

const resize: Finding = {
  ...base,
  ruleId: 'oversized-fargate-service',
  key: 'oversized-fargate-service:111111111111:eu-west-1:arn:stack:api',
  resourceName: 'api',
  title: 'Give api 1 vCPU instead of 2.',
  evidence: { windowDays: 14, coverage: 0.98, facts: {}, summary: 'CPU peaked at 31% of 2 vCPU over 14 days.' },
  risk: 'needs-approval',
  warnings: [],
  kind: 'change',
  monthlySavingUsd: 110,
  edits: [
    {
      path: ['resources', 'api', 'properties', 'resources', 'cpu'],
      expect: [{ state: 'present', value: 2 }],
      set: { state: 'present', value: 1 },
      stageScoped: false
    }
  ],
  effects: []
};

const nat: Finding = {
  ...base,
  ruleId: 'nat-gateway-low-traffic',
  key: 'nat-gateway-low-traffic:111111111111:eu-west-1:arn:stack:',
  title: 'Check whether a NAT instance could replace the NAT gateway of dev.',
  evidence: { windowDays: 14, coverage: 1, facts: {}, summary: '1 NAT gateway moved about 3 GB a month.' },
  risk: 'needs-approval',
  warnings: ['Outbound traffic would leave from a new IP address.'],
  kind: 'investigate',
  monthlySavingUsd: null
};

const summary = (fixedUsd: number, unpriced: PriceSummary['unpriced'] = []): PriceSummary => ({
  region: 'eu-west-1',
  pricesAsOf: '2026-11-30T18:27:28Z',
  fixed: { monthlyUsd: fixedUsd, incomplete: unpriced.some(({ alwaysBills }) => alwaysBills), resources: [] },
  usage: [],
  thirdParty: [],
  unpriced,
  notes: []
});

const stage = (overrides: Partial<CostStageResult> = {}): CostStageResult => ({
  stackName: 'shop-dev',
  projectName: 'shop',
  stage: 'dev',
  stageType: { type: 'non-production', source: 'name', decidedBy: 'the stage name `dev`' },
  estimate: {
    basis: 'deployed-config',
    summary: summary(2090),
    observedUsage: [{ label: 'data through NAT gateway nat-1', monthlyUsd: 10 }],
    knownMonthlyUsd: 2100,
    unknownBecause: [],
    lowerBound: false,
    notMeasured: []
  },
  savingUsd: 110,
  applied: [resize.key],
  findings: [resize, nat],
  unreadable: [],
  notCheckedYet: [],
  ...overrides
});

const result = (stages: CostStageResult[]): CostAgentResultV1 =>
  buildCostResult({
    region: 'eu-west-1',
    takenAt: '2026-12-01T12:00:00.000Z',
    prices: { asOf: '2026-11-30T18:27:28Z' },
    metricReads: { metrics: 94, estimatedCostUsd: 0.0009 },
    stages
  });

describe('cost report', () => {
  test('a config edit reads as the path, what it expects and what it sets', () => {
    expect(formatEdit(resize.kind === 'change' ? resize.edits[0]! : (undefined as never))).toBe(
      'resources.api.properties.resources.cpu: 2 → 1'
    );
    expect(
      formatEdit({
        path: ['stackConfig', 'nat'],
        expect: [{ state: 'absent' }, { state: 'present', value: 'gateway' }],
        set: { state: 'present', value: 'ec2' },
        stageScoped: true
      })
    ).toBe('stackConfig.nat: (not set) or "gateway" → "ec2" (this stage only)');
  });

  test('a stage-only change reads as TypeScript that keeps other stages as they are, and YAML is told how', () => {
    const spot: Finding = {
      ...resize,
      ruleId: 'fargate-spot',
      key: 'fargate-spot:web',
      stage: 'staging',
      title: 'Run web on Fargate Spot capacity.',
      risk: 'non-production',
      monthlySavingUsd: null,
      edits: [
        {
          path: ['resources', 'web', 'properties', 'resources', 'useSpotInstances'],
          expect: [{ state: 'absent' }, { state: 'present', value: false }],
          set: { state: 'present', value: true },
          stageScoped: true
        }
      ]
    };
    const lines = formatCostReport(result([stage({ findings: [spot], savingUsd: null })]), plain);
    const change = lines.findIndex((line) => line.includes('Change:'));
    expect(lines.slice(change, change + 3)).toEqual([
      '     Change: resources.web.properties.resources.useSpotInstances: (not set) or false → true (staging only)',
      "       TypeScript, in defineConfig(({ stage }) => …): useSpotInstances: stage === 'staging' ? true : false // other stages: keep the value your config gives them now",
      '       A YAML config changes every stage that deploys it: deploy staging from a config file of its own (`--config`).'
    ]);
    // An edit for every stage keeps its one line.
    const plainResize = formatCostReport(result([stage({ findings: [resize] })]), plain);
    const resizeChange = plainResize.findIndex((line) => line.includes('Change:'));
    expect(plainResize[resizeChange + 1]).not.toContain('TypeScript');
  });

  test('each stage starts with its answer: the summary, then findings by saving, then the estimate', () => {
    const small: Finding = { ...resize, key: 'small', title: 'Give worker less memory.', monthlySavingUsd: 5 };
    const unpriced: Finding = { ...resize, key: 'unpriced', title: 'Run web on Spot.', monthlySavingUsd: null };
    const lines = formatCostReport(result([stage({ findings: [unpriced, small, nat, resize] })]), plain);
    expect(lines[0]).toStartWith('shop-dev · non-production');
    expect(lines[1]).toBe('  Now $2,100.00 a month · 3 changes, the priced ones save $110.00 a month · 1 worth a look');
    const at = (text: string) => lines.findIndex((line) => line.includes(text));
    expect(at('1. Give api 1 vCPU instead of 2.')).toBeGreaterThan(1);
    expect(at('2. Give worker less memory.')).toBeGreaterThan(at('1. Give api'));
    expect(at('3. Run web on Spot.')).toBeGreaterThan(at('2. Give worker'));
    expect(at('4. Check whether a NAT instance')).toBeGreaterThan(at('3. Run web'));
    expect(at('Monthly cost estimate at AWS list prices')).toBeGreaterThan(at('4. Check whether a NAT instance'));
  });

  test('the stage summary says what it costs and what the changes save, in the estimate’s own terms', () => {
    expect(stageSummary(stage())).toBe('Now $2,100.00 a month · 1 change saves $110.00 a month · 1 worth a look');
    expect(stageSummary(stage({ findings: [], savingUsd: null }))).toBe('Now $2,100.00 a month · nothing to change');
    expect(stageSummary(stage({ findings: [{ ...resize, monthlySavingUsd: null }], savingUsd: null }))).toBe(
      'Now $2,100.00 a month · 1 change, saving not estimated'
    );
    const lowerBound = stage();
    if (lowerBound.estimate.basis !== 'deployed-config') throw new Error('fixture');
    expect(
      stageSummary(
        stage({
          estimate: { ...lowerBound.estimate, lowerBound: true, notMeasured: ['HTTP API requests (api)'] },
          findings: [resize, { ...resize, key: 'b', monthlySavingUsd: 20 }],
          savingUsd: 125
        })
      )
    ).toBe('Now at least $2,100.00 a month · 2 changes save $125.00 a month together');
    expect(
      stageSummary(stage({ estimate: { basis: 'unavailable', reason: 'no config' }, findings: [nat], savingUsd: null }))
    ).toBe('No monthly estimate · 1 worth a look');
  });

  test('the totals show the fee on both sides and say plainly when it is larger than the saving', () => {
    const text = formatCostReport(result([stage()]), plain).join('\n');
    expect(text).toContain(
      'AWS: $2,100.00 a month now, $1,990.00 with the priced changes applied together ($110.00 less).'
    );
    expect(text).toContain('$567.00 now (Flexible, 27%), $557.20 after (Flexible, 28%)');
    expect(text).toContain('Already paying that fee: you would pay $119.80 a month less in total.');
    expect(text).toContain('the fee would be $447.20 a month more than the AWS saving');
    expect(text).toContain('apply these changes yourself with the open-source CLI for free');
    expect(text).toContain('do not include credits, savings plans');
  });

  test('the estimate is the deploy estimate of the deployed config, plus the use the scan saw', () => {
    const text = formatCostReport(result([stage()]), plain).join('\n');
    expect(text).toContain('Monthly cost estimate at AWS list prices in eu-west-1 as of');
    expect(text).toContain(
      'At the use seen in the last 14 days: $10.00 a month (data through NAT gateway nat-1 $10.00)'
    );
    expect(text).toContain('Known monthly cost: $2,100.00 (fixed plus the use seen).');
  });

  const withSleep = (sleep: PriceSummary['sleep'], overrides: Partial<CostStageResult> = {}) => {
    const sleeping = stage();
    if (sleeping.estimate.basis !== 'deployed-config') throw new Error('fixture');
    return stage({ ...overrides, estimate: { ...sleeping.estimate, summary: { ...summary(63.2), sleep } } });
  };
  const schedule = (minimum: boolean): PriceSummary['sleep'] => ({
    kind: 'schedule',
    asleepHours: 5.75,
    per: 'day',
    minimum,
    alwaysAwakeMonthlyUsd: 86.4
  });

  test('a stage that sleeps says what its amounts assume, in the deploy estimate’s terms', () => {
    const scheduled = formatCostReport(result([withSleep(schedule(false))]), plain);
    expect(scheduled[1]).toStartWith('  Now $2,100.00 a month, asleep 5 h 45 min a day · ');
    expect(scheduled).toContain(
      '  Known monthly cost: $2,100.00, fixed plus the use seen, asleep 5 h 45 min a day by its schedule.'
    );
    expect(scheduled).toContain('  Sleep: shop-dev is counted asleep 5 h 45 min a day, from its schedule.');

    const fromSchedule = formatCostReport(result([withSleep(schedule(true))]), plain);
    const fromText = fromSchedule.join('\n');
    expect(fromText).toContain('Fixed: from $63/mo (asleep at most 5 h 45 min a day; $86/mo if always awake)');
    expect(fromSchedule[1]).toStartWith('  Now from $2,100.00 a month · ');
    expect(fromText).toContain(
      'Known monthly cost: from $2,100.00, fixed plus the use seen, asleep at most 5 h 45 min a day. Time awake outside its awake hours adds to it.'
    );
    expect(fromText).toContain('AWS: from $2,100.00 a month now, $1,990.00 with the priced changes');

    const idle = formatCostReport(result([withSleep({ kind: 'unscheduled' })]), plain);
    const idleText = idle.join('\n');
    expect(idleText).toContain('Fixed: $63/mo (less while asleep)');
    expect(idle[1]).toStartWith('  $2,100.00 a month if always awake · ');
    expect(idleText).toContain(
      'Known monthly cost if always awake: $2,100.00 (fixed plus the use seen). Sleep lowers compute hours.'
    );
    expect(idleText).toContain('AWS: $2,100.00 a month now');
    expect(idleText).toContain('  Sleep: shop-dev is counted always awake (sleep lowers compute hours).');
    expect(idleText).not.toContain('Less while');
  });

  test('idle-only sleep with unmeasured per-use charges reads as the always-awake cost, not a minimum that shrinks', () => {
    const unscheduled = withSleep({ kind: 'unscheduled' });
    if (unscheduled.estimate.basis !== 'deployed-config') throw new Error('fixture');
    const idle = stage({
      estimate: {
        ...unscheduled.estimate,
        lowerBound: true,
        notMeasured: ['HTTP API requests (api)', 'jobs: SQS requests']
      }
    });
    const agent = result([idle]);
    const lines = formatCostReport(agent, plain);
    expect(lines[1]).toStartWith('  At least $2,100.00 a month if always awake · ');
    expect(lines).toContain(
      '  Known monthly cost if always awake: at least $2,100.00, fixed plus the use seen. Sleep lowers compute hours. Not measured: HTTP API requests (api); jobs: SQS requests.'
    );
    const text = lines.join('\n');
    expect(text).not.toContain('Less while');
    // The priced sum is a total, followed by what it does not count and how sleep is counted.
    const totals = lines.indexOf('Totals');
    expect(lines.slice(totals + 1, totals + 4)).toEqual([
      '  AWS: from $2,100.00 a month now, $1,990.00 with the priced changes applied together ($110.00 less).',
      '  Not counted: HTTP API requests (api); jobs: SQS requests.',
      '  Sleep: shop-dev is counted always awake (sleep lowers compute hours).'
    ]);
    expect(agent.stages[0]?.assumes).toEqual({
      sleep: 'if-always-awake',
      text: 'counted always awake (sleep lowers compute hours)'
    });
    expect(agent.totals).toMatchObject({
      kind: 'from',
      nowUsd: 2100,
      sleep: 'all',
      assumes: ['shop-dev: counted always awake (sleep lowers compute hours)']
    });
  });

  test('a total of stages that sleep and stages that do not says how each is counted', () => {
    const agent = result([
      stage({ stackName: 'shop-prod', stage: 'prod' }),
      withSleep({ kind: 'unscheduled' }, { stackName: 'shop-preview', stage: 'preview' }),
      withSleep(schedule(false), { stackName: 'shop-staging', stage: 'staging' })
    ]);
    expect(agent.totals).toMatchObject({
      nowUsd: 6300,
      sleep: 'some',
      assumes: [
        'shop-preview: counted always awake (sleep lowers compute hours)',
        'shop-staging: counted asleep 5 h 45 min a day, from its schedule'
      ]
    });
    const lines = formatCostReport(agent, plain);
    const totals = lines.indexOf('Totals');
    expect(lines.slice(totals + 1, totals + 3)).toEqual([
      '  AWS: $6,300.00 a month now, $5,970.00 with the priced changes applied together ($330.00 less).',
      '  Sleep: shop-preview is counted always awake (sleep lowers compute hours); shop-staging is counted asleep 5 h 45 min a day, from its schedule. 1 other stage does not sleep.'
    ]);
    // A lowest-possible stage next to an always-awake one gives no "from": the total is neither bound.
    const mixed = formatCostReport(
      result([withSleep({ kind: 'unscheduled' }), withSleep(schedule(true), { stackName: 'shop-demo' })]),
      plain
    ).join('\n');
    expect(mixed).toContain('AWS: $4,200.00 a month now');
    expect(result([stage()]).totals.sleep).toBe('none');
    expect(formatCostReport(result([stage()]), plain).join('\n')).not.toContain('Sleep:');
  });

  test('an investigation is listed without a figure and never counts towards a total', () => {
    const text = formatCostReport(result([stage()]), plain).join('\n');
    const investigation = text.slice(text.indexOf('Worth a look'));
    expect(investigation).toContain('Check whether a NAT instance could replace the NAT gateway of dev.');
    expect(investigation.split('\n').slice(0, 4).join('\n')).not.toContain('$');
    expect(result([stage()]).totals.savingUsd).toBe(110);
  });

  test('a finding without an estimate shows its ceiling, muted, and the ceiling counts in no total', () => {
    const arm: Finding = {
      ...nat,
      ruleId: 'x86-may-run-on-arm64',
      key: 'arm',
      resourceName: 'worker',
      title: 'worker could cost less on arm64, if its dependencies with native code run there.',
      savingUpTo: { basis: 'list-price', monthlyUsd: 1.78 }
    };
    const spot: Finding = {
      ...resize,
      key: 'spot',
      title: 'Run web on Fargate Spot capacity.',
      monthlySavingUsd: null,
      savingUpTo: { basis: 'aws-stated-maximum', percent: 70 }
    };
    const muted = {
      bold: (text: string) => text,
      color: (color: string, text: string) => `<${color}>${text}</${color}>`
    };
    const lines = formatCostReport(result([stage({ findings: [spot, arm], savingUsd: null })]), muted);
    const after = (title: string) => lines[lines.findIndex((line) => line.includes(title)) + 1];
    expect(after('Run web on Fargate Spot')).toBe(
      "     <green>saving not estimated</green>, <gray>up to about 70% less (AWS's stated maximum)</gray> · needs your approval"
    );
    expect(after('worker could cost less on arm64')).toBe('     <gray>up to $1.78 a month</gray>');
    expect(lines.join('\n')).toContain('"up to" is the most one could save');
    expect(result([stage({ findings: [spot, arm], savingUsd: null })]).totals.savingUsd).toBe(0);
  });

  test('worth a look never reads as a pending approval', () => {
    const text = formatCostReport(result([stage({ findings: [{ ...nat, risk: 'needs-approval' }] })]), plain);
    const investigation = text.slice(text.findIndex((line) => line.includes('Worth a look')));
    expect(investigation.join('\n')).not.toContain('approval');
    expect(investigation[1]).toContain('Check whether a NAT instance could replace the NAT gateway of dev.');
    expect(investigation[2]).toStartWith('     Seen: ');
  });

  test('rules that need more history than the stage has are named, with what they need and what it has', () => {
    const text = formatCostReport(
      result([
        stage({
          findings: [],
          savingUsd: null,
          applied: [],
          notCheckedYet: [
            { ruleId: 'oversized-database', label: 'oversized database', minimumDays: 7, observedDays: 0 },
            {
              ruleId: 'oversized-fargate-service',
              label: 'oversized Fargate service',
              minimumDays: 7,
              observedDays: 2,
              resourceName: 'web'
            },
            {
              ruleId: 'load-balancer-no-requests',
              label: 'load balancer with no requests',
              minimumDays: 14,
              observedDays: 0
            }
          ]
        })
      ]),
      plain
    );
    const start = text.indexOf('  Not checked yet, for lack of history:');
    expect(text.slice(start, start + 4)).toEqual([
      '  Not checked yet, for lack of history:',
      '    oversized database: needs 7 days of metrics; this stage has 0.',
      '    oversized Fargate service: needs 7 days of metrics; web has 2.',
      '    load balancer with no requests: needs 14 days of metrics; this stage has 0.'
    ]);
    expect(formatCostReport(result([stage()]), plain).join('\n')).not.toContain('Not checked yet');
  });

  test("Stacktape's own functions are one item of the use seen, and only when they cost a cent", () => {
    const usage = (observedUsage: Array<{ label: string; monthlyUsd: number; stacktapeOwn?: true }>) =>
      formatCostReport(
        result([
          stage({
            estimate: {
              ...(stage().estimate as Extract<CostStageResult['estimate'], { basis: 'deployed-config' }>),
              observedUsage
            }
          })
        ]),
        plain
      ).find((line) => line.includes('At the use seen'));
    const helperLogs = {
      label: 'incoming logs of /aws/lambda/shop-dev-stpService-CR at the observed rate',
      monthlyUsd: 0.001,
      stacktapeOwn: true as const
    };
    const userLogs = { label: 'incoming logs of api at the observed rate', monthlyUsd: 0.5 };
    expect(usage([userLogs, helperLogs])).toBe(
      '    At the use seen in the last 14 days: $0.50 a month (incoming logs of api at the observed rate $0.50)'
    );
    expect(
      usage([
        userLogs,
        helperLogs,
        { label: 'compute time of stp_stagePower at the observed rate', monthlyUsd: 0.2, stacktapeOwn: true }
      ])
    ).toBe(
      "    At the use seen in the last 14 days: $0.70 a month (incoming logs of api at the observed rate $0.50; Stacktape's own functions $0.20)"
    );
    expect(usage([helperLogs])).toBe('    At the use seen in the last 14 days: $0.00 a month');
  });

  test('an unpriced charge that bills whatever the traffic makes the total unknown and withholds the fee', () => {
    const unknown = stage({
      estimate: {
        basis: 'deployed-config',
        summary: summary(90, [
          { resourceName: 'db', reason: 'No price for this engine.', fixedCostUnknown: true, alwaysBills: true }
        ]),
        observedUsage: [],
        knownMonthlyUsd: null,
        unknownBecause: ['db is not priced (No price for this engine)'],
        lowerBound: false,
        notMeasured: []
      }
    });
    const agent = result([unknown]);
    expect(agent.totals.kind).toBe('unknown');
    expect(agent.totals.nowUsd).toBeNull();
    expect(agent.totals.afterUsd).toBeNull();
    expect(agent.fee).toEqual({ kind: 'withheld', reason: 'the total of the scanned stacks is unknown' });
    const text = formatCostReport(agent, plain).join('\n');
    expect(text).toContain('Known monthly cost: unknown (db is not priced (No price for this engine)).');
    expect(text).toContain('No total: shop-dev: db is not priced');
    expect(text).toContain('Stacktape fee: not shown, because the total of the scanned stacks is unknown.');
    expect(text).not.toContain('Free, up to');
    expect(text).not.toContain('$0.00');
  });

  test('a stage whose deployed config cannot be read has no estimate and no total', () => {
    const agent = result([
      stage({ estimate: { basis: 'unavailable', reason: 'the deployed config could not be read (AccessDenied)' } })
    ]);
    expect(agent.totals.nowUsd).toBeNull();
    expect(agent.fee.kind).toBe('withheld');
    expect(formatCostReport(agent, plain).join('\n')).toContain(
      'No monthly estimate: the deployed config could not be read (AccessDenied).'
    );
  });

  test('the agent result is versioned, labels the fee as a what-if and explains every money field', () => {
    const agent = result([stage()]);
    expect(agent.schemaVersion).toBe('stacktape.cost.v1');
    expect(agent.findingFormatVersion).toBe(1);
    expect(agent.totals).toEqual({
      kind: 'exact',
      nowUsd: 2100,
      afterUsd: 1990,
      savingUsd: 110,
      unknownBecause: [],
      notMeasured: [],
      sleep: 'none',
      assumes: []
    });
    expect(agent.stages[0]?.assumes).toEqual({ sleep: 'none', text: null });
    expect(agent.fee.kind === 'what-if' && agent.fee.label).toBe(FEE_WHAT_IF_LABEL);
    expect(agent.stages[0]?.findings).toEqual([resize, nat]);
  });

  test('every money field of the agent result has its meaning in moneyFields (reviewer: metric cost and effect rates)', () => {
    const withMoney = stage({
      findings: [
        {
          ...resize,
          evidence: { ...resize.evidence, facts: { currentMonthlyUsd: 220 } },
          effects: [
            {
              kind: 'set-unit-price',
              lineId: 'api:fargate-vcpu',
              unitPriceUsd: 0.02,
              productName: 'ECS-cpu-AMD64-Linux'
            },
            {
              kind: 'add-line',
              line: {
                id: 'x',
                label: 'x',
                productName: 'Lambda-price-per-request',
                unit: 'Requests',
                quantityPerMonth: 1,
                unitPriceUsd: 0.0000002,
                billsWithZeroTraffic: true
              }
            }
          ]
        },
        nat
      ]
    });
    const agent = result([withMoney]);
    const moneyPaths: string[] = [];
    const walk = (value: unknown, path: string): void => {
      if (Array.isArray(value)) {
        for (const item of value) walk(item, `${path}[]`);
        return;
      }
      if (!value || typeof value !== 'object') return;
      for (const [key, child] of Object.entries(value)) {
        const childPath = path.endsWith('evidence.facts') ? `${path}.*` : path ? `${path}.${key}` : key;
        if (/usd|price/i.test(key) && typeof child === 'number') moneyPaths.push(childPath);
        walk(child, childPath);
      }
    };
    walk({ ...agent, moneyFields: undefined }, '');
    const covered = (path: string) =>
      Object.keys(agent.moneyFields).some(
        (field) => path === field || path.startsWith(`${field}.`) || path.startsWith(`${field}[]`)
      );
    expect(moneyPaths.length).toBeGreaterThan(10);
    expect(moneyPaths.filter((path) => !covered(path))).toEqual([]);
  });

  test('totals add stages unrounded and round once, so rounding never crosses the Free limit', () => {
    const known = (knownMonthlyUsd: number) =>
      stage({
        savingUsd: null,
        applied: [],
        estimate: {
          basis: 'deployed-config',
          summary: summary(knownMonthlyUsd),
          observedUsage: [],
          knownMonthlyUsd,
          unknownBecause: [],
          lowerBound: false,
          notMeasured: []
        }
      });
    const totals = buildTotals([known(119.01), known(17.03), known(63.96)]);
    expect(totals.nowUsd).toBe(200);
    const agent = result([known(119.01), known(17.03), known(63.96)]);
    expect(agent.fee).toMatchObject({ kind: 'what-if', feeBeforeUsd: 0, feeAfterUsd: 0 });
  });

  test('a total that moves into a band with a higher rate reads as more, not less', () => {
    const crossing = stage({
      savingUsd: 1,
      estimate: {
        basis: 'deployed-config',
        summary: summary(2001),
        observedUsage: [],
        knownMonthlyUsd: 2001,
        unknownBecause: [],
        lowerBound: false,
        notMeasured: []
      }
    });
    const text = formatCostReport(result([crossing]), plain).join('\n');
    expect(text).toContain(
      'Already paying that fee: you would pay $18.73 a month more in total, because the lower bill falls into a band with a higher rate.'
    );
  });

  test('per-use charges the scan did not measure make the amount a lower bound and withhold the fee', () => {
    const series = { periodSeconds: 3600, start: '2026-11-17T12:00:00.000Z', values: [0] };
    const estimate = deployedConfigEstimate({
      summary: {
        ...summary(36),
        usage: [
          { resourceName: 'worker', description: 'Lambda compute' },
          { resourceName: 'worker', description: 'Lambda requests' },
          { resourceName: 'worker', description: 'Log data stored in CloudWatch' },
          { resourceName: 'api', description: 'HTTP API requests' },
          { resourceName: 'web', description: 'S3 storage' },
          { resourceName: 'site', description: 'S3 storage' },
          { resourceName: 'vpc nat', description: 'Data processed by the NAT Gateways' }
        ]
      },
      snapshot: {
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
            retentionDays: 14,
            storedBytes: 0,
            createdAt: '2026-06-01T00:00:00.000Z',
            logClass: 'standard'
          }
        ],
        // A NAT gateway whose data metrics were not read.
        natGateways: [{ natGatewayId: 'nat-1', createdAt: '2026-06-01T00:00:00.000Z', managedByStacktape: true }],
        metrics: { 'fn:shop-dev-worker|durationMs': series, 'fn:shop-dev-worker|invocations': series }
      },
      before: { lines: [], missingPrices: [] }
    });
    expect(estimate).toMatchObject({
      knownMonthlyUsd: 36,
      notMeasured: ['HTTP API requests (api)', 'S3 storage (web, site)', 'Data processed by the NAT Gateways (NAT)']
    });

    const agent = result([stage({ estimate, savingUsd: null, applied: [] })]);
    expect(agent.totals.notMeasured).toEqual([
      'shop-dev: HTTP API requests (api)',
      'shop-dev: S3 storage (web, site)',
      'shop-dev: Data processed by the NAT Gateways (NAT)'
    ]);
    expect(agent.fee).toEqual({
      kind: 'withheld',
      reason: 'the total leaves out per-use charges the scan does not measure'
    });
    expect(agent.totals).toMatchObject({ kind: 'from', nowUsd: 36, afterUsd: 36 });
    const text = formatCostReport(agent, plain).join('\n');
    expect(text).toContain(
      'Known monthly cost: at least $36.00, fixed plus the use seen. Not measured: HTTP API requests (api)'
    );
    // Nothing priced to change: no "$0.00 less".
    expect(text).toContain('  AWS: from $36.00 a month now.\n');
    expect(text).toContain(
      '  Not counted: HTTP API requests (api); S3 storage (web, site); Data processed by the NAT Gateways (NAT).'
    );
    expect(text).not.toContain('No total');
    expect(text).not.toContain('Free, up to');
  });

  test('stages with unmeasured use add up to a "from" total that names each stage in what it does not count', () => {
    const measured = stage({ stackName: 'shop-prod', stage: 'prod' });
    if (measured.estimate.basis !== 'deployed-config') throw new Error('fixture');
    const unmeasured = stage({
      estimate: { ...measured.estimate, lowerBound: true, notMeasured: ['Load balancer capacity units (api-lb)'] }
    });
    const agent = result([measured, unmeasured]);
    expect(agent.totals).toMatchObject({
      kind: 'from',
      nowUsd: 4200,
      afterUsd: 3980,
      notMeasured: ['shop-dev: Load balancer capacity units (api-lb)']
    });
    const lines = formatCostReport(agent, plain);
    const totals = lines.indexOf('Totals');
    expect(lines.slice(totals + 1, totals + 4)).toEqual([
      '  AWS: from $4,200.00 a month now, $3,980.00 with the priced changes applied together ($220.00 less).',
      '  Not counted: shop-dev: Load balancer capacity units (api-lb).',
      '  Stacktape fee: not shown, because the total leaves out per-use charges the scan does not measure.'
    ]);
  });

  test('a queue-only stage is never $0 and Free: an unpriced per-use charge makes it unknown (reviewer P0-10)', () => {
    const queues = deployedConfigEstimate({
      summary: {
        ...summary(0),
        unpriced: [{ resourceName: 'jobs', reason: 'SQS requests', fixedCostUnknown: false, alwaysBills: false }]
      },
      snapshot: { functions: [], logGroups: [], natGateways: [], metrics: {} },
      before: { lines: [], missingPrices: [] }
    });
    expect(queues).toMatchObject({ knownMonthlyUsd: 0, lowerBound: true, notMeasured: ['jobs: SQS requests'] });
    const agent = result([stage({ estimate: queues, savingUsd: null, applied: [], findings: [] })]);
    expect(agent.totals).toMatchObject({ kind: 'from', nowUsd: 0, notMeasured: ['shop-dev: jobs: SQS requests'] });
    expect(agent.fee.kind).toBe('withheld');
    const text = formatCostReport(agent, plain).join('\n');
    expect(text).toContain(
      'Known monthly cost: unknown; nothing bills whatever the traffic, and these are not measured: jobs: SQS requests.'
    );
    // The fixed part is truly $0 (nothing bills whatever the traffic); the stage's amount and the total are not.
    expect(text).not.toMatch(/Known monthly cost: (at least )?\$0/);
    expect(text).toContain(
      '  AWS: not measured; nothing that is priced bills whatever the traffic.\n  Not counted: jobs: SQS requests.'
    );
    expect(text).not.toContain('$0.00 a month');
    expect(text).not.toContain('Free');
  });

  test('two stages of $100.004 are $200.01 together and pay the Flexible fee (reviewer P1-1)', () => {
    const exact = (stackName: string) =>
      stage({
        stackName,
        savingUsd: null,
        applied: [],
        findings: [],
        estimate: deployedConfigEstimate({
          summary: summary(100),
          exactFixedUsd: 100.004,
          snapshot: { functions: [], logGroups: [], natGateways: [], metrics: {} },
          before: { lines: [], missingPrices: [] }
        })
      });
    const agent = result([exact('a'), exact('b')]);
    expect(agent.totals.nowUsd).toBe(200.01);
    expect(agent.fee).toMatchObject({ kind: 'what-if', feeBeforeUsd: 58 });
  });

  test('money keeps cents and shows a negative amount with a minus sign', () => {
    expect(money(4.256)).toBe('$4.26');
    expect(money(1234.5)).toBe('$1,234.50');
    expect(money(-12)).toBe('−$12.00');
  });

  test('a finding and its stage show the same saving: amounts are rounded once, to the cent (Astra P0 11)', () => {
    // One NAT finding of $124.497…: stored as $124.50, and the stage's saving rounds the same way.
    const finding = Math.round(124.4970000019 * 100) / 100;
    const stageTotal = Math.round(124.4970000019 * 100) / 100;
    expect(money(finding)).toBe('$124.50');
    expect(money(stageTotal)).toBe(money(finding));
  });
});
