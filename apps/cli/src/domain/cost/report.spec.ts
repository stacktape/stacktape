import { describe, expect, test } from 'bun:test';
import type { Finding } from '@stacktape/cost/findings';
import { feeWhatIf } from './fee';
import { buildCostResult, formatCostReport, formatEdit, money, type CostStageResult } from './report';

const plain = { bold: (text: string) => text, color: (_: string, text: string) => text };

const finding: Finding = {
  ruleId: 'nat-gateway-low-traffic',
  ruleVersion: 1,
  key: 'nat-gateway-low-traffic:111111111111:eu-west-1:arn:stack:',
  awsAccountId: '111111111111',
  region: 'eu-west-1',
  stackName: 'shop-dev',
  stackId: 'arn:stack',
  projectName: 'shop',
  stage: 'dev',
  deploymentVersion: 'v000012',
  title: 'Replace the NAT gateway of dev with a t4g.nano NAT instance.',
  evidence: { windowDays: 14, coverage: 1, facts: {}, summary: '1 NAT gateway moved about 3 GB a month.' },
  risk: 'needs-approval',
  warnings: ['Outbound traffic will leave from a new IP address.'],
  kind: 'change',
  monthlySavingUsd: 33.12,
  edits: [
    {
      path: ['stackConfig', 'nat'],
      expect: [{ state: 'absent' }, { state: 'present', value: 'gateway' }],
      set: { state: 'present', value: 'ec2' },
      stageScoped: true
    }
  ],
  effects: []
};

const stage: CostStageResult = {
  stackName: 'shop-dev',
  projectName: 'shop',
  stage: 'dev',
  stageType: { type: 'non-production', decidedBy: 'the stage name `dev`' },
  estimate: { totalUsd: 2100, zeroTrafficUsd: 2000, dependsOnUseUsd: 100, notPriced: [], missingPrices: [] },
  afterUsd: 1990,
  applied: [finding.key],
  findings: [finding],
  unreadable: []
};

const result = (stages: CostStageResult[]) =>
  buildCostResult({
    region: 'eu-west-1',
    takenAt: '2026-12-01T12:00:00.000Z',
    prices: { origin: 'the AWS Price List API', asOf: '2026-11-30T18:27:28Z', problem: null },
    metricReads: { metrics: 94, estimatedCostUsd: 0.0009 },
    stages,
    fee: feeWhatIf({ awsBeforeUsd: 2100, awsAfterUsd: 1990 })
  });

describe('cost report', () => {
  test('a config edit reads as the path, what it expects and what it sets', () => {
    expect(formatEdit(finding.kind === 'change' ? finding.edits[0]! : (undefined as never))).toBe(
      'stackConfig.nat: (not set) or "gateway" → "ec2" (this stage only)'
    );
    expect(
      formatEdit({
        path: ['resources', 'db', 'properties', 'engine', 'properties', 'instances', 0, 'instanceSize'],
        expect: [{ state: 'present', value: 'db.r6g.large' }],
        set: { state: 'present', value: 'db.r6g.medium' },
        stageScoped: false
      })
    ).toBe('resources.db.properties.engine.properties.instances[0].instanceSize: "db.r6g.large" → "db.r6g.medium"');
  });

  test('the totals show the fee on both sides and say plainly when it is larger than the saving', () => {
    const text = formatCostReport(result([stage]), plain).join('\n');
    expect(text).toContain('AWS: $2,100 a month now, $1,990 with the changes applied together ($110 less).');
    expect(text).toContain('$483 now (Flexible, 23%), $498 after (Flexible, 25%)');
    expect(text).toContain('Already paying that fee: you would pay $95.50 a month less in total.');
    expect(text).toContain('the fee would be $388 a month more than the AWS saving');
    expect(text).toContain('apply these changes yourself with the open-source CLI for free');
    expect(text).toContain('published 2026-11-30 (1 day old)');
    expect(text).toContain('do not include credits, savings plans');
  });

  test('the agent result is versioned and carries every finding with its edits', () => {
    const agent = result([stage]);
    expect(agent.schemaVersion).toBe('stacktape.cost.v1');
    expect(agent.findingFormatVersion).toBe(1);
    expect(agent.totals).toEqual({ beforeUsd: 2100, afterUsd: 1990, savingUsd: 110 });
    expect(agent.stages[0]?.findings[0]).toBe(finding);
  });

  test('a stage with nothing priced says so instead of showing $0.00', () => {
    const unpriced = {
      ...stage,
      estimate: {
        ...stage.estimate,
        totalUsd: 0,
        zeroTrafficUsd: 0,
        dependsOnUseUsd: 0,
        notPriced: ['site (hosting-bucket)']
      },
      afterUsd: 0,
      applied: [],
      findings: []
    };
    const text = formatCostReport(result([unpriced]), plain).join('\n');
    expect(text).toContain('None of what runs here is priced by this scan');
    expect(text).not.toContain('$0.00 a month:');
  });

  test('money keeps cents below $100 and shows a negative amount with a minus sign', () => {
    expect(money(4.256)).toBe('$4.26');
    expect(money(1234.5)).toBe('$1,235');
    expect(money(-12)).toBe('−$12.00');
  });
});
