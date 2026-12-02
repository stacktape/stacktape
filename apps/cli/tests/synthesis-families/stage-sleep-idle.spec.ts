/**
 * `stackConfig.sleep.whenIdle`: what the stage's settings say about its traffic and queues, the waker and what a sleep
 * swaps routes to, the roles, the CDN in front, and which configs are refused.
 */
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { configManager } from '@domain-services/config-manager';
import type { StagePowerSettings } from '@helper-lambdas/stagePower/contract';
import type { CliError } from '@utils/errors';
import { synthesizeFixture } from '../characterization/synthesis-fixture';

const fixturesDir = join(import.meta.dir, 'fixtures');
const packaging = { type: 'js-bundle', properties: { entryfilePath: './src/web.ts' } };
const resources = { cpu: 0.25, memory: 512 };

const stageResources = {
  // Behind an HTTP API, with a CDN in front.
  api: { type: 'web-service', properties: { packaging, resources, cdn: { enabled: true } } },
  // Behind a load balancer, with a domain of its own.
  web: {
    type: 'web-service',
    properties: {
      packaging,
      resources,
      loadBalancing: { type: 'application-load-balancer' },
      customDomains: [
        {
          domainName: 'web.example.com',
          disableDnsRecordCreation: true,
          customCertificateArn: 'arn:aws:acm:eu-west-1:111111111111:certificate/abc'
        }
      ]
    }
  },
  worker: { type: 'worker-service', properties: { packaging, resources, connectTo: ['jobs'] } },
  jobs: { type: 'sqs-queue', properties: {} }
};

type Template = CloudFormationTemplate & {
  Resources: Record<string, { Type: string; Properties?: Record<string, any> }>;
};

const synthesize = async ({
  sleep,
  stage = 'preview',
  resources: configResources = stageResources
}: {
  sleep?: unknown;
  stage?: string;
  resources?: Record<string, unknown>;
}) =>
  (await synthesizeFixture({
    compiledConfig: {
      config: { stackConfig: sleep ? { sleep } : {}, resources: configResources }
    } as never,
    workingDir: fixturesDir,
    identity: { stage }
  })) as Template;

const failure = async (operation: () => Promise<unknown>) => {
  try {
    await operation();
  } catch (error) {
    return error as CliError;
  }
  throw new Error('Expected the synthesis to fail.');
};

const powerSettings = () => configManager.stageSettings!.features['stage-power'] as StagePowerSettings;
const statements = (template: Template, roleLogicalId: string) =>
  (template.Resources[roleLogicalId]!.Properties!.Policies as { PolicyDocument: { Statement: any[] } }[]).flatMap(
    ({ PolicyDocument }) => PolicyDocument.Statement
  );
const actionsOf = (policy: { Action: string | string[] }[]) => policy.flatMap(({ Action }) => [Action].flat());

/** The resources each resource refers to: `Ref`, `Fn::GetAtt`, `${...}` in `Fn::Sub`, and `DependsOn`. */
const referencesOf = (template: Template) => {
  const names = new Set(Object.keys(template.Resources));
  const found = (value: unknown, into: Set<string>): void => {
    if (Array.isArray(value)) return value.forEach((item) => found(item, into));
    if (!value || typeof value !== 'object') return;
    for (const [key, inner] of Object.entries(value)) {
      if (key === 'Ref' && typeof inner === 'string' && names.has(inner)) into.add(inner);
      else if (key === 'Fn::GetAtt') {
        const target = Array.isArray(inner) ? inner[0] : String(inner).split('.')[0];
        if (names.has(target)) into.add(target);
      } else if (key === 'Fn::Sub') {
        const text = Array.isArray(inner) ? inner[0] : inner;
        for (const [, reference] of String(text).matchAll(/\$\{([^}!.]+)[^}]*\}/g)) {
          if (names.has(reference!)) into.add(reference!);
        }
        if (Array.isArray(inner)) found(inner[1], into);
      } else found(inner, into);
    }
  };
  return new Map(
    Object.entries(template.Resources).map(([name, resource]) => {
      const into = new Set<string>();
      found(resource.Properties, into);
      for (const dependency of [(resource as { DependsOn?: string | string[] }).DependsOn ?? []].flat())
        into.add(dependency);
      return [name, into];
    })
  );
};

