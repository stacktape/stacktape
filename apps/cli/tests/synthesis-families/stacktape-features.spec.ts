/**
 * The features that act inside a customer's stack: what synthesis adds for one, and that it adds nothing without one.
 *
 * The `example` feature stands in for sleep and spend protection. Its switch is an environment variable that only
 * tests set.
 */
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DurableWorkflow, JsBundleLambdaPackaging, LambdaFunction, defineConfig } from '@stacktape/config-authoring';
import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { configManager } from '@domain-services/config-manager';
import {
  EXAMPLE_FEATURE_ENV,
  EXAMPLE_HOLD_SECONDS_ENV,
  EXAMPLE_LINGER_SECONDS_ENV,
  EXAMPLE_TARGET_FUNCTION_ENV
} from '@domain-services/stacktape-features/example-feature';
import type { SynthesisIdentity } from '../characterization/synthesis-fixture';
import { CliError } from '@utils/errors';
import { synthesizeFixture } from '../characterization/synthesis-fixture';
import { at, listAt, recordAt } from '../../scripts/support/json-path';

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

type Resource = { Type: string; Properties?: Record<string, unknown>; DependsOn?: string[] };
const resource = (template: CloudFormationTemplate, logicalId: string) => template.Resources[logicalId] as Resource;
const handler = () => new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' });

const oneFunction = (extra: () => Record<string, unknown> = () => ({})) =>
  defineConfig(() => ({ resources: { api: new LambdaFunction({ packaging: handler() }), ...extra() } }));

const synthesize = async (
  definedConfig: ReturnType<typeof defineConfig>,
  {
    name,
    stage = 'baseline',
    region = 'eu-west-1',
    command
  }: { name?: string; stage?: string; region?: SynthesisIdentity['region']; command?: 'dev' | 'synth' } = {}
) => {
  const template = await synthesizeFixture({
    compiledConfig: definedConfig({ ...authoringParams, stage, region }),
    workingDir: fixturesDir,
    ...((stage !== 'baseline' || region !== 'eu-west-1') && { identity: { stage, region } }),
    ...(command && { command })
  });
  if (templateOutputDirectory && name) {
    await mkdir(templateOutputDirectory, { recursive: true });
    await writeFile(join(templateOutputDirectory, `${name}.json`), `${JSON.stringify(template, null, 2)}\n`);
  }
  return template;
};

const failure = async (operation: () => Promise<unknown>) => {
  try {
    await operation();
  } catch (error) {
    return error as CliError;
  }
  throw new Error('Expected the synthesis to fail.');
};

const statements = (template: CloudFormationTemplate, roleLogicalId: string) =>
  listAt(resource(template, roleLogicalId), 'Properties', 'Policies').flatMap((policy) =>
    listAt(policy, 'PolicyDocument', 'Statement').map((statement) => recordAt(statement))
  );

const featureEnv = [
  EXAMPLE_FEATURE_ENV,
  EXAMPLE_TARGET_FUNCTION_ENV,
  EXAMPLE_HOLD_SECONDS_ENV,
  EXAMPLE_LINGER_SECONDS_ENV
];

afterEach(() => {
  for (const name of featureEnv) delete process.env[name];
});

