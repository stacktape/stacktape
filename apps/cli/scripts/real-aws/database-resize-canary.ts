/**
 * Real-AWS scenario for the database resize with a pause of seconds (see README.md, "Database resize canary").
 *
 * Each variant is its own disposable stack with one relational database, deployed through the source CLI without a
 * Stacktape account. A probe writes a row every 200 ms while the size changes through `stacktape deploy
 * --database-resize short-pause`. The CLI is killed right after chosen steps and started again, alternating between
 * `deploy` and `database resize`, so every step is interrupted at least once across the variants.
 *
 * Guardrails: explicit opt-in, an exact expected account, a unique project per variant with an owner tag, state written
 * before anything is created, cleanup in `finally`, and deletion verified against AWS, including retained automated
 * backups, snapshots and Blue/Green deployments.
 */
import {
  CloudFormationClient,
  DeleteStackCommand,
  DescribeStackEventsCommand,
  DetectStackResourceDriftCommand,
  type StackEvent,
  waitUntilStackDeleteComplete
} from '@aws-sdk/client-cloudformation';
import { DeleteRepositoryCommand, DescribeRepositoriesCommand, ECRClient } from '@aws-sdk/client-ecr';
import {
  type DBInstance,
  DeleteBlueGreenDeploymentCommand,
  DeleteDBInstanceAutomatedBackupCommand,
  DeleteDBInstanceCommand,
  DescribeBlueGreenDeploymentsCommand,
  DescribeDBClustersCommand,
  DescribeDBClusterSnapshotsCommand,
  DescribeDBInstanceAutomatedBackupsCommand,
  DescribeDBInstancesCommand,
  DescribeDBSnapshotsCommand,
  ModifyDBClusterCommand,
  ModifyDBInstanceCommand,
  RDSClient,
  RestoreDBInstanceToPointInTimeCommand
} from '@aws-sdk/client-rds';
import {
  DeleteBucketCommand,
  DeleteObjectCommand,
  GetBucketTaggingCommand,
  GetObjectCommand,
  HeadBucketCommand,
  S3Client
} from '@aws-sdk/client-s3';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { fromIni } from '@aws-sdk/credential-providers';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { getGloballyUniqueStackHash } from '@stacktape/naming/stack-identity';
import { randomBytes } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import pg from 'pg';
import { blueGreenDeploymentName, temporaryInstanceId } from '../../src/domain/database-resize/shared';
import { DATABASE_RESIZE_RECORD_S3_KEY } from '../../src/domain/database-resize/types';
import {
  assert,
  assertOwned,
  CLI_DIRECTORY,
  describeStack,
  emptyBucket,
  type Environment,
  isMissing,
  OWNER_TAG,
  readStackResources,
  sleep
} from './source-cli-canary';
import { isRecord } from '@stacktape/config-inference/scan/probe';

const PREFIX = 'STP_AWS_DBRESIZE_CANARY_';
/** A name that says nothing about the stage type, so the stage counts as production and only the flag approves. */
export const STAGE = 'main';
export const DATABASE = 'db';
const COMMAND_TIMEOUT_MS = 100 * 60_000;
const AURORA_MAX_PAUSE_MS = 30_000;

type VariantId =
  | 'aurora-postgres'
  | 'aurora-mysql'
  | 'rds-postgres'
  | 'rds-postgres-multi-az'
  | 'rds-postgres-replica'
  | 'rds-mysql';

/** A step's progress line. The CLI prints it right after the API call of that step was accepted. */
const STEP_LINES = {
  'set-scaling': /Set the cluster's Serverless v2 capacity range/,
  'create-temporary': /Creating a temporary instance/,
  'fail-over': /Switching writes to the temporary instance/,
  'modify-original': /Database resize \(db\): Changing \S+ to /,
  'fail-back': /Switching writes back to/,
  'delete-temporary': /Deleting the temporary instance/,
  'create-blue-green': /Asked AWS to create a copy/,
  'modify-new-instance': /Changing the new instance/,
  'switch-over': /Asked AWS to switch to the new instance/,
  'keep-previous': /Recorded the previous instance/,
  'delete-blue-green': /Removed the finished Blue\/Green deployment/
} as const;
type StepId = keyof typeof STEP_LINES;

type Phase = {
  label: string;
  /** The `engine:` block of the config this phase deploys, indented for the resource's properties. */
  engine: string;
  /** The class the writer must have afterwards. */
  targetClass: string;
  /** The class the read replica must have afterwards, in the variant that has one. */
  replicaTargetClass?: string;
  /** Steps after which the CLI is killed, in order. The next command continues from there. */
  kills: StepId[];
};

export type Variant = {
  id: VariantId;
  short: string;
  kind: 'aurora' | 'rds';
  probeEngine: 'postgres' | 'mysql';
  initialEngine: string;
  /** Aurora: how many instances the cluster has (default 1). The first is the writer before and after the resize. */
  auroraInstances?: number;
  phases: Phase[];
  /** How the kept previous RDS instance goes: `database resize --finish`, or left for the stack delete to remove. */
  finish: 'command' | 'stack-delete';
  /** Restores the retained backup of the previous instance to a time before the switch and reads it. */
  restoreCheck?: boolean;
  /** Right after the switch is requested, `stacktape delete` must refuse and leave the stack as it is. */
  deleteWhileUnfinished?: boolean;
  /**
   * At the end, changes the size back with a deploy that has no flag and cannot ask: it must resize the plain way, as
   * deploys did before. The probe measures that pause for comparison.
   */
  plainResizeBack?: boolean;
};

const rdsEngine = (type: string, version: string, instanceSize: string, extra = '') =>
  `engine:
        type: ${type}
        properties:
          version: '${version}'
          primaryInstance:
            instanceSize: ${instanceSize}${extra}`;

const auroraEngine = (type: string, version: string, sizes: string[]) =>
  `engine:
        type: ${type}
        properties:
          version: '${version}'
          instances:${sizes.map((size) => `\n            - instanceSize: ${size}`).join('')}`;

const VARIANTS: Variant[] = [
  {
    id: 'aurora-postgres',
    short: 'aur',
    kind: 'aurora',
    probeEngine: 'postgres',
    initialEngine: `engine:
        type: aurora-postgresql
        properties:
          version: '17.11'
          instances:
            - instanceSize: db.t4g.medium`,
    phases: [
      {
        label: 'fixed-to-serverless',
        engine: `engine:
        type: aurora-postgresql-serverless-v2
        properties:
          version: '17.11'
          minCapacity: 0.5
          maxCapacity: 2`,
        targetClass: 'db.serverless',
        kills: ['set-scaling', 'create-temporary', 'fail-over', 'modify-original', 'fail-back', 'delete-temporary']
      },
      {
        label: 'serverless-to-fixed',
        engine: `engine:
        type: aurora-postgresql
        properties:
          version: '17.11'
          instances:
            - instanceSize: db.t4g.medium`,
        targetClass: 'db.t4g.medium',
        kills: []
      }
    ],
    finish: 'command'
  },
  {
    // A writer and a reader, both moving to a larger size: each original changes while it is a reader, and the writer
    // returns to the first instance.
    id: 'aurora-mysql',
    short: 'aum',
    kind: 'aurora',
    probeEngine: 'mysql',
    auroraInstances: 2,
    initialEngine: auroraEngine('aurora-mysql', '8.0.mysql_aurora.3.11.1', ['db.t4g.medium', 'db.t4g.medium']),
    phases: [
      {
        label: 'medium-to-large',
        engine: auroraEngine('aurora-mysql', '8.0.mysql_aurora.3.11.1', ['db.t4g.large', 'db.t4g.large']),
        targetClass: 'db.t4g.large',
        kills: ['create-temporary', 'fail-over', 'modify-original', 'fail-back', 'delete-temporary']
      }
    ],
    finish: 'command'
  },
  {
    id: 'rds-postgres',
    short: 'pg',
    kind: 'rds',
    probeEngine: 'postgres',
    initialEngine: rdsEngine('postgres', '18.6', 'db.t4g.micro'),
    phases: [
      {
        label: 'micro-to-small',
        engine: rdsEngine('postgres', '18.6', 'db.t4g.small'),
        targetClass: 'db.t4g.small',
        kills: ['create-blue-green', 'switch-over', 'keep-previous', 'delete-blue-green']
      }
    ],
    finish: 'command',
    restoreCheck: true,
    deleteWhileUnfinished: true
  },
  {
    id: 'rds-postgres-multi-az',
    short: 'maz',
    kind: 'rds',
    probeEngine: 'postgres',
    initialEngine: rdsEngine('postgres', '17.11', 'db.t4g.micro', '\n            multiAz: true'),
    phases: [
      {
        label: 'micro-to-small',
        engine: rdsEngine('postgres', '17.11', 'db.t4g.small', '\n            multiAz: true'),
        targetClass: 'db.t4g.small',
        kills: ['switch-over']
      }
    ],
    finish: 'stack-delete'
  },
  {
    id: 'rds-postgres-replica',
    short: 'rep',
    kind: 'rds',
    probeEngine: 'postgres',
    initialEngine: rdsEngine(
      'postgres',
      '18.6',
      'db.t4g.micro',
      '\n          readReplicas:\n            - instanceSize: db.t4g.micro'
    ),
    phases: [
      {
        label: 'micro-to-small',
        // The replica changes size with the primary. AWS gives the replica's copy the replica's old size, so the step
        // that changes the copy before the switch runs here.
        engine: rdsEngine(
          'postgres',
          '18.6',
          'db.t4g.small',
          '\n          readReplicas:\n            - instanceSize: db.t4g.small'
        ),
        targetClass: 'db.t4g.small',
        replicaTargetClass: 'db.t4g.small',
        kills: ['modify-new-instance', 'keep-previous']
      }
    ],
    finish: 'command'
  },
  {
    id: 'rds-mysql',
    short: 'my',
    kind: 'rds',
    probeEngine: 'mysql',
    initialEngine: rdsEngine('mysql', '8.4.11', 'db.t4g.micro'),
    phases: [
      {
        label: 'micro-to-small',
        engine: rdsEngine('mysql', '8.4.11', 'db.t4g.small'),
        targetClass: 'db.t4g.small',
        kills: ['create-blue-green', 'switch-over']
      }
    ],
    finish: 'command',
    plainResizeBack: true
  }
];

