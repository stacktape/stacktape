/**
 * Resource families synthesize into valid, connected templates (J2.4).
 *
 * Each family that had no synthesis coverage gets one representative configuration through the real synthesis path
 * (`synthesizeFixture`, credential-free). The assertions state the connections a customer relies on: references
 * between the family's CloudFormation resources, the IAM permissions a workload receives, and the routing a request
 * takes. With `STACKTAPE_SYNTHESIS_FAMILY_TEMPLATE_OUTPUT_DIR` set, every synthesized template is written there so
 * `run-with-cfn-lint.ts` can validate it with cfn-lint.
 */
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { describe, expect, spyOn, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ECSClient, UpdateServiceCommand, type UpdateServiceCommandInput } from '@aws-sdk/client-ecs';
import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { configManager } from '@domain-services/config-manager';
import { ec2Manager } from '@domain-services/ec2-manager';
import { vpcManager } from '@domain-services/vpc-manager';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { operationProgress, operationSession } from '@application-services/operation-manager';
import { tuiManager } from '@application-services/tui-manager';
import { updateEcsService } from '../../src/commands/_utils/cw-deployment';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { getDefaultUserPoolDomainPrefix, getUserPoolDomainPrefix } from '@stacktape/naming/domain-names';
import {
  AgentCoreBrowser,
  AgentCoreCodeInterpreter,
  AgentCoreGateway,
  AgentCoreMemory,
  AgentCoreRuntime,
  AwsCdkConstruct,
  Bucket,
  Convex,
  CustomResourceDefinition,
  CustomResourceInstance,
  DockerfilePackaging,
  HttpApiGateway,
  HttpApiIntegration,
  JsBundleImagePackaging,
  JsBundleLambdaPackaging,
  LambdaFunction,
  MultiContainerWorkload,
  PrivateService,
  Redis,
  WebService,
  UserAuthPool,
  WebAppFirewall,
  WorkerService,
  defineConfig
} from '@stacktape/config-authoring';
import type { RedisProps } from '@stacktape/config/redis';
import type { UserAuthPoolProps } from '@stacktape/config/user-pools';
import { validateConfigStructure } from '@domain-services/config-manager/utils/validation';
import { existingResourcesOf, synthesizeFixture } from '../characterization/synthesis-fixture';
import { deploymentArtifactManager } from '@domain-services/deployment-artifact-manager';
import {
  findAllSpotServices,
  keepFargateCapacityProvidersForRollback,
  usesSpotCapacityProviders,
  validateFargateCapacityTransitions
} from '@domain-services/template-manager/fargate-capacity';
import { checkRollbackCapacity } from '../../src/commands/rollback';
import { defined } from '../defined';
import { at, listAt, listOrEmptyAt, recordAt, textAt } from '../../scripts/support/json-path';

const fixturesDir = join(import.meta.dir, 'fixtures');
const templateOutputDirectory = process.env.STACKTAPE_SYNTHESIS_FAMILY_TEMPLATE_OUTPUT_DIR;

type Resource = { Type: string; Properties?: Record<string, unknown>; DependsOn?: string[] };

const authoringParams: Parameters<ReturnType<typeof defineConfig>>[0] = {
  projectName: 'characterization',
  stage: 'baseline',
  region: 'eu-west-1',
  cliArgs: {} as never,
  command: 'synth',
  awsProfile: '',
  user: { id: 'test-user', name: 'Test User', email: 'test@example.com' }
};

const synthesizeFamily = async (family: string, definedConfig: ReturnType<typeof defineConfig>) => {
  const template = await synthesizeFixture({ compiledConfig: definedConfig(authoringParams), workingDir: fixturesDir });
  if (templateOutputDirectory) {
    await mkdir(templateOutputDirectory, { recursive: true });
    await writeFile(join(templateOutputDirectory, `${family}.json`), `${JSON.stringify(template, null, 2)}\n`);
  }
  return template;
};

const resourcesOfType = (template: CloudFormationTemplate, type: string) =>
  Object.entries(template.Resources as Record<string, Resource>).filter(([, resource]) => resource.Type === type);

const onlyResourceOfType = (template: CloudFormationTemplate, type: string) => {
  const matches = resourcesOfType(template, type);
  expect(matches.map(([logicalId]) => logicalId)).toHaveLength(1);
  return { logicalId: matches[0][0], resource: matches[0][1] };
};

const json = (value: unknown) => JSON.stringify(value);

/**
 * Every `Ref` and `Fn::GetAtt` target must exist as a resource or a parameter, and every `DependsOn` entry as a
 * resource. cfn-lint also checks it; this keeps the failure readable.
 */
const expectReferencesResolve = (template: CloudFormationTemplate) => {
  const resources = template.Resources as Record<string, Resource>;
  const known = new Set([...Object.keys(resources), ...Object.keys(template.Parameters ?? {})]);
  const pseudo = (name: string) => name.startsWith('AWS::');
  const missing = new Set<string>();
  const walk = (value: unknown) => {
    if (Array.isArray(value)) return value.forEach(walk);
    if (!value || typeof value !== 'object') return;
    const record = value as Record<string, unknown>;
    if (typeof record.Ref === 'string' && !pseudo(record.Ref) && !known.has(record.Ref)) missing.add(record.Ref);
    const getAtt = record['Fn::GetAtt'];
    if (Array.isArray(getAtt) && typeof getAtt[0] === 'string' && !known.has(getAtt[0])) missing.add(getAtt[0]);
    Object.values(record).forEach(walk);
  };
  walk(template.Resources);
  walk(template.Outputs);
  Object.entries(resources).forEach(([logicalId, resource]) =>
    [resource.DependsOn ?? []]
      .flat()
      .filter((dependency) => !(dependency in resources))
      .forEach((dependency) => missing.add(`${logicalId} DependsOn ${dependency}`))
  );
  expect([...missing]).toEqual([]);
};

/** Flattened IAM statements of a role, so a permission can be asserted regardless of policy grouping. */
const roleStatements = (template: CloudFormationTemplate, roleLogicalId: string) => {
  const role = template.Resources[roleLogicalId] as Resource;
  expect(role?.Type).toBe('AWS::IAM::Role');
  return listOrEmptyAt(role, 'Properties', 'Policies').flatMap((policy) =>
    listAt(policy, 'PolicyDocument', 'Statement').map((statement) => ({
      actions: [at(statement, 'Action')].flat().map((action) => textAt(action)),
      resource: json(at(statement, 'Resource'))
    }))
  );
};

describe('AgentCore family', () => {
  const config = () =>
    defineConfig(() => {
      const tools = new LambdaFunction({
        packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/tool.ts' })
      });
      const agentMemory = new AgentCoreMemory({ eventRetentionDays: 45 });
      const agentGateway = new AgentCoreGateway({
        authorizer: { type: 'none' },
        searchType: 'SEMANTIC',
        tools: [
          {
            name: 'lookupOrder',
            function: 'tools',
            toolSchema: [
              {
                name: 'lookupOrder',
                description: 'Looks up an order',
                inputSchema: {
                  type: 'object',
                  properties: { orderId: { type: 'string' }, priority: { type: 'string', enum: ['low', 'high'] } },
                  required: ['orderId'],
                  additionalProperties: false
                }
              }
            ]
          }
        ]
      });
      const recordings = new Bucket({});
      const agentBrowser = new AgentCoreBrowser({
        recording: { enabled: true, bucketName: "$ResourceParam('recordings', 'name')", prefix: 'sessions/' }
      });
      const agentInterpreter = new AgentCoreCodeInterpreter({});
      const supportAgent = new AgentCoreRuntime({
        packaging: new DockerfilePackaging({ buildContextPath: './agent' }),
        protocol: 'HTTP',
        useMemory: 'agentMemory',
        useGateway: 'agentGateway',
        useBrowser: 'agentBrowser',
        useCodeInterpreter: 'agentInterpreter',
        // A moving endpoint plus a pinned `default` one, listed second so the default is chosen by name, not position.
        endpoints: ['chat', { name: 'default', runtimeVersion: '1' }],
        environment: { MODEL: 'anthropic.claude' },
        lifecycle: { maxLifetimeSeconds: 7200, idleTimeoutSeconds: 300 }
      });
      return {
        resources: { tools, agentMemory, agentGateway, recordings, agentBrowser, agentInterpreter, supportAgent }
      };
    });

  test('runtime references memory, gateway, browser and code interpreter and may use them', async () => {
    const template = await synthesizeFamily('agentcore', config());
    expectReferencesResolve(template);

    const memory = onlyResourceOfType(template, 'AWS::BedrockAgentCore::Memory');
    const gateway = onlyResourceOfType(template, 'AWS::BedrockAgentCore::Gateway');
    const browser = onlyResourceOfType(template, 'AWS::BedrockAgentCore::BrowserCustom');
    const interpreter = onlyResourceOfType(template, 'AWS::BedrockAgentCore::CodeInterpreterCustom');
    const runtime = onlyResourceOfType(template, 'AWS::BedrockAgentCore::Runtime');
    const target = onlyResourceOfType(template, 'AWS::BedrockAgentCore::GatewayTarget');

    // The `chat` endpoint follows the runtime's current version; `default` stays pinned to version 1 and is the
    // endpoint other resources reference, although it was listed second.
    const chatEndpointId = cfLogicalNames.agentCoreRuntimeEndpoint('supportAgent', 'chat');
    const defaultEndpointId = cfLogicalNames.agentCoreRuntimeEndpoint('supportAgent', 'default');
    expect(
      resourcesOfType(template, 'AWS::BedrockAgentCore::RuntimeEndpoint')
        .map(([id]) => id)
        .sort()
    ).toEqual([chatEndpointId, defaultEndpointId].sort());
    const endpoint = { logicalId: chatEndpointId, resource: template.Resources[chatEndpointId] as Resource };
    expect(endpoint.resource.Properties?.AgentRuntimeVersion).toEqual({
      'Fn::GetAtt': [runtime.logicalId, 'AgentRuntimeVersion']
    });
    expect((template.Resources[defaultEndpointId] as Resource).Properties?.AgentRuntimeVersion).toBe('1');
    expect(
      defined(
        calculatedStackOverviewManager.stackInfoMap.resources.supportAgent.referencableParams.endpointArn,
        'the endpointArn parameter'
      ).value
    ).toEqual({
      Ref: defaultEndpointId
    });

    // The gateway exposes the tool with its schema in AgentCore's capitalized shape; enum and additionalProperties
    // have no AgentCore equivalent and are dropped.
    expect(memory.resource.Properties?.EventExpiryDuration).toBe(45);
    expect(gateway.resource.Properties).toMatchObject({
      AuthorizerType: 'NONE',
      ProtocolType: 'MCP',
      ProtocolConfiguration: { Mcp: { SearchType: 'SEMANTIC' } }
    });
    expect(
      at(target.resource.Properties, 'TargetConfiguration', 'Mcp', 'Lambda', 'ToolSchema', 'InlinePayload')
    ).toEqual([
      {
        Name: 'lookupOrder',
        Description: 'Looks up an order',
        InputSchema: {
          Type: 'object',
          Properties: { orderId: { Type: 'string' }, priority: { Type: 'string' } },
          Required: ['orderId']
        }
      }
    ]);

    // Browser sessions record into the stack's own bucket, and the browser role may write exactly that prefix.
    const recordingsBucket = resourcesOfType(template, 'AWS::S3::Bucket').find(([id]) => id.startsWith('Recordings'));
    expect(recordingsBucket).toBeDefined();
    const bucketName = { Ref: recordingsBucket![0] };
    expect(browser.resource.Properties?.RecordingConfig).toEqual({
      Enabled: true,
      S3Location: { Bucket: bucketName, Prefix: 'sessions/' }
    });
    const browserStatements = roleStatements(
      template,
      textAt(browser.resource.Properties, 'ExecutionRoleArn', 'Fn::GetAtt', 0)
    );
    expect(browserStatements.find(({ actions }) => actions.includes('s3:ListBucket'))?.resource).toBe(
      json([{ 'Fn::Join': ['', ['arn:aws:s3:::', bucketName]] }])
    );
    expect(browserStatements.find(({ actions }) => actions.includes('s3:PutObject'))?.resource).toBe(
      json([{ 'Fn::Join': ['', ['arn:aws:s3:::', bucketName, '/', 'sessions/', '*']] }])
    );

    // The runtime learns the IDs and URL of what it uses through its environment.
    const environment = json(runtime.resource.Properties?.EnvironmentVariables);
    expect(environment).toContain(json({ 'Fn::GetAtt': [memory.logicalId, 'MemoryId'] }));
    expect(environment).toContain(json({ 'Fn::GetAtt': [gateway.logicalId, 'GatewayUrl'] }));
    expect(environment).toContain(json({ 'Fn::GetAtt': [browser.logicalId, 'BrowserId'] }));
    expect(environment).toContain(json({ 'Fn::GetAtt': [interpreter.logicalId, 'CodeInterpreterId'] }));
    expect(environment).toContain('"MODEL"');
    expect(runtime.resource.Properties?.ProtocolConfiguration).toBe('HTTP');
    expect(runtime.resource.Properties?.LifecycleConfiguration).toMatchObject({
      MaxLifetime: 7200,
      IdleRuntimeSessionTimeout: 300
    });

    // The endpoint serves this runtime; the gateway target invokes the tools function.
    expect(json(endpoint.resource.Properties?.AgentRuntimeId)).toContain(runtime.logicalId);
    expect(json(target.resource.Properties?.GatewayIdentifier)).toContain(gateway.logicalId);
    const toolsFunction = resourcesOfType(template, 'AWS::Lambda::Function').find(([logicalId]) =>
      logicalId.startsWith('Tools')
    );
    expect(toolsFunction).toBeDefined();
    expect(json(target.resource.Properties?.TargetConfiguration)).toContain(toolsFunction![0]);

    // The runtime role may use memory, the gateway, the browser and the code interpreter.
    const roleLogicalId = textAt(runtime.resource.Properties, 'RoleArn', 'Fn::GetAtt', 0);
    const statements = roleStatements(template, roleLogicalId);
    const allActions = statements.flatMap(({ actions }) => actions);
    expect(allActions.some((action) => /^bedrock-agentcore:.*Memory|bedrock-agentcore:\*/.test(action))).toBe(true);
    expect(allActions.some((action) => /^bedrock-agentcore:.*Gateway|bedrock-agentcore:\*/.test(action))).toBe(true);
    expect(allActions.some((action) => /^bedrock-agentcore:.*Browser|bedrock-agentcore:\*/.test(action))).toBe(true);
    expect(allActions.some((action) => /CodeInterpreter|bedrock-agentcore:\*/.test(action))).toBe(true);
  });

  test('a gateway requires an explicit authorizer; JWT synthesizes a custom JWT authorizer', async () => {
    const gatewayConfig = (authorizer: unknown) =>
      defineConfig(() => {
        const tools = new LambdaFunction({
          packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/tool.ts' })
        });
        const agentMemory = new AgentCoreMemory({});
        const agentGateway = new AgentCoreGateway({
          authorizer: authorizer as never,
          tools: [
            { name: 'lookup', function: 'tools', toolSchema: [{ name: 'lookup', inputSchema: { type: 'object' } }] }
          ]
        });
        return { resources: { tools, agentMemory, agentGateway } };
      });

    const template = await synthesizeFamily(
      'agentcore-jwt',
      gatewayConfig({
        type: 'jwt',
        properties: {
          discoveryUrl: 'https://auth.example.com/.well-known/openid-configuration',
          allowedAudience: ['agents']
        }
      })
    );
    expect(onlyResourceOfType(template, 'AWS::BedrockAgentCore::Gateway').resource.Properties).toMatchObject({
      AuthorizerType: 'CUSTOM_JWT',
      AuthorizerConfiguration: {
        CustomJWTAuthorizer: {
          DiscoveryUrl: 'https://auth.example.com/.well-known/openid-configuration',
          AllowedAudience: ['agents']
        }
      }
    });
    // Raw memory events are kept for 30 days unless `eventRetentionDays` says otherwise.
    expect(onlyResourceOfType(template, 'AWS::BedrockAgentCore::Memory').resource.Properties?.EventExpiryDuration).toBe(
      30
    );

    const missing = await synthesizeFamily('agentcore-no-authorizer', gatewayConfig(undefined)).catch(
      (error: Error) => error
    );
    expect(missing).toMatchObject({ code: 'CONFIG_AGENTCORE_GATEWAY_AUTHORIZER_MISSING' });
    expect((missing as Error).message).toContain('exposes all of its tools');
    expect((missing as Error & { hints?: string[] }).hints?.join('\n')).toContain('`authorizer: { type: none }`');

    const flat = await synthesizeFamily(
      'agentcore-flat-jwt',
      gatewayConfig({ discoveryUrl: 'https://auth.example.com/.well-known/openid-configuration' })
    ).catch((error: Error) => error);
    expect((flat as Error).message).toContain('sets the JWT settings directly under `authorizer`');
  });

  test('a runtime without a `default` endpoint references its first configured endpoint', async () => {
    const template = await synthesizeFamily(
      'agentcore-no-default-endpoint',
      defineConfig(() => ({
        resources: {
          reviewAgent: new AgentCoreRuntime({
            packaging: new DockerfilePackaging({ buildContextPath: './agent' }),
            endpoints: ['preview', 'stable']
          })
        }
      }))
    );
    expectReferencesResolve(template);
    const previewId = cfLogicalNames.agentCoreRuntimeEndpoint('reviewAgent', 'preview');
    expect(
      resourcesOfType(template, 'AWS::BedrockAgentCore::RuntimeEndpoint')
        .map(([id]) => id)
        .sort()
    ).toEqual([previewId, cfLogicalNames.agentCoreRuntimeEndpoint('reviewAgent', 'stable')].sort());
    expect(
      defined(
        calculatedStackOverviewManager.stackInfoMap.resources.reviewAgent.referencableParams.endpointArn,
        'the endpointArn parameter'
      ).value
    ).toEqual({ Ref: previewId });
  });
});

