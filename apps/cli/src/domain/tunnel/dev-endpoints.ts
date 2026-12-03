import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { getAtt, join, ref, select, split } from '@stacktape/cloudformation/intrinsics';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import type { TunnelEndpoint } from './client';
import { buildRelayDistribution, RELAY_TUNNEL_CONTRACT_VERSION } from './gateway-template';
import type { RelayOrigin } from './relay-transport';
import { buildTunnelEndpointResources, TUNNEL_CONTRACT_VERSION } from './template';

/**
 * Public endpoints of a dev stack (`stacktape dev --public`): a tunnel endpoint for each local web service or frontend
 * that a session made public. The endpoint stays in the dev stack until the stage is deleted, so its address never
 * changes; a session without `--public` keeps it and nobody serves it (visitors get the offline page).
 *
 * An endpoint has one of the two transports of `stacktape tunnel`, chosen when it is created: `serverless` (a Lambda
 * function URL, SQS and DynamoDB) or, with `--websockets`, `relay` (a CloudFront distribution in front of the gateway on
 * the dev box). The transports have different addresses, so an endpoint keeps its transport until a start explicitly
 * changes it.
 */

export type DevPublicEndpointTransport = 'serverless' | 'relay';

/** What the dev stack's template needs of an endpoint: its transport and, for `relay`, where its distribution leads. */
export type DevPublicEndpointSpec = { transport: 'serverless' } | { transport: 'relay'; origin: RelayOrigin };

/**
 * The resource types that run locally in dev mode and have a public address when deployed, with the `$ResourceParam`
 * parameters that name that address: the URL, and the host alone where the type has one. A multi-container workload
 * is not here: its address belongs to its load balancer or HTTP API, which the dev stack deploys anyway.
 */
const PUBLIC_ADDRESS_PARAMS: Record<string, { url: string; host?: string }> = {
  'web-service': { url: 'url', host: 'domain' },
  'hosting-bucket': { url: 'cdnUrl', host: 'cdnDomain' },
  'nextjs-web': { url: 'url' },
  'astro-web': { url: 'url' },
  'nuxt-web': { url: 'url' },
  'sveltekit-web': { url: 'url' },
  'solidstart-web': { url: 'url' },
  'tanstack-web': { url: 'url' },
  'remix-web': { url: 'url' }
};

export const isPublicEndpointResourceType = (resourceType: string) => resourceType in PUBLIC_ADDRESS_PARAMS;

/** Whether `param` of a resource of `resourceType` means its public address, which a public endpoint provides. */
export const isPublicAddressParam = (resourceType: string, param: string) => {
  const params = PUBLIC_ADDRESS_PARAMS[resourceType];
  return Boolean(params && (params.url === param || params.host === param));
};

/** The parameter names of the public address of `resourceType`, for messages. */
export const getPublicAddressParamNames = (resourceType: string) => {
  const params = PUBLIC_ADDRESS_PARAMS[resourceType];
  return params ? [params.url, ...(params.host ? [params.host] : [])] : [];
};

/**
 * The logical ID prefix of the endpoint of `resourceName`. Resource names are alphanumeric, and `PublicEndpoint` is in
 * no suffix the endpoint adds, so the IDs of two resources never collide (`api` and `apiUrl` included). It must never
 * change: a new logical ID would replace the function URL and with it the address.
 */
export const getDevPublicEndpointLogicalIdPrefix = (resourceName: string) => `${resourceName}PublicEndpoint`;

const OUTPUT_URL = /^(.+)PublicEndpointUrl$/;

/** The logical ID of the CloudFront distribution of a `relay` endpoint. */
const getRelayDistributionLogicalId = (resourceName: string) =>
  `${getDevPublicEndpointLogicalIdPrefix(resourceName)}Distribution`;

export type DevPublicEndpoint =
  | (TunnelEndpoint & { transport: 'serverless'; resourceName: string; functionName: string })
  | { transport: 'relay'; resourceName: string; url: string; distributionId: string; origin: RelayOrigin };