export type Options = {
  expectedAccountId: string;
  profile: string;
  region: string;
  owner: string;
  run: string;
  stateFile: string;
  workDirectory: string;
  reportFile?: string;
  only: VariantId[];
  /**
   * Variants whose resize record is deleted before the stack delete, as an earlier delete that emptied the bucket and
   * did not finish leaves it. The delete must then find the kept previous instance by its tags.
   */
  loseRecord: VariantId[];
};

export type VariantState = {
  projectName: string;
  stackName: string;
  projectDirectory: string;
  deploymentBucket: string;
  repositoryName: string;
  password: string;
  stackId?: string;
  /** Every instance resource ID seen in this stack, to find retained backups after the instances are gone. */
  dbiResourceIds: string[];
  restoredInstanceId?: string;
  cleanupVerifiedAt?: string;
};
export type State = {
  accountId: string;
  region: string;
  owner: string;
  run: string;
  variants: Partial<Record<VariantId, VariantState>>;
};

export type Clients = {
  cloudFormation: CloudFormationClient;
  rds: RDSClient;
  s3: S3Client;
  ecr: ECRClient;
  sts: STSClient;
};

const resolveOptions = (env: Environment = process.env): Options => {
  assert(env[`${PREFIX}DEPLOY`] === '1', `Refusing to mutate AWS without explicit opt-in. Set ${PREFIX}DEPLOY=1.`);
  assert(
    !Object.keys(env).some((name) => name === 'AWS_ENDPOINT_URL' || name.startsWith('AWS_ENDPOINT_URL_')),
    'Refusing to run while an AWS endpoint override is set.'
  );
  const expectedAccountId = env[`${PREFIX}EXPECTED_ACCOUNT_ID`]?.trim() ?? '';
  assert(/^\d{12}$/.test(expectedAccountId), `${PREFIX}EXPECTED_ACCOUNT_ID must be the exact 12-digit account id.`);
  const profile = env[`${PREFIX}PROFILE`]?.trim() ?? '';
  assert(/^[\w.-]{1,64}$/.test(profile), `${PREFIX}PROFILE must name the exact local AWS profile.`);
  const region = env[`${PREFIX}REGION`]?.trim() || 'eu-west-1';
  assert(/^[a-z]{2}(?:-[a-z0-9]+)+-\d+$/.test(region), `${PREFIX}REGION must be an AWS region.`);
  const owner = env[`${PREFIX}OWNER`]?.trim() ?? '';
  assert(/^[\w.:-]{1,128}$/.test(owner), `${PREFIX}OWNER must identify this run.`);
  const run = env[`${PREFIX}RUN`]?.trim() || `${Date.now().toString(36).slice(-5)}${randomBytes(1).toString('hex')}`;
  assert(/^[a-z0-9]{4,10}$/.test(run), `${PREFIX}RUN must be 4 to 10 lowercase letters and digits.`);
  const stateFile = env[`${PREFIX}STATE_FILE`]?.trim() ?? '';
  assert(isAbsolute(stateFile), `${PREFIX}STATE_FILE must be an absolute path.`);
  const reportFile = env[`${PREFIX}REPORT`]?.trim();
  assert(!reportFile || isAbsolute(reportFile), `${PREFIX}REPORT must be an absolute path.`);
  const only = (env[`${PREFIX}ONLY`]?.trim() || VARIANTS.map(({ id }) => id).join(','))
    .split(',')
    .map((id) => id.trim()) as VariantId[];
  for (const id of only)
    assert(
      VARIANTS.some((variant) => variant.id === id),
      `${PREFIX}ONLY names an unknown variant: ${id}.`
    );
  const loseRecord = (env[`${PREFIX}LOSE_RECORD`]?.trim() || '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean) as VariantId[];
  for (const id of loseRecord)
    assert(only.includes(id), `${PREFIX}LOSE_RECORD names a variant this run does not include: ${id}.`);
  return {
    expectedAccountId,
    profile,
    region,
    owner,
    run,
    stateFile,
    workDirectory: `${stateFile}.d`,
    ...(reportFile && { reportFile }),
    only,
    loseRecord
  };
};

export const createClients = ({ profile, region }: Options): Clients => {
  const config = { credentials: fromIni({ profile }), region, maxAttempts: 8, ignoreConfiguredEndpointUrls: true };
  return {
    cloudFormation: new CloudFormationClient(config),
    rds: new RDSClient(config),
    s3: new S3Client(config),
    ecr: new ECRClient(config),
    sts: new STSClient(config)
  };
};

const writeState = (options: Options, state: State) =>
  writeFile(options.stateFile, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });

export const configSource = ({
  owner,
  password,
  ip,
  engine
}: {
  owner: string;
  password: string;
  ip: string;
  engine: string;
}) =>
  `stackConfig:
  tags:
    - name: owner
      value: cost-b4a-database-resize
    - name: ${OWNER_TAG}
      value: '${owner}'
resources:
  ${DATABASE}:
    type: relational-database
    properties:
      credentials:
        masterUserPassword: '${password}'
      ${engine}
      accessibility:
        accessibilityMode: whitelisted-ips-only
        whitelistedIps:
          - ${ip}/32
      deletionProtection: true
      automatedBackupRetentionDays: 1
`;

// ----- The source CLI ---------------------------------------------------------------------------------------------

const activeChildren = new Set<ReturnType<typeof Bun.spawn>>();
const stopChild = (child: ReturnType<typeof Bun.spawn>, signal: NodeJS.Signals) => {
  try {
    process.kill(-child.pid, signal);
  } catch {
    child.kill(signal);
  }
};
let builtOnce = false;
/** The canary built the CLI bundle: every later command reuses it. */
export const markCliBuilt = () => {
  builtOnce = true;
};

/**
 * One source-built CLI command in agent mode, with an empty home so it runs without a Stacktape account. With
 * `killAfter`, the process group is killed as soon as a line matching it appears.
 */
export const runCli = async ({
  options,
  args,
  home,
  log,
  killAfter,
  allowFailure = false,
  extraEnv = {}
}: {
  options: Pick<Options, 'profile' | 'run'>;
  args: string[];
  home: string;
  log: string;
  killAfter?: RegExp;
  /** Variables the command gets in addition, such as test-only settings. */
  extraEnv?: Environment;
  /** The command is expected to fail: its result is returned instead of failing the canary. */
  allowFailure?: boolean;
}) => {
  const developerHome = process.env.HOME ?? homedir();
  const invocationId = `dbr-${options.run}-${Date.now().toString(36)}-${randomBytes(2).toString('hex')}`;
  const env: Environment = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    STACKTAPE_CREDENTIAL_STORE: 'file',
    AWS_CONFIG_FILE: process.env.AWS_CONFIG_FILE ?? join(developerHome, '.aws', 'config'),
    AWS_SHARED_CREDENTIALS_FILE: process.env.AWS_SHARED_CREDENTIALS_FILE ?? join(developerHome, '.aws', 'credentials'),
    AWS_PROFILE: options.profile,
    AWS_DEFAULT_PROFILE: options.profile,
    AWS_SDK_LOAD_CONFIG: '1',
    AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: 'true',
    STP_DISABLE_TELEMETRY: '1',
    STP_INVOCATION_ID: invocationId,
    // The canary builds the CLI once before its first command; every command reuses that bundle.
    STP_DEV_REUSE_BUILD: builtOnce ? '1' : undefined,
    ...extraEnv
  };
  for (const name of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'STACKTAPE_API_KEY']) {
    delete env[name];
  }
  const cliArgs = ['run', 'scripts/dev.ts', ...args, '--agent'];
  const startedAt = Date.now();
  appendFileSync(
    log,
    `\n$ bun ${cliArgs.join(' ')}   # ${new Date().toISOString()}${killAfter ? ` kill after ${killAfter}` : ''}\n`
  );
  const child = Bun.spawn({
    cmd: ['bun', ...cliArgs],
    cwd: CLI_DIRECTORY,
    env,
    stdout: 'pipe',
    stderr: 'pipe',
    detached: true
  });
  activeChildren.add(child);
  const timer = setTimeout(() => stopChild(child, 'SIGKILL'), COMMAND_TIMEOUT_MS);
  let killed = false;
  const lines: string[] = [];
  const readLines = async (stream: ReadableStream<Uint8Array>, isStdout: boolean) => {
    const decoder = new TextDecoder();
    let pending = '';
    for await (const chunk of stream) {
      pending += decoder.decode(chunk, { stream: true });
      let index: number;
      while ((index = pending.indexOf('\n')) !== -1) {
        const line = pending.slice(0, index);
        pending = pending.slice(index + 1);
        appendFileSync(log, `${isStdout ? '' : '[stderr] '}${line}\n`);
        if (isStdout) lines.push(line);
        if (killAfter && !killed && killAfter.test(line)) {
          killed = true;
          appendFileSync(log, `# killed here at ${new Date().toISOString()}\n`);
          stopChild(child, 'SIGKILL');
        }
      }
    }
    if (pending) {
      appendFileSync(log, `${pending}\n`);
      if (isStdout) lines.push(pending);
    }
  };
  const [, , exitCode] = await Promise.all([
    readLines(child.stdout as ReadableStream<Uint8Array>, true),
    readLines(child.stderr as ReadableStream<Uint8Array>, false),
    child.exited
  ]).finally(() => {
    clearTimeout(timer);
    activeChildren.delete(child);
  });
  await rm(join(CLI_DIRECTORY, '.stacktape', invocationId), { recursive: true, force: true });
  const records = lines.flatMap((line) => {
    if (!line.trim().startsWith('{')) return [];
    try {
      const value: unknown = JSON.parse(line);
      return isRecord(value) ? [value] : [];
    } catch {
      return [];
    }
  });
  const result = records.findLast(({ type }) => type === 'result') as
    | { ok?: boolean; code?: unknown; message?: unknown; data?: { result?: Record<string, unknown> } }
    | undefined;
  if (!killed && !allowFailure) {
    assert(
      exitCode === 0 && result?.ok === true,
      `CLI ${args[0]} failed (${exitCode}): ${String(result?.code)}: ${String(result?.message)}. Log: ${log}`
    );
  }
  return { killed, exitCode, result, lines, seconds: Math.round((Date.now() - startedAt) / 100) / 10 };
};

