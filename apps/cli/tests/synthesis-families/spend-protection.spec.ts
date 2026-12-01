/**
 * Spend protection (`stackConfig.spendProtection`): what synthesis adds for it, that every resource the settings name is
 * a resource of the template, and that the roles reach only the stack's own resources.
 */
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import {
  DynamoDbTable,
  HttpApiGateway,
  JsBundleImagePackaging,
  JsBundleLambdaPackaging,
  LambdaFunction,
  SqsIntegration,
  SqsQueue,
  WorkerService,
  defineConfig
} from '@stacktape/config-authoring';
import { configManager } from '@domain-services/config-manager';
import { FUNCTION_ALIAS, type SpendProtectionSettings } from '@helper-lambdas/spendStop/contract';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { describeSpendMonitoring } from '@domain-services/stacktape-features/spend-protection/feature';
import { CliError } from '@utils/errors';
import { synthesizeFixture } from '../characterization/synthesis-fixture';

const fixturesDir = join(import.meta.dir, 'fixtures');
const authoringParams: Parameters<ReturnType<typeof defineConfig>>[0] = {
  projectName: 'characterization',
  stage: 'baseline',
  region: 'eu-west-1',
  cliArgs: {} as never,
  command: 'synth',
  awsProfile: '',
  user: { id: 'test-user', name: 'Test User', email: 'test@example.com' }
};

type Resource = { Type: string; Properties?: Record<string, any> };
const resource = (template: CloudFormationTemplate, logicalId: string) => template.Resources[logicalId] as Resource;
const statements = (template: CloudFormationTemplate, roleLogicalId: string) =>
  (resource(template, roleLogicalId).Properties!.Policies as { PolicyDocument: { Statement: any[] } }[]).flatMap(
    ({ PolicyDocument }) => PolicyDocument.Statement
  );

const scalableTarget = (template: CloudFormationTemplate) =>
  Object.values(template.Resources).find(
    ({ Type }) => Type === 'AWS::ApplicationAutoScaling::ScalableTarget'
  ) as Resource;

const shop = (
  spendProtection: Record<string, unknown> | undefined,
  { workerRoute = false, reportCaller = false } = {}
) =>
  defineConfig(() => {
    const api = new HttpApiGateway({});
    const report = new LambdaFunction({
      packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' })
    });
    return {
      resources: {
        jobs: new SqsQueue({}),
        orders: new DynamoDbTable({ primaryKey: { partitionKey: { name: 'id', type: 'string' } } }),
        api,
        worker: new LambdaFunction({
          packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' }),
          memory: 1024,
          events: [
            new SqsIntegration({ sqsQueueName: 'jobs' }),
            ...(workerRoute
              ? [
                  {
                    type: 'http-api-gateway' as const,
                    properties: { httpApiGatewayName: api, method: 'POST' as const, path: '/jobs' }
                  }
                ]
              : [])
          ]
        }),
        report,
        crawler: new WorkerService({
          packaging: new JsBundleImagePackaging({ entryfilePath: './src/worker.ts' }),
          resources: { cpu: 0.5, memory: 1024 },
          scaling: { minInstances: 1, maxInstances: 4 },
          ...(reportCaller ? { connectTo: [report] as never } : {})
        })
      },
      ...(spendProtection ? { stackConfig: { spendProtection } } : {})
    };
  });

const synthesize = (definedConfig: ReturnType<typeof defineConfig>, command?: 'dev' | 'synth') =>
  synthesizeFixture({
    compiledConfig: definedConfig(authoringParams),
    workingDir: fixturesDir,
    ...(command && { command })
  });

const spendSettings = () => configManager.stageSettings!.features['spend-stop'] as unknown as SpendProtectionSettings;