describe('Convex family', () => {
  const config = () =>
    defineConfig(() => {
      const backend = new Convex({ appDirectory: './convex' });
      return { resources: { backend } };
    });

  test('load balancer routes to the backend and site origins, database and buckets are private to them', async () => {
    const template = await synthesizeFamily('convex', config());
    expectReferencesResolve(template);

    const listenerRules = resourcesOfType(template, 'AWS::ElasticLoadBalancingV2::ListenerRule');
    const targetGroups = resourcesOfType(template, 'AWS::ElasticLoadBalancingV2::TargetGroup');
    // Convex cloud API (3210), site/HTTP actions (3211) and the dashboard enabled by default (6791).
    expect(
      targetGroups.map(([, resource]) => Number(resource.Properties?.Port)).sort((left, right) => left - right)
    ).toEqual([3210, 3211, 6791]);
    expect(listenerRules.length).toBeGreaterThanOrEqual(3);
    for (const [, targetGroup] of targetGroups.filter(([, resource]) => resource.Properties?.Port !== 6791)) {
      expect(targetGroup.Properties?.HealthCheckPath).toBe('/');
    }

    // The database defaults to `scoping-workloads-in-vpc`: only security groups of workloads in the VPC may reach it.
    const database = onlyResourceOfType(template, 'AWS::RDS::DBInstance');
    expect(database.resource.Properties?.Engine).toBe('postgres');
    const databaseSecurityGroupIds = (database.resource.Properties?.VPCSecurityGroups as { Ref: string }[]).map(
      ({ Ref }) => Ref
    );
    expect(databaseSecurityGroupIds.length).toBeGreaterThan(0);
    for (const securityGroupId of databaseSecurityGroupIds) {
      const ingress = (template.Resources[securityGroupId] as Resource).Properties?.SecurityGroupIngress as {
        CidrIp?: string;
        SourceSecurityGroupId?: unknown;
      }[];
      expect(ingress.length).toBeGreaterThan(0);
      expect(ingress.every((rule) => rule.SourceSecurityGroupId !== undefined && rule.CidrIp === undefined)).toBe(true);
    }
    // The five Convex buckets; a new stack's deployment bucket is created by the CLI outside the template.
    expect(resourcesOfType(template, 'AWS::S3::Bucket').length).toBeGreaterThanOrEqual(5);
    const browserBuckets = resourcesOfType(template, 'AWS::S3::Bucket').filter(([id]) => id.startsWith('Backend'));
    expect(browserBuckets).toHaveLength(5);
    for (const [, bucket] of browserBuckets) {
      expect(bucket.Properties?.CorsConfiguration).toEqual({
        CorsRules: [
          {
            AllowedOrigins: ['*'],
            AllowedMethods: ['GET', 'PUT', 'POST', 'DELETE', 'HEAD'],
            AllowedHeaders: ['*']
          }
        ]
      });
    }

    // Two ECS services: the backend (cloud API + site origins) and the dashboard.
    const services = resourcesOfType(template, 'AWS::ECS::Service');
    expect(services).toHaveLength(2);
    const backendService = services.find(([logicalId]) => !logicalId.includes('Dashboard'));
    expect(backendService).toBeDefined();
    const backendTargetGroups = targetGroups.filter(([, resource]) => resource.Properties?.Port !== 6791);
    for (const [targetGroupId] of backendTargetGroups) {
      expect(json(backendService![1].Properties?.LoadBalancers)).toContain(targetGroupId);
    }
    const taskDefinitionId = (backendService![1].Properties?.TaskDefinition as { Ref: string }).Ref;
    const taskDefinition = template.Resources[taskDefinitionId] as Resource;
    const containers = taskDefinition.Properties?.ContainerDefinitions as { Name: string; Secrets?: unknown }[];
    expect(containers.map(({ Name }) => Name)).toEqual(['convex-backend']);
    expect(json(containers[0].Secrets)).toContain('POSTGRES_URL');
  });
});

describe('AWS CDK construct family', () => {
  const config = ({ connectToConstruct = false }: { connectToConstruct?: boolean } = {}) =>
    defineConfig(() => {
      const notifications = new AwsCdkConstruct({ entryfilePath: './cdk/notification-topic.ts' });
      const api = new LambdaFunction({
        packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' }),
        ...(connectToConstruct ? { connectTo: ['notifications'] } : {})
      });
      return { resources: { notifications, api } };
    });

  /*
   * Synthesizing a construct loads the construct file and with it aws-cdk-lib. That first load took over 200 s on the
   * Windows CI runner (a pnpm store on another drive, scanned on read), which is far past bun's 5 s default; the
   * second construct test then ran in under a second. The construct tests get the time the first load needs.
   */
  const CDK_FIRST_LOAD_TIMEOUT_MS = 300_000;

  test(
    'a construct cannot be a connectTo target, and the error names both resources',
    async () => {
      await expect(synthesizeFamily('invalid-cdk-connect', config({ connectToConstruct: true }))).rejects.toMatchObject(
        {
          code: 'CONFIG_CONNECT_TO_RESOURCE_TYPE_UNSUPPORTED',
          message: expect.stringContaining('`notifications` of type `aws-cdk-construct`')
        }
      );
    },
    CDK_FIRST_LOAD_TIMEOUT_MS
  );

  test(
    'construct resources land in the template with their subscriptions and outputs',
    async () => {
      const template = await synthesizeFamily('aws-cdk-construct', config());
      expectReferencesResolve(template);

      const topic = onlyResourceOfType(template, 'AWS::SNS::Topic');
      const queue = onlyResourceOfType(template, 'AWS::SQS::Queue');
      const subscription = onlyResourceOfType(template, 'AWS::SNS::Subscription');
      expect(topic.logicalId.startsWith('Notifications')).toBe(true);
      expect(queue.logicalId.startsWith('Notifications')).toBe(true);
      expect(json(subscription.resource.Properties?.TopicArn)).toContain(topic.logicalId);
      expect(json(subscription.resource.Properties?.Endpoint)).toContain(queue.logicalId);
      expect(queue.resource.Properties?.MessageRetentionPeriod).toBe(345600);
      const outputs = Object.values(template.Outputs ?? {}) as { Value: unknown; Description?: string }[];
      const topicOutput = outputs.find(({ Value }) => json(Value).includes(topic.logicalId));
      const queueOutput = outputs.find(({ Value }) => json(Value).includes(queue.logicalId));
      // A construct output keeps its description, and one without a description has none.
      expect(topicOutput).toBeDefined();
      expect(topicOutput?.Description).toBeUndefined();
      expect(queueOutput?.Description).toBe('Where the topic delivers notifications');
    },
    CDK_FIRST_LOAD_TIMEOUT_MS
  );
});

describe('custom resource family', () => {
  const config = () =>
    defineConfig(() => {
      const webhookProvider = new CustomResourceDefinition({
        packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/webhook-provider.ts' }),
        timeout: 30,
        environment: { EXTERNAL_API_KEY: 'not-a-real-key' }
      });
      const apiWebhook = new CustomResourceInstance({
        definitionName: 'webhookProvider',
        resourceProperties: { callbackUrl: 'https://myapp.example.com/webhook', retries: 3 }
      });
      return { resources: { webhookProvider, apiWebhook } };
    });

  test('the instance invokes the definition function with its properties', async () => {
    const template = await synthesizeFamily('custom-resources', config());
    expectReferencesResolve(template);

    const providerFunction = resourcesOfType(template, 'AWS::Lambda::Function').find(([logicalId]) =>
      logicalId.startsWith('WebhookProvider')
    );
    expect(providerFunction).toBeDefined();
    expect(providerFunction![1].Properties?.Timeout).toBe(30);
    expect(json(providerFunction![1].Properties?.Environment)).toContain('EXTERNAL_API_KEY');

    const instance = resourcesOfType(template, 'AWS::CloudFormation::CustomResource').find(([logicalId]) =>
      logicalId.startsWith('ApiWebhook')
    );
    expect(instance).toBeDefined();
    expect(instance![1].Properties?.ServiceToken).toEqual({ 'Fn::GetAtt': [providerFunction![0], 'Arn'] });
    expect(instance![1].Properties?.callbackUrl).toBe('https://myapp.example.com/webhook');
    expect(instance![1].Properties?.retries).toBe(3);
  });
});