// ----- The write probe --------------------------------------------------------------------------------------------

export type Probe = { stop: () => Promise<ProbeSummary>; log: string };
type ProbeSummary = {
  acknowledgedWrites: number;
  failedAttempts: number;
  rowsAtEnd: number | null;
  longestPauseSeconds: number;
  /** Every pause over two seconds: when it started and how long it lasted. */
  pauses: { at: string; seconds: number }[];
};

const analyzeProbe = (log: string): ProbeSummary => {
  const lines = readFileSync(log, 'utf8').trim().split('\n');
  const attempts = lines.flatMap((line) => {
    const [at, status] = line.split(' ');
    return status === 'ok' || status === 'err' ? [{ t: Date.parse(at), ok: status === 'ok' }] : [];
  });
  const ok = attempts.filter((attempt) => attempt.ok).map(({ t }) => t);
  let longest = 0;
  const pauses: ProbeSummary['pauses'] = [];
  for (let index = 1; index < ok.length; index += 1) {
    const gap = ok[index] - ok[index - 1];
    longest = Math.max(longest, gap);
    if (gap > 2000) pauses.push({ at: new Date(ok[index - 1]).toISOString(), seconds: Math.round(gap / 100) / 10 });
  }
  const final = lines.findLast((line) => line.includes(' final rows='));
  return {
    acknowledgedWrites: ok.length,
    failedAttempts: attempts.length - ok.length,
    rowsAtEnd: final ? Number(final.split('final rows=')[1]) : null,
    longestPauseSeconds: Math.round(longest / 100) / 10,
    pauses
  };
};

export const startProbe = ({
  engine,
  host,
  password,
  log
}: {
  engine: string;
  host: string;
  password: string;
  log: string;
}): Probe => {
  const child = Bun.spawn({
    cmd: ['bun', join(import.meta.dir, 'database-write-probe.ts'), engine, host, log],
    cwd: CLI_DIRECTORY,
    env: { ...process.env, STP_PROBE_PASSWORD: password },
    stdout: 'ignore',
    stderr: 'ignore'
  });
  activeChildren.add(child);
  return {
    log,
    stop: async () => {
      child.kill('SIGTERM');
      await Promise.race([child.exited, sleep(90_000)]);
      activeChildren.delete(child);
      return analyzeProbe(log);
    }
  };
};

// ----- AWS reads --------------------------------------------------------------------------------------------------

export const describeInstance = (clients: Clients, identifier: string) =>
  clients.rds.send(new DescribeDBInstancesCommand({ DBInstanceIdentifier: identifier })).then(
    ({ DBInstances }) => DBInstances?.[0],
    (error: unknown) => {
      if (isMissing(error, ['DBInstanceNotFound', 'DBInstanceNotFoundFault'])) return undefined;
      throw error;
    }
  );

const describeCluster = (clients: Clients, identifier: string) =>
  clients.rds.send(new DescribeDBClustersCommand({ DBClusterIdentifier: identifier })).then(
    ({ DBClusters }) => DBClusters?.[0],
    (error: unknown) => {
      if (isMissing(error, ['DBClusterNotFoundFault'])) return undefined;
      throw error;
    }
  );

/** Every instance whose name starts with this run's stack name, which no other stack shares. */
const listOwnInstances = async (clients: Clients, stackName: string) => {
  const instances: DBInstance[] = [];
  let marker: string | undefined;
  do {
    const page = await clients.rds.send(new DescribeDBInstancesCommand({ Marker: marker }));
    instances.push(
      ...(page.DBInstances ?? []).filter(({ DBInstanceIdentifier }) =>
        DBInstanceIdentifier?.startsWith(`${stackName}-`)
      )
    );
    marker = page.Marker;
  } while (marker);
  return instances;
};

const listBlueGreen = async (clients: Clients, instanceId: string) =>
  (
    await clients.rds.send(
      new DescribeBlueGreenDeploymentsCommand({
        Filters: [{ Name: 'blue-green-deployment-name', Values: [blueGreenDeploymentName(instanceId)] }]
      })
    )
  ).BlueGreenDeployments ?? [];

/** The automated backups AWS has for an instance, existing or deleted. AWS answers "not found" when there are none. */
const automatedBackupsOf = (clients: Clients, DbiResourceId: string) =>
  clients.rds.send(new DescribeDBInstanceAutomatedBackupsCommand({ DbiResourceId })).then(
    ({ DBInstanceAutomatedBackups }) => DBInstanceAutomatedBackups ?? [],
    (error: unknown) => {
      if (isMissing(error, ['DBInstanceAutomatedBackupNotFoundFault'])) return [];
      throw error;
    }
  );

const readResizeRecord = async (clients: Clients, bucket: string) => {
  try {
    const { Body } = await clients.s3.send(
      new GetObjectCommand({ Bucket: bucket, Key: DATABASE_RESIZE_RECORD_S3_KEY })
    );
    return JSON.parse((await Body?.transformToString()) ?? '{}') as {
      databases?: Record<string, Record<string, unknown>>;
    };
  } catch (error) {
    if (isMissing(error, ['NoSuchKey'])) return undefined;
    throw error;
  }
};

/** Whether CloudFormation sees the database's resources as it deployed them. */
const driftOf = async (clients: Clients, stackName: string, logicalIds: string[]) => {
  const result: Record<string, string> = {};
  for (const LogicalResourceId of logicalIds) {
    const { StackResourceDrift } = await clients.cloudFormation.send(
      new DetectStackResourceDriftCommand({ StackName: stackName, LogicalResourceId })
    );
    result[LogicalResourceId] = StackResourceDrift?.StackResourceDriftStatus ?? 'UNKNOWN';
    if (StackResourceDrift?.StackResourceDriftStatus === 'MODIFIED') {
      result[`${LogicalResourceId}.differences`] = JSON.stringify(
        StackResourceDrift.PropertyDifferences?.map(({ PropertyPath, ExpectedValue, ActualValue }) => [
          PropertyPath,
          ExpectedValue,
          ActualValue
        ])
      );
    }
  }
  return result;
};

const myPublicIp = async () => {
  const ip = (await (await fetch('https://checkip.amazonaws.com')).text()).trim();
  assert(/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip), "Could not read this machine's public IP address.");
  return ip;
};

const withoutAwsTags = (tags: DBInstance['TagList']) =>
  Object.fromEntries(
    (tags ?? []).filter(({ Key }) => Key && !Key.startsWith('aws:')).map(({ Key, Value }) => [Key!, Value ?? ''])
  );
const awsTagKeys = (tags: DBInstance['TagList']) =>
  (tags ?? [])
    .map(({ Key }) => Key ?? '')
    .filter((key) => key.startsWith('aws:'))
    .toSorted();

// ----- One variant ------------------------------------------------------------------------------------------------

/** Reads the instance every 15 seconds for up to 30 minutes, until it is available, and returns the last read. */
const waitUntilAvailable = async (clients: Clients, identifier: string) => {
  let instance: DBInstance | undefined;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    instance = await describeInstance(clients, identifier);
    if (instance?.DBInstanceStatus === 'available') break;
    await sleep(15_000);
  }
  return instance;
};

