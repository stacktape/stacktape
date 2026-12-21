import { startTiming } from '@utils/timings';
import { requireAwsField } from 'src/aws/response';
import type { StpLambdaFunction } from '@domain-services/config-manager/resolved-types/functions';
import type { PackagingOutput } from '@stacktape/packaging/runtime-contracts';
import {
  createDetachedActivity,
  operationProgress,
  subjectOfNameChain,
  type Activity
} from '@application-services/operation-manager';
import { globalStateManager } from '@application-services/global-state-manager';
import { tuiManager } from '@application-services/tui-manager';
import { stackManager } from '@domain-services/cloudformation-stack-manager';
import { configManager } from '@domain-services/config-manager';
import { deploymentArtifactManager } from '@domain-services/deployment-artifact-manager';
import { packagingManager } from '@domain-services/packaging-manager';
import { arns } from '@stacktape/naming/arns';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { tagNames } from '@stacktape/naming/tag-names';
import { templateManager } from '@domain-services/template-manager';
import {
  describeFastDeploymentLayerVersion,
  formatSharedLayersTag,
  getDeployedSharedLayers,
  getFunctionCodeDigest,
  getDeployedArtifactDigest,
  getTagValue,
  parseFastDeploymentLayerVersion,
  replaceSharedLayerArns,
  resolveTemplateLayerArns,
  selectSupersededLayerVersions,
  sharedLayerIdentity
} from '@domain-services/deployment-artifact-manager/shared-layers';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { CliError } from '@utils/errors';
import { getPublishedVersionDescription } from '@domain-services/calculated-stack-overview-manager/resource-resolvers/functions/versioned-configuration';

/** The code a deployed function runs, by the digest and shared layers its tags record. */
const getDeployedLambdaCode = (lambdaProps: StpLambdaFunction) => {
  const deployedResource = stackManager.existingStackResources.find(
    ({ LogicalResourceId }) => LogicalResourceId === lambdaProps.cfLogicalName
  );
  const deployedLayers = getDeployedSharedLayers({
    tags: deployedResource?.tags,
    deployedTemplate: templateManager.oldTemplate,
    functionLogicalName: lambdaProps.cfLogicalName
  });
  const artifactDigest = getTagValue(deployedResource?.tags, tagNames.artifactDigest());
  const codeDigest = getTagValue(deployedResource?.tags, tagNames.codeDigest());
  const deployedLambdaDigest = getDeployedArtifactDigest(
    artifactDigest,
    codeDigest,
    [...deployedLayers].map(([layerNumber, identity]) => ({ layerNumber, identity }))
  );
  return { deployedLayers, deployedLambdaDigest };
};

/**
 * The digest of the artifact the function runs, by its tags; none while an update has not finished (`updating`). A
 * digest identifies an artifact's content, so a build with the same digest has nothing new to deploy, whether the
 * function got the artifact from CloudFormation or from an earlier `dev` update.
 */
const getDeployedLambdaDigest = (lambdaProps: StpLambdaFunction): string | undefined => {
  const { deployedLambdaDigest } = getDeployedLambdaCode(lambdaProps);
  return deployedLambdaDigest && deployedLambdaDigest !== 'updating' ? deployedLambdaDigest : undefined;
};