describe('raw CloudFormation resources and overrides', () => {
  const config = () =>
    defineConfig(() => {
      const emailSender = new LambdaFunction({
        packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' }),
        environment: { SENDER_DOMAIN: 'notifications.example.com' },
        iamRoleStatements: [{ Effect: 'Allow', Action: ['ses:SendEmail', 'ses:SendRawEmail'], Resource: ['*'] }],
        overrides: {
          EmailSenderFunction: { ReservedConcurrentExecutions: 100, Description: 'overridden' }
        }
      });
      return {
        resources: { emailSender },
        cloudformationResources: {
          sesEmailIdentity: {
            Type: 'AWS::SES::EmailIdentity',
            Properties: { EmailIdentity: 'notifications.example.com' }
          }
        }
      };
    });

  test('raw resources are added verbatim and overrides reach the child resource', async () => {
    const template = await synthesizeFamily('raw-cloudformation-and-overrides', config());
    expectReferencesResolve(template);

    expect(template.Resources.sesEmailIdentity).toEqual({
      Type: 'AWS::SES::EmailIdentity',
      Properties: { EmailIdentity: 'notifications.example.com' }
    });
    const fn = template.Resources.EmailSenderFunction as Resource;
    expect(fn.Type).toBe('AWS::Lambda::Function');
    expect(fn.Properties?.ReservedConcurrentExecutions).toBe(100);
    expect(fn.Properties?.Description).toBe('overridden');
    expect(json(fn.Properties?.Environment)).toContain('SENDER_DOMAIN');
    const roleLogicalId = textAt(fn.Properties, 'Role', 'Fn::GetAtt', 0);
    const statements = roleStatements(template, roleLogicalId);
    expect(
      statements.some(({ actions }) => actions.includes('ses:SendEmail') && actions.includes('ses:SendRawEmail'))
    ).toBe(true);
  });

  test('an override naming a resource that is not a child of the Stacktape resource is rejected', async () => {
    const invalid = defineConfig(() => {
      const api = new LambdaFunction({
        packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' }),
        overrides: { SomeoneElsesResource: { Description: 'x' } }
      });
      return { resources: { api } };
    });
    await expect(synthesizeFamily('invalid-override', invalid)).rejects.toMatchObject({
      code: 'CONFIG_RESOURCE_OVERRIDE_TARGET_INVALID'
    });
  });
});

describe('CORS of HTTP APIs and function URLs', () => {
  const DEFAULT_HEADERS = [
    'Content-Type',
    'X-Amz-Date',
    'Authorization',
    'X-Api-Key',
    'X-Amz-Security-Token',
    'X-Amz-User-Agent'
  ];
  const config = (cors: { allowedHeaders?: string[]; allowedMethods?: ('GET' | 'POST')[] }) =>
    defineConfig(() => {
      const gateway = new HttpApiGateway({ cors: { enabled: true, ...cors } });
      const api = new LambdaFunction({
        packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' }),
        events: [new HttpApiIntegration({ httpApiGatewayName: 'gateway', path: '/orders', method: 'GET' })],
        url: { enabled: true, cors: { enabled: true, ...cors } }
      });
      return { resources: { gateway, api } };
    });
  const corsOf = (template: CloudFormationTemplate) => ({
    api: onlyResourceOfType(template, 'AWS::ApiGatewayV2::Api').resource.Properties?.CorsConfiguration as Record<
      string,
      unknown
    >,
    url: onlyResourceOfType(template, 'AWS::Lambda::Url').resource.Properties?.Cors as Record<string, unknown>
  });

  test('allowed headers come from `allowedHeaders`, allowed methods from `allowedMethods`', async () => {
    const template = await synthesizeFamily(
      'cors',
      config({ allowedHeaders: ['Content-Type', 'X-Tenant'], allowedMethods: ['GET', 'POST'] })
    );
    for (const cors of Object.values(corsOf(template))) {
      expect(cors.AllowHeaders).toEqual(['Content-Type', 'X-Tenant']);
      expect(cors.AllowMethods).toEqual(['GET', 'POST']);
    }
  });

  test('`allowedMethods` alone keeps the default headers', async () => {
    const template = await synthesizeFamily('cors-methods-only', config({ allowedMethods: ['GET'] }));
    for (const cors of Object.values(corsOf(template))) {
      expect(cors.AllowHeaders).toEqual(DEFAULT_HEADERS);
      expect(cors.AllowMethods).toEqual(['GET']);
    }
  });
});

describe('log forwarding family', () => {
  const config = () =>
    defineConfig(() => {
      const api = new LambdaFunction({
        packaging: new JsBundleLambdaPackaging({ entryfilePath: './src/handler.ts' }),
        logging: { logForwarding: { type: 'datadog', properties: { apiKey: 'not-a-real-datadog-key' } } }
      });
      const web = new WebService({
        packaging: new JsBundleImagePackaging({ entryfilePath: './src/web.ts' }),
        resources: { cpu: 0.25, memory: 512 },
        logging: {
          logForwarding: {
            type: 'http-endpoint',
            properties: { endpointUrl: 'https://logs.example.com/ingest', accessKey: 'not-a-real-access-key' }
          }
        }
      });
      const worker = new WorkerService({
        packaging: new JsBundleImagePackaging({ entryfilePath: './src/worker.ts' }),
        resources: { cpu: 0.25, memory: 512 },
        logging: { logForwarding: { type: 'highlight', properties: { projectId: 'highlight-project' } } }
      });
      return { resources: { api, web, worker } };
    });

  test('each workload log group streams to its own delivery stream with the configured destination', async () => {
    const template = await synthesizeFamily('log-forwarding', config());
    expectReferencesResolve(template);

    const deliveryStreams = resourcesOfType(template, 'AWS::KinesisFirehose::DeliveryStream');
    const subscriptions = resourcesOfType(template, 'AWS::Logs::SubscriptionFilter').filter(([, resource]) =>
      json(resource.Properties?.DestinationArn).includes('DeliveryStream')
    );
    // The web service forwards both its container log group and its API Gateway access log group.
    expect(deliveryStreams).toHaveLength(4);
    expect(subscriptions).toHaveLength(4);

    for (const [logicalId] of deliveryStreams) {
      expect(subscriptions.some(([, resource]) => json(resource.Properties?.DestinationArn).includes(logicalId))).toBe(
        true
      );
    }
    const destinations = deliveryStreams.map(([, resource]) =>
      json(resource.Properties?.HttpEndpointDestinationConfiguration)
    );
    expect(destinations.some((destination) => destination.includes('datadoghq'))).toBe(true);
    expect(destinations.some((destination) => destination.includes('https://logs.example.com/ingest'))).toBe(true);
    expect(destinations.some((destination) => destination.includes('highlight'))).toBe(true);
    // Each subscription filter points at a log group owned by the workload it forwards.
    const logGroups = subscriptions.map(([, resource]) => json(resource.Properties?.LogGroupName));
    expect(logGroups.some((name) => name.includes('ApiLogGroup'))).toBe(true);
    expect(logGroups.some((name) => name.includes('WebServiceContainerLogGroup'))).toBe(true);
    expect(logGroups.some((name) => name.includes('WebLogGroup'))).toBe(true);
    expect(logGroups.some((name) => name.includes('WorkerServiceContainerLogGroup'))).toBe(true);
  });
});