const runVariant = async ({
  variant,
  options,
  clients,
  state,
  variantState,
  ip,
  report
}: {
  variant: Variant;
  options: Options;
  clients: Clients;
  state: State;
  variantState: VariantState;
  ip: string;
  report: Record<string, unknown>;
}) => {
  const { stackName, projectName, projectDirectory, password } = variantState;
  const log = join(options.workDirectory, `${variant.id}-cli.log`);
  const awsLog = join(options.workDirectory, `${variant.id}-aws.jsonl`);
  const home = await mkdtemp(join(tmpdir(), 'stp-dbr-home-'));
  const configPath = join(projectDirectory, 'stacktape.yml');
  const stackArgs = [
    '--configPath',
    configPath,
    '--projectName',
    projectName,
    '--stage',
    STAGE,
    '--region',
    options.region,
    '--profile',
    options.profile
  ];
  const deployArgs = ['deploy', ...stackArgs, '--autoConfirmOperation', '--databaseResize', 'short-pause'];
  const resizeArgs = ['database:resize', DATABASE, ...stackArgs, '--autoConfirmOperation'];
  const cli = (args: string[], killAfter?: RegExp) => runCli({ options, args, home, log, killAfter });
  const timings: Record<string, number> = {};
  report.timingsSeconds = timings;
  const startedAt = Date.now();
  const mark = (name: string) => {
    timings[name] = Math.round((Date.now() - startedAt) / 1000);
    console.info(`[${variant.id}] ${name} at ${timings[name]} s`);
  };
  const writeConfig = (engine: string) =>
    writeFile(configPath, configSource({ owner: options.owner, password, ip, engine }), { mode: 0o600 });

  const primaryId = variant.kind === 'aurora' ? `${stackName}-${DATABASE}-0` : `${stackName}-${DATABASE}`;
  const clusterId = `${stackName}-${DATABASE}`;
  const replicaId = `${stackName}-${DATABASE}-rep0`;
  const auroraInstanceIds = Array.from(
    { length: variant.auroraInstances ?? 1 },
    (_, index) => `${stackName}-${DATABASE}-${index}`
  );
  const databaseLogicalIds =
    variant.kind === 'aurora'
      ? [
          cfLogicalNames.auroraDbCluster(DATABASE),
          ...auroraInstanceIds.map((_, index) => cfLogicalNames.auroraDbInstance(DATABASE, index))
        ]
      : [
          cfLogicalNames.dbInstance(DATABASE),
          ...(variant.id === 'rds-postgres-replica' ? [cfLogicalNames.dbReplica(DATABASE, 0)] : [])
        ];

  let runningProbe: Probe | undefined;
  // Records what AWS shows every 20 seconds: the source of the recorded responses the unit tests use.
  const recorderState = { running: true };
  const recorder = (async () => {
    while (recorderState.running) {
      try {
        const snapshot: Record<string, unknown> = { at: new Date().toISOString() };
        const instances = await listOwnInstances(clients, stackName);
        snapshot.instances = instances;
        for (const { DbiResourceId } of instances) {
          if (DbiResourceId && !variantState.dbiResourceIds.includes(DbiResourceId)) {
            variantState.dbiResourceIds.push(DbiResourceId);
            await writeState(options, state);
          }
        }
        if (variant.kind === 'aurora') snapshot.cluster = await describeCluster(clients, clusterId);
        else snapshot.blueGreen = await listBlueGreen(clients, primaryId);
        // The state record of the same moment, once the stack has its deployment bucket.
        snapshot.record = await readResizeRecord(clients, variantState.deploymentBucket).catch(() => undefined);
        appendFileSync(awsLog, `${JSON.stringify(snapshot)}\n`);
      } catch (error) {
        appendFileSync(awsLog, `${JSON.stringify({ at: new Date().toISOString(), error: String(error) })}\n`);
      }
      await sleep(20_000);
    }
  })();

  try {
    // 1. The database, created by a normal first deploy.
    await writeConfig(variant.initialEngine);
    const first = await cli(['deploy', ...stackArgs, '--autoConfirmOperation']);
    mark('created');
    const stack = await describeStack(clients.cloudFormation, stackName);
    assert(stack, `${stackName} does not exist after the first deploy.`);
    assertOwned(stack, options.owner);
    variantState.stackId = stack.StackId;
    await writeState(options, state);
    report.firstDeploySeconds = first.seconds;

    const host =
      variant.kind === 'aurora'
        ? (await describeCluster(clients, clusterId))?.Endpoint
        : (await describeInstance(clients, primaryId))?.Endpoint?.Address;
    assert(host, `No endpoint for ${primaryId}.`);
    const original = await describeInstance(clients, primaryId);
    assert(original?.DbiResourceId, `${primaryId} does not exist.`);
    const tagsBefore = withoutAwsTags(original.TagList);
    const protectedBefore =
      variant.kind === 'aurora'
        ? (await describeCluster(clients, clusterId))?.DeletionProtection
        : original.DeletionProtection;
    assert(protectedBefore === true, `Deletion protection is not on for ${primaryId} after the first deploy.`);
    report.before = {
      instanceClass: original.DBInstanceClass,
      dbiResourceId: original.DbiResourceId,
      engineVersion: original.EngineVersion,
      multiAz: original.MultiAZ,
      tags: Object.keys(tagsBefore).toSorted(),
      awsTags: awsTagKeys(original.TagList)
    };

    const phases: Record<string, unknown>[] = [];
    report.phases = phases;
    let switchRequestedAt: number | undefined;
    // Every phase writes to the same table, so the rows at the end are compared with all writes so far.
    let acknowledgedSoFar = 0;
    for (const phase of variant.phases) {
      const phaseReport: Record<string, unknown> = { label: phase.label, targetClass: phase.targetClass };
      phases.push(phaseReport);
      const probe = (runningProbe = startProbe({
        engine: variant.probeEngine,
        host,
        password,
        log: join(options.workDirectory, `${variant.id}-${phase.label}-probe.log`)
      }));
      await sleep(45_000);
      const beforeResize = Date.now();
      phaseReport.startedAt = new Date(beforeResize).toISOString();
      await writeConfig(phase.engine);

      // 2. The resize through `deploy`, killed after each listed step and continued by the other command.
      const interruptions: Record<string, unknown>[] = [];
      phaseReport.interruptions = interruptions;
      let command: 'deploy' | 'resize' = 'deploy';
      for (const step of phase.kills) {
        const run = await cli(command === 'deploy' ? deployArgs : resizeArgs, STEP_LINES[step]);
        if (step === 'switch-over' && run.killed) switchRequestedAt = Date.now();
        interruptions.push({ killedAfter: step, command, killed: run.killed, seconds: run.seconds });
        assert(
          run.killed,
          `The ${command} finished without the step "${step}" appearing, so it could not be interrupted there.`
        );
        mark(`${phase.label}:killed-after-${step}`);
        if (step === 'switch-over' && variant.deleteWhileUnfinished) {
          // 2a. A stack delete while AWS switches: refused before it asks or changes anything.
          const refused = await runCli({
            options,
            args: ['delete', ...stackArgs, '--autoConfirmOperation'],
            home,
            log,
            allowFailure: true
          });
          const stackAfter = await describeStack(clients.cloudFormation, stackName);
          phaseReport.deleteWhileUnfinished = {
            ok: refused.result?.ok,
            code: refused.result?.code,
            message: refused.result?.message,
            hints: (refused.result?.data as { hints?: unknown } | undefined)?.hints,
            stackStatusAfter: stackAfter?.StackStatus,
            seconds: refused.seconds
          };
          assert(
            refused.result?.ok === false && String(refused.result.message).includes('is not finished'),
            `The delete during the resize was not refused as unfinished: ${String(refused.result?.code)}: ${String(refused.result?.message)}`
          );
          assert(
            !!stackAfter && !stackAfter.StackStatus?.startsWith('DELETE'),
            `The refused delete changed the stack: ${stackAfter?.StackStatus}.`
          );
          assert(!!(await describeInstance(clients, primaryId)), `${primaryId} is gone after the refused delete.`);
          mark(`${phase.label}:delete-refused-mid-switch`);
        }
        command = command === 'deploy' ? 'resize' : 'deploy';
      }
      if (command === 'resize') {
        const finishing = await cli(resizeArgs);
        phaseReport.finishedByResizeCommand = finishing.result?.data?.result;
      }
      // The deploy finishes the resize, or finds it finished, and CloudFormation records the size.
      const recording = await cli(deployArgs);
      phaseReport.deployResult = (
        recording.result?.data?.result as Record<string, unknown> | undefined
      )?.databaseResizes;
      mark(`${phase.label}:deployed`);
      if (variant.kind === 'rds') {
        const sawSwitch = recording.lines.findLast((line) => STEP_LINES['switch-over'].test(line));
        if (sawSwitch && !switchRequestedAt) switchRequestedAt = Date.now();
      }
      await sleep(45_000);
      const writes = await probe.stop();
      runningProbe = undefined;
      phaseReport.writes = writes;

      // 3. What must hold afterwards.
      acknowledgedSoFar += writes.acknowledgedWrites;
      phaseReport.acknowledgedWritesSoFar = acknowledgedSoFar;
      assert(writes.rowsAtEnd !== null, `The probe could not count the rows of ${variant.id} at the end.`);
      // A write whose acknowledgment was lost on the way can exist without being counted, never the other way round.
      assert(
        writes.rowsAtEnd >= acknowledgedSoFar,
        `${variant.id} lost acknowledged writes: ${acknowledgedSoFar} acknowledged, ${writes.rowsAtEnd} rows.`
      );
      if (variant.kind === 'aurora') {
        assert(
          writes.longestPauseSeconds * 1000 < AURORA_MAX_PAUSE_MS,
          `Writes to ${variant.id} paused for ${writes.longestPauseSeconds} s, over the ${AURORA_MAX_PAUSE_MS / 1000} s allowed.`
        );
      }
      const current = await describeInstance(clients, primaryId);
      assert(
        current?.DBInstanceStatus === 'available' && current.DBInstanceClass === phase.targetClass,
        `${primaryId} is ${current?.DBInstanceStatus} on ${current?.DBInstanceClass}, expected available on ${phase.targetClass}.`
      );
      const record = await readResizeRecord(clients, variantState.deploymentBucket);
      if (variant.kind === 'aurora') {
        const cluster = await describeCluster(clients, clusterId);
        const writers = cluster?.DBClusterMembers?.filter(({ IsClusterWriter }) => IsClusterWriter) ?? [];
        assert(
          writers.length === 1 && writers[0].DBInstanceIdentifier === primaryId,
          `The writer of ${clusterId} is ${writers.map(({ DBInstanceIdentifier }) => DBInstanceIdentifier).join(', ')}, not ${primaryId}.`
        );
        assert(
          cluster?.DBClusterMembers?.length === auroraInstanceIds.length,
          `${clusterId} has ${cluster?.DBClusterMembers?.length} instances, not ${auroraInstanceIds.length}.`
        );
        for (const instanceId of auroraInstanceIds.slice(1)) {
          const reader = await describeInstance(clients, instanceId);
          assert(
            reader?.DBInstanceStatus === 'available' && reader.DBInstanceClass === phase.targetClass,
            `${instanceId} is ${reader?.DBInstanceStatus} on ${reader?.DBInstanceClass}, expected available on ${phase.targetClass}.`
          );
        }
        assert(
          !(await describeInstance(clients, temporaryInstanceId(clusterId))),
          'The temporary instance still exists.'
        );
        assert(cluster.DeletionProtection === true, `Deletion protection is off on ${clusterId}.`);
        assert(
          !!cluster.EarliestRestorableTime && cluster.EarliestRestorableTime.getTime() < beforeResize,
          `${clusterId} cannot be restored to a time before the resize.`
        );
        assert(!record?.databases?.[DATABASE], 'The resize record still has an entry for the finished Aurora resize.');
        phaseReport.earliestRestorableTime = cluster.EarliestRestorableTime.toISOString();
        phaseReport.serverlessV2Scaling = cluster.ServerlessV2ScalingConfiguration;
        phaseReport.tags = {
          kept: Object.keys(tagsBefore).every((key) => withoutAwsTags(current.TagList)[key] === tagsBefore[key])
        };
      } else {
        assert(
          current.DbiResourceId !== original.DbiResourceId,
          `${primaryId} is still the instance from before the switch.`
        );
        assert(current.DeletionProtection === true, `Deletion protection is off on the new ${primaryId}.`);
        const tagsAfter = withoutAwsTags(current.TagList);
        const missing = Object.keys(tagsBefore).filter((key) => tagsAfter[key] !== tagsBefore[key]);
        assert(missing.length === 0, `The new ${primaryId} lacks the tags ${missing.join(', ')}.`);
        const previous = await describeInstance(clients, `${primaryId}-old1`);
        assert(
          previous?.DbiResourceId === original.DbiResourceId,
          `${primaryId}-old1 is not the instance from before the switch (${previous?.DbiResourceId}).`
        );
        assert((await listBlueGreen(clients, primaryId)).length === 0, 'The Blue/Green deployment still exists.');
        const entry = record?.databases?.[DATABASE] as
          | { phase?: string; kept?: { deleteAfter?: string; instances?: { instanceId: string }[] } }
          | undefined;
        assert(
          entry?.phase === 'watching' && entry.kept?.instances?.[0]?.instanceId === `${primaryId}-old1`,
          `The resize record does not list ${primaryId}-old1 as kept: ${JSON.stringify(entry)}`
        );
        const window = (await automatedBackupsOf(clients, original.DbiResourceId))[0]?.RestoreWindow;
        assert(
          !!window?.EarliestTime && window.EarliestTime.getTime() < beforeResize,
          `The previous instance of ${primaryId} has no restore window that starts before the resize.`
        );
        phaseReport.after = {
          dbiResourceId: current.DbiResourceId,
          multiAz: current.MultiAZ,
          awsTags: awsTagKeys(current.TagList),
          endpointUnchanged: current.Endpoint?.Address === host,
          keptUntil: entry.kept.deleteAfter,
          previousRestoreWindow: { from: window.EarliestTime.toISOString(), to: window.LatestTime?.toISOString() }
        };
        assert(
          current.MultiAZ === original.MultiAZ,
          `Multi-AZ changed from ${original.MultiAZ} to ${current.MultiAZ}.`
        );
        if (variant.id === 'rds-postgres-replica') {
          const replica = await describeInstance(clients, replicaId);
          assert(
            replica?.DBInstanceStatus === 'available' &&
              replica.DBInstanceClass === phase.replicaTargetClass &&
              replica.ReadReplicaSourceDBInstanceIdentifier === primaryId,
            `The replica ${replicaId} is ${replica?.DBInstanceStatus} on ${replica?.DBInstanceClass}, source ${replica?.ReadReplicaSourceDBInstanceIdentifier}.`
          );
          assert(!!(await describeInstance(clients, `${replicaId}-old1`)), `${replicaId}-old1 does not exist.`);
        }
      }
      const drift = await driftOf(clients, stackName, databaseLogicalIds);
      phaseReport.drift = drift;
      for (const logicalId of databaseLogicalIds) {
        assert(drift[logicalId] === 'IN_SYNC', `${logicalId} drifted after the deploy: ${JSON.stringify(drift)}`);
      }

      // 4. The following deploy changes nothing of the database.
      const timestamps = async () =>
        Object.fromEntries(
          (await readStackResources(clients.cloudFormation, stackName))
            .filter(({ LogicalResourceId }) => databaseLogicalIds.includes(LogicalResourceId ?? ''))
            .map(({ LogicalResourceId, Timestamp }) => [LogicalResourceId!, Timestamp?.toISOString()])
        );
      const updatedBefore = await timestamps();
      const again = await cli(deployArgs);
      const updatedAfter = await timestamps();
      assert(
        JSON.stringify(updatedBefore) === JSON.stringify(updatedAfter),
        `The following deploy updated the database: ${JSON.stringify(updatedBefore)} then ${JSON.stringify(updatedAfter)}.`
      );
      const afterAgain = await describeInstance(clients, primaryId);
      assert(
        afterAgain?.DbiResourceId === current.DbiResourceId && afterAgain?.DBInstanceClass === phase.targetClass,
        'The following deploy changed the database instance.'
      );
      phaseReport.followingDeploy = { seconds: again.seconds, databaseUntouched: true };
      mark(`${phase.label}:verified`);
    }

    if (variant.kind === 'rds') {
      // 5. The kept previous instance: shown, then deleted with its backups kept (or left for the stack delete).
      const status = await cli(['database:resize', ...stackArgs, '--showStatus']);
      report.status = status.result?.data?.result;
      if (variant.finish === 'command') {
        const finish = await cli(['database:resize', DATABASE, ...stackArgs, '--finish', '--autoConfirmOperation']);
        report.finish = finish.result?.data?.result;
        assert(
          !(await describeInstance(clients, `${primaryId}-old1`)),
          `${primaryId}-old1 still exists after --finish.`
        );
        const current = await describeInstance(clients, primaryId);
        assert(
          current?.DBInstanceStatus === 'available' && current.DeletionProtection === true,
          `${primaryId} is not available and protected after --finish.`
        );
        const [retained] = await automatedBackupsOf(clients, original.DbiResourceId);
        assert(
          retained?.Status === 'retained' &&
            !!retained.RestoreWindow?.EarliestTime &&
            !!retained.RestoreWindow.LatestTime,
          `The automated backups of the previous instance were not retained: ${retained?.Status}.`
        );
        report.retainedBackup = {
          status: retained.Status,
          from: retained.RestoreWindow.EarliestTime.toISOString(),
          to: retained.RestoreWindow.LatestTime.toISOString()
        };
        mark('previous-instance-deleted');

        if (variant.restoreCheck && retained.DBInstanceAutomatedBackupsArn) {
          // 6. A restore to a time before the switch, from the backups of the instance that no longer exists.
          const restoreTime = new Date(
            Math.max(
              retained.RestoreWindow.EarliestTime.getTime() + 60_000,
              (switchRequestedAt ?? Date.now()) - 4 * 60_000
            )
          );
          const restoredId = `${primaryId}-pitr`;
          variantState.restoredInstanceId = restoredId;
          await writeState(options, state);
          await clients.rds.send(
            new RestoreDBInstanceToPointInTimeCommand({
              SourceDBInstanceAutomatedBackupsArn: retained.DBInstanceAutomatedBackupsArn,
              TargetDBInstanceIdentifier: restoredId,
              RestoreTime: restoreTime,
              DBInstanceClass: 'db.t4g.micro',
              DBSubnetGroupName: current.DBSubnetGroup?.DBSubnetGroupName,
              VpcSecurityGroupIds: current.VpcSecurityGroups?.map(({ VpcSecurityGroupId }) => VpcSecurityGroupId!),
              PubliclyAccessible: true,
              DeletionProtection: false,
              Tags: [{ Key: OWNER_TAG, Value: options.owner }]
            })
          );
          const restored = await waitUntilAvailable(clients, restoredId);
          assert(restored?.DBInstanceStatus === 'available', `The restored instance is ${restored?.DBInstanceStatus}.`);
          const client = new pg.Client({
            host: restored.Endpoint?.Address,
            port: 5432,
            user: 'db_master_user',
            password,
            database: 'defdb',
            ssl: { rejectUnauthorized: false },
            connectionTimeoutMillis: 15_000
          });
          await client.connect();
          const { rows } = await client.query('SELECT count(*)::int AS n, max(t) AS newest FROM stp_probe');
          await client.end();
          assert(rows[0].n > 0, 'The restored database has no probe rows.');
          assert(
            new Date(rows[0].newest).getTime() <= restoreTime.getTime() + 2000,
            `The restored database has rows newer than the restore time: ${rows[0].newest}.`
          );
          report.restoreToBeforeSwitch = {
            restoreTime: restoreTime.toISOString(),
            switchRequestedAt: switchRequestedAt ? new Date(switchRequestedAt).toISOString() : null,
            rows: rows[0].n,
            newestRow: new Date(rows[0].newest).toISOString()
          };
          mark('restored-to-before-switch');
        }
      }
    }
    if (variant.plainResizeBack) {
      // 7. Without the flag, a deploy that cannot ask resizes the plain way and says how to get the short pause.
      const before = await describeInstance(clients, primaryId);
      const probe = (runningProbe = startProbe({
        engine: variant.probeEngine,
        host,
        password,
        log: join(options.workDirectory, `${variant.id}-plain-probe.log`)
      }));
      await sleep(45_000);
      await writeConfig(variant.initialEngine);
      const plain = await cli(['deploy', ...stackArgs, '--autoConfirmOperation']);
      await sleep(45_000);
      const writes = await probe.stop();
      const resizes = (plain.result?.data?.result as { databaseResizes?: { mode?: string }[] } | undefined)
        ?.databaseResizes;
      assert(
        resizes?.[0]?.mode === 'plain',
        `A deploy without the flag did not resize the plain way: ${JSON.stringify(resizes)}`
      );
      assert(
        plain.lines.some((line) => /database-resize\S{0,12} short-pause/.test(line)),
        'The plain resize did not say how to get the short pause.'
      );
      const after = await describeInstance(clients, primaryId);
      assert(
        after?.DbiResourceId === before?.DbiResourceId && after?.DBInstanceClass !== before?.DBInstanceClass,
        `The plain resize left ${primaryId} on ${after?.DBInstanceClass} (instance ${after?.DbiResourceId}).`
      );
      assert(!(await describeInstance(clients, `${primaryId}-old1`)), 'A plain resize kept a previous instance.');
      report.plainResize = {
        deployResult: resizes,
        writes,
        seconds: plain.seconds,
        instanceClass: after?.DBInstanceClass
      };
      mark('plain-resize-back');
    }
    report.passed = true;
  } finally {
    // A variant that failed in the middle still has its probe writing.
    await runningProbe?.stop().catch(() => {});
    recorderState.running = false;
    await recorder;
    await rm(home, { recursive: true, force: true });
  }
};

