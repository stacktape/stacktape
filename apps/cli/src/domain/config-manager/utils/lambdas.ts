import type { ResourceLookup } from './resource-lookup';
import { getAtt, ref, sub } from '@stacktape/cloudformation/intrinsics';
import type { HelperLambdaPackaging } from '@domain-services/packaging-manager/types';
import type { StpLambdaFunction } from '@domain-services/config-manager/resolved-types/functions';
import type { StpWorkloadType } from '@domain-services/config-manager/resolved-types/resources';
import type { StackContext } from '@domain-services/stack-context';
import { shouldDeployResourceInDevMode } from '@domain-services/config-manager/dev-mode';
import { IS_DEV } from '../../../config/random';
import { STACKTAPE_TRPC_API_ENDPOINT } from '../../../config/params';
import {
  ALARM_DELIVERY_MARKER_PREFIX,
  ALARM_STAGE_SLEEPS_ENV,
  DURABLE_WORKFLOW_RUN_METRIC_NAMESPACE,
  PERMISSIONS_BOUNDARY_ENV
} from '../../../config/constants';
import { STAGE_STATE_S3_KEY } from '@helper-lambdas/stage-runtime/contracts';
import { sesManager } from '@domain-services/ses-manager';
import { vpcManager } from '@domain-services/vpc-manager';
import { arns } from '@stacktape/naming/arns';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { helperLambdaAwsResourceNames } from '@stacktape/naming/helper-lambda-resource-names';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import {
  getLegacySsmParameterStoreStackPrefix,
  getNatInstanceHeartbeatParameterName,
  getSsmParameterStoreStackPrefix
} from '@stacktape/naming/ssm-parameter-paths';
import { tagNames } from '@stacktape/naming/tag-names';
import { getFileExtension, getFileNameWithoutExtension } from '@utils/fs-utils';
import { getDefaultRuntimeForExtension } from '@domain-services/config-manager/runtime-selection';
import { getPythonLambdaHandlerModule } from '@stacktape/packaging/buildpacks/py-lambda-buildpack';
import { getRubyLambdaHandlerFile } from '@stacktape/packaging/buildpacks/rb-lambda-buildpack';
import { getJavaLambdaHandler } from '@stacktape/packaging/buildpacks/java-lambda-buildpack';
import { getDotnetLambdaHandler } from '@stacktape/packaging/buildpacks/dotnet-lambda-buildpack';

import { posix } from 'node:path';
import { kebabCase } from 'change-case';
import type { ConfigManager } from '../index';
import { getPropsOfResourceReferencedInConfig } from './resource-lookup';
import type { LambdaPackaging } from '@stacktape/config/deployment-artifacts';
import type { LambdaRuntime } from '@stacktape/config/primitives';
import type { StpIamRoleStatement } from '@stacktape/config/shared';
import { configErrors } from '../errors';

export const getBatchJobTriggerLambdaEnvironment = ({
  batchJobName,
  stackName
}: {
  batchJobName: string;
  stackName: string;
}) => {
  return [
    {
      name: 'STATE_MACHINE_NAME',
      value: awsResourceNames.batchStateMachine(batchJobName, stackName)
    },
    {
      name: 'STATE_MACHINE_ARN',
      value: ref(cfLogicalNames.batchStateMachine(batchJobName)) as unknown as string
    },
    {
      name: 'BATCH_JOB_NAME_BASE',
      value: kebabCase(`${batchJobName}-${stackName}`)
    }
  ];
};

export const getBatchJobTriggerLambdaAccessControl = ({ batchJobName }: { batchJobName: string }) => {
  return [
    {
      Effect: 'Allow',
      Action: ['states:StartExecution'],
      Resource: [ref(cfLogicalNames.batchStateMachine(batchJobName)) as unknown as string]
    }
  ];
};

export const getStacktapeServiceLambdaEnvironment = ({
  projectName,
  stackName,
  globallyUniqueStackHash,
  stage,
  consoleConnected,
  alarmsQuietWhileAsleep = false,
  permissionsBoundaryArn
}: {
  stackName: string;
  projectName: string;
  globallyUniqueStackHash: string;
  stage: string;
  /** Without the Console the service Lambda gets no Stacktape API endpoint, so it never calls the API. */
  consoleConnected: boolean;
  /** The stack sleeps and has alarms: the Lambda sends no alarm while the stage sleeps. */
  alarmsQuietWhileAsleep?: boolean;
  /** For an account connected with deploy limits: the boundary of the roles the Lambda creates. */
  permissionsBoundaryArn?: string;
}) => {
  return [
    {
      name: 'AWS_PARTITION',
      value: ref('AWS::Partition') as unknown as string
    },
    {
      name: 'AWS_ACCOUNT_ID',
      value: ref('AWS::AccountId') as unknown as string
    },
    {
      name: 'STACK_NAME',
      value: stackName
    },
    {
      name: 'PROJECT_NAME',
      value: projectName
    },
    {
      name: 'STAGE',
      value: stage
    },
    {
      name: 'GLOBALLY_UNIQUE_STACK_HASH',
      value: globallyUniqueStackHash
    },
    ...(consoleConnected ? [{ name: 'STACKTAPE_TRPC_API_ENDPOINT', value: STACKTAPE_TRPC_API_ENDPOINT }] : []),
    ...(alarmsQuietWhileAsleep ? [{ name: ALARM_STAGE_SLEEPS_ENV, value: 'true' }] : []),
    ...(permissionsBoundaryArn ? [{ name: PERMISSIONS_BOUNDARY_ENV, value: permissionsBoundaryArn }] : []),
    {
      name: 'NODE_OPTIONS',
      value: '--enable-source-maps'
    },
    {
      name: 'ISSUE_MAX_ERRORS_PER_INVOCATION',
      value: '20'
    },
    {
      name: 'ISSUE_MAX_CONTEXT_FETCHES_PER_INVOCATION',
      value: '5'
    },
    {
      name: 'ISSUE_MAX_LOG_AGE_MS',
      value: String(10 * 60 * 1000)
    },
    ...(IS_DEV ? [{ name: 'DEV_MODE', value: String(IS_DEV) }] : [])
  ];
};