describe('container rolling deployment family', () => {
  const packaging = new JsBundleImagePackaging({ entryfilePath: './src/web.ts' });
  const resources = { cpu: 0.25, memory: 512 } as const;
  const healthCheck = { healthCheckCommand: ['CMD-SHELL', 'exit 0'] };
  const config = ({ overrides }: { overrides?: Record<string, Record<string, unknown>> } = {}) =>
    defineConfig(() => ({
      resources: {
        albWeb: new WebService({
          packaging,
          resources,
          loadBalancing: { type: 'application-load-balancer' },
          ...(overrides ? { overrides } : {})
        }),
        apiWeb: new WebService({ packaging, resources }),
        checkedApiWeb: new WebService({ packaging, resources, internalHealthCheck: healthCheck }),
        internal: new PrivateService({ packaging, resources }),
        worker: new WorkerService({ packaging, resources, stopTimeout: 10 })
      }
    }));

  const earlySuccess = { Enable: true, HealthyPercent: 100, SourceServiceRevisionCleanup: 'DEFERRED' };
  const deploymentConfiguration = (template: CloudFormationTemplate, workloadName: string, blueGreen = false) => {
    const service = template.Resources[cfLogicalNames.ecsService(workloadName, blueGreen)] as Resource;
    return at(blueGreen ? at(service.Properties, 'ECSService') : service.Properties, 'DeploymentConfiguration');
  };
  const deregistrationDelays = (template: CloudFormationTemplate, workloadName: string, blueGreen = false) => {
    const service = template.Resources[cfLogicalNames.ecsService(workloadName, blueGreen)] as Resource;
    const loadBalancers = listAt(
      blueGreen ? at(service.Properties, 'ECSService') : service.Properties,
      'LoadBalancers'
    );
    return loadBalancers.map((loadBalancer) =>
      at(
        listAt(
          template.Resources[textAt(loadBalancer, 'TargetGroupArn', 'Ref')],
          'Properties',
          'TargetGroupAttributes'
        ).find((attribute) => at(attribute, 'Key') === 'deregistration_delay.timeout_seconds'),
        'Value'
      )
    );
  };
  const stopTimeouts = (template: CloudFormationTemplate, workloadName: string) =>
    (
      (template.Resources[cfLogicalNames.ecsTaskDefinition(workloadName)] as Resource).Properties
        ?.ContainerDefinitions as { StopTimeout: number }[]
    ).map(({ StopTimeout }) => StopTimeout);

  test("ECS starts the init process in Stacktape's js-bundle images and leaves other images alone", async () => {
    const template = await synthesizeFamily(
      'container-init-process',
      defineConfig(() => ({
        resources: {
          web: new WebService({ packaging, resources }),
          prebuilt: new WorkerService({
            packaging: { type: 'prebuilt-image', properties: { image: 'example.invalid/worker:v1' } },
            resources
          })
        }
      }))
    );
    const linuxParameters = (workloadName: string) =>
      (
        (template.Resources[cfLogicalNames.ecsTaskDefinition(workloadName)] as Resource).Properties
          ?.ContainerDefinitions as { LinuxParameters?: unknown }[]
      ).map(({ LinuxParameters }) => LinuxParameters);

    // The js-bundle image has no tini: the init process ECS starts passes the stop signal to the server.
    expect(linuxParameters('web')).toEqual([{ InitProcessEnabled: true }, undefined]);
    // A prebuilt image may bring its own init.
    expect(linuxParameters('prebuilt')).toEqual([undefined]);
  });

  test('a deploy succeeds once new tasks pass a health check and old tasks drain afterwards', async () => {
    const template = await synthesizeFamily('container-rolling-deployment', config());
    expectReferencesResolve(template);

    // Load balancer health checks tell ECS when a task serves traffic.
    expect(deploymentConfiguration(template, 'albWeb')).toEqual({
      DeploymentCircuitBreaker: { Enable: true, Rollback: true },
      EarlySuccessCriteria: earlySuccess,
      MaximumPercent: 200,
      MinimumHealthyPercent: 100
    });
    expect(deregistrationDelays(template, 'albWeb')).toEqual(['30']);
    expect(stopTimeouts(template, 'albWeb')).toEqual([30]);

    // Cloud Map and Service Connect count a task healthy once it runs; only a container health check says more.
    expect(at(deploymentConfiguration(template, 'apiWeb'), 'EarlySuccessCriteria')).toBeUndefined();
    expect(at(deploymentConfiguration(template, 'internal'), 'EarlySuccessCriteria')).toBeUndefined();
    expect(at(deploymentConfiguration(template, 'checkedApiWeb'), 'EarlySuccessCriteria')).toEqual(earlySuccess);

    // ECS reverses START dependencies at shutdown. Retiring HTTP API servers stay alive while the managed
    // sidecar waits for API Gateway's cached Cloud Map routes; readiness and application stop timeouts stay separate.
    for (const workload of ['apiWeb', 'checkedApiWeb']) {
      const containers = (template.Resources[cfLogicalNames.ecsTaskDefinition(workload)] as Resource).Properties
        ?.ContainerDefinitions as {
        Name: string;
        DependsOn?: unknown;
        HealthCheck?: unknown;
        StopTimeout?: number;
        Essential?: boolean;
        Image?: string;
        Command?: string[];
      }[];
      const drain = containers.find(({ Name }) => Name === 'stp-cloudmap-drain');
      expect(drain).toBeDefined();
      expect(drain?.DependsOn).toEqual([{ ContainerName: 'service-container', Condition: 'START' }]);
      expect(drain?.HealthCheck).toBeUndefined();
      expect(drain?.StopTimeout).toBe(40);
      expect(drain?.Essential).toBe(false);
      expect(drain?.Image).toMatch(/\.dkr\.ecr\.eu-west-1\.amazonaws\.com\/.+@sha256:[a-f0-9]{64}$/);
      expect(drain?.Command?.[0]).toContain('sleep 35');
      expect(containers.find(({ Name }) => Name === 'service-container')?.StopTimeout).toBe(30);
    }
    expect(stopTimeouts(template, 'internal')).toEqual([30]);

    // A worker receives no traffic, and its configured stop timeout wins over the default.
    expect(at(deploymentConfiguration(template, 'worker'), 'EarlySuccessCriteria')).toEqual(earlySuccess);
    expect(stopTimeouts(template, 'worker')).toEqual([10]);
  });

  test.each([false, true])(
    'HTTP API discovery and hints follow the effective supervisor check=%s',
    async (supervisor) => {
      const template = await synthesizeFamily('container-sidecar-health-hotswap', config());
      const taskDefinition = structuredClone(
        template.Resources[cfLogicalNames.ecsTaskDefinition('apiWeb')]
      ) as Resource;
      listAt(taskDefinition, 'Properties', 'ContainerDefinitions').push({
        Name: 'telemetry',
        Essential: false,
        HealthCheck: { Command: ['CMD', 'true'] }
      });
      if (supervisor)
        recordAt(taskDefinition, 'Properties', 'ContainerDefinitions', 0).HealthCheck = {
          Command: ['CMD', '/stacktape-supervisor', 'readiness']
        };
      const original = configManager.allContainerWorkloads.find(({ name }) => name === 'apiWeb')!;
      const workload = {
        ...original,
        containers: [
          ...original.containers,
          {
            ...original.containers[0],
            name: 'telemetry',
            essential: false,
            events: [],
            internalHealthCheck: { healthCheckCommand: ['CMD', 'true'] }
          }
        ]
      };
      // Synthesis runs silent; this update is recorded to check how it ended.
      const wasSilent = operationProgress.isSilent;
      operationProgress.setSilentMode(false);
      operationSession.reset({ preset: 'deploy', showPhaseHeaders: false });
      const hotswap = operationProgress.start({ kind: 'HOTSWAP_UPDATE', title: 'Updating code directly' });
      const startSpy = spyOn(awsSdkManager.ecs, 'startRollingUpdate').mockResolvedValue({ deploymentId: 'ecs-svc/2' });
      const waitSpy = spyOn(awsSdkManager.ecs, 'waitForRollingUpdate').mockResolvedValue({
        finishedWhen: 'new-instances-discoverable'
      });
      try {
        await updateEcsService({
          workload,
          newCfTaskDefinition: taskDefinition,
          ecsServiceArn: 'arn:aws:ecs:eu-west-1:123456789999:service/cluster/apiWeb',
          blueGreen: false,
          ecsTaskDefinition: { needsUpdate: false, currentState: { taskDefinitionArn: 'arn:task:1' } },
          ecsService: { needsUpdate: true, currentState: {} },
          parent: hotswap
        } as unknown as Parameters<typeof updateEcsService>[0]);
        expect(waitSpy).toHaveBeenCalledWith({
          ecsServiceArn: 'arn:aws:ecs:eu-west-1:123456789999:service/cluster/apiWeb',
          deploymentId: 'ecs-svc/2',
          allowUncheckedDiscovery: !supervisor
        });
        const state = operationSession.store.getSnapshot();
        const serviceUpdate = Object.values(state.activities).find(
          (activity) => activity.eventType === 'UPDATE_ECS_SERVICE'
        );
        expect(serviceUpdate).toMatchObject({
          parentActivityId: hotswap.id,
          status: 'success',
          subject: { resource: 'apiWeb' },
          finalMessage: supervisor
            ? "New version healthy and registered with API Gateway's service discovery; traffic moves to it within seconds. Old containers drain in the background"
            : "New task running and registered with API Gateway's service discovery; application health is unchecked. Old containers drain in the background"
        });
      } finally {
        waitSpy.mockRestore();
        startSpy.mockRestore();
        operationProgress.setSilentMode(wasSilent);
      }
    }
  );

  test('a hotswap sends the overridden deployment configuration that CloudFormation receives', async () => {
    const serviceLogicalId = cfLogicalNames.ecsService('albWeb', false);
    const template = await synthesizeFamily(
      'container-rolling-deployment-hotswap-overrides',
      config({
        overrides: {
          [serviceLogicalId]: {
            DeploymentConfiguration: {
              EarlySuccessCriteria: { Enable: false },
              MaximumPercent: 150,
              MinimumHealthyPercent: 50
            }
          }
        }
      })
    );
    const templateConfiguration = (template.Resources[serviceLogicalId] as Resource).Properties
      ?.DeploymentConfiguration;
    expect(templateConfiguration).toEqual({
      DeploymentCircuitBreaker: { Enable: true, Rollback: true },
      EarlySuccessCriteria: { ...earlySuccess, Enable: false },
      MaximumPercent: 150,
      MinimumHealthyPercent: 50
    });

    const { startRollingUpdate, waitForRollingUpdate } = awsSdkManager.ecs;
    let sent: UpdateServiceCommandInput | undefined;
    let awaited: string | undefined;
    awsSdkManager.ecs.startRollingUpdate = async (input) => {
      sent = input;
      return { deploymentId: 'ecs-svc/2' };
    };
    // The waiter follows the deployment the update started, without waiting for it to become primary.
    awsSdkManager.ecs.waitForRollingUpdate = async ({ deploymentId }) => {
      awaited = deploymentId;
      return { finishedWhen: 'new-targets-healthy' };
    };
    try {
      await updateEcsService({
        workload: configManager.allContainerWorkloads.find(({ name }) => name === 'albWeb')!,
        newCfTaskDefinition: template.Resources[cfLogicalNames.ecsTaskDefinition('albWeb')],
        ecsServiceArn: 'arn:aws:ecs:eu-west-1:123456789999:service/cluster/albWeb',
        blueGreen: false,
        ecsTaskDefinition: { needsUpdate: false, currentState: { taskDefinitionArn: 'arn:task:1' } },
        ecsService: { needsUpdate: true, currentState: {} }
      } as unknown as Parameters<typeof updateEcsService>[0]);
    } finally {
      awsSdkManager.ecs.startRollingUpdate = startRollingUpdate;
      awsSdkManager.ecs.waitForRollingUpdate = waitForRollingUpdate;
    }
    expect(awaited).toBe('ecs-svc/2');

    // What the SDK puts on the wire, so a key in the wrong casing cannot pass unnoticed.
    let wireBody: { deploymentConfiguration?: unknown } = {};
    const client = new ECSClient({
      region: 'eu-west-1',
      credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
      requestHandler: {
        handle: async (request: { body: string | Uint8Array }) => {
          const body = typeof request.body === 'string' ? request.body : new TextDecoder().decode(request.body);
          wireBody = JSON.parse(body);
          return { response: { statusCode: 200, headers: {}, body: new TextEncoder().encode('{}') } };
        }
      } as never
    });
    await client.send(new UpdateServiceCommand(sent!));
    expect(wireBody.deploymentConfiguration).toEqual({
      deploymentCircuitBreaker: { enable: true, rollback: true },
      earlySuccessCriteria: { enable: false, healthyPercent: 100, sourceServiceRevisionCleanup: 'DEFERRED' },
      maximumPercent: 150,
      minimumHealthyPercent: 50
    });
  });

  test('a blue/green service keeps the CodeDeploy rollout, the short drain and the short stop timeout', async () => {
    // Not written for cfn-lint: it does not know the Stacktape blue/green resource type.
    const template = await synthesizeFixture({
      compiledConfig: defineConfig(() => ({
        resources: {
          gradualWeb: new WebService({
            packaging,
            resources,
            loadBalancing: { type: 'application-load-balancer' },
            deployment: { strategy: 'AllAtOnce' }
          })
        }
      }))(authoringParams),
      workingDir: fixturesDir
    });
    expect(deploymentConfiguration(template, 'gradualWeb', true)).toEqual({
      MaximumPercent: 200,
      MinimumHealthyPercent: 100
    });
    expect(new Set(deregistrationDelays(template, 'gradualWeb', true))).toEqual(new Set(['5']));
    expect(stopTimeouts(template, 'gradualWeb')).toEqual([2]);
  });

  test('overrides replace the deployment and drain defaults', async () => {
    const service = (await synthesizeFamily('container-rolling-deployment', config())).Resources[
      cfLogicalNames.ecsService('albWeb', false)
    ] as Resource;
    const targetGroupLogicalId = (service.Properties?.LoadBalancers as { TargetGroupArn: { Ref: string } }[])[0]
      .TargetGroupArn.Ref;
    const template = await synthesizeFamily(
      'container-rolling-deployment-overrides',
      config({
        overrides: {
          [cfLogicalNames.ecsService('albWeb', false)]: {
            'DeploymentConfiguration.EarlySuccessCriteria.SourceServiceRevisionCleanup': 'BLOCKING'
          },
          [targetGroupLogicalId]: {
            TargetGroupAttributes: [{ Key: 'deregistration_delay.timeout_seconds', Value: '120' }]
          }
        }
      })
    );
    expect(at(deploymentConfiguration(template, 'albWeb'), 'EarlySuccessCriteria')).toEqual({
      ...earlySuccess,
      SourceServiceRevisionCleanup: 'BLOCKING'
    });
    expect(deregistrationDelays(template, 'albWeb')).toEqual(['120']);
  });

  test('scaling policies exist only when the instance count can change', async () => {
    const cpuPolicy = (name: string) => cfLogicalNames.autoScalingPolicy(name, 'ECSServiceAverageCPUUtilization');
    const memoryPolicy = (name: string) => cfLogicalNames.autoScalingPolicy(name, 'ECSServiceAverageMemoryUtilization');
    const template = await synthesizeFamily(
      'container-scaling',
      defineConfig(() => ({
        resources: {
          fixed: new WebService({ packaging, resources, scaling: { minInstances: 2, maxInstances: 2 } }),
          single: new WorkerService({ packaging, resources }),
          scaled: new WebService({
            packaging,
            resources,
            scaling: { minInstances: 1, maxInstances: 4, scalingPolicy: { keepAvgCpuUtilizationUnder: 60 } }
          }),
          // An override can widen the range after synthesis, or tune a policy, so both keep the policies.
          widened: new WorkerService({
            packaging,
            resources,
            overrides: { [cfLogicalNames.autoScalingTarget('widened')]: { MaxCapacity: 4 } }
          }),
          tuned: new WorkerService({
            packaging,
            resources,
            overrides: { [cpuPolicy('tuned')]: { 'TargetTrackingScalingPolicyConfiguration.ScaleOutCooldown': 120 } }
          })
        }
      }))
    );
    expectReferencesResolve(template);
    const scalableTargets = Object.fromEntries(
      resourcesOfType(template, 'AWS::ApplicationAutoScaling::ScalableTarget').map(([logicalId, resource]) => [
        logicalId,
        [resource.Properties?.MinCapacity, resource.Properties?.MaxCapacity]
      ])
    );
    // Every service keeps its scalable target: it holds the task count at the configured value.
    expect(scalableTargets).toEqual({
      [cfLogicalNames.autoScalingTarget('fixed')]: [2, 2],
      [cfLogicalNames.autoScalingTarget('single')]: [1, 1],
      [cfLogicalNames.autoScalingTarget('scaled')]: [1, 4],
      [cfLogicalNames.autoScalingTarget('widened')]: [1, 4],
      [cfLogicalNames.autoScalingTarget('tuned')]: [1, 1]
    });
    const policies = Object.fromEntries(
      resourcesOfType(template, 'AWS::ApplicationAutoScaling::ScalingPolicy').map(([logicalId, resource]) => [
        logicalId,
        [
          resource.Properties?.ScalingTargetId,
          at(resource.Properties, 'TargetTrackingScalingPolicyConfiguration', 'TargetValue')
        ]
      ])
    );
    const target = (name: string) => ({ Ref: cfLogicalNames.autoScalingTarget(name) });
    expect(policies).toEqual({
      [cpuPolicy('scaled')]: [target('scaled'), 60],
      [memoryPolicy('scaled')]: [target('scaled'), 80],
      [cpuPolicy('widened')]: [target('widened'), 80],
      [memoryPolicy('widened')]: [target('widened'), 80],
      [cpuPolicy('tuned')]: [target('tuned'), 80],
      [memoryPolicy('tuned')]: [target('tuned'), 80]
    });
    expect(
      at(
        template.Resources[cpuPolicy('tuned')],
        'Properties',
        'TargetTrackingScalingPolicyConfiguration',
        'ScaleOutCooldown'
      )
    ).toBe(120);
  });
});

