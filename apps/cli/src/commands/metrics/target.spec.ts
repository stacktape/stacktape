import type { EnrichedStackResourceInfo } from '@domain-services/cloudformation-stack-manager/types';
import type { StackInfoMap } from '@domain-services/stack-info/types';
import { describe, expect, test } from 'bun:test';
import { resolveMetricsTarget } from './target';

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

const resolve = (resources: Record<string, unknown>, resourceName: string) =>
  resolveMetricsTarget({
    stackInfoResources: resources as unknown as StackInfoMap['resources'],
    stackResources: [] as EnrichedStackResourceInfo[],
    stackName: STACK,
    resourceName
  });

const astroWeb = { web: webResource('astro-web', ['serverFunction']) };
const nextjsWeb = { web: webResource('nextjs-web', ['serverFunction', 'imageFunction', 'revalidationFunction']) };

describe('stacktape metrics: target of a named resource', () => {
  const cases = [
    { stack: 'astro-web', resources: astroWeb, resourceName: 'web' },
    { stack: 'astro-web', resources: astroWeb, resourceName: 'web.serverFunction' },
    { stack: 'astro-web', resources: astroWeb, resourceName: 'webServerFunction' },
    { stack: 'nextjs-web', resources: nextjsWeb, resourceName: 'web' },
    { stack: 'nextjs-web', resources: nextjsWeb, resourceName: 'web.serverFunction' },
    { stack: 'nextjs-web', resources: nextjsWeb, resourceName: 'webServerFunction' }
  ];
  for (const { stack, resources, resourceName } of cases) {
    test(`${stack}: \`${resourceName}\` charts the server function under its deployed name`, () => {
      const target = resolve(resources, resourceName);
      expect(target.resourceType).toBe('function');
      expect(target.nameChain).toEqual(['web', 'serverFunction']);
      expect(target.metricConfig.namespace).toBe('AWS/Lambda');
      // Not `${STACK}-web.serverFunction`: CloudWatch knows the function by its deployed name.
      expect(target.lambdaFunctionName).toBe(`${STACK}-webServerFunction`);
    });
  }

  test('nextjs-web: `web` names the other functions', () => {
    expect(resolve(nextjsWeb, 'web')).toMatchObject({
      functionName: 'web.serverFunction',
      otherFunctionNames: ['web.imageFunction', 'web.revalidationFunction']
    });
  });

  test('a top-level function uses the name from its ARN', () => {
    expect(resolve({ api: lambdaFunction('api') }, 'api').lambdaFunctionName).toBe(`${STACK}-api`);
  });

  test('an unknown name is not found', () => {
    expect(() => resolve(astroWeb, 'missing')).toThrow(expect.objectContaining({ code: 'METRICS_RESOURCE_NOT_FOUND' }));
  });

  test('a resource without metrics or a server function lists its functions', () => {
    expect(() => resolve({ web: webResource('nextjs-web', ['imageFunction']) }, 'web')).toThrow(
      expect.objectContaining({
        code: 'METRICS_RESOURCE_TYPE_UNSUPPORTED',
        hints: expect.arrayContaining(['`web` has these functions, which support metrics: `web.imageFunction`.'])
      })
    );
  });

  test('a container service keeps its own metrics', () => {
    const target = resolve(
      {
        app: {
          resourceType: 'web-service',
          referencableParams: {},
          cloudformationChildResources: {},
          links: {},
          outputs: {}
        }
      },
      'app'
    );
    expect(target).toMatchObject({ resourceType: 'web-service', nameChain: ['app'], otherFunctionNames: [] });
    expect(target.metricConfig.namespace).toBe('AWS/ECS');
  });
});
