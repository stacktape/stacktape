import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  DurableWorkflow,
  JsBundleLambdaPackaging,
  KafkaCluster,
  LambdaFunction,
  ScheduleIntegration,
  SqsIntegration,
  SqsQueue,
  defineConfig
} from '@stacktape/config-authoring';
import { synthesizeFixture } from '../characterization/synthesis-fixture';
import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { compareCodeUnits } from '@utils/misc';

const fixturesDir = join(import.meta.dir, 'fixtures');
const templateOutputDirectory = process.env.STACKTAPE_SYNTHESIS_FAMILY_TEMPLATE_OUTPUT_DIR;

const authoringParams: Parameters<ReturnType<typeof defineConfig>>[0] = {
  projectName: 'characterization',
  stage: 'baseline',
  region: 'eu-west-1',
  cliArgs: {} as never,
  command: 'synth',
  awsProfile: '',
  user: { id: 'test-user', name: 'Test User', email: 'test@example.com' }
};

const synthesize = async (definedConfig: ReturnType<typeof defineConfig>, name = 'durable-workflows') => {
  const template = await synthesizeFixture({ compiledConfig: definedConfig(authoringParams), workingDir: fixturesDir });
  if (templateOutputDirectory) {
    await mkdir(templateOutputDirectory, { recursive: true });
    await writeFile(join(templateOutputDirectory, `${name}.json`), `${JSON.stringify(template, null, 2)}\n`);
  }
  return template;
};

const json = (value: unknown) => JSON.stringify(value);

const roleStatements = (template: CloudFormationTemplate, roleLogicalId: string) => {
  const properties = template.Resources[roleLogicalId].Properties as {
    Policies?: {
      PolicyDocument: { Statement: { Effect?: string; Action: string | string[]; Resource: unknown }[] };
    }[];
  };
  return (properties.Policies ?? []).flatMap((policy: NonNullable<typeof properties.Policies>[number]) =>
    policy.PolicyDocument.Statement.map((statement): { actions: string[]; resource: unknown; denied?: true } => ({
      actions: [statement.Action].flat(),
      resource: json(statement.Resource),
      ...(statement.Effect === 'Deny' && { denied: true as const })
    }))
  );
};

const baseConfig = () =>
  defineConfig(() => {
    const jobs = new SqsQueue({ visibilityTimeoutSeconds: 1800 });
    const onboarding = new DurableWorkflow({
      packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' }),
      events: [new ScheduleIntegration({ scheduleRate: 'rate(1 day)' })]
    });
    const resize = new DurableWorkflow({
      packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' }),
      runTimeout: 1800,
      historyRetentionDays: 30,
      events: [new SqsIntegration({ sqsQueueName: 'jobs' })]
    });
    const api = new LambdaFunction({
      packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' }),
      connectTo: [onboarding]
    });
    return { resources: { jobs, onboarding, resize, api } };
  });

const synthesizeWithInvocation = (
  definedConfig: ReturnType<typeof defineConfig>,
  invocationId: string,
  deployedTemplate?: CloudFormationTemplate
) =>
  synthesizeFixture({
    compiledConfig: definedConfig(authoringParams),
    workingDir: fixturesDir,
    synthesisContext: { invocationId },
    deployedTemplate
  });

