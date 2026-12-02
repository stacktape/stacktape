/**
 * How a provisioned Aurora cluster behaves when its instances change size, and whether CloudFormation keeps a size
 * that changed outside it. `stacktape database resize` and `autoResize` rely on the answers.
 *
 * One plain CloudFormation stack: a cluster with a writer and a reader, both db.t4g.medium in the template, in its own
 * VPC and reachable only from this machine's address. A probe writes a row every 200 ms through the cluster endpoint.
 * Then, measuring the longest pause in writes of each step:
 *
 * 1. the reader changes size in place (db.t4g.medium → db.t4g.large);
 * 2. the cluster fails over to that resized reader;
 * 3. the previous writer, now a reader, changes size in place;
 * 4. the writer changes size in place (back to db.t4g.medium), with a reader in the cluster: does Aurora fail over?
 *
 * Afterwards one instance runs on db.t4g.large while the template still names db.t4g.medium. Four stack updates follow:
 *
 * A. nothing of the database changes (an SSM parameter);
 * B. a property of the cluster changes (backup retention);
 * C. a property of both instances changes (automatic minor version upgrades);
 * D. the cluster and the instances change, then a later resource fails, so CloudFormation rolls them back.
 *
 * After each update every instance must keep the size it ran on, and RDS must show no change of the size. The report
 * also holds the default connection limit read from each size, and the free memory CloudWatch reported while idle.
 *
 * With `STP_AWS_AURORA_PROBE_MODE=cache` the same stack measures free memory with a full cache instead: idle first, then
 * with about 5 GB of data in a table, more than the writer's 4 GB of memory, read again and again. Aurora keeps most of
 * an instance's memory for its cache, so a busy database can report far less free memory than an idle one, and
 * `autoResize` decides on free memory.
 *
 * The stack is deleted in `finally`, and the deletion is verified. Opt-in, like every live AWS script:
 *
 *   STP_AWS_AURORA_PROBE_DEPLOY=1 STP_AWS_AURORA_PROBE_EXPECTED_ACCOUNT_ID=<id> STP_AWS_AURORA_PROBE_PROFILE=<profile> \
 *   STP_AWS_AURORA_PROBE_OWNER=<owner> STP_AWS_AURORA_PROBE_ENGINE=<postgres|mysql> [STP_AWS_AURORA_PROBE_MODE=cache] \
 *   STP_AWS_AURORA_PROBE_STATE_FILE=<absolute path> bun scripts/real-aws/aurora-resize-probe.ts [--cleanup-only]
 */
import {
  CloudFormationClient,
  CreateStackCommand,
  DeleteStackCommand,
  DescribeStackEventsCommand,
  type StackEvent,
  UpdateStackCommand
} from '@aws-sdk/client-cloudformation';
import { CloudWatchClient, GetMetricDataCommand } from '@aws-sdk/client-cloudwatch';
import {
  type DBInstance,
  DescribeDBClusterAutomatedBackupsCommand,
  DescribeDBClustersCommand,
  DescribeDBClusterSnapshotsCommand,
  DescribeDBInstancesCommand,
  DescribeEventsCommand,
  FailoverDBClusterCommand,
  ModifyDBInstanceCommand,
  RDSClient,
  type SourceType
} from '@aws-sdk/client-rds';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { fromIni } from '@aws-sdk/credential-providers';
import mysql from 'mysql2/promise';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import pg from 'pg';
import { type Probe, startProbe } from './database-resize-canary';
import { assert, describeStack, sleep } from './source-cli-canary';

const PREFIX = 'STP_AWS_AURORA_PROBE_';
const MINUTE = 60_000;
const TEMPLATE_CLASS = 'db.t4g.medium';
const LARGER_CLASS = 'db.t4g.large';
const ENGINES = {
  postgres: { engine: 'aurora-postgresql', version: '17.9', port: 5432 },
  mysql: { engine: 'aurora-mysql', version: '8.0.mysql_aurora.3.10.3', port: 3306 }
} as const;
type EngineKey = keyof typeof ENGINES;

type State = {
  run: string;
  region: string;
  owner: string;
  engine: EngineKey;
  stackName: string;
  clusterId: string;
  instanceIds: [string, string];
  password: string;
};