/**
 * The roles the service Lambda creates (edge functions, uptime prober) must carry the boundary in an account connected
 * with deploy limits, and roles it made before the account had them get it before their policies change.
 */
export const getStacktapeServiceLambdaPermissionsBoundaryStatements = ({
  permissionsBoundaryArn,
  stackContext
}: {
  permissionsBoundaryArn: string | undefined;
  stackContext: Pick<StackContext, 'accountId' | 'stackName' | 'region'>;
}): StpIamRoleStatement[] =>
  permissionsBoundaryArn
    ? [
        {
          Effect: 'Allow',
          Resource: [
            arns.iamRole({ accountId: stackContext.accountId, roleAwsName: `${stackContext.stackName}-*` }),
            `arn:${getAwsPartition(stackContext.region)}:iam::${stackContext.accountId}:role/${helperLambdaAwsResourceNames.uptimeProberRole()}`
          ],
          Action: ['iam:PutRolePermissionsBoundary']
        }
      ]
    : [];

export const getStacktapeServiceLambdaCustomResourceInducedStatements = ({
  activeConfig,
  stackContext
}: {
  activeConfig: ConfigManager;
  stackContext: StackContext;
}): StpIamRoleStatement[] => {
  const { allAuroraDatabases, databases, allResourcesRequiringVpc, deploymentScripts } = activeConfig;
  const { accountId, globallyUniqueStackHash, region, stackName } = stackContext;
  const hasDeployedVpcResources = allResourcesRequiringVpc.some(
    (resource) =>
      stackContext.command !== 'dev' ||
      shouldDeployResourceInDevMode(
        resource.type,
        Boolean(
          activeConfig.deploymentContext.remoteResourceNames.has(resource.name) ||
          ('dev' in resource && resource.dev && 'remote' in resource.dev && resource.dev.remote)
        )
      )
  );
  const waf = [
    {
      Resource: ['*'],
      Action: ['wafv2:CreateWebACL', 'wafv2:UpdateWebACL', 'wafv2:DeleteWebACL', 'wafv2:ListWebACLs'],
      Effect: 'Allow'
    }
  ];
  const s3Events = [
    {
      Resource: ['*'],
      Action: ['s3:PutBucketNotification', 's3:GetBucketNotification'],
      Effect: 'Allow'
    },
    {
      Resource: ['*'],
      Action: ['lambda:AddPermission', 'lambda:RemovePermission'],
      Effect: 'Allow'
    }
  ];
  const acceptVpcPeeringConnections = [
    {
      Effect: 'Allow',
      Action: ['ec2:AcceptVpcPeeringConnection'],
      Resource: [
        ...(hasDeployedVpcResources
          ? [
              sub('arn:${AWS::Partition}:ec2:${AWS::Region}:${AWS::AccountId}:vpc/${vpcId}', {
                vpcId: vpcManager.getVpcId()
              }) as unknown as string
            ]
          : []),
        sub(
          `arn:\${AWS::Partition}:ec2:\${AWS::Region}:\${AWS::AccountId}:vpc-peering-connection/*`
        ) as unknown as string
      ]
    },
    {
      Effect: 'Allow',
      Action: ['ec2:DescribeVpcPeeringConnections'],
      Resource: ['*']
    }
  ];

  const edgeFunctions: StpIamRoleStatement[] = [
    // todo
    // role related statements
    {
      Resource: [
        arns.iamRole({
          accountId,
          roleAwsName: `${stackName}-*`
        })
      ],
      Action: [
        'iam:CreateRole',
        'iam:DeleteRolePolicy',
        'iam:ListRolePolicies',
        'iam:PutRolePolicy',
        'iam:GetRole',
        'iam:PassRole',
        'iam:DeleteRole'
      ],
      Effect: 'Allow'
    },
    // lambda related statements
    {
      Resource: [
        arns.lambdaFromFullName({
          accountId,
          lambdaAwsName: `${stackName}-*`,
          region: 'us-east-1'
        })
      ],
      Action: [
        'lambda:UpdateFunctionCode',
        'lambda:UpdateFunctionConfiguration',
        'lambda:CreateFunction',
        'lambda:PublishVersion',
        'lambda:GetFunction',
        'lambda:GetFunctionConfiguration',
        'lambda:ListVersionsByFunction',
        'lambda:DeleteFunction',
        'lambda:TagResource',
        'lambda:UntagResource',
        'lambda:ListTags'
      ],
      Effect: 'Allow'
    },
    // log group related statements
    {
      Resource: [{ 'Fn::Sub': 'arn:${AWS::Partition}:logs:*:${AWS::AccountId}:log-group:*' } as unknown as string],
      Action: ['*'],
      Effect: 'Allow'
    },
    {
      // Deny creating its own log group, which the stack owns. The ARN is built from the name rather than read from the
      // log group, so the role does not wait for it on a new stack; the function still does.
      Resource: [
        `arn:${getAwsPartition(region)}:logs:${region}:${accountId}:log-group:${awsResourceNames.lambdaLogGroup({
          lambdaAwsResourceName: awsResourceNames.stpServiceLambda(stackName)
        })}:*`
      ],
      Action: ['logs:CreateLogGroup'],
      Effect: 'Deny'
    },
    // bucket related statements
    {
      Resource: [
        `arn:aws:s3:::${awsResourceNames.deploymentBucket(globallyUniqueStackHash)}/*`,
        `arn:aws:s3:::${awsResourceNames.deploymentBucket(globallyUniqueStackHash)}`
      ],
      Action: ['s3:ListBucket', 's3:GetObject', 's3:PutObject', 's3:PutObjectAcl'],
      Effect: 'Allow'
    },
    {
      Resource: [
        `arn:aws:s3:::${helperLambdaAwsResourceNames.edgeDeploymentBucket(globallyUniqueStackHash)}/*`,
        `arn:aws:s3:::${helperLambdaAwsResourceNames.edgeDeploymentBucket(globallyUniqueStackHash)}`
      ],
      Action: ['*'],
      Effect: 'Allow'
    }
  ];

  const publishLambdaVersion: StpIamRoleStatement[] = [
    {
      Resource: ['*'],
      Action: ['lambda:PublishVersion', 'lambda:GetFunction', 'lambda:DeleteFunction'],
      Effect: 'Allow'
    },
    // log group related statements
    {
      Resource: [{ 'Fn::Sub': 'arn:${AWS::Partition}:logs:*:${AWS::AccountId}:log-group:*' } as unknown as string],
      Action: ['*'],
      Effect: 'Allow'
    }
  ];

  const setDatabaseDeletionProtection = [
    ...(allAuroraDatabases.length
      ? [
          {
            Resource: allAuroraDatabases.map(
              ({ name }) =>
                sub(
                  `arn:\${AWS::Partition}:rds:\${AWS::Region}:\${AWS::AccountId}:cluster:${awsResourceNames.dbCluster(
                    stackName,
                    name
                  )}`
                ) as unknown as string
            ),
            Action: ['rds:ModifyDBCluster'],
            Effect: 'Allow'
          }
        ]
      : []),
    ...(databases.length
      ? [
          {
            Resource: databases.map(
              ({ name, engine }) =>
                sub(
                  `arn:\${AWS::Partition}:rds:\${AWS::Region}:\${AWS::AccountId}:db:${
                    engine.type === 'aurora-mysql' ||
                    engine.type === 'aurora-postgresql' ||
                    engine.type === 'aurora-mysql-serverless-v2' ||
                    engine.type === 'aurora-postgresql-serverless-v2'
                      ? awsResourceNames.auroraDbInstance(name, stackName, 0)
                      : awsResourceNames.dbInstance(name, stackName)
                  }`
                ) as unknown as string
            ),
            Action: ['rds:ModifyDBInstance'],
            Effect: 'Allow'
          }
        ]
      : [])
  ];

  const sensitiveData = [
    {
      Resource: [
        sub(
          `arn:\${AWS::Partition}:ssm:\${AWS::Region}:\${AWS::AccountId}:parameter${getLegacySsmParameterStoreStackPrefix(
            {
              stackName
            }
          )}/*`
        ) as unknown as string,
        sub(
          `arn:\${AWS::Partition}:ssm:\${AWS::Region}:\${AWS::AccountId}:parameter${getSsmParameterStoreStackPrefix({
            stackName,
            region
          })}/*`
        ) as unknown as string
      ],
      Action: [
        'ssm:DeleteParameter',
        'ssm:DeleteParameters',
        'ssm:PutParameter',
        'ssm:AddTagsToResource',
        'ssm:GetParameters'
      ]
    }
  ];

  const scriptFunction = (
    deploymentScripts.length
      ? [
          // invoke user script functions
          {
            Resource: deploymentScripts.map(
              ({
                _nestedResources: {
                  scriptFunction: { resourceName }
                }
              }) =>
                arns.lambdaFromFullName({
                  accountId,
                  lambdaAwsName: resourceName,
                  region
                }) as unknown as string
            ),
            Action: ['lambda:InvokeFunction'],
            Effect: 'Allow'
          }
        ]
      : []
  ).concat({
    Resource: ['*'],
    Action: ['cloudformation:DescribeStacks'],
    Effect: 'Allow'
  });

  const forceDeleteAsg = [
    {
      Resource: ['*'],
      Action: [
        'autoscaling:DescribeAutoScalingGroups',
        'autoscaling:SetInstanceProtection',
        'autoscaling:UpdateAutoScalingGroup'
      ],
      Condition: {
        StringEquals: {
          [`autoscaling:ResourceTag/${tagNames.stackName()}`]: stackName
        }
      }
    }
  ];

  const disableEcsManagedTerminationProtection = [
    {
      // NOTE: We intentionally don't restrict this by resource tags.
      // Older stacks may have ECS CapacityProviders without tags, and then the custom resource would fail during stack deletion.
      // We restrict access by name prefix instead (all Stacktape resources are prefixed with stackName).
      Resource: [
        sub(
          `arn:\${AWS::Partition}:ecs:\${AWS::Region}:\${AWS::AccountId}:capacity-provider/${stackName}*`
        ) as unknown as string
      ],
      Action: ['ecs:UpdateCapacityProvider'],
      Effect: 'Allow'
    }
  ];

  const deregisterTargets = [
    {
      Resource: [
        sub(
          `arn:\${AWS::Partition}:elasticloadbalancing:\${AWS::Region}:\${AWS::AccountId}:targetgroup/${stackName}*/*`
        ) as unknown as string
      ],
      Action: [
        'elasticloadbalancing:DescribeTargetHealth',
        'elasticloadbalancing:DeregisterTargets',
        'elasticloadbalancing:ModifyTargetGroupAttributes'
      ],
      Effect: 'Allow'
    }
  ];

  const defaultDomainCert = [
    {
      Resource: ['*'],
      Action: ['acm:AddTagsToCertificate', 'acm:DescribeCertificate', 'acm:ListCertificates', 'acm:RequestCertificate']
    },
    {
      Resource: [
        arns.lambdaFromFullName({
          accountId,
          lambdaAwsName: awsResourceNames.stpServiceLambda(stackName),
          region
        })
      ],
      Action: ['lambda:InvokeFunction']
    }
  ];

  const userPoolDetails = [
    {
      Resource: ['*'],
      Action: ['cognito-idp:DescribeUserPoolClient'],
      Condition: {
        StringEquals: {
          [`aws:ResourceTag/${tagNames.stackName()}`]: stackName
        }
      }
    }
  ];

  const ssmGetAnyStpParameter = [
    {
      Resource: [sub('arn:${AWS::Partition}:ssm:*:${AWS::AccountId}:parameter/stp/*') as unknown as string],

      Action: ['ssm:GetParameter']
    }
  ];

  const remoteResourceNames = activeConfig.deploymentContext.remoteResourceNames;
  const hasDeployedKafkaCluster = activeConfig.kafkaClusters.some(
    ({ dev, name }) => activeConfig.deploymentContext.command !== 'dev' || dev?.remote || remoteResourceNames.has(name)
  );
  const kafkaBootstrapBrokers = hasDeployedKafkaCluster
    ? [
        {
          Resource: ['*'],
          Action: ['kafka:GetBootstrapBrokers'],
          Effect: 'Allow' as const
        }
      ]
    : [];

  return [
    ...s3Events,
    ...acceptVpcPeeringConnections,
    ...edgeFunctions,
    ...setDatabaseDeletionProtection,
    ...sensitiveData,
    ...scriptFunction,
    ...publishLambdaVersion,
    ...waf,
    ...forceDeleteAsg,
    ...deregisterTargets,
    ...disableEcsManagedTerminationProtection,
    ...defaultDomainCert,
    ...userPoolDetails,
    ...ssmGetAnyStpParameter,
    ...kafkaBootstrapBrokers
  ];
};