describe('durable workflows', () => {
  test('a workflow compiles to a durable function that every trigger and caller reaches through its alias', async () => {
    const template = await synthesize(baseConfig());
    const properties = (logicalId: string) => template.Resources[logicalId].Properties as Record<string, unknown>;
    expect(template.Resources.OnboardingFunction.Type).toBe('AWS::Lambda::Function');
    expect(properties('OnboardingFunction').DurableConfig).toEqual({
      ExecutionTimeout: 31622400,
      RetentionPeriodInDays: 14
    });
    expect(properties('OnboardingFunction').Timeout).toBe(300);
    expect(properties('ResizeFunction').DurableConfig).toEqual({ ExecutionTimeout: 1800, RetentionPeriodInDays: 30 });
    // A plain function stays without DurableConfig and without an alias.
    expect(properties('ApiFunction').DurableConfig).toBeUndefined();
    expect(template.Resources.ApiStpAlias).toBeUndefined();

    // The version publisher and alias always exist, and every invocation path names the alias.
    expect(template.Resources.OnboardingVersionCustomResource.Type).toBe('AWS::CloudFormation::CustomResource');
    expect(properties('OnboardingStpAlias')).toMatchObject({
      FunctionName: { Ref: 'OnboardingFunction' },
      FunctionVersion: { 'Fn::GetAtt': ['OnboardingVersionCustomResource', 'version'] },
      Name: 'stp-live'
    });
    const aliasRef = json({ Ref: 'OnboardingStpAlias' });
    expect(json((properties('OnboardingEvent0Rule').Targets as { Arn: unknown }[])[0].Arn)).toBe(aliasRef);
    expect(json(properties('OnboardingEvent0Permission').FunctionName)).toBe(aliasRef);
    expect(json(properties('ResizeEvent0EventSourceMapping').FunctionName)).toBe(json({ Ref: 'ResizeStpAlias' }));

    // The workflow's role can checkpoint, built from the known name so the role does not depend on the function.
    const checkpoint = roleStatements(template, 'OnboardingRole').find(({ actions }) =>
      actions.includes('lambda:CheckpointDurableExecution')
    );
    expect(checkpoint?.actions).toEqual([
      'lambda:CheckpointDurableExecution',
      'lambda:GetDurableExecutionState',
      'lambda:PauseDurableExecution'
    ]);
    expect(checkpoint?.resource).toContain(':function:characterization-baseline-onboarding:*');
    expect(checkpoint?.resource).not.toContain('Fn::GetAtt');

    // connectTo gives the caller the alias ARN, Invoke on that alias only, and the per-run actions on the qualified ARN.
    const environment = (properties('ApiFunction').Environment as { Variables: Record<string, unknown> }).Variables;
    expect(json(environment.STP_ONBOARDING_ARN)).toBe(aliasRef);
    expect(environment.STP_ONBOARDING_FUNCTION_NAME).toBe('characterization-baseline-onboarding');
    const apiStatements = roleStatements(template, 'ApiRole');
    // A run started on `$LATEST` or a version number would not be pinned to a deploy's code, so no statement lets the
    // caller invoke the workflow other than through `stp-live`.
    const invokeResources = apiStatements
      .filter(({ actions }) => actions.some((action) => action === 'lambda:InvokeFunction' || action === 'lambda:*'))
      .map(({ resource }) => resource);
    expect(invokeResources).toEqual([
      json('arn:aws:lambda:eu-west-1:123456789999:function:characterization-baseline-onboarding:stp-live')
    ]);
    expect(apiStatements).toContainEqual({
      actions: [
        'lambda:GetDurableExecution',
        'lambda:GetDurableExecutionHistory',
        'lambda:StopDurableExecution',
        'lambda:ResumeDurableExecution',
        'lambda:DeleteDurableExecution',
        'lambda:SendDurableExecutionCallbackSuccess',
        'lambda:SendDurableExecutionCallbackFailure',
        'lambda:SendDurableExecutionCallbackHeartbeat'
      ],
      resource: json('arn:aws:lambda:eu-west-1:123456789999:function:characterization-baseline-onboarding:*')
    });
    // A run started outside Stacktape on `$LATEST` would continue on whatever code is deployed by then: it cannot be
    // resumed. Reading and stopping it stay allowed.
    expect(apiStatements.filter(({ denied }) => denied)).toEqual([
      {
        actions: ['lambda:ResumeDurableExecution'],
        resource: json('arn:aws:lambda:eu-west-1:123456789999:function:characterization-baseline-onboarding:$LATEST*'),
        denied: true
      }
    ]);
    expect(apiStatements).toContainEqual({
      actions: ['lambda:ListDurableExecutionsByFunction'],
      resource: json('arn:aws:lambda:eu-west-1:123456789999:function:characterization-baseline-onboarding')
    });

    // Stack info: the contract other tools read.
    const info = calculatedStackOverviewManager.stackInfoMap.resources.onboarding;
    expect(info.resourceType).toBe('durable-workflow');
    expect(json(info.referencableParams.arn?.value)).toBe(aliasRef);
    expect(info.referencableParams.functionName?.value).toBe('characterization-baseline-onboarding');
    expect(info.outputs).toMatchObject({
      functionName: 'characterization-baseline-onboarding',
      aliasName: 'stp-live',
      aliasArn: { Ref: 'OnboardingStpAlias' },
      runTimeout: 31622400,
      historyRetentionDays: 14
    });
  });

  test('each published version names the deploy that published it, and an unchanged workflow keeps its version', async () => {
    const first = await synthesizeWithInvocation(baseConfig(), 'deploy-1');
    const publisher = (template: CloudFormationTemplate) =>
      template.Resources.OnboardingVersionCustomResource.Properties as {
        publishLambdaVersion: { description?: string };
      };
    expect(publisher(first).publishLambdaVersion.description).toBe('stacktape:invocation=deploy-1');
    const second = await synthesizeWithInvocation(baseConfig(), 'deploy-2', first);
    expect(publisher(second).publishLambdaVersion.description).toBe('stacktape:invocation=deploy-1');
    expect(json(publisher(second))).toBe(json(publisher(first)));
    // Anything that publishes a new version records the new deploy.
    const changed = structuredClone(first);
    (changed.Resources.OnboardingVersionCustomResource.Properties as { codeDigest: unknown }).codeDigest = 'older-code';
    const third = await synthesizeWithInvocation(baseConfig(), 'deploy-3', changed);
    expect(publisher(third).publishLambdaVersion.description).toBe('stacktape:invocation=deploy-3');
  });
});

