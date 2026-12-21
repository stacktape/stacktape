import { requirePresent } from './require-present';
import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { deployedStackOverviewManager } from '@domain-services/deployed-stack-overview-manager';
import { injectedParameterEnvVarName } from '@stacktape/naming/injected-parameter-names';
import { isIntrinsic } from '@stacktape/cloudformation/intrinsics';
import type { DevNetworkPlacement } from '@domain-services/dev-network/placement';
import { configManager } from '@domain-services/config-manager';
import { getDevPublicEndpointParamIntrinsic, getPublicAddressParamNames } from '@domain-services/tunnel/dev-endpoints';

export const getResolvedConnectToEnvironmentVariables = ({
  connectTo,
  localResolve
}: {
  connectTo: string[] | undefined;
  localResolve: boolean | undefined;
}) => {
  return (connectTo || [])
    .map((stpResourceReference) => {
      // A local web service or frontend with a public endpoint in the dev stack: its public address. The dev stack may
      // hold the resource's role, but never its own address.
      if (!localResolve && configManager.isDevPublicEndpoint(stpResourceReference)) {
        return getDevPublicEndpointEnvironmentVariables(stpResourceReference);
      }
      const resourceInfo = (
        localResolve ? deployedStackOverviewManager : calculatedStackOverviewManager
      ).getStpResource({ nameChain: stpResourceReference });
      if (resourceInfo) {
        return Object.entries(resourceInfo.referencableParams).map(([paramName, presentParam]) => {
          const varName = injectedParameterEnvVarName(stpResourceReference, paramName);
          const param = requirePresent(presentParam, `parameter ${paramName} of ${stpResourceReference}`);
          return {
            Name: varName,
            Value: (isIntrinsic(param.value) ? param.value : `${param.value}`) as string
          };
        });
      }
      return [];
    })
    .flat()
    .filter(Boolean);
};

/** The variables `connectTo` injects for a local resource with a public endpoint (`stacktape dev --public`). */
const getDevPublicEndpointEnvironmentVariables = (resourceName: string) => {
  const resourceType = (configManager.findResourceInConfig({ nameChain: resourceName }).resource as { type?: string })
    ?.type;
  if (!resourceType) return [];
  // Every name `getPublicAddressParamNames` lists has a value.
  return getPublicAddressParamNames(resourceType).flatMap((param) => {
    const value = getDevPublicEndpointParamIntrinsic({
      resourceName,
      resourceType,
      param,
      transport: configManager.getDevPublicEndpointTransport(resourceName)
    });
    return value ? [{ Name: injectedParameterEnvVarName(resourceName, param), Value: value }] : [];
  });
};

export const mergeConnectToEnvironmentVariables = <
  TExplicit extends { Name?: unknown },
  TConnected extends { Name?: unknown }
>(
  explicitVariables: TExplicit[],
  connectToVariables: TConnected[]
): (TExplicit | TConnected)[] => {
  const explicitNames = new Set(explicitVariables.map(({ Name }) => Name));
  return [...explicitVariables, ...connectToVariables.filter(({ Name }) => !explicitNames.has(Name))];
};

/**
 * The variables `connectTo` would inject for each local database a dev function or batch job reaches through the dev
 * box, with the relay address, plus what the database's clients need besides them (the DynamoDB endpoint).
 */
export const getDevNetworkEnvironmentVariables = ({
  placement,
  resourceNames
}: {
  placement: DevNetworkPlacement;
  /** The relayed local resources of the workload: its entry in `placement.functions` or `placement.batchJobs`. */
  resourceNames: string[] | undefined;
}) =>
  (resourceNames || []).flatMap((resourceName) => {
    const resource = placement.localResources[resourceName];
    if (!resource) return [];
    return [
      ...Object.entries(resource.params).map(([paramName, value]) => ({
        Name: injectedParameterEnvVarName(resourceName, paramName),
        Value: value
      })),
      ...Object.entries(resource.environment).map(([Name, Value]) => ({ Name, Value }))
    ];
  });
