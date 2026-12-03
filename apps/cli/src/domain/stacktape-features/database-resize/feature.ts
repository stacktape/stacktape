import { readFileSync } from 'node:fs';
import type { StpRelationalDatabase } from '@domain-services/config-manager/resolved-types/relational-databases';
import { DATABASE_RESIZE_RECORD_S3_KEY } from '@domain-services/database-resize/types';
import { bundledSnapshotPath } from '@domain-services/price-estimate/snapshot';
import {
  AUTO_RESIZE_SETTINGS_FIELDS,
  type AutoResizeDatabase,
  type AutoResizeSettings,
  type AutoResizeTiming,
  DEFAULT_TIMING,
  type SizeStep
} from '@helper-lambdas/databaseResize/contract';
import { placeInBounds, sizeLadder } from '@helper-lambdas/databaseResize/sizes';
import { MINIMUM_COVERAGE } from '@helper-lambdas/stageCheck/checks/database-size/decide';
import type { StagePowerSettings } from '@helper-lambdas/stagePower/contract';
import { awakeHoursShare } from '@stacktape/cost/sleep-plan';
import type { RdsEngine } from '@stacktape/config/relational-databases';
import type { StpIamRoleStatement } from '@stacktape/config/shared';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { parsePriceSnapshot, type PriceSnapshot } from '@stacktape/pricing/snapshot';
import { CliError } from '@utils/errors';
import { localStatePaths } from 'src/config/local-state-paths';
import type { FeatureContext, StacktapeFeatureDefinition } from '../definitions';
import { sleepingDatabasesOf } from '../stage-power-feature';
import {
  allowCostMetrics,
  allowDeletingLogGroupsOfRemovedRdsInstances,
  allowOnResourcesTaggedWithStack,
  allowOnStackResources,
  allowReadOnly,
  allowTaggingOfResourcesTaggedWithStack,
  allowTagsInheritedFromStackResources,
  denyLogGroupsOfStackInstances,
  denyOnStackResources,
  stackResource
} from '../role-statements';

/**
 * `autoResize` on a relational database: Stacktape keeps the instance size right within the config's bounds, without
 * a person watching. The `database-size` stage check proposes moves, the `database-resize` workflow carries them out
 * with the short-pause steps of `src/domain/database-resize`. See `helper-lambdas/databaseResize/contract.ts`.
 */

/** Test only: JSON with fields of `AutoResizeTiming`, so a real-AWS scenario does not wait days. */
export const AUTO_RESIZE_TEST_TIMING_ENV = 'STP_INTERNAL_AUTO_RESIZE_TEST_TIMING';
/**
 * Test only: the identifier of an RDS instance of another stack. The settings then name it instead of the stack's own
 * database, while the workflow's role stays what this stack's template gives it, so the real-AWS scenario can show
 * that AWS refuses the role on another stack's database.
 */
export const AUTO_RESIZE_TEST_FOREIGN_DATABASE_ENV = 'STP_INTERNAL_AUTO_RESIZE_TEST_FOREIGN_DATABASE';

/** The engines the short-pause steps move: RDS through Blue/Green, Aurora through a temporary instance. */
const RDS_ENGINES = new Set(['postgres', 'mysql', 'mariadb']);
const AURORA_ENGINES = new Set(['aurora-postgresql', 'aurora-mysql']);

const configError = (resourceName: string, message: string) =>
  new CliError({
    category: 'CONFIG_VALIDATION',
    code: 'CONFIG_AUTO_RESIZE_INVALID',
    message: `Database \`${resourceName}\`: ${message}`,
    hints: 'See https://docs.stacktape.com/resources/databases/relational-database/#automatic-resizing'
  });

/** The configured instance sizes of a database, by physical instance name. */
export const configuredSizes = (database: StpRelationalDatabase, stackName: string): Record<string, string> => {
  const { engine, name } = database;
  if (AURORA_ENGINES.has(engine.type)) {
    const instances = (engine.properties as { instances?: { instanceSize: string }[] }).instances ?? [];
    return Object.fromEntries(
      instances.map(({ instanceSize }, index) => [
        awsResourceNames.auroraDbInstance(name, stackName, index),
        instanceSize
      ])
    );
  }
  const { primaryInstance, readReplicas = [] } = engine.properties as RdsEngine['properties'];
  return {
    [awsResourceNames.dbInstance(name, stackName)]: primaryInstance.instanceSize,
    ...Object.fromEntries(
      readReplicas.map(({ instanceSize }, index) => [
        awsResourceNames.dbReplicaInstance(name, stackName, index),
        instanceSize
      ])
    )
  };
};