export const buildAndUpdateFunctionCode = async (
  stpResourceName: string,
  options: {
    devMode?: boolean;
    /**
     * Leave the function alone when its code is already deployed: the build's digest matches the one the function is
     * tagged with. The build then stops after computing the digest, and nothing is uploaded or updated.
     */
    skipUnchangedCode?: boolean;
  } = {}
) => {
  const { devMode, skipUnchangedCode } = options;
  const lambdaProps = configManager.allLambdasEligibleForHotswap.find(({ name }) => name === stpResourceName);
  if (!lambdaProps) {
    throw new Error(`Function \`${stpResourceName}\` cannot be hot-swapped.`);
  }
  const deployedDigest = skipUnchangedCode ? getDeployedLambdaDigest(lambdaProps) : undefined;

  // Dev mode: use spinners for progress feedback
  const { spinner, packageArtifactsActivity } = devMode
    ? { spinner: tuiManager.createSpinner({ text: 'Packaging function' }), packageArtifactsActivity: undefined }
    : {
        spinner: null,
        packageArtifactsActivity: operationProgress.start({ kind: 'PACKAGE_ARTIFACTS', title: 'Packaging function' })
      };

  const packagingOutput = (await packagingManager
    .packageWorkload({
      jobName: lambdaProps.name,
      packaging: lambdaProps.packaging,
      workloadName: lambdaProps.name,
      runtime: lambdaProps.runtime,
      commandCanUseCache: false,
      ...(deployedDigest && { reusableDigests: [deployedDigest] }),
      target: 'lambda',
      dockerBuildOutputArchitecture: lambdaProps.architecture === 'arm64' ? 'linux/arm64' : 'linux/amd64',
      activity: packageArtifactsActivity
        ? packageArtifactsActivity.declare({
            kind: 'PACKAGE_WORKLOAD',
            title: lambdaProps.name,
            instance: lambdaProps.name,
            label: lambdaProps.name,
            subject: { resource: lambdaProps.nameChain[0]! },
            group: true
          })
        : tuiManager.createSpinnerActivity(spinner, lambdaProps.name)
    })
    .catch((error) => {
      packageArtifactsActivity?.fail(error);
      throw error;
    })) as PackagingOutput;
  const codeUnchanged = packagingOutput.outcome === 'skipped';

  if (packageArtifactsActivity) {
    packageArtifactsActivity.succeed({ message: codeUnchanged ? 'Function code unchanged' : 'Function packaged' });
  } else {
    spinner.success({ details: codeUnchanged ? 'unchanged, already deployed' : `${packagingOutput.size} MB` });
  }

  if (codeUnchanged) {
    return {
      packagingOutput,
      lambdaArn: arns.lambdaFromFullName({
        accountId: globalStateManager.targetAwsAccountId,
        region: globalStateManager.region,
        lambdaAwsName: lambdaProps.resourceName
      }),
      codeUnchanged
    };
  }

  const { artifactInfo, lambdaResourceName, aliasName, durable } = getLambdaFunctionHotswapInformation({
    lambdaProps,
    sharedLayers: []
  });

  // A function packaged again has a built archive and the object it is uploaded to.
  const { artifactName, artifactPath } = artifactInfo;
  const code = packagedLambdaCode(artifactInfo);
  if (!artifactPath) throw new Error(`Function ${artifactName} has no built archive to upload.`);
  const upload = { artifactName, artifactPath, s3Key: code.s3Key };

  // Upload phase
  const uploadSpinner = devMode ? tuiManager.createSpinner({ text: 'Uploading to S3' }) : null;

  if (devMode) {
    await deploymentArtifactManager.uploadLambda(upload);
  } else {
    await operationProgress.run(
      { kind: 'UPLOAD_DEPLOYMENT_ARTIFACTS', title: 'Uploading deployment artifacts' },
      async (uploads) => {
        await deploymentArtifactManager.uploadLambda({
          ...upload,
          activity: uploads.declare({
            kind: 'UPLOAD_PACKAGE',
            title: 'Uploading artifact',
            instance: artifactInfo.artifactName,
            label: lambdaProps.name,
            subject: { resource: lambdaProps.nameChain[0]! }
          })
        });
        uploads.succeed({ message: 'Function code uploaded' });
      }
    );
  }

  if (uploadSpinner) {
    uploadSpinner.success();
  }

  // Hotswap update phase
  const updateSpinner = devMode ? tuiManager.createSpinner({ text: 'Updating function code' }) : null;

  const hotswapUpdateActivity = devMode
    ? undefined
    : operationProgress.start({ kind: 'HOTSWAP_UPDATE', title: 'Performing hotswap update' });

  const { FunctionArn } = await updateFunctionCode({
    workloadName: lambdaProps.name,
    nameChain: lambdaProps.nameChain,
    lambdaResourceName,
    artifactInfo: code,
    aliasName,
    durable,
    devMode,
    parent: hotswapUpdateActivity
  }).catch((error) => {
    hotswapUpdateActivity?.fail(error);
    throw error;
  });

  if (hotswapUpdateActivity) {
    hotswapUpdateActivity.succeed({ message: 'Function code hot-swapped' });
  } else {
    updateSpinner?.success();
  }

  return { packagingOutput, lambdaArn: FunctionArn, codeUnchanged };
};

