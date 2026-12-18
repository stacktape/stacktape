import { operationProgress, type Activity } from '@application-services/operation-manager';
import { configManager } from '@domain-services/config-manager';
import type { deploymentArtifactManager } from '@domain-services/deployment-artifact-manager';
import type { PackagingManager } from '@domain-services/packaging-manager';
import { declareReleaseCommand } from '@domain-services/release-command';

/**
 * The work of a deploy, declared once its configuration is resolved and before anything is built: the packaging of
 * every workload, the upload of every artifact, the release command and the steps after the deployment. A reader of
 * the operation sees the whole deploy from its start. What does not run ends as skipped.
 *
 * Not declared: work found only while it runs (the shared layer, built when functions share dependencies), the stack
 * operation, which is a CloudFormation operation or direct code updates depending on the build, and the cleanup steps
 * that run only when there is something to clean up. The hooks are declared where they are registered.
 */
export const declareDeployWork = ({
  packaging,
  deploymentArtifacts
}: {
  packaging: Pick<PackagingManager, 'planAllWorkloads'>;
  deploymentArtifacts: Pick<typeof deploymentArtifactManager, 'declareUploads' | 'declareBucketSyncs'>;
}) => {
  const packagingActivity = operationProgress.declare({
    kind: 'PACKAGE_ARTIFACTS',
    title: 'Packaging workloads',
    phase: 'BUILD_AND_PACKAGE'
  });
  const uploadActivity = operationProgress.declare({
    kind: 'UPLOAD_DEPLOYMENT_ARTIFACTS',
    title: 'Uploading deployment artifacts',
    phase: 'UPLOAD'
  });
  const bucketSyncActivity: Activity | undefined = configManager.allBucketsToSync.length
    ? operationProgress.declare({
        kind: 'SYNC_BUCKET',
        title: 'Syncing directories into buckets',
        phase: 'POST_DEPLOY'
      })
    : undefined;
  return {
    packaging: packaging.planAllWorkloads(packagingActivity, { commandCanUseCache: true }),
    uploads: { activity: uploadActivity, uploads: deploymentArtifacts.declareUploads(uploadActivity) },
    releaseCommand: declareReleaseCommand(),
    bucketSync: bucketSyncActivity && {
      activity: bucketSyncActivity,
      uploads: deploymentArtifacts.declareBucketSyncs(bucketSyncActivity)
    },
    cacheInvalidation: configManager.allResourcesWithCdnsToInvalidate.length
      ? operationProgress.declare({ kind: 'INVALIDATE_CACHE', title: 'Invalidating CDN caches', phase: 'POST_DEPLOY' })
      : undefined
  };
};

export type DeployWork = ReturnType<typeof declareDeployWork>;