export const getStacktapeServiceLambdaAlarmNotificationInducedStatements = ({
  activeConfig,
  deploymentBucketName
}: {
  activeConfig: ConfigManager;
  deploymentBucketName: string;
}): StpIamRoleStatement[] => {
  const {
    allSecretNamesUsedInAlarmNotifications,
    allParameterNamesUsedInAlarmNotifications,
    categorizedEmailsUsedInAlertNotifications: { senders },
    hasInlineAlarmNotificationChannels,
    alarmsQuietWhileAsleep
  } = activeConfig;
  const allEmailSenders = Array.from(senders);
  // Dev stacks get no alarms, so nothing checks or reads the run counts there.
  const checkedWorkflows = activeConfig.deploymentContext.command === 'dev' ? [] : activeConfig.durableWorkflows;
  return [
    // Counts the workflows' failed and timed-out runs once a minute for their run alarms.
    checkedWorkflows.length && {
      Resource: checkedWorkflows.map(
        ({ resourceName }) =>
          sub(
            `arn:\${AWS::Partition}:lambda:\${AWS::Region}:\${AWS::AccountId}:function:${resourceName}`
          ) as unknown as string
      ),
      Action: ['lambda:ListDurableExecutionsByFunction']
    },
    checkedWorkflows.length && {
      Resource: ['*'],
      Action: ['cloudwatch:PutMetricData'],
      Condition: { StringEquals: { 'cloudwatch:namespace': DURABLE_WORKFLOW_RUN_METRIC_NAMESPACE } }
    },
    // Records which notifications of an alarm event were sent, so a retried invocation sends each one once. A stack
    // that sleeps also records there whether the stage slept when an alarm fired, to keep its recovery quiet too.
    (hasInlineAlarmNotificationChannels || alarmsQuietWhileAsleep) && {
      Resource: [
        sub(`arn:\${AWS::Partition}:s3:::${deploymentBucketName}/${ALARM_DELIVERY_MARKER_PREFIX}*`) as unknown as string
      ],
      Action: ['s3:GetObject', 's3:PutObject']
    },
    // A stack that sleeps reads the sleep's phase from the state record before it sends an alarm. Read only.
    alarmsQuietWhileAsleep && {
      Resource: [sub(`arn:\${AWS::Partition}:s3:::${deploymentBucketName}/${STAGE_STATE_S3_KEY}`) as unknown as string],
      Action: ['s3:GetObject']
    },
    allParameterNamesUsedInAlarmNotifications.length && {
      Resource: allParameterNamesUsedInAlarmNotifications
        .map((paramName) => (paramName.startsWith('/') ? paramName : `/${paramName}`))
        .map(
          (paramName) =>
            sub(
              `arn:\${AWS::Partition}:ssm:\${AWS::Region}:\${AWS::AccountId}:parameter${paramName}`
            ) as unknown as string
        ),
      Action: ['ssm:GetParameters', 'ssm:GetParameter']
    },
    allSecretNamesUsedInAlarmNotifications.length && {
      Resource: allSecretNamesUsedInAlarmNotifications.map(
        (secretName) =>
          sub(
            `arn:\${AWS::Partition}:secretsmanager:\${AWS::Region}:\${AWS::AccountId}:secret:${secretName}-*`
          ) as unknown as string
      ),
      Action: ['secretsmanager:GetSecretValue']
    },
    allEmailSenders.length && {
      Resource: allEmailSenders.map(
        (senderName) =>
          sub(
            `arn:\${AWS::Partition}:ses:\${AWS::Region}:\${AWS::AccountId}:identity/${sesManager.getVerifiedIdentityForEmail(
              { email: senderName }
            )}`
          ) as unknown as string
      ),
      Action: ['ses:SendEmail']
    }
  ].filter((statement) => typeof statement === 'object');
};