describe('durable workflow connections', () => {
  test('a workflow in the VPC can connect to a Kafka cluster', async () => {
    const template = await synthesize(
      defineConfig(() => {
        const events = new KafkaCluster({});
        const ingest = new DurableWorkflow({
          packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' }),
          joinDefaultVpc: true,
          connectTo: [events]
        });
        return { resources: { events, ingest } };
      }),
      'durable-workflow-kafka'
    );
    const workflow = template.Resources.IngestFunction.Properties as {
      VpcConfig?: { SecurityGroupIds: unknown[] };
      Environment: { Variables: Record<string, unknown> };
    };
    expect(workflow.VpcConfig?.SecurityGroupIds.length).toBeGreaterThan(0);
    expect(Object.keys(workflow.Environment.Variables).some((name) => name.startsWith('STP_EVENTS_'))).toBe(true);
    const actions = roleStatements(template, 'IngestRole').flatMap(({ actions: statementActions }) => statementActions);
    expect(actions).toEqual(expect.arrayContaining(['kafka-cluster:Connect', 'kafka-cluster:ReadData']));
  });
});

describe('durable workflow alerts', () => {
  test('every workflow alarms on failed and timed-out runs, and a defined alarm replaces the built-in one', async () => {
    const template = await synthesize(
      defineConfig(() => ({
        resources: {
          onboarding: new DurableWorkflow({
            packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' }),
            alarms: [
              {
                trigger: { type: 'durable-workflow-failed-runs' },
                notificationChannels: [
                  { type: 'email', properties: { sender: 'alerts@example.com', recipient: 'oncall@example.com' } }
                ]
              }
            ]
          }),
          plain: new LambdaFunction({ packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' }) })
        }
      })),
      'durable-workflow-alarms'
    );
    const alarms = Object.entries(template.Resources)
      .filter(([, resource]) => resource.Type === 'AWS::CloudWatch::Alarm')
      .map(([logicalId, resource]) => ({ logicalId, properties: resource.Properties as Record<string, unknown> }));
    const functionDimension = [{ Name: 'FunctionName', Value: 'characterization-baseline-onboarding' }];
    // Each alarm takes the larger of AWS's metric and the Stacktape count from the minute check, so either one raises it.
    // Both count per minute; the check's count is read with Maximum, so a check repeated for a minute counts once.
    const watched = alarms
      .map(({ properties }) =>
        (properties.Metrics as { Id: string; MetricStat?: { Metric: Record<string, unknown> } }[])
          .filter(({ MetricStat }) => MetricStat)
          .map(({ MetricStat }) => `${MetricStat!.Metric.Namespace}/${MetricStat!.Metric.MetricName}`)
      )
      .toSorted((left, right) => compareCodeUnits(left.join(','), right.join(',')));
    expect(watched).toEqual([
      ['AWS/Lambda/DurableExecutionFailed', 'Stacktape/DurableWorkflows/FailedRuns'],
      ['AWS/Lambda/DurableExecutionTimedOut', 'Stacktape/DurableWorkflows/TimedOutRuns']
    ]);
    for (const { properties } of alarms) {
      expect(properties).toMatchObject({
        Metrics: [
          { Id: 'runs', Expression: 'MAX([FILL(aws, 0), FILL(checked, 0)])', ReturnData: true },
          { Id: 'aws', MetricStat: { Metric: { Dimensions: functionDimension }, Period: 60, Stat: 'Sum' } },
          { Id: 'checked', MetricStat: { Metric: { Dimensions: functionDimension }, Period: 60, Stat: 'Maximum' } }
        ],
        // One failed run in the last five minutes keeps the alarm firing: a burst is one notification.
        EvaluationPeriods: 5,
        DatapointsToAlarm: 1,
        ComparisonOperator: 'GreaterThanThreshold',
        Threshold: 0,
        TreatMissingData: 'notBreaching'
      });
      expect(properties).not.toHaveProperty('MetricName');
    }
    // The defined alarm keeps its index name and its channel; the timed-out one is built in.
    expect(alarms.map(({ logicalId }) => logicalId).toSorted()).toEqual([
      expect.stringContaining('DurableWorkflowFailedRunsForOnboarding0'),
      expect.stringContaining('DurableWorkflowTimedOutRunsForOnboardingBuiltIn')
    ]);
    const rules = Object.values(template.Resources).filter((resource) => resource.Type === 'AWS::Events::Rule');
    const alarmRules = rules.filter((resource) =>
      String(json((resource.Properties as { EventPattern?: unknown }).EventPattern)).includes(
        'CloudWatch Alarm State Change'
      )
    );
    expect(alarmRules).toHaveLength(2);
    // Run alarms pass CloudWatch's reason on, which lists how many runs ended; other alarms do not.
    for (const rule of alarmRules) {
      const target = (rule.Properties as { Targets: { InputTransformer: { InputPathsMap: Record<string, string> } }[] })
        .Targets[0];
      expect(target.InputTransformer.InputPathsMap.stateReason).toBe('$.detail.state.reason');
    }

    // One rule per workflow has the service Lambda count its ended runs from Lambda's API once a minute.
    const checkRules = rules.filter(
      (resource) => (resource.Properties as { ScheduleExpression?: string }).ScheduleExpression === 'rate(1 minute)'
    );
    expect(checkRules).toHaveLength(1);
    const checkRule = checkRules[0].Properties as {
      Name: string;
      Targets: { Arn: unknown; InputTransformer: { InputPathsMap: Record<string, string>; InputTemplate: string } }[];
    };
    // Its name is under the alarm-rule prefix, which the shared permission lets invoke the service Lambda.
    const permissionSourceArn = Object.values(template.Resources)
      .filter((resource) => resource.Type === 'AWS::Lambda::Permission')
      .map((resource) => (resource.Properties as { SourceArn?: { 'Fn::Sub'?: string } }).SourceArn?.['Fn::Sub'])
      .find((sourceArn) => sourceArn?.includes(':rule/characterization-baseline-alarm-'));
    const rulePrefix = permissionSourceArn!.split(':rule/')[1]!.replace(/\*$/u, '');
    expect(checkRule.Name.startsWith(rulePrefix)).toBe(true);
    expect(json(checkRule.Targets[0].Arn)).toContain('StacktapeServiceLambda');
    expect(checkRule.Targets[0].InputTransformer.InputPathsMap).toEqual({ time: '$.time' });
    expect(JSON.parse(checkRule.Targets[0].InputTransformer.InputTemplate)).toEqual({
      durableWorkflowRunCheck: {
        functionName: 'characterization-baseline-onboarding',
        workflowName: 'onboarding',
        time: '<time>'
      }
    });

    // The service Lambda may list the workflow's runs, and write the counts only into the Stacktape namespace.
    const serviceRoleStatements = Object.values(template.Resources)
      .filter((resource) => resource.Type === 'AWS::IAM::Role')
      .flatMap(
        (resource) =>
          (
            resource.Properties as {
              Policies?: {
                PolicyDocument: { Statement: { Action: string | string[]; Resource: unknown; Condition?: unknown }[] };
              }[];
            }
          ).Policies ?? []
      )
      .flatMap((policy) => policy.PolicyDocument.Statement);
    expect(
      serviceRoleStatements.filter((statement) => [statement.Action].flat().includes('cloudwatch:PutMetricData'))
    ).toEqual([
      expect.objectContaining({
        Resource: ['*'],
        Condition: { StringEquals: { 'cloudwatch:namespace': 'Stacktape/DurableWorkflows' } }
      })
    ]);
    const listStatements = serviceRoleStatements.filter(
      (statement) =>
        json(statement.Action) === json(['lambda:ListDurableExecutionsByFunction']) &&
        json(statement.Resource).includes('function:characterization-baseline-onboarding')
    );
    expect(listStatements).toHaveLength(1);
    expect(json(listStatements[0]!.Resource)).toBe(
      json([
        {
          'Fn::Sub':
            'arn:${AWS::Partition}:lambda:${AWS::Region}:${AWS::AccountId}:function:characterization-baseline-onboarding'
        }
      ])
    );
  });

  test('a stack without workflows gets no run check and no run-count permission', async () => {
    const template = await synthesize(
      defineConfig(() => ({
        resources: {
          plain: new LambdaFunction({
            packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' }),
            alarms: [{ trigger: { type: 'lambda-error-rate', properties: { thresholdPercent: 5 } } }]
          })
        }
      })),
      'durable-workflow-alarms-none'
    );
    expect(json(template)).not.toContain('durableWorkflowRunCheck');
    expect(json(template)).not.toContain('cloudwatch:PutMetricData');
    expect(json(template)).not.toContain('stateReason');
  });
});

describe('durable workflow validation', () => {
  const workflowConfig = (properties: Record<string, unknown>) =>
    defineConfig(() => ({
      resources: {
        jobs: new SqsQueue({}),
        flow: new DurableWorkflow({
          packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' }),
          ...(properties as object)
        } as ConstructorParameters<typeof DurableWorkflow>[0])
      }
    }));
  const rejects = (properties: Record<string, unknown>, message: RegExp, synthesisContext = {}) =>
    expect(
      synthesizeFixture({
        compiledConfig: workflowConfig(properties)(authoringParams),
        workingDir: fixturesDir,
        synthesisContext
      })
    ).rejects.toThrow(message);

  test('synchronous events and function-only properties are refused with what to do instead', async () => {
    await rejects(
      { events: [{ type: 'http-api-gateway', properties: { httpApiGatewayName: 'api', method: 'GET', path: '/' } }] },
      /cannot be triggered by a `http-api-gateway` event\. A HTTP API waits for a response/
    );
    await rejects({ url: { enabled: true } }, /cannot use `url`/);
    await rejects({ retries: 3 }, /Set retries in your workflow code/);
    await rejects({ deployment: { strategy: 'AllAtOnce' } }, /cannot use `deployment`/);
  });

  test('queue and stream events need a run timeout of at most 30 minutes', async () => {
    await rejects(
      { events: [{ type: 'sqs', properties: { sqsQueueName: 'jobs' } }] },
      /has a `sqs` event, so its runs can last at most 30 minutes\. Its `runTimeout` is 31622400 seconds/
    );
    await rejects({ events: [{ type: 'sqs', properties: { sqsQueueName: 'jobs' } }], runTimeout: 1801 }, /at most 30/);
    await rejects(
      { events: [{ type: 'sqs', properties: { sqsQueueName: 'jobs' } }], runTimeout: 600 },
      /can run for 600 s, longer than the visibility timeout of its trigger queue `jobs` \(30 s, the default\)/
    );
  });

  test('limits, runtimes and regions are checked before anything is built', async () => {
    await rejects({ timeout: 1801 }, /One invocation can run from 1 to 1800 seconds/);
    await rejects({ runTimeout: 31_622_401 }, /A run can last from 1 to 31622400 seconds/);
    await rejects({ runTimeout: 100, timeout: 300 }, /shorter than one invocation/);
    await rejects({ historyRetentionDays: 91 }, /run history for 1 to 90 days/);
    await rejects(
      { runtime: 'nodejs20.x' },
      /Invalid value `"nodejs20\.x"` at `\.resources\.flow\.properties\.runtime`/
    );
    await rejects({}, /cannot be deployed to me-south-1/, { region: 'me-south-1' });
  });

  test('a run alarm counts per minute and looks back at least five minutes', async () => {
    const runAlarm = (evaluation: Record<string, number>) => ({
      alarms: [{ trigger: { type: 'durable-workflow-failed-runs' }, evaluation }]
    });
    await rejects(runAlarm({ period: 300 }), /sets `period: 300`\. Run alarms count runs per minute/);
    await rejects(runAlarm({ evaluationPeriods: 2 }), /sets `evaluationPeriods: 2`\. Run alarms look back at least 5/);
    await rejects(runAlarm({ breachedPeriods: 6 }), /sets `breachedPeriods: 6`, more than its `evaluationPeriods`/);
    const template = await synthesizeFixture({
      compiledConfig: workflowConfig(runAlarm({ period: 60, evaluationPeriods: 10, breachedPeriods: 2 }))(
        authoringParams
      ),
      workingDir: fixturesDir
    });
    const failedRunsAlarm = Object.entries(template.Resources).find(
      ([logicalId, resource]) => resource.Type === 'AWS::CloudWatch::Alarm' && logicalId.includes('FailedRuns')
    )![1].Properties;
    expect(failedRunsAlarm).toMatchObject({ EvaluationPeriods: 10, DatapointsToAlarm: 2 });
  });

  test('a function may run for up to 30 minutes per invocation', async () => {
    const template = await synthesizeFixture({
      compiledConfig: defineConfig(() => ({
        resources: {
          slow: new LambdaFunction({
            packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' }),
            timeout: 1800
          })
        }
      }))(authoringParams),
      workingDir: fixturesDir
    });
    expect((template.Resources.SlowFunction.Properties as { Timeout: number }).Timeout).toBe(1800);
  });
});

describe('changing a deployed resource between function and durable workflow', () => {
  const asFunction = defineConfig(() => ({
    resources: {
      onboarding: new LambdaFunction({ packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' }) })
    }
  }));
  const asWorkflow = defineConfig(() => ({
    resources: {
      onboarding: new DurableWorkflow({
        packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' }),
        runTimeout: 3600
      })
    }
  }));

  test('is refused before the deploy, with a rename as the way out', async () => {
    const deployedFunction = await synthesize(asFunction, 'onboarding-as-function');
    await expect(
      synthesizeFixture({
        compiledConfig: asWorkflow(authoringParams),
        workingDir: fixturesDir,
        deployedTemplate: deployedFunction
      })
    ).rejects.toThrow(/`onboarding` is deployed as a function and is now a durable workflow/);
    const deployedWorkflow = await synthesize(asWorkflow, 'onboarding-as-workflow');
    await expect(
      synthesizeFixture({
        compiledConfig: asFunction(authoringParams),
        workingDir: fixturesDir,
        deployedTemplate: deployedWorkflow
      })
    ).rejects.toThrow(/is deployed as a durable workflow and is now a function/);
  });

  test('a changed run timeout or retention updates the deployed workflow in place', async () => {
    const deployedWorkflow = await synthesize(asWorkflow, 'onboarding-as-workflow');
    const longer = defineConfig(() => ({
      resources: {
        onboarding: new DurableWorkflow({
          packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' }),
          runTimeout: 7200,
          historyRetentionDays: 30
        })
      }
    }));
    const template = await synthesizeFixture({
      compiledConfig: longer(authoringParams),
      workingDir: fixturesDir,
      deployedTemplate: deployedWorkflow
    });
    expect((template.Resources.OnboardingFunction.Properties as Record<string, unknown>).DurableConfig).toEqual({
      ExecutionTimeout: 7200,
      RetentionPeriodInDays: 30
    });
  });
});
