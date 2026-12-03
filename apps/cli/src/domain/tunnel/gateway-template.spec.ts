import { describe, expect, test } from 'bun:test';
import { GATEWAY_PARAMETER_PART_BYTES, splitGatewayForParameters } from './gateway-install';
import { GATEWAY_OFFLINE_PATH, GATEWAY_PORT } from './gateway-protocol';
import { TUNNEL_GATEWAY_SOURCE } from './gateway-source';
import { buildGatewayStackTemplate, buildRelayTunnelStackTemplate } from './gateway-template';
import { TUNNEL_UNREACHABLE_PAGE } from './protocol';

const networkName = 'stacktape-dev-network';

// The resources as plain JSON, the way CloudFormation receives them.
const json = (value: unknown) => JSON.parse(JSON.stringify(value));

describe('gateway stack', () => {
  const template = json(buildGatewayStackTemplate({ networkName }));
  const resources = template.Resources;

  test("the VPC origin reaches the gateway's port of the box over HTTP inside the VPC", () => {
    expect(resources.VpcOrigin.Properties.VpcOriginEndpointConfig).toEqual({
      Name: `${networkName}-box`,
      Arn: { 'Fn::Sub': 'arn:${AWS::Partition}:ec2:${AWS::Region}:${AWS::AccountId}:instance/${BoxInstanceId}' },
      HTTPPort: GATEWAY_PORT,
      HTTPSPort: 443,
      OriginProtocolPolicy: 'http-only'
    });
  });

  test("only CloudFront's VPC origin security group may connect, and only once it is known", () => {
    const ingress = Object.values(resources).filter(
      (resource) => (resource as { Type: string }).Type === 'AWS::EC2::SecurityGroupIngress'
    );
    expect(ingress).toHaveLength(1);
    expect(resources.OriginIngress).toEqual({
      Type: 'AWS::EC2::SecurityGroupIngress',
      Properties: {
        GroupId: { Ref: 'BoxSecurityGroupId' },
        IpProtocol: 'tcp',
        FromPort: GATEWAY_PORT,
        ToPort: GATEWAY_PORT,
        SourceSecurityGroupId: { Ref: 'OriginSecurityGroupId' },
        Description: 'Stacktape tunnel gateway: CloudFront VPC origin only'
      },
      Condition: 'HasOriginSecurityGroup',
      DependsOn: ['VpcOrigin']
    });
    expect(template.Parameters.OriginSecurityGroupId.Default).toBe('');
    expect(JSON.stringify(template)).not.toContain('0.0.0.0/0');
  });

  test('the gateway is in as many standard parameters as it needs, which cost nothing', () => {
    const parts = splitGatewayForParameters(TUNNEL_GATEWAY_SOURCE);
    const parameters = Object.entries(resources).filter(([id]) => id.startsWith('GatewayParameter'));
    expect(parameters).toHaveLength(parts.length);
    parts.forEach((value, index) =>
      expect(resources[`GatewayParameter${index + 1}`].Properties).toMatchObject({
        Name: `/stacktape/dev-network/${networkName}/gateway/${index + 1}`,
        Tier: 'Standard',
        Type: 'String',
        Value: value
      })
    );
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(GATEWAY_PARAMETER_PART_BYTES);
  });

  test('the offline page function answers with the page visitors of a stopped box see', () => {
    const code = resources.OfflineFunction.Properties.Code.ZipFile as string;
    expect(code).toContain(TUNNEL_UNREACHABLE_PAGE.title);
    expect(resources.OfflineUrl.Properties.AuthType).toBe('NONE');
    expect(template.Outputs.OfflinePageDomain.Value).toEqual({
      'Fn::Select': [2, { 'Fn::Split': ['/', { 'Fn::GetAtt': ['OfflineUrl', 'FunctionUrl'] }] }]
    });
  });
});

describe('relay tunnel stack', () => {
  const template = json(buildRelayTunnelStackTemplate({ tunnelName: 'shop', networkName }));
  const config = template.Resources.Distribution.Properties.DistributionConfig;

  test('passes everything to the gateway uncached, every method, and gives up on a stopped box after 2 s', () => {
    expect(config.DefaultCacheBehavior).toEqual({
      TargetOriginId: 'gateway',
      ViewerProtocolPolicy: 'redirect-to-https',
      AllowedMethods: ['GET', 'HEAD', 'OPTIONS', 'PUT', 'POST', 'PATCH', 'DELETE'],
      CachedMethods: ['GET', 'HEAD'],
      CachePolicyId: '4135ea2d-6df8-44a3-9df3-4b5a84be39ad',
      OriginRequestPolicyId: '216adef6-5c7f-47e4-b989-5492eafa07d3',
      Compress: false
    });
    expect(config.Origins[0]).toEqual({
      Id: 'gateway',
      DomainName: { Ref: 'OriginDomain' },
      VpcOriginConfig: { VpcOriginId: { Ref: 'VpcOriginId' }, OriginReadTimeout: 60, OriginKeepaliveTimeout: 60 },
      ConnectionAttempts: 1,
      ConnectionTimeout: 2
    });
  });

  test("answers CloudFront's own timeout with the offline page, status 503, never cached", () => {
    expect(config.CustomErrorResponses).toEqual([
      { ErrorCode: 504, ResponseCode: 503, ResponsePagePath: GATEWAY_OFFLINE_PATH, ErrorCachingMinTTL: 0 }
    ]);
    expect(config.CacheBehaviors[0]).toMatchObject({ PathPattern: GATEWAY_OFFLINE_PATH, TargetOriginId: 'offline' });
  });

  test('has no custom domain and identifies its transport and network', () => {
    expect(config.Aliases).toBeUndefined();
    expect(template.Outputs).toMatchObject({
      ResourceKind: { Value: 'tunnel' },
      OwnershipKey: { Value: 'shop' },
      Transport: { Value: 'relay' },
      NetworkName: { Value: networkName },
      TunnelUrl: { Value: { 'Fn::Sub': 'https://${Distribution.DomainName}' } }
    });
  });
});