/** Separate statements, because ECS authorizes each of these actions against a different resource type. */
export const getStacktapeServiceLambdaReleaseCommandStatements = ({
  activeConfig,
  stackContext
}: {
  activeConfig: ConfigManager;
  stackContext: StackContext;
}): StpIamRoleStatement[] => {
  if (stackContext.command === 'dev') return [];
  const workloads = [...activeConfig.allContainerWorkloads, ...activeConfig.releaseTaskWorkloads].filter(
    ({ releaseCommand }) => releaseCommand !== undefined
  );
  if (!workloads.length) return [];
  const { accountId, stackName, region } = stackContext;
  const ecsArn = (resource: string) =>
    sub(`arn:\${AWS::Partition}:ecs:\${AWS::Region}:\${AWS::AccountId}:${resource}`) as unknown as string;
  const clusters = workloads.map(({ name }) => awsResourceNames.ecsCluster(name, stackName));
  return [
    {
      Resource: workloads.map(({ name }) =>
        ecsArn(`task-definition/${awsResourceNames.ecsReleaseTaskDefinitionFamily(name, stackName)}:*`)
      ),
      Action: ['ecs:RunTask'],
      Condition: { ArnEquals: { 'ecs:cluster': clusters.map((cluster) => ecsArn(`cluster/${cluster}`)) } }
    },
    {
      Resource: clusters.map((cluster) => ecsArn(`task/${cluster}/*`)),
      Action: ['ecs:DescribeTasks', 'ecs:StopTask', 'ecs:TagResource']
    },
    {
      Resource: ['*'],
      Action: ['ecs:ListTasks'],
      Condition: { ArnEquals: { 'ecs:cluster': clusters.map((cluster) => ecsArn(`cluster/${cluster}`)) } }
    },
    { Resource: ['*'], Action: ['ecs:DescribeTaskDefinition'] },
    {
      // Names and not references: a task role's policy can refer to a queue that this Lambda creates.
      Resource: [
        getAtt(cfLogicalNames.ecsExecutionRole(), 'Arn') as unknown as string,
        ...workloads.map(({ name }) =>
          arns.iamRole({
            accountId,
            roleAwsName: awsResourceNames.containerWorkloadRole(stackName, region, name)
          })
        )
      ],
      Action: ['iam:PassRole'],
      Condition: { StringEquals: { 'iam:PassedToService': 'ecs-tasks.amazonaws.com' } }
    }
  ];
};

