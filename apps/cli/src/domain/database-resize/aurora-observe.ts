import type { DBCluster, DBInstance } from '@aws-sdk/client-rds';
import type { AuroraResizePlan, ResizeIo } from './types';

/** What AWS shows for the cluster of a plan: the cluster, and every instance in it. */
export type AuroraObservation = { cluster: DBCluster | undefined; instances: DBInstance[] };

export const observeAurora = async (plan: AuroraResizePlan, io: ResizeIo): Promise<AuroraObservation> => {
  const [cluster, instances] = await Promise.all([
    io.rds.describeCluster(plan.clusterId),
    io.rds.listClusterInstances(plan.clusterId)
  ]);
  return { cluster, instances };
};
