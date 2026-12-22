import { beforeAll, describe, expect, mock, test } from 'bun:test';
import type { StpContainerWorkload } from '@domain-services/config-manager/resolved-types/multi-container-workloads';
import type { RollingUpdateFinish } from 'src/aws/ecs';
import { type Activity, createDetachedActivity } from '@application-services/operation-manager/progress';
import type { FastDeployPlan } from './fast-deploy';

const hints: string[] = [];
const finishes = new Map<string, RollingUpdateFinish>();
/** The error a service's update fails with; it succeeds unless a test sets one. */
const serviceFailures = new Map<string, Error>();
mock.module('@application-services/tui-manager', () => ({
  tuiManager: { hint: (message: string) => hints.push(message) }
}));
mock.module('../_utils/cw-deployment', () => ({
  getECSHotswapInformation: async () => ({}),
  updateEcsService: async ({ workload }: { workload: StpContainerWorkload }) => {
    const failure = serviceFailures.get(workload.name);
    if (failure) throw failure;
    return { finishedWhen: finishes.get(workload.name) };
  }
}));
/** What the fast deployment did, in order: layer resolutions, function updates and the final cleanup. */
const steps: { step: string; layerArns?: Record<number, string> }[] = [];
let failLayerPublication = false;
let preparationBarrier: Promise<void> | undefined;
let onFunctionUpdate: ((name: string) => void) | undefined;
mock.module('../_utils/shared-layer-transition', () => ({
  prepareSharedLayerTransitions: async () => {
    await preparationBarrier;
    return new Map();
  }
}));
/** What `getLambdaFunctionHotswapInformation` reports for each planned function; empty unless a test sets it. */
let hotswapInformation: (lambdaProps: { name: string }) => unknown = () => ({});
mock.module('../_utils/fn-deployment', () => ({
  getLambdaFunctionHotswapInformation: ({ lambdaProps }: { lambdaProps: { name: string } }) =>
    hotswapInformation(lambdaProps),
  getSharedLayerHotswapInformation: () => [],
  findLambdaOutsideFastPathUsingLayers: () => undefined,
  resolveSharedLayerVersions: async (layers: { layerNumber: number }[]) => {
    steps.push({ step: `layers:${layers.map(({ layerNumber }) => layerNumber).join(',')}` });
    if (failLayerPublication) throw new Error('the layer object is gone');
    return new Map(layers.map(({ layerNumber }) => [layerNumber, `arn:layer:${layerNumber}`]));
  },
  updateFunctionCode: async ({
    workloadName,
    layerArns,
    deferFinalTags
  }: {
    workloadName: string;
    layerArns?: Map<number, string>;
    deferFinalTags?: boolean;
  }) => {
    steps.push({
      step: `function:${workloadName}`,
      ...(layerArns ? { layerArns: Object.fromEntries(layerArns) } : {})
    });
    onFunctionUpdate?.(workloadName);
    const tagUpdatedFunction = async () => {
      steps.push({ step: `tag:${workloadName}` });
    };
    if (!deferFinalTags) return { updatedLayerArns: layerArns ? [...layerArns.values()] : undefined };
    return { updatedLayerArns: layerArns ? [...layerArns.values()] : undefined, tagUpdatedFunction };
  },
  deleteSupersededSharedLayerVersions: async ({ knownLayerArns }: { knownLayerArns: Map<string, string[]> }) => {
    steps.push({ step: `cleanup:${[...knownLayerArns.keys()].join(',')}` });
  }
}));
let performFastDeploy: typeof import('./fast-deploy').performFastDeploy;
let planFastDeploy: typeof import('./fast-deploy').planFastDeploy;
beforeAll(async () => {
  ({ performFastDeploy, planFastDeploy } = await import('./fast-deploy'));
});

const lambda = (name: string, changedLayerNumbers: number[] = [], layerNumbers = changedLayerNumbers) =>
  ({
    workloadName: name,
    lambdaResourceName: `stack-${name}`,
    layers: layerNumbers.map((layerNumber) => ({ layerNumber })),
    changedLayers: changedLayerNumbers.map((layerNumber) => ({ layerNumber }))
  }) as unknown as FastDeployPlan['functions'][number];
const progress = { run: (_spec: unknown, work: (activity: Activity) => unknown) => work(createDetachedActivity()) };