export const getStacktapeServiceLambdaEcsRedeployInducedStatements = ({
  activeConfig,
  stackName
}: {
  activeConfig: ConfigManager;
  stackName: string;
}): StpIamRoleStatement[] => {
  const { allContainerWorkloads } = activeConfig;
  const allBlueGreenWorkloads = allContainerWorkloads.filter(({ deployment }) => deployment);
  return allContainerWorkloads.length
    ? [
        {
          Resource: ['*'],
          Action: ['ecs:UpdateService', 'ecs:DescribeServices'],
          Condition: {
            StringEquals: {
              [`aws:ResourceTag/${tagNames.stackName()}`]: stackName
            }
          }
        },
        {
          Resource: ['*'],
          Action: ['autoscaling:SetDesiredCapacity'],
          Condition: {
            StringEquals: {
              [`autoscaling:ResourceTag/${tagNames.stackName()}`]: stackName
            }
          }
        },
        {
          Resource: ['*'],
          Action: ['autoscaling:DescribeAutoScalingGroups']
        }
      ].concat(
        allBlueGreenWorkloads.length
          ? [
              {
                Resource: allContainerWorkloads
                  .filter(({ deployment }) => deployment)
                  .map(
                    ({ name }) =>
                      sub(
                        `arn:\${AWS::Partition}:codedeploy:\${AWS::Region}:\${AWS::AccountId}:deploymentgroup:${awsResourceNames.ecsCodeDeployApp(
                          stackName
                        )}/${awsResourceNames.codeDeployDeploymentGroup({ stackName, stpResourceName: name })}`
                      ) as unknown as string
                  ),
                Action: ['codedeploy:CreateDeployment', 'codedeploy:ListDeployments']
              },
              {
                Resource: [
                  sub(
                    `arn:\${AWS::Partition}:codedeploy:\${AWS::Region}:\${AWS::AccountId}:application:${awsResourceNames.ecsCodeDeployApp(
                      stackName
                    )}`
                  ) as unknown as string
                ],
                Action: ['codedeploy:RegisterApplicationRevision', 'codedeploy:GetApplicationRevision']
              },
              {
                Resource: ['*'],
                Action: ['codedeploy:GetDeploymentConfig']
              }
            ]
          : []
      )
    : [];
};