describe('Fargate Spot family', () => {
  const packaging = new JsBundleImagePackaging({
    entryfilePath: './src/web.ts'
  });
  const fargate = { cpu: 0.25, memory: 512 } as const;
  type Spot = boolean | { onDemandInstances: number };
  const service = (template: CloudFormationTemplate, workloadName: string) =>
    template.Resources[cfLogicalNames.ecsService(workloadName, false)] as Resource;
  const association = (template: CloudFormationTemplate, workloadName: string) =>
    template.Resources[cfLogicalNames.ecsFargateCapacityProviderAssociation(workloadName)] as Resource | undefined;
  const synthesizeSpot = (
    family: string,
    resources: Record<string, unknown>,
    {
      stage,
      stageType,
      deployedTemplate,
      cloudformationResources
    }: {
      stage?: string;
      stageType?: 'production' | 'non-production';
      deployedTemplate?: CloudFormationTemplate;
      cloudformationResources?: Record<string, { Type: string; Properties?: Record<string, unknown> }>;
    } = {}
  ) =>
    synthesizeFixture({
      compiledConfig: defineConfig(() => ({
        resources: resources as never,
        ...(stageType ? { stackConfig: { stageType } } : {}),
        ...(cloudformationResources ? { cloudformationResources: cloudformationResources as never } : {})
      }))(authoringParams),
      workingDir: fixturesDir,
      ...(stage ? { identity: { stage } } : {}),
      deployedTemplate
    }).then(async (template) => {
      if (templateOutputDirectory) {
        await mkdir(templateOutputDirectory, { recursive: true });
        await writeFile(join(templateOutputDirectory, `${family}.json`), `${JSON.stringify(template, null, 2)}\n`);
      }
      return template;
    });
  const web = (useSpotInstances?: Spot, extra: Record<string, unknown> = {}) =>
    new WebService({
      packaging,
      resources: { ...fargate, useSpotInstances },
      ...extra
    });

  test('a service without Spot keeps the Fargate launch type and gets no capacity providers', async () => {
    const template = await synthesizeSpot('fargate-on-demand', { web: web() });
    expect(service(template, 'web').Properties?.LaunchType).toBe('FARGATE');
    expect(service(template, 'web').Properties?.CapacityProviderStrategy).toBeUndefined();
    expect(resourcesOfType(template, 'AWS::ECS::ClusterCapacityProviderAssociations')).toEqual([]);
  });

  test('every container service type runs all instances on Spot on a non-production stage', async () => {
    const template = await synthesizeSpot(
      'fargate-spot',
      {
        web: web(true),
        worker: new WorkerService({
          packaging,
          resources: { ...fargate, useSpotInstances: true }
        }),
        internal: new PrivateService({
          packaging,
          resources: { ...fargate, useSpotInstances: true }
        }),
        multi: new MultiContainerWorkload({
          containers: [{ name: 'main', packaging }],
          resources: { ...fargate, useSpotInstances: true }
        })
      },
      { stage: 'dev' }
    );
    expectReferencesResolve(template);
    for (const name of ['web', 'worker', 'internal', 'multi']) {
      const { Properties, DependsOn } = service(template, name);
      expect(Properties?.LaunchType).toBeUndefined();
      expect(Properties?.CapacityProviderStrategy).toEqual([{ CapacityProvider: 'FARGATE_SPOT', Weight: 1 }]);
      // The cluster must offer FARGATE_SPOT before the service asks for it.
      expect(DependsOn).toContain(cfLogicalNames.ecsFargateCapacityProviderAssociation(name));
      expect(association(template, name)?.Properties).toEqual({
        Cluster: { Ref: cfLogicalNames.ecsCluster(name) },
        CapacityProviders: ['FARGATE', 'FARGATE_SPOT'],
        DefaultCapacityProviderStrategy: []
      });
    }
  });

  test('on-demand instances form a base on normal capacity and the rest run on Spot, on any stage', async () => {
    const template = await synthesizeSpot('fargate-spot-base', {
      web: web({ onDemandInstances: 1 }, { scaling: { minInstances: 2, maxInstances: 4 } })
    });
    expect(service(template, 'web').Properties?.CapacityProviderStrategy).toEqual([
      { CapacityProvider: 'FARGATE', Base: 1, Weight: 0 },
      { CapacityProvider: 'FARGATE_SPOT', Weight: 1 }
    ]);
  });

  test('a service that used Spot stays on a capacity provider strategy with normal capacity only', async () => {
    const deployed = await synthesizeSpot('fargate-spot-before-off', { web: web(true) }, { stage: 'dev' });
    const template = await synthesizeSpot(
      'fargate-spot-off',
      { web: web() },
      { stage: 'dev', deployedTemplate: deployed }
    );
    // Going back to `LaunchType` would replace the service.
    expect(service(template, 'web').Properties?.LaunchType).toBeUndefined();
    expect(service(template, 'web').Properties?.CapacityProviderStrategy).toEqual([
      { CapacityProvider: 'FARGATE', Weight: 1 }
    ]);
    expect(association(template, 'web')).toBeDefined();
  });

  test.each([
    [
      'all instances on a stage not known to be non-production',
      'baseline',
      undefined,
      true,
      {},
      'CONFIG_SPOT_ALL_INSTANCES_IN_PRODUCTION'
    ],
    [
      'all instances on a stage marked production',
      'dev',
      'production',
      true,
      {},
      'CONFIG_SPOT_ALL_INSTANCES_IN_PRODUCTION'
    ],
    [
      'zero on-demand instances',
      'baseline',
      undefined,
      { onDemandInstances: 0 },
      {},
      'CONFIG_SPOT_ON_DEMAND_INSTANCES_INVALID'
    ],
    [
      'more on-demand instances than the minimum',
      'baseline',
      undefined,
      { onDemandInstances: 3 },
      { scaling: { minInstances: 2, maxInstances: 4 } },
      'CONFIG_SPOT_ON_DEMAND_INSTANCES_INVALID'
    ],
    [
      'gradual deployments',
      'dev',
      undefined,
      true,
      {
        loadBalancing: { type: 'application-load-balancer' },
        deployment: { strategy: 'AllAtOnce' }
      },
      'CONFIG_SPOT_WITH_GRADUAL_DEPLOYMENT'
    ]
  ] as const)('refuses %s', async (_, stage, stageType, spot, extra, code) => {
    await expect(
      synthesizeSpot('fargate-spot-invalid', { web: web(spot, extra) }, { stage, stageType })
    ).rejects.toMatchObject({ code });
  });

  test('allows all instances on Spot on a stage whose config marks it non-production', async () => {
    const template = await synthesizeSpot('fargate-spot-typed', { web: web(true) }, { stageType: 'non-production' });
    expect(service(template, 'web').Properties?.CapacityProviderStrategy).toEqual([
      { CapacityProvider: 'FARGATE_SPOT', Weight: 1 }
    ]);
  });

  const withEc2InstanceTypes = async <Result>(run: () => Promise<Result>) => {
    const init = spyOn(ec2Manager, 'init').mockImplementation(async () => {
      ec2Manager.ec2InstanceTypes = [
        {
          InstanceType: 't3.micro',
          MemoryInfo: { SizeInMiB: 1024 },
          ProcessorInfo: { SupportedArchitectures: ['x86_64'] }
        }
      ];
    });
    try {
      return await run();
    } finally {
      init.mockRestore();
    }
  };
  const ec2 = (useSpotInstances?: Spot) =>
    new WebService({ packaging, resources: { instanceTypes: ['t3.micro'], useSpotInstances } });

  test('refuses EC2 instances, also for a service that used Spot before', () =>
    withEc2InstanceTypes(async () => {
      await expect(synthesizeSpot('ec2-spot', { web: ec2(true) }, { stage: 'dev' })).rejects.toMatchObject({
        code: 'CONFIG_SPOT_REQUIRES_FARGATE'
      });
      const deployed = await synthesizeSpot('fargate-spot-before-ec2', { web: web(true) }, { stage: 'dev' });
      await expect(
        synthesizeSpot('spot-to-ec2', { web: ec2() }, { stage: 'dev', deployedTemplate: deployed })
      ).rejects.toMatchObject({ code: 'CONFIG_SPOT_SERVICE_TO_EC2' });
    }));

  // A release from before Spot has `LaunchType: FARGATE`; moving back to it replaces the service.
  test('a rollback to a release from before Spot keeps the service on a strategy, as a deploy without Spot does', async () => {
    const beforeSpot = await synthesizeSpot('rollback-before-spot', { web: web() }, { stage: 'dev' });
    const withSpot = await synthesizeSpot(
      'rollback-with-spot',
      { web: web(true) },
      { stage: 'dev', deployedTemplate: beforeSpot }
    );
    const spotOff = await synthesizeSpot(
      'rollback-spot-off',
      { web: web() },
      { stage: 'dev', deployedTemplate: withSpot }
    );
    const rollbackTemplate = structuredClone(beforeSpot);
    expect(keepFargateCapacityProvidersForRollback({ rollbackTemplate, deployedTemplate: withSpot })).toEqual([
      cfLogicalNames.ecsService('web', false)
    ]);
    const associationId = cfLogicalNames.ecsFargateCapacityProviderAssociation('web');
    expect(service(rollbackTemplate, 'web').Properties).toEqual(service(spotOff, 'web').Properties);
    expect(service(rollbackTemplate, 'web').DependsOn).toContain(associationId);
    expect(rollbackTemplate.Resources[associationId]).toEqual(spotOff.Resources[associationId]);
    // A release that already has the association, or a stack that never used Spot, stays as it is.
    expect(
      keepFargateCapacityProvidersForRollback({
        rollbackTemplate: structuredClone(spotOff),
        deployedTemplate: withSpot
      })
    ).toEqual([]);
    expect(
      keepFargateCapacityProvidersForRollback({
        rollbackTemplate: structuredClone(beforeSpot),
        deployedTemplate: beforeSpot
      })
    ).toEqual([]);
  });

  /** Runs `checkRollbackCapacity` with the given releases in place of the deployment bucket. */
  const checkRollback = async (
    releases: Record<string, CloudFormationTemplate>,
    {
      stageName,
      targetVersion,
      deployedVersion
    }: { stageName: string; targetVersion: string; deployedVersion?: string }
  ) => {
    const getTemplate = spyOn(deploymentArtifactManager, 'getTemplate').mockImplementation(async ({ version }) =>
      structuredClone(releases[version]!)
    );
    Object.defineProperty(deploymentArtifactManager, 'availablePreviousVersions', {
      configurable: true,
      get: () => Object.keys(releases)
    });
    try {
      await checkRollbackCapacity({ stageName, deployedVersion })(targetVersion);
    } finally {
      getTemplate.mockRestore();
      delete (deploymentArtifactManager as { availablePreviousVersions?: unknown }).availablePreviousVersions;
    }
  };

  test('a rollback to a release with every instance on Spot needs a stage that is non-production now', async () => {
    const allSpot = await synthesizeSpot('rollback-all-spot', { web: web(true) }, { stage: 'dev' });
    const withBase = await synthesizeSpot('rollback-base', {
      web: web({ onDemandInstances: 1 }, { scaling: { minInstances: 2, maxInstances: 2 } })
    });
    expect(findAllSpotServices(allSpot)).toEqual([cfLogicalNames.ecsService('web', false)]);
    expect(findAllSpotServices(withBase)).toEqual([]);
    // Spot with weight 0 and no base gets no task.
    expect(
      findAllSpotServices({
        Resources: {
          Raw: {
            Type: 'AWS::ECS::Service',
            Properties: {
              CapacityProviderStrategy: [
                { CapacityProvider: 'FARGATE', Weight: 1 },
                { CapacityProvider: 'FARGATE_SPOT', Weight: 0 }
              ]
            }
          }
        }
      } satisfies CloudFormationTemplate)
    ).toEqual([]);
    // The config now loaded marks no stage type, so the stage name decides.
    await checkRollback({ v000003: allSpot }, { stageName: 'dev', targetVersion: 'v000003' });
    await expect(
      checkRollback({ v000003: allSpot }, { stageName: 'main', targetVersion: 'v000003' })
    ).rejects.toMatchObject({ code: 'ROLLBACK_SPOT_ON_PRODUCTION_STAGE' });
  });

  // A transform may wrap the strategy in an intrinsic; that is not this feature's strategy and must not crash.
  test('a strategy that is not a plain array is never read as Spot history', async () => {
    const withSpot = await synthesizeSpot('wrapped-strategy', { web: web(true) }, { stage: 'dev' });
    const wrapped = structuredClone(withSpot);
    const serviceId = cfLogicalNames.ecsService('web', false);
    (wrapped.Resources[serviceId] as Resource).Properties!.CapacityProviderStrategy = {
      'Fn::If': ['UseSpot', [{ CapacityProvider: 'FARGATE_SPOT', Weight: 1 }], { Ref: 'AWS::NoValue' }]
    };
    expect(usesSpotCapacityProviders(wrapped, serviceId)).toBe(false);
    expect(findAllSpotServices(wrapped)).toEqual([]);
    expect(
      keepFargateCapacityProvidersForRollback({ rollbackTemplate: structuredClone(wrapped), deployedTemplate: wrapped })
    ).toEqual([]);
    // Neither direction throws: the wrapped strategy is not history, and as a candidate it is still a strategy.
    validateFargateCapacityTransitions({ previousTemplate: wrapped, candidateTemplate: withSpot });
    validateFargateCapacityTransitions({ previousTemplate: withSpot, candidateTemplate: wrapped });
  });

  // A deploy refuses moving a Spot service to EC2 in place; a rollback to an EC2 release must refuse it as well.
  test('a rollback follows the same capacity rules as a deploy', () =>
    withEc2InstanceTypes(async () => {
      const onEc2 = await synthesizeSpot('rollback-ec2', { web: ec2() }, { stage: 'dev' });
      const onFargate = await synthesizeSpot(
        'rollback-ec2-fargate',
        { web: web() },
        { stage: 'dev', deployedTemplate: onEc2 }
      );
      const onSpot = await synthesizeSpot(
        'rollback-ec2-spot',
        { web: web(true) },
        { stage: 'dev', deployedTemplate: onFargate }
      );
      const releases = { v000001: onEc2, v000002: onFargate, v000003: onSpot };
      await expect(
        checkRollback(releases, { stageName: 'dev', targetVersion: 'v000001', deployedVersion: 'v000003' })
      ).rejects.toMatchObject({ code: 'CONFIG_SPOT_SERVICE_TO_EC2' });
      // The release from before Spot is fine: the rollback keeps the service on a strategy.
      await checkRollback(releases, { stageName: 'dev', targetVersion: 'v000002', deployedVersion: 'v000003' });
      // The same function guards deploys: a Spot service that a template puts back on the launch type is refused.
      expect(() =>
        validateFargateCapacityTransitions({ previousTemplate: onSpot, candidateTemplate: onFargate })
      ).toThrow(expect.objectContaining({ code: 'CONFIG_SPOT_SERVICE_TO_LAUNCH_TYPE' }));
    }));

  test('refuses Spot on a Convex backend, which skips the validation of container services', async () => {
    await expect(
      synthesizeSpot(
        'convex-spot',
        {
          backend: new Convex({
            appDirectory: './convex',
            backend: { resources: { ...fargate, useSpotInstances: true } }
          })
        },
        { stage: 'dev' }
      )
    ).rejects.toMatchObject({ code: 'CONFIG_SPOT_CONVEX_UNSUPPORTED' });
  });

  // Spot history must come from the service's own deployed strategy: a raw resource can take any logical ID.
  test('raw resources named like capacity provider associations are not read as Spot or EC2 history', async () => {
    const queue = { Type: 'AWS::SQS::Queue' };
    const likeSpotHistory = { [cfLogicalNames.ecsFargateCapacityProviderAssociation('api')]: queue };
    const deployed = await synthesizeSpot(
      'raw-like-spot',
      { api: web() },
      { stage: 'main', cloudformationResources: likeSpotHistory }
    );
    const redeployed = await synthesizeSpot(
      'raw-like-spot-redeploy',
      { api: web() },
      {
        stage: 'main',
        cloudformationResources: likeSpotHistory,
        deployedTemplate: deployed
      }
    );
    expect(redeployed.Resources).toEqual(deployed.Resources);
    const likeEc2History = { [cfLogicalNames.ecsEc2CapacityProviderAssociation('api')]: queue };
    const onFargate = await synthesizeSpot(
      'raw-like-ec2',
      { api: web() },
      { stage: 'dev', cloudformationResources: likeEc2History }
    );
    const onSpot = await synthesizeSpot(
      'raw-like-ec2-spot',
      { api: web(true) },
      {
        stage: 'dev',
        cloudformationResources: likeEc2History,
        deployedTemplate: onFargate
      }
    );
    expect(service(onSpot, 'api').Properties?.CapacityProviderStrategy).toEqual([
      { CapacityProvider: 'FARGATE_SPOT', Weight: 1 }
    ]);
  });

  // The new FARGATE/FARGATE_SPOT association would replace the cluster's providers before the service moves, while the
  // old EC2 tasks still use the EC2 capacity provider.
  test('refuses moving an EC2 service to Spot in one deploy, and allows Spot once it runs on Fargate', () =>
    withEc2InstanceTypes(async () => {
      const onEc2 = await synthesizeSpot('ec2-before-spot', { web: ec2() }, { stage: 'dev' });
      await expect(
        synthesizeSpot('ec2-to-spot', { web: web(true) }, { stage: 'dev', deployedTemplate: onEc2 })
      ).rejects.toMatchObject({ code: 'CONFIG_SPOT_SERVICE_FROM_EC2' });
      const onFargate = await synthesizeSpot(
        'ec2-to-fargate',
        { web: web() },
        { stage: 'dev', deployedTemplate: onEc2 }
      );
      const onSpot = await synthesizeSpot(
        'fargate-to-spot',
        { web: web(true) },
        { stage: 'dev', deployedTemplate: onFargate }
      );
      expect(service(onSpot, 'web').Properties?.CapacityProviderStrategy).toEqual([
        { CapacityProvider: 'FARGATE_SPOT', Weight: 1 }
      ]);
    }));

  // An EC2 service's association is `<Name>ClusterCapacityProviderAssociations`. For `apiFargate` that read like the
  // Spot association of `api`, so an unchanged stack that never used Spot stopped deploying.
  test.each([
    ['a Fargate service and an EC2 service', { api: web(), apiFargate: ec2() }],
    ['two EC2 services', { api: ec2(), apiFargate: ec2() }]
  ] as const)('a stack with %s named like a Spot association redeploys unchanged', (_, resources) =>
    withEc2InstanceTypes(async () => {
      const deployed = await synthesizeSpot('spot-name-collision', resources, { stage: 'main' });
      const redeployed = await synthesizeSpot('spot-name-collision-redeploy', resources, {
        stage: 'main',
        deployedTemplate: deployed
      });
      expect(redeployed.Resources).toEqual(deployed.Resources);
    })
  );
});