// ----- Cleanup ----------------------------------------------------------------------------------------------------

const waitUntilGone = async (isGone: () => Promise<boolean>, what: string, minutes = 25) => {
  for (let attempt = 0; attempt < minutes * 4; attempt += 1) {
    if (await isGone()) return;
    await sleep(15_000);
  }
  throw new Error(`${what} still exists after ${minutes} minutes.`);
};

/**
 * When CloudFormation deleted the stack's database and when the CLI deleted what resizes kept outside CloudFormation
 * (from its log lines). The kept copies must go only after the database.
 */
const describeDeleteOrder = async ({
  clients,
  stackId,
  databaseLogicalId,
  lines
}: {
  clients: Clients;
  stackId: string;
  databaseLogicalId: string;
  lines: string[];
}) => {
  const events: StackEvent[] = [];
  let NextToken: string | undefined;
  do {
    const page = await clients.cloudFormation.send(new DescribeStackEventsCommand({ StackName: stackId, NextToken }));
    events.push(...(page.StackEvents ?? []));
    NextToken = page.NextToken;
  } while (NextToken);
  const firstAt = (match: (event: StackEvent) => boolean) =>
    events
      .filter(match)
      .map(({ Timestamp }) => Timestamp!.getTime())
      .toSorted((a, b) => a - b)[0];
  const deleteRequestedAt = firstAt(
    ({ LogicalResourceId, ResourceStatus, ResourceType }) =>
      ResourceType === 'AWS::CloudFormation::Stack' &&
      ResourceStatus === 'DELETE_IN_PROGRESS' &&
      LogicalResourceId !== databaseLogicalId
  );
  const databaseDeletedAt = firstAt(
    ({ LogicalResourceId, ResourceStatus }) =>
      LogicalResourceId === databaseLogicalId && ResourceStatus === 'DELETE_COMPLETE'
  );
  const removals = lines.flatMap((line) => {
    try {
      const record: unknown = JSON.parse(line);
      if (!isRecord(record) || typeof record.message !== 'string' || typeof record.ts !== 'string') return [];
      return /Deleting the automated backups that were kept|Deleting the previous instance/.test(record.message)
        ? [{ at: Date.parse(record.ts), message: record.message }]
        : [];
    } catch {
      return [];
    }
  });
  const iso = (time: number | undefined) => (time === undefined ? undefined : new Date(time).toISOString());
  return {
    deleteRequestedAt: iso(deleteRequestedAt),
    databaseDeletedAt: iso(databaseDeletedAt),
    keptCopiesRemoved: removals.map(({ at, message }) => ({ at: iso(at), message })),
    removedOnlyAfterDatabaseDeleted:
      databaseDeletedAt !== undefined && removals.every(({ at }) => at > databaseDeletedAt)
  };
};