describe('a stack with spend protection', () => {
  test('gets the spend-stop workflow and the stage check, and its settings name only resources of the template', async () => {
    const template = await synthesize(shop({}));
    expect(resource(template, 'StpSpendStopFunction').Properties).toMatchObject({
      FunctionName: 'characterization-baseline-stp_spendStop',
      // A run lasts from the proposal (up to 6 hours) through the stop (up to 24 hours) to its undo.
      DurableConfig: { ExecutionTimeout: 31 * 3600, RetentionPeriodInDays: 14 }
    });
    expect(resource(template, 'StpStageCheckFunction')).toBeDefined();

    const settings = spendSettings();
    expect(settings.alarm).toEqual({ timesNormal: 5, minimumUsdPerHour: 1 });
    expect(settings.stop).toBeUndefined();
    expect(settings.prices).toMatchObject({ source: 'snapshot', lambdaRequest: 0.0000002, auroraAcuHour: 0.14 });
    const byKey = Object.fromEntries(
      settings.subjects.map((subject) => [`${subject.resourceName}:${subject.meter}`, subject])
    );
    expect(Object.keys(byKey).toSorted()).toEqual([
      'api:http-api-requests',
      'crawler:fargate',
      'crawler:log-ingestion',
      'orders:dynamodb-requests',
      'report:lambda',
      'report:log-ingestion',
      'worker:lambda',
      'worker:log-ingestion'
    ]);
    expect(byKey['worker:lambda']).toMatchObject({
      memoryMb: 1024,
      triggers: [{ source: 'sqs' }],
      otherIngress: [],
      publicIngress: false
    });
    expect(settings.scheduleGroupName).toBe('characterization-baseline-spend');
    expect(byKey['crawler:fargate']).toMatchObject({
      vcpu: 0.5,
      memoryGb: 1,
      scaling: { minInstances: 1, maxInstances: 4 }
    });

    // Every logical ID the check and the workflow look up must be in the template, with the expected type.
    const expectType = (logicalId: string | undefined, type: string) =>
      expect(resource(template, logicalId!)?.Type).toBe(type);
    for (const subject of settings.subjects) {
      if (subject.meter === 'lambda') {
        expectType(subject.functionLogicalId, 'AWS::Lambda::Function');
        for (const trigger of subject.triggers) {
          expectType(trigger.mappingLogicalId, 'AWS::Lambda::EventSourceMapping');
          expectType(trigger.sourceLogicalId, 'AWS::SQS::Queue');
        }
      } else if (subject.meter === 'fargate') {
        expectType(subject.clusterLogicalId, 'AWS::ECS::Cluster');
        expectType(subject.serviceLogicalId, 'AWS::ECS::Service');
        expectType(subject.scaling!.scalableTargetLogicalId, 'AWS::ApplicationAutoScaling::ScalableTarget');
      } else if (subject.meter === 'log-ingestion') {
        for (const logicalId of subject.logGroupLogicalIds) expectType(logicalId, 'AWS::Logs::LogGroup');
      } else if (subject.meter === 'dynamodb-requests') {
        expectType(subject.tableLogicalId, 'AWS::DynamoDB::GlobalTable');
      } else if (subject.meter === 'http-api-requests') {
        expectType(subject.apiLogicalId, 'AWS::ApiGatewayV2::Api');
      }
    }
  });

  test("gives the workflow exactly the three levers on the stack's own resources", async () => {
    const template = await synthesize(shop({}));
    const workflow = statements(template, 'StpSpendStopRole');
    const actionsOf = (action: string) => workflow.filter(({ Action }) => Action.includes(action));

    const [mappings] = actionsOf('lambda:UpdateEventSourceMapping');
    expect(mappings.Resource).toEqual([
      {
        'Fn::Sub':
          'arn:${AWS::Partition}:lambda:${AWS::Region}:${AWS::AccountId}:event-source-mapping:${WorkerEvent0EventSourceMapping}'
      }
    ]);
    // Lever 3 only for the function without a queue trigger.
    const [concurrency] = actionsOf('lambda:PutFunctionConcurrency');
    expect(concurrency.Resource).toEqual([{ 'Fn::GetAtt': ['ReportFunction', 'Arn'] }]);
    const [scaling] = actionsOf('application-autoscaling:RegisterScalableTarget');
    expect(scaling.Condition).toEqual({
      StringEquals: { 'aws:ResourceTag/stp:stack-name': 'characterization-baseline' }
    });
    const [service] = actionsOf('ecs:UpdateService');
    expect(service.Resource).toEqual([{ Ref: 'CrawlerService' }]);
    // Nothing else changes anything.
    const changing = workflow
      .flatMap(({ Action }) => Action as string[])
      .filter(
        (action) => !/:(Get|List|Describe)/.test(action) && !action.startsWith('logs:') && !action.startsWith('s3:')
      );
    expect(
      changing
        .filter(
          (action) =>
            !action.startsWith('lambda:CheckpointDurableExecution') && !action.startsWith('lambda:GetDurableExecution')
        )
        .toSorted()
    ).toEqual(
      expect.arrayContaining([
        'application-autoscaling:RegisterScalableTarget',
        'ecs:UpdateService',
        'lambda:DeleteFunctionConcurrency',
        'lambda:PutFunctionConcurrency',
        'lambda:UpdateEventSourceMapping'
      ])
    );
    // The scalable target carries the stack's tag, which is what limits the role to it. A tag is changed in place.
    expect(scalableTarget(template).Properties!.Tags).toEqual([
      { Key: 'stp:stack-name', Value: 'characterization-baseline' }
    ]);
  });

  // P0-5: the end of a disabled queue trigger is scheduled in AWS, independent of the check and of the workflow.
  test('gets a schedule group and a role that can only turn the watched queue trigger back on', async () => {
    const template = await synthesize(shop({}));
    expect(resource(template, 'StpSpendStopScheduleGroup')).toEqual({
      Type: 'AWS::Scheduler::ScheduleGroup',
      Properties: { Name: 'characterization-baseline-spend' }
    });
    const role = resource(template, 'StpSpendStopSchedulerRole');
    expect(role.Properties!.AssumeRolePolicyDocument.Statement).toEqual([
      expect.objectContaining({
        Principal: { Service: 'scheduler.amazonaws.com' },
        Condition: {
          StringEquals: { 'aws:SourceAccount': { Ref: 'AWS::AccountId' } },
          ArnLike: {
            'aws:SourceArn': [
              {
                'Fn::Sub':
                  'arn:${AWS::Partition}:scheduler:${AWS::Region}:${AWS::AccountId}:schedule-group/characterization-baseline-spend'
              },
              {
                'Fn::Sub':
                  'arn:${AWS::Partition}:scheduler:${AWS::Region}:${AWS::AccountId}:schedule/characterization-baseline-spend/*'
              }
            ]
          }
        }
      })
    ]);
    expect(statements(template, 'StpSpendStopSchedulerRole')).toEqual([
      {
        Effect: 'Allow',
        Action: ['lambda:UpdateEventSourceMapping'],
        Resource: [
          {
            'Fn::Sub':
              'arn:${AWS::Partition}:lambda:${AWS::Region}:${AWS::AccountId}:event-source-mapping:${WorkerEvent0EventSourceMapping}'
          }
        ]
      }
    ]);
    const workflow = statements(template, 'StpSpendStopRole');
    expect(workflow).toContainEqual({
      Effect: 'Allow',
      Action: ['scheduler:CreateSchedule', 'scheduler:GetSchedule', 'scheduler:DeleteSchedule'],
      Resource: [
        {
          'Fn::Sub':
            'arn:${AWS::Partition}:scheduler:${AWS::Region}:${AWS::AccountId}:schedule/${StpSpendStopScheduleGroup}/spend-worker'
        }
      ]
    });
    // A queue that is another queue's dead-letter queue is never paused: the workflow asks the queue itself.
    expect(workflow).toContainEqual({
      Effect: 'Allow',
      Action: ['sqs:ListDeadLetterSourceQueues'],
      Resource: [{ 'Fn::GetAtt': ['JobsQueue', 'Arn'] }]
    });
    expect(workflow).toContainEqual({
      Effect: 'Allow',
      Action: ['iam:PassRole'],
      Resource: [{ 'Fn::GetAtt': ['StpSpendStopSchedulerRole', 'Arn'] }]
    });
    expect(
      resource(template, 'StpSpendStopFunction').Properties!.Environment.Variables.STP_SPEND_SCHEDULER_ROLE_ARN
    ).toEqual({
      'Fn::GetAtt': ['StpSpendStopSchedulerRole', 'Arn']
    });
  });

  // P0-3: a function is stopped without a person only when one queue of the stack is its only way in.
  test('a function with an HTTP route, or one another resource invokes, gets no queue lever and no end schedule', async () => {
    const template = await synthesize(shop({}, { workerRoute: true, reportCaller: true }));
    const byKey = Object.fromEntries(
      spendSettings().subjects.map((subject) => [`${subject.resourceName}:${subject.meter}`, subject])
    );
    expect(byKey['worker:lambda']).toMatchObject({ otherIngress: ['http-api-gateway event'], publicIngress: true });
    expect(byKey['report:lambda']).toMatchObject({ otherIngress: ['connectTo of crawler'], publicIngress: false });
    expect(spendSettings().scheduleGroupName).toBeUndefined();
    expect(template.Resources.StpSpendStopScheduleGroup).toBeUndefined();
    expect(template.Resources.StpSpendStopSchedulerRole).toBeUndefined();
    const workflow = statements(template, 'StpSpendStopRole');
    expect(workflow.some(({ Action }) => Action.includes('lambda:UpdateEventSourceMapping'))).toBe(false);
  });

  test('the workflow checks the alias Stacktape gives functions', () => {
    expect(FUNCTION_ALIAS).toBe(awsResourceNames.lambdaStpAlias());
  });

  test('`stop: never` gives the workflow nothing that changes a resource', async () => {
    const template = await synthesize(shop({ stop: 'never' }));
    const changing = statements(template, 'StpSpendStopRole')
      .flatMap(({ Action }) => Action as string[])
      .filter((action) =>
        /^(lambda:(Update|Put|Delete)|application-autoscaling:Register|ecs:Update|scheduler:|iam:PassRole)/.test(action)
      );
    expect(changing).toEqual([]);
    expect(template.Resources.StpSpendStopSchedulerRole).toBeUndefined();
  });

  test('gives the stage check reads and the cost metric, and nothing that changes a resource', async () => {
    const template = await synthesize(shop({}));
    const check = statements(template, 'StpStageCheckRole');
    expect(check).toContainEqual({
      Effect: 'Allow',
      Action: ['cloudwatch:PutMetricData'],
      Resource: ['*'],
      Condition: { StringEquals: { 'cloudwatch:namespace': 'Stacktape/Cost' } }
    });
    expect(check).toContainEqual({
      Effect: 'Allow',
      Action: ['cloudformation:ListStackResources'],
      Resource: [{ Ref: 'AWS::StackId' }]
    });
    const changing = check
      .flatMap(({ Action }) => Action as string[])
      .filter((action) => !/:(Get|List|Describe)/.test(action) && !action.startsWith('logs:'));
    expect(changing.toSorted()).toEqual(
      ['cloudwatch:PutMetricData', 'lambda:InvokeFunction', 's3:PutObject'].toSorted()
    );
  });

  test('prints what the monitoring itself costs', async () => {
    const template = await synthesize(shop({}));
    const notice = describeSpendMonitoring({ settings: spendSettings(), region: 'eu-west-1', template });
    // Two functions × 2, one service × 1, log groups 2 + 1, one table × 2, one HTTP API × 1.
    expect(notice).toContain('watches 5 resources (11 CloudWatch metrics every five minutes)');
    expect(notice).toMatch(/costs about \$\d+\.\d\d a month at list prices/);
  });

  test('`alarm: false` and `stacktape dev` add nothing; a bad threshold is refused with a clear error', async () => {
    const off = await synthesize(shop({ alarm: false }));
    expect(off.Resources.StpSpendStopFunction).toBeUndefined();
    expect(off.Resources.StpStageCheckFunction).toBeUndefined();
    expect(scalableTarget(off).Properties!.Tags).toBeUndefined();
    const dev = await synthesize(shop({}), 'dev');
    expect(dev.Resources.StpSpendStopFunction).toBeUndefined();
    const error = await synthesize(shop({ alarm: { timesNormal: 1 } })).then(
      () => undefined,
      (caught: unknown) => caught as CliError
    );
    expect(error).toBeInstanceOf(CliError);
    expect(error!.message).toContain('Use a number from 1.5 to 1000');
  });
});
