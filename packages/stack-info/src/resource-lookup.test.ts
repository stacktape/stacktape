import { describe, expect, test } from 'bun:test';
import type { StackInfoResourceNode } from './selectors';
import { findStackInfoResource, getDeployedLambdaFunctionNames, getLambdaFunctionOfResource } from './selectors';

const STACK = 'shop-prod';

const lambdaFunction = (
  stpName: string
): StackInfoResourceNode & { referencableParams: { arn: { value: string; showDuringPrint: boolean } } } => {
  const logicalName = `${stpName.charAt(0).toUpperCase()}${stpName.slice(1)}`;
  return {
    resourceType: 'function',
    referencableParams: {
      arn: { value: `arn:aws:lambda:eu-west-1:123456789012:function:${STACK}-${stpName}`, showDuringPrint: true }
    },
    cloudformationChildResources: {
      [`${logicalName}Lambda`]: { cloudformationResourceType: 'AWS::Lambda::Function' },
      [`${logicalName}LogGroup`]: { cloudformationResourceType: 'AWS::Logs::LogGroup' },
      [`${logicalName}LambdaStpAlias`]: { cloudformationResourceType: 'AWS::Lambda::Alias' }
    }
  };
};

const physicalResourcesOf = (stpNames: string[]) =>
  stpNames.flatMap((stpName) => {
    const logicalName = `${stpName.charAt(0).toUpperCase()}${stpName.slice(1)}`;
    return [
      { LogicalResourceId: `${logicalName}Lambda`, PhysicalResourceId: `${STACK}-${stpName}` },
      { LogicalResourceId: `${logicalName}LogGroup`, PhysicalResourceId: `/aws/lambda/${STACK}-${stpName}` },
      { LogicalResourceId: `${logicalName}LambdaStpAlias`, PhysicalResourceId: `arn:alias:${stpName}` }
    ];
  });

const bucket: StackInfoResourceNode = {
  resourceType: 'bucket',
  cloudformationChildResources: { WebBucket: { cloudformationResourceType: 'AWS::S3::Bucket' } }
};

// The stack info of an `astro-web` resource named `web`, as 4.1.0 deploys it. The other single-server web types
// (`nuxt-web`, `sveltekit-web`, `solidstart-web`, `tanstack-web`, `remix-web`) have the same shape.
const astroWebResources = {
  web: {
    resourceType: 'astro-web',
    cloudformationChildResources: {},
    _nestedResources: { bucket, serverFunction: lambdaFunction('webServerFunction') }
  } satisfies StackInfoResourceNode
};

const nextjsWebResources = {
  web: {
    resourceType: 'nextjs-web',
    cloudformationChildResources: {},
    _nestedResources: {
      bucket,
      imageFunction: lambdaFunction('webImageFunction'),
      revalidationFunction: lambdaFunction('webRevalidationFunction'),
      serverFunction: lambdaFunction('webServerFunction')
    }
  } satisfies StackInfoResourceNode
};