export type SharedLayerHotswapInformation = {
  layerNumber: number;
  cfLogicalName: string;
  layerName: string;
  /** The content this deployment built, by the hash in its S3 key. */
  identity: string;
  s3Key: string;
  description?: string;
  compatibleRuntimes?: string[];
  /** The version CloudFormation manages and the content it was published from, when the stack has the layer. */
  cfnVersionArn?: string;
  cfnIdentity?: string;
};

type LayerVersionProperties = {
  LayerName?: unknown;
  Description?: unknown;
  CompatibleRuntimes?: unknown;
  Content?: { S3Key?: unknown };
};

const layerProperties = (template: { Resources?: Record<string, unknown> }, cfLogicalName: string) =>
  (template.Resources?.[cfLogicalName] as { Properties?: LayerVersionProperties } | undefined)?.Properties;

/** Every shared chunk layer this deployment's template declares, with the version CloudFormation holds for it. */
export const getSharedLayerHotswapInformation = (): SharedLayerHotswapInformation[] =>
  packagingManager.getLayerArtifacts().flatMap(({ layerNumber, s3Key }) => {
    const cfLogicalName = cfLogicalNames.sharedChunkLayer(layerNumber);
    const properties = layerProperties(templateManager.getTemplate(), cfLogicalName);
    if (typeof properties?.LayerName !== 'string') return [];
    const deployedS3Key = layerProperties(templateManager.oldTemplate, cfLogicalName)?.Content?.S3Key;
    const compatibleRuntimes = properties.CompatibleRuntimes;
    return [
      {
        layerNumber,
        cfLogicalName,
        layerName: properties.LayerName,
        identity: sharedLayerIdentity(s3Key),
        s3Key,
        ...(typeof properties.Description === 'string' ? { description: properties.Description } : {}),
        ...(Array.isArray(compatibleRuntimes) ? { compatibleRuntimes: compatibleRuntimes as string[] } : {}),
        ...(() => {
          const cfnVersionArn = stackManager.existingStackResources.find(
            ({ LogicalResourceId }) => LogicalResourceId === cfLogicalName
          )?.PhysicalResourceId;
          return cfnVersionArn ? { cfnVersionArn } : {};
        })(),
        ...(typeof deployedS3Key === 'string' ? { cfnIdentity: sharedLayerIdentity(deployedS3Key) } : {})
      }
    ];
  });

/** The object and digest of a function's code. Only a function this command did not package has neither. */
export const packagedLambdaCode = ({
  artifactName,
  s3Key,
  digest
}: {
  artifactName: string;
  s3Key: string | null;
  digest: string | null;
}) => {
  if (!s3Key || !digest) throw new Error(`Function ${artifactName} has no packaged code.`);
  return { s3Key, digest };
};

export const getLambdaFunctionHotswapInformation = ({
  lambdaProps,
  sharedLayers
}: {
  lambdaProps: StpLambdaFunction;
  /** From `getSharedLayerHotswapInformation`; empty when the caller updates code alone, as `dev` does. */
  sharedLayers: SharedLayerHotswapInformation[];
}) => {
  const artifactInfo = deploymentArtifactManager.getLambdaS3UploadInfo({
    artifactName: lambdaProps.artifactName,
    packaging: lambdaProps.packaging
  });

  const { deployedLayers, deployedLambdaDigest } = getDeployedLambdaCode(lambdaProps);
  const layers = packagingManager
    .getLayerNumbersForLambda(lambdaProps.name)
    .flatMap((layerNumber) => sharedLayers.filter((layer) => layer.layerNumber === layerNumber));
  const changedLayers = layers.filter(({ layerNumber, identity }) => deployedLayers.get(layerNumber) !== identity);
  const codeChanged = deployedLambdaDigest !== artifactInfo.digest;

  // if alias is part of the current deployment, it means we will be updating
  const aliasName = stackManager.existingStackResources
    .find(({ LogicalResourceId }) => LogicalResourceId === cfLogicalNames.lambdaStpAlias(lambdaProps.name))
    ?.PhysicalResourceId?.split(':')?.[7];

  return {
    workloadName: lambdaProps.name,
    nameChain: lambdaProps.nameChain,
    lambdaResourceName: lambdaProps.resourceName,
    cfLogicalName: lambdaProps.cfLogicalName,
    artifactInfo,
    codeChanged,
    /** The shared layers the function uses, and those whose content differs from what it runs. */
    layers,
    changedLayers,
    needsUpdate: codeChanged || changedLayers.length > 0,
    aliasName,
    /** A durable workflow: each update must publish a version and move the alias, never leave the code on `$LATEST`. */
    durable: Boolean(lambdaProps.durableConfig)
  };
};