describe('a stack with a feature that acts inside it', () => {
  test('gets the feature workflow as a durable function behind the stp-live alias', async () => {
    process.env[EXAMPLE_FEATURE_ENV] = '1';
    const template = await synthesize(oneFunction(), { name: 'stacktape-features' });
    const workflow = resource(template, 'StpExampleFunction').Properties!;

    expect(workflow).toMatchObject({
      FunctionName: 'characterization-baseline-stp_example',
      Runtime: 'nodejs22.x',
      Handler: 'index.default',
      DurableConfig: { ExecutionTimeout: 3600, RetentionPeriodInDays: 14 },
      Code: { S3Key: expect.stringMatching(/^stp_example\//) }
    });
    expect(at(workflow, 'Environment', 'Variables')).toEqual({
      STP_STACK_NAME: 'characterization-baseline',
      STP_STACK_ID: { Ref: 'AWS::StackId' },
      STP_DEPLOYMENT_BUCKET: 'stp-deployment-bucket-xxxxxxxx',
      STP_STAGE_SETTINGS_REVISION: configManager.stageSettings!.revision
    });
    expect(resource(template, 'StpExampleVersionCustomResource').Properties!.publishLambdaVersion).toMatchObject({
      functionName: { Ref: 'StpExampleFunction' }
    });
    expect(resource(template, 'StpExampleStpAlias').Properties).toMatchObject({
      FunctionName: { Ref: 'StpExampleFunction' },
      Name: 'stp-live'
    });
  });

  test('marks the workflow in the stack info, as a durable workflow of the stage', async () => {
    process.env[EXAMPLE_FEATURE_ENV] = '1';
    await synthesize(oneFunction());
    const { resources, metadata } = calculatedStackOverviewManager.stackInfoMap;

    expect(resources.stp_example).toMatchObject({
      resourceType: 'durable-workflow',
      outputs: {
        stacktapeFeature: 'example',
        functionName: 'characterization-baseline-stp_example',
        aliasName: 'stp-live',
        aliasArn: { Ref: 'StpExampleStpAlias' }
      }
    });
    expect(resources.stp_example!.referencableParams.arn!.value).toEqual({ Ref: 'StpExampleStpAlias' });
    // A user's workflow never carries the marker.
    expect(resources.api!.outputs).toEqual({});
    expect(metadata.stageSettingsRevision).toEqual({
      showDuringPrint: false,
      value: configManager.stageSettings!.revision
    });
  });

  test('gets one stage check, invoked every five minutes by a rule that may invoke only it', async () => {
    process.env[EXAMPLE_FEATURE_ENV] = '1';
    const template = await synthesize(oneFunction());
    const revision = configManager.stageSettings!.revision;

    expect(resource(template, 'StpStageCheckFunction').Properties).toMatchObject({
      FunctionName: 'characterization-baseline-stp_stageCheck',
      Runtime: 'nodejs22.x',
      Timeout: 60,
      Environment: {
        Variables: {
          STP_STAGE_SETTINGS_REVISION: revision,
          STP_INTERNAL_WORKFLOW_ALIAS_ARNS: {
            'Fn::Sub': ['{"example":"${sub0}"}', { sub0: { Ref: 'StpExampleStpAlias' } }]
          }
        }
      }
    });
    // It reports to the Console itself, where the stack's service function does, and is told nothing about that function.
    const variablesOf = (logicalId: string) =>
      (resource(template, logicalId).Properties as { Environment: { Variables: Record<string, unknown> } }).Environment
        .Variables;
    expect(variablesOf('StpStageCheckFunction')).not.toHaveProperty('STP_SERVICE_FUNCTION_NAME');
    expect(variablesOf('StpStageCheckFunction').STACKTAPE_TRPC_API_ENDPOINT).toEqual(
      variablesOf('StacktapeServiceLambdaCustomResourceFunction').STACKTAPE_TRPC_API_ENDPOINT
    );
    const rule = resource(template, 'StpStageCheckRule').Properties!;
    expect(rule).toMatchObject({ State: 'ENABLED', ScheduleExpression: 'rate(5 minutes)' });
    expect(rule.Targets).toEqual([
      {
        Id: 'stage-check',
        Arn: { 'Fn::GetAtt': ['StpStageCheckFunction', 'Arn'] },
        RetryPolicy: { MaximumRetryAttempts: 1, MaximumEventAgeInSeconds: 120 },
        InputTransformer: {
          InputPathsMap: { time: '$.time' },
          // Which release the tick belongs to, and the scheduled time. No settings.
          InputTemplate: {
            'Fn::Sub': [
              `{"stacktapeStageCheck":{"stackId":"\${sub0}","settingsRevision":"${revision}","time":"<time>"}}`,
              { sub0: { Ref: 'AWS::StackId' } }
            ]
          }
        }
      }
    ]);
    expect(resource(template, 'StpStageCheckPermission').Properties).toEqual({
      Action: 'lambda:InvokeFunction',
      Principal: 'events.amazonaws.com',
      FunctionName: { 'Fn::GetAtt': ['StpStageCheckFunction', 'Arn'] },
      SourceArn: { 'Fn::GetAtt': ['StpStageCheckRule', 'Arn'] }
    });
    expect(resource(template, 'StpStageCheckEventInvokeConfig').Properties).toMatchObject({
      MaximumRetryAttempts: 0,
      Qualifier: '$LATEST'
    });
  });

  test('gives the stage check a role that can read, start runs and keep state, and nothing that changes a resource', async () => {
    process.env[EXAMPLE_FEATURE_ENV] = '1';
    const template = await synthesize(oneFunction());
    const check = statements(template, 'StpStageCheckRole').filter(({ Action }) => !String(Action).startsWith('logs:'));
    const bucket = 'arn:${AWS::Partition}:s3:::stp-deployment-bucket-xxxxxxxx';
    const functions = 'arn:${AWS::Partition}:lambda:${AWS::Region}:${AWS::AccountId}:function';

    const records = [
      { 'Fn::Sub': `${bucket}/stacktape-feature-state.json` },
      { 'Fn::Sub': `${bucket}/stacktape-feature-state.backup.json` }
    ];
    expect(check).toEqual([
      {
        Effect: 'Allow',
        Action: ['s3:GetObject'],
        // It reads the stack's lock, to start nothing while a deploy holds it and to say when one left it behind.
        Resource: [
          { 'Fn::Sub': `${bucket}/stage-settings-*` },
          ...records,
          { 'Fn::Sub': `${bucket}/stack-operation-lock.json` }
        ]
      },
      // Only over the version it read: the role cannot create a record, or overwrite one it did not read.
      {
        Effect: 'Allow',
        Action: ['s3:PutObject'],
        Resource: records,
        Condition: { Null: { 's3:if-match': 'false' } }
      },
      { Effect: 'Allow', Action: ['lambda:InvokeFunction'], Resource: [{ Ref: 'StpExampleStpAlias' }] },
      {
        Effect: 'Allow',
        Action: ['lambda:ListDurableExecutionsByFunction'],
        Resource: [{ 'Fn::Sub': `${functions}:characterization-baseline-stp_example` }]
      }
    ]);
    // The stack's service function creates, tags and changes resources, and chooses what to do from its event. A role
    // that may invoke it can do all of that, so the stage check may not.
    expect(JSON.stringify(check)).not.toContain('stpService');
    // It never writes the lock: only a run and the CLI take it.
    const written = check.filter(({ Action }) => String(Action).includes('s3:PutObject'));
    expect(JSON.stringify(written)).not.toContain('stack-operation-lock');
  });

  test('gives the workflow a role limited to the records, its own runs and the resources of its stack', async () => {
    process.env[EXAMPLE_FEATURE_ENV] = '1';
    // The settings name another stack's function. The role still names only this stack's.
    process.env[EXAMPLE_TARGET_FUNCTION_ENV] = 'another-stack-api';
    const template = await synthesize(oneFunction());
    const workflow = statements(template, 'StpExampleRole').filter(({ Action }) => !String(Action).startsWith('logs:'));
    const bucket = 'arn:${AWS::Partition}:s3:::stp-deployment-bucket-xxxxxxxx';
    const own =
      'arn:${AWS::Partition}:lambda:${AWS::Region}:${AWS::AccountId}:function:characterization-baseline-stp_example';

    expect(configManager.stageSettings!.features.example).toEqual({
      targetFunctionArn: 'arn:aws:lambda:eu-west-1:123456789999:function:another-stack-api'
    });
    const written = [
      { 'Fn::Sub': `${bucket}/stacktape-feature-state.json` },
      { 'Fn::Sub': `${bucket}/stacktape-feature-state.backup.json` },
      { 'Fn::Sub': `${bucket}/stack-operation-lock.json` }
    ];
    const ownTagsOnly = { 'ForAllValues:StringNotLike': { 'aws:TagKeys': ['stp:*', 'aws:*'] } };
    expect(workflow).toEqual([
      {
        Effect: 'Allow',
        Action: ['s3:GetObject'],
        Resource: [{ 'Fn::Sub': `${bucket}/stage-settings-*` }, ...written]
      },
      { Effect: 'Allow', Action: ['s3:PutObject'], Resource: written, Condition: { Null: { 's3:if-match': 'false' } } },
      // Its own stack's status, to change nothing while CloudFormation changes the stack.
      { Effect: 'Allow', Action: ['cloudformation:DescribeStacks'], Resource: [{ Ref: 'AWS::StackId' }] },
      // One statement of each kind. Each names this stack's function, by its exact ARN or by this stack's exact tag.
      {
        Effect: 'Allow',
        Action: ['lambda:TagResource'],
        Resource: [{ 'Fn::GetAtt': ['ApiFunction', 'Arn'] }],
        Condition: ownTagsOnly
      },
      {
        Effect: 'Allow',
        Action: ['lambda:UntagResource'],
        Resource: [
          { 'Fn::Sub': 'arn:${AWS::Partition}:lambda:${AWS::Region}:${AWS::AccountId}:function:${ApiFunction}' }
        ],
        Condition: ownTagsOnly
      },
      { Effect: 'Allow', Action: ['lambda:ListTags'], Resource: [{ 'Fn::GetAtt': ['ApiFunction', 'Arn'] }] },
      {
        Effect: 'Allow',
        Action: ['lambda:PutFunctionRecursionConfig'],
        Resource: [{ 'Fn::Sub': 'arn:${AWS::Partition}:lambda:${AWS::Region}:${AWS::AccountId}:function:*' }],
        Condition: { StringEquals: { 'aws:ResourceTag/stp:stack-name': 'characterization-baseline' } }
      },
      {
        Effect: 'Allow',
        Action: [
          'lambda:CheckpointDurableExecution',
          'lambda:GetDurableExecutionState',
          'lambda:PauseDurableExecution'
        ],
        Resource: [{ 'Fn::Sub': own }, { 'Fn::Sub': `${own}:*` }]
      }
    ]);
    // No statement reaches every resource, and no pattern could match a stack whose name starts with this one's.
    expect(JSON.stringify(workflow)).not.toContain('"*"');
    expect(JSON.stringify(workflow)).not.toContain('characterization-baseline*');
  });

  test('keeps the workflow out of user builds, function deploys and the config, and uploads its artifact', async () => {
    process.env[EXAMPLE_FEATURE_ENV] = '1';
    await synthesize(oneFunction(() => ({ jobs: new DurableWorkflow({ packaging: handler() }) })));
    const names = (lambdas: { name: string }[]) => lambdas.map(({ name }) => name);

    expect(names(configManager.durableWorkflows)).toEqual(['jobs']);
    expect(names(configManager.allUserCodeLambdas)).toEqual(['api', 'jobs']);
    expect(names(configManager.allLambdasEligibleForHotswap)).toEqual(['api', 'jobs']);
    expect(names(configManager.allConfigResources)).toEqual(['api', 'jobs']);
    expect(names(configManager.allLambdasToUpload)).toEqual([
      'api',
      'jobs',
      'stacktapeServiceLambda',
      'stp_example',
      'stp_stageCheck'
    ]);
    // The artifact is named like the function, which no user resource can be named.
    expect(configManager.internalWorkflowFunctions.map(({ artifactName }) => artifactName)).toEqual(['stp_example']);
  });

  test('attaches no alarm to the internal workflow, while a user workflow keeps its own', async () => {
    const withUserWorkflow = oneFunction(() => ({ jobs: new DurableWorkflow({ packaging: handler() }) }));
    const without = await synthesize(withUserWorkflow);
    const alarmsOf = (template: CloudFormationTemplate) =>
      Object.entries(template.Resources)
        .filter(([, { Type }]) => Type === 'AWS::CloudWatch::Alarm')
        .map(([logicalId]) => logicalId)
        .toSorted();
    const userAlarms = alarmsOf(without);
    expect(userAlarms.length).toBeGreaterThan(0);

    process.env[EXAMPLE_FEATURE_ENV] = '1';
    const withFeature = await synthesize(withUserWorkflow);
    expect(alarmsOf(withFeature)).toEqual(userAlarms);
    expect(
      Object.keys(calculatedStackOverviewManager.stackInfoMap.resources.stp_example!.cloudformationChildResources)
    ).toEqual([
      'StpExampleRole',
      'StpExampleVersionCustomResource',
      'StpExampleStpAlias',
      'StpExampleLogGroup',
      'StpExampleFunction'
    ]);
  });

  test('writes the stage type with its source, and only a positive answer counts as non-production', async () => {
    process.env[EXAMPLE_FEATURE_ENV] = '1';
    await synthesize(oneFunction());
    expect(configManager.stageSettings).toMatchObject({
      formatVersion: 1,
      stack: {
        name: 'characterization-baseline',
        projectName: 'characterization',
        stage: 'baseline',
        region: 'eu-west-1'
      },
      stageType: { type: 'production', source: 'unknown-name', positivelyNonProduction: false },
      alertChannels: [],
      features: {
        example: { targetFunctionArn: 'arn:aws:lambda:eu-west-1:123456789999:function:characterization-baseline-api' }
      }
    });

    await synthesize(oneFunction(), { stage: 'staging' });
    expect(configManager.stageSettings!.stageType).toEqual({
      type: 'non-production',
      source: 'name',
      positivelyNonProduction: true
    });

    const declared = defineConfig(() => ({
      resources: { api: new LambdaFunction({ packaging: handler() }) },
      stackConfig: { stageType: 'non-production' as const }
    }));
    await synthesize(declared);
    expect(configManager.stageSettings!.stageType).toEqual({
      type: 'non-production',
      source: 'explicit',
      positivelyNonProduction: true
    });
  });

  test('the same settings give the same revision, and a changed setting another one', async () => {
    process.env[EXAMPLE_FEATURE_ENV] = '1';
    const first = await synthesize(oneFunction());
    const revision = configManager.stageSettings!.revision;
    const second = await synthesize(oneFunction());
    expect(configManager.stageSettings!.revision).toBe(revision);
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));

    process.env[EXAMPLE_HOLD_SECONDS_ENV] = '30';
    const changed = await synthesize(oneFunction());
    expect(configManager.stageSettings!.revision).not.toBe(revision);
    expect(
      at(
        resource(changed, 'StpStageCheckFunction'),
        'Properties',
        'Environment',
        'Variables',
        'STP_STAGE_SETTINGS_REVISION'
      )
    ).toBe(configManager.stageSettings!.revision);
  });

  test('is refused in a region without durable functions, with the reason', async () => {
    process.env[EXAMPLE_FEATURE_ENV] = '1';
    const refusal = await failure(() => synthesize(oneFunction(), { region: 'me-south-1' }));
    expect(refusal).toBeInstanceOf(CliError);
    expect(refusal.code).toBe('CONFIG_STACKTAPE_FEATURE_REGION_UNSUPPORTED');
    expect(refusal.message).toContain('cannot be used in me-south-1');
    expect(refusal.message).toContain('AWS does not offer durable functions in that region');
  });

  test('refuses a user resource whose CloudFormation names would clash, and only when the feature is on', async () => {
    const clashing = oneFunction(() => ({ stpExample: new LambdaFunction({ packaging: handler() }) }));
    const template = await synthesize(clashing);
    expect(resource(template, 'StpExampleFunction').Properties!.FunctionName).toBe(
      'characterization-baseline-stpExample'
    );

    process.env[EXAMPLE_FEATURE_ENV] = '1';
    const refusal = await failure(() => synthesize(clashing));
    expect(refusal.code).toBe('CONFIG_RESOURCE_NAME_TAKEN_BY_STACKTAPE_FEATURE');
    expect(refusal.message).toContain('`stpExample`');
    expect(refusal.hints).toContain('Rename `stpExample`.');
  });
});

