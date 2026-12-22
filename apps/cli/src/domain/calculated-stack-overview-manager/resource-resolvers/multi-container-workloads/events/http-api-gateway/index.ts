import { requirePresent } from '../../../_utils/require-present';
import { configManager } from '@domain-services/config-manager';
import { cfnResource } from '@stacktape/cloudformation/resource';
import { getAtt, ref } from '@stacktape/cloudformation/intrinsics';
import type { StpHttpApiGateway } from '@domain-services/config-manager/resolved-types/http-api-gateways';
import type { StpContainerWorkload } from '@domain-services/config-manager/resolved-types/multi-container-workloads';
import type { StpWorkloadType } from '@domain-services/config-manager/resolved-types/resources';
import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { resolveReferenceToHttpApiGateway } from '@domain-services/config-manager/utils/http-api-gateways';
import { resolveReferenceToLambdaFunction } from '@domain-services/config-manager/utils/lambdas';
import { templateManager } from '@domain-services/template-manager';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { CliError } from '@utils/errors';
import {
  getHttpApiAuthorizerResource,
  getHttpApiLambdaPermission,
  getHttpApiRoute
} from '../../../_utils/http-api-events';
import type { ContainerWorkloadHttpApiIntegration } from '@stacktape/config/events';

export const resolveHttpApiEvents = (definition: StpContainerWorkload) => {
  let explicitIntegrationPayloadFormat: StpHttpApiGateway['payloadFormat'];
  let targetedPort: number | undefined;
  const referencedHttpApiGateways = new Set<string>();
  definition.containers
    .map(({ events }) => (events || []).filter(({ type }) => type === 'http-api-gateway'))
    .flat()
    .forEach((event: ContainerWorkloadHttpApiIntegration) => {
      const { authorizer, method, path, httpApiGatewayName, payloadFormat } = event.properties;
      referencedHttpApiGateways.add(httpApiGatewayName);
      const httpApiGatewayInfo = resolveReferenceToHttpApiGateway({
        activeConfig: configManager,
        stpResourceReference: httpApiGatewayName,
        referencedFromType: definition.configParentResourceType as StpWorkloadType,
        referencedFrom: definition.name
      });
      const targetContainerPort = event.properties.containerPort;
      // if the payloadFormat was already set explicitly in the event, other events must use the same value
      if (explicitIntegrationPayloadFormat && explicitIntegrationPayloadFormat !== payloadFormat) {
        throw new CliError({
          category: 'CONFIG_VALIDATION',
          code: 'CONFIG_HTTP_API_PAYLOAD_FORMAT_CONFLICT',
          message: `All HTTP API events on ${definition.type} \`${definition.name}\` must use the same \`payloadFormat\`.`,
          hints: 'Set `payloadFormat` consistently on the events or once on the referenced `http-api-gateway`.'
        });
      }
      explicitIntegrationPayloadFormat = payloadFormat;
      // currently only one service registry item is allowed for ecs service
      if (targetedPort && targetedPort !== targetContainerPort) {
        throw new CliError({
          category: 'CONFIG_VALIDATION',
          code: 'CONFIG_HTTP_API_CONTAINER_PORT_CONFLICT',
          message: `All HTTP API events on ${definition.type} \`${definition.name}\` must target the same container port.`,
          hints: [
            'Use one container and port as the HTTP entry point, then route internally to other containers.',
            'Alternatively, use an Application Load Balancer integration.'
          ]
        });
      }
      targetedPort = targetContainerPort;
      // adding route
      calculatedStackOverviewManager.addCfChildResource({
        cfLogicalName: cfLogicalNames.httpApiRoute({
          method,
          path,
          stpResourceName: httpApiGatewayInfo.name
        }),
        nameChain: definition.nameChain,
        resource: getHttpApiRoute({ workloadName: definition.name, eventDetails: event.properties })
      });
      const authorizerName = awsResourceNames.httpApiAuthorizer({
        stackName: calculatedStackOverviewManager.context.stackName,
        workloadName: definition.name,
        path,
        method,
        stpResourceName: httpApiGatewayInfo.name
      });
      if (authorizer && authorizer.type !== 'aws-iam') {
        calculatedStackOverviewManager.addCfChildResource({
          cfLogicalName: cfLogicalNames.httpApiAuthorizer({
            path,
            method,
            stpResourceName: httpApiGatewayInfo.name
          }),
          nameChain: definition.nameChain,
          resource: getHttpApiAuthorizerResource(authorizer, authorizerName, httpApiGatewayInfo.name)
        });
        if (authorizer.type === 'lambda') {
          const authorizerLambdaProps = resolveReferenceToLambdaFunction({
            activeConfig: configManager,
            stpResourceReference: authorizer.properties.functionName,
            referencedFrom: definition.name
          });

          const authorizerLambdaEndpointArn = authorizerLambdaProps.aliasLogicalName
            ? ref(authorizerLambdaProps.aliasLogicalName)
            : getAtt(authorizerLambdaProps.cfLogicalName, 'Arn');
          // `${arns.lambdaFromFullName({
          //   accountId: calculatedStackOverviewManager.context.accountId,
          //   lambdaAwsName: authorizerLambdaProps.resourceName,
          //   region: calculatedStackOverviewManager.context.region
          // })}${authorizerLambdaProps.aliasLogicalName ? `:${awsResourceNames.lambdaStpAlias()}` : ''}`;

          const authorizerLambdaPermissionLogicalName = cfLogicalNames.httpApiLambdaPermission({
            stpResourceNameOfLambda: authorizerLambdaProps.name,
            stpResourceNameOfHttpApiGateway: httpApiGatewayName
          });

          if (!templateManager.getCfResourceFromTemplate(authorizerLambdaPermissionLogicalName)) {
            calculatedStackOverviewManager.addCfChildResource({
              cfLogicalName: authorizerLambdaPermissionLogicalName,
              nameChain: authorizerLambdaProps.nameChain,
              resource: getHttpApiLambdaPermission({
                lambdaEndpointArn: authorizerLambdaEndpointArn,
                stpResourceName: httpApiGatewayName
              })
            });
          }
        }
      }
    });
  // new integration must be created for each gateway
  // there will be at most one integration per gateway for the given workload, because each compute resource can only have one port as targeted port
  Array.from(referencedHttpApiGateways).forEach((stpHttpApiGatewayReference) => {
    // Every referenced gateway comes from an event above, which also set the targeted port.
    const integrationPort = requirePresent(targetedPort, `HTTP API container port of ${definition.name}`);
    const httpApiGatewayInfo = resolveReferenceToHttpApiGateway({
      activeConfig: configManager,
      stpResourceReference: stpHttpApiGatewayReference,
      referencedFromType: definition.type,
      referencedFrom: definition.name
    });
    const httpApiContainerWorkloadIntegrationLogicalName = cfLogicalNames.httpApiContainerWorkloadIntegration({
      stpResourceName: definition.name,
      stpHttpApiGatewayName: httpApiGatewayInfo.name,
      targetContainerPort: integrationPort
    });

    calculatedStackOverviewManager.addCfChildResource({
      cfLogicalName: httpApiContainerWorkloadIntegrationLogicalName,
      nameChain: definition.nameChain,
      resource: getHttpApiContainerWorkloadIntegration({
        workloadName: definition.name,
        workloadType: definition.type,
        payloadFormat:
          explicitIntegrationPayloadFormat || (httpApiGatewayInfo as StpHttpApiGateway).payloadFormat || '1.0',
        stpHttpApiGatewayName: httpApiGatewayInfo.name,
        targetedPort: integrationPort
      })
    });
  });
  // if there is at least one http-api-gateway trigger we must create discovery service
  // there cannot be more than one discovery service per compute resource due to AWS limitations.
  if (Array.from(referencedHttpApiGateways).length) {
    calculatedStackOverviewManager.addCfChildResource({
      cfLogicalName: cfLogicalNames.serviceDiscoveryEcsService(
        definition.name,
        requirePresent(targetedPort, `HTTP API container port of ${definition.name}`)
      ),
      nameChain: definition.nameChain,
      resource: getServiceDiscoveryEcsService()
    });
  }
};

