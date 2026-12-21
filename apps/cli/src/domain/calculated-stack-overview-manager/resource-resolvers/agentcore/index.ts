import type {
  AgentRuntimeArtifact,
  ContainerConfiguration,
  RuntimeProperties
} from '@stacktape/cloudformation/resources/aws-bedrockagentcore-runtime';
import type { CloudFormationValue } from '@stacktape/cloudformation/intrinsics';
import { cfnResource, type KnownCloudFormationResource } from '@stacktape/cloudformation/resource';
import { getAtt, join, ref } from '@stacktape/cloudformation/intrinsics';
import type {
  StpAgentCoreGateway,
  StpAgentCoreRuntime
} from '@domain-services/config-manager/resolved-types/agentcore';
import type { StpResourceScopableByConnectToAffectingRole } from '@domain-services/config-manager/resolved-types/resources';
import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { configManager } from '@domain-services/config-manager';
import { resolveReferenceToLambdaFunction } from '@domain-services/config-manager/utils/lambdas';
import { resolveConnectToList } from '@domain-services/config-manager/utils/resource-references';
import { deploymentArtifactManager } from '@domain-services/deployment-artifact-manager';
import { stackManager } from '@domain-services/cloudformation-stack-manager';
import { templateManager } from '@domain-services/template-manager';
import { vpcManager } from '@domain-services/vpc-manager';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { getJobName } from '@stacktape/naming/workload-names';
import { getCfEnvironment } from '@utils/cloudformation';
import { getIsDirective } from '@utils/directives';
import { getAugmentedEnvironment, shipsSourceMapsInPackage } from '@utils/environment';
import {
  getResolvedConnectToEnvironmentVariables,
  mergeConnectToEnvironmentVariables
} from '../_utils/connect-to-helper';
import { getAtlasMongoRoleAssociatedUserResource, getPoliciesForRoles } from '../_utils/role-helpers';
import { requirePresent } from '../_utils/require-present';
import { getLambdaFunctionSecurityGroup } from '../functions/utils';
import type {
  AgentCoreBrowserProps,
  AgentCoreGatewayTool,
  AgentCoreJwtAuthorizerConfig,
  AgentCoreRuntimeEndpointConfig
} from '@stacktape/config/agentcore';
import type { JsBundleSharedProps, PrebuiltImageCwPackagingProps } from '@stacktape/config/deployment-artifacts';
import type { CloudformationTag } from '@stacktape/config/shared';
import type {
  ResolvedEnvironmentVar,
  ResolvedIamRoleStatement
} from '@domain-services/config-manager/resolved-types/shared';

const BEDROCK_AGENTCORE_PRINCIPAL = 'bedrock-agentcore.amazonaws.com';
const PENDING_IMAGE_URI = '000000000000.dkr.ecr.us-east-1.amazonaws.com/pending:pending';

export const resolveAgentCoreResources = async () => {
  resolveAgentCoreMemories();
  resolveAgentCoreGateways();
  resolveAgentCoreBrowsers();
  resolveAgentCoreCodeInterpreters();
  resolveAgentCoreRuntimes();
};

