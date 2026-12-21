import type { EnrichedStackResourceInfo, StackDetails } from '@domain-services/cloudformation-stack-manager/types';
import { requireAwsField } from 'src/aws/response';
import type { StackInfoMap } from '@domain-services/stack-info/types';
import { outputNames } from '@stacktape/naming/stack-output-names';
import { getStpNameForResource } from '@stacktape/naming/stacktape-resource-names';
import {
  findStackInfoResource,
  getDeployedLambdaFunctionNames,
  getLambdaFunctionOfResource
} from '@stacktape/stack-info/selectors';
import { CliError } from '@utils/errors';
import { getLogGroupInfoForStacktapeResource } from '../_utils/logs';

/**
 * The resources of the deployed stack's stack info, read straight from the stack output. Name lookups need only the
 * resource tree, so sensitive values stay unresolved.
 */
export const parseStackInfoResources = (
  stackDetails: StackDetails | undefined
): StackInfoMap['resources'] | undefined => {
  const serialized = stackDetails?.stackOutput?.[outputNames.stackInfoMap()];
  if (!serialized) return undefined;
  try {
    return (JSON.parse(serialized) as StackInfoMap).resources;
  } catch {
    return undefined;
  }
};

export type ResolvedLogGroup = {
  logGroupName: string;
  /** The function whose logs are shown when the name selected a composite resource: `web.serverFunction` for `web`. */
  functionName?: string;
  /** The composite's other functions, which `stacktape logs` also accepts. */
  otherFunctionNames: string[];
};

/**
 * Resolves the log group of the resource a user names. Function names (`web`, `web.serverFunction`,
 * `webServerFunction`) resolve through the deployed stack info, so a composite web resource shows its server function's
 * logs. Other resources keep the log group naming lookup.
 */
export const resolveLogGroup = ({
  stackInfoResources,
  stackResources,
  stackName,
  resourceName,
  containerName
}: {
  stackInfoResources: StackInfoMap['resources'] | undefined;
  stackResources: EnrichedStackResourceInfo[];
  stackName: string;
  resourceName: string;
  containerName?: string;
}): ResolvedLogGroup => {
  const match = findStackInfoResource({ resources: stackInfoResources, resourceName });
  const { lambdaFunction, nestedFunctionNames } = match
    ? getLambdaFunctionOfResource(match)
    : { lambdaFunction: null, nestedFunctionNames: [] };

  if (lambdaFunction && !containerName) {
    const { logGroupName } = getDeployedLambdaFunctionNames({
      resource: lambdaFunction.resource,
      physicalResources: stackResources,
      functionArn: lambdaFunction.resource.referencableParams?.arn?.value
    });
    if (logGroupName) {
      const functionName = lambdaFunction.nameChain.join('.');
      return {
        logGroupName,
        ...(lambdaFunction !== match ? { functionName } : {}),
        otherFunctionNames: nestedFunctionNames.filter((name) => name !== functionName)
      };
    }
  }

  // A nested resource's log group carries its Stacktape name (`webServerFunction`), not the dotted name.
  const stpResourceName = match
    ? getStpNameForResource({
        nameChain: match.nameChain,
        parentResourceType: stackInfoResources?.[match.nameChain[0]!]?.resourceType
      })
    : resourceName;
  try {
    return {
      logGroupName: requireAwsField(
        getLogGroupInfoForStacktapeResource({
          stackName,
          stackResources,
          resourceName: stpResourceName,
          containerName
        }).PhysicalResourceId,
        'PhysicalResourceId'
      ),
      otherFunctionNames: []
    };
  } catch (error) {
    if (!(error instanceof CliError) || error.code !== 'LOG_GROUP_NOT_FOUND') throw error;
    throw new CliError({
      category: error.category,
      code: error.code,
      message: error.message,
      hints: nestedFunctionNames.length
        ? [`\`${resourceName}\` has these functions: ${nestedFunctionNames.map((name) => `\`${name}\``).join(', ')}.`]
        : [
            ...error.hints,
            'A nested resource is named after its parent, for example `web.serverFunction` for the server function of a web resource named `web`.'
          ]
    });
  }
};