/**
 * The name of a Lambda the fast path does not update that uses one of the given shared layers, if there is one. Today
 * every split-bundled Lambda is updated directly; this keeps a future kind of Lambda from running stale shared code.
 */
export const findLambdaOutsideFastPathUsingLayers = ({
  config,
  layerNumbers
}: {
  config: Pick<typeof configManager, 'allLambdasEligibleForHotswap' | 'allLambdasToUpload'>;
  layerNumbers: number[];
}): string | undefined => {
  if (!layerNumbers.length) return undefined;
  const eligible = new Set(config.allLambdasEligibleForHotswap.map(({ name }) => name));
  const changed = new Set(layerNumbers);
  return config.allLambdasToUpload.find(
    ({ name }) =>
      !eligible.has(name) &&
      packagingManager.getLayerNumbersForLambda(name).some((layerNumber) => changed.has(layerNumber))
  )?.name;
};

/**
 * A version of each layer with this deployment's content: CloudFormation's own when it has that content, a version an
 * earlier fast deployment published from it, or a new version published now. Returns the version ARN by layer number.
 */
export const resolveSharedLayerVersions = async (
  layers: SharedLayerHotswapInformation[],
  {
    parent
  }: { /** The activity the publications belong to: the hotswap update or the uploads. */ parent?: Activity } = {}
): Promise<Map<number, string>> => {
  const arns = new Map<number, string>();
  await Promise.all(
    layers.map(async (layer) => {
      if (layer.cfnVersionArn && layer.cfnIdentity === layer.identity) {
        arns.set(layer.layerNumber, layer.cfnVersionArn);
        return;
      }
      const published = (await awsSdkManager.lambda.listLayerVersions({ layerName: layer.layerName })).find(
        ({ description }) => parseFastDeploymentLayerVersion(description) === layer.identity
      );
      if (published) {
        arns.set(layer.layerNumber, published.arn);
        return;
      }
      const endPublish = startTiming('fast-deploy:publish-layer', {
        layer: layer.layerNumber
      });
      const publish = () =>
        awsSdkManager.lambda.publishLayerVersion({
          layerName: layer.layerName,
          description: describeFastDeploymentLayerVersion(layer.description, layer.identity),
          compatibleRuntimes: layer.compatibleRuntimes,
          artifactBucketName: deploymentArtifactManager.deploymentBucketName,
          artifactS3Key: layer.s3Key
        });
      const spec = {
        kind: 'PUBLISH_LAYER_VERSION' as const,
        title: 'Publishing layer version',
        instance: `shared-layer-${layer.layerNumber}`,
        label: `shared layer ${layer.layerNumber}`
      };
      // The uploads start a publication and finish without waiting for it: it ends with its own result.
      const { LayerVersionArn } = parent
        ? await parent.run({ ...spec, outlivesParent: true }, publish)
        : await operationProgress.run(spec, publish);
      endPublish();
      arns.set(layer.layerNumber, requireAwsField(LayerVersionArn, 'LayerVersionArn'));
    })
  );
  return arns;
};

/**
 * Deletes the layer versions fast deployments published that no function of the stack runs any more, so they do not
 * accumulate against the account's code storage. CloudFormation's versions are never touched. Best effort: a version
 * left behind costs storage, not correctness, and the next deployment tries again.
 */
