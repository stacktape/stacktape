import { describe, expect, test } from 'bun:test';
import { findingKey, type Finding } from './findings';

const stackId = 'arn:aws:cloudformation:eu-west-1:111111111111:stack/shop-dev/1c2d3e4f-0000-4000-8000-000000000001';

describe('findingKey', () => {
  test('names the rule, account, region, stack and resource', () => {
    expect(
      findingKey({
        ruleId: 'oversized-fargate-service',
        awsAccountId: '111111111111',
        region: 'eu-west-1',
        stackId,
        resourceName: 'api'
      })
    ).toBe(`oversized-fargate-service:111111111111:eu-west-1:${stackId}:api`);
  });

  test('a finding about the whole stage ends with an empty resource', () => {
    expect(
      findingKey({ ruleId: 'nat-gateway-low-traffic', awsAccountId: '111111111111', region: 'eu-west-1', stackId })
    ).toBe(`nat-gateway-low-traffic:111111111111:eu-west-1:${stackId}:`);
  });

  test('two targets of one rule that no resource name tells apart get their own keys', () => {
    const base = { ruleId: 'load-balancer-no-requests', awsAccountId: '111111111111', region: 'eu-west-1', stackId };
    const first = findingKey({
      ...base,
      targetId: 'arn:aws:elasticloadbalancing:eu-west-1:111111111111:loadbalancer/app/a/1'
    });
    const second = findingKey({
      ...base,
      targetId: 'arn:aws:elasticloadbalancing:eu-west-1:111111111111:loadbalancer/app/b/2'
    });
    expect(first).not.toBe(second);
    // Without a target the key stays as it was, so findings stored before keep their dismissals.
    expect(findingKey({ ...base, resourceName: 'web' })).toBe(
      `load-balancer-no-requests:111111111111:eu-west-1:${stackId}:web`
    );
  });

  test('the same stack name in another account, region or a recreated stack gets another key', () => {
    const base = { ruleId: 'log-retention-long', awsAccountId: '111111111111', region: 'eu-west-1', stackId };
    const keys = new Set([
      findingKey(base),
      findingKey({ ...base, awsAccountId: '222222222222' }),
      findingKey({ ...base, region: 'us-east-1' }),
      findingKey({ ...base, stackId: stackId.replace('000000000001', '000000000002') })
    ]);
    expect(keys.size).toBe(4);
  });
});

describe('Finding', () => {
  const base = {
    ruleId: 'load-balancer-no-requests',
    ruleVersion: 1,
    key: 'k',
    awsAccountId: '111111111111',
    region: 'eu-west-1',
    stackName: 'shop-dev',
    stackId,
    projectName: 'shop',
    stage: 'dev',
    deploymentVersion: '7',
    title: 'The load balancer of web had no requests in 14 days.',
    evidence: { windowDays: 14, coverage: 1, facts: { requests: 0 }, summary: 'No requests in 14 days.' },
    risk: 'needs-approval' as const,
    warnings: []
  };

  test('an investigation never carries a saving that a total could add up', () => {
    const investigation: Finding = { ...base, kind: 'investigate', monthlySavingUsd: null };
    // @ts-expect-error An investigation's possible amount belongs in its evidence, not in monthlySavingUsd.
    const priced: Finding = { ...base, kind: 'investigate', monthlySavingUsd: 16.2 };
    expect(investigation.monthlySavingUsd).toBeNull();
    expect(priced.kind).toBe('investigate');
  });

  test('a change says how it moves the cost lines, so totals can reprice instead of summing', () => {
    const change: Finding = {
      ...base,
      kind: 'change',
      monthlySavingUsd: 12.5,
      edits: [
        {
          resourceName: 'web',
          path: ['resources', 'web', 'properties', 'resources', 'useSpotInstances'],
          expect: [{ state: 'absent' }, { state: 'present', value: false }],
          set: { state: 'present', value: true },
          stageScoped: true
        }
      ],
      effects: [{ kind: 'scale-quantity', lineId: 'web:fargate-vcpu', factor: 0.5 }]
    };
    expect(change.kind === 'change' && change.effects).toHaveLength(1);
  });
});