describe('a fast deployment with shared layers', () => {
  test('leaves functions pending when release recording fails, and records the retry before confirming tags', async () => {
    steps.length = 0;
    const plan = { functions: [lambda('api')], services: [], layers: [] } as FastDeployPlan;
    let failRecording = true;
    const deploymentArtifacts = {
      recordFastRelease: async () => {
        steps.push({ step: 'release' });
        if (failRecording) throw new Error('release storage unavailable');
      },
      deleteAllObsoleteArtifacts: async () => {
        steps.push({ step: 'retention' });
      }
    };
    await expect(
      performFastDeploy({ plan, recordRelease: true, progress, deploymentArtifacts } as never)
    ).rejects.toThrow('release storage unavailable');
    expect(steps.map(({ step }) => step)).toEqual(['layers:', 'function:api', 'release']);
    failRecording = false;
    steps.length = 0;
    await performFastDeploy({ plan, recordRelease: true, progress, deploymentArtifacts } as never);
    expect(steps.map(({ step }) => step)).toEqual(['layers:', 'function:api', 'release', 'tag:api', 'retention']);
  });

  test('publishes the changed layers before any function and gives their versions to the functions that use them', async () => {
    steps.length = 0;
    const plan = {
      functions: [lambda('api', [1]), lambda('worker', [], [1]), lambda('report', [0, 1])],
      services: [],
      layers: [{ layerNumber: 0 }, { layerNumber: 1 }]
    } as unknown as FastDeployPlan;
    await performFastDeploy({ plan, recordRelease: false, progress, deploymentArtifacts: {} } as never);
    expect(steps[0]).toEqual({ step: 'layers:0,1' });
    expect(
      steps
        .slice(1, 4)
        .map(({ step }) => step)
        .toSorted()
    ).toEqual(['function:api', 'function:report', 'function:worker']);
    // A function whose own code alone changed keeps its layers; the others get every layer's version.
    expect(steps.find(({ step }) => step === 'function:worker')!.layerArns).toBeUndefined();
    expect(steps.find(({ step }) => step === 'function:api')!.layerArns).toEqual({
      0: 'arn:layer:0',
      1: 'arn:layer:1'
    });
    expect(steps.at(-1)).toEqual({ step: 'cleanup:stack-api,stack-report' });
  });

  test('layer-only consumers can update while a mixed edit still prepares its transition', async () => {
    steps.length = 0;
    let releasePreparation!: () => void;
    preparationBarrier = new Promise((resolve) => {
      releasePreparation = resolve;
    });
    let layerUpdated!: () => void;
    const layerUpdate = new Promise<void>((resolve) => {
      layerUpdated = resolve;
    });
    onFunctionUpdate = (name) => {
      if (name === 'layer-only') layerUpdated();
    };
    const plan = {
      functions: [
        { ...lambda('mixed', [1]), codeChanged: true },
        { ...lambda('layer-only', [1]), codeChanged: false }
      ],
      services: [],
      layers: [{ layerNumber: 1 }]
    } as unknown as FastDeployPlan;
    const deployment = performFastDeploy({ plan, recordRelease: false, progress, deploymentArtifacts: {} } as never);
    try {
      await layerUpdate;
      expect(steps.some(({ step }) => step === 'function:layer-only')).toBe(true);
      expect(steps.some(({ step }) => step === 'function:mixed')).toBe(false);
    } finally {
      releasePreparation();
      await deployment;
      preparationBarrier = undefined;
      onFunctionUpdate = undefined;
    }
    expect(steps.some(({ step }) => step === 'function:mixed')).toBe(true);
  });

  test('changes no function that waited for its layers when another operation took over the stack meanwhile', async () => {
    steps.length = 0;
    let confirmations = 0;
    const plan = {
      functions: [lambda('api', [1]), lambda('report', [1])],
      services: [],
      layers: [{ layerNumber: 1 }]
    } as unknown as FastDeployPlan;
    const failure = await performFastDeploy({
      plan,
      recordRelease: false,
      progress,
      deploymentArtifacts: {},
      confirmLock: async () => {
        confirmations += 1;
        throw new Error('Another operation took over this stack.');
      }
    } as never).catch((error: Error) => error);
    expect(failure).toBeInstanceOf(Error);
    expect(steps.map(({ step }) => step)).toEqual(['layers:1']);
    expect(confirmations).toBe(1);
  });

  test('a function still preparing its transition checks the lock again, after layer-only functions switched', async () => {
    steps.length = 0;
    let releasePreparation!: () => void;
    preparationBarrier = new Promise((resolve) => {
      releasePreparation = resolve;
    });
    let confirmations = 0;
    const plan = {
      functions: [
        { ...lambda('mixed', [1]), codeChanged: true },
        { ...lambda('layer-only', [1]), codeChanged: false }
      ],
      services: [],
      layers: [{ layerNumber: 1 }]
    } as unknown as FastDeployPlan;
    onFunctionUpdate = (name) => {
      // Another operation takes the stack over while the mixed edit still prepares.
      if (name === 'layer-only') releasePreparation();
    };
    try {
      const failure = await performFastDeploy({
        plan,
        recordRelease: false,
        progress,
        deploymentArtifacts: {},
        confirmLock: async () => {
          confirmations += 1;
          if (confirmations > 1) throw new Error('Another operation took over this stack.');
        }
      } as never).catch((error: Error) => error);
      expect(failure).toBeInstanceOf(Error);
    } finally {
      preparationBarrier = undefined;
      onFunctionUpdate = undefined;
    }
    expect(steps.some(({ step }) => step === 'function:layer-only')).toBe(true);
    expect(steps.some(({ step }) => step === 'function:mixed')).toBe(false);
    expect(confirmations).toBe(2);
  });

  test('changes no function when a layer cannot be published, and says so', async () => {
    steps.length = 0;
    failLayerPublication = true;
    try {
      const plan = {
        functions: [lambda('api', [1])],
        services: [],
        layers: [{ layerNumber: 1 }]
      } as unknown as FastDeployPlan;
      const failure = await performFastDeploy({
        plan,
        recordRelease: false,
        progress,
        deploymentArtifacts: {}
      } as never).catch((error: Error) => error);
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toContain('Publishing the shared layers failed: the layer object is gone');
      expect(steps.map(({ step }) => step)).toEqual(['layers:1']);
    } finally {
      failLayerPublication = false;
    }
  });

  test('neither publishes nor cleans up when no function needs another layer', async () => {
    steps.length = 0;
    const plan = {
      functions: [lambda('api', [], [1])],
      services: [],
      layers: [{ layerNumber: 1 }]
    } as unknown as FastDeployPlan;
    await performFastDeploy({ plan, recordRelease: false, progress, deploymentArtifacts: {} } as never);
    expect(steps.map(({ step }) => step)).toEqual(['layers:', 'function:api']);
  });
});

