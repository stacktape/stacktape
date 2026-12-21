import type { Convex } from '@stacktape/config/convex';
import type { RelationalDatabase } from '@stacktape/config/relational-databases';
import type { ResourceOverrides } from '@stacktape/config/shared';

export type StpRelationalDatabase = Omit<RelationalDatabase['properties'], 'deletionProtection'> & {
  /** Resolved for the stage: `'production'` is `true` on a production stage (`resolveDatabaseDeletionProtection`). */
  deletionProtection?: boolean;
  /** The config's own value, before it was resolved for the stage. */
  deletionProtectionSetting?: boolean | 'production';
  name: string;
  type: RelationalDatabase['type'];
  configParentResourceType: RelationalDatabase['type'] | Convex['type'];
  nameChain: string[];
  /** The overrides written in the config, keyed by CloudFormation logical name. */
  overrides?: ResourceOverrides;
};
export type NormalizedSQLEngine = Exclude<
  StpRelationalDatabase['engine']['type'],
  'aurora-postgresql-serverless-v2' | 'aurora-mysql-serverless-v2'
>;