export const getHttpApiContainerWorkloadIntegration = ({
  workloadName,
  workloadType,
  payloadFormat,
  stpHttpApiGatewayName,
  targetedPort
}: {
  workloadName: string;
  workloadType: StpWorkloadType;
  stpHttpApiGatewayName: string;
  targetedPort: number;
  payloadFormat: StpHttpApiGateway['payloadFormat'];
}) => {
  if (payloadFormat !== '1.0') {
    throw new CliError({
      category: 'CONFIG_VALIDATION',
      code: 'CONFIG_HTTP_API_CONTAINER_PAYLOAD_FORMAT_UNSUPPORTED',
      message: `${workloadType} \`${workloadName}\` supports only HTTP API payload format \`1.0\`.`,
      hints: 'Set `payloadFormat: "1.0"` on the event or the referenced `http-api-gateway`.'
    });
  }
  return cfnResource('AWS::ApiGatewayV2::Integration', {
    ApiId: ref(cfLogicalNames.httpApi(stpHttpApiGatewayName)),
    IntegrationType: 'HTTP_PROXY',
    IntegrationUri: getAtt(cfLogicalNames.serviceDiscoveryEcsService(workloadName, Number(targetedPort)), 'Arn'),
    ConnectionId: ref(cfLogicalNames.httpApiVpcLink(stpHttpApiGatewayName)),
    ConnectionType: 'VPC_LINK',
    IntegrationMethod: 'ANY',
    PayloadFormatVersion: payloadFormat
  });
};

const getServiceDiscoveryEcsService = () => {
  return cfnResource('AWS::ServiceDiscovery::Service', {
    // Name: awsResourceNames.serviceDiscoveryEcsService(calculatedStackOverviewManager.context.stackName, workloadName, targetContainerPort),
    DnsConfig: {
      RoutingPolicy: 'MULTIVALUE',
      DnsRecords: [{ TTL: 60, Type: 'SRV' }]
    },
    HealthCheckCustomConfig: {
      FailureThreshold: 1
    },
    NamespaceId: ref(cfLogicalNames.serviceDiscoveryPrivateNamespace())
  });
};