const webService = (
  name: string,
  { ingress = 'http-api-gateway', healthCheck = false }: { ingress?: string; healthCheck?: boolean } = {}
) =>
  ({
    name,
    nameChain: [name],
    configParentResourceType: 'web-service',
    containers: [
      {
        name: 'service-container',
        events: [{ type: ingress, properties: {} }],
        ...(healthCheck && { internalHealthCheck: { healthCheckCommand: ['CMD', 'true'] } })
      }
    ]
  }) as unknown as StpContainerWorkload;

const deploy = async (services: [StpContainerWorkload, RollingUpdateFinish, boolean?][]) => {
  hints.length = 0;
  for (const [workload, finishedWhen] of services) finishes.set(workload.name, finishedWhen);
  const plan = {
    functions: [],
    services: services.map(([workload, , supervisor]) => ({
      workload,
      newCfTaskDefinition: {
        Properties: {
          ContainerDefinitions: workload.containers.map((container) => ({
            Name: container.name,
            Essential: container.essential,
            HealthCheck: supervisor
              ? { Command: ['CMD', '/stacktape-supervisor', 'readiness'] }
              : container.internalHealthCheck
                ? { Command: container.internalHealthCheck.healthCheckCommand }
                : undefined
          }))
        }
      }
    })),
    layers: []
  } as unknown as FastDeployPlan;
  await performFastDeploy({ plan, recordRelease: false, progress, deploymentArtifacts: {} } as never);
  return hints;
};