/**
 * The name the gateway on the dev box knows a `relay` endpoint by, for its log and the box's presence records. The
 * distribution's host is what identifies the endpoint.
 */
export const getDevRelayEndpointName = (stackName: string, resourceName: string) =>
  awsResourceNames.devPublicEndpointFunction(stackName, resourceName);

/** A function URL ends with a slash; deployed `url` parameters do not. */
export const withoutTrailingSlash = (url: string) => url.replace(/\/+$/, '');

/**
 * The public endpoints a deployed dev stack has, read from the stack outputs that every start loads anyway. A
 * `serverless` endpoint is complete only with its URL, queue, table and function; a `relay` endpoint with its URL,
 * distribution and origin.
 */
export const readDevPublicEndpoints = (outputs: Record<string, string | undefined>): Map<string, DevPublicEndpoint> => {
  const endpoints = new Map<string, DevPublicEndpoint>();
  for (const [key, value] of Object.entries(outputs)) {
    const resourceName = OUTPUT_URL.exec(key)?.[1];
    if (!resourceName || !value) continue;
    const prefix = getDevPublicEndpointLogicalIdPrefix(resourceName);
    const url = withoutTrailingSlash(value);
    const distributionId = outputs[`${prefix}DistributionId`];
    if (distributionId) {
      const origin = {
        networkName: outputs[`${prefix}NetworkName`],
        vpcOriginId: outputs[`${prefix}VpcOriginId`],
        originDomain: outputs[`${prefix}OriginDomain`],
        offlinePageDomain: outputs[`${prefix}OfflinePageDomain`]
      };
      if (!origin.networkName || !origin.vpcOriginId || !origin.originDomain || !origin.offlinePageDomain) continue;
      endpoints.set(resourceName, {
        transport: 'relay',
        resourceName,
        url,
        distributionId,
        origin: origin as RelayOrigin
      });
      continue;
    }
    const queueUrl = outputs[`${prefix}QueueUrl`];
    const tableName = outputs[`${prefix}TableName`];
    const functionName = outputs[`${prefix}FunctionName`];
    if (!queueUrl || !tableName || !functionName) continue;
    endpoints.set(resourceName, { transport: 'serverless', resourceName, url, queueUrl, tableName, functionName });
  }
  return endpoints;
};

/**
 * The order of endpoint names everywhere: the default sort's, by UTF-16 code unit, as the fingerprint of #611 had it.
 * `localeCompare` orders `apiWeb` after `apiadmin` and would change the fingerprint of an unchanged stage.
 */
const compareEndpointNames = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

const RELAY_DISTRIBUTION_COMMENT = /^Stacktape dev: public URL of (\S+) in (\S+)$/;

/** The comment of a dev stack's relay distribution, which `dev network delete` reads back to name what uses the network. */
export const getDevRelayDistributionComment = ({
  stackName,
  resourceName
}: {
  stackName: string;
  resourceName: string;
}) => `Stacktape dev: public URL of ${resourceName} in ${stackName}`;

/** The dev stack and resource of a relay distribution's comment, or `undefined` for any other distribution. */
export const parseDevRelayDistributionComment = (comment: string) => {
  const match = RELAY_DISTRIBUTION_COMMENT.exec(comment);
  return match ? { resourceName: match[1]!, stackName: match[2]! } : undefined;
};

