import { getAtt, ref, sub } from '@stacktape/cloudformation/intrinsics';
import { cfnResource, type CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { getTunnelFunctionName } from '@stacktape/naming/shared-stacks';
import { TUNNEL_INGRESS_SOURCE } from './ingress-source';
import { INGRESS_TIMEOUT_SECONDS, MESSAGE_VISIBILITY_SECONDS } from './protocol';

/**
 * Increment when the endpoint's template changes, the ingress source included: an endpoint created by an older CLI is
 * updated in place on its next use. An update never replaces the function or its URL, so the address stays.
 */
// v2 words the offline pages for `stacktape dev --public` sessions too, not only `stacktape tunnel`.
// v3 passes WebSocket handshakes to the client, which answers them and tells its user about `--websockets`.
export const TUNNEL_CONTRACT_VERSION = 3;
export const TUNNEL_KIND = 'tunnel';
/** The repository's default Lambda runtime. Updating it later is an in-place update of the function. */
export const TUNNEL_INGRESS_RUNTIME = 'nodejs24.x';

type Resources = CloudFormationTemplate['Resources'];
type Outputs = NonNullable<CloudFormationTemplate['Outputs']>;

/**
 * The resources of one tunnel endpoint, to put into any template: the standalone stack of `stacktape tunnel` or, later,
 * a dev stack. Logical ids are `<prefix>Function` and so on; they and `functionName` must stay the same for an existing
 * endpoint, because a replaced function or URL resource gets a new public address.
 *
 * - `<prefix>Function`: the ingress (see `TUNNEL_INGRESS_SOURCE`), arm64, 256 MB. It may stream for up to 15 minutes,
 *   for long server-sent-event connections. It logs errors only, so requests leave no log lines to pay for.
 * - `<prefix>Url`: its function URL without authentication, streaming responses: the public address. Public access
 *   needs both permissions since October 2025: invoking the URL, and invoking the function through it.
 * - `<prefix>Queue`: requests for the developer's machine, kept 60 s (the minimum), so a request nobody picked up is
 *   never delivered later. It is named like the function.
 * - `<prefix>Table`: the lease of the session that serves the endpoint and the response items, on demand, with TTL.
 * - `<prefix>Role`: the function may send to this queue and read this table, nothing else.
 */
export const buildTunnelEndpointResources = ({
  functionName,
  logicalIdPrefix = 'Tunnel'
}: {
  functionName: string;
  logicalIdPrefix?: string;
}): { resources: Resources; outputs: Outputs; logicalIds: Record<'function' | 'url' | 'queue' | 'table', string> } => {
  const id = (suffix: string) => `${logicalIdPrefix}${suffix}`;
  const logGroupName = `/aws/lambda/${functionName}`;
  // CloudFormation takes about a minute to create a queue. The role and the function use its name, not a reference,
  // so they are created meanwhile and a new endpoint is ready in about a minute instead of two.
  const queueName = functionName;
  const queueArn = sub(`arn:\${AWS::Partition}:sqs:\${AWS::Region}:\${AWS::AccountId}:${queueName}`);
  const queueUrl = sub(`https://sqs.\${AWS::Region}.\${AWS::URLSuffix}/\${AWS::AccountId}/${queueName}`);
  const resources: Resources = {
    [id('Table')]: cfnResource('AWS::DynamoDB::Table', {
      BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: [{ AttributeName: 'pk', AttributeType: 'S' }],
      KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }],
      TimeToLiveSpecification: { AttributeName: 'ttl', Enabled: true },
      Tags: [{ Key: 'stacktape:tunnel', Value: functionName }]
    }),
    [id('Queue')]: cfnResource('AWS::SQS::Queue', {
      QueueName: queueName,
      MessageRetentionPeriod: 60,
      VisibilityTimeout: MESSAGE_VISIBILITY_SECONDS,
      ReceiveMessageWaitTimeSeconds: 20,
      SqsManagedSseEnabled: true,
      Tags: [{ Key: 'stacktape:tunnel', Value: functionName }]
    }),
    // Lambda would create this group on first use and leave it behind after a delete; with the stack it goes too.
    [id('LogGroup')]: cfnResource('AWS::Logs::LogGroup', { LogGroupName: logGroupName, RetentionInDays: 7 }),
    [id('Role')]: cfnResource('AWS::IAM::Role', {
      AssumeRolePolicyDocument: {
        Version: '2012-10-17',
        Statement: [{ Effect: 'Allow', Principal: { Service: 'lambda.amazonaws.com' }, Action: 'sts:AssumeRole' }]
      },
      Policies: [
        {
          PolicyName: 'tunnel-ingress',
          PolicyDocument: {
            Version: '2012-10-17',
            Statement: [
              { Effect: 'Allow', Action: ['sqs:SendMessage'], Resource: queueArn },
              {
                Effect: 'Allow',
                Action: ['dynamodb:GetItem', 'dynamodb:BatchGetItem'],
                Resource: getAtt(id('Table'), 'Arn')
              },
              {
                Effect: 'Allow',
                Action: ['logs:CreateLogStream', 'logs:PutLogEvents'],
                Resource: getAtt(id('LogGroup'), 'Arn')
              }
            ]
          }
        }
      ],
      Tags: [{ Key: 'stacktape:tunnel', Value: functionName }]
    }),
    [id('Function')]: {
      ...cfnResource('AWS::Lambda::Function', {
        FunctionName: functionName,
        Description: 'Stacktape tunnel: passes requests to the machine that runs `stacktape tunnel`.',
        Runtime: TUNNEL_INGRESS_RUNTIME,
        Architectures: ['arm64'],
        Handler: 'index.handler',
        MemorySize: 256,
        Timeout: INGRESS_TIMEOUT_SECONDS,
        Role: getAtt(id('Role'), 'Arn'),
        Code: { ZipFile: TUNNEL_INGRESS_SOURCE },
        Environment: {
          Variables: { TUNNEL_TABLE: ref(id('Table')), TUNNEL_QUEUE_URL: queueUrl }
        },
        LoggingConfig: {
          LogFormat: 'JSON',
          LogGroup: ref(id('LogGroup')),
          ApplicationLogLevel: 'ERROR',
          SystemLogLevel: 'WARN'
        },
        Tags: [{ Key: 'stacktape:tunnel', Value: functionName }]
      }),
      DependsOn: [id('LogGroup')]
    },
    [id('Url')]: cfnResource('AWS::Lambda::Url', {
      TargetFunctionArn: getAtt(id('Function'), 'Arn'),
      AuthType: 'NONE',
      InvokeMode: 'RESPONSE_STREAM'
    }),
    [id('UrlPermission')]: cfnResource('AWS::Lambda::Permission', {
      FunctionName: ref(id('Function')),
      Action: 'lambda:InvokeFunctionUrl',
      Principal: '*',
      FunctionUrlAuthType: 'NONE'
    }),
    [id('InvokePermission')]: cfnResource('AWS::Lambda::Permission', {
      FunctionName: ref(id('Function')),
      Action: 'lambda:InvokeFunction',
      Principal: '*',
      InvokedViaFunctionUrl: true
    })
  };
  return {
    resources,
    outputs: {
      [id('Url')]: { Value: getAtt(id('Url'), 'FunctionUrl') },
      [id('QueueUrl')]: { Value: ref(id('Queue')) },
      [id('TableName')]: { Value: ref(id('Table')) },
      [id('FunctionName')]: { Value: ref(id('Function')) }
    },
    logicalIds: { function: id('Function'), url: id('Url'), queue: id('Queue'), table: id('Table') }
  };
};

/** The standalone stack of `stacktape tunnel <name>`: one endpoint and the outputs that identify it. */
export const buildTunnelStackTemplate = ({ tunnelName }: { tunnelName: string }): CloudFormationTemplate => {
  const { resources, outputs } = buildTunnelEndpointResources({ functionName: getTunnelFunctionName(tunnelName) });
  return {
    AWSTemplateFormatVersion: '2010-09-09',
    Description: `Stacktape tunnel ${tunnelName}: a public HTTPS address for a port on a developer's machine.`,
    Resources: resources,
    Outputs: {
      ResourceKind: { Value: TUNNEL_KIND },
      OwnershipKey: { Value: tunnelName },
      ContractVersion: { Value: `${TUNNEL_CONTRACT_VERSION}` },
      ...outputs
    }
  };
};