/** Deletes one variant's stack with the CLI and proves with AWS that nothing of it is left. */
/** AWS refuses to delete a copy that has deletion protection, which a copy of a protected database gets. */
const unprotectCopy = async (clients: Clients, identifier: string) => {
  if (!(await describeInstance(clients, identifier))?.DeletionProtection) return;
  await clients.rds
    .send(new ModifyDBInstanceCommand({ DBInstanceIdentifier: identifier, DeletionProtection: false }))
    .catch((error: unknown) => console.warn(String(error)));
};

export const cleanupVariant = async ({
  variant,
  options,
  clients,
  state,
  variantState
}: {
  variant: Variant;
  options: Options;
  clients: Clients;
  state: State;
  variantState: VariantState;
}) => {
  const { stackName, projectName, projectDirectory } = variantState;
  const verification: Record<string, unknown> = {};
  const log = join(options.workDirectory, `${variant.id}-cli.log`);
  const primaryId = variant.kind === 'aurora' ? `${stackName}-${DATABASE}-0` : `${stackName}-${DATABASE}`;
  const clusterId = `${stackName}-${DATABASE}`;
  const stack = await describeStack(clients.cloudFormation, stackName);

  for (const { DbiResourceId } of await listOwnInstances(clients, stackName)) {
    if (DbiResourceId && !variantState.dbiResourceIds.includes(DbiResourceId))
      variantState.dbiResourceIds.push(DbiResourceId);
  }
  await writeState(options, state);

  if (variantState.restoredInstanceId && (await describeInstance(clients, variantState.restoredInstanceId))) {
    await clients.rds
      .send(
        new DeleteDBInstanceCommand({
          DBInstanceIdentifier: variantState.restoredInstanceId,
          SkipFinalSnapshot: true,
          DeleteAutomatedBackups: true
        })
      )
      .catch((error: unknown) => console.warn(`Could not delete ${variantState.restoredInstanceId}: ${String(error)}`));
  }

  if (stack) {
    assertOwned(stack, options.owner, variantState.stackId);
    // The stack's own database has deletion protection on, and `stacktape delete` refuses while it is. A real user
    // turns it off in the config and deploys; the canary turns it off directly to save that deploy.
    if (variant.kind === 'aurora') {
      if ((await describeCluster(clients, clusterId))?.DeletionProtection) {
        await clients.rds.send(
          new ModifyDBClusterCommand({ DBClusterIdentifier: clusterId, DeletionProtection: false })
        );
      }
    } else if ((await describeInstance(clients, primaryId))?.DeletionProtection) {
      await clients.rds.send(
        new ModifyDBInstanceCommand({ DBInstanceIdentifier: primaryId, DeletionProtection: false })
      );
    }
    await sleep(20_000);
    const home = await mkdtemp(join(tmpdir(), 'stp-dbr-home-'));
    const keptBefore = (await listOwnInstances(clients, stackName)).map(
      ({ DBInstanceIdentifier }) => DBInstanceIdentifier
    );
    verification.instancesBeforeDelete = keptBefore;
    const keptBackupsBefore: string[] = [];
    for (const DbiResourceId of variantState.dbiResourceIds) {
      for (const { Status, DBInstanceIdentifier } of await automatedBackupsOf(clients, DbiResourceId)) {
        if (Status === 'retained') keptBackupsBefore.push(`${DBInstanceIdentifier} (${DbiResourceId})`);
      }
    }
    verification.keptBackupsBeforeDelete = keptBackupsBefore;
    // The tags the delete finds a kept previous instance by when the record is gone.
    verification.keptInstanceTags = (await listOwnInstances(clients, stackName))
      .filter(({ TagList }) =>
        TagList?.some(({ Key, Value }) => Key === 'stp:database-resize' && Value === 'previous-instance')
      )
      .map(({ DBInstanceIdentifier, TagList }) => ({
        instanceId: DBInstanceIdentifier,
        tags: (TagList ?? [])
          .filter(({ Key }) => Key === 'stp:database-resize' || Key === 'stp:globally-unique-stack-hash')
          .map(({ Key, Value }) => `${Key}=${Value}`)
      }));
    if (options.loseRecord.includes(variant.id) && variantState.deploymentBucket) {
      const record = await readResizeRecord(clients, variantState.deploymentBucket).catch(() => undefined);
      if (record && !Object.values(record.databases ?? {}).some(({ phase }) => phase === 'in-progress')) {
        await clients.s3.send(
          new DeleteObjectCommand({ Bucket: variantState.deploymentBucket, Key: DATABASE_RESIZE_RECORD_S3_KEY })
        );
        verification.recordDeletedBeforeDelete = true;
      }
    }
    let deleteLines: string[] | undefined;
    try {
      const deleted = await runCli({
        options,
        args: [
          'delete',
          '--configPath',
          join(projectDirectory, 'stacktape.yml'),
          '--projectName',
          projectName,
          '--stage',
          STAGE,
          '--region',
          options.region,
          '--profile',
          options.profile,
          '--autoConfirmOperation'
        ],
        home,
        log
      });
      verification.deletedBy = 'stacktape delete --autoConfirmOperation';
      deleteLines = deleted.lines;
    } catch (cliError) {
      console.warn(
        `[${variant.id}] stacktape delete failed; deleting the owned stack directly. ${String(cliError).slice(0, 600)}`
      );
      verification.deletedBy = 'CloudFormation DeleteStack after a failed stacktape delete';
      verification.deleteError = String(cliError).slice(0, 600);
      for (const deployment of await listBlueGreen(clients, primaryId)) {
        const deleteTarget = deployment.Status !== 'SWITCHOVER_COMPLETED';
        const ownCopies = (deleteTarget ? (deployment.SwitchoverDetails ?? []) : [])
          .map(({ TargetMember }) => TargetMember?.split(':db:')[1])
          .filter((targetId): targetId is string => Boolean(targetId?.startsWith(`${stackName}-`)));
        for (const targetId of ownCopies) await unprotectCopy(clients, targetId);
        await clients.rds
          .send(
            new DeleteBlueGreenDeploymentCommand({
              BlueGreenDeploymentIdentifier: deployment.BlueGreenDeploymentIdentifier,
              ...(deleteTarget ? { DeleteTarget: true } : {})
            })
          )
          .catch((error: unknown) => console.warn(String(error)));
      }
      // Backups kept of a deleted previous instance keep the stack's option group in use.
      // AWS deletes them in the background; the option group stays in use until they are gone.
      const retained: string[] = [];
      for (const DbiResourceId of variantState.dbiResourceIds) {
        if ((await automatedBackupsOf(clients, DbiResourceId)).some(({ Status }) => Status === 'retained')) {
          await clients.rds
            .send(new DeleteDBInstanceAutomatedBackupCommand({ DbiResourceId }))
            .catch((error: unknown) => {
              if (!isMissing(error, ['DBInstanceAutomatedBackupNotFoundFault'])) throw error;
            });
          retained.push(DbiResourceId);
        }
      }
      await waitUntilGone(
        async () => {
          for (const DbiResourceId of retained) {
            if ((await automatedBackupsOf(clients, DbiResourceId)).length) return false;
          }
          return true;
        },
        'A kept automated backup',
        20
      );
      await sleep(30_000);
      await clients.cloudFormation.send(new DeleteStackCommand({ StackName: stack.StackId }));
    } finally {
      await rm(home, { recursive: true, force: true });
    }
    const waited = await waitUntilStackDeleteComplete(
      { client: clients.cloudFormation, maxWaitTime: 40 * 60, minDelay: 10, maxDelay: 30 },
      { StackName: stack.StackId }
    ).catch((error: unknown) => ({ state: `FAILED: ${String(error).slice(0, 300)}` }));
    verification.stackDelete = waited.state;
    // Read once CloudFormation has finished, so its event for the database is there.
    if (deleteLines) {
      verification.deleteOrder = await describeDeleteOrder({
        clients,
        stackId: stack.StackId!,
        databaseLogicalId:
          variant.kind === 'aurora' ? cfLogicalNames.auroraDbCluster(DATABASE) : cfLogicalNames.dbInstance(DATABASE),
        lines: deleteLines
      });
    }
  }

  // Whatever the stack delete left under this run's names: instances outside the stack, such as a kept previous one.
  for (const instance of await listOwnInstances(clients, stackName)) {
    if (instance.DBInstanceStatus === 'deleting') continue;
    // This run's stack name carries its random run ID, and the run recorded the instance while it existed.
    const owned =
      instance.TagList?.some(({ Key, Value }) => Key === OWNER_TAG && Value === options.owner) ||
      variantState.dbiResourceIds.includes(instance.DbiResourceId ?? '');
    assert(owned, `Refusing to delete ${instance.DBInstanceIdentifier}: nothing shows it belongs to this run.`);
    verification.leftoverInstancesDeletedByCanary = [
      ...((verification.leftoverInstancesDeletedByCanary as string[] | undefined) ?? []),
      instance.DBInstanceIdentifier!
    ];
    if (instance.DeletionProtection) {
      await clients.rds.send(
        new ModifyDBInstanceCommand({ DBInstanceIdentifier: instance.DBInstanceIdentifier, DeletionProtection: false })
      );
    }
    await clients.rds
      .send(
        new DeleteDBInstanceCommand({
          DBInstanceIdentifier: instance.DBInstanceIdentifier,
          ...(instance.DBClusterIdentifier ? {} : { SkipFinalSnapshot: true, DeleteAutomatedBackups: true })
        })
      )
      .catch((error: unknown) => console.warn(`Could not delete ${instance.DBInstanceIdentifier}: ${String(error)}`));
  }
  await waitUntilGone(
    async () => (await listOwnInstances(clients, stackName)).length === 0,
    `An instance of ${stackName}`
  );
  verification.instances = 'absent';
  assert(!(await describeStack(clients.cloudFormation, stackName)), `${stackName} still exists.`);
  verification.stack = 'absent';
  if (variant.kind === 'aurora') {
    assert(!(await describeCluster(clients, clusterId)), `The cluster ${clusterId} still exists.`);
    const { DBClusterSnapshots } = await clients.rds.send(
      new DescribeDBClusterSnapshotsCommand({ DBClusterIdentifier: clusterId })
    );
    assert(!DBClusterSnapshots?.length, `Cluster snapshots of ${clusterId} still exist.`);
    verification.cluster = 'absent, no snapshots';
  }
  for (const deployment of await listBlueGreen(clients, primaryId)) {
    await clients.rds.send(
      new DeleteBlueGreenDeploymentCommand({ BlueGreenDeploymentIdentifier: deployment.BlueGreenDeploymentIdentifier })
    );
  }
  await waitUntilGone(
    async () => (await listBlueGreen(clients, primaryId)).length === 0,
    'A Blue/Green deployment',
    10
  );
  verification.blueGreenDeployments = 'absent';

  // Automated backups that were kept on purpose when the previous instance was deleted.
  let retainedDeleted = 0;
  for (const DbiResourceId of variantState.dbiResourceIds) {
    for (const backup of await automatedBackupsOf(clients, DbiResourceId)) {
      assert(
        backup.DBInstanceIdentifier?.startsWith(`${stackName}-`),
        `Backup ${backup.DBInstanceArn} is not this run's.`
      );
      // The stack delete asked AWS to delete it already.
      if (backup.Status === 'deleting') continue;
      // Backups of an instance that was deleted a moment ago can be gone between the two calls.
      await clients.rds.send(new DeleteDBInstanceAutomatedBackupCommand({ DbiResourceId })).catch((error: unknown) => {
        if (!isMissing(error, ['DBInstanceAutomatedBackupNotFound'])) throw error;
      });
      retainedDeleted += 1;
    }
  }
  await waitUntilGone(
    async () => {
      for (const DbiResourceId of variantState.dbiResourceIds) {
        if ((await automatedBackupsOf(clients, DbiResourceId)).length) return false;
      }
      return true;
    },
    'A retained automated backup',
    10
  );
  verification.retainedAutomatedBackups = `${retainedDeleted} deleted, none left`;
  await waitUntilGone(
    async () => {
      const { DBSnapshots } = await clients.rds.send(new DescribeDBSnapshotsCommand({}));
      return !DBSnapshots?.some(({ DBInstanceIdentifier }) => DBInstanceIdentifier?.startsWith(`${stackName}-`));
    },
    'A database snapshot',
    15
  );
  verification.snapshots = 'absent';

  // The CLI creates the deployment bucket and image repository outside CloudFormation and removes them with the stack.
  const bucketLeft = await clients.s3.send(new HeadBucketCommand({ Bucket: variantState.deploymentBucket })).then(
    () => true,
    (error: unknown) => {
      if (isMissing(error, ['NotFound', 'NoSuchBucket'])) return false;
      throw error;
    }
  );
  if (bucketLeft) {
    const { TagSet } = await clients.s3.send(new GetBucketTaggingCommand({ Bucket: variantState.deploymentBucket }));
    assert(
      TagSet?.some(({ Key, Value }) => Key === OWNER_TAG && Value === options.owner),
      'The deployment bucket lacks the owner tag.'
    );
    await emptyBucket(clients.s3, variantState.deploymentBucket);
    await clients.s3.send(new DeleteBucketCommand({ Bucket: variantState.deploymentBucket }));
    verification.deploymentBucket = 'deleted by the canary';
  } else verification.deploymentBucket = 'absent';
  const repositoryLeft = await clients.ecr
    .send(new DescribeRepositoriesCommand({ repositoryNames: [variantState.repositoryName] }))
    .then(
      () => true,
      (error: unknown) => {
        if (isMissing(error, ['RepositoryNotFoundException'])) return false;
        throw error;
      }
    );
  if (repositoryLeft) {
    await clients.ecr.send(new DeleteRepositoryCommand({ repositoryName: variantState.repositoryName, force: true }));
    verification.repository = 'deleted by the canary';
  } else verification.repository = 'absent';

  variantState.cleanupVerifiedAt = new Date().toISOString();
  await writeState(options, state);
  await rm(projectDirectory, { recursive: true, force: true });
  return verification;
};

