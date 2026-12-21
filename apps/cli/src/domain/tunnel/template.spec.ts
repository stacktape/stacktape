import { describe, expect, test } from 'bun:test';
import { valueAt } from '../../../tests/value-at';
import { buildTunnelEndpointResources, buildTunnelStackTemplate, TUNNEL_CONTRACT_VERSION } from './template';

describe('the tunnel endpoint template', () => {
  const template = buildTunnelStackTemplate({ tunnelName: 'game' });
  const resources = template.Resources;

  // A replaced function or URL resource gets a new address, which the tunnel promises never to change. These logical
  // ids and the function name are part of that promise.
  test('logical ids and physical names stay what existing endpoints have', () => {
    expect(Object.keys(resources).sort()).toEqual(
      [
        'TunnelFunction',
        'TunnelInvokePermission',
        'TunnelLogGroup',
        'TunnelQueue',
        'TunnelRole',
        'TunnelTable',
        'TunnelUrl',
        'TunnelUrlPermission'
      ].sort()
    );
    expect(resources).toHaveProperty('TunnelFunction.Properties.FunctionName', 'stacktape-tunnel-game');
    expect(resources).toHaveProperty('TunnelQueue.Properties.QueueName', 'stacktape-tunnel-game');
    expect(resources.TunnelUrl.Properties).toEqual({
      TargetFunctionArn: { 'Fn::GetAtt': ['TunnelFunction', 'Arn'] },
      AuthType: 'NONE',
      InvokeMode: 'RESPONSE_STREAM'
    });
  });

  test('the address is public: both permissions a function URL needs since October 2025', () => {
    expect(resources.TunnelUrlPermission.Properties).toMatchObject({
      Action: 'lambda:InvokeFunctionUrl',
      Principal: '*',
      FunctionUrlAuthType: 'NONE'
    });
    expect(resources.TunnelInvokePermission.Properties).toMatchObject({
      Action: 'lambda:InvokeFunction',
      Principal: '*',
      InvokedViaFunctionUrl: true
    });
  });

  test('the function does not wait for the queue, which CloudFormation creates in about a minute', () => {
    const dependsOnQueue = (value: unknown) => JSON.stringify(value).includes('"TunnelQueue"');
    expect(dependsOnQueue(resources.TunnelFunction)).toBe(false);
    expect(dependsOnQueue(resources.TunnelRole)).toBe(false);
    expect(valueAt(resources, 'TunnelFunction.Properties.Environment.Variables.TUNNEL_QUEUE_URL')).toEqual({
      'Fn::Sub': 'https://sqs.${AWS::Region}.${AWS::URLSuffix}/${AWS::AccountId}/stacktape-tunnel-game'
    });
  });

  test('unclaimed requests expire within a minute; the function reaches only its queue and table', () => {
    expect(resources).toHaveProperty('TunnelQueue.Properties.MessageRetentionPeriod', 60);
    expect(resources).toHaveProperty('TunnelQueue.Properties.VisibilityTimeout', 3);
    expect(resources).toHaveProperty('TunnelTable.Properties.BillingMode', 'PAY_PER_REQUEST');
    expect(valueAt(resources, 'TunnelTable.Properties.TimeToLiveSpecification')).toEqual({
      AttributeName: 'ttl',
      Enabled: true
    });
    const statements = valueAt(resources, 'TunnelRole.Properties.Policies.0.PolicyDocument.Statement');
    expect(Array.isArray(statements) && statements.map((statement) => valueAt(statement, 'Resource'))).toEqual([
      { 'Fn::Sub': 'arn:${AWS::Partition}:sqs:${AWS::Region}:${AWS::AccountId}:stacktape-tunnel-game' },
      { 'Fn::GetAtt': ['TunnelTable', 'Arn'] },
      { 'Fn::GetAtt': ['TunnelLogGroup', 'Arn'] }
    ]);
  });

  test('the outputs identify the endpoint for the CLI and for a newer CLI that updates it', () => {
    expect(template.Outputs).toMatchObject({
      ResourceKind: { Value: 'tunnel' },
      OwnershipKey: { Value: 'game' },
      ContractVersion: { Value: `${TUNNEL_CONTRACT_VERSION}` },
      TunnelUrl: { Value: { 'Fn::GetAtt': ['TunnelUrl', 'FunctionUrl'] } }
    });
  });

  test('the template fits a CreateStack request body, the ingress inline', () => {
    // CloudFormation accepts a template body of up to 51,200 bytes without S3.
    expect(JSON.stringify(template).length).toBeLessThan(51_200);
  });

  test('another template can hold an endpoint under its own prefix', () => {
    const { resources: prefixed, logicalIds } = buildTunnelEndpointResources({
      functionName: 'shop-dev-public',
      logicalIdPrefix: 'DevPublic'
    });
    expect(logicalIds).toEqual({
      function: 'DevPublicFunction',
      url: 'DevPublicUrl',
      queue: 'DevPublicQueue',
      table: 'DevPublicTable'
    });
    expect(Object.keys(prefixed).every((id) => id.startsWith('DevPublic'))).toBe(true);
  });
});
