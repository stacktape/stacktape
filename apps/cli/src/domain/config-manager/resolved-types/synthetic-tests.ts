import type { SyntheticTest } from '@stacktape/config/synthetic-tests';

export type StpSyntheticTest = SyntheticTest['properties'] & {
  name: string;
  type: SyntheticTest['type'];
  configParentResourceType: SyntheticTest['type'];
  nameChain: string[];
  // Set by the config's defaults when the config leaves them out.
  scheduleRate: string;
  timeoutSeconds: number;
  memory: number;
  retentionDays: number;
};
