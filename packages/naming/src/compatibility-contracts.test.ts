import { describe, expect, test } from 'bun:test';
import { getStpNameForAlarm } from './alarm-names';
import { cfLogicalNames } from './cloudformation-logical-names';
import {
  HASHED_DEFAULT_DOMAINS_VERSION,
  REGISTERED_DEFAULT_DOMAINS_VERSION,
  getDefaultDomainRootSuffix,
  getDefaultDomainSuffixForStack,
  getPrefixForUserAppResourceDefaultDomainName,
  getUserPoolDomainPrefix,
  isDefaultDomainSuffixForStack
} from './domain-names';
import { helperLambdaAwsResourceNames } from './helper-lambda-resource-names';
import { stackMetadataNames } from './stack-metadata-names';
import { getStpNameForResource } from './stacktape-resource-names';
import { injectedParameterEnvVarName } from './injected-parameter-names';
import {
  getJobName,
  getLocalInvokeContainerName,
  getSimpleServiceDefaultContainerName,
  portMappingsPortName
} from './workload-names';

describe('migrated naming compatibility contracts', () => {
  test('preserves representative CloudFormation logical IDs', () => {
    expect({
      bucket: cfLogicalNames.bucket('uploads'),
      lambda: cfLogicalNames.lambda('api'),
      publicUrlPermission: cfLogicalNames.lambdaPublicUrlPermission('api'),
      publicUrlInvokePermission: cfLogicalNames.lambdaPublicUrlInvokePermission('api'),
      ecsService: cfLogicalNames.ecsService('web', false),
      blueGreenService: cfLogicalNames.ecsService('web', true),
      fargateCapacityProviders: cfLogicalNames.ecsFargateCapacityProviderAssociation('web'),
      ec2CapacityProvidersOfWebFargate: cfLogicalNames.ecsEc2CapacityProviderAssociation('webFargate'),
      route: cfLogicalNames.httpApiRoute({ method: 'GET', path: '/users/{id}', stpResourceName: 'api' }),
      websocketApi: cfLogicalNames.websocketApi('realtime'),
      websocketRoute: cfLogicalNames.websocketApiRoute({ routeKey: '$connect', stpResourceName: 'realtime' }),
      websocketRouteResponse: cfLogicalNames.websocketApiRouteResponse({
        routeKey: 'sendMessage',
        stpResourceName: 'realtime'
      }),
      dsqlCluster: cfLogicalNames.dsqlCluster('primary'),
      longDnsRecord: cfLogicalNames.dnsRecord(
        'this-is-an-extremely-long-subdomain-name-that-needs-to-be-shortened.for-a-very-long-example-domain-name.example.com'
      ),
      privateRegistryResource: cfLogicalNames.atlasMongoProject()
    }).toEqual({
      bucket: 'UploadsBucket',
      lambda: 'ApiFunction',
      publicUrlPermission: 'ApiPublicUrlPermission',
      publicUrlInvokePermission: 'ApiPublicUrlInvokePermission',
      ecsService: 'WebService',
      blueGreenService: 'WebBlueGreenService',
      fargateCapacityProviders: 'WebClusterCapacityProviderAssociationsFargate',
      ec2CapacityProvidersOfWebFargate: 'WebFargateClusterCapacityProviderAssociations',
      route: 'StpApiGetUsersIdRoute',
      websocketApi: 'RealtimeWebsocketApi',
      dsqlCluster: 'PrimaryDsqlCluster',
      websocketRoute: 'StpRealtimeWebsocketConnectRoute',
      websocketRouteResponse: 'StpRealtimeWebsocketSendMessageRouteResponse',
      longDnsRecord: 'StpThisIsAnExtrLongSubdNameThatNeedToBeShorForAVeryLongExamDomaNameExamComRecordSet',
      privateRegistryResource: 'StpAtlasMongoProject'
    });
  });

  test('preserves stack metadata keys', () => {
    expect(
      Object.fromEntries(Object.entries(stackMetadataNames).map(([name, getValue]) => [name, getValue()]))
    ).toEqual({
      imageCount: 'imageCount',
      functionCount: 'functionCount',
      isDevStack: 'isDevStack',
      devStackConfigFingerprint: 'devStackConfigFingerprint',
      deploymentBucket: 'deploymentBucket',
      atlasMongoPrivateTypesMajorVersionUsed: 'mongoDbModuleMajorVersion',
      upstashRedisPrivateTypesMajorVersionUsed: 'upstashRedisModuleMajorVersion',
      budgetName: 'budgetName',
      cloudformationRoleArn: 'cloudformationRoleArn',
      stackConsole: 'stackConsole',
      name: 'name',
      createdTime: 'createdTime',
      lastUpdatedTime: 'lastUpdatedTime',
      monthToDateSpend: 'monthToDateSpend',
      monthForecastedSpend: 'monthForecastedSpend',
      natPublicIps: 'natPublicIps',
      networkPlacement: 'networkPlacement',
      devAgentRoleExternalId: 'devAgentRoleExternalId',
      debugAgentRoleExternalId: 'debugAgentRoleExternalId',
      rollbackSafety: 'rollbackSafety',
      retainedSharedResources: 'retainedSharedResources',
      emailSenderBindingsFingerprint: 'emailSenderBindingsFingerprint',
      stageSettingsRevision: 'stageSettingsRevision'
    });
  });

  test('preserves domain, workload and Stacktape resource identifiers', () => {
    expect(
      getPrefixForUserAppResourceDefaultDomainName({
        stpResourceName: 'Dashboard',
        stackName: 'my-project-dev',
        cdn: true
      })
    ).toBe('dashboard-cdn-my-project-dev');
    expect(getUserPoolDomainPrefix('My-Project-Dev', 'Customers')).toBe('my-project-dev-customers');
    expect(getJobName({ workloadName: 'Worker', workloadType: 'worker-service', containerName: 'API' })).toBe(
      'worker-api'
    );
    expect(getJobName({ workloadName: 'FunctionName', workloadType: 'function' })).toBe('FunctionName');
    expect(getSimpleServiceDefaultContainerName()).toBe('service-container');
    expect(getLocalInvokeContainerName('worker-api')).toBe('invoke-local-worker-api');
    expect(portMappingsPortName(3000)).toBe('port-3000');
    expect(injectedParameterEnvVarName('database.credentials', 'masterPassword')).toBe(
      'STP_DATABASE_CREDENTIALS_MASTER_PASSWORD'
    );
    expect(
      getStpNameForResource({
        nameChain: ['web', 'listener', 'rule'],
        parentResourceType: 'web-service'
      })
    ).toBe('webListener');
    expect(getStpNameForResource({ nameChain: ['queue', 'dead-letter'] })).toBe('queueDead-letter');
    expect(
      getStpNameForAlarm({
        nameChain: ['api', 'latency'],
        alarmTriggerType: 'error-rate',
        alarmIndexOrGlobalAlarmName: 2
      })
    ).toBe('ErrorRateForApiLatency2');
  });

  test('derives and validates the default domain suffix from stack identity', () => {
    const stack = { accountId: '123456789012', region: 'eu-west-1', stackName: 'my-project-production' };
    // Version 1 is the 32-bit hash existing stacks keep; version 2 is a SHA-256 prefix no chosen stack name can match.
    expect(getDefaultDomainSuffixForStack({ ...stack, version: 1 })).toBe('-de773011.stacktape-app.com');
    expect(getDefaultDomainSuffixForStack({ ...stack, version: 2 })).toBe('-c5dea6d84fd625d0c074.stacktape-app.com');
    expect(HASHED_DEFAULT_DOMAINS_VERSION).toBe(2);
    expect(REGISTERED_DEFAULT_DOMAINS_VERSION).toBe(3);
    for (const version of [1, 2]) {
      const suffix = getDefaultDomainSuffixForStack({ ...stack, version })!;
      expect(getDefaultDomainRootSuffix({ version })).toBe('.stacktape-app.com');
      expect(isDefaultDomainSuffixForStack({ domainName: `api${suffix}`, ...stack, version })).toBe(true);
      expect(isDefaultDomainSuffixForStack({ domainName: `api${suffix}`, ...stack, version: 3 - version })).toBe(false);
    }
    // The fields are separated: moving characters between the region and the stack name changes the suffix.
    const shifted = { ...stack, region: 'eu-west-1m', stackName: 'y-project-production', version: 2 };
    expect(getDefaultDomainSuffixForStack(shifted)).not.toBe(getDefaultDomainSuffixForStack({ ...stack, version: 2 }));
    // A version 3 name the registry did not hand out uses the version 2 suffix.
    expect(getDefaultDomainSuffixForStack({ ...stack, version: 3 })).toBe('-c5dea6d84fd625d0c074.stacktape-app.com');
    expect(getDefaultDomainRootSuffix({ version: 3 })).toBe('.stacktape-app.com');
    expect(getDefaultDomainSuffixForStack({ ...stack, version: 4 })).toBeUndefined();
  });

  test('preserves helper Lambda physical names and truncation', () => {
    expect(helperLambdaAwsResourceNames.originRequestEdgeLambda('my-project', 'us-east-1')).toBe(
      'my-project-stpOReq-us-east-1'
    );
    expect(helperLambdaAwsResourceNames.originResponseEdgeLambda('my-project', 'us-east-1')).toBe(
      'my-project-stpORes-us-east-1'
    );
    expect(helperLambdaAwsResourceNames.originRequestEdgeLambda('a'.repeat(80), 'us-east-1')).toBe(
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-294f10'
    );
    expect(helperLambdaAwsResourceNames.edgeDeploymentBucket('abc123')).toBe('stp-edge-deployment-bucket-abc123');
  });

  test('uses protocol-neutral API Gateway V2 custom-domain logical IDs', () => {
    const domainName = 'realtime.example.com';
    expect(cfLogicalNames.websocketApiDomain(domainName)).toBe(cfLogicalNames.httpApiDomain(domainName));
    expect(cfLogicalNames.websocketApiDomainMapping(domainName)).toBe(cfLogicalNames.httpApiDomainMapping(domainName));
    expect(cfLogicalNames.websocketApiDnsRecord(domainName)).toBe(cfLogicalNames.dnsRecord(domainName));
  });
});