const resolveAgentCoreRuntimes = () => {
  configManager.agentCoreRuntimes.forEach((runtime) => {
    const { name, nameChain } = runtime;
    const stackName = calculatedStackOverviewManager.context.stackName;
    const {
      accessToResourcesRequiringRoleChanges,
      accessToResourcesPotentiallyRequiringSecurityGroupCreation,
      accessToAtlasMongoClusterResources,
      accessToAwsServices
    } = resolveConnectToList({
      activeConfig: configManager,
      stpResourceNameOfReferencer: name,
      stpResourceTypeOfReferencer: runtime.type,
      connectTo: runtime.connectTo
    });

    const roleLogicalName = cfLogicalNames.agentCoreRuntimeRole(name);
    calculatedStackOverviewManager.addCfChildResource({
      cfLogicalName: roleLogicalName,
      resource: getAgentCoreExecutionRole({
        stpResourceName: name,
        roleSuffix: 'runtime',
        iamRoleStatements: runtime.iamRoleStatements || [],
        accessToResourcesRequiringRoleChanges,
        accessToAwsServices
      }),
      nameChain
    });
    if (accessToAtlasMongoClusterResources.length) {
      calculatedStackOverviewManager.addCfChildResource({
        cfLogicalName: cfLogicalNames.atlasMongoUserAssociatedWithRole(name),
        resource: getAtlasMongoRoleAssociatedUserResource({
          roleCfLogicalName: roleLogicalName,
          accessToAtlasMongoClusterResources
        }),
        nameChain
      });
    }

    const useVpc = !!accessToResourcesPotentiallyRequiringSecurityGroupCreation.length;
    if (useVpc) {
      calculatedStackOverviewManager.addCfChildResource({
        cfLogicalName: cfLogicalNames.workloadSecurityGroup(name),
        resource: getLambdaFunctionSecurityGroup({
          stackName,
          stpFunctionName: name
        }) as KnownCloudFormationResource<'AWS::EC2::SecurityGroup'>,
        nameChain
      });
    }

    const cfLogicalName = cfLogicalNames.agentCoreRuntime(name);
    const packagingType = runtime.packaging?.type as Parameters<typeof getAugmentedEnvironment>[0]['packagingType'];
    const entryfilePath = (runtime.packaging?.properties as { entryfilePath?: string })?.entryfilePath;
    const languageSpecificConfig = runtime.packaging?.properties as JsBundleSharedProps | undefined;
    const environmentVariables = Object.fromEntries(
      getCfEnvironment(
        getAugmentedEnvironment({
          environment: [...(runtime.environment || []), ...getLinkedAgentCoreEnvironment(runtime)],
          workloadType: 'agentcore-runtime',
          packagingType,
          entryfilePath,
          nodeVersion: languageSpecificConfig?.nodeVersion,
          sourceMapsInPackage: shipsSourceMapsInPackage(languageSpecificConfig, 'container')
        })
      ).map(({ Name, Value }) => [Name, Value])
    );

    calculatedStackOverviewManager.addCfChildResource({
      cfLogicalName,
      resource: cfnResource('AWS::BedrockAgentCore::Runtime', {
        AgentRuntimeName: awsResourceNames.agentCoreRuntime(stackName, name),
        Description: runtime.description,
        ProtocolConfiguration: runtime.protocol || 'HTTP',
        EnvironmentVariables: environmentVariables,
        LifecycleConfiguration: runtime.lifecycle && {
          MaxLifetime: runtime.lifecycle.maxLifetimeSeconds,
          IdleRuntimeSessionTimeout: runtime.lifecycle.idleTimeoutSeconds
        },
        RequestHeaderConfiguration: runtime.requestHeaders?.length
          ? { RequestHeaderAllowlist: runtime.requestHeaders }
          : undefined,
        AuthorizerConfiguration: getAuthorizerConfiguration(runtime.authorizer),
        NetworkConfiguration: useVpc
          ? {
              NetworkMode: 'VPC',
              NetworkModeConfig: {
                SecurityGroups: vpcManager.withStageSecurityGroup([ref(cfLogicalNames.workloadSecurityGroup(name))]),
                Subnets: vpcManager.getPrivateSubnetIds()
              }
            }
          : { NetworkMode: 'PUBLIC' },
        AgentRuntimeArtifact: {
          ContainerConfiguration: {
            ContainerUri:
              runtime.packaging.type === 'prebuilt-image'
                ? (runtime.packaging.properties as PrebuiltImageCwPackagingProps).image
                : PENDING_IMAGE_URI
          }
        },
        RoleArn: getAtt(roleLogicalName, 'Arn'),
        Tags: getAgentCoreTags(runtime.tags)
      }) as any,
      nameChain
    });

    calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
      nameChain,
      paramName: 'id',
      paramValue: getAtt(cfLogicalName, 'AgentRuntimeId'),
      showDuringPrint: false
    });
    calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
      nameChain,
      paramName: 'arn',
      paramValue: getAtt(cfLogicalName, 'AgentRuntimeArn'),
      showDuringPrint: true
    });

    const runtimeEndpoints = getRuntimeEndpoints(runtime);
    runtimeEndpoints.forEach((endpoint) => {
      const endpointLogicalName = cfLogicalNames.agentCoreRuntimeEndpoint(name, endpoint.name);
      calculatedStackOverviewManager.addCfChildResource({
        cfLogicalName: endpointLogicalName,
        resource: cfnResource('AWS::BedrockAgentCore::RuntimeEndpoint', {
          AgentRuntimeId: getAtt(cfLogicalName, 'AgentRuntimeId'),
          AgentRuntimeVersion: getRuntimeEndpointVersion(cfLogicalName, endpoint),
          Description: endpoint.description,
          Name: awsResourceNames.agentCoreRuntimeEndpoint(stackName, name, endpoint.name),
          Tags: getAgentCoreTags(runtime.tags)
        }) as any,
        nameChain
      });
    });
    const referenceableEndpoint = getReferenceableRuntimeEndpoint(runtimeEndpoints);
    const referenceableEndpointLogicalName = cfLogicalNames.agentCoreRuntimeEndpoint(name, referenceableEndpoint.name);
    calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
      nameChain,
      paramName: 'endpointName',
      paramValue: awsResourceNames.agentCoreRuntimeEndpoint(stackName, name, referenceableEndpoint.name),
      showDuringPrint: true
    });
    calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
      nameChain,
      paramName: 'endpointArn',
      paramValue: ref(referenceableEndpointLogicalName),
      showDuringPrint: true
    });

    templateManager.addFinalTemplateOverrideFn(async (template) => {
      if (runtime.packaging.type === 'prebuilt-image') {
        return;
      }
      const imageUrl = deploymentArtifactManager.getImageUploadInfoForJob({
        jobName: getJobName({ workloadName: runtime.name, workloadType: runtime.type })
      })?.imageTagWithUrl;
      if (imageUrl) {
        const runtimeProperties = template.Resources[cfLogicalName].Properties as RuntimeProperties;
        const artifact = runtimeProperties.AgentRuntimeArtifact as AgentRuntimeArtifact;
        (artifact.ContainerConfiguration as ContainerConfiguration).ContainerUri = imageUrl;
      }
    });

    templateManager.addFinalTemplateOverrideFn(async (template) => {
      const props = template.Resources[cfLogicalName].Properties as RuntimeProperties;
      const variablesToInject = getResolvedConnectToEnvironmentVariables({
        connectTo: runtime.connectTo,
        localResolve: false
      });
      const environmentVariables = (props.EnvironmentVariables || {}) as Record<string, CloudFormationValue<string>>;
      props.EnvironmentVariables = environmentVariables;
      props.EnvironmentVariables = Object.fromEntries(
        mergeConnectToEnvironmentVariables(
          Object.entries(environmentVariables).map(([Name, Value]) => ({ Name, Value })),
          variablesToInject
        ).map(({ Name, Value }) => [Name, Value])
      );
    });
  });
};