let snapshot: PriceSnapshot | null | undefined;
/** The newest local copy of the AWS price list, read once per command, as spend protection does. */
const localSnapshot = () => {
  if (snapshot === undefined) {
    const read = (path: string) => {
      try {
        return parsePriceSnapshot(new Uint8Array(readFileSync(path)));
      } catch {
        return undefined;
      }
    };
    const copies = [read(localStatePaths.priceSnapshotCacheFile()), read(bundledSnapshotPath)].filter(
      (copy): copy is PriceSnapshot => Boolean(copy)
    );
    snapshot = copies.toSorted((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0] ?? null;
  }
  return snapshot;
};

const number = (value: string | undefined) => {
  const parsed = Number.parseFloat(value ?? '');
  return Number.isFinite(parsed) ? parsed : null;
};

/**
 * The sizes from `smallest` to `largest` with their vCPUs, memory and hourly list price in the region. A size the price
 * list does not have for the engine anywhere is left out: AWS does not offer it. Without a price list, every size of
 * the family stays, unpriced; the workflow checks at run time that AWS offers the size.
 */
export const buildSizeLadder = ({
  smallest,
  largest,
  engineType,
  multiAz,
  region,
  prices = localSnapshot()
}: {
  smallest: string;
  largest: string;
  engineType: string;
  multiAz: boolean;
  region: string;
  prices?: PriceSnapshot | null;
}): SizeStep[] => {
  const classes = sizeLadder(smallest, largest) ?? [];
  const engine = engineType.startsWith('aurora-postgresql')
    ? 'aurora-postgresql'
    : engineType.startsWith('aurora-mysql')
      ? 'aurora-mysql'
      : engineType;
  const productOf = (instanceClass: string) =>
    prices?.products[`RDS-instance-${multiAz ? 'multi-az-' : ''}${instanceClass}-${engine}`] ??
    prices?.products[`RDS-instance-${instanceClass}-${engine}`];
  const known = prices ? classes.filter((instanceClass) => productOf(instanceClass)) : classes;
  // The bounds themselves always stay, priced or not: the config named them.
  return classes
    .filter((instanceClass) => known.includes(instanceClass) || instanceClass === smallest || instanceClass === largest)
    .map((instanceClass) => {
      const product = productOf(instanceClass);
      const regional = product?.[region];
      const metadata = (regional ?? Object.values(product ?? {})[0])?.ADDITIONAL_METADATA;
      return {
        instanceClass,
        vcpu: number(metadata?.vCpu),
        memoryGib: number(metadata?.memory),
        usdPerHour: regional?.currency === 'USD' ? number(regional.pricePerUnit) : null
      };
    });
};

const testTiming = (): Partial<AutoResizeTiming> | undefined => {
  const raw = process.env[AUTO_RESIZE_TEST_TIMING_ENV];
  if (!raw) return undefined;
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(parsed).filter(
      ([key, value]) => key in DEFAULT_TIMING || (key === 'dueInMinutes' && typeof value === 'number')
    )
  ) as Partial<AutoResizeTiming>;
};