/** The resources and outputs of the public endpoints, to add to the dev stack's template. */
export const buildDevPublicEndpoints = ({
  stackName,
  endpoints
}: {
  stackName: string;
  endpoints: ReadonlyMap<string, DevPublicEndpointSpec>;
}): {
  resources: CloudFormationTemplate['Resources'];
  outputs: NonNullable<CloudFormationTemplate['Outputs']>;
} => {
  const resources: CloudFormationTemplate['Resources'] = {};
  const outputs: NonNullable<CloudFormationTemplate['Outputs']> = {};
  for (const [resourceName, spec] of [...endpoints].sort(([left], [right]) => compareEndpointNames(left, right))) {
    const prefix = getDevPublicEndpointLogicalIdPrefix(resourceName);
    if (spec.transport === 'relay') {
      const distributionId = getRelayDistributionLogicalId(resourceName);
      const { origin } = spec;
      resources[distributionId] = buildRelayDistribution({
        comment: getDevRelayDistributionComment({ stackName, resourceName }),
        tags: [{ Key: 'stacktape:dev-network', Value: origin.networkName }],
        vpcOriginId: origin.vpcOriginId,
        originDomain: origin.originDomain,
        offlinePageDomain: origin.offlinePageDomain
      });
      Object.assign(outputs, {
        [`${prefix}Url`]: { Value: join('', ['https://', getAtt(distributionId, 'DomainName')]) },
        [`${prefix}DistributionId`]: { Value: ref(distributionId) },
        [`${prefix}NetworkName`]: { Value: origin.networkName },
        [`${prefix}VpcOriginId`]: { Value: origin.vpcOriginId },
        [`${prefix}OriginDomain`]: { Value: origin.originDomain },
        [`${prefix}OfflinePageDomain`]: { Value: origin.offlinePageDomain }
      });
      continue;
    }
    const endpoint = buildTunnelEndpointResources({
      functionName: awsResourceNames.devPublicEndpointFunction(stackName, resourceName),
      logicalIdPrefix: prefix
    });
    Object.assign(resources, endpoint.resources);
    Object.assign(outputs, endpoint.outputs);
  }
  return { resources, outputs };
};

/**
 * The value of `param` of a public resource inside the dev stack's template: the endpoint's address (its function URL
 * without the trailing slash, or its distribution's address), or its host. `undefined` when the parameter is not the public address.
 */
export const getDevPublicEndpointParamIntrinsic = ({
  resourceName,
  resourceType,
  param,
  transport
}: {
  resourceName: string;
  resourceType: string;
  param: string;
  transport: DevPublicEndpointTransport;
}) => {
  const params = PUBLIC_ADDRESS_PARAMS[resourceType];
  if (!params) return undefined;
  const host =
    transport === 'relay'
      ? getAtt(getRelayDistributionLogicalId(resourceName), 'DomainName')
      : select(2, split('/', getAtt(`${getDevPublicEndpointLogicalIdPrefix(resourceName)}Url`, 'FunctionUrl')));
  if (param === params.url) return join('', ['https://', host]);
  if (param === params.host) return host;
  return undefined;
};

/** Every public address parameter of a public resource with its value, for injection into local workloads. */
export const getPublicAddressParamValues = ({ resourceType, url }: { resourceType: string; url: string }) => {
  const params = PUBLIC_ADDRESS_PARAMS[resourceType];
  if (!params) return {};
  return { [params.url]: url, ...(params.host ? { [params.host]: new URL(url).host } : {}) };
};

/**
 * What the dev stack's fingerprint records of its public endpoints: nothing without any, so a dev stack without
 * endpoints keeps the fingerprint it had before endpoints existed, and a stack with only `serverless` endpoints the one
 * it had before `relay` endpoints existed. A newer endpoint contract updates the stack once, and so does a `relay`
 * endpoint whose dev box or VPC origin changed.
 */
export const getDevPublicEndpointsFingerprintInput = (endpoints: ReadonlyMap<string, DevPublicEndpointSpec>) => {
  const sorted = [...endpoints].sort(([left], [right]) => compareEndpointNames(left, right));
  if (!sorted.length) return undefined;
  const relay = sorted.flatMap(([name, spec]) => (spec.transport === 'relay' ? [{ name, ...spec.origin }] : []));
  return {
    contractVersion: TUNNEL_CONTRACT_VERSION,
    names: sorted.filter(([, spec]) => spec.transport === 'serverless').map(([name]) => name),
    ...(relay.length ? { relay: { contractVersion: RELAY_TUNNEL_CONTRACT_VERSION, endpoints: relay } } : {})
  };
};
