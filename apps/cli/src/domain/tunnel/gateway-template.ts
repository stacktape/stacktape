import {
  type CloudFormationValue,
  equals,
  getAtt,
  not,
  ref,
  select,
  split,
  sub
} from '@stacktape/cloudformation/intrinsics';
import { cfnResource, type CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import {
  getDevNetworkGatewayOfflineFunctionName,
  getDevNetworkGatewayParameterName
} from '@stacktape/naming/shared-stacks';
import { getGatewayParameterPartNames, splitGatewayForParameters } from './gateway-install';
import { GATEWAY_OFFLINE_PATH, GATEWAY_PORT } from './gateway-protocol';
import { TUNNEL_GATEWAY_SOURCE, TUNNEL_GATEWAY_VERSION } from './gateway-source';
import { TUNNEL_UNREACHABLE_PAGE, tunnelPageHtml } from './protocol';
import { TUNNEL_INGRESS_RUNTIME, TUNNEL_KIND } from './template';

/**
 * The CloudFormation side of the `relay` transport (`stacktape tunnel --websockets`):
 *
 * - one gateway stack per dev network, shared by its `--websockets` tunnels: the CloudFront VPC origin of the dev box,
 *   the rule that lets only CloudFront's VPC origin reach the gateway's port, the gateway's source parameters and the
 *   page visitors see while the box is stopped;
 * - one stack per tunnel: a CloudFront distribution in front of that VPC origin, whose address is the tunnel's.
 *
 * Neither costs anything while nobody uses it. CloudFront charges per request and per GB like the function URL of the
 * `serverless` transport; the dev box is what costs while a tunnel is connected.
 */

/** Increment when the gateway source or the gateway stack's template changes: the stack is updated on the next use. */
export const GATEWAY_STACK_CONTRACT_VERSION = TUNNEL_GATEWAY_VERSION;
export const GATEWAY_STACK_KIND = 'tunnel-gateway';

/** Increment when the template of a `--websockets` tunnel's stack changes. An update keeps the distribution's address. */
export const RELAY_TUNNEL_CONTRACT_VERSION = 1;

/**
 * The security group CloudFront creates in a VPC with its first VPC origin. The gateway's port admits only it, so the
 * gateway is not reachable from the internet, and not from other machines of the VPC either.
 */
export const CLOUDFRONT_ORIGIN_SECURITY_GROUP_NAME = 'CloudFront-VPCOrigins-Service-SG';

// AWS managed CloudFront policies.
const CACHING_DISABLED_POLICY_ID = '4135ea2d-6df8-44a3-9df3-4b5a84be39ad';
const ALL_VIEWER_ORIGIN_REQUEST_POLICY_ID = '216adef6-5c7f-47e4-b989-5492eafa07d3';

/** The offline page's function: it answers every request with the page, which CloudFront sends with status 503. */
const offlineFunctionSource = `exports.handler = async () => ({
  statusCode: 200,
  headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  body: ${JSON.stringify(tunnelPageHtml(TUNNEL_UNREACHABLE_PAGE))}
});`;

/**
 * The gateway stack of the network `networkName`. `OriginSecurityGroupId` is empty when the stack is created: CloudFront
 * creates its security group only with the VPC origin, so the stack is updated with it right after (see
 * `ensureTunnelGateway`).
 */
export const buildGatewayStackTemplate = ({ networkName }: { networkName: string }): CloudFormationTemplate => {
  const tags = [
    { Key: 'stacktape:dev-network', Value: networkName },
    { Key: 'Name', Value: `${networkName}-gateway` }
  ];
  const functionName = getDevNetworkGatewayOfflineFunctionName(networkName);
  const gatewayParts = splitGatewayForParameters(TUNNEL_GATEWAY_SOURCE);
  return {
    AWSTemplateFormatVersion: '2010-09-09',
    Description: `Stacktape tunnel gateway of the dev network ${networkName}: the CloudFront origin of \`stacktape tunnel --websockets\`.`,
    Parameters: {
      BoxInstanceId: { Type: 'String', Description: 'The dev box.' },
      BoxSecurityGroupId: { Type: 'String', Description: "The dev box's security group." },
      OriginSecurityGroupId: {
        Type: 'String',
        Default: '',
        Description: `The security group of CloudFront's VPC origins in the network (${CLOUDFRONT_ORIGIN_SECURITY_GROUP_NAME}).`
      }
    },
    Conditions: { HasOriginSecurityGroup: not(equals(ref('OriginSecurityGroupId'), '')) },
    Resources: {
      VpcOrigin: cfnResource('AWS::CloudFront::VpcOrigin', {
        VpcOriginEndpointConfig: {
          Name: `${networkName}-box`,
          Arn: sub('arn:${AWS::Partition}:ec2:${AWS::Region}:${AWS::AccountId}:instance/${BoxInstanceId}'),
          HTTPPort: GATEWAY_PORT,
          HTTPSPort: 443,
          OriginProtocolPolicy: 'http-only'
        },
        Tags: tags
      }),
      // After the VPC origin, so a deletion removes the rule before CloudFront removes its security group.
      OriginIngress: {
        ...cfnResource('AWS::EC2::SecurityGroupIngress', {
          GroupId: ref('BoxSecurityGroupId'),
          IpProtocol: 'tcp',
          FromPort: GATEWAY_PORT,
          ToPort: GATEWAY_PORT,
          SourceSecurityGroupId: ref('OriginSecurityGroupId'),
          Description: 'Stacktape tunnel gateway: CloudFront VPC origin only'
        }),
        Condition: 'HasOriginSecurityGroup',
        DependsOn: ['VpcOrigin']
      },
      // Standard parameters, which cost nothing; an advanced parameter would cost $0.05 a month. The box role's
      // AmazonSSMManagedInstanceCore policy allows reading them.
      ...Object.fromEntries(
        gatewayParts.map((value, index) => [
          `GatewayParameter${index + 1}`,
          cfnResource('AWS::SSM::Parameter', {
            Name: getGatewayParameterPartNames(getDevNetworkGatewayParameterName(networkName), gatewayParts.length)[
              index
            ],
            Description: `Part ${index + 1} of the tunnel gateway of the Stacktape dev box, gzip and base64. The box installs it when it starts.`,
            Type: 'String',
            Tier: 'Standard',
            Value: value,
            Tags: { 'stacktape:dev-network': networkName }
          })
        ])
      ),
      OfflineLogGroup: cfnResource('AWS::Logs::LogGroup', {
        LogGroupName: `/aws/lambda/${functionName}`,
        RetentionInDays: 7
      }),
      OfflineRole: cfnResource('AWS::IAM::Role', {
        AssumeRolePolicyDocument: {
          Version: '2012-10-17',
          Statement: [{ Effect: 'Allow', Principal: { Service: 'lambda.amazonaws.com' }, Action: 'sts:AssumeRole' }]
        },
        Policies: [
          {
            PolicyName: 'tunnel-offline-page',
            PolicyDocument: {
              Version: '2012-10-17',
              Statement: [
                {
                  Effect: 'Allow',
                  Action: ['logs:CreateLogStream', 'logs:PutLogEvents'],
                  Resource: getAtt('OfflineLogGroup', 'Arn')
                }
              ]
            }
          }
        ],
        Tags: tags
      }),
      OfflineFunction: {
        ...cfnResource('AWS::Lambda::Function', {
          FunctionName: functionName,
          Description: 'Stacktape tunnel: the page of a `--websockets` tunnel whose dev box does not answer.',
          Runtime: TUNNEL_INGRESS_RUNTIME,
          Architectures: ['arm64'],
          Handler: 'index.handler',
          MemorySize: 128,
          Timeout: 3,
          Role: getAtt('OfflineRole', 'Arn'),
          Code: { ZipFile: offlineFunctionSource },
          LoggingConfig: {
            LogFormat: 'JSON',
            LogGroup: ref('OfflineLogGroup'),
            ApplicationLogLevel: 'ERROR',
            SystemLogLevel: 'WARN'
          },
          Tags: tags
        }),
        DependsOn: ['OfflineLogGroup']
      },
      OfflineUrl: cfnResource('AWS::Lambda::Url', {
        TargetFunctionArn: getAtt('OfflineFunction', 'Arn'),
        AuthType: 'NONE'
      }),
      OfflineUrlPermission: cfnResource('AWS::Lambda::Permission', {
        FunctionName: ref('OfflineFunction'),
        Action: 'lambda:InvokeFunctionUrl',
        Principal: '*',
        FunctionUrlAuthType: 'NONE'
      }),
      OfflineInvokePermission: cfnResource('AWS::Lambda::Permission', {
        FunctionName: ref('OfflineFunction'),
        Action: 'lambda:InvokeFunction',
        Principal: '*',
        InvokedViaFunctionUrl: true
      })
    },
    Outputs: {
      ResourceKind: { Value: GATEWAY_STACK_KIND },
      OwnershipKey: { Value: networkName },
      ContractVersion: { Value: `${GATEWAY_STACK_CONTRACT_VERSION}` },
      VpcOriginId: { Value: getAtt('VpcOrigin', 'Id') },
      // `https://<id>.lambda-url.<region>.on.aws/` without the scheme and the slash.
      OfflinePageDomain: { Value: select(2, split('/', getAtt('OfflineUrl', 'FunctionUrl'))) }
    }
  };
};

/**
 * The CloudFront distribution of a `--websockets` address: its default origin is the gateway on the dev box, through
 * the network's VPC origin. Nothing is cached and every header, cookie and query string is forwarded, the viewer's
 * `Host` included, which the gateway uses to find the address's session. `stacktape tunnel --websockets` gives it a
 * stack of its own; `stacktape dev --public … --websockets` puts it into the dev stack.
 *
 * When the box is stopped, CloudFront gives up connecting after 2 s and answers with the offline page instead of its
 * own 504 page. An app that answers 504 itself, or does not answer within 60 s, gets that page too.
 */
export const buildRelayDistribution = ({
  comment,
  tags,
  vpcOriginId,
  originDomain,
  offlinePageDomain
}: {
  comment: string;
  tags: Array<{ Key: string; Value: string }>;
  /** The VPC origin of the dev network's box. */
  vpcOriginId: CloudFormationValue<string>;
  /** The dev box's private DNS name. */
  originDomain: CloudFormationValue<string>;
  /** The function URL domain of the offline page. */
  offlinePageDomain: CloudFormationValue<string>;
}) =>
  cfnResource('AWS::CloudFront::Distribution', {
    DistributionConfig: {
      Enabled: true,
      Comment: comment,
      HttpVersion: 'http2and3',
      IPV6Enabled: true,
      PriceClass: 'PriceClass_All',
      Origins: [
        {
          Id: 'gateway',
          DomainName: originDomain,
          VpcOriginConfig: { VpcOriginId: vpcOriginId, OriginReadTimeout: 60, OriginKeepaliveTimeout: 60 },
          ConnectionAttempts: 1,
          ConnectionTimeout: 2
        },
        {
          Id: 'offline',
          DomainName: offlinePageDomain,
          CustomOriginConfig: { OriginProtocolPolicy: 'https-only', OriginSSLProtocols: ['TLSv1.2'] }
        }
      ],
      DefaultCacheBehavior: {
        TargetOriginId: 'gateway',
        ViewerProtocolPolicy: 'redirect-to-https',
        AllowedMethods: ['GET', 'HEAD', 'OPTIONS', 'PUT', 'POST', 'PATCH', 'DELETE'],
        CachedMethods: ['GET', 'HEAD'],
        CachePolicyId: CACHING_DISABLED_POLICY_ID,
        OriginRequestPolicyId: ALL_VIEWER_ORIGIN_REQUEST_POLICY_ID,
        Compress: false
      },
      CacheBehaviors: [
        {
          PathPattern: GATEWAY_OFFLINE_PATH,
          TargetOriginId: 'offline',
          ViewerProtocolPolicy: 'redirect-to-https',
          AllowedMethods: ['GET', 'HEAD'],
          CachePolicyId: CACHING_DISABLED_POLICY_ID,
          Compress: true
        }
      ],
      CustomErrorResponses: [
        { ErrorCode: 504, ResponseCode: 503, ResponsePagePath: GATEWAY_OFFLINE_PATH, ErrorCachingMinTTL: 0 }
      ]
    },
    Tags: tags
  });

/** The stack of the `--websockets` tunnel `tunnelName`: its distribution (see `buildRelayDistribution`). */
export const buildRelayTunnelStackTemplate = ({
  tunnelName,
  networkName
}: {
  tunnelName: string;
  networkName: string;
}): CloudFormationTemplate => ({
  AWSTemplateFormatVersion: '2010-09-09',
  Description: `Stacktape tunnel ${tunnelName} (--websockets): a public HTTPS address for a port on a developer's machine.`,
  Parameters: {
    VpcOriginId: { Type: 'String', Description: "The VPC origin of the dev network's box." },
    OriginDomain: { Type: 'String', Description: "The dev box's private DNS name." },
    OfflinePageDomain: { Type: 'String', Description: 'The function URL domain of the offline page.' }
  },
  Resources: {
    Distribution: buildRelayDistribution({
      comment: `Stacktape tunnel ${tunnelName}`,
      tags: [
        { Key: 'stacktape:tunnel', Value: tunnelName },
        { Key: 'stacktape:dev-network', Value: networkName }
      ],
      vpcOriginId: ref('VpcOriginId'),
      originDomain: ref('OriginDomain'),
      offlinePageDomain: ref('OfflinePageDomain')
    })
  },
  Outputs: {
    ResourceKind: { Value: TUNNEL_KIND },
    OwnershipKey: { Value: tunnelName },
    ContractVersion: { Value: `${RELAY_TUNNEL_CONTRACT_VERSION}` },
    Transport: { Value: 'relay' },
    NetworkName: { Value: networkName },
    DistributionId: { Value: ref('Distribution') },
    TunnelUrl: { Value: sub('https://${Distribution.DomainName}') }
  }
});
