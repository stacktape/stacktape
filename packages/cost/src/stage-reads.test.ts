import { describe, expect, test } from 'bun:test';
import { service as fargateService, snapshot, TAKEN_AT } from './__fixtures__/snapshot';
import { createConfigEditSupport } from './edit-support';
import { FINDING_TEXT_LIMITS } from './findings';
import { runCostRules } from './rules';
import {
  readDeployedConfigText,
  readStageFacts,
  recordingFailures,
  type CostScanApi,
  type CostScanOperation,
  type CostScanSend,
  type ScannedStack
} from './stage-reads';
import { deployedConfigOf } from './stage-scan';

/** Names a stack's resources could have that are also properties of every plain object. */
const RESERVED = ['__proto__', 'constructor', 'prototype'] as const;

const fail = (name: string) => () => {
  throw Object.assign(new Error('refused'), { name });
};

/** A send that answers from `answers` and fails anything else, as the account would refuse it. */
const sendOf = (
  answers: Partial<{ [Operation in CostScanOperation]: (input: CostScanApi[Operation]['input']) => unknown }>
) =>
  (async (operation: CostScanOperation, input: never) => {
    const answer = answers[operation] as ((input: never) => unknown) | undefined;
    if (!answer) throw Object.assign(new Error(`unexpected ${operation}`), { name: 'Unexpected' });
    return answer(input);
  }) as CostScanSend;

const service = (resourceName: string) => ({
  resourceType: 'worker-service',
  referencableParams: {},
  links: {},
  outputs: {},
  cloudformationChildResources: { [`${resourceName}Service`]: { cloudformationResourceType: 'AWS::ECS::Service' } }
});

const stackWith = (names: readonly string[]): ScannedStack => {
  const resources: Record<string, unknown> = Object.create(null);
  for (const name of names) Object.defineProperty(resources, name, { value: service(name), enumerable: true });
  return {
    stackName: 'shop-dev',
    stackId: 'arn:aws:cloudformation:eu-west-1:111111111111:stack/shop-dev/1',
    projectName: 'shop',
    stage: 'dev',
    createdAt: '2026-06-01T00:00:00.000Z',
    lastUpdatedAt: '2026-11-01T00:00:00.000Z',
    deploymentVersion: '7',
    stackInfo: {
      metadata: { deploymentBucket: { showDuringPrint: false, value: 'stp-deployment-bucket-x' } },
      customOutputs: {},
      resources
    } as unknown as ScannedStack['stackInfo']
  };
};

const accountWith = (names: readonly string[], overrides: Parameters<typeof sendOf>[0] = {}) =>
  sendOf({
    'cloudformation:ListStackResources': () => ({
      StackResourceSummaries: names.map((name) => ({
        LogicalResourceId: `${name}Service`,
        PhysicalResourceId: `arn:aws:ecs:eu-west-1:111111111111:service/shop-dev-cluster/${encodeURIComponent(name)}`,
        ResourceType: 'AWS::ECS::Service'
      }))
    }),
    'ecs:DescribeServices': () => ({
      services: [{ taskDefinition: 'td:1', launchType: 'FARGATE', desiredCount: 1, createdAt: new Date(TAKEN_AT) }]
    }),
    'ecs:DescribeTaskDefinition': () => ({
      taskDefinition: { cpu: '1024', memory: '2048', containerDefinitions: [{ cpu: 0 }] }
    }),
    'ecs:ListServiceDeployments': () => ({ serviceDeployments: [] }),
    ...overrides
  });

const read = (send: CostScanSend, names: readonly string[]) =>
  readStageFacts({
    send,
    stack: stackWith(names),
    awsAccountId: '111111111111',
    region: 'eu-west-1',
    takenAt: new Date(TAKEN_AT),
    windowDays: 14,
    stageType: { type: 'non-production', source: 'name' }
  });

describe('a read that failed is known to the caller (review P1-1)', () => {
  test('a denied deployment history leaves the facts readable and names the failed operation', async () => {
    const { send, failures } = recordingFailures(
      accountWith(['api'], { 'ecs:ListServiceDeployments': fail('AccessDeniedException') })
    );
    const { facts } = await read(send, ['api']);
    // The CLI still reports what it could read: the service, with an unknown size history.
    expect(facts.containerServices.map(({ resourceName, sizeSince }) => [resourceName, sizeSince])).toEqual([
      ['api', null]
    ]);
    // The Console sees the failure, so a scan with it is partial and retires nothing.
    expect(failures).toEqual(['ecs:ListServiceDeployments: AccessDeniedException']);
  });
});

const configOf = (stackConfig: unknown) =>
  deployedConfigOf({ state: 'read', text: JSON.stringify({ stackConfig, resources: {} }) }, JSON.parse);