/** A circle of references that CloudFormation would refuse, or `undefined`. */
const findCycle = (template: Template): string[] | undefined => {
  const graph = referencesOf(template);
  const state = new Map<string, 'visiting' | 'done'>();
  const path: string[] = [];
  const visit = (name: string): string[] | undefined => {
    if (state.get(name) === 'done') return undefined;
    if (state.get(name) === 'visiting') return [...path.slice(path.indexOf(name)), name];
    state.set(name, 'visiting');
    path.push(name);
    for (const next of graph.get(name) ?? []) {
      const cycle = visit(next);
      if (cycle) return cycle;
    }
    path.pop();
    state.set(name, 'done');
    return undefined;
  };
  for (const name of graph.keys()) {
    const cycle = visit(name);
    if (cycle) return cycle;
  }
  return undefined;
};

describe('a stage with sleep.whenIdle', () => {
  test("the settings name its entry points, its workers' queues and every route to swap", async () => {
    await synthesize({ sleep: { whenIdle: { afterMinutes: 20 } } });
    expect(powerSettings().whenIdle).toEqual({
      afterMinutes: 20,
      backgroundRequestsPerMinute: 3,
      entryPoints: [
        { kind: 'http-api', resourceName: 'api.httpApiGateway', logicalId: 'ApiApi' },
        { kind: 'load-balancer', resourceName: 'web.loadBalancer', logicalId: 'WebLoadBalancer' }
      ],
      queues: [{ resourceName: 'jobs', logicalId: 'JobsQueue' }],
      swaps: [
        {
          kind: 'http-api-route',
          resourceName: 'api',
          apiLogicalId: 'ApiApi',
          routeLogicalId: 'StpApiAnyProxyRoute',
          integrationLogicalId: 'ApiApiToPort3000Integration',
          wakerIntegrationLogicalId: 'StpStageWakerApiIntegration'
        },
        {
          kind: 'listener-rule',
          resourceName: 'web',
          ruleLogicalId: 'WebPort443Priority3ListenerRule',
          targetGroupLogicalId: 'WebWebToPort3000TargetGroup',
          wakerTargetGroupLogicalId: 'StpStageWakerWebTargetGroup'
        }
      ]
    });
  });

  test('the waker and its counterparts exist, and nothing points at them yet', async () => {
    const template = await synthesize({ sleep: { whenIdle: true } });
    expect(powerSettings().whenIdle!.afterMinutes).toBe(30);
    expect(template.Resources.StpStageWakerFunction!.Properties).toMatchObject({
      FunctionName: 'characterization-preview-stp_stageWaker',
      Runtime: 'nodejs22.x',
      Timeout: 10
    });
    expect(template.Resources.StpStageWakerApiIntegration!.Properties).toEqual({
      ApiId: { Ref: 'ApiApi' },
      IntegrationType: 'AWS_PROXY',
      IntegrationUri: { 'Fn::GetAtt': ['StpStageWakerFunction', 'Arn'] },
      PayloadFormatVersion: '2.0'
    });
    expect(template.Resources.StpStageWakerApiPermission!.Properties).toMatchObject({
      Principal: 'apigateway.amazonaws.com',
      FunctionName: { 'Fn::GetAtt': ['StpStageWakerFunction', 'Arn'] }
    });
    expect(template.Resources.StpStageWakerWebTargetGroup!.Properties).toMatchObject({
      TargetType: 'lambda',
      Targets: [{ Id: { 'Fn::GetAtt': ['StpStageWakerFunction', 'Arn'] } }]
    });
    expect(template.Resources.StpStageWakerWebTargetGroupPermission!.Properties).toMatchObject({
      Principal: 'elasticloadbalancing.amazonaws.com'
    });
    // The deploy leaves the routes where they lead: to the services. Only a sleep swaps them.
    expect(template.Resources.StpApiAnyProxyRoute!.Properties!.Target).toEqual({
      'Fn::Join': ['/', ['integrations', { Ref: 'ApiApiToPort3000Integration' }]]
    });
    expect(template.Resources.WebPort443Priority3ListenerRule!.Properties!.Actions).toEqual([
      { Type: 'forward', Order: 1, TargetGroupArn: { Ref: 'WebWebToPort3000TargetGroup' } }
    ]);
    // Deleting a sleeping stage deletes the route and the rule before what they lead to while asleep.
    expect([template.Resources.StpApiAnyProxyRoute!.DependsOn].flat()).toContain('StpStageWakerApiIntegration');
    expect([template.Resources.WebPort443Priority3ListenerRule!.DependsOn].flat()).toContain(
      'StpStageWakerWebTargetGroup'
    );
    // The waker's environment names its own stack's workflow, nothing of a request.
    const environment = template.Resources.StpStageWakerFunction!.Properties!.Environment.Variables;
    expect(Object.keys(environment).toSorted()).toEqual(
      expect.arrayContaining([
        'STP_DEPLOYMENT_BUCKET',
        'STP_INTERNAL_WORKFLOW_ALIAS_ARNS',
        'STP_STACK_NAME',
        'STP_STAGE_SETTINGS_REVISION'
      ])
    );
  });

  test('CloudFormation can order the template: no circle of references', async () => {
    expect(findCycle(await synthesize({ sleep: { whenIdle: true } }))).toBeUndefined();
  });

  test('a CDN in front keeps no 503', async () => {
    const template = await synthesize({ sleep: { whenIdle: true } });
    expect(template.Resources.ApiCdnDistribution0!.Properties!.DistributionConfig.CustomErrorResponses).toEqual([
      { ErrorCode: 503, ErrorCachingMinTTL: 0 }
    ]);
  });

  test("the waker may only read the settings, keep the state record and start its own stack's wake", async () => {
    const template = await synthesize({ sleep: { whenIdle: true } });
    const waker = statements(template, 'StpStageWakerRole');
    expect(actionsOf(waker).toSorted()).toEqual(
      expect.arrayContaining(['lambda:InvokeFunction', 's3:GetObject', 's3:PutObject'])
    );
    // Nothing else, beside what every function has for its own logs.
    const own = actionsOf(waker).filter((action) => !action.startsWith('logs:') && !action.startsWith('xray:'));
    expect([...new Set(own)].toSorted()).toEqual(['lambda:InvokeFunction', 's3:GetObject', 's3:PutObject']);
    const invoke = waker.find(({ Action }) => [Action].flat().includes('lambda:InvokeFunction'));
    // Written out, not referenced: the routes depend on the waker, and the workflow's role names the routes.
    expect(invoke.Resource).toEqual([
      {
        'Fn::Sub':
          'arn:${AWS::Partition}:lambda:${AWS::Region}:${AWS::AccountId}:function:characterization-preview-stp_stagePower:stp-live'
      }
    ]);
    const put = waker.find(({ Action }) => [Action].flat().includes('s3:PutObject'));
    expect(put.Condition).toEqual({ Null: { 's3:if-match': 'false' } });
  });

  test("the workflow may swap exactly the stack's own routes and rules", async () => {
    const template = await synthesize({ sleep: { whenIdle: true } });
    const policy = statements(template, 'StpStagePowerRole');
    const allowing = (action: string) => policy.filter(({ Action }) => [Action].flat().includes(action));
    expect(allowing('apigateway:PATCH')).toEqual([
      {
        Effect: 'Allow',
        Action: ['apigateway:GET', 'apigateway:PATCH'],
        Resource: [
          {
            'Fn::Sub': 'arn:${AWS::Partition}:apigateway:${AWS::Region}::/apis/${ApiApi}/routes/${StpApiAnyProxyRoute}'
          }
        ]
      }
    ]);
    expect(allowing('elasticloadbalancing:ModifyRule')).toEqual([
      {
        Effect: 'Allow',
        Action: ['elasticloadbalancing:ModifyRule'],
        Resource: [{ Ref: 'WebPort443Priority3ListenerRule' }]
      }
    ]);
  });

  test('the check reads request counts and queue depths, and changes nothing', async () => {
    const template = await synthesize({ sleep: { whenIdle: true } });
    const check = statements(template, 'StpStageCheckRole');
    const actions = actionsOf(check);
    expect(actions).toEqual(
      expect.arrayContaining([
        'cloudwatch:GetMetricData',
        'sqs:GetQueueAttributes',
        'cloudformation:ListStackResources'
      ])
    );
    const queues = check.find(({ Action }) => [Action].flat().includes('sqs:GetQueueAttributes'));
    expect(queues.Resource).toEqual([{ 'Fn::GetAtt': ['JobsQueue', 'Arn'] }]);
    expect(actions.filter((action) => /sqs:(Receive|Delete|Send)|ModifyRule|apigateway:PATCH/.test(action))).toEqual(
      []
    );
  });

  test('with uptime checks in the config, their probes count as no traffic too', async () => {
    await synthesize({
      sleep: { whenIdle: true },
      resources: {
        ...stageResources,
        ping: { type: 'uptime-check', properties: { url: 'https://example.com', intervalSeconds: 30 } }
      }
    });
    // Three probe regions when the check names none, twice a minute each.
    expect(powerSettings().whenIdle!.backgroundRequestsPerMinute).toBe(3 + 3 * 2);
  });
});

