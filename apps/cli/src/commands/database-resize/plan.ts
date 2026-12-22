import type { RdsEngine } from '@stacktape/config/relational-databases';
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import type { StpRelationalDatabase } from '@domain-services/config-manager/resolved-types/relational-databases';
import type { ResizePlan } from '@domain-services/database-resize/types';
import { isDeepStrictEqual } from 'node:util';
import { classifyStage, inferStageNameKind, type StageType } from '@stacktape/console-api/stages';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { isAuroraEngine } from 'src/aws/rds-engines';

/** AWS allows 15 Aurora readers and 15 read replicas of an RDS instance. */
const MAX_MEMBERS = 16;

type DeployedResource = { LogicalResourceId?: string; PhysicalResourceId?: string };

/**
 * What a deployed database is to become: its instances by their AWS names, each with its target size. Undefined for a
 * database that is not deployed yet. Instances the config adds are left out: CloudFormation creates them.
 *
 * With `template`, the sizes are the ones the final template gives CloudFormation, after overrides and transforms:
 * CloudFormation would otherwise change the instance a second time, in place, to the template's size. Without it, the
 * config's sizes are used.
 */
export const resizePlanFromConfig = ({
  database,
  stackResources,
  template
}: {
  database: StpRelationalDatabase;
  stackResources: DeployedResource[];
  template?: CloudFormationTemplate;
}): ResizePlan | undefined => {
  const physicalId = (logicalId: string) =>
    stackResources.find(({ LogicalResourceId }) => LogicalResourceId === logicalId)?.PhysicalResourceId;
  const properties = (logicalId: string) =>
    (template?.Resources?.[logicalId] as { Properties?: Record<string, unknown> } | undefined)?.Properties;
  const sizeIn = (logicalId: string, configured: string) => {
    const fromTemplate = properties(logicalId)?.DBInstanceClass;
    return typeof fromTemplate === 'string' ? fromTemplate : configured;
  };
  const { name, engine } = database;

  if (!isAuroraEngine(engine.type)) {
    const { primaryInstance, readReplicas } = (engine as RdsEngine).properties;
    const instanceId = physicalId(cfLogicalNames.dbInstance(name));
    if (!instanceId) return undefined;
    return {
      kind: 'rds',
      resourceName: name,
      instanceId,
      targetClass: sizeIn(cfLogicalNames.dbInstance(name), primaryInstance.instanceSize),
      replicas: (readReplicas ?? []).flatMap(({ instanceSize }, index) => {
        const replicaId = physicalId(cfLogicalNames.dbReplica(name, index));
        return replicaId
          ? [{ instanceId: replicaId, targetClass: sizeIn(cfLogicalNames.dbReplica(name, index), instanceSize) }]
          : [];
      })
    };
  }

  const clusterId = physicalId(cfLogicalNames.auroraDbCluster(name));
  if (!clusterId) return undefined;
  const serverless = engine.type === 'aurora-mysql-serverless-v2' || engine.type === 'aurora-postgresql-serverless-v2';
  const classes = serverless
    ? Array.from({ length: (engine.properties.serverlessReadersCount || 0) + 1 }, () => 'db.serverless')
    : engine.type === 'aurora-mysql' || engine.type === 'aurora-postgresql'
      ? engine.properties.instances.map(({ instanceSize }) => instanceSize)
      : [];
  return {
    kind: 'aurora',
    resourceName: name,
    clusterId,
    instances: classes.flatMap((targetClass, index) => {
      const instanceId = physicalId(cfLogicalNames.auroraDbInstance(name, index));
      return instanceId
        ? [{ instanceId, targetClass: sizeIn(cfLogicalNames.auroraDbInstance(name, index), targetClass) }]
        : [];
    }),
    ...(scalingOf(properties(cfLogicalNames.auroraDbCluster(name))?.ServerlessV2ScalingConfiguration) ??
      (serverless
        ? {
            // The same defaults the template uses.
            serverlessV2Scaling: {
              minCapacity: engine.properties.minCapacity || 0,
              maxCapacity: engine.properties.maxCapacity || 10
            }
          }
        : {}))
  };
};

const scalingOf = (value: unknown) => {
  const { MinCapacity, MaxCapacity } = (value ?? {}) as { MinCapacity?: unknown; MaxCapacity?: unknown };
  return typeof MinCapacity === 'number' && typeof MaxCapacity === 'number'
    ? { serverlessV2Scaling: { minCapacity: MinCapacity, maxCapacity: MaxCapacity } }
    : undefined;
};

export type DatabaseTemplateChange = {
  /** The size of at least one of the database's instances differs between the two templates. */
  changesSize: boolean;
  /** Every other difference in the database's own resources, as `LogicalId.Property`. Empty for a size-only change. */
  otherChanges: string[];
};