const resolveAgentCoreMemories = () => {
  configManager.agentCoreMemories.forEach((memory) => {
    const cfLogicalName = cfLogicalNames.agentCoreMemory(memory.name);
    calculatedStackOverviewManager.addCfChildResource({
      cfLogicalName,
      resource: cfnResource('AWS::BedrockAgentCore::Memory', {
        Name: awsResourceNames.agentCoreMemory(calculatedStackOverviewManager.context.stackName, memory.name),
        Description: memory.description,
        EventExpiryDuration: memory.eventRetentionDays ?? 30,
        EncryptionKeyArn: memory.encryptionKeyArn,
        MemoryStrategies: memory.memoryStrategies,
        Tags: getAgentCoreTags(memory.tags)
      }) as any,
      nameChain: memory.nameChain
    });
    calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
      nameChain: memory.nameChain,
      paramName: 'id',
      paramValue: getAtt(cfLogicalName, 'MemoryId'),
      showDuringPrint: false
    });
    calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
      nameChain: memory.nameChain,
      paramName: 'arn',
      paramValue: ref(cfLogicalName),
      showDuringPrint: true
    });
  });
};

const resolveAgentCoreGateways = () => {
  configManager.agentCoreGateways.forEach((gateway) => {
    const { name, nameChain } = gateway;
    const roleLogicalName = cfLogicalNames.agentCoreGatewayRole(name);
    calculatedStackOverviewManager.addCfChildResource({
      cfLogicalName: roleLogicalName,
      resource: getAgentCoreExecutionRole({
        stpResourceName: name,
        roleSuffix: 'gateway',
        iamRoleStatements: getGatewayToolIamStatements(gateway)
      }),
      nameChain
    });

    const cfLogicalName = cfLogicalNames.agentCoreGateway(name);
    calculatedStackOverviewManager.addCfChildResource({
      cfLogicalName,
      resource: getAgentCoreGatewayResource({
        gateway,
        roleLogicalName,
        stackName: calculatedStackOverviewManager.context.stackName,
        tags: getAgentCoreTags(gateway.tags)
      }),
      nameChain
    });

    calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
      nameChain,
      paramName: 'id',
      paramValue: ref(cfLogicalName),
      showDuringPrint: false
    });
    calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
      nameChain,
      paramName: 'arn',
      paramValue: getAtt(cfLogicalName, 'GatewayArn'),
      showDuringPrint: true
    });
    calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
      nameChain,
      paramName: 'url',
      paramValue: getAtt(cfLogicalName, 'GatewayUrl'),
      showDuringPrint: true
    });

    (gateway.tools || []).forEach((tool) => {
      const targetLogicalName = cfLogicalNames.agentCoreGatewayTarget(name, tool.name);
      calculatedStackOverviewManager.addCfChildResource({
        cfLogicalName: targetLogicalName,
        resource: cfnResource('AWS::BedrockAgentCore::GatewayTarget', {
          GatewayIdentifier: ref(cfLogicalName),
          Name: awsResourceNames.agentCoreGatewayTarget(
            calculatedStackOverviewManager.context.stackName,
            name,
            tool.name
          ),
          Description: tool.description,
          CredentialProviderConfigurations: [{ CredentialProviderType: 'GATEWAY_IAM_ROLE' }],
          TargetConfiguration: {
            Mcp: {
              Lambda: {
                LambdaArn: getGatewayToolLambdaArn(tool, gateway),
                ToolSchema: {
                  InlinePayload: tool.toolSchema.map((definition) => ({
                    Name: definition.name,
                    Description: definition.description || definition.name,
                    InputSchema: transformJsonSchema(definition.inputSchema),
                    OutputSchema: definition.outputSchema && transformJsonSchema(definition.outputSchema)
                  }))
                }
              }
            }
          }
        }) as any,
        nameChain
      });
    });
  });
};