describe('the hint after a fast deploy without an application health check', () => {
  test('is printed once for web services behind an HTTP API without internalHealthCheck', async () => {
    const printed = await deploy([
      [webService('api'), 'new-instances-discoverable'],
      [webService('admin'), 'rollout-completed'],
      [webService('web', { healthCheck: true }), 'new-instances-discoverable']
    ]);

    expect(printed).toEqual([
      'Application health is unchecked for api, admin. Add a one-line internalHealthCheck for failure detection ' +
        'and automatic rollback: https://docs.stacktape.com/resources/compute/web-service/#health-checks'
    ]);
    expect((await deploy([[webService('api'), 'rollout-completed']]))[0]).toContain(
      'Application health is unchecked for api.'
    );
  });

  test('does not call a generated essential supervisor check unchecked', async () => {
    expect(await deploy([[webService('api'), 'new-instances-discoverable', true]])).toEqual([]);
    expect(await deploy([[webService('api'), 'rollout-completed', true]])).toEqual([]);
  });

  test('still warns when only a non-essential sidecar has a health check', async () => {
    const workload = webService('api');
    workload.containers.push({
      name: 'telemetry',
      essential: false,
      internalHealthCheck: { healthCheckCommand: ['CMD', 'true'] }
    } as StpContainerWorkload['containers'][number]);
    expect((await deploy([[workload, 'new-instances-discoverable']]))[0]).toContain(
      'Application health is unchecked for api.'
    );
  });

  test.each<[string, StpContainerWorkload, RollingUpdateFinish]>([
    [
      'finished once API Gateway discovered the new version',
      webService('api', { healthCheck: true }),
      'new-instances-discoverable'
    ],
    // With a health check, only a missing permission makes the update wait; the hint would not help.
    ['has an internalHealthCheck', webService('api', { healthCheck: true }), 'rollout-completed'],
    ['is behind a load balancer', webService('api', { ingress: 'application-load-balancer' }), 'rollout-completed'],
    [
      'is not a web service',
      { ...webService('worker'), configParentResourceType: 'worker-service' } as StpContainerWorkload,
      'rollout-completed'
    ]
  ])('is not printed for a service that %s', async (_, workload, finishedWhen) => {
    expect(await deploy([[workload, finishedWhen]])).toEqual([]);
  });
});

describe('a fast deploy whose new version does not start', () => {
  test('names the service in a numbered entry, as a CloudFormation deploy reports a service that fails to start', async () => {
    const { ExpectedError } = await import('@utils/errors');
    const { serviceStartFailure } = await import('src/aws/ecs-deployment-monitoring');
    serviceFailures.set(
      'api',
      new ExpectedError(
        'STACK',
        serviceStartFailure('api', 'Exited with code 1\n\nLast logs before exit:\n  Error: boom')
      )
    );
    try {
      const failure = await deploy([
        [webService('api'), 'new-instances-discoverable'],
        [webService('admin'), 'new-instances-discoverable']
      ]).catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(ExpectedError);
      expect((failure as Error).message).toBe(
        'Updating api failed.\n\n  1. api\n     Service api failed to start\n\nExited with code 1\n\nLast logs before exit:\n  Error: boom'
      );
      expect((failure as InstanceType<typeof ExpectedError>).hints).toEqual([
        'admin already runs the new code.',
        'Fix the problem and deploy again to finish the release.'
      ]);
    } finally {
      serviceFailures.clear();
    }
  });
});

describe('planning a fast deployment of a durable workflow', () => {
  const plan = (functions: { name: string; aliasName?: string; durable?: boolean }[]) => {
    hotswapInformation = (lambdaProps) => {
      const { name, aliasName, durable } = functions.find((fn) => fn.name === lambdaProps.name)!;
      return { workloadName: name, aliasName, durable, needsUpdate: true, layers: [], changedLayers: [] };
    };
    const config = {
      invalidatePotentiallyChangedDirectiveResults: () => {},
      allContainerWorkloads: [],
      allLambdasEligibleForHotswap: functions.map(({ name }) => ({ name }))
    } as unknown as Parameters<typeof planFastDeploy>[0]['config'];
    return planFastDeploy({ config }).finally(() => {
      hotswapInformation = () => ({});
    });
  };

  test('updates a workflow through its alias, and never plans one without an alias onto $LATEST', async () => {
    expect(await plan([{ name: 'flow', aliasName: 'stp-live', durable: true }])).toMatchObject({
      plan: { functions: [{ workloadName: 'flow', aliasName: 'stp-live', durable: true }] }
    });
    expect(await plan([{ name: 'flow', durable: true }])).toEqual({ reason: 'flow has no alias yet' });
    // A plain function behind an alias may shift traffic gradually or keep provisioned capacity: CloudFormation handles it.
    expect(await plan([{ name: 'api', aliasName: 'stp-live' }])).toEqual({ reason: 'api is invoked through an alias' });
  });
});