/** Properties a size change may touch: the class, and for Aurora the capacity range a Serverless v2 instance needs. */
const SIZE_PROPERTIES: Record<string, string[]> = {
  'AWS::RDS::DBInstance': ['DBInstanceClass'],
  'AWS::RDS::DBCluster': ['ServerlessV2ScalingConfiguration']
};

const sizePropertiesOf = (type: unknown) => (typeof type === 'string' ? SIZE_PROPERTIES[type] : undefined) ?? [];

/**
 * Compares the database's own resources in the deployed and the new template: its instances, replicas, cluster,
 * parameter and option groups, subnet group and security group. A short-pause resize is offered only when nothing but
 * the size differs, because CloudFormation applies the rest in the same update.
 */
export const describeDatabaseTemplateChange = ({
  databaseName,
  oldTemplate,
  newTemplate
}: {
  databaseName: string;
  oldTemplate: CloudFormationTemplate | undefined;
  newTemplate: CloudFormationTemplate;
}): DatabaseTemplateChange => {
  const members = Array.from({ length: MAX_MEMBERS }, (_, index) => index);
  const logicalIds = [
    cfLogicalNames.dbInstance(databaseName),
    cfLogicalNames.auroraDbCluster(databaseName),
    ...members.map((index) => cfLogicalNames.dbReplica(databaseName, index)),
    ...members.map((index) => cfLogicalNames.auroraDbInstance(databaseName, index)),
    cfLogicalNames.dbInstanceParameterGroup(databaseName),
    cfLogicalNames.auroraDbClusterParameterGroup(databaseName),
    cfLogicalNames.auroraDbInstanceParameterGroup(databaseName),
    cfLogicalNames.dbOptionGroup(databaseName),
    cfLogicalNames.dbSubnetGroup(databaseName),
    cfLogicalNames.dbSecurityGroup(databaseName)
  ];
  let changesSize = false;
  const otherChanges: string[] = [];
  // The deployed template was parsed from text; the new one is built in memory and can hold `undefined` members. Both
  // are compared as the JSON CloudFormation gets.
  const asDeployed = (resource: unknown) =>
    resource === undefined ? undefined : (JSON.parse(JSON.stringify(resource)) as Record<string, unknown>);
  for (const logicalId of new Set(logicalIds)) {
    const before = asDeployed(oldTemplate?.Resources?.[logicalId]);
    const after = asDeployed(newTemplate.Resources?.[logicalId]);
    if (!before && !after) continue;
    if (!before || !after) {
      otherChanges.push(`${logicalId} is ${after ? 'added' : 'removed'}`);
      continue;
    }
    const sizeProperties = sizePropertiesOf(after.Type);
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (key === 'Properties') continue;
      if (!isDeepStrictEqual(before[key], after[key])) otherChanges.push(`${logicalId}.${key}`);
    }
    const propertiesBefore = (before.Properties ?? {}) as Record<string, unknown>;
    const propertiesAfter = (after.Properties ?? {}) as Record<string, unknown>;
    for (const property of new Set([...Object.keys(propertiesBefore), ...Object.keys(propertiesAfter)])) {
      if (isDeepStrictEqual(propertiesBefore[property], propertiesAfter[property])) continue;
      if (!sizeProperties.includes(property)) otherChanges.push(`${logicalId}.${property}`);
      else if (property === 'DBInstanceClass') changesSize = true;
    }
  }
  return { changesSize, otherChanges };
};

/**
 * Whether the stage is known not to be production: the config or the Console says so, or its name has a word such as
 * `dev` or `staging`. A name that says nothing (`main`) counts as production.
 */
export const isKnownNonProductionStage = ({
  stageName,
  explicitStageType,
  consoleStageType
}: {
  stageName: string;
  explicitStageType?: StageType | null;
  consoleStageType?: StageType | null;
}) => {
  const { isProduction, source } = classifyStage({ stageName, explicitStageType, consoleStageType });
  if (source !== 'inferred') return !isProduction;
  return inferStageNameKind(stageName) === 'non-production';
};

export type DatabaseResizeFlag = 'short-pause' | 'plain';

/**
 * How a database that can take the short pause is resized. Nothing but the flag or an answer starts the short-pause
 * path: it takes longer and keeps an instance for a day, and a deploy that cannot ask must not change what CI does
 * today. On a stage that is not known to be non-production, `--yes` does not answer the question.
 */
export const chooseResizeMode = ({
  flag,
  canAsk,
  autoConfirm,
  knownNonProduction
}: {
  flag: DatabaseResizeFlag | undefined;
  canAsk: boolean;
  autoConfirm: boolean;
  knownNonProduction: boolean;
}): 'short-pause' | 'plain' | 'ask' => {
  if (flag) return flag;
  if (!canAsk) return 'plain';
  if (autoConfirm && knownNonProduction) return 'plain';
  return 'ask';
};