const cleanupCommand = (options: Options) =>
  [
    `${PREFIX}DEPLOY=1`,
    `${PREFIX}EXPECTED_ACCOUNT_ID=${options.expectedAccountId}`,
    `${PREFIX}PROFILE=${options.profile}`,
    `${PREFIX}REGION=${options.region}`,
    `${PREFIX}OWNER=${options.owner}`,
    `${PREFIX}RUN=${options.run}`,
    `${PREFIX}STATE_FILE=${options.stateFile}`,
    `${PREFIX}ONLY=${options.only.join(',')}`,
    'pnpm --filter @stacktape/cli run test:real-aws-database-resize-canary -- --cleanup-only'
  ].join(' ');

export const runDatabaseResizeCanary = async ({ cleanupOnly = false }: { cleanupOnly?: boolean } = {}) => {
  const options = resolveOptions();
  const clients = createClients(options);
  const variants = VARIANTS.filter(({ id }) => options.only.includes(id));
  const report: Record<string, unknown> = {
    kind: 'stacktape-database-resize-canary',
    startedAt: new Date().toISOString(),
    region: options.region,
    owner: options.owner,
    run: options.run,
    variants: {}
  };
  const variantReports = report.variants as Record<string, Record<string, unknown>>;
  const writeReport = () =>
    options.reportFile ? writeFile(options.reportFile, `${JSON.stringify(report, null, 2)}\n`) : Promise.resolve();
  const onSignal = (signal: NodeJS.Signals) => {
    for (const child of activeChildren) stopChild(child, signal);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  const identity = await clients.sts.send(new GetCallerIdentityCommand({}));
  assert(
    identity.Account === options.expectedAccountId,
    `AWS credentials resolved to account ${identity.Account}, not the expected ${options.expectedAccountId}.`
  );
  await mkdir(options.workDirectory, { recursive: true });

  let state: State;
  if (cleanupOnly) {
    state = JSON.parse(await readFile(options.stateFile, 'utf8')) as State;
    assert(
      state.accountId === options.expectedAccountId && state.owner === options.owner && state.run === options.run,
      'The state file belongs to another run.'
    );
  } else {
    state = {
      accountId: options.expectedAccountId,
      region: options.region,
      owner: options.owner,
      run: options.run,
      variants: {}
    };
    const ip = await myPublicIp();
    for (const variant of variants) {
      const projectName = `stp-dbr-${options.run}-${variant.short}`;
      const stackName = `${projectName}-${STAGE}`;
      assert(
        !(await describeStack(clients.cloudFormation, stackName)),
        `Refusing to mutate existing stack ${stackName}.`
      );
      assert(
        (await listOwnInstances(clients, stackName)).length === 0,
        `Database instances named ${stackName}-* already exist.`
      );
      const hash = getGloballyUniqueStackHash({
        region: options.region,
        stackName,
        accountId: options.expectedAccountId
      });
      const projectDirectory = await mkdtemp(join(tmpdir(), `stp-dbr-${variant.short}-`));
      state.variants[variant.id] = {
        projectName,
        stackName,
        projectDirectory,
        deploymentBucket: awsResourceNames.deploymentBucket(hash),
        repositoryName: awsResourceNames.deploymentEcrRepo(hash),
        password: randomBytes(18).toString('hex'),
        dbiResourceIds: []
      };
    }
    // Written before anything is created: it names every stack this run may create.
    await writeState(options, state);
    console.info(`State: ${options.stateFile}\nLogs: ${options.workDirectory}\nCleanup: ${cleanupCommand(options)}`);

    // One build for every command of every variant. A run started next to a running one reuses that run's build
    // (`REUSE_BUILD=1`), so the running one never starts a command while its bundle is being rewritten.
    if (process.env[`${PREFIX}REUSE_BUILD`] !== '1') {
      const build = Bun.spawn({
        cmd: ['pnpm', '--filter', '@stacktape/cli', 'run', 'build:dev-artifacts'],
        cwd: CLI_DIRECTORY,
        stdout: 'pipe',
        stderr: 'pipe'
      });
      const [buildError, buildExit] = await Promise.all([new Response(build.stderr).text(), build.exited]);
      assert(buildExit === 0, `Building the helper Lambdas failed: ${buildError.slice(-1000)}`);
      // The dev runner builds the CLI bundle on its first command; every later command reuses it.
      const bundle = Bun.spawn({
        cmd: ['bun', 'run', 'scripts/dev.ts', 'version'],
        cwd: CLI_DIRECTORY,
        env: { ...process.env, STP_DISABLE_TELEMETRY: '1' },
        stdout: 'pipe',
        stderr: 'pipe'
      });
      const [bundleError, bundleExit] = await Promise.all([new Response(bundle.stderr).text(), bundle.exited]);
      assert(bundleExit === 0, `Building the CLI failed: ${bundleError.slice(-1000)}`);
    }
    builtOnce = true;

    await Promise.all(
      variants.map(async (variant) => {
        const variantReport: Record<string, unknown> = {};
        variantReports[variant.id] = variantReport;
        try {
          await runVariant({
            variant,
            options,
            clients,
            state,
            variantState: state.variants[variant.id]!,
            ip,
            report: variantReport
          });
        } catch (error) {
          variantReport.passed = false;
          variantReport.error = error instanceof Error ? error.message : String(error);
          console.error(`[${variant.id}] FAILED: ${variantReport.error}`);
        }
        await writeReport();
      })
    );
  }

  // Cleanup after success and failure, for every variant whose state was written.
  const cleanupErrors: string[] = [];
  await Promise.all(
    variants.map(async (variant) => {
      const variantState = state.variants[variant.id];
      if (!variantState) return;
      variantReports[variant.id] ??= {};
      try {
        variantReports[variant.id].cleanup = await cleanupVariant({ variant, options, clients, state, variantState });
        console.info(`[${variant.id}] cleanup verified`);
      } catch (error) {
        cleanupErrors.push(`${variant.id}: ${error instanceof Error ? error.message : String(error)}`);
        variantReports[variant.id].cleanupError = cleanupErrors.at(-1);
      }
    })
  );
  report.finishedAt = new Date().toISOString();
  await writeReport();
  process.off('SIGINT', onSignal);
  process.off('SIGTERM', onSignal);

  if (cleanupErrors.length) {
    console.error(
      `Cleanup did not finish:\n${cleanupErrors.join('\n')}\nRun it again with:\n${cleanupCommand(options)}`
    );
  }
  const failed = variants.filter(({ id }) => !cleanupOnly && variantReports[id]?.passed !== true).map(({ id }) => id);
  if (failed.length || cleanupErrors.length) {
    throw new Error(
      [
        failed.length ? `Failed variants: ${failed.join(', ')}.` : '',
        cleanupErrors.length ? 'Cleanup is incomplete.' : ''
      ]
        .filter(Boolean)
        .join(' ')
    );
  }
  console.info(JSON.stringify(report, null, 2));
};

if (import.meta.main) {
  runDatabaseResizeCanary({ cleanupOnly: process.argv.includes('--cleanup-only') }).catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
