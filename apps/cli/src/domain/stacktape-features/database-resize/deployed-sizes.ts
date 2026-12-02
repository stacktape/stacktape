import type { DatabaseResizeRecord } from '@domain-services/database-resize/types';

/**
 * While `autoResize` is on, the size a database runs on wins over `instanceSize` in the config, which is only the size it
 * is created with. A deploy decides the size of each instance before it builds the template (`freezeAutoResizedSizes`):
 * the size the deployed template names, so CloudFormation changes no size. A move that is half-way counts with the size
 * it moves to: the deploy finishes it before CloudFormation runs. The database resolver uses these sizes wherever the
 * size feeds the template.
 */
const frozen = new Map<string, string>();

/** The size a database instance runs on, by its identifier, when a deploy froze it. */
export const frozenInstanceClass = (instanceId: string): string | undefined => frozen.get(instanceId);

export const setFrozenInstanceClasses = (classes: Record<string, string>) => {
  frozen.clear();
  for (const [instanceId, instanceClass] of Object.entries(classes)) frozen.set(instanceId, instanceClass);
};

/**
 * The size each instance runs on, or moves to when a resize of it is half-way. Instances AWS does not have are left out:
 * a database that does not exist yet is created with `instanceSize`.
 */
export const readDeployedSizes = async ({
  resourceName,
  instanceIds,
  describeInstanceClass,
  record
}: {
  resourceName: string;
  instanceIds: string[];
  describeInstanceClass: (instanceId: string) => Promise<string | undefined>;
  record: DatabaseResizeRecord | undefined;
}): Promise<Record<string, string>> => {
  const entry = record?.databases[resourceName];
  const sizes: Record<string, string> = {};
  for (const instanceId of instanceIds) {
    const moving = entry?.phase === 'in-progress' ? entry.targets[instanceId] : undefined;
    const live = moving ?? (await describeInstanceClass(instanceId));
    if (live) sizes[instanceId] = live;
  }
  return sizes;
};
