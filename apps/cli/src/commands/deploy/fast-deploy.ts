import { codeSwapPrepareServices } from '@domain-services/code-swap/runtime';
import { sharedLayerNumberOf } from '@domain-services/deployment-artifact-manager/shared-layers';
import type { StpContainerWorkload } from '@domain-services/config-manager/resolved-types/multi-container-workloads';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import type { RegisterTaskDefinitionCommandInput } from '@aws-sdk/client-ecs';
import type { RollingUpdateFinish } from 'src/aws/ecs';
import type { Activity } from '@application-services/operation-manager';
import { tuiManager } from '@application-services/tui-manager';
import { dueReleaseCommands } from '@domain-services/release-command';
import type { ExpectedError as ExpectedErrorType } from '@utils/errors';
import { CliError, ExpectedError } from '@utils/errors';
import { hasEssentialContainerHealthCheck } from '../_utils/container-health';
import {
  type DeployedTaskDefinitions,
  type EcsServiceUpdate,
  getECSHotswapInformation,
  planReleaseTaskDefinition,
  updateEcsService
} from '../_utils/cw-deployment';
import {
  deleteSupersededSharedLayerVersions,
  findLambdaOutsideFastPathUsingLayers,
  getLambdaFunctionHotswapInformation,
  getSharedLayerHotswapInformation,
  resolveSharedLayerVersions,
  type SharedLayerHotswapInformation,
  updateFunctionCode
} from '../_utils/fn-deployment';
import type { initializeDeployOperation } from '../_utils/initialization';
import { prepareSharedLayerTransitions } from '../_utils/shared-layer-transition';

type DeployOperation = Awaited<ReturnType<typeof initializeDeployOperation>>;

export type FastDeployPlan = {
  functions: ReturnType<typeof getLambdaFunctionHotswapInformation>[];
  services: EcsServiceUpdate[];
  /** What the due release commands run, by workload name. */
  releaseTasks: Map<string, RegisterTaskDefinitionCommandInput>;
  /** The shared chunk layers the planned functions use. A layer whose content changed gets a version before them. */
  layers: SharedLayerHotswapInformation[];
};

/** Publish each layer as soon as its S3 object is available. Settle failures before returning. */
export const createSharedLayerPublication = (plan: FastDeployPlan) => {
  const changed = new Set(
    plan.functions.flatMap(({ changedLayers }) => changedLayers.map(({ layerNumber }) => layerNumber))
  );
  const layers = plan.layers.filter(({ layerNumber }) => changed.has(layerNumber));
  const publications = new Map<number, Promise<{ arns: Map<number, string> } | { error: unknown }>>();
  /** `uploads` is the upload activity, which the publication belongs to. */
  const onLayerUploaded = (layerNumber: number, uploads?: Activity) => {
    const layer = layers.find((candidate) => candidate.layerNumber === layerNumber);
    if (!layer || publications.has(layerNumber)) return;
    publications.set(
      layerNumber,
      resolveSharedLayerVersions([layer], { parent: uploads }).then(
        (arns) => ({ arns }),
        (error: unknown) => ({ error })
      )
    );
  };
  return {
    onLayerUploaded,
    settle: async () => {
      await Promise.all(publications.values());
    },
    wait: async () => {
      const results = await Promise.all(publications.values());
      if (publications.size !== layers.length) throw new Error('A shared layer object was not uploaded.');
      const arns = new Map<number, string>();
      for (const result of results) {
        if ('error' in result) throw result.error;
        for (const [number, arn] of result.arns) arns.set(number, arn);
      }
      return arns;
    }
  };
};

/**
 * Finds the functions and container services whose running code differs from this deployment. Returns a reason
 * instead when one of them cannot be updated directly.
 */
export const planFastDeploy = async ({
  config,
  definitions
}: Pick<DeployOperation, 'config'> & { definitions: DeployedTaskDefinitions }): Promise<
  { plan: FastDeployPlan } | { reason: string }