const options = () => {
  const env = process.env;
  assert(env[`${PREFIX}DEPLOY`] === '1', `Refusing to change AWS without explicit opt-in. Set ${PREFIX}DEPLOY=1.`);
  assert(
    !Object.keys(env).some((name) => name === 'AWS_ENDPOINT_URL' || name.startsWith('AWS_ENDPOINT_URL_')),
    'Refusing to run while an AWS endpoint override is set.'
  );
  const expectedAccountId = env[`${PREFIX}EXPECTED_ACCOUNT_ID`]?.trim() ?? '';
  assert(/^\d{12}$/.test(expectedAccountId), `${PREFIX}EXPECTED_ACCOUNT_ID must be the exact 12-digit account id.`);
  const profile = env[`${PREFIX}PROFILE`]?.trim() ?? '';
  assert(/^[\w.-]{1,64}$/.test(profile), `${PREFIX}PROFILE must name the exact local AWS profile.`);
  const owner = env[`${PREFIX}OWNER`]?.trim() ?? '';
  assert(/^[\w.:-]{1,128}$/.test(owner), `${PREFIX}OWNER must identify this run.`);
  const engine = (env[`${PREFIX}ENGINE`]?.trim() ?? '') as EngineKey;
  assert(engine in ENGINES, `${PREFIX}ENGINE must be postgres or mysql.`);
  const stateFile = env[`${PREFIX}STATE_FILE`]?.trim() ?? '';
  assert(isAbsolute(stateFile), `${PREFIX}STATE_FILE must be an absolute path.`);
  const mode = env[`${PREFIX}MODE`]?.trim() || 'resize';
  assert(mode === 'resize' || mode === 'cache', `${PREFIX}MODE must be resize or cache.`);
  return {
    expectedAccountId,
    profile,
    owner,
    engine,
    stateFile,
    mode,
    region: env[`${PREFIX}REGION`]?.trim() || 'eu-west-1'
  };
};

/** The stack. Only the database's properties and the marker change between updates. */
const template = ({
  engine,
  allowedCidr,
  backupRetention,
  autoMinorVersionUpgrade,
  marker,
  markerName,
  failAfterDatabase = false
}: {
  engine: EngineKey;
  allowedCidr: string;
  backupRetention: number;
  autoMinorVersionUpgrade: boolean;
  marker: string;
  markerName: string;
  failAfterDatabase?: boolean;
}) => {
  const { engine: engineName, version, port } = ENGINES[engine];
  const subnet = (index: number) => ({
    Type: 'AWS::EC2::Subnet',
    Properties: {
      VpcId: { Ref: 'Vpc' },
      CidrBlock: `10.71.${index}.0/24`,
      AvailabilityZone: { 'Fn::Select': [index, { 'Fn::GetAZs': '' }] }
    }
  });
  const instance = (index: number) => ({
    Type: 'AWS::RDS::DBInstance',
    DeletionPolicy: 'Delete',
    UpdateReplacePolicy: 'Delete',
    // The first instance is created first and becomes the writer, as in a Stacktape stack.
    ...(index > 0 && { DependsOn: 'Instance0' }),
    Properties: {
      DBInstanceIdentifier: { 'Fn::Sub': `\${ClusterId}-${index}` },
      DBClusterIdentifier: { Ref: 'Cluster' },
      DBInstanceClass: TEMPLATE_CLASS,
      Engine: engineName,
      PubliclyAccessible: true,
      AutoMinorVersionUpgrade: autoMinorVersionUpgrade
    }
  });
  return JSON.stringify({
    AWSTemplateFormatVersion: '2010-09-09',
    Parameters: { Password: { Type: 'String', NoEcho: true }, ClusterId: { Type: 'String' } },
    Resources: {
      Vpc: {
        Type: 'AWS::EC2::VPC',
        Properties: { CidrBlock: '10.71.0.0/16', EnableDnsSupport: true, EnableDnsHostnames: true }
      },
      Gateway: { Type: 'AWS::EC2::InternetGateway' },
      GatewayAttachment: {
        Type: 'AWS::EC2::VPCGatewayAttachment',
        Properties: { VpcId: { Ref: 'Vpc' }, InternetGatewayId: { Ref: 'Gateway' } }
      },
      RouteTable: { Type: 'AWS::EC2::RouteTable', Properties: { VpcId: { Ref: 'Vpc' } } },
      DefaultRoute: {
        Type: 'AWS::EC2::Route',
        DependsOn: 'GatewayAttachment',
        Properties: {
          RouteTableId: { Ref: 'RouteTable' },
          DestinationCidrBlock: '0.0.0.0/0',
          GatewayId: { Ref: 'Gateway' }
        }
      },
      SubnetA: subnet(0),
      SubnetB: subnet(1),
      SubnetARoutes: {
        Type: 'AWS::EC2::SubnetRouteTableAssociation',
        Properties: { SubnetId: { Ref: 'SubnetA' }, RouteTableId: { Ref: 'RouteTable' } }
      },
      SubnetBRoutes: {
        Type: 'AWS::EC2::SubnetRouteTableAssociation',
        Properties: { SubnetId: { Ref: 'SubnetB' }, RouteTableId: { Ref: 'RouteTable' } }
      },
      SecurityGroup: {
        Type: 'AWS::EC2::SecurityGroup',
        Properties: {
          GroupDescription: 'Aurora resize probe: this machine only',
          VpcId: { Ref: 'Vpc' },
          SecurityGroupIngress: [{ IpProtocol: 'tcp', FromPort: port, ToPort: port, CidrIp: allowedCidr }]
        }
      },
      SubnetGroup: {
        Type: 'AWS::RDS::DBSubnetGroup',
        Properties: {
          DBSubnetGroupDescription: 'Aurora resize probe',
          SubnetIds: [{ Ref: 'SubnetA' }, { Ref: 'SubnetB' }]
        }
      },
      Cluster: {
        Type: 'AWS::RDS::DBCluster',
        DeletionPolicy: 'Delete',
        UpdateReplacePolicy: 'Delete',
        DependsOn: ['DefaultRoute', 'SubnetARoutes', 'SubnetBRoutes'],
        Properties: {
          DBClusterIdentifier: { Ref: 'ClusterId' },
          Engine: engineName,
          EngineVersion: version,
          EngineMode: 'provisioned',
          MasterUsername: 'db_master_user',
          MasterUserPassword: { Ref: 'Password' },
          DatabaseName: 'defdb',
          Port: port,
          BackupRetentionPeriod: backupRetention,
          DBSubnetGroupName: { Ref: 'SubnetGroup' },
          VpcSecurityGroupIds: [{ Ref: 'SecurityGroup' }],
          StorageEncrypted: true,
          DeletionProtection: false
        }
      },
      Instance0: instance(0),
      Instance1: instance(1),
      Marker: { Type: 'AWS::SSM::Parameter', Properties: { Type: 'String', Name: markerName, Value: marker } },
      ...(failAfterDatabase && {
        // Created after the database was updated, and never signalled: it times out, and the update rolls back.
        FailingHandle: { Type: 'AWS::CloudFormation::WaitConditionHandle' },
        Failing: {
          Type: 'AWS::CloudFormation::WaitCondition',
          DependsOn: ['Cluster', 'Instance0', 'Instance1'],
          Properties: { Handle: { Ref: 'FailingHandle' }, Timeout: '1' }
        }
      })
    }
  });
};