export const getStacktapeServiceLambdaCustomTaggingInducedStatement = (): StpIamRoleStatement[] => {
  return [
    {
      Resource: ['*'],
      Action: [
        'servicediscovery:GetNamespace',
        'route53:ChangeTagsForResource',
        'ec2:CreateTags',
        'ec2:DescribeNetworkInterfaces'
      ]
    }
  ];
};

/**
 * What the NAT failover handler may touch: the stack's own private route tables, NAT Auto Scaling groups and heartbeat
 * parameters. Describe calls have no resource-level scope.
 */
export const getStacktapeServiceLambdaNatFailoverStatements = ({
  activeConfig,
  stackContext
}: {
  activeConfig: ConfigManager;
  stackContext: StackContext;
}): StpIamRoleStatement[] => {
  const { kind, availabilityZones } = activeConfig.natSettings;
  // Kept for a single zone too: while a stack moves from `ha-ec2` to `ec2`, the probe rule still fires until
  // CloudFormation removes it, after the role has already lost these statements otherwise.
  // The shared network's NAT has no failover handler in the stages that use it.
  if (kind !== 'instance' || !activeConfig.allResourcesRequiringPrivateSubnets.length || vpcManager.isSharedNetwork) {
    return [];
  }
  const { stackName, region, accountId } = stackContext;
  const partition = getAwsPartition(region);
  return [
    {
      Resource: ['*'],
      Action: [
        'ec2:DescribeRouteTables',
        'ec2:DescribeInstanceStatus',
        'ec2:DescribeInstances',
        'autoscaling:DescribeAutoScalingGroups'
      ]
    },
    {
      Resource: [`arn:${partition}:ec2:${region}:${accountId}:route-table/*`],
      Action: ['ec2:ReplaceRoute'],
      Condition: { StringEquals: { [`aws:ResourceTag/${tagNames.stackName()}`]: stackName } }
    },
    {
      // Auto Scaling group ARNs carry a generated id, so the stack tag is the usable scope (as for ECS redeploys).
      Resource: ['*'],
      Action: ['autoscaling:CompleteLifecycleAction'],
      Condition: { StringEquals: { [`autoscaling:ResourceTag/${tagNames.stackName()}`]: stackName } }
    },
    {
      Resource: Array.from(
        { length: availabilityZones },
        (_, azIndex) =>
          `arn:${partition}:ssm:${region}:${accountId}:parameter${getNatInstanceHeartbeatParameterName({ stackName, region, azIndex })}`
      ),
      Action: ['ssm:GetParameter', 'ssm:GetParameters']
    },
    {
      // The marker tag that remembers an open failover incident lives on the zone's own interface. Writing it is
      // covered by the custom tagger's `ec2:CreateTags`; removing it needs this one.
      Resource: [`arn:${partition}:ec2:${region}:${accountId}:network-interface/*`],
      Action: ['ec2:DeleteTags'],
      Condition: { StringEquals: { [`aws:ResourceTag/${tagNames.stackName()}`]: stackName } }
    }
  ];
};

export const getStacktapeServiceLambdaIssueDetectionStatements = ({
  issueDetectionEnabled
}: {
  issueDetectionEnabled: boolean;
}): StpIamRoleStatement[] => {
  if (!issueDetectionEnabled) return [];
  return [{ Resource: ['*'], Action: ['logs:GetLogEvents', 'logs:FilterLogEvents'] }];
};

/**
 * Execution-role permissions for a traced function. Mirrors the AWS managed policy
 * `CloudWatchLambdaApplicationSignalsExecutionRolePolicy` plus the span-write actions used by the
 * X-Ray OTLP endpoint; none of these support resource-level scoping.
 */
export const getAwsPartition = (region: string) =>
  region.startsWith('cn-') ? 'aws-cn' : region.startsWith('us-gov-') ? 'aws-us-gov' : 'aws';

export const getLambdaTracingRoleStatements = ({ region }: { region: string }): StpIamRoleStatement[] => {
  const partition = getAwsPartition(region);
  return [
    {
      Resource: ['*'],
      Action: [
        'xray:PutTraceSegments',
        'xray:PutTelemetryRecords',
        'xray:PutSpans',
        'xray:PutSpansForIndexing',
        'xray:GetSamplingRules',
        'xray:GetSamplingTargets'
      ]
    },
    {
      Resource: [`arn:${partition}:logs:*:*:log-group:/aws/application-signals/data:*`],
      Action: ['logs:CreateLogGroup', 'logs:CreateLogStream', 'logs:PutLogEvents']
    }
  ];
};