describe('a stage with sleep but without whenIdle', () => {
  test('gets no waker, no second integration, no CDN change and no swap permission', async () => {
    const template = await synthesize({ sleep: { awakeHours: { timezone: 'UTC', from: '08:00', to: '19:00' } } });
    expect(powerSettings().whenIdle).toBeUndefined();
    expect(Object.keys(template.Resources).filter((logicalId) => logicalId.includes('StageWaker'))).toEqual([]);
    expect(template.Resources.ApiCdnDistribution0!.Properties!.DistributionConfig.CustomErrorResponses).toBeUndefined();
    const policy = actionsOf(statements(template, 'StpStagePowerRole'));
    expect(policy.filter((action) => /apigateway|ModifyRule/.test(action))).toEqual([]);
    const check = actionsOf(statements(template, 'StpStageCheckRole'));
    // The core's queue-retention watch reads CloudWatch and queue depths; finding entry points is whenIdle's alone.
    expect(check.filter((action) => /ListStackResources/.test(action))).toEqual([]);
  });
});

describe('a whenIdle that cannot work is refused before anything is built', () => {
  test.each([[9], [10.5], [1441]])('afterMinutes %p', async (afterMinutes) => {
    const error = await failure(() => synthesize({ sleep: { whenIdle: { afterMinutes } } }));
    expect(error.code).toBe('CONFIG_SLEEP_WHEN_IDLE_MINUTES_INVALID');
  });

  test('a service behind a network load balancer cannot be woken by a visit, unless it is kept awake', async () => {
    const nlbResources = {
      tcp: {
        type: 'web-service',
        properties: {
          packaging,
          resources,
          loadBalancing: { type: 'network-load-balancer', properties: { ports: [{ port: 8080, protocol: 'TCP' }] } }
        }
      }
    };
    const error = await failure(() => synthesize({ sleep: { whenIdle: true }, resources: nlbResources }));
    expect(error.code).toBe('CONFIG_SLEEP_WHEN_IDLE_NO_WAKE_PATH');
    expect(error.message).toContain('`tcp`');
    await synthesize({ sleep: { whenIdle: true, keepAwake: ['tcp'] }, resources: nlbResources });
    expect(powerSettings().whenIdle!.swaps).toEqual([]);
  });

  test('production is refused as for any sleep', async () => {
    const error = await failure(() => synthesize({ sleep: { whenIdle: true }, stage: 'production' }));
    expect(error.code).toBe('CONFIG_SLEEP_NOT_ALLOWED_IN_PRODUCTION');
  });
});