> => {
  const plannedServices = await Promise.all(
    config.allContainerWorkloads.map((workload) => getECSHotswapInformation({ workload, definitions }))
  );
  const services: EcsServiceUpdate[] = [];
  for (const planned of plannedServices) {
    if (!planned) continue;
    if ('reason' in planned) return planned;
    services.push(planned);
  }
  // Known before anything starts, so a release command that needs CloudFormation cannot fail halfway.
  const releaseTasks: FastDeployPlan['releaseTasks'] = new Map();
  for (const { release } of dueReleaseCommands()) {
    const planned = planReleaseTaskDefinition(release, definitions);
    if ('reason' in planned) return planned;
    releaseTasks.set(release.workload.name, planned.taskDefinition);
  }
  const sharedLayers = getSharedLayerHotswapInformation();
  const functions = config.allLambdasEligibleForHotswap
    .map((lambdaProps) => getLambdaFunctionHotswapInformation({ lambdaProps, sharedLayers }))
    .filter(({ needsUpdate }) => needsUpdate);
  // CloudFormation publishes versions for an alias, which can shift traffic gradually or keep provisioned capacity.
  // A durable workflow has neither: the direct update publishes its version and moves the alias the same way.
  const aliasedFunction = functions.find(({ aliasName, durable }) => aliasName && !durable);
  if (aliasedFunction) {
    return { reason: `${aliasedFunction.workloadName} is invoked through an alias` };
  }
  const workflowWithoutAlias = functions.find(({ aliasName, durable }) => durable && !aliasName);
  if (workflowWithoutAlias) {
    return { reason: `${workflowWithoutAlias.workloadName} has no alias yet` };
  }
  // Every function that shares a changed layer must be updated here, or it would keep running the old shared code.
  const outsideFunction = findLambdaOutsideFastPathUsingLayers({
    config,
    layerNumbers: functions.flatMap(({ changedLayers }) => changedLayers.map(({ layerNumber }) => layerNumber))
  });
  if (outsideFunction) {
    return { reason: `${outsideFunction} uses a changed shared layer and cannot be updated directly` };
  }
  const layers = sharedLayers.filter(({ layerNumber }) =>
    functions.some((lambda) => lambda.layers.some((layer) => layer.layerNumber === layerNumber))
  );
  if (functions.some(({ changedLayers }) => changedLayers.some(({ layerNumber }) => layerNumber === 0))) {
    return { reason: 'native dependency layer changed' };
  }
  return { plan: { functions, services, releaseTasks, layers } };
};

/**
 * Whether the template changes code that `planFastDeploy` leaves to CloudFormation: a blue/green service, the native
 * dependency layer, or a shared layer of a function outside the fast path. For `diff`, which plans no deployment.
 */
export const changesCodeOnlyCloudFormationDeploys = ({
  config,
  changedLogicalNames
}: {
  config: Pick<DeployOperation['config'], 'allContainerWorkloads'> &
    Parameters<typeof findLambdaOutsideFastPathUsingLayers>[0]['config'];
  changedLogicalNames: string[];
}): boolean => {
  const layerNumbers = changedLogicalNames.flatMap((name) => sharedLayerNumberOf(name) ?? []);
  return (
    layerNumbers.includes(0) ||
    config.allContainerWorkloads.some(
      ({ name, deployment }) => deployment && changedLogicalNames.includes(cfLogicalNames.ecsTaskDefinition(name))
    ) ||
    findLambdaOutsideFastPathUsingLayers({ config, layerNumbers }) !== undefined
  );
};

/** One hint per deploy for HTTP API web services whose application health was not checked. */
export const rolloutWaitHint = (
  updates: { workload: StpContainerWorkload; finishedWhen?: RollingUpdateFinish; hasEssentialHealthCheck?: boolean }[]
): string | undefined => {
  const names = updates
    .filter(
      ({ workload, finishedWhen, hasEssentialHealthCheck }) =>
        (finishedWhen === 'new-instances-discoverable' || finishedWhen === 'rollout-completed') &&
        workload.configParentResourceType === 'web-service' &&
        workload.containers.some(({ events }) => (events ?? []).some(({ type }) => type === 'http-api-gateway')) &&
        !hasEssentialHealthCheck
    )
    .map(({ workload }) => workload.nameChain[0]);
  if (!names.length) return undefined;
  return (
    `Application health is unchecked for ${names.join(', ')}. Add a one-line internalHealthCheck for failure detection ` +
    'and automatic rollback: https://docs.stacktape.com/resources/compute/web-service/#health-checks'
  );
};

/** The final message of a fast deployment's progress event. */
export const fastDeploySummary = (workloadCount: number) =>
  workloadCount
    ? `Updated ${workloadCount} workload${workloadCount === 1 ? '' : 's'}`
    : 'No code changes (nothing to update)';

/**
 * Updates every planned function and service directly, then records the deployment as a release. Every update runs to
 * completion before a failure is reported, so the error names exactly which workloads run the new code.
 */