export const getStacktapeServiceLambdaTracingStatements = ({
  tracingEnabled,
  region
}: {
  tracingEnabled: boolean;
  region: string;
}): StpIamRoleStatement[] => {
  if (!tracingEnabled) return [];
  const partition = getAwsPartition(region);
  const applicationSignalsServiceRoleArn = `arn:${partition}:iam::*:role/aws-service-role/application-signals.cloudwatch.amazonaws.com/AWSServiceRoleForCloudWatchApplicationSignals`;
  // This is AWS's documented minimum for enabling Transaction Search (the Transaction Search
  // getting-started prerequisites), which the custom resource performs. Enabling the destination
  // internally starts Application Signals span discovery UNDER THE CALLER'S IDENTITY (aws:CalledVia)
  // — hence the application-signals, cloudtrail service-linked-channel, service-linked-role and
  // span log-group creation grants, even though the resolver never calls those APIs directly. The
  // account-wide statements cover APIs without resource-level scoping.
  return [
    {
      Resource: ['*'],
      Action: [
        'xray:GetTraceSegmentDestination',
        'xray:UpdateTraceSegmentDestination',
        'xray:GetIndexingRules',
        'xray:UpdateIndexingRule',
        'application-signals:StartDiscovery',
        'logs:PutResourcePolicy',
        'logs:DescribeResourcePolicies',
        'logs:DescribeLogGroups'
      ]
    },
    {
      Resource: [applicationSignalsServiceRoleArn],
      Action: ['iam:CreateServiceLinkedRole'],
      Condition: { StringLike: { 'iam:AWSServiceName': 'application-signals.cloudwatch.amazonaws.com' } }
    },
    {
      Resource: [applicationSignalsServiceRoleArn],
      Action: ['iam:GetRole']
    },
    {
      Resource: [`arn:${partition}:cloudtrail:*:*:channel/aws-service-channel/application-signals/*`],
      Action: ['cloudtrail:CreateServiceLinkedChannel', 'cloudtrail:GetChannel']
    },
    {
      Resource: [
        `arn:${partition}:logs:${region}:*:log-group:aws/spans`,
        `arn:${partition}:logs:${region}:*:log-group:aws/spans:*`,
        `arn:${partition}:logs:${region}:*:log-group:/aws/application-signals/data`,
        `arn:${partition}:logs:${region}:*:log-group:/aws/application-signals/data:*`
      ],
      Action: ['logs:CreateLogGroup', 'logs:CreateLogStream', 'logs:PutRetentionPolicy']
    }
  ];
};

export const getStacktapeServiceLambdaUptimeMonitoringStatements = ({
  uptimeMonitoringEnabled,
  accountId,
  deploymentBucketName,
  region
}: {
  uptimeMonitoringEnabled: boolean;
  accountId: string;
  deploymentBucketName: string;
  region: string;
}): StpIamRoleStatement[] => {
  if (!uptimeMonitoringEnabled) return [];
  const partition = getAwsPartition(region);
  return [
    {
      Resource: [`arn:${partition}:s3:::stp-uptime-prober-*`, `arn:${partition}:s3:::stp-uptime-prober-*/*`],
      Action: ['s3:CreateBucket', 's3:GetObject', 's3:PutObject', 's3:ListBucket']
    },
    {
      Resource: [`arn:${partition}:s3:::${deploymentBucketName}/*`],
      Action: ['s3:GetObject']
    },
    {
      Resource: [
        `arn:${partition}:lambda:*:${accountId}:function:${helperLambdaAwsResourceNames.uptimeProberFunction()}`
      ],
      Action: [
        'lambda:CreateFunction',
        'lambda:GetFunction',
        'lambda:GetFunctionConfiguration',
        'lambda:GetPolicy',
        'lambda:UpdateFunctionCode',
        'lambda:UpdateFunctionConfiguration',
        'lambda:DeleteFunction',
        'lambda:AddPermission',
        'lambda:RemovePermission',
        'lambda:TagResource'
      ]
    },
    {
      Resource: [`arn:${partition}:iam::${accountId}:role/${helperLambdaAwsResourceNames.uptimeProberRole()}`],
      Action: ['iam:GetRole', 'iam:CreateRole', 'iam:PutRolePolicy', 'iam:PassRole']
    },
    {
      Resource: [
        `arn:${partition}:events:*:${accountId}:rule/${helperLambdaAwsResourceNames.uptimeProberScheduleRule()}`
      ],
      Action: [
        'events:PutRule',
        'events:PutTargets',
        'events:DeleteRule',
        'events:RemoveTargets',
        'events:DescribeRule'
      ]
    },
    {
      Resource: [
        `arn:${partition}:ssm:*:${accountId}:parameter${helperLambdaAwsResourceNames.uptimeManifestParameterPrefix()}*`
      ],
      Action: ['ssm:PutParameter', 'ssm:DeleteParameter', 'ssm:GetParametersByPath', 'ssm:GetParameter']
    }
  ];
};