export const getAgentCoreGatewayResource = ({
  gateway,
  roleLogicalName,
  stackName,
  tags
}: {
  gateway: StpAgentCoreGateway;
  roleLogicalName: string;
  stackName: string;
  tags: ReturnType<typeof getAgentCoreTags>;
}) =>
  cfnResource('AWS::BedrockAgentCore::Gateway', {
    Name: awsResourceNames.agentCoreGateway(stackName, gateway.name),
    Description: gateway.description,
    AuthorizerType: gateway.authorizer.type === 'jwt' ? 'CUSTOM_JWT' : 'NONE',
    AuthorizerConfiguration: getAuthorizerConfiguration(
      gateway.authorizer.type === 'jwt' ? gateway.authorizer.properties : undefined
    ),
    ProtocolType: 'MCP',
    ProtocolConfiguration: {
      Mcp: {
        Instructions: gateway.instructions,
        SupportedVersions: gateway.supportedVersions,
        SearchType: gateway.searchType
      }
    },
    ExceptionLevel: gateway.exceptionLevel,
    RoleArn: getAtt(roleLogicalName, 'Arn'),
    Tags: tags
  });

const resolveAgentCoreBrowsers = () => {
  configManager.agentCoreBrowsers.forEach((browser) => {
    const roleLogicalName = cfLogicalNames.agentCoreBrowserRole(browser.name);
    const recordingBucketName = browser.recording?.bucketName;
    calculatedStackOverviewManager.addCfChildResource({
      cfLogicalName: roleLogicalName,
      resource: getAgentCoreExecutionRole({
        stpResourceName: browser.name,
        roleSuffix: 'browser',
        iamRoleStatements: recordingBucketName
          ? [
              {
                Action: ['s3:GetBucketLocation', 's3:ListBucket'],
                Resource: [
                  getBrowserRecordingS3BucketArn({
                    ...browser.recording,
                    bucketName: recordingBucketName
                  })
                ]
              },
              {
                Action: ['s3:PutObject', 's3:GetObject', 's3:AbortMultipartUpload', 's3:ListMultipartUploadParts'],
                Resource: [
                  getBrowserRecordingS3ObjectArn({
                    ...browser.recording,
                    bucketName: recordingBucketName
                  })
                ]
              }
            ]
          : []
      }),
      nameChain: browser.nameChain
    });

    const cfLogicalName = cfLogicalNames.agentCoreBrowser(browser.name);
    calculatedStackOverviewManager.addCfChildResource({
      cfLogicalName,
      resource: cfnResource('AWS::BedrockAgentCore::BrowserCustom', {
        Name: awsResourceNames.agentCoreBrowser(calculatedStackOverviewManager.context.stackName, browser.name),
        Description: browser.description,
        ExecutionRoleArn: getAtt(roleLogicalName, 'Arn'),
        NetworkConfiguration: { NetworkMode: 'PUBLIC' },
        RecordingConfig: browser.recording && {
          Enabled: browser.recording.enabled,
          S3Location: browser.recording.bucketName
            ? {
                Bucket: browser.recording.bucketName,
                Prefix: browser.recording.prefix || ''
              }
            : undefined
        },
        Tags: getAgentCoreTags(browser.tags)
      }) as any,
      nameChain: browser.nameChain
    });
    addAgentCoreIdArnParams(browser.nameChain, cfLogicalName, 'BrowserId', 'BrowserArn');
  });
};