describe('EC2-backed container family', () => {
  const packaging = new JsBundleImagePackaging({ entryfilePath: './src/web.ts' });
  const config = ({
    privateSubnets,
    nat,
    reuseVpc
  }: { privateSubnets?: boolean; nat?: 'gateway' | 'ec2'; reuseVpc?: boolean } = {}) =>
    defineConfig(() => ({
      resources: {
        web: new WebService({
          packaging,
          resources: { instanceTypes: ['t3.micro'] },
          ...(privateSubnets ? { usePrivateSubnetsWithNAT: true } : {})
        })
      },
      ...(nat || reuseVpc
        ? {
            stackConfig: {
              ...(nat ? { nat } : {}),
              ...(reuseVpc ? { vpc: { reuseVpc: { vpcId: 'vpc-0123456789abcdef0' } } } : {})
            }
          }
        : {})
    }));

  // Synthesis reads instance memory and architecture from EC2; the fixture forbids network access.
  const synthesizeWithInstanceTypes = async (family: string, definedConfig: ReturnType<typeof defineConfig>) => {
    const init = spyOn(ec2Manager, 'init').mockImplementation(async () => {
      ec2Manager.ec2InstanceTypes = [
        {
          InstanceType: 't3.micro',
          MemoryInfo: { SizeInMiB: 1024 },
          ProcessorInfo: { SupportedArchitectures: ['x86_64'] }
        }
      ];
    });
    try {
      return await synthesizeFamily(family, definedConfig);
    } finally {
      init.mockRestore();
    }
  };

  /** Everything CloudFormation creates before, and so deletes after, the given resource. */
  const deletedAfter = (template: CloudFormationTemplate, logicalId: string) => {
    const resources = template.Resources as Record<string, Resource>;
    const seen = new Set<string>();
    const visit = (id: string) => {
      const resource = resources[id];
      if (!resource || seen.has(id)) return;
      seen.add(id);
      const references = [...json(resource.Properties ?? {}).matchAll(/"(?:Ref|Fn::GetAtt)":\[?"([^".]+)/g)].map(
        ([, target]) => target
      );
      [...[resource.DependsOn ?? []].flat(), ...references].forEach(visit);
    };
    visit(logicalId);
    seen.delete(logicalId);
    return seen;
  };

  const networkPath = (template: CloudFormationTemplate) =>
    [
      'AWS::EC2::Route',
      'AWS::EC2::SubnetRouteTableAssociation',
      'AWS::EC2::VPCGatewayAttachment',
      'AWS::EC2::NatGateway',
      'AWS::EC2::NetworkInterface'
    ].flatMap((type) => resourcesOfType(template, type).map(([logicalId]) => logicalId));

  // The instance's ECS agent must reach ECS until the service's tasks have stopped. Without that, the service stays
  // DRAINING and the stack delete fails after CloudFormation's 30 minute timeout.
  test.each([
    ['public subnets', 'ec2-container-public', {}],
    ['private subnets behind NAT gateways', 'ec2-container-nat-gateway', { privateSubnets: true, nat: 'gateway' }],
    ['private subnets behind a NAT instance', 'ec2-container-nat-instance', { privateSubnets: true, nat: 'ec2' }]
  ] as const)(
    'in %s, the service is deleted before the internet path its instances use',
    async (_, family, options) => {
      const template = await synthesizeWithInstanceTypes(family, config(options));
      expectReferencesResolve(template);
      const path = networkPath(template);
      expect(path.length).toBeGreaterThan(6);
      const afterService = deletedAfter(template, cfLogicalNames.ecsService('web', false));
      expect(path.filter((logicalId) => !afterService.has(logicalId))).toEqual([]);
    }
  );

  // While managed termination protection is enabled, ECS protects instances that still run tasks again. The instances
  // must be unprotected after the service is gone and protection is disabled, and before the group is scaled in.
  test('the instances are unprotected after the service and before the capacity provider are deleted', async () => {
    const template = await synthesizeWithInstanceTypes('ec2-container-delete-order', config());
    const service = cfLogicalNames.ecsService('web', false);
    const disableProtection = cfLogicalNames.ecsDisableManagedTerminationProtectionCustomResource('web');
    const unprotect = cfLogicalNames.ecsEc2ForceDeleteAutoscalingGroupCustomResource('web');
    const order = [service, disableProtection, unprotect, cfLogicalNames.ecsEc2CapacityProvider('web')];
    order.slice(0, -1).forEach((logicalId, index) => {
      const afterIt = deletedAfter(template, logicalId);
      expect(afterIt.has(order[index + 1])).toBe(true);
      expect(order.slice(0, index + 1).filter((earlier) => afterIt.has(earlier))).toEqual([]);
    });
    expect(deletedAfter(template, unprotect).has(cfLogicalNames.ecsEc2AutoscalingGroup('web'))).toBe(true);
  });

  // A reused VPC's routes and associations belong to another stack; naming them in DependsOn fails the deploy.
  test.each([
    ['public subnets', 'ec2-container-reused-vpc-public', {}, 'subnet-public-a'],
    ['private subnets', 'ec2-container-reused-vpc-private', { privateSubnets: true }, 'subnet-private-a']
  ] as const)(
    'in a reused VPC with %s, the service depends on no network resource',
    async (_, family, options, reusedSubnet) => {
      // Synthesis would otherwise read the reused VPC's subnets from EC2; the fixture forbids network access.
      const lookups = [
        spyOn(vpcManager, 'getVpcId').mockReturnValue('vpc-0123456789abcdef0'),
        spyOn(vpcManager, 'getVpcCidr').mockReturnValue('10.0.0.0/16'),
        spyOn(vpcManager, 'getPublicSubnetIds').mockReturnValue([
          'subnet-public-a',
          'subnet-public-b',
          'subnet-public-c'
        ]),
        spyOn(vpcManager, 'getPrivateSubnetIds').mockReturnValue(['subnet-private-a', 'subnet-private-b'])
      ];
      try {
        const template = await synthesizeWithInstanceTypes(family, config({ ...options, reuseVpc: true }));
        expectReferencesResolve(template);
        expect(networkPath(template)).toEqual([]);
        expect(json(template.Resources)).toContain(reusedSubnet);
      } finally {
        lookups.forEach((lookup) => lookup.mockRestore());
      }
    }
  );
});