/** Checks one database's `autoResize` and describes it for the settings record. */
export const describeAutoResizeDatabase = (
  database: StpRelationalDatabase,
  { stackName, region }: { stackName: string; region: string }
): AutoResizeDatabase | undefined => {
  const { autoResize, engine, name } = database;
  if (!autoResize) return undefined;
  const kind = RDS_ENGINES.has(engine.type) ? 'rds' : AURORA_ENGINES.has(engine.type) ? 'aurora' : undefined;
  if (kind === 'aurora') {
    // Aurora fills its memory with its own cache, so the free-memory rules cannot judge it. Measured on db.t4g.medium
    // (B4c, Dec 2026): a busy Aurora PostgreSQL writer kept 6–10% free (60% idle) and its reader 2.5%, and Aurora MySQL
    // reserves more memory on a larger size. A busy cluster would move up for nothing and never move down. The steps and
    // the role statements below support Aurora; until the rules can, an Aurora cluster is resized by a person.
    throw configError(
      name,
      `autoResize works with RDS for PostgreSQL, MySQL and MariaDB, not with Aurora (\`${engine.type}\`): a busy Aurora database fills most of its memory with its cache, so its free memory does not show whether another size fits. Change instanceSize and deploy, or run \`stacktape database resize\`, which both resize with a pause of seconds.`
    );
  }
  if (!kind) {
    throw configError(
      name,
      `autoResize works with PostgreSQL, MySQL, MariaDB and Aurora with fixed instance sizes, not with \`${engine.type}\`.${engine.type.endsWith('serverless-v2') ? ' Aurora Serverless v2 changes its capacity by itself between minCapacity and maxCapacity.' : ''}`
    );
  }
  const { smallest, largest, approval = 'production' } = autoResize;
  const ladder = sizeLadder(smallest, largest);
  if (!ladder) {
    throw configError(
      name,
      `autoResize.smallest (${smallest}) and autoResize.largest (${largest}) must be sizes of one family, such as db.t4g.small and db.t4g.xlarge, with smallest not larger than largest.`
    );
  }
  if (!['always', 'production', 'never'].includes(approval)) {
    throw configError(name, 'autoResize.approval must be `always`, `production` or `never`.');
  }
  const sizes = configuredSizes(database, stackName);
  const instanceIds = Object.keys(sizes);
  if (!instanceIds.length) throw configError(name, 'autoResize needs at least one instance.');
  const distinct = [...new Set(Object.values(sizes))];
  if (distinct.length > 1) {
    throw configError(
      name,
      `with autoResize every instance moves to the same size together, so they must all start on one size. They have ${distinct.join(', ')}.`
    );
  }
  if (placeInBounds(distinct[0]!, { smallest, largest }) !== 'inside') {
    throw configError(
      name,
      `instanceSize ${distinct[0]} must be between autoResize.smallest (${smallest}) and autoResize.largest (${largest}).`
    );
  }
  const multiAz = kind === 'rds' && Boolean((engine.properties as RdsEngine['properties']).primaryInstance.multiAz);
  const foreign = process.env[AUTO_RESIZE_TEST_FOREIGN_DATABASE_ENV];
  return {
    resourceName: name,
    kind,
    engineType: engine.type,
    // An Aurora cluster's identifier is `awsResourceNames.dbCluster`; Aurora is refused above until it is proven.
    databaseId: foreign || awsResourceNames.dbInstance(name, stackName),
    instanceIds: foreign ? [foreign] : instanceIds,
    smallest,
    largest,
    approval,
    ladder: buildSizeLadder({ smallest, largest, engineType: engine.type, multiAz, region })
  };
};

export const getAutoResizeSettings = ({ config, stack }: FeatureContext): AutoResizeSettings | undefined => {
  const databases = config.databases
    .map((database) => describeAutoResizeDatabase(database, stack))
    .filter((database): database is AutoResizeDatabase => Boolean(database));
  if (!databases.length) return undefined;
  const timing = testTiming();
  return { databases, ...(timing ? { testTiming: timing } : {}) };
};

const RDS_ARN = 'arn:${AWS::Partition}:rds:${AWS::Region}:${AWS::AccountId}';

/**
 * What the workflow may change. Every move goes through the short-pause steps, which create, switch and delete
 * instances AWS names itself (`<name>-green-<random>`, `<name>-old1`) or Stacktape names for the move
 * (`<cluster>-resize`), and a Blue/Green deployment with an ID AWS chooses.
 *
 * - The stack's own databases by their exact names: change them, and copy them (Blue/Green, Aurora's temporary
 *   instance) with their own parameter, option and subnet groups.
 * - What carries this stack's `stp:stack-name` tag, which AWS copies to the instances it creates for a Blue/Green
 *   deployment and the steps copy to the temporary instance: the copies, the deployment, and the previous instance.
 *   AWS does not allow a narrower name pattern for the instances it names itself.
 * - Never deleting the stack's own databases: an explicit deny on their names, which a tag cannot lift.
 * - Tags: only the steps' own mark (`stp:database-resize`) on what carries the stack's tag, and the stack's tags on
 *   what the steps create.
 * - Log groups: deleting the ones RDS created for the copy and the previous instance of an RDS database, after the
 *   move removed them (`allowDeletingLogGroupsOfRemovedRdsInstances`), and never those of the stack's databases.
 */
