import { ResourceImpact } from '@aws-cdk/cloudformation-diff';

// Only `stacktape dev` uses the dev agent role, so a stack it did not create no longer has one.
const everyStack = { StpDevAgentRole: ResourceImpact.WILL_DESTROY };

/**
 * CloudFormation resources that the v3 → v4 upgrade intentionally replaces or removes, per baseline case. Each entry is
 * documented in the upgrade guide (`apps/docs/content/getting-started/upgrading-from-v3.mdx`). Stateful resources
 * never belong here: the spec fails on them before consulting this list.
 */
export const expectedV3UpgradeChanges: Record<string, Record<string, ResourceImpact>> = {
  'aurora-streaming': everyStack,
  // A stack with nothing to tag no longer gets the internal tagging schedule.
  'serverless-api': {
    ...everyStack,
    StpStpCustomTaggingScheduleRule: ResourceImpact.WILL_DESTROY,
    StpStpCustomTaggingScheduleRulePermission: ResourceImpact.WILL_DESTROY
  },
  // The default container `stopTimeout` changed from 2 to 30 seconds. A task definition is immutable, so the upgrade
  // registers a new revision and the service rolls to it, exactly as for a code change.
  'container-platform': {
    ...everyStack,
    WebTaskDefinition: ResourceImpact.WILL_REPLACE,
    WorkerTaskDefinition: ResourceImpact.WILL_REPLACE,
    // A CDN gets the origin-response edge Lambda only when a bucket sets custom metadata headers, its only use.
    CdnOriginResponseLambdaEdgeLambdaCustomResource: ResourceImpact.WILL_DESTROY,
    // A service with a fixed instance count (1 and 1 here) gets no scaling policies; they could never act.
    WebEcsServiceAverageCpuUtilizationScalingPolicy: ResourceImpact.WILL_DESTROY,
    WebEcsServiceAverageMemoryUtilizationScalingPolicy: ResourceImpact.WILL_DESTROY,
    WorkerEcsServiceAverageCpuUtilizationScalingPolicy: ResourceImpact.WILL_DESTROY,
    WorkerEcsServiceAverageMemoryUtilizationScalingPolicy: ResourceImpact.WILL_DESTROY
  }
};

/**
 * Properties of stateful resources that the v3 → v4 upgrade changes in place, per baseline case. CloudFormation marks
 * them `Replacement: Conditional`: it replaces the resource only when AWS cannot make the change. Each entry is
 * documented in the upgrade guide. Any other change to a stateful resource fails the spec.
 */
export const expectedV3StatefulUpdates: Record<string, Record<string, string[]>> = {
  // v3 left both out when the config did not set them. v4 writes the defaults (false, 1 day), because CloudFormation
  // keeps the old value when a property disappears from the template. A database that already runs with them is not
  // changed.
  'container-platform': { PostgresDbInstance: ['MultiAZ', 'BackupRetentionPeriod'] }
};