export const deleteSupersededSharedLayerVersions = async ({
  layers,
  functionNames = stackManager.existingStackResources
    .filter(({ ResourceType }) => ResourceType === 'AWS::Lambda::Function')
    .map(({ PhysicalResourceId }) => PhysicalResourceId)
    // A function without a physical ID was never created, so it uses no layer.
    .filter((name): name is string => name !== undefined),
  knownLayerArns = new Map()
}: {
  layers: { layerName: string; cfnVersionArn?: string }[];
  /** The stack's functions; their layers are read unless `knownLayerArns` has them. None once the stack is deleted. */
  functionNames?: string[];
  /** The layer ARNs this deployment just gave a function, so they need not be read back. */
  knownLayerArns?: Map<string, string[]>;
}) => {
  try {
    const candidates = (
      await Promise.all(
        layers.map(async (layer) =>
          (await awsSdkManager.lambda.listLayerVersions({ layerName: layer.layerName }).catch(() => []))
            .filter(({ arn }) => arn !== layer.cfnVersionArn)
            .map((version) => ({ ...version, layerName: layer.layerName }))
        )
      )
    ).flat();
    if (!selectSupersededLayerVersions({ versions: candidates, arnsInUse: [] }).length) return;
    const arnsInUse = (
      await Promise.all(
        functionNames.map(
          async (lambdaResourceName) =>
            knownLayerArns.get(lambdaResourceName) ??
            (await awsSdkManager.lambda.getFunctionLayerArns({ lambdaResourceName }))
        )
      )
    ).flat();
    const superseded = selectSupersededLayerVersions({ versions: candidates, arnsInUse });
    await Promise.all(
      superseded.map(({ layerName, version }) => awsSdkManager.lambda.deleteLayerVersion({ layerName, version }))
    );
    if (superseded.length) tuiManager.debug(`Deleted ${superseded.length} superseded shared layer version(s).`);
  } catch (error) {
    tuiManager.debug(`Could not delete superseded shared layer versions: ${error}`);
  }
};