const resolveAgentCoreCodeInterpreters = () => {
  configManager.agentCoreCodeInterpreters.forEach((codeInterpreter) => {
    const roleLogicalName = cfLogicalNames.agentCoreCodeInterpreterRole(codeInterpreter.name);
    calculatedStackOverviewManager.addCfChildResource({
      cfLogicalName: roleLogicalName,
      resource: getAgentCoreExecutionRole({
        stpResourceName: codeInterpreter.name,
        roleSuffix: 'code-interpreter'
      }),
      nameChain: codeInterpreter.nameChain
    });

    const cfLogicalName = cfLogicalNames.agentCoreCodeInterpreter(codeInterpreter.name);
    calculatedStackOverviewManager.addCfChildResource({
      cfLogicalName,
      resource: cfnResource('AWS::BedrockAgentCore::CodeInterpreterCustom', {
        Name: awsResourceNames.agentCoreCodeInterpreter(
          calculatedStackOverviewManager.context.stackName,
          codeInterpreter.name
        ),
        Description: codeInterpreter.description,
        ExecutionRoleArn: getAtt(roleLogicalName, 'Arn'),
        NetworkConfiguration: { NetworkMode: 'PUBLIC' },
        Tags: getAgentCoreTags(codeInterpreter.tags)
      }) as any,
      nameChain: codeInterpreter.nameChain
    });
    addAgentCoreIdArnParams(codeInterpreter.nameChain, cfLogicalName, 'CodeInterpreterId', 'CodeInterpreterArn');
  });
};