describe('the stored config (review P1-3)', () => {
  const stack = stackWith(['api']);
  test('NoSuchKey is known to be absent, not a failure; a refusal is a failure', async () => {
    expect(await readDeployedConfigText(sendOf({ 's3:GetObject': fail('NoSuchKey') }), stack)).toEqual({
      state: 'absent',
      reason: 'the deployed config is no longer stored'
    });
    expect(await readDeployedConfigText(sendOf({ 's3:GetObject': fail('SlowDown') }), stack)).toMatchObject({
      state: 'unreadable',
      failedRead: 'SlowDown'
    });
  });

  test('a 403 is checked with a listing of that one key: empty is absent, listed or refused is unreadable (re-check P1-3)', async () => {
    const denied = fail('AccessDenied');
    expect(
      await readDeployedConfigText(
        sendOf({ 's3:GetObject': denied, 's3:ListObjectsV2': () => ({ Contents: [] }) }),
        stack
      )
    ).toEqual({ state: 'absent', reason: 'the deployed config is no longer stored' });
    expect(
      await readDeployedConfigText(
        sendOf({ 's3:GetObject': denied, 's3:ListObjectsV2': (input) => ({ Contents: [{ Key: input.Prefix }] }) }),
        stack
      )
    ).toMatchObject({ state: 'unreadable', failedRead: 'AccessDenied' });
    expect(
      await readDeployedConfigText(sendOf({ 's3:GetObject': denied, 's3:ListObjectsV2': fail('AccessDenied') }), stack)
    ).toMatchObject({ state: 'unreadable', failedRead: 'AccessDenied, listing AccessDenied' });
  });

  test('an empty stored config is read, not absent, so nothing about the stage is taken from it (re-check P1-2)', async () => {
    const empty = await readDeployedConfigText(
      sendOf({ 's3:GetObject': () => ({ Body: { transformToString: async () => '' } }) }),
      stack
    );
    expect(empty).toEqual({ state: 'read', text: '' });
    expect(deployedConfigOf(empty, JSON.parse).state).toBe('unreadable');
  });

  test('a declared stage type is kept as written, so an unreadable one can be told from none (review P1-2)', () => {
    expect(configOf({ stageType: "$CfOutput('x')" })).toMatchObject({
      declaredStageType: { state: 'present', value: "$CfOutput('x')" }
    });
    expect(configOf({})).toMatchObject({ declaredStageType: { state: 'absent' } });
  });
});

describe('names that are properties of every object never reach a prototype (review P1-6)', () => {
  test('the scan reads resources named __proto__, constructor and prototype as resources', async () => {
    const { facts } = await read(accountWith(RESERVED), RESERVED);
    expect(facts.containerServices.map(({ resourceName }) => resourceName).toSorted()).toEqual(
      [...RESERVED].toSorted()
    );
    expect(Object.prototype).not.toHaveProperty('type');
    expect(({} as Record<string, unknown>).resourceType).toBeUndefined();
  });

  test('the edit probe builds a fresh own-property config for every probe and touches no shared object', () => {
    const seen: unknown[] = [];
    const supports = createConfigEditSupport({
      safeParse: (value) => {
        seen.push(value);
        return {};
      }
    });
    for (const name of RESERVED) {
      expect(
        supports({
          resourceType: 'web-service',
          path: ['resources', name, 'properties', 'resources', 'cpu'],
          value: 0.5
        })
      ).toBe(true);
    }
    expect(({} as Record<string, unknown>).properties).toBeUndefined();
    expect(({} as Record<string, unknown>).type).toBeUndefined();
    expect(Object.prototype).not.toHaveProperty('resources');
    expect(seen).toHaveLength(3);
    // Each probe holds only its own resource, as an own property.
    const [first, second] = seen as Array<{ resources: Record<string, unknown> }>;
    expect(Object.keys(first!.resources)).toEqual(['__proto__']);
    expect(Object.keys(second!.resources)).toEqual(['constructor']);
  });
});

describe('a finding’s text fits what the Console stores (review P1-4)', () => {
  test('twelve uncounted entry points give a short summary that names a few and counts the rest', () => {
    const gaps = Array.from({ length: 12 }, (_, index) => `the REST API rest${index} is not counted`);
    const findings = runCostRules(snapshot({ containerServices: [fargateService()], entryPointGaps: gaps }), {
      supportsEdit: () => true
    });
    const sleep = findings.find(({ ruleId }) => ruleId === 'non-production-always-on');
    expect(sleep?.evidence.summary).toContain('and 9 more');
    for (const finding of findings) {
      expect(finding.evidence.summary.length).toBeLessThanOrEqual(FINDING_TEXT_LIMITS.summary);
      expect(finding.title.length).toBeLessThanOrEqual(FINDING_TEXT_LIMITS.title);
    }
  });
});
