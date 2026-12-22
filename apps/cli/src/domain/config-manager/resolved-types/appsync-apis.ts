import type { AppSyncApi } from '@stacktape/config/appsync-apis';

export type StpAppSyncApi = AppSyncApi['properties'] & {
  name: string;
  type: AppSyncApi['type'];
  configParentResourceType: AppSyncApi['type'];
  nameChain: string[];
  // Set by the config's defaults when the config leaves them out.
  schemaFilePath: string;
  queryDepthLimit: number;
  resolverCountLimit: number;
};