/** Everything the workflow's role is allowed on a database instance tagged with the stack. */
const SIBLING_DENIED_ACTIONS = [
  'rds:ModifyDBInstance',
  'rds:DeleteDBInstance',
  'rds:RebootDBInstance',
  'rds:CreateBlueGreenDeployment',
  'rds:CreateDBInstanceReadReplica',
  'rds:PromoteReadReplica',
  'rds:AddTagsToResource'
];

/** The logical IDs of a database's instances, as the database resolver creates them. Serverless v1 has none. */
const instanceLogicalIdsOf = ({ name, engine }: StpRelationalDatabase): string[] => {
  if (AURORA_ENGINES.has(engine.type)) {
    const { instances = [] } = engine.properties as { instances?: unknown[] };
    return instances.map((_, index) => cfLogicalNames.auroraDbInstance(name, index));
  }
  if (engine.type === 'aurora-mysql-serverless-v2' || engine.type === 'aurora-postgresql-serverless-v2') {
    const { serverlessReadersCount = 0 } = engine.properties as { serverlessReadersCount?: number };
    return Array.from({ length: serverlessReadersCount + 1 }, (_, index) =>
      cfLogicalNames.auroraDbInstance(name, index)
    );
  }
  if (engine.type.startsWith('aurora')) return [];
  const { readReplicas = [] } = engine.properties as RdsEngine['properties'];
  return [cfLogicalNames.dbInstance(name), ...readReplicas.map((_, index) => cfLogicalNames.dbReplica(name, index))];
};