type StepRecord = {
  step: string;
  startedAt: string;
  endedAt?: string;
  seconds?: number;
  writerBefore?: string;
  writerAfter?: string;
  /** Every writer the cluster reported while the step ran, in order. */
  writersSeen?: string[];
  /** Every instance status and size seen while the step ran. */
  statusesSeen?: string[];
  classesAfter?: Record<string, string>;
  /** Filled after the probe stopped: pauses in writes over two seconds within the step. */
  pauses?: { at: string; seconds: number }[];
  longestPauseSeconds?: number;
};

const main = async () => {
  const cleanupOnly = process.argv.includes('--cleanup-only');
  const { expectedAccountId, profile, owner, engine, stateFile, region, mode } = options();
  const config = { credentials: fromIni({ profile }), region, maxAttempts: 8 };
  const cloudFormation = new CloudFormationClient(config);
  const rds = new RDSClient(config);
  const cloudWatch = new CloudWatchClient(config);
  const account = (await new STSClient(config).send(new GetCallerIdentityCommand({}))).Account;
  assert(account === expectedAccountId, `The credentials belong to ${account}, not ${expectedAccountId}.`);

  const state: State = await readFile(stateFile, 'utf8')
    .then((body) => JSON.parse(body) as State)
    .catch(() => {
      assert(!cleanupOnly, `There is no state file at ${stateFile}: nothing to clean up.`);
      const run = randomBytes(3).toString('hex');
      const name = `stp-aur-probe-${engine === 'postgres' ? 'pg' : 'my'}-${run}`;
      return {
        run,
        region,
        owner,
        engine,
        stackName: name,
        clusterId: name,
        instanceIds: [`${name}-0`, `${name}-1`] as [string, string],
        password: randomBytes(18).toString('base64url')
      };
    });
  await writeFile(stateFile, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  const workDirectory = `${stateFile}.d`;
  await mkdir(workDirectory, { recursive: true });
  console.info(
    `State: ${stateFile}\nCleanup: ${PREFIX}DEPLOY=1 ${PREFIX}EXPECTED_ACCOUNT_ID=${expectedAccountId} ${PREFIX}PROFILE=${profile} ${PREFIX}OWNER=${owner} ${PREFIX}ENGINE=${engine} ${PREFIX}MODE=${mode} ${PREFIX}STATE_FILE=${stateFile} bun scripts/real-aws/aurora-resize-probe.ts --cleanup-only`
  );

  const { port } = ENGINES[state.engine];
  const parameters = [
    { ParameterKey: 'Password', ParameterValue: state.password },
    { ParameterKey: 'ClusterId', ParameterValue: state.clusterId }
  ];
  const tags = [
    { Key: 'owner', Value: owner },
    { Key: 'purpose', Value: 'aurora-resize-probe' }
  ];
  const markerName = `/${state.stackName}/marker`;

  const describeCluster = async () =>
    (
      await rds
        .send(new DescribeDBClustersCommand({ DBClusterIdentifier: state.clusterId }))
        .catch((error: { name?: string }) => {
          if (error.name === 'DBClusterNotFoundFault') return { DBClusters: [] };
          throw error;
        })
    ).DBClusters?.[0];
  const describeInstances = async (): Promise<DBInstance[]> =>
    (
      await rds.send(
        new DescribeDBInstancesCommand({ Filters: [{ Name: 'db-cluster-id', Values: [state.clusterId] }] })
      )
    ).DBInstances ?? [];
  const writerOf = async () =>
    (await describeCluster())?.DBClusterMembers?.find(({ IsClusterWriter }) => IsClusterWriter)?.DBInstanceIdentifier;
  const classes = async () =>
    Object.fromEntries((await describeInstances()).map((i) => [i.DBInstanceIdentifier!, i.DBInstanceClass ?? '']));

  /** Waits until the cluster and both instances are available and `check` holds, recording what it saw. */
  const settle = async (
    record: StepRecord,
    check: (instances: DBInstance[], writer: string | undefined) => boolean,
    minutes: number
  ) => {
    const until = Date.now() + minutes * MINUTE;
    const writers: string[] = record.writersSeen ?? [];
    const statuses = new Set(record.statusesSeen ?? []);
    for (;;) {
      const [cluster, instances] = await Promise.all([describeCluster(), describeInstances()]);
      const writer = cluster?.DBClusterMembers?.find(({ IsClusterWriter }) => IsClusterWriter)?.DBInstanceIdentifier;
      if (writer && writers.at(-1) !== writer) writers.push(writer);
      for (const instance of instances) {
        statuses.add(
          `${instance.DBInstanceIdentifier} ${instance.DBInstanceStatus} ${instance.DBInstanceClass}${
            instance.PendingModifiedValues?.DBInstanceClass
              ? ` → ${instance.PendingModifiedValues.DBInstanceClass}`
              : ''
          }`
        );
      }
      record.writersSeen = writers;
      record.statusesSeen = [...statuses];
      const allAvailable =
        cluster?.Status === 'available' &&
        instances.length === 2 &&
        instances.every(
          (instance) => instance.DBInstanceStatus === 'available' && !instance.PendingModifiedValues?.DBInstanceClass
        );
      if (allAvailable && check(instances, writer)) return { instances, writer };
      assert(Date.now() < until, `${record.step}: waited ${minutes} minutes; cluster ${cluster?.Status}.`);
      await sleep(5_000);
    }
  };

  const steps: StepRecord[] = [];
  const begin = async (step: string): Promise<StepRecord> => {
    const record: StepRecord = { step, startedAt: new Date().toISOString(), writerBefore: await writerOf() };
    steps.push(record);
    console.info(`${record.startedAt} ${step}`);
    return record;
  };
  const end = async (record: StepRecord) => {
    record.endedAt = new Date().toISOString();
    record.seconds = Math.round((Date.parse(record.endedAt) - Date.parse(record.startedAt)) / 1000);
    record.writerAfter = await writerOf();
    record.classesAfter = await classes();
    console.info(JSON.stringify(record));
  };
  /** Changes an instance's size in place, applied at once, and waits until it runs on it. */
  const resizeInPlace = async (step: string, instanceId: string, instanceClass: string) => {
    const record = await begin(step);
    await rds.send(
      new ModifyDBInstanceCommand({
        DBInstanceIdentifier: instanceId,
        DBInstanceClass: instanceClass,
        ApplyImmediately: true
      })
    );
    await sleep(20_000);
    await settle(
      record,
      (instances) =>
        instances.find(({ DBInstanceIdentifier }) => DBInstanceIdentifier === instanceId)?.DBInstanceClass ===
        instanceClass,
      45
    );
    // A failover that follows a restart shows a little later; give it a minute.
    await sleep(60_000);
    await settle(record, () => true, 10);
    await end(record);
    return record;
  };
  const failOver = async (step: string, targetInstanceId: string) => {
    const record = await begin(step);
    await rds.send(
      new FailoverDBClusterCommand({
        DBClusterIdentifier: state.clusterId,
        TargetDBInstanceIdentifier: targetInstanceId
      })
    );
    await sleep(10_000);
    await settle(record, (_instances, writer) => writer === targetInstanceId, 15);
    await sleep(60_000);
    await settle(record, () => true, 10);
    await end(record);
    return record;
  };

  /** Runs `use` with one connection to the writer, through the cluster endpoint. `query` returns the rows. */
  const onWriter = async <T>(
    host: string,
    use: (query: (sql: string) => Promise<Record<string, unknown>[]>) => Promise<T>
  ): Promise<T> => {
    const login = { host, port, user: 'db_master_user', password: state.password, database: 'defdb' };
    if (state.engine === 'postgres') {
      const client = new pg.Client({ ...login, ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 10_000 });
      await client.connect();
      try {
        return await use(async (sql) => (await client.query(sql)).rows);
      } finally {
        await client.end();
      }
    }
    const connection = await mysql.createConnection({
      ...login,
      ssl: { rejectUnauthorized: false },
      connectTimeout: 10_000
    });
    try {
      return await use(async (sql) => (await connection.query(sql))[0] as Record<string, unknown>[]);
    } finally {
      await connection.end();
    }
  };
  /** The first value of the first row. */
  const scalar = async (query: (sql: string) => Promise<Record<string, unknown>[]>, sql: string) =>
    Object.values((await query(sql))[0] ?? {})[0];

  /** The engine's `max_connections` on the writer. */
  const maxConnections = (host: string) =>
    onWriter(host, async (query) =>
      Number(await scalar(query, state.engine === 'postgres' ? 'SHOW max_connections' : 'SELECT @@max_connections'))
    );

  /**
   * Cache mode: about 5 GB of rows of about 1 KB, written on the server in ten statements, then read again and again
   * for `minutes`: PostgreSQL loads the table into its cache with `pg_prewarm` and then reads random rows by key; MySQL
   * reads the whole table, which InnoDB keeps in its buffer pool.
   */
  const fillAndRead = async (host: string, minutes: number) =>
    onWriter(host, async (query) => {
      const rowsPerBatch = 500_000;
      if (state.engine === 'postgres') {
        await query('CREATE TABLE warm (id bigint PRIMARY KEY, pad text)');
        for (let batch = 0; batch < 10; batch++) {
          await query(
            `INSERT INTO warm SELECT g, repeat(md5(g::text), 30) FROM generate_series(${batch * rowsPerBatch + 1}, ${(batch + 1) * rowsPerBatch}) g`
          );
        }
        await query('CREATE EXTENSION IF NOT EXISTS pg_prewarm');
        await query("SELECT pg_prewarm('warm')");
      } else {
        await query('CREATE TABLE warm (id BIGINT AUTO_INCREMENT PRIMARY KEY, pad VARCHAR(1000))');
        await query(`SET SESSION cte_max_recursion_depth = ${rowsPerBatch}`);
        for (let batch = 0; batch < 10; batch++) {
          await query(
            `INSERT INTO warm (pad) WITH RECURSIVE s(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM s WHERE n < ${rowsPerBatch}) SELECT REPEAT(MD5(n), 30) FROM s`
          );
        }
      }
      const filledAt = new Date().toISOString();
      const until = Date.now() + minutes * MINUTE;
      let reads = 0;
      while (Date.now() < until) {
        await query(
          state.engine === 'postgres'
            ? `SELECT sum(length(pad)) FROM warm WHERE id = ANY (ARRAY(SELECT (random() * ${10 * rowsPerBatch})::bigint FROM generate_series(1, 50000)))`
            : 'SELECT SUM(LENGTH(pad)) FROM warm'
        );
        reads += 1;
      }
      const postgres = state.engine === 'postgres';
      return {
        filledAt,
        reads,
        tableBytes: Number(
          await scalar(
            query,
            postgres
              ? "SELECT pg_total_relation_size('warm')"
              : "SELECT data_length + index_length FROM information_schema.tables WHERE table_schema = 'defdb' AND table_name = 'warm'"
          )
        ),
        cacheSetting: postgres
          ? { shared_buffers: await scalar(query, 'SHOW shared_buffers') }
          : { innodb_buffer_pool_size: Number(await scalar(query, 'SELECT @@innodb_buffer_pool_size')) }
      };
    });

  /** Lowest free memory, highest CPU and connections per instance between two times, from 1-minute metrics. */
  const idleMetrics = async (from: string, to: string) => {
    const ids = state.instanceIds;
    const metrics = [
      { key: 'freeMemoryMinGib', name: 'FreeableMemory', stat: 'Minimum', scale: 1 / 1024 ** 3 },
      { key: 'cpuMaxPercent', name: 'CPUUtilization', stat: 'Maximum', scale: 1 },
      { key: 'connectionsMax', name: 'DatabaseConnections', stat: 'Maximum', scale: 1 }
    ];
    const response = await cloudWatch.send(
      new GetMetricDataCommand({
        StartTime: new Date(from),
        EndTime: new Date(to),
        MetricDataQueries: ids.flatMap((id, index) =>
          metrics.map(({ key, name, stat }) => ({
            Id: `i${index}_${key.toLowerCase()}`,
            MetricStat: {
              Metric: {
                Namespace: 'AWS/RDS',
                MetricName: name,
                Dimensions: [{ Name: 'DBInstanceIdentifier', Value: id }]
              },
              Period: 60,
              Stat: stat
            }
          }))
        )
      })
    );
    return Object.fromEntries(
      ids.map((id, index) => [
        id,
        Object.fromEntries(
          metrics.map(({ key, scale }) => {
            const values =
              response.MetricDataResults?.find(({ Id }) => Id === `i${index}_${key.toLowerCase()}`)?.Values ?? [];
            const pick = key === 'freeMemoryMinGib' ? Math.min(...values) : Math.max(...values);
            return [key, values.length ? Math.round(pick * scale * 100) / 100 : null];
          })
        )
      ])
    );
  };

  const waitForStack = async (wanted: string[], minutes: number, after?: Date) => {
    const until = Date.now() + minutes * MINUTE;
    for (;;) {
      const stack = await describeStack(cloudFormation, state.stackName);
      const status = stack?.StackStatus ?? 'DELETE_COMPLETE';
      const current = !after || (stack?.LastUpdatedTime && stack.LastUpdatedTime >= after);
      if (current) {
        if (wanted.includes(status)) return status;
        assert(status.endsWith('_IN_PROGRESS'), `The stack ended ${status}, not ${wanted.join(' or ')}.`);
      }
      assert(Date.now() < until, `Waited ${minutes} minutes for ${wanted.join(' or ')}; the stack is ${status}.`);
      await sleep(20_000);
    }
  };
  /** The stack's events of the last update, oldest first, for the database's resources. */
  const databaseEventsOfLastUpdate = async () => {
    const events: StackEvent[] = [];
    let NextToken: string | undefined;
    do {
      const page = await cloudFormation.send(new DescribeStackEventsCommand({ StackName: state.stackName, NextToken }));
      events.push(...(page.StackEvents ?? []));
      NextToken = page.NextToken;
      const start = events.findIndex(
        ({ LogicalResourceId, ResourceStatus, ResourceStatusReason }) =>
          LogicalResourceId === state.stackName &&
          ResourceStatus === 'UPDATE_IN_PROGRESS' &&
          ResourceStatusReason === 'User Initiated'
      );
      if (start >= 0) {
        return events
          .slice(0, start)
          .filter(({ LogicalResourceId }) => ['Cluster', 'Instance0', 'Instance1'].includes(LogicalResourceId ?? ''))
          .map(
            ({ LogicalResourceId, ResourceStatus, ResourceStatusReason, Timestamp }) =>
              `${Timestamp?.toISOString()} ${LogicalResourceId} ${ResourceStatus}${ResourceStatusReason ? ` ${ResourceStatusReason}` : ''}`
          )
          .reverse();
      }
    } while (NextToken);
    return [];
  };
  /** RDS events of the cluster and its instances since `since`, oldest first. */
  const allEvents = async (since: Date) => {
    const sources: { SourceIdentifier: string; SourceType: SourceType }[] = [
      { SourceIdentifier: state.clusterId, SourceType: 'db-cluster' },
      ...state.instanceIds.map((id) => ({ SourceIdentifier: id, SourceType: 'db-instance' as SourceType }))
    ];
    const lines: string[] = [];
    for (const { SourceIdentifier, SourceType } of sources) {
      const events =
        (await rds.send(new DescribeEventsCommand({ SourceIdentifier, SourceType, StartTime: since }))).Events ?? [];
      lines.push(...events.map(({ Date: at, Message }) => `${at?.toISOString()} ${SourceIdentifier}: ${Message}`));
    }
    return lines.toSorted();
  };
  /** Those of the events that speak of an instance's size. */
  const sizeEvents = async (since: Date) =>
    (await allEvents(since)).filter((line) => /class|instance type|size|scal/i.test(line));

  const report: Record<string, unknown> = {
    run: state.run,
    engine: state.engine,
    version: ENGINES[state.engine].version,
    region,
    startedAt: new Date().toISOString()
  };
  const writeReport = () => writeFile(`${stateFile}.report.json`, `${JSON.stringify(report, null, 2)}\n`);
  let probe: Probe | undefined;
  let failure: unknown;
  try {
    if (!cleanupOnly) {
      const address = (await (await fetch('https://checkip.amazonaws.com')).text()).trim();
      assert(/^\d{1,3}(\.\d{1,3}){3}$/.test(address), 'Could not read this machine’s public IPv4 address.');
      const body = (change: {
        backupRetention: number;
        autoMinorVersionUpgrade: boolean;
        marker: string;
        fail?: boolean;
      }) =>
        template({
          engine: state.engine,
          allowedCidr: `${address}/32`,
          backupRetention: change.backupRetention,
          autoMinorVersionUpgrade: change.autoMinorVersionUpgrade,
          marker: change.marker,
          markerName,
          failAfterDatabase: change.fail
        });
      if (!(await describeStack(cloudFormation, state.stackName))) {
        await cloudFormation.send(
          new CreateStackCommand({
            StackName: state.stackName,
            TemplateBody: body({ backupRetention: 1, autoMinorVersionUpgrade: true, marker: 'v1' }),
            Parameters: parameters,
            Tags: tags
          })
        );
      }
      await waitForStack(['CREATE_COMPLETE'], 60);
      const created = await begin('created');
      await settle(created, () => true, 30);
      await end(created);
      const [first, second] = state.instanceIds;
      assert((await writerOf()) === first, `The writer is ${await writerOf()}, not ${first}.`);
      const host = (await describeCluster())!.Endpoint!;

      if (mode === 'cache') {
        const idle = await begin('cache-idle');
        await sleep(5 * MINUTE);
        await end(idle);
        const warm = await begin('cache-fill-and-read');
        const cache = await fillAndRead(host, 10);
        await end(warm);
        // CloudWatch shows a minute's data a few minutes later.
        await sleep(4 * MINUTE);
        report.cache = {
          ...cache,
          maxConnections: await maxConnections(host),
          idle: await idleMetrics(idle.startedAt, idle.endedAt!),
          // From the moment the table was full: the cache is filling or full.
          full: await idleMetrics(cache.filledAt, warm.endedAt!)
        };
        report.steps = steps;
        report.passed = true;
        return;
      }

      probe = startProbe({
        engine: state.engine,
        host,
        password: state.password,
        log: join(workDirectory, 'probe.log')
      });
      // Idle on db.t4g.medium with the probe writing: the baseline for memory, and the connection limit.
      const baseline = await begin('idle-on-medium');
      await sleep(6 * MINUTE);
      await end(baseline);
      report.maxConnections = { [TEMPLATE_CLASS]: await maxConnections(host) };

      await resizeInPlace('1-reader-in-place', second, LARGER_CLASS);
      await failOver('2-fail-over-to-resized-reader', second);
      await resizeInPlace('3-previous-writer-in-place-as-reader', first, LARGER_CLASS);
      const large = await begin('idle-on-large');
      await sleep(6 * MINUTE);
      await end(large);
      (report.maxConnections as Record<string, number>)[LARGER_CLASS] = await maxConnections(host);
      await resizeInPlace('4-writer-in-place', second, TEMPLATE_CLASS);
      report.steps = steps;
      await writeReport();

      // CloudFormation, with the template naming db.t4g.medium for both instances.
      const running = await classes();
      report.runningBeforeUpdates = running;
      assert(running[first] === LARGER_CLASS, `${first} runs on ${running[first]}, not ${LARGER_CLASS}.`);
      const cases = [
        {
          name: 'A: nothing of the database changes',
          change: { backupRetention: 1, autoMinorVersionUpgrade: true, marker: 'v2' },
          wanted: 'UPDATE_COMPLETE',
          backupRetention: 1,
          autoMinor: true
        },
        {
          name: 'B: the cluster’s backup retention changes',
          change: { backupRetention: 2, autoMinorVersionUpgrade: true, marker: 'v3' },
          wanted: 'UPDATE_COMPLETE',
          backupRetention: 2,
          autoMinor: true
        },
        {
          name: 'C: a property of both instances changes',
          change: { backupRetention: 2, autoMinorVersionUpgrade: false, marker: 'v4' },
          wanted: 'UPDATE_COMPLETE',
          backupRetention: 2,
          autoMinor: false
        },
        {
          name: 'D: the cluster and the instances change, a later resource fails, the update rolls back',
          change: { backupRetention: 3, autoMinorVersionUpgrade: true, marker: 'v5', fail: true },
          wanted: 'UPDATE_ROLLBACK_COMPLETE',
          backupRetention: 2,
          autoMinor: false
        }
      ];
      const results: Record<string, unknown>[] = [];
      report.cases = results;
      for (const probeCase of cases) {
        const since = new Date(Date.now() - 5_000);
        const record = await begin(`update ${probeCase.name}`);
        await cloudFormation.send(
          new UpdateStackCommand({
            StackName: state.stackName,
            TemplateBody: body(probeCase.change),
            Parameters: parameters,
            Tags: tags
          })
        );
        const status = await waitForStack([probeCase.wanted], 60, since);
        await settle(record, () => true, 20);
        await end(record);
        const [cluster, instances] = await Promise.all([describeCluster(), describeInstances()]);
        const result = {
          case: probeCase.name,
          stackStatus: status,
          seconds: record.seconds,
          classesAfter: record.classesAfter,
          backupRetentionAfter: cluster?.BackupRetentionPeriod,
          autoMinorAfter: Object.fromEntries(
            instances.map((i) => [i.DBInstanceIdentifier!, i.AutoMinorVersionUpgrade])
          ),
          rdsSizeEvents: await sizeEvents(since),
          databaseStackEvents: await databaseEventsOfLastUpdate()
        };
        results.push(result);
        await writeReport();
        console.info(JSON.stringify(result, null, 2));
        assert(
          JSON.stringify(record.classesAfter) === JSON.stringify(running),
          `${probeCase.name}: the sizes are ${JSON.stringify(record.classesAfter)}, not ${JSON.stringify(running)}.`
        );
        assert(
          !result.rdsSizeEvents.length,
          `${probeCase.name}: RDS shows a size change: ${result.rdsSizeEvents.join(' | ')}`
        );
        assert(
          result.backupRetentionAfter === probeCase.backupRetention,
          `${probeCase.name}: backup retention is ${result.backupRetentionAfter}, not ${probeCase.backupRetention}.`
        );
        assert(
          Object.values(result.autoMinorAfter).every((value) => value === probeCase.autoMinor),
          `${probeCase.name}: automatic minor upgrades are ${JSON.stringify(result.autoMinorAfter)}.`
        );
      }

      const summary = await probe.stop();
      probe = undefined;
      report.probe = summary;
      for (const step of steps) {
        const from = Date.parse(step.startedAt);
        const to = Date.parse(step.endedAt ?? new Date().toISOString());
        step.pauses = summary.pauses.filter(({ at }) => Date.parse(at) >= from - 1000 && Date.parse(at) <= to);
        step.longestPauseSeconds = Math.max(0, ...step.pauses.map(({ seconds }) => seconds));
      }
      // A write whose answer a pause cut off may still have been committed, so the table may hold more rows.
      assert(
        (summary.rowsAtEnd ?? 0) >= summary.acknowledgedWrites,
        `The table holds ${summary.rowsAtEnd} rows, and ${summary.acknowledgedWrites} writes were acknowledged.`
      );
      // CloudWatch shows a minute's data a few minutes later.
      await sleep(4 * MINUTE);
      report.idleMetrics = {
        [TEMPLATE_CLASS]: await idleMetrics(baseline.startedAt, baseline.endedAt!),
        [LARGER_CLASS]: await idleMetrics(large.startedAt, large.endedAt!)
      };
      report.rdsEvents = await allEvents(new Date(Date.parse(report.startedAt as string)));
      report.passed = true;
    }
  } catch (error) {
    failure = error;
    report.passed = false;
    report.error = error instanceof Error ? error.message : String(error);
    console.error(`FAILED: ${report.error}`);
  } finally {
    if (probe) report.probe = await probe.stop().catch((error: unknown) => String(error));
    report.steps = steps;
    await writeReport();
    // Cleanup: the stack and with it the cluster and its instances, without a final snapshot.
    const stack = await describeStack(cloudFormation, state.stackName);
    if (stack && stack.StackStatus !== 'DELETE_COMPLETE') {
      const ownerTag = stack.Tags?.find(({ Key }) => Key === 'owner')?.Value;
      assert(
        ownerTag === state.owner,
        `Stack ${state.stackName} is not this run's (owner ${ownerTag}); not deleting it.`
      );
      await cloudFormation.send(new DeleteStackCommand({ StackName: state.stackName }));
      await waitForStack(['DELETE_COMPLETE'], 60);
    }
    const cluster = await describeCluster().catch(() => undefined);
    const instances = await describeInstances().catch(() => []);
    const snapshots =
      (
        await rds
          .send(new DescribeDBClusterSnapshotsCommand({ DBClusterIdentifier: state.clusterId }))
          .catch(() => ({ DBClusterSnapshots: [] }))
      ).DBClusterSnapshots ?? [];
    const backups =
      (
        await rds
          .send(new DescribeDBClusterAutomatedBackupsCommand({ DBClusterIdentifier: state.clusterId }))
          .catch(() => ({ DBClusterAutomatedBackups: [] }))
      ).DBClusterAutomatedBackups ?? [];
    const cleanup = {
      stack: (await describeStack(cloudFormation, state.stackName)) ? 'present' : 'absent',
      cluster: cluster ? (cluster.Status ?? 'present') : 'absent',
      instances: instances.map(({ DBInstanceIdentifier }) => DBInstanceIdentifier),
      clusterSnapshots: snapshots.map(({ DBClusterSnapshotIdentifier }) => DBClusterSnapshotIdentifier),
      retainedBackups: backups.map(({ Status }) => Status)
    };
    const verified =
      cleanup.stack === 'absent' &&
      cleanup.cluster === 'absent' &&
      !cleanup.instances.length &&
      !cleanup.clusterSnapshots.length &&
      !cleanup.retainedBackups.length;
    report.cleanup = { ...cleanup, verified };
    await writeReport();
    console.info(JSON.stringify(report, null, 2));
    if (!verified) {
      console.error('Cleanup is not complete. Run the cleanup command printed at the start again.');
      process.exitCode = 1;
    }
  }
  if (failure) process.exit(1);
};

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