describe('user auth pool family', () => {
  const synthesizeClient = async (family: string, properties: Partial<UserAuthPoolProps>) => {
    const template = await synthesizeFamily(
      family,
      defineConfig(() => ({
        resources: { auth: new UserAuthPool({ userVerificationType: 'email-code', ...properties }) }
      }))
    );
    expectReferencesResolve(template);
    return onlyResourceOfType(template, 'AWS::Cognito::UserPoolClient').resource.Properties;
  };
  const units = { AccessToken: 'seconds', IdToken: 'seconds', RefreshToken: 'days' };

  test('token lifetimes are sent with their units and default to one hour and 30 days', async () => {
    expect(await synthesizeClient('user-auth-pool-defaults', {})).toMatchObject({
      AccessTokenValidity: 3600,
      IdTokenValidity: 3600,
      RefreshTokenValidity: 30,
      TokenValidityUnits: units
    });
    expect(
      await synthesizeClient('user-auth-pool-token-lifetimes', {
        accessTokenValiditySeconds: 900,
        idTokenValiditySeconds: 86_400,
        refreshTokenValidityDays: 3650
      })
    ).toMatchObject({
      AccessTokenValidity: 900,
      IdTokenValidity: 86_400,
      RefreshTokenValidity: 3650,
      TokenValidityUnits: units
    });
  });

  test('a lifetime that Cognito read in hours before v4 keeps its meaning and warns', async () => {
    const warn = spyOn(tuiManager, 'warn');
    try {
      expect(
        await synthesizeClient('user-auth-pool-legacy-hours', {
          accessTokenValiditySeconds: 1,
          idTokenValiditySeconds: 24
        })
      ).toMatchObject({ AccessTokenValidity: 3600, IdTokenValidity: 86_400, TokenValidityUnits: units });
      const warnings = warn.mock.calls.map(([message]) => String(message));
      expect(warnings.some((message) => message.includes('`accessTokenValiditySeconds: 3600`'))).toBe(true);
      expect(warnings.some((message) => message.includes('`idTokenValiditySeconds: 86400`'))).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });

  test.each([
    ['accessTokenValiditySeconds', 25],
    ['accessTokenValiditySeconds', 299],
    ['idTokenValiditySeconds', 86_401],
    ['idTokenValiditySeconds', 1.5],
    ['refreshTokenValidityDays', 0],
    ['refreshTokenValidityDays', 3651]
  ] as const)('rejects %s: %p before deployment', async (property, value) => {
    await expect(synthesizeClient(`user-auth-pool-invalid-${property}`, { [property]: value })).rejects.toMatchObject({
      code: 'CONFIG_USER_AUTH_POOL_TOKEN_VALIDITY_INVALID',
      category: 'CONFIG_VALIDATION'
    });
  });

  test('a firewall is associated with the ARN of the pool, the only identifier AWS WAF accepts', async () => {
    const template = await synthesizeFamily(
      'user-auth-pool-firewall',
      defineConfig(() => {
        const firewall = new WebAppFirewall({ scope: 'regional' });
        const auth = new UserAuthPool({ userVerificationType: 'email-code', useFirewall: firewall });
        return { resources: { firewall, auth } };
      })
    );
    expectReferencesResolve(template);
    const { logicalId } = onlyResourceOfType(template, 'AWS::Cognito::UserPool');
    expect(onlyResourceOfType(template, 'AWS::WAFv2::WebACLAssociation').resource.Properties).toMatchObject({
      ResourceArn: { 'Fn::GetAtt': [logicalId, 'Arn'] }
    });
  });

  test('an override that sets a lifetime in hours changes only that unit', async () => {
    const template = await synthesizeFamily(
      'user-auth-pool-lifetime-override',
      defineConfig(() => ({
        resources: {
          auth: new UserAuthPool({
            userVerificationType: 'email-code',
            overrides: { AuthUserPoolClient: { AccessTokenValidity: 2, TokenValidityUnits: { AccessToken: 'hours' } } }
          })
        }
      }))
    );
    expect(onlyResourceOfType(template, 'AWS::Cognito::UserPoolClient').resource.Properties).toMatchObject({
      AccessTokenValidity: 2,
      IdTokenValidity: 3600,
      TokenValidityUnits: { AccessToken: 'hours', IdToken: 'seconds', RefreshToken: 'days' }
    });
  });
});

describe('user auth pool hosted UI domain prefix', () => {
  const stackName = `${authoringParams.projectName}-${authoringParams.stage}`;
  const pools = (properties: Partial<UserAuthPoolProps> = {}) =>
    defineConfig(() => ({
      resources: {
        cognitoPool: new UserAuthPool({ userVerificationType: 'email-code', ...properties }),
        customers: new UserAuthPool({ userVerificationType: 'email-code' })
      }
    }));
  const domains = (template: CloudFormationTemplate) =>
    Object.fromEntries(
      resourcesOfType(template, 'AWS::Cognito::UserPoolDomain').map(([logicalId, resource]) => [
        logicalId,
        resource.Properties?.Domain
      ])
    );
  const domainParam = (template: CloudFormationTemplate, poolName: string) =>
    json(template.Outputs).includes(`${getDefaultUserPoolDomainPrefix(stackName, poolName)}.auth.eu-west-1`);

  test('a new pool whose default prefix Cognito rejects gets one it accepts; others keep the original', async () => {
    const template = await synthesizeFamily('user-auth-pool-domain-prefix', pools());
    expectReferencesResolve(template);
    const safePrefix = getDefaultUserPoolDomainPrefix(stackName, 'cognitoPool');
    expect(safePrefix).toMatch(/^characterization-baseline-pool-[0-9a-f]{8}$/);
    expect(domains(template)).toEqual({
      [cfLogicalNames.userPoolDomain('cognitoPool')]: safePrefix,
      [cfLogicalNames.userPoolDomain('customers')]: 'characterization-baseline-customers'
    });
    expect(domainParam(template, 'cognitoPool')).toBe(true);
  });

  test('a deployed pool keeps the prefix it has', async () => {
    const originalPrefix = getUserPoolDomainPrefix(stackName, 'cognitoPool');
    const logicalId = cfLogicalNames.userPoolDomain('cognitoPool');
    const [deployedDomain] = existingResourcesOf({
      Resources: { [logicalId]: { Type: 'AWS::Cognito::UserPoolDomain' } }
    });
    const template = await synthesizeFixture({
      compiledConfig: pools()(authoringParams),
      workingDir: fixturesDir,
      existingStackResources: [{ ...deployedDomain!, PhysicalResourceId: originalPrefix }]
    });
    expect(domains(template)[logicalId]).toBe(originalPrefix);
  });

  test('accepts a hostedUiDomainPrefix that a directive resolves at deploy time', async () => {
    const hostedUiDomainPrefix = "$CfFormat('review-${AWS::AccountId}')";
    const template = await synthesizeFamily('user-auth-pool-directive-prefix', pools({ hostedUiDomainPrefix }));
    expectReferencesResolve(template);
    expect(domains(template)[cfLogicalNames.userPoolDomain('cognitoPool')]).toEqual({
      'Fn::Sub': 'review-${AWS::AccountId}'
    });
  });

  test.each(['my-cognito-login', 'My_Login', 'login-'])(
    'rejects hostedUiDomainPrefix %p before deployment',
    async (hostedUiDomainPrefix) => {
      await expect(
        synthesizeFamily('user-auth-pool-invalid-prefix', pools({ hostedUiDomainPrefix }))
      ).rejects.toMatchObject({
        code: 'CONFIG_USER_AUTH_POOL_DOMAIN_PREFIX_INVALID',
        category: 'CONFIG_VALIDATION',
        message: expect.stringContaining(`hostedUiDomainPrefix: ${hostedUiDomainPrefix}`)
      });
    }
  );
});

describe('Redis family', () => {
  const password = 'redis-family-password-1';
  const synthesizeCache = async (
    family: string,
    engine: RedisProps['engine'],
    { deployedTemplate, command }: { deployedTemplate?: CloudFormationTemplate; command?: 'deploy' } = {}
  ) => {
    const config = defineConfig(() => ({ resources: { cache: new Redis({ defaultUserPassword: password, engine }) } }));
    const template = await synthesizeFixture({
      compiledConfig: config(authoringParams),
      workingDir: fixturesDir,
      deployedTemplate,
      ...(command ? { synthesisContext: { command } } : {})
    });
    if (templateOutputDirectory) {
      await mkdir(templateOutputDirectory, { recursive: true });
      await writeFile(join(templateOutputDirectory, `${family}.json`), `${JSON.stringify(template, null, 2)}\n`);
    }
    expectReferencesResolve(template);
    return template;
  };
  const params = () => calculatedStackOverviewManager.stackInfoMap.resources.cache.referencableParams;

  test('a serverless cache authenticates its `default` user and opens the primary and reader ports', async () => {
    const template = await synthesizeCache('redis-serverless', {
      type: 'valkey-serverless',
      properties: { maxDataGb: 2, maxEcpuPerSecond: 5000 }
    });
    const cache = onlyResourceOfType(template, 'AWS::ElastiCache::ServerlessCache');
    const user = onlyResourceOfType(template, 'AWS::ElastiCache::User');
    const userGroup = onlyResourceOfType(template, 'AWS::ElastiCache::UserGroup');
    expect(cache.resource.Properties).toMatchObject({
      Engine: 'valkey',
      MajorEngineVersion: '9',
      ConnectionType: 'vpc',
      UserGroupId: { Ref: userGroup.logicalId },
      CacheUsageLimits: { DataStorage: { Maximum: 2, Unit: 'GB' }, ECPUPerSecond: { Maximum: 5000 } }
    });
    expect(user.resource.Properties).toMatchObject({
      UserName: 'default',
      Engine: 'valkey',
      AuthenticationMode: { Type: 'password', Passwords: [password] }
    });
    expect(userGroup.resource.Properties).toMatchObject({ Engine: 'valkey', UserIds: [{ Ref: user.logicalId }] });
    expect(onlyResourceOfType(template, 'AWS::EC2::SecurityGroup').resource.Properties?.SecurityGroupIngress).toEqual([
      expect.objectContaining({ FromPort: 6379, ToPort: 6380, IpProtocol: 'tcp' })
    ]);
    for (const nodeOnly of [
      'AWS::ElastiCache::ReplicationGroup',
      'AWS::ElastiCache::ParameterGroup',
      'AWS::ElastiCache::SubnetGroup'
    ]) {
      expect(resourcesOfType(template, nodeOnly)).toEqual([]);
    }
    expect(json(defined(params().host, 'the host parameter').value)).toBe(
      json({ 'Fn::GetAtt': [cache.logicalId, 'Endpoint.Address'] })
    );
    expect(json(defined(params().readerPort, 'the readerPort parameter').value)).toBe(
      json({ 'Fn::GetAtt': [cache.logicalId, 'ReaderEndpoint.Port'] })
    );
  });

  test('a node-based Valkey cache gets the latest version and a matching parameter group', async () => {
    const template = await synthesizeCache('redis-valkey', {
      type: 'valkey',
      properties: { instanceSize: 'cache.t4g.micro' }
    });
    expect(onlyResourceOfType(template, 'AWS::ElastiCache::ReplicationGroup').resource.Properties).toMatchObject({
      Engine: 'valkey',
      EngineVersion: '9.1',
      TransitEncryptionEnabled: true,
      AuthToken: password
    });
    expect(
      onlyResourceOfType(template, 'AWS::ElastiCache::ParameterGroup').resource.Properties?.CacheParameterGroupFamily
    ).toBe('valkey9');
  });

  test('a deployed cache keeps its version when the config sets none', async () => {
    const deployedValkey = await synthesizeCache('redis-valkey-8', {
      type: 'valkey',
      properties: { instanceSize: 'cache.t4g.micro', version: '8.1' }
    });
    const valkey = await synthesizeCache(
      'redis-valkey-kept',
      { type: 'valkey', properties: { instanceSize: 'cache.t4g.micro' } },
      { deployedTemplate: deployedValkey }
    );
    expect(onlyResourceOfType(valkey, 'AWS::ElastiCache::ReplicationGroup').resource.Properties?.EngineVersion).toBe(
      '8.1'
    );
    const deployedServerless = await synthesizeCache('redis-serverless-8', {
      type: 'valkey-serverless',
      properties: { version: '8' }
    });
    const serverless = await synthesizeCache(
      'redis-serverless-kept',
      { type: 'valkey-serverless' },
      { deployedTemplate: deployedServerless }
    );
    expect(
      onlyResourceOfType(serverless, 'AWS::ElastiCache::ServerlessCache').resource.Properties?.MajorEngineVersion
    ).toBe('8');
  });

  test('a Redis OSS cache switches to Valkey in place and warns', async () => {
    const deployed = await synthesizeCache('redis-oss', {
      type: 'redis',
      properties: { instanceSize: 'cache.t4g.micro', version: '6.2' }
    });
    const warn = spyOn(tuiManager, 'warn');
    try {
      const template = await synthesizeCache(
        'redis-oss-to-valkey',
        { type: 'valkey', properties: { instanceSize: 'cache.t4g.micro' } },
        { deployedTemplate: deployed }
      );
      const replicationGroup = onlyResourceOfType(template, 'AWS::ElastiCache::ReplicationGroup');
      expect(replicationGroup.logicalId).toBe(
        onlyResourceOfType(deployed, 'AWS::ElastiCache::ReplicationGroup').logicalId
      );
      expect(replicationGroup.resource.Properties).toMatchObject({ Engine: 'valkey', EngineVersion: '9.1' });
      expect(
        onlyResourceOfType(template, 'AWS::ElastiCache::ParameterGroup').resource.Properties?.CacheParameterGroupFamily
      ).toBe('valkey9');
      expect(warn.mock.calls.some(([message]) => String(message).includes('cannot be reversed'))).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });

  test('changes AWS would apply by replacing the cache, or cannot apply, are rejected before deployment', async () => {
    const nodeBased = await synthesizeCache('redis-reject-node', {
      type: 'valkey',
      properties: { instanceSize: 'cache.t4g.micro', version: '9.0' }
    });
    const serverless = await synthesizeCache('redis-reject-serverless', { type: 'valkey-serverless' });
    const rejected = (
      family: string,
      engine: RedisProps['engine'],
      options: Parameters<typeof synthesizeCache>[2],
      message: string
    ) => expect(synthesizeCache(family, engine, options)).rejects.toThrow(message);

    await rejected(
      'redis-node-to-serverless',
      { type: 'valkey-serverless' },
      { deployedTemplate: nodeBased },
      'would replace it'
    );
    await rejected(
      'redis-serverless-to-node',
      { type: 'valkey', properties: { instanceSize: 'cache.t4g.micro' } },
      { deployedTemplate: serverless },
      'would replace it'
    );
    await rejected(
      'redis-valkey-to-oss',
      { type: 'redis', properties: { instanceSize: 'cache.t4g.micro', version: '7.1' } },
      { deployedTemplate: nodeBased },
      'Switching back to the Redis OSS engine is not supported'
    );
    await rejected(
      'redis-downgrade',
      { type: 'valkey', properties: { instanceSize: 'cache.t4g.micro', version: '8.1' } },
      { deployedTemplate: nodeBased },
      'cannot be downgraded'
    );
    await rejected(
      'redis-new-oss',
      { type: 'redis', properties: { instanceSize: 'cache.t4g.micro', version: '7.1' } },
      { command: 'deploy' },
      'New caches cannot use the Redis OSS engine'
    );
    await rejected(
      'redis-data-limit',
      { type: 'valkey-serverless', properties: { maxDataGb: 0.5 } },
      {},
      '`maxDataGb` must be a whole number'
    );
  });

  test.each([
    ['aurora-postgresql-serverless', 'aurora-postgresql-serverless-v2'],
    ['aurora-mysql-serverless', 'aurora-mysql-serverless-v2']
  ])('Aurora Serverless v1 `%s` is rejected with a migration hint, not read as v2', async (engineType, replacement) => {
    const rejection = validateConfigStructure({
      configPath: 'stacktape.yml',
      config: {
        resources: {
          mainDatabase: {
            type: 'relational-database',
            properties: {
              credentials: { masterUserPassword: 'literal-password-1234' },
              engine: { type: engineType, properties: { minCapacity: 2, maxCapacity: 8, pauseAfterSeconds: 900 } }
            }
          }
        }
      } as never
    });
    await expect(rejection).rejects.toMatchObject({ code: 'CONFIG_AURORA_SERVERLESS_V1_RETIRED' });
    const error = (await rejection.catch((caught: Error) => caught)) as Error & { hints?: string[] };
    expect(error.message).toContain(`Database \`mainDatabase\` uses \`${engineType}\` (Aurora Serverless v1)`);
    const hints = error.hints?.join('\n') ?? '';
    expect(hints).toContain(`\`${replacement}\``);
    expect(hints).toContain('upgrading-from-v3/#aurora-serverless-v1');
  });

  test('a v3 `redis-cluster` gets the v4 replacement that keeps its engine and version', async () => {
    const rejection = validateConfigStructure({
      configPath: 'stacktape.yml',
      config: {
        resources: {
          cache: {
            type: 'redis-cluster',
            properties: {
              instanceSize: 'cache.t4g.micro',
              defaultUserPassword: 'literal-password-1234',
              numReplicaNodes: 1
            }
          }
        }
      } as never
    });
    await expect(rejection).rejects.toMatchObject({ code: 'CONFIG_REDIS_CLUSTER_RENAMED' });
    const message = await rejection.catch((error: Error) => error.message);
    expect(message).toContain('"version": "6.2"');
    expect(message).toContain('"numReplicaNodes": 1');
    expect(message).not.toContain('literal-password-1234');
    // A literal password that merely starts with `$` is not a directive and is not repeated either.
    const dollarPassword = await validateConfigStructure({
      configPath: 'stacktape.yml',
      config: {
        resources: {
          cache: {
            type: 'redis-cluster',
            properties: { instanceSize: 'cache.t4g.micro', defaultUserPassword: '$literal-1234' }
          }
        }
      } as never
    }).catch((error: Error) => error.message);
    expect(dollarPassword).not.toContain('$literal-1234');
  });

  test('a v3 config names the v4 replacement of each packaging type and alarm property it still uses', async () => {
    const message = await validateConfigStructure({
      configPath: 'stacktape.yml',
      config: {
        budgetControl: { limit: 100, notifications: [{ emails: ['ops@example.com'] }] },
        resources: {
          site: {
            type: 'web-service',
            properties: {
              packaging: { type: 'custom-dockerfile', properties: { buildContextPath: './site' } },
              resources: { cpu: 0.25, memory: 512 }
            }
          },
          legacySite: {
            type: 'web-service',
            properties: {
              packaging: { type: 'nixpacks', properties: { sourceDirectoryPath: './legacy' } },
              resources: { cpu: 0.25, memory: 512 }
            }
          },
          sync: {
            type: 'function',
            properties: {
              packaging: { type: 'js-bundle', properties: { entryfilePath: './sync.ts' } },
              alarms: [
                {
                  trigger: { type: 'lambda-error-rate', properties: { thresholdPercent: 5 } },
                  notificationTargets: [{ type: 'webhook', properties: { url: 'https://example.com/alarms' } }]
                }
              ]
            }
          }
        }
      } as never
    }).then(
      () => '',
      (error: Error) => error.message
    );
    expect(message).toContain('`custom-dockerfile` is a Stacktape v3 packaging type: use `dockerfile`');
    expect(message).toContain('`nixpacks` is a Stacktape v3 packaging type: use `buildpack`');
    expect(message).toContain('Rename it to `notificationChannels`');
    expect(message).toContain('`budgetControl` is a Stacktape v3 property. Delete it');
    expect(message).toContain('https://docs.stacktape.com/deployment-and-lifecycle/upgrading-from-v3/');
  });

  test('a database that still sets the removed `autoResize` fails validation and points to `database resize`', async () => {
    const message = await validateConfigStructure({
      configPath: 'stacktape.yml',
      config: {
        resources: {
          mainDb: {
            type: 'relational-database',
            properties: {
              credentials: { masterUserPassword: 'password-from-a-test' },
              engine: {
                type: 'postgres',
                properties: { version: '17', primaryInstance: { instanceSize: 'db.t4g.medium' } }
              },
              autoResize: { smallest: 'db.t4g.small', largest: 'db.t4g.medium' }
            }
          }
        }
      } as never
    }).then(
      () => '',
      (error: Error) => error.message
    );
    expect(message).toContain('`autoResize`');
    expect(message).toContain('`autoResize` was removed');
    expect(message).toContain('stacktape database resize');
    expect(message).not.toContain('upgrading-from-v3');
  });

  test('`autoResize` on a resource that never had it gets the plain unknown-property error', async () => {
    const message = await validateConfigStructure({
      configPath: 'stacktape.yml',
      config: {
        resources: {
          uploads: { type: 'bucket', properties: { autoResize: true } }
        }
      } as never
    }).then(
      () => '',
      (error: Error) => error.message
    );
    expect(message).toContain('`autoResize`');
    expect(message).not.toContain('was removed');
  });

  test('a serverless cache keeps the deployed subnet order when the subnets are the same', async () => {
    const deployed = await synthesizeCache('redis-serverless-subnets', { type: 'valkey-serverless' });
    const deployedCache = onlyResourceOfType(deployed, 'AWS::ElastiCache::ServerlessCache');
    const reversed = [...(deployedCache.resource.Properties?.SubnetIds as unknown[])].reverse();
    deployedCache.resource.Properties!.SubnetIds = reversed;
    const template = await synthesizeCache(
      'redis-serverless-subnets-kept',
      { type: 'valkey-serverless' },
      {
        deployedTemplate: deployed
      }
    );
    expect(onlyResourceOfType(template, 'AWS::ElastiCache::ServerlessCache').resource.Properties?.SubnetIds).toEqual(
      reversed
    );
  });
});

describe('account-free stacks', () => {
  const domain = (name: string) => ({
    domainName: `${name}.example.com`,
    customCertificateArn: 'arn:aws:acm:eu-west-1:123456789999:certificate/account-free',
    disableDnsRecordCreation: true
  });
  const service = (type: string, properties: Record<string, unknown> = {}) => ({
    type,
    properties: {
      packaging: { type: 'js-bundle', properties: { entryfilePath: './src/web.ts' } },
      resources: { cpu: 0.25, memory: 512 },
      port: 3000,
      ...properties
    }
  });
  const synthesizeAccountFree = (resources: Record<string, unknown>) =>
    synthesizeFixture({
      compiledConfig: { config: { resources } } as never,
      workingDir: fixturesDir,
      consoleConnected: false
    });
  const refusal = (resources: Record<string, unknown>) =>
    synthesizeAccountFree(resources).then(
      () => '',
      (error: { code?: string; message: string }) => `${error.code}: ${error.message}`
    );

  test('a Convex without its dashboard deploys without the Console and without any Console DNS resource', async () => {
    const template = await synthesizeAccountFree({
      backend: {
        type: 'convex',
        properties: {
          appDirectory: './convex',
          dashboard: { enabled: false },
          customDomains: { cloud: domain('convex-cloud'), site: domain('convex-site') }
        }
      }
    });
    expectReferencesResolve(template);
    // Default domains and their certificate are provisioned through the Console, which this AWS account never joined.
    expect(Object.keys(template.Resources).filter((logicalId) => logicalId.includes('DefaultDomain'))).toEqual([]);
    expect(json(template)).not.toContain('stacktape-app.com');
    expect(resourcesOfType(template, 'AWS::ElasticLoadBalancingV2::Listener').length).toBeGreaterThan(0);
  });

  test('a network load balancer with a TCP listener is served on its AWS name, without a default domain', async () => {
    const template = await synthesizeAccountFree({
      edge: service('web-service', {
        loadBalancing: { type: 'network-load-balancer', properties: { ports: [{ port: 5432, protocol: 'TCP' }] } }
      })
    });
    expectReferencesResolve(template);
    // The default domain's custom resource calls the Console, which an account-free stack cannot reach: it failed
    // on create and again on delete, which left the stack in DELETE_FAILED.
    expect(Object.keys(template.Resources).filter((logicalId) => logicalId.includes('DefaultDomain'))).toEqual([]);
    expect(json(template)).not.toContain('stacktape-app.com');
    expect(resourcesOfType(template, 'AWS::ElasticLoadBalancingV2::Listener')).toHaveLength(1);
  });

  test('a private service and an internal HTTP load balancer deploy without the Console, on their AWS names', async () => {
    const resources = {
      internal: service('private-service', { loadBalancing: { type: 'application-load-balancer' } }),
      ilb: {
        type: 'application-load-balancer',
        properties: { interface: 'internal', listeners: [{ port: 8080, protocol: 'HTTP' }] }
      }
    };
    const template = await synthesizeAccountFree(resources);
    expectReferencesResolve(template);
    expect(Object.keys(template.Resources).filter((logicalId) => logicalId.includes('DefaultDomain'))).toEqual([]);
    expect(json(template)).not.toContain('stacktape-app.com');
    expect(
      resourcesOfType(template, 'AWS::ElasticLoadBalancingV2::LoadBalancer').map(
        ([, resource]) => resource.Properties?.Scheme
      )
    ).toEqual(['internal', 'internal']);
    // With the Console, deployed stacks keep the default domains these load balancers already have.
    const withConsole = await synthesizeFixture({
      compiledConfig: { config: { resources } } as never,
      workingDir: fixturesDir
    });
    expect(Object.keys(withConsole.Resources).filter((logicalId) => logicalId.includes('DefaultDomain'))).toEqual([
      'IlbDefaultDomainCustomResource',
      'InternalDefaultDomainCustomResource'
    ]);
  });

  test('a load balancer served on a default domain and a Convex without domains still need the Console', async () => {
    const webServiceRefusal = await refusal({
      web: service('web-service', { loadBalancing: { type: 'application-load-balancer' } })
    });
    expect(webServiceRefusal).toStartWith('CONFIG_NEEDS_CONSOLE');
    expect(webServiceRefusal).toContain('default domain of `web');
    // An internal load balancer needs the default domain's certificate for an HTTPS listener, its default listeners too.
    for (const listeners of [[{ port: 443, protocol: 'HTTPS' }], undefined]) {
      const internalRefusal = await refusal({
        ilb: { type: 'application-load-balancer', properties: { interface: 'internal', listeners } }
      });
      expect(internalRefusal).toStartWith('CONFIG_NEEDS_CONSOLE');
      expect(internalRefusal).toContain('default domain of `ilb');
    }
    const convexRefusal = await refusal({
      backend: { type: 'convex', properties: { appDirectory: './convex', dashboard: { enabled: false } } }
    });
    expect(convexRefusal).toStartWith('CONFIG_NEEDS_CONSOLE');
  });
});