const workflowStatements = (context: FeatureContext): StpIamRoleStatement[] => {
  const settings = getAutoResizeSettings(context);
  if (!settings) return [];
  const { stackName } = context.stack;
  const statements: StpIamRoleStatement[] = [];
  const ownDatabases = settings.databases.flatMap(({ resourceName, kind, instanceIds }) => {
    const database = context.config.databases.find(({ name }) => name === resourceName)!;
    const replicaCount =
      kind === 'rds' ? ((database.engine.properties as RdsEngine['properties']).readReplicas ?? []).length : 0;
    const instances =
      kind === 'aurora'
        ? instanceIds.map((_, index) => cfLogicalNames.auroraDbInstance(resourceName, index))
        : [
            cfLogicalNames.dbInstance(resourceName),
            ...Array.from({ length: replicaCount }, (_, index) => cfLogicalNames.dbReplica(resourceName, index))
          ];
    return [{ resourceName, kind, instances, engineType: database.engine.type }];
  });
  const instanceArns = ownDatabases.flatMap(({ instances }) =>
    instances.map((logicalId) => stackResource.arnFromTemplate(`${RDS_ARN}:db:\${${logicalId}}`))
  );
  const rdsGroups = ownDatabases
    .filter(({ kind }) => kind === 'rds')
    .flatMap(({ resourceName, engineType }) => [
      stackResource.arnFromTemplate(`${RDS_ARN}:pg:\${${cfLogicalNames.dbInstanceParameterGroup(resourceName)}}`),
      stackResource.arnFromTemplate(`${RDS_ARN}:subgrp:\${${cfLogicalNames.dbSubnetGroup(resourceName)}}`),
      ...(['mysql', 'mariadb'].includes(engineType)
        ? [stackResource.arnFromTemplate(`${RDS_ARN}:og:\${${cfLogicalNames.dbOptionGroup(resourceName)}}`)]
        : [])
    ]);
  const siblingInstanceArns = context.config.databases
    .filter(({ name }) => !settings.databases.some(({ resourceName }) => resourceName === name))
    .flatMap((database) =>
      instanceLogicalIdsOf(database).flatMap((logicalId) => [
        stackResource.arnFromTemplate(`${RDS_ARN}:db:\${${logicalId}}`),
        // The previous instance a resize of it kept (`<id>-old1`): it keeps the stack's tag too.
        stackResource.denyPatternFromTemplate(`${RDS_ARN}:db:\${${logicalId}}-old*`)
      ])
    );
  // Aurora's instances have no log groups of their own: an Aurora cluster logs to `/aws/rds/cluster/<cluster>/…`.
  const rdsInstanceIds = ownDatabases.filter(({ kind }) => kind === 'rds').flatMap(({ instances }) => instances);
  const stackInstanceIds = context.config.databases.flatMap(instanceLogicalIdsOf);
  const clusters = ownDatabases.filter(({ kind }) => kind === 'aurora');
  const clusterArns = clusters.map(({ resourceName }) =>
    stackResource.arnFromTemplate(`${RDS_ARN}:cluster:\${${cfLogicalNames.auroraDbCluster(resourceName)}}`)
  );
  const auroraGroups = clusters.map(({ resourceName }) =>
    stackResource.arnFromTemplate(`${RDS_ARN}:pg:\${${cfLogicalNames.auroraDbInstanceParameterGroup(resourceName)}}`)
  );

  // The stack's own databases, by name.
  statements.push(
    allowOnStackResources({
      actions: [
        'rds:ModifyDBInstance',
        ...(rdsGroups.length
          ? ['rds:CreateBlueGreenDeployment', 'rds:CreateDBInstanceReadReplica', 'rds:PromoteReadReplica']
          : [])
      ],
      resources: [...instanceArns, ...rdsGroups]
    })
  );
  if (clusterArns.length) {
    statements.push(
      allowOnStackResources({
        actions: ['rds:ModifyDBCluster', 'rds:FailoverDBCluster', 'rds:CreateDBInstance'],
        resources: [...clusterArns, ...instanceArns, ...auroraGroups]
      })
    );
  }
  // What AWS or the steps create for a move, and the instance a move keeps: by the stack's tag.
  statements.push(
    allowOnResourcesTaggedWithStack({
      actions: [
        'rds:ModifyDBInstance',
        'rds:DeleteDBInstance',
        ...(rdsGroups.length
          ? [
              'rds:CreateBlueGreenDeployment',
              'rds:CreateDBInstanceReadReplica',
              'rds:PromoteReadReplica',
              'rds:SwitchoverBlueGreenDeployment',
              'rds:DeleteBlueGreenDeployment'
            ]
          : []),
        ...(clusterArns.length ? ['rds:CreateDBInstance', 'rds:FailoverDBCluster'] : [])
      ],
      resourceArnPatterns: [`${RDS_ARN}:db:*`, ...(rdsGroups.length ? [`${RDS_ARN}:deployment:*`] : [])],
      stackName
    }),
    allowTaggingOfResourcesTaggedWithStack({
      actions: ['rds:AddTagsToResource'],
      resourceArnPatterns: [`${RDS_ARN}:db:*`, ...(rdsGroups.length ? [`${RDS_ARN}:deployment:*`] : [])],
      stackName,
      globallyUniqueStackHash: context.stack.globallyUniqueStackHash
    }),
    allowTagsInheritedFromStackResources({
      actions: ['rds:AddTagsToResource'],
      resourceArnPatterns: [`${RDS_ARN}:db:*`],
      stackName
    }),
    // The stack's databases themselves are never deleted by a move, whatever tags they carry.
    denyOnStackResources({ actions: ['rds:DeleteDBInstance'], resources: instanceArns }),
    // The stage's other databases carry the stack's tag too, so the allow by tag above would reach them: nothing of a
    // move may change them.
    ...(siblingInstanceArns.length
      ? [denyOnStackResources({ actions: SIBLING_DENIED_ACTIONS, resources: siblingInstanceArns })]
      : []),
    // The log groups RDS created for the copy and the previous instance; a refused delete leaves them, and the move
    // still finishes. Never the log groups of the stack's databases themselves.
    ...(rdsInstanceIds.length
      ? [
          allowDeletingLogGroupsOfRemovedRdsInstances({ instanceLogicalIds: rdsInstanceIds }),
          denyLogGroupsOfStackInstances({ instanceLogicalIds: stackInstanceIds })
        ]
      : []),
    allowReadOnly({
      actions: [
        'rds:DescribeDBInstances',
        'rds:DescribeDBClusters',
        'rds:DescribeOrderableDBInstanceOptions',
        'rds:DescribeBlueGreenDeployments',
        'rds:DescribeDBProxies',
        'rds:DescribeDBProxyTargets',
        'cloudwatch:GetMetricData',
        ...(rdsInstanceIds.length ? ['logs:DescribeLogGroups'] : [])
      ]
    }),
    allowCostMetrics()
  );
  return statements;
};