export const performFastDeploy = async ({
  plan,
  recordRelease,
  deploymentArtifacts,
  progress,
  layerVersions,
  confirmLock = async () => {}
}: {
  plan: FastDeployPlan;
  recordRelease: boolean;
  layerVersions?: Promise<Map<number, string>>;
  /** Throws if another operation took over the stack lock. */
  confirmLock?: () => Promise<void>;
} & Pick<DeployOperation, 'deploymentArtifacts' | 'progress'>) =>
  progress.run({ kind: 'HOTSWAP_UPDATE', title: 'Updating code directly' }, async (hotswap) => {
    const workloadCount = plan.functions.length + plan.services.length;
    // Publication and bridge preparation are independent. Functions whose layers stay unchanged can also update while
    // those run. Layer-only consumers wait for publication; mixed edits also wait for preparation.
    const changedLayerNumbers = new Set(
      plan.functions.flatMap(({ changedLayers }) => changedLayers.map(({ layerNumber }) => layerNumber))
    );
    const publication = (
      layerVersions ??
      resolveSharedLayerVersions(
        plan.layers.filter(({ layerNumber }) => changedLayerNumbers.has(layerNumber)),
        { parent: hotswap }
      )
    ).then(
      (arns) => ({ arns }),
      (error: unknown) => ({ error })
    );
    const serviceUpdates: Parameters<typeof rolloutWaitHint>[0] = [];
    const preparation = prepareSharedLayerTransitions(plan.functions, plan.layers).then(
      (transitions) => ({ transitions }),
      (error: unknown) => ({
        error: new CliError({
          category: 'DEPLOYMENT',
          code: 'SHARED_LAYER_TRANSITION_FAILED',
          message: `Could not prepare a safe shared-layer transition: ${error instanceof Error ? error.message : String(error)}`,
          hints: ['Fix the problem and deploy again, or use --full.']
        })
      })
    );
    const updatedLayerArns = new Map<string, string[]>();
    const confirmFunctionTags: (() => Promise<unknown>)[] = [];
    // Publishing layers and preparing their transition can take long enough for another operation to take over a paused
    // deploy's lock. The functions that waited for the same step share one check made when that step ended.
    let lockConfirmedAfterPublication: Promise<void> | undefined;
    let lockConfirmedAfterPreparation: Promise<void> | undefined;
    // Code-swap services prepare and switch first, which can take minutes. The functions below change afterwards.
    if (await codeSwapPrepareServices(plan.services)) await confirmLock();
    const updates = [
      ...plan.functions.map((update) => ({
        name: update.workloadName,
        run: async () => {
          let layerArns: Map<number, string> | undefined;
          let transitionalLayerArns: string[] | undefined;
          let layerFirst = false;
          if (update.changedLayers.length) {
            const result = await publication;
            if ('error' in result)
              throw new Error(
                `Publishing the shared layers failed: ${result.error instanceof Error ? result.error.message : String(result.error)}`
              );
            layerArns = result.arns;
            if (update.codeChanged) {
              const prepared = await preparation;
              if ('error' in prepared) throw prepared.error;
              const transition = prepared.transitions.get(update.lambdaResourceName);
              transitionalLayerArns = transition?.layerArns;
              layerFirst = transition?.layerFirst ?? false;
              await (lockConfirmedAfterPreparation ??= confirmLock());
            } else await (lockConfirmedAfterPublication ??= confirmLock());
          }
          const { updatedLayerArns: arns, tagUpdatedFunction } = await updateFunctionCode({
            ...update,
            transitionalLayerArns,
            layerFirst,
            deferFinalTags: recordRelease,
            parent: hotswap,
            ...(update.changedLayers.length ? { layerArns } : {})
          });
          if (arns) updatedLayerArns.set(update.lambdaResourceName, arns);
          if (recordRelease) confirmFunctionTags.push(tagUpdatedFunction);
        }
      })),
      ...plan.services.map((update) => ({
        name: update.workload.name,
        run: async () =>
          serviceUpdates.push({
            workload: update.workload,
            hasEssentialHealthCheck: hasEssentialContainerHealthCheck(update.taskDefinition.containerDefinitions),
            ...(await updateEcsService({ ...update, parent: hotswap }))
          })
      }))
    ];
    const results = await Promise.allSettled(updates.map(({ run }) => run()));
    // A publication failure can be reported before bridge preparation finishes. Settle every started request before
    // returning, including when no shared consumer reached its first mutation.
    await Promise.all([publication, preparation]);
    const failed = updates.filter((_, index) => results[index].status === 'rejected');
    if (failed.length) {
      // Preserve the identities of successful partial updates for source-map activation. A failed workload still
      // forces the next deploy to retry, so confirming the others cannot hide a missing release.
      await Promise.all(confirmFunctionTags.map((confirm) => confirm()));
      const updated = updates.filter((_, index) => results[index].status === 'fulfilled').map(({ name }) => name);
      const firstError = (results.find(({ status }) => status === 'rejected') as PromiseRejectedResult).reason;
      throw new ExpectedError(
        'STACK',
        `Updating ${failed.map(({ name }) => name).join(', ')} failed: ${(firstError as ExpectedErrorType)?.message ?? firstError}`,
        [
          updated.length
            ? `${updated.join(', ')} already run${updated.length === 1 ? 's' : ''} the new code.`
            : 'No function or service was changed.',
          'Fix the problem and deploy again to finish the release.'
        ]
      );
    }
    if (recordRelease) {
      // Keep successful functions tagged "updating" until the release exists. If recording fails, the next deploy
      // plans them again and retries the release instead of skipping the running but unrecorded code.
      await deploymentArtifacts.recordFastRelease();
      await Promise.all(confirmFunctionTags.map((confirm) => confirm()));
      await deploymentArtifacts.deleteAllObsoleteArtifacts();
    }
    if (changedLayerNumbers.size) {
      await deleteSupersededSharedLayerVersions({ layers: plan.layers, knownLayerArns: updatedLayerArns });
    }
    hotswap.succeed({ message: fastDeploySummary(workloadCount) });
    const hint = rolloutWaitHint(serviceUpdates);
    if (hint) tuiManager.hint(hint);
  });
