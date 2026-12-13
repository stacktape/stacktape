import type { EnrichedStackResourceInfo } from '@domain-services/cloudformation-stack-manager/types';
import type { StackInfoMap } from '@domain-services/stack-info/types';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { outputNames } from '@stacktape/naming/stack-output-names';
import { getSimpleServiceDefaultContainerName } from '@stacktape/naming/workload-names';
import { describe, expect, test } from 'bun:test';
import { parseStackInfoResources, resolveLogGroup } from './log-group';

const STACK = 'shop-prod';

const lambdaFunction = (stpName: string) => {
  const logicalName = `${stpName.charAt(0).toUpperCase()}${stpName.slice(1)}`;
  return {
    resourceType: 'function',
    referencableParams: {
      arn: { value: `arn:aws:lambda:eu-west-1:123456789012:function:${STACK}-${stpName}`, showDuringPrint: true }
    },
    cloudformationChildResources: {
      [`${logicalName}Lambda`]: { cloudformationResourceType: 'AWS::Lambda::Function' },
      [`${logicalName}LogGroup`]: { cloudformationResourceType: 'AWS::Logs::LogGroup' }
    },
    links: {},
    outputs: {}
  };
};

const lambdaStackResources = (stpName: string) => {
  const logicalName = `${stpName.charAt(0).toUpperCase()}${stpName.slice(1)}`;
  return [
    { LogicalResourceId: `${logicalName}Lambda`, PhysicalResourceId: `${STACK}-${stpName}` },
    { LogicalResourceId: `${logicalName}LogGroup`, PhysicalResourceId: `/aws/lambda/${STACK}-${stpName}` }
  ];
};

const webResource = (resourceType: string, functionNames: string[]) => ({
  resourceType,
  referencableParams: {},
  cloudformationChildResources: {},
  links: {},
  outputs: {},
  _nestedResources: Object.fromEntries(
    functionNames.map((name) => [name, lambdaFunction(`web${name.charAt(0).toUpperCase()}${name.slice(1)}`)])
  )
});

const stackOf = (resources: Record<string, unknown>, stpFunctionNames: string[]) => ({
  stackInfoResources: resources as unknown as StackInfoMap['resources'],
  stackResources: stpFunctionNames.flatMap(lambdaStackResources) as unknown as EnrichedStackResourceInfo[]
});

const astroWeb = stackOf({ web: webResource('astro-web', ['serverFunction']) }, ['webServerFunction']);
const nextjsWeb = stackOf(
  { web: webResource('nextjs-web', ['serverFunction', 'imageFunction', 'revalidationFunction']) },
  ['webServerFunction', 'webImageFunction', 'webRevalidationFunction']
);

describe('stacktape logs: log group of a named resource', () => {
  const cases = [
    { stack: 'astro-web', fixture: astroWeb, resourceName: 'web', functionName: 'web.serverFunction' },
    { stack: 'astro-web', fixture: astroWeb, resourceName: 'web.serverFunction', functionName: undefined },
    { stack: 'astro-web', fixture: astroWeb, resourceName: 'webServerFunction', functionName: undefined },
    { stack: 'nextjs-web', fixture: nextjsWeb, resourceName: 'web', functionName: 'web.serverFunction' },
    { stack: 'nextjs-web', fixture: nextjsWeb, resourceName: 'web.serverFunction', functionName: undefined },
    { stack: 'nextjs-web', fixture: nextjsWeb, resourceName: 'webServerFunction', functionName: undefined }
  ];
  for (const { stack, fixture, resourceName, functionName } of cases) {
    test(`${stack}: \`${resourceName}\` reads the server function's log group`, () => {
      const resolved = resolveLogGroup({ ...fixture, stackName: STACK, resourceName });
      expect(resolved.logGroupName).toBe(`/aws/lambda/${STACK}-webServerFunction`);
      expect(resolved.functionName).toBe(functionName);
    });
  }

  test('nextjs-web: `web` names the other functions, and they resolve by name', () => {
    expect(resolveLogGroup({ ...nextjsWeb, stackName: STACK, resourceName: 'web' }).otherFunctionNames).toEqual([
      'web.imageFunction',
      'web.revalidationFunction'
    ]);
    expect(resolveLogGroup({ ...nextjsWeb, stackName: STACK, resourceName: 'web.imageFunction' }).logGroupName).toBe(
      `/aws/lambda/${STACK}-webImageFunction`
    );
  });

  test('a top-level function still resolves', () => {
    const fixture = stackOf({ api: lambdaFunction('api') }, ['api']);
    expect(resolveLogGroup({ ...fixture, stackName: STACK, resourceName: 'api' }).logGroupName).toBe(
      `/aws/lambda/${STACK}-api`
    );
  });

  test('a container service keeps the log group naming lookup', () => {
    const containerLogGroup = awsResourceNames.containerLogGroup({
      stackName: STACK,
      stpResourceName: 'app',
      containerName: getSimpleServiceDefaultContainerName()
    });
    const resolved = resolveLogGroup({
      stackInfoResources: {
        app: {
          resourceType: 'web-service',
          referencableParams: {},
          cloudformationChildResources: {},
          links: {},
          outputs: {}
        }
      } as unknown as StackInfoMap['resources'],
      stackResources: [
        { LogicalResourceId: 'AppLogGroup', PhysicalResourceId: containerLogGroup }
      ] as unknown as EnrichedStackResourceInfo[],
      stackName: STACK,
      resourceName: 'app'
    });
    expect(resolved.logGroupName).toBe(containerLogGroup);
  });

  test('a web resource without a server function log group names its functions in the error', () => {
    const fixture = stackOf({ web: webResource('nextjs-web', ['imageFunction']) }, []);
    expect(() => resolveLogGroup({ ...fixture, stackName: STACK, resourceName: 'web' })).toThrow(
      expect.objectContaining({
        code: 'LOG_GROUP_NOT_FOUND',
        hints: ['`web` has these functions: `web.imageFunction`.']
      })
    );
  });

  test('an unknown name explains the nested name form', () => {
    expect(() => resolveLogGroup({ ...astroWeb, stackName: STACK, resourceName: 'missing' })).toThrow(
      expect.objectContaining({ code: 'LOG_GROUP_NOT_FOUND' })
    );
  });

  test('reads the stack info from the stack output and tolerates a missing one', () => {
    const resources = { web: webResource('astro-web', ['serverFunction']) };
    expect(
      parseStackInfoResources({ stackOutput: { [outputNames.stackInfoMap()]: JSON.stringify({ resources }) } } as never)
    ).toEqual(resources as never);
    expect(parseStackInfoResources({ stackOutput: {} } as never)).toBeUndefined();
    expect(parseStackInfoResources(undefined)).toBeUndefined();
  });
});
