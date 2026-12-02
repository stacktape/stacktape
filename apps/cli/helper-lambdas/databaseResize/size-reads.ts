import { type CloudWatchClient, GetMetricDataCommand, type MetricDataQuery } from '@aws-sdk/client-cloudwatch';
import type { ResizeRdsApi } from '@domain-services/database-resize/types';
import type { AutoResizeDatabase } from './contract';

/** One metric period of a database: the worst value over its instances. `null` where CloudWatch has no data point. */
export type Sample = {
  /** Start of the period, epoch milliseconds. */
  at: number;
  /** Highest CPU of the period, in percent. */
  cpuPercent: number | null;
  /** Lowest freeable memory of the period, in bytes. */
  freeableBytes: number | null;
  /** Most connections of the period. */
  connections: number | null;
};

export type SizeReads = {
  /** The size of each of the database's instances now, or `undefined` when AWS does not have the database. */
  liveClasses: (database: AutoResizeDatabase) => Promise<Record<string, string> | undefined>;
  /**
   * Why the database cannot be moved now, for example "shop-db is stopped" while its stage sleeps, or `undefined`
   * when all its instances are available. A move waits for it, and keeps its approval meanwhile.
   */
  notRunning: (database: AutoResizeDatabase) => Promise<string | undefined>;
  /** One sample per period from `start` to `end` that has data: the worst value over the instances. */
  readSamples: (input: {
    instanceIds: string[];
    start: number;
    end: number;
    periodSeconds: number;
  }) => Promise<Sample[]>;
};

const METRICS = [
  { key: 'cpuPercent', name: 'CPUUtilization', stat: 'Maximum' },
  { key: 'freeableBytes', name: 'FreeableMemory', stat: 'Minimum' },
  { key: 'connections', name: 'DatabaseConnections', stat: 'Maximum' }
] as const;

/** The reads the check and the workflow make to judge a database's size: describe calls and `AWS/RDS` metrics. */
export const createSizeReads = ({
  rds,
  cloudWatch,
  signal
}: {
  rds: Pick<ResizeRdsApi, 'describeCluster' | 'listClusterInstances' | 'describeInstance'>;
  cloudWatch: Pick<CloudWatchClient, 'send'>;
  signal?: AbortSignal;
}): SizeReads => ({
  liveClasses: async (database) => {
    if (database.kind === 'aurora') {
      const cluster = await rds.describeCluster(database.databaseId);
      if (!cluster) return undefined;
      const instances = await rds.listClusterInstances(database.databaseId);
      return Object.fromEntries(
        instances
          .filter(
            ({ DBInstanceIdentifier }) => DBInstanceIdentifier && database.instanceIds.includes(DBInstanceIdentifier)
          )
          .map(({ DBInstanceIdentifier, DBInstanceClass }) => [DBInstanceIdentifier!, DBInstanceClass ?? ''])
      );
    }
    const classes: Record<string, string> = {};
    for (const instanceId of database.instanceIds) {
      const instance = await rds.describeInstance(instanceId);
      if (!instance) {
        if (instanceId === database.databaseId) return undefined;
        continue;
      }
      classes[instanceId] = instance.DBInstanceClass ?? '';
    }
    return classes;
  },
  notRunning: async (database) => {
    if (database.kind === 'aurora') {
      const cluster = await rds.describeCluster(database.databaseId);
      if (cluster && cluster.Status !== 'available')
        return `${database.databaseId} is ${cluster.Status ?? 'not available'}`;
    }
    for (const instanceId of database.instanceIds) {
      const instance = await rds.describeInstance(instanceId);
      if (instance && instance.DBInstanceStatus !== 'available') {
        return `${instanceId} is ${instance.DBInstanceStatus ?? 'not available'}`;
      }
    }
    return undefined;
  },
  readSamples: async ({ instanceIds, start, end, periodSeconds }) => {
    const queries: MetricDataQuery[] = instanceIds.flatMap((instanceId, index) =>
      METRICS.map(({ key, name, stat }) => ({
        Id: `m${index}_${key.toLowerCase()}`,
        MetricStat: {
          Metric: {
            Namespace: 'AWS/RDS',
            MetricName: name,
            Dimensions: [{ Name: 'DBInstanceIdentifier', Value: instanceId }]
          },
          Period: periodSeconds,
          Stat: stat
        },
        ReturnData: true
      }))
    );
    const periodMs = periodSeconds * 1000;
    const first = Math.floor(start / periodMs) * periodMs;
    const byPeriod = new Map<number, Sample>();
    let NextToken: string | undefined;
    do {
      const page = await cloudWatch.send(
        new GetMetricDataCommand({
          MetricDataQueries: queries,
          StartTime: new Date(first),
          EndTime: new Date(end),
          ScanBy: 'TimestampAscending',
          NextToken
        }),
        { abortSignal: signal }
      );
      for (const result of page.MetricDataResults ?? []) {
        const metric = METRICS.find(({ key }) => result.Id?.endsWith(`_${key.toLowerCase()}`));
        if (!metric) continue;
        (result.Timestamps ?? []).forEach((timestamp, index) => {
          const at = timestamp.getTime();
          const value = result.Values?.[index];
          if (value === undefined) return;
          const sample = byPeriod.get(at) ?? { at, cpuPercent: null, freeableBytes: null, connections: null };
          const previous = sample[metric.key];
          sample[metric.key] =
            previous === null
              ? value
              : metric.key === 'freeableBytes'
                ? Math.min(previous, value)
                : Math.max(previous, value);
          byPeriod.set(at, sample);
        });
      }
      NextToken = page.NextToken;
    } while (NextToken);
    return [...byPeriod.values()].toSorted((a, b) => a.at - b.at);
  }
});