describe('resource lookup by the names a user types', () => {
  const cases = [
    { stack: 'astro-web', resources: astroWebResources, resourceName: 'web' },
    { stack: 'astro-web', resources: astroWebResources, resourceName: 'web.serverFunction' },
    { stack: 'astro-web', resources: astroWebResources, resourceName: 'webServerFunction' },
    { stack: 'nextjs-web', resources: nextjsWebResources, resourceName: 'web' },
    { stack: 'nextjs-web', resources: nextjsWebResources, resourceName: 'web.serverFunction' },
    { stack: 'nextjs-web', resources: nextjsWebResources, resourceName: 'webServerFunction' }
  ];

  for (const { stack, resources, resourceName } of cases) {
    test(`${stack}: \`${resourceName}\` reaches the server function and its deployed names`, () => {
      const match = findStackInfoResource({ resources, resourceName });
      expect(match).not.toBeNull();
      const { lambdaFunction: target } = getLambdaFunctionOfResource(match!);
      expect(target?.nameChain).toEqual(['web', 'serverFunction']);
      expect(
        getDeployedLambdaFunctionNames({
          resource: target!.resource,
          physicalResources: physicalResourcesOf(['webServerFunction', 'webImageFunction', 'webRevalidationFunction']),
          functionArn: (target!.resource as { referencableParams?: { arn?: { value: string } } }).referencableParams
            ?.arn?.value
        })
      ).toEqual({
        functionName: `${STACK}-webServerFunction`,
        logGroupName: `/aws/lambda/${STACK}-webServerFunction`
      });
    });
  }

  test('a nextjs-web resource lists its other functions by referenceable name', () => {
    const match = findStackInfoResource({ resources: nextjsWebResources, resourceName: 'web' })!;
    expect(getLambdaFunctionOfResource(match).nestedFunctionNames).toEqual([
      'web.imageFunction',
      'web.revalidationFunction',
      'web.serverFunction'
    ]);
  });

  test('other nested functions are reachable by both name forms', () => {
    for (const resourceName of ['web.imageFunction', 'webImageFunction']) {
      const match = findStackInfoResource({ resources: nextjsWebResources, resourceName });
      expect(match?.nameChain).toEqual(['web', 'imageFunction']);
      expect(getLambdaFunctionOfResource(match!).lambdaFunction?.nameChain).toEqual(['web', 'imageFunction']);
    }
  });

  test('a top-level resource wins over a nested resource with the same Stacktape name', () => {
    const resources = { ...astroWebResources, webServerFunction: lambdaFunction('webServerFunction') };
    expect(findStackInfoResource({ resources, resourceName: 'webServerFunction' })?.nameChain).toEqual([
      'webServerFunction'
    ]);
  });

  test('unknown names and a missing stack info find nothing', () => {
    expect(findStackInfoResource({ resources: astroWebResources, resourceName: 'api' })).toBeNull();
    expect(findStackInfoResource({ resources: astroWebResources, resourceName: 'web.imageFunction' })).toBeNull();
    expect(findStackInfoResource({ resources: undefined, resourceName: 'web' })).toBeNull();
  });

  test('a composite without a server function is not redirected to one of its functions', () => {
    // A batch job's trigger function is not the job; its logs and metrics stay the job's own.
    const resources = {
      job: {
        resourceType: 'batch-job',
        cloudformationChildResources: {},
        _nestedResources: { triggerFunction: lambdaFunction('jobTriggerFunction') }
      } satisfies StackInfoResourceNode
    };
    const match = findStackInfoResource({ resources, resourceName: 'job' })!;
    expect(getLambdaFunctionOfResource(match)).toEqual({
      lambdaFunction: null,
      nestedFunctionNames: ['job.triggerFunction']
    });
  });

  test('without an ARN, the function name comes from its CloudFormation physical id, not the Stacktape name', () => {
    // AWS name limits can shorten the deployed name, so re-deriving it from the Stacktape name would miss.
    const resource = lambdaFunction('webServerFunction');
    expect(
      getDeployedLambdaFunctionNames({
        resource,
        physicalResources: [
          { LogicalResourceId: 'WebServerFunctionLambda', PhysicalResourceId: 'shop-prod-webServerFu-4f2a' },
          {
            LogicalResourceId: 'WebServerFunctionLogGroup',
            PhysicalResourceId: '/aws/lambda/shop-prod-webServerFu-4f2a'
          }
        ]
      })
    ).toEqual({
      functionName: 'shop-prod-webServerFu-4f2a',
      logGroupName: '/aws/lambda/shop-prod-webServerFu-4f2a'
    });
  });

  test('a function with logging disabled has no log group name', () => {
    expect(
      getDeployedLambdaFunctionNames({
        resource: lambdaFunction('webServerFunction'),
        physicalResources: [{ LogicalResourceId: 'WebServerFunctionLambda', PhysicalResourceId: 'shop-prod-x' }]
      })
    ).toEqual({ functionName: 'shop-prod-x' });
  });
});