const getAgentCoreExecutionRole = ({
  stpResourceName,
  roleSuffix,
  iamRoleStatements = [],
  accessToResourcesRequiringRoleChanges = [],
  accessToAwsServices = []
}: {
  stpResourceName: string;
  roleSuffix: string;
  iamRoleStatements?: ResolvedIamRoleStatement[];
  accessToResourcesRequiringRoleChanges?: StpResourceScopableByConnectToAffectingRole[];
  accessToAwsServices?: never[];
}) =>
  cfnResource('AWS::IAM::Role', {
    RoleName: awsResourceNames.agentCoreRole(
      calculatedStackOverviewManager.context.stackName,
      calculatedStackOverviewManager.context.region,
      stpResourceName,
      roleSuffix
    ),
    AssumeRolePolicyDocument: {
      Version: '2012-10-17',
      Statement: [
        {
          Effect: 'Allow',
          Principal: { Service: BEDROCK_AGENTCORE_PRINCIPAL },
          Action: 'sts:AssumeRole'
        }
      ]
    },
    Policies: [
      {
        PolicyName: 'agentcore-service-access',
        PolicyDocument: {
          Version: '2012-10-17',
          Statement: [
            {
              Effect: 'Allow',
              Action: ['bedrock:*', 'bedrock-agentcore:*', 'bedrock-agentcore-control:*'],
              Resource: '*'
            },
            {
              Effect: 'Allow',
              Action: [
                'ecr:GetAuthorizationToken',
                'ecr:BatchCheckLayerAvailability',
                'ecr:GetDownloadUrlForLayer',
                'ecr:BatchGetImage'
              ],
              Resource: '*'
            },
            {
              Effect: 'Allow',
              Action: ['logs:CreateLogGroup', 'logs:CreateLogStream', 'logs:PutLogEvents', 'logs:DescribeLogStreams'],
              Resource: '*'
            }
          ]
        }
      },
      ...getPoliciesForRoles({
        iamRoleStatements,
        accessToResourcesRequiringRoleChanges,
        accessToAwsServices
      })
    ]
  });

const getLinkedAgentCoreEnvironment = (runtime: StpAgentCoreRuntime): ResolvedEnvironmentVar[] => [
  ...(runtime.useMemory
    ? [
        {
          name: 'STP_AGENTCORE_MEMORY_ID',
          value: getAtt(cfLogicalNames.agentCoreMemory(runtime.useMemory), 'MemoryId')
        }
      ]
    : []),
  ...(runtime.useGateway
    ? [
        {
          name: 'STP_AGENTCORE_GATEWAY_URL',
          value: getAtt(cfLogicalNames.agentCoreGateway(runtime.useGateway), 'GatewayUrl')
        }
      ]
    : []),
  ...(runtime.useBrowser
    ? [
        {
          name: 'STP_AGENTCORE_BROWSER_ID',
          value: getAtt(cfLogicalNames.agentCoreBrowser(runtime.useBrowser), 'BrowserId')
        }
      ]
    : []),
  ...(runtime.useCodeInterpreter
    ? [
        {
          name: 'STP_AGENTCORE_CODE_INTERPRETER_ID',
          value: getAtt(cfLogicalNames.agentCoreCodeInterpreter(runtime.useCodeInterpreter), 'CodeInterpreterId')
        }
      ]
    : [])
];

const getRuntimeEndpoints = (runtime: StpAgentCoreRuntime): AgentCoreRuntimeEndpointConfig[] =>
  (runtime.endpoints?.length ? runtime.endpoints : ['default']).map((endpoint) =>
    typeof endpoint === 'string' ? { name: endpoint } : endpoint
  );

export const getReferenceableRuntimeEndpoint = (
  endpoints: AgentCoreRuntimeEndpointConfig[]
): AgentCoreRuntimeEndpointConfig => {
  const selectedEndpoint = endpoints.find(({ name }) => name === 'default') || endpoints[0];
  if (!selectedEndpoint) throw new Error('AgentCore runtime endpoint selection requires at least one endpoint.');
  return selectedEndpoint;
};