export const getLambdaHandler = ({
  name,
  packaging,
  workingDir,
  runtime
}: {
  packaging: LambdaPackaging;
  name: string;
  workingDir: string;
  /** The configured runtime: a custom artifact's `::` handler is valid only for Java and .NET. */
  runtime?: string;
}) => {
  if (packaging.type === 'js-bundle' || packaging.type === 'buildpack') {
    const { entryfilePath, handlerFunction } = packaging.properties;
    const extension = getFileExtension(entryfilePath);
    if (packaging.type === 'buildpack' && extension === 'java') {
      return getJavaLambdaHandler({ cwd: workingDir, entryfilePath, handlerFunction });
    }
    if (packaging.type === 'buildpack' && extension === 'cs') {
      return getDotnetLambdaHandler({
        cwd: workingDir,
        entryfilePath,
        projectFile: packaging.properties.dotnet?.projectFile,
        handlerFunction
      });
    }
    const handlerToUse =
      handlerFunction ??
      (extension === 'go' || extension === 'rs'
        ? ''
        : extension === 'py' || extension === 'rb' || extension === 'php'
          ? 'handler'
          : 'default');
    let entry = '';
    switch (extension) {
      // Python and Ruby resolve the handler from the ZIP root, which packaging chooses.
      case 'py':
        entry = getPythonLambdaHandlerModule({
          cwd: workingDir,
          entryfilePath,
          packageManagerFile:
            packaging.type === 'buildpack' ? packaging.properties.python?.packageManagerFile : undefined
        });
        break;
      case 'rb':
        entry = getRubyLambdaHandlerFile({ cwd: workingDir, entryfilePath });
        break;
      case 'go':
      case 'rs':
        entry = getFileNameWithoutExtension(entryfilePath);
        break;
      default:
        entry = 'index';
    }
    return [entry, handlerToUse].filter(Boolean).join('.');
  }
  if (packaging.type === 'custom-artifact') {
    if (!packaging.properties.handler) {
      throw configErrors.customArtifactHandlerRequired({ functionName: name });
    }
    return getCustomArtifactLambdaHandler({ handler: packaging.properties.handler, functionName: name, runtime });
  }
  throw new Error(`Lambda function \`${name}\` has a packaging type that has no handler.`);
};

/**
 * The Lambda `Handler` of a custom artifact. `{{filePath}}:{{functionName}}` becomes the file's path inside the artifact
 * without its extension, then the function: `handlers/process.js:main` is `handlers/process.main`. Java and .NET
 * handlers (`com.example.Handler::handleRequest`, `Assembly::Namespace.Class::Method`) are already in Lambda's format and
 * are used as written; other runtimes have no `::` handler.
 */
const getCustomArtifactLambdaHandler = ({
  handler,
  functionName,
  runtime
}: {
  handler: string;
  functionName: string;
  runtime?: string;
}) => {
  if (handler.includes('::')) {
    const nativeFormat = Boolean(runtime?.startsWith('java') || runtime?.startsWith('dotnet'));
    if (!nativeFormat || handler.split('::').some((part) => !part.trim())) {
      throw configErrors.lambdaHandlerFormatInvalid({ functionName });
    }
    return handler;
  }
  const [filePath, handlerFunction, ...rest] = handler.split(':');
  if (!filePath || !handlerFunction || rest.length) {
    throw configErrors.lambdaHandlerFormatInvalid({ functionName });
  }
  const pathInArtifact = filePath.replaceAll('\\', '/').replace(/^(\.\/)+/, '');
  const extension = posix.extname(pathInArtifact);
  return `${extension ? pathInArtifact.slice(0, -extension.length) : pathInArtifact}.${handlerFunction}`;
};

// Max runtime version for edge functions - Node.js 24 has ESM-related issues with CommonJS exports
const EDGE_FUNCTION_MAX_NODEJS_RUNTIME = 'nodejs22.x';

const capEdgeFunctionRuntime = (runtime: LambdaRuntime): LambdaRuntime => {
  if (!runtime?.startsWith('nodejs')) return runtime;
  const version = Number.parseInt(runtime.replace('nodejs', '').replace('.x', ''), 10);
  if (version > 22) return EDGE_FUNCTION_MAX_NODEJS_RUNTIME;
  return runtime;
};

export const getLambdaRuntime = ({
  name,
  packaging,
  runtime,
  isEdgeFunction
}: {
  packaging: LambdaPackaging | HelperLambdaPackaging;
  name: string;
  runtime: LambdaRuntime | undefined;
  isEdgeFunction?: boolean;
}): LambdaRuntime => {
  if (runtime) {
    return isEdgeFunction ? capEdgeFunctionRuntime(runtime) : runtime;
  }
  if (packaging.type === 'custom-artifact' && !runtime) {
    throw configErrors.customArtifactRuntimeRequired({ functionName: name });
  }
  if (packaging.type === 'js-bundle' || packaging.type === 'buildpack') {
    const defaultRuntime = getDefaultRuntimeForExtension(getFileExtension(packaging.properties.entryfilePath));
    return isEdgeFunction ? capEdgeFunctionRuntime(defaultRuntime) : defaultRuntime;
  }
  throw new Error(`Function ${name} has no runtime.`);
};

export const resolveReferenceToLambdaFunction = ({
  activeConfig,
  referencedFrom,
  referencedFromType,
  stpResourceReference
}: {
  activeConfig: ResourceLookup;
  referencedFrom: string;
  referencedFromType?: StpWorkloadType | 'alarm';
  stpResourceReference: string;
}) => {
  return getPropsOfResourceReferencedInConfig({
    activeConfig,
    stpResourceReference,
    stpResourceType: 'function',
    referencedFrom,
    referencedFromType
  });
};

export const validateLambdaConfig = ({ definition }: { definition: StpLambdaFunction }) => {
  if (definition.volumeMounts && !definition.joinDefaultVpc) {
    throw configErrors.lambdaEfsRequiresVpc({ lambdaStpResourceName: definition.name });
  }
};
