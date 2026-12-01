import type { DBInstance, DBProxy, OrderableDBInstanceOption, RDSClient, Tag } from '@aws-sdk/client-rds';
import {
  AddTagsToResourceCommand,
  CreateBlueGreenDeploymentCommand,
  CreateDBInstanceCommand,
  DeleteBlueGreenDeploymentCommand,
  DeleteDBInstanceAutomatedBackupCommand,
  DeleteDBInstanceCommand,
  DescribeBlueGreenDeploymentsCommand,
  DescribeDBClustersCommand,
  DescribeDBInstancesCommand,
  DescribeDBInstanceAutomatedBackupsCommand,
  DescribeDBSnapshotsCommand,
  DescribeDBProxiesCommand,
  DescribeDBProxyTargetsCommand,
  DescribeOrderableDBInstanceOptionsCommand,
  FailoverDBClusterCommand,
  ModifyDBClusterCommand,
  ModifyDBInstanceCommand,
  SwitchoverBlueGreenDeploymentCommand
} from '@aws-sdk/client-rds';
import type { ResizeRdsApi } from './types';

export const awsErrorName = (error: unknown) => (error as { name?: string } | undefined)?.name ?? '';

/** AWS refused the call because these credentials may not make it. Nothing was changed by it. */
export const isAccessDenied = (error: unknown) =>
  /AccessDenied|NotAuthorized|UnauthorizedOperation/i.test(awsErrorName(error));

const isNotFound = (error: unknown) =>
  [
    'DBInstanceNotFound',
    'DBInstanceNotFoundFault',
    'DBClusterNotFoundFault',
    'BlueGreenDeploymentNotFoundFault',
    'DBProxyTargetGroupNotFoundFault',
    'DBProxyNotFoundFault'
  ].includes(awsErrorName(error));

const hasAllTags = (tagList: Tag[] | undefined, tags: Tag[]) =>
  tags.every(({ Key, Value }) => tagList?.some((tag) => tag.Key === Key && tag.Value === Value));

const undefinedWhenNotFound = <T>(error: unknown): T | undefined => {
  if (isNotFound(error)) return undefined;
  throw error;
};