/**
 * What a deploy says about `autoResize`. The check judges a size only from metrics for `MINIMUM_COVERAGE` of the
 * time, and a stopped database writes none, so a database that sleeps with the stage is never resized while it sleeps
 * more than that allows. A deploy says so for each such database instead of promising sizes within bounds.
 */
export const describeAutoResizeOnDeploy = ({
  databases,
  sleep
}: {
  databases: string[];
  sleep: StagePowerSettings | undefined;
}) => {
  const sleeping = new Set(sleepingDatabasesOf(sleep?.targets ?? []));
  const asleep = databases.filter((name) => sleeping.has(name));
  const awake = databases.filter((name) => !sleeping.has(name));
  const names = (list: string[]) =>
    new Intl.ListFormat('en-GB', { type: 'conjunction' }).format(list.map((name) => `\`${name}\``));
  const coverage = `${Math.round(MINIMUM_COVERAGE * 100)}%`;
  const one = asleep.length === 1;
  // Awake hours that keep the stage asleep longer than the check allows mean the database is never resized. Without
  // awake hours, how long the stage sleeps is not known.
  const share = sleep?.awakeHours ? awakeHoursShare(sleep.awakeHours, { stopsDatabase: sleeping.size > 0 }) : null;
  const never = share !== null && share < MINIMUM_COVERAGE;
  return [
    ...(awake.length
      ? [
          `autoResize keeps the size of ${awake.join(', ')} within its bounds; moves are listed by \`stacktape database proposals\`.`
        ]
      : []),
    ...(asleep.length
      ? [
          `${
            never
              ? `autoResize will not resize ${names(asleep)}`
              : `autoResize resizes ${names(asleep)} only while the stage sleeps less than ${100 - Math.round(MINIMUM_COVERAGE * 100)}% of the time`
          }: ${one ? 'it stops' : 'they stop'} while the stage sleeps, and autoResize needs metrics for ${coverage} of the time to judge a size. Remove \`autoResize\` and set the size with \`instanceSize\`, or list ${one ? 'it' : 'them'} in \`sleep.keepAwake\`.`
        ]
      : [])
  ].join('\n');
};

/** What the check may read, beyond the records. Nothing that changes a resource. */
const checkStatements = (context: FeatureContext): StpIamRoleStatement[] =>
  getAutoResizeSettings(context)
    ? [
        allowReadOnly({
          actions: [
            'rds:DescribeDBInstances',
            'rds:DescribeDBClusters',
            'rds:DescribeOrderableDBInstanceOptions',
            'rds:DescribeDBProxies',
            'rds:DescribeDBProxyTargets',
            'cloudwatch:GetMetricData'
          ]
        })
      ]
    : [];

/** A run waits for a person's answer until the proposal's time ends: at most about 8 days. A move takes under an hour. */
const RUN_TIMEOUT_SECONDS = 9 * 24 * 3600;

export const autoResizeFeature: StacktapeFeatureDefinition = {
  feature: 'database-resize',
  settings: (context) => getAutoResizeSettings(context),
  settingsFields: AUTO_RESIZE_SETTINGS_FIELDS,
  workflow: {
    memory: 256,
    timeout: 120,
    runTimeout: RUN_TIMEOUT_SECONDS,
    iamRoleStatements: workflowStatements
  },
  checkIamRoleStatements: checkStatements,
  recordKeys: [DATABASE_RESIZE_RECORD_S3_KEY],
  deployNotice: ({ settings, featureSettings }) =>
    describeAutoResizeOnDeploy({
      databases: (settings as AutoResizeSettings).databases.map(({ resourceName }) => resourceName),
      sleep: featureSettings['stage-power'] as StagePowerSettings | undefined
    })
};