describe('a stack without such a feature', () => {
  const traces = (template: CloudFormationTemplate) => [
    ...Object.keys(template.Resources).filter((logicalId) => /^Stp(Example|StageCheck)/.test(logicalId)),
    ...(JSON.stringify(template).includes('STP_STAGE_SETTINGS_REVISION') ? ['settings revision'] : []),
    ...(JSON.stringify(template).includes('stageSettingsRevision') ? ['stack info metadata'] : [])
  ];

  test('gets nothing: no function, no rule, no settings, no metadata', async () => {
    const template = await synthesize(oneFunction());
    expect(traces(template)).toEqual([]);
    expect(configManager.stacktapeFeatures).toEqual([]);
    expect(configManager.stageSettings).toBeUndefined();
    expect(configManager.internalWorkflowFunctions).toEqual([]);
    expect(configManager.stageCheckFunction).toBeUndefined();
    expect(configManager.helperLambdas.map(({ name }) => name)).toEqual(['stacktapeServiceLambda']);
    expect(Object.keys(calculatedStackOverviewManager.stackInfoMap.resources)).toEqual(['SHARED_GLOBAL', 'api']);
  });

  test('deploys in a region without durable functions as before', async () => {
    const template = await synthesize(oneFunction(), { region: 'me-south-1' });
    expect(traces(template)).toEqual([]);
  });

  test('is what a dev stack is, also with the switch on', async () => {
    process.env[EXAMPLE_FEATURE_ENV] = '1';
    const template = await synthesize(oneFunction(), { command: 'dev' });
    expect(traces(template)).toEqual([]);
  });

  test('the feature only adds: the resources of the stack without it are byte for byte the same', async () => {
    const config = oneFunction(() => ({ jobs: new DurableWorkflow({ packaging: handler() }) }));
    const without = await synthesize(config);
    process.env[EXAMPLE_FEATURE_ENV] = '1';
    const withFeature = await synthesize(config);
    for (const [logicalId, value] of Object.entries(without.Resources)) {
      expect(JSON.stringify(withFeature.Resources[logicalId]), logicalId).toBe(JSON.stringify(value));
    }
    expect(Object.keys(withFeature.Resources).length - Object.keys(without.Resources).length).toBe(11);
  });
});