export const updateFunctionCode = async ({
  workloadName,
  nameChain,
  lambdaResourceName,
  cfLogicalName,
  artifactInfo: { s3Key, digest },
  aliasName,
  durable = false,
  codeChanged = true,
  layers,
  layerArns,
  transitionalLayerArns,
  layerFirst = false,
  deferFinalTags = false,
  devMode,
  parent
}: {
  workloadName: string;
  /** The function's place in the configuration, for the update's subject. */
  nameChain?: string[];
  lambdaResourceName: string;
  cfLogicalName?: string;
  artifactInfo: { s3Key: string; digest: string };
  aliasName?: string;
  /** A durable workflow. Its runs start only on the alias, so an update without one would never reach them. */
  durable?: boolean;
  /** False when only the function's shared layers changed; the code is then left alone. */
  codeChanged?: boolean;
  /** The shared layers the function uses after this update, for its tag. Omitted by `dev`, which leaves layers alone. */
  layers?: { layerNumber: number; layerName: string; identity: string }[];
  /** The version of every shared layer by number. Given only when the function's layers change. */
  layerArns?: Map<number, string>;
  /** A two-generation bridge prepared from the deployed code's imports. Attach it before changing code. */
  transitionalLayerArns?: string[];
  /** Both crossed module graphs were checked against the actual deployed archives. */
  layerFirst?: boolean;
  /** Keep the update pending until the fast deployment has recorded its release. */
  deferFinalTags?: boolean;
  devMode?: boolean;
  /** The hotswap update this function's update belongs to. */
  parent?: Activity;
}) => {
  if (durable && !aliasName) {
    throw new CliError({
      category: 'DEPLOYMENT',
      code: 'DURABLE_WORKFLOW_ALIAS_MISSING',
      message: `Durable workflow \`${workloadName}\` has no \`${awsResourceNames.lambdaStpAlias()}\` alias in the deployed stack, so its code cannot be updated directly.`,
      hints: 'Deploy the stack with `stacktape deploy --full-deploy`. It recreates the alias.'
    });
  }
  const subject = subjectOfNameChain(nameChain);
  // Dev mode shows its own spinner instead.
  const updateStep = devMode
    ? createDetachedActivity()
    : operationProgress.start(
        {
          kind: 'UPDATE_FUNCTION_CODE',
          title: 'Updating function code',
          instance: workloadName,
          label: workloadName,
          ...(subject && { subject })
        },
        parent
      );

  // Mark the runtime identity pending before a switch. Keep the artifact digest valid for a layer-only update:
  // invalidating it would incorrectly force a code upload when retrying an interrupted configuration update.
  await awsSdkManager.lambda.tagFunction({
    lambdaArn: arns.lambdaFromFullName({
      accountId: globalStateManager.targetAwsAccountId,
      region: globalStateManager.region,
      lambdaAwsName: lambdaResourceName
    }),
    tags: [
      { key: tagNames.codeDigest(), value: 'updating' },
      ...(codeChanged ? [{ key: tagNames.artifactDigest(), value: 'updating' }] : []),
      ...(layerArns && layers?.length ? [{ key: tagNames.sharedLayers(), value: 'updating' }] : [])
    ]
  });
  let FunctionArn = arns.lambdaFromFullName({
    accountId: globalStateManager.targetAwsAccountId,
    region: globalStateManager.region,
    lambdaAwsName: lambdaResourceName
  });
  if (codeChanged && layerArns && layers?.length && !transitionalLayerArns && !layerFirst) {
    throw new Error('A code and shared-layer update requires a safe transitional layer.');
  }
  // Both code generations load with the bridge. Once the new code is active, drop the old chunks by attaching the
  // canonical layer. Release templates always name that clean artifact, never the temporary union.
  let updatedLayerArns: string[] | undefined;
  if (layerArns && layers?.length) {
    updatedLayerArns =
      (cfLogicalName && resolveTemplateLayerArns(templateManager.getTemplate(), cfLogicalName, layerArns)) ||
      replaceSharedLayerArns(
        await awsSdkManager.lambda.getFunctionLayerArns({ lambdaResourceName }),
        layers.flatMap(({ layerNumber, layerName }) => {
          const arn = layerArns.get(layerNumber);
          return arn ? [{ layerName, arn }] : [];
        })
      );
  }
  const endUpdate = startTiming('fast-deploy:update-function', {
    workload: workloadName,
    codeChanged,
    layerFirst,
    bridge: Boolean(transitionalLayerArns)
  });
  const attachLayers = async (layerArns: string[]) => {
    const update = await awsSdkManager.lambda.updateFunctionLayers({ lambdaResourceName, layerArns });
    if (update.LastUpdateStatus !== 'Successful') await awsSdkManager.lambda.waitUntilUpdated({ lambdaResourceName });
  };
  if (layerFirst && updatedLayerArns) await attachLayers(updatedLayerArns);
  if (transitionalLayerArns) await attachLayers(transitionalLayerArns);
  if (codeChanged) {
    const update = await awsSdkManager.lambda.updateFunctionCode({
      lambdaResourceName,
      artifactBucketName: awsResourceNames.deploymentBucket(globalStateManager.targetStack.globallyUniqueStackHash),
      artifactS3Key: s3Key
    });
    FunctionArn = requireAwsField(update.FunctionArn, 'FunctionArn');
    if (update.LastUpdateStatus !== 'Successful') await awsSdkManager.lambda.waitUntilUpdated({ lambdaResourceName });
  }
  if (!layerFirst && updatedLayerArns) await attachLayers(updatedLayerArns);
  if (aliasName) {
    const { Version: version } = await awsSdkManager.lambda.publishVersion({
      lambdaResourceName,
      description: durable ? getPublishedVersionDescription(globalStateManager.invocationId) : undefined
    });
    await awsSdkManager.lambda.updateAlias({
      lambdaResourceName,
      aliasName,
      version: requireAwsField(version, 'Version')
    });
  }
  // Written last: the next deployment skips a function whose digest tag already matches its code. Without the tag the
  // next deployment updates the function again, so a failure here does not fail this one.
  const tagUpdatedFunction = () =>
    awsSdkManager.lambda
      .tagFunction({
        lambdaArn: FunctionArn,
        tags: [
          { key: tagNames.codeDigest(), value: getFunctionCodeDigest(digest, layers) },
          { key: tagNames.artifactDigest(), value: digest },
          ...(layers?.length ? [{ key: tagNames.sharedLayers(), value: formatSharedLayersTag(layers) }] : [])
        ]
      })
      .catch((error) => tuiManager.warn(`Could not tag ${workloadName} with its code digest: ${error}`));
  if (!deferFinalTags) await tagUpdatedFunction();

  updateStep.succeed();

  endUpdate();
  return { FunctionArn, updatedLayerArns, tagUpdatedFunction };
};
