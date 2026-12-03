import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { getAtt, join, select, split } from '@stacktape/cloudformation/intrinsics';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import type { TunnelEndpoint } from './client';
import { buildTunnelEndpointResources, TUNNEL_CONTRACT_VERSION } from './template';

/**
 * Public endpoints of a dev stack (`stacktape dev --public`): a tunnel endpoint for each local web service or frontend
 * that a session made public. The endpoint stays in the dev stack until the stage is deleted, so its address never
 * changes; a session without `--public` keeps it and nobody serves it (visitors get the offline page).
 */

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

export type DevPublicEndpoint = TunnelEndpoint & { resourceName: string; functionName: string };

/** A function URL ends with a slash; deployed `url` parameters do not. */
export const withoutTrailingSlash = (url: string) => url.replace(/\/+$/, '');

/**
 * The public endpoints a deployed dev stack has, read from the stack outputs that every start loads anyway. An
 * endpoint is complete only with its URL, queue, table and function.
 */
export const readDevPublicEndpoints = (outputs: Record<string, string | undefined>): Map<string, DevPublicEndpoint> => {
  const endpoints = new Map<string, DevPublicEndpoint>();
  for (const [key, value] of Object.entries(outputs)) {
    const resourceName = OUTPUT_URL.exec(key)?.[1];
    if (!resourceName || !value) continue;
    const prefix = getDevPublicEndpointLogicalIdPrefix(resourceName);
    const queueUrl = outputs[`${prefix}QueueUrl`];
    const tableName = outputs[`${prefix}TableName`];
    const functionName = outputs[`${prefix}FunctionName`];
    if (!queueUrl || !tableName || !functionName) continue;
    endpoints.set(resourceName, { resourceName, url: withoutTrailingSlash(value), queueUrl, tableName, functionName });
  }
  return endpoints;
};

/** The resources and outputs of the public endpoints of `resourceNames`, to add to the dev stack's template. */
export const buildDevPublicEndpoints = ({
  stackName,
  resourceNames
}: {
  stackName: string;
  resourceNames: Iterable<string>;
}): {
  resources: CloudFormationTemplate['Resources'];
  outputs: NonNullable<CloudFormationTemplate['Outputs']>;
} => {
  const resources: CloudFormationTemplate['Resources'] = {};
  const outputs: NonNullable<CloudFormationTemplate['Outputs']> = {};
  for (const resourceName of [...resourceNames].sort()) {
    const endpoint = buildTunnelEndpointResources({
      functionName: awsResourceNames.devPublicEndpointFunction(stackName, resourceName),
      logicalIdPrefix: getDevPublicEndpointLogicalIdPrefix(resourceName)
    });
    Object.assign(resources, endpoint.resources);
    Object.assign(outputs, endpoint.outputs);
  }
  return { resources, outputs };
};

/**
 * The value of `param` of a public resource inside the dev stack's template: the endpoint's function URL without its
 * trailing slash, or its host. `undefined` when the parameter is not the public address.
 */
export const getDevPublicEndpointParamIntrinsic = ({
  resourceName,
  resourceType,
  param
}: {
  resourceName: string;
  resourceType: string;
  param: string;
}) => {
  const params = PUBLIC_ADDRESS_PARAMS[resourceType];
  if (!params) return undefined;
  const host = select(2, split('/', getAtt(`${getDevPublicEndpointLogicalIdPrefix(resourceName)}Url`, 'FunctionUrl')));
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
 * endpoints keeps the fingerprint it had before endpoints existed. A newer endpoint contract updates the stack once.
 */
export const getDevPublicEndpointsFingerprintInput = (resourceNames: Iterable<string>) => {
  const names = [...resourceNames].sort();
  return names.length ? { contractVersion: TUNNEL_CONTRACT_VERSION, names } : undefined;
};