export const getRuntimeEndpointVersion = (
  runtimeCfLogicalName: string,
  endpoint: AgentCoreRuntimeEndpointConfig
): string | ReturnType<typeof getAtt> => endpoint.runtimeVersion || getAtt(runtimeCfLogicalName, 'AgentRuntimeVersion');

type BrowserRecordingBucket = NonNullable<AgentCoreBrowserProps['recording']> & { bucketName: string };

export const getBrowserRecordingS3ObjectArn = (recording: BrowserRecordingBucket) => {
  const prefix = recording.prefix || '';
  return isLiteralBucketName(recording.bucketName)
    ? `arn:aws:s3:::${recording.bucketName}/${prefix}*`
    : join('', ['arn:aws:s3:::', recording.bucketName, '/', prefix, '*']);
};

export const getBrowserRecordingS3BucketArn = (recording: BrowserRecordingBucket) => {
  return isLiteralBucketName(recording.bucketName)
    ? `arn:aws:s3:::${recording.bucketName}`
    : join('', ['arn:aws:s3:::', recording.bucketName]);
};

const isLiteralBucketName = (bucketName: string) => typeof bucketName === 'string' && !getIsDirective(bucketName);

const getGatewayToolLambdaArn = (tool: AgentCoreGatewayTool, gateway: StpAgentCoreGateway) => {
  if (tool.lambdaArn) {
    return tool.lambdaArn;
  }
  return getAtt(
    resolveReferenceToLambdaFunction({
      activeConfig: configManager,
      stpResourceReference: requirePresent(tool.function, `function of gateway tool ${tool.name}`),
      referencedFrom: gateway.name,
      referencedFromType: gateway.type as any
    }).cfLogicalName,
    'Arn'
  );
};

const getGatewayToolIamStatements = (gateway: StpAgentCoreGateway): ResolvedIamRoleStatement[] =>
  (gateway.tools || []).map((tool) => ({
    Action: ['lambda:InvokeFunction'],
    Resource: [getGatewayToolLambdaArn(tool, gateway)]
  }));

const getAuthorizerConfiguration = (authorizer?: AgentCoreJwtAuthorizerConfig) =>
  authorizer && {
    CustomJWTAuthorizer: {
      DiscoveryUrl: authorizer.discoveryUrl,
      AllowedAudience: authorizer.allowedAudience,
      AllowedClients: authorizer.allowedClients,
      AllowedScopes: authorizer.allowedScopes
    }
  };

const getAgentCoreTags = (tags?: CloudformationTag[]) =>
  Object.fromEntries(stackManager.getTags(tags).map(({ Key, Value }) => [Key, Value]));

const addAgentCoreIdArnParams = (
  nameChain: string[],
  cfLogicalName: string,
  idAttribute: string,
  arnAttribute: string
) => {
  calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
    nameChain,
    paramName: 'id',
    paramValue: getAtt(cfLogicalName, idAttribute),
    showDuringPrint: false
  });
  calculatedStackOverviewManager.addStacktapeResourceReferenceableParam({
    nameChain,
    paramName: 'arn',
    paramValue: getAtt(cfLogicalName, arnAttribute),
    showDuringPrint: true
  });
};

export const transformJsonSchema = (schema: any): any => {
  if (!schema || typeof schema !== 'object') {
    return schema;
  }
  if (Array.isArray(schema)) {
    return schema.map(transformJsonSchema);
  }
  const supportedKeys = new Set(['type', 'properties', 'required', 'items', 'description']);
  const transformed: Record<string, any> = {};
  Object.entries(schema).forEach(([key, value]) => {
    if (!supportedKeys.has(key)) {
      return;
    }
    const transformedKey = key[0].toUpperCase() + key.slice(1);
    transformed[transformedKey] =
      key === 'properties' && value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(
            Object.entries(value).map(([propName, propValue]) => [propName, transformJsonSchema(propValue)])
          )
        : transformJsonSchema(value);
  });
  return transformed;
};
