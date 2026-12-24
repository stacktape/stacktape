import type { TemplateDiff } from '@aws-cdk/cloudformation-diff';
import { cloudformationDiff } from '@utils/cloudformation-diff';

/** An existing resource whose changed properties CloudFormation updates in place when it can, and otherwise replaces. */
export type ConditionalReplacement = { logicalId: string; properties: string[] };

/**
 * The existing resources an update replaces, and those it may replace. A property AWS documents as "Update requires:
 * Replacement" (CloudFormation's change set says `Replacement: True`) replaces the resource. A conditionally
 * create-only property (`Replacement: Conditional`, such as `MultiAZ` or `BackupRetentionPeriod` of a database
 * instance) is updated in place, and the resource is replaced only when AWS cannot make the change.
 */
export const findReplacements = (templateDiff: TemplateDiff, existingResources: Set<string>) => {
  const { ResourceImpact } = cloudformationDiff();
  const replaced: string[] = [];
  const conditional: ConditionalReplacement[] = [];
  templateDiff.resources?.forEachDifference((logicalId, diff) => {
    if (!existingResources.has(logicalId)) return;
    if (diff.changeImpact === ResourceImpact.WILL_REPLACE) {
      replaced.push(logicalId);
    } else if (diff.changeImpact === ResourceImpact.MAY_REPLACE) {
      const properties = Object.entries(diff.propertyUpdates)
        .filter(([, update]) => update.changeImpact === ResourceImpact.MAY_REPLACE)
        .map(([name]) => name);
      conditional.push({ logicalId, properties: properties.toSorted() });
    }
  });
  return {
    replaced: replaced.toSorted(),
    conditional: conditional.toSorted((a, b) => a.logicalId.localeCompare(b.logicalId))
  };
};

/**
 * Why an update rolls back on failure although automatic rollback is off: CloudFormation replaces resources only in a
 * deploy it may roll back. Names a resource as replaced only when the update certainly replaces it.
 */
export const describeRollbackForReplacements = ({
  replaced,
  conditional,
  mayReplaceIndirectly
}: {
  replaced: string[];
  conditional: ConditionalReplacement[];
  mayReplaceIndirectly: boolean;
}): string | undefined => {
  if (replaced.length) {
    return `This deploy replaces ${replaced.join(', ')}. CloudFormation replaces resources only in a deploy it may roll back, so if this deploy fails, it is rolled back.`;
  }
  if (conditional.length) {
    const changes = conditional.map(({ logicalId, properties }) => `${properties.join(', ')} of ${logicalId}`);
    return `This deploy changes ${changes.join('; ')}. CloudFormation updates such a property in place and replaces the resource only when AWS cannot make the change. It replaces resources only in a deploy it may roll back, so if this deploy fails, it is rolled back.`;
  }
  if (mayReplaceIndirectly) {
    return 'This deploy changes template mappings, conditions or parameters, which can replace resources. CloudFormation replaces resources only in a deploy it may roll back, so if this deploy fails, it is rolled back.';
  }
  return undefined;
};