/** The RDS calls of the resize steps over a real client. One request each, with the AWS errors passed through. */
export const createResizeRdsApi = (client: Pick<RDSClient, 'send'>): ResizeRdsApi => {
  const describeInstances = async (input: ConstructorParameters<typeof DescribeDBInstancesCommand>[0]) => {
    const instances: DBInstance[] = [];
    let marker: string | undefined;
    do {
      const page = await client.send(new DescribeDBInstancesCommand({ ...input, Marker: marker }));
      instances.push(...(page.DBInstances ?? []));
      marker = page.Marker;
    } while (marker);
    return instances;
  };

  return {
    describeCluster: async (clusterId) => {
      const response = await client
        .send(new DescribeDBClustersCommand({ DBClusterIdentifier: clusterId }))
        .catch((error) => undefinedWhenNotFound<{ DBClusters?: never[] }>(error));
      return response?.DBClusters?.[0];
    },
    listClusterInstances: (clusterId) =>
      describeInstances({ Filters: [{ Name: 'db-cluster-id', Values: [clusterId] }] }),
    describeInstance: async (identifier) => {
      const instances = await describeInstances({ DBInstanceIdentifier: identifier }).catch((error) =>
        undefinedWhenNotFound<DBInstance[]>(error)
      );
      return instances?.[0];
    },
    findInstanceByResourceId: async (dbiResourceId) =>
      (await describeInstances({ Filters: [{ Name: 'dbi-resource-id', Values: [dbiResourceId] }] }))[0],
    createInstance: async (input) => {
      await client.send(new CreateDBInstanceCommand(input)).catch((error) => {
        // An earlier attempt whose answer was lost already created it.
        if (!awsErrorName(error).startsWith('DBInstanceAlreadyExists')) throw error;
      });
    },
    modifyInstance: async (input) => {
      await client.send(new ModifyDBInstanceCommand(input));
    },
    modifyCluster: async (input) => {
      await client.send(new ModifyDBClusterCommand(input));
    },
    failoverCluster: async ({ clusterId, targetInstanceId }) => {
      await client.send(
        new FailoverDBClusterCommand({ DBClusterIdentifier: clusterId, TargetDBInstanceIdentifier: targetInstanceId })
      );
    },
    deleteInstance: async ({ instanceId, skipFinalSnapshot, deleteAutomatedBackups }) => {
      await client
        .send(
          new DeleteDBInstanceCommand({
            DBInstanceIdentifier: instanceId,
            SkipFinalSnapshot: skipFinalSnapshot,
            DeleteAutomatedBackups: deleteAutomatedBackups
          })
        )
        .catch((error) => undefinedWhenNotFound(error));
    },
    addTags: async ({ arn, tags }) => {
      await client.send(new AddTagsToResourceCommand({ ResourceName: arn, Tags: tags }));
    },
    findBlueGreenDeployments: async ({ name }) => {
      const response = await client.send(
        new DescribeBlueGreenDeploymentsCommand({ Filters: [{ Name: 'blue-green-deployment-name', Values: [name] }] })
      );
      return response.BlueGreenDeployments ?? [];
    },
    createBlueGreenDeployment: async (input) => {
      const response = await client.send(new CreateBlueGreenDeploymentCommand(input));
      if (!response.BlueGreenDeployment) throw new Error('RDS returned no Blue/Green deployment.');
      return response.BlueGreenDeployment;
    },
    switchoverBlueGreenDeployment: async ({ deploymentId, timeoutSeconds }) => {
      await client.send(
        new SwitchoverBlueGreenDeploymentCommand({
          BlueGreenDeploymentIdentifier: deploymentId,
          SwitchoverTimeout: timeoutSeconds
        })
      );
    },
    deleteBlueGreenDeployment: async ({ deploymentId, deleteTarget }) => {
      await client
        .send(
          new DeleteBlueGreenDeploymentCommand({
            BlueGreenDeploymentIdentifier: deploymentId,
            // AWS refuses the flag once the switch is done; then nothing but the deployment object is deleted anyway.
            ...(deleteTarget ? { DeleteTarget: true } : {})
          })
        )
        .catch((error) => undefinedWhenNotFound(error));
    },
    listOrderableOptions: async ({ engine, engineVersion, instanceClass, licenseModel }) => {
      const options: OrderableDBInstanceOption[] = [];
      let marker: string | undefined;
      do {
        const page = await client.send(
          new DescribeOrderableDBInstanceOptionsCommand({
            Engine: engine,
            EngineVersion: engineVersion,
            DBInstanceClass: instanceClass,
            LicenseModel: licenseModel,
            Marker: marker
          })
        );
        options.push(...(page.OrderableDBInstanceOptions ?? []));
        marker = page.Marker;
      } while (marker);
      return options;
    },
    findProxiesTargeting: async ({ instanceId, clusterId }) => {
      const proxies: DBProxy[] = [];
      let marker: string | undefined;
      do {
        const page = await client.send(new DescribeDBProxiesCommand({ Marker: marker }));
        proxies.push(...(page.DBProxies ?? []));
        marker = page.Marker;
      } while (marker);
      const names: string[] = [];
      for (const { DBProxyName } of proxies) {
        if (!DBProxyName) continue;
        const targets = await client
          .send(new DescribeDBProxyTargetsCommand({ DBProxyName }))
          .catch((error) => undefinedWhenNotFound<{ Targets?: { RdsResourceId?: string }[] }>(error));
        const hit = targets?.Targets?.some(
          ({ RdsResourceId }) => !!RdsResourceId && (RdsResourceId === instanceId || RdsResourceId === clusterId)
        );
        if (hit) names.push(DBProxyName);
      }
      return names;
    },
    deleteRetainedBackups: async (dbiResourceId) => {
      await client.send(new DeleteDBInstanceAutomatedBackupCommand({ DbiResourceId: dbiResourceId })).catch((error) => {
        if (!awsErrorName(error).startsWith('DBInstanceAutomatedBackupNotFound')) throw error;
      });
    },
    hasRetainedBackups: async (dbiResourceId) => {
      const backups = await client
        .send(new DescribeDBInstanceAutomatedBackupsCommand({ DbiResourceId: dbiResourceId }))
        .then(
          ({ DBInstanceAutomatedBackups }) => DBInstanceAutomatedBackups ?? [],
          (error) => {
            // AWS answers "not found" instead of an empty list.
            if (awsErrorName(error).startsWith('DBInstanceAutomatedBackupNotFound')) return [];
            throw error;
          }
        );
      if (backups.length) return true;
      const { DBSnapshots } = await client.send(
        new DescribeDBSnapshotsCommand({
          SnapshotType: 'automated',
          Filters: [{ Name: 'dbi-resource-id', Values: [dbiResourceId] }]
        })
      );
      return !!DBSnapshots?.length;
    },
    // RDS cannot filter by tag, so the account's instances are listed and filtered here.
    findInstancesTagged: async (tags) =>
      (await describeInstances({})).filter(({ TagList }) => hasAllTags(TagList, tags)),
    findRetainedBackupsTagged: async (tags) => {
      const found: { instanceId: string; dbiResourceId: string }[] = [];
      let marker: string | undefined;
      do {
        const page = await client.send(
          new DescribeDBInstanceAutomatedBackupsCommand({
            Filters: [{ Name: 'status', Values: ['retained'] }],
            Marker: marker
          })
        );
        for (const { DBInstanceIdentifier, DbiResourceId, TagList } of page.DBInstanceAutomatedBackups ?? []) {
          if (DBInstanceIdentifier && DbiResourceId && hasAllTags(TagList, tags)) {
            found.push({ instanceId: DBInstanceIdentifier, dbiResourceId: DbiResourceId });
          }
        }
        marker = page.Marker;
      } while (marker);
      return found;
    }
  };
};
