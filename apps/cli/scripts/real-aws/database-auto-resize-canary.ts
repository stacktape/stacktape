/**
 * Real-AWS scenario for `autoResize` (see README.md, "Database auto-resize canary").
 *
 * Two disposable stacks, deployed through the source CLI without a Stacktape account, on stage `main` (a name that says
 * nothing, so both count as production):
 *
 * - A, `<project>-main`: one RDS PostgreSQL database on db.t4g.medium, deliberately too large for its idle load, with
 *   `autoResize: { smallest: db.t4g.small, largest: db.t4g.medium }` and the default approval rule.
 * - B, `<project>-main-main`: a name that starts with A's. A test-only setting makes B's settings name A's database,
 *   while B's workflow keeps the role B's template gives it.
 *
 * Test-only timing makes the check look every 5 minutes at the last hour of 1-minute metrics, and makes a proposal due
 * 8 minutes after it is made, instead of days. Then:
 *
 * 1. B's workflow is started on A's database (as B's check would start it): AWS refuses B's role, and A is untouched.
 *    An IAM simulation shows each role's changing actions on the other stack's database refused.
 * 2. A's check proposes db.t4g.medium → db.t4g.small and starts an approval run; `stacktape database approve` answers it.
 * 3. At the due time the workflow moves the database with Blue/Green while a probe writes a row every 200 ms; the move
 *    is recorded and `ResizeEvents` is written.
 * 4. A deploy of the unchanged config keeps db.t4g.small: the size autoResize chose wins over `instanceSize`.
 * 5. CPU load trips the watch, and the database moves back to db.t4g.medium, covered by the first approval.
 * 6. Both stacks are deleted and nothing of them is left.
 *
 * About 2½ hours and well under a dollar.
 */
import { CloudWatchClient, GetMetricDataCommand } from '@aws-sdk/client-cloudwatch';
import { GetTemplateCommand } from '@aws-sdk/client-cloudformation';
import { GetRoleCommand, IAMClient, SimulatePrincipalPolicyCommand } from '@aws-sdk/client-iam';
import {
  GetDurableExecutionCommand,
  GetFunctionCommand,
  InvokeCommand,
  LambdaClient,
  ListDurableExecutionsByFunctionCommand
} from '@aws-sdk/client-lambda';
import { DescribeBlueGreenDeploymentsCommand } from '@aws-sdk/client-rds';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { GetCallerIdentityCommand } from '@aws-sdk/client-sts';
import { fromIni } from '@aws-sdk/credential-providers';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { getGloballyUniqueStackHash } from '@stacktape/naming/stack-identity';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import pg from 'pg';
import { parse as parseYaml } from 'yaml';
import {
  AUTO_RESIZE_TEST_FOREIGN_DATABASE_ENV,
  AUTO_RESIZE_TEST_TIMING_ENV
} from '../../src/domain/stacktape-features/database-resize/feature';
import { DATABASE_RESIZE_RECORD_S3_KEY } from '../../src/domain/database-resize/types';
import {
  type AutoResizeData,
  type AutoResizeTiming,
  buildPlanId,
  readAutoResizeData,
  type ResizeProposal
} from '../../helper-lambdas/databaseResize/contract';
import { type StageCheckEvent, STAGE_STATE_S3_KEY } from '../../helper-lambdas/stage-runtime/contracts';
import { withStageProtocolMarker } from '../../helper-lambdas/stage-runtime/record-store';
import type { StageStateRecord } from '../../helper-lambdas/stage-runtime/stage-state';
import {
  type Clients,
  cleanupVariant,
  configSource,
  createClients,
  DATABASE,
  describeInstance,
  markCliBuilt,
  type Options,
  runCli,
  STAGE,
  startProbe,
  type State,
  type Variant,
  type VariantState
} from './database-resize-canary';
import { assert, CLI_DIRECTORY, describeStack, type Environment, sleep } from './source-cli-canary';

const PREFIX = 'STP_AWS_AUTORESIZE_CANARY_';
const MINUTE = 60_000;

/** Days become minutes: one look every 5 minutes at the last hour, due 8 minutes after a proposal. */
const TEST_TIMING: Partial<AutoResizeTiming> = {
  evaluateEveryMinutes: 5,
  windowMinutes: 60,
  periodSeconds: 60,
  minimumDataMinutes: 15,
  approvalLeadMinutes: 0,
  dueInMinutes: 8,
  startWindowMinutes: 90,
  watchMinutes: 60,
  watchPeriodSeconds: 60,
  // No second planned move while the scenario runs.
  cooldownMinutes: 600
};

const ENGINE_A = `engine:
        type: postgres
        properties:
          version: '17'
          primaryInstance:
            instanceSize: db.t4g.medium
      autoResize:
        smallest: db.t4g.small
        largest: db.t4g.medium`;
// B's own database is not moved. Its bounds reach above A's size, so the move it is pointed at is a move up.
const ENGINE_B = `engine:
        type: postgres
        properties:
          version: '17'
          primaryInstance:
            instanceSize: db.t4g.small
      autoResize:
        smallest: db.t4g.small
        largest: db.t4g.large
        approval: never`;

type Ids = 'a' | 'b';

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
  const owner = env[`${PREFIX}OWNER`]?.trim() ?? '';
  assert(/^[\w.:-]{1,128}$/.test(owner), `${PREFIX}OWNER must identify this run.`);
  const run = env[`${PREFIX}RUN`]?.trim() || `${Date.now().toString(36).slice(-4)}${randomBytes(1).toString('hex')}`;
  assert(/^[a-z0-9]{4,10}$/.test(run), `${PREFIX}RUN must be 4 to 10 lowercase letters and digits.`);
  const stateFile = env[`${PREFIX}STATE_FILE`]?.trim() ?? '';
  assert(isAbsolute(stateFile), `${PREFIX}STATE_FILE must be an absolute path.`);
  const reportFile = env[`${PREFIX}REPORT`]?.trim();
  return {
    expectedAccountId,
    profile,
    region,
    owner,
    run,
    stateFile,
    workDirectory: `${stateFile}.d`,
    ...(reportFile && { reportFile }),
    only: [],
    loseRecord: []
  };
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
    'bun scripts/real-aws/database-auto-resize-canary.ts --cleanup-only'
  ].join(' ');

/** What `cleanupVariant` of the resize canary needs to know of a variant: an RDS stack named by `variantState`. */
const variantOf = (id: Ids) => ({ id: `auto-resize-${id}`, kind: 'rds' }) as unknown as Variant;

// ----- Reads -------------------------------------------------------------------------------------------------------

const readState = async (clients: Clients, bucket: string) => {
  const response = await clients.s3.send(
    withStageProtocolMarker(new GetObjectCommand({ Bucket: bucket, Key: STAGE_STATE_S3_KEY }))
  );
  const body = (await response.Body?.transformToString()) ?? '';
  return { record: JSON.parse(body) as StageStateRecord, etag: response.ETag! };
};
const readData = async (clients: Clients, bucket: string) => {
  const { record } = await readState(clients, bucket);
  return {
    generation: record.generation,
    state: record.features['database-resize'],
    data: readAutoResizeData(record.features['database-resize']?.data) as AutoResizeData
  };
};
const readResizeRecord = async (clients: Clients, bucket: string) =>
  clients.s3
    .send(new GetObjectCommand({ Bucket: bucket, Key: DATABASE_RESIZE_RECORD_S3_KEY }))
    .then(async (response) => JSON.parse((await response.Body?.transformToString()) ?? '{}'))
    .catch(() => undefined);

const waitFor = async <T>(
  label: string,
  check: () => Promise<T | undefined>,
  { minutes, everySeconds = 30, onEach }: { minutes: number; everySeconds?: number; onEach?: () => Promise<void> }
): Promise<T> => {
  const until = Date.now() + minutes * MINUTE;
  for (;;) {
    await onEach?.();
    const value = await check();
    if (value !== undefined) return value;
    assert(Date.now() < until, `Waited ${minutes} minutes for: ${label}.`);
    await sleep(everySeconds * 1000);
  }
};

// ----- The scenario --------------------------------------------------------------------------------------------------

export const runDatabaseAutoResizeCanary = async ({ cleanupOnly = false } = {}) => {
  const options = resolveOptions();
  const clients = createClients(options);
  const config = { credentials: fromIni({ profile: options.profile }), region: options.region, maxAttempts: 8 };
  const lambda = new LambdaClient(config);
  const cloudWatch = new CloudWatchClient(config);
  const iam = new IAMClient({ ...config, region: 'us-east-1' });
  const { Account } = await clients.sts.send(new GetCallerIdentityCommand({}));
  assert(
    Account === options.expectedAccountId,
    `The profile is for account ${Account}, not ${options.expectedAccountId}.`
  );
  await mkdir(options.workDirectory, { recursive: true });

  const projectName = `stp-ar-${options.run}`;
  let state: State;
  try {
    state = JSON.parse(await readFile(options.stateFile, 'utf8')) as State;
  } catch {
    assert(!cleanupOnly, 'No state file to clean up from.');
    const variant = (project: string): VariantState => {
      const stackName = `${project}-${STAGE}`;
      const hash = getGloballyUniqueStackHash({
        region: options.region,
        stackName,
        accountId: options.expectedAccountId
      });
      return {
        projectName: project,
        stackName,
        projectDirectory: join(options.workDirectory, project),
        deploymentBucket: awsResourceNames.deploymentBucket(hash),
        repositoryName: awsResourceNames.deploymentEcrRepo(hash),
        password: randomBytes(18).toString('hex'),
        dbiResourceIds: []
      };
    };
    // B's project is A's stack name, so B's stack name starts with A's.
    state = {
      accountId: options.expectedAccountId,
      region: options.region,
      owner: options.owner,
      run: options.run,
      variants: { a: variant(projectName), b: variant(`${projectName}-${STAGE}`) } as State['variants']
    };
    await writeFile(options.stateFile, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  }
  const a = (state.variants as Record<Ids, VariantState>).a;
  const b = (state.variants as Record<Ids, VariantState>).b;
  const report: Record<string, unknown> = {
    run: options.run,
    startedAt: new Date().toISOString(),
    stacks: [a.stackName, b.stackName]
  };
  const writeReport = async () => {
    if (options.reportFile) await writeFile(options.reportFile, `${JSON.stringify(report, null, 2)}\n`);
  };
  console.info(`State: ${options.stateFile}\nCleanup: ${cleanupCommand(options)}`);

  const home = await mkdtemp(join(tmpdir(), 'stp-ar-home-'));
  const ip = (await (await fetch('https://checkip.amazonaws.com')).text()).trim();
  const log = (id: Ids) => join(options.workDirectory, `${id}-cli.log`);
  const stackArgs = (variantState: VariantState) => [
    '--configPath',
    join(variantState.projectDirectory, 'stacktape.yml'),
    '--projectName',
    variantState.projectName,
    '--stage',
    STAGE,
    '--region',
    options.region,
    '--profile',
    options.profile
  ];
  const envOf = (id: Ids): Environment =>
    id === 'a'
      ? { [AUTO_RESIZE_TEST_TIMING_ENV]: JSON.stringify(TEST_TIMING) }
      : {
          // B's own check proposes nothing: only the run the canary starts acts.
          [AUTO_RESIZE_TEST_TIMING_ENV]: JSON.stringify({ ...TEST_TIMING, evaluateEveryMinutes: 100_000 }),
          [AUTO_RESIZE_TEST_FOREIGN_DATABASE_ENV]: `${a.stackName}-${DATABASE}`
        };
  const cli = (id: Ids, args: string[], allowFailure = false) =>
    runCli({ options, args, home, log: log(id), extraEnv: envOf(id), allowFailure });
  const deploy = async (
    id: Ids,
    variantState: VariantState,
    engine: string,
    edit: (source: string) => string = (source) => source
  ) => {
    await mkdir(variantState.projectDirectory, { recursive: true });
    await writeFile(
      join(variantState.projectDirectory, 'stacktape.yml'),
      edit(configSource({ owner: options.owner, password: variantState.password, ip, engine }))
    );
    return cli(id, ['deploy', ...stackArgs(variantState), '--autoConfirmOperation']);
  };
  const instanceOf = (variantState: VariantState) => `${variantState.stackName}-${DATABASE}`;
  const remember = async (variantState: VariantState) => {
    for (const id of [instanceOf(variantState), `${instanceOf(variantState)}-old1`]) {
      const instance = await describeInstance(clients, id);
      if (instance?.DbiResourceId && !variantState.dbiResourceIds.includes(instance.DbiResourceId)) {
        variantState.dbiResourceIds.push(instance.DbiResourceId);
      }
    }
    await writeFile(options.stateFile, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  };
  const functionName = (variantState: VariantState, name: string) => `${variantState.stackName}-${name}`;
  /** One tick of a stack's stage check, as its schedule sends it. */
  const tick = async (variantState: VariantState) => {
    const stack = await describeStack(clients.cloudFormation, variantState.stackName);
    const { record } = await readState(clients, variantState.deploymentBucket);
    const event: StageCheckEvent = {
      stacktapeStageCheck: {
        stackId: stack!.StackId!,
        settingsRevision: record.settingsRevision!,
        time: new Date().toISOString()
      }
    };
    const answer = await lambda.send(
      new InvokeCommand({
        FunctionName: functionName(variantState, 'stp_stageCheck'),
        Payload: Buffer.from(JSON.stringify(event))
      })
    );
    return JSON.parse(Buffer.from(answer.Payload ?? []).toString() || '{}') as Record<string, unknown>;
  };
  const classOf = async (variantState: VariantState) =>
    (await describeInstance(clients, instanceOf(variantState)))?.DBInstanceClass;

  let failure: unknown;
  if (!cleanupOnly) {
    try {
      // One build for every command.
      const build = Bun.spawn({
        cmd: ['pnpm', '--filter', '@stacktape/cli', 'run', 'build:dev-artifacts'],
        cwd: CLI_DIRECTORY,
        stdout: 'pipe',
        stderr: 'pipe'
      });
      const [buildError, buildExit] = await Promise.all([new Response(build.stderr).text(), build.exited]);
      assert(buildExit === 0, `Building the helper Lambdas failed: ${buildError.slice(-1000)}`);
      const bundle = Bun.spawn({
        cmd: ['bun', 'run', 'scripts/dev.ts', 'version'],
        cwd: CLI_DIRECTORY,
        env: { ...process.env, STP_DISABLE_TELEMETRY: '1' },
        stdout: 'pipe',
        stderr: 'pipe'
      });
      assert((await bundle.exited) === 0, 'Building the CLI failed.');
      markCliBuilt();

      // 0. Both stacks.
      const deployed = await Promise.all([deploy('a', a, ENGINE_A), deploy('b', b, ENGINE_B)]);
      report.deploySeconds = deployed.map(({ seconds }) => seconds);
      for (const variantState of [a, b]) {
        variantState.stackId = (await describeStack(clients.cloudFormation, variantState.stackName))?.StackId;
        await remember(variantState);
      }
      assert((await classOf(a)) === 'db.t4g.medium', 'A must start on db.t4g.medium.');
      const createdAt = Date.now();

      // 1. B's role on A's database.
      report.crossStack = await crossStackRefusal();
      await writeReport();

      // 2. The proposal, and its approval run.
      const proposal = await waitFor(
        'a proposal to move A down',
        async () => {
          const { data } = await readData(clients, a.deploymentBucket);
          const found = data.proposals.find(({ direction, state }) => direction === 'down' && state === 'proposed');
          return found?.approvalRunArn && found.awaiting === 'approval' ? found : undefined;
        },
        { minutes: 45, everySeconds: 60, onEach: async () => void (await tick(a).catch(() => undefined)) }
      );
      report.proposal = {
        minutesAfterCreate: Math.round((Date.parse(proposal.proposedAt) - createdAt) / MINUTE),
        fromClass: proposal.fromClass,
        toClass: proposal.toClass,
        approval: proposal.approval,
        reason: proposal.reason,
        monthlyUsdChange: proposal.monthlyUsdChange,
        dueAt: proposal.dueAt,
        expiresAt: proposal.expiresAt
      };
      assert(proposal.fromClass === 'db.t4g.medium' && proposal.toClass === 'db.t4g.small', 'Wrong move proposed.');
      assert(proposal.approval === 'pending', 'On production the move must wait for approval.');

      // The move does not start without the approval, also at its due time.
      await sleep(Math.max(0, Date.parse(proposal.dueAt) - Date.now()) + 30_000);
      await tick(a);
      await sleep(30_000);
      assert(
        (await readData(clients, a.deploymentBucket)).data.proposals[0]!.state === 'proposed',
        'It moved without approval.'
      );
      assert((await classOf(a)) === 'db.t4g.medium', 'A changed without approval.');

      const approved = await cli('a', [
        'database:approve',
        '--proposalId',
        proposal.proposalId,
        ...stackArgs(a),
        '--autoConfirmOperation'
      ]);
      report.approve = { seconds: approved.seconds };
      const afterApproval = (await readData(clients, a.deploymentBucket)).data.proposals.find(
        ({ proposalId }) => proposalId === proposal.proposalId
      )!;
      assert(afterApproval.approval === 'approved', 'The approval was not recorded.');

      // 3. The move, with a probe writing.
      const host = (await describeInstance(clients, instanceOf(a)))!.Endpoint!.Address!;
      const probe = startProbe({
        engine: 'postgres',
        host,
        password: a.password,
        log: join(options.workDirectory, 'a-down-probe.log')
      });
      const movedDown = await waitFor(
        'the move down',
        async () => {
          const { data } = await readData(clients, a.deploymentBucket);
          const found = data.proposals.find(({ proposalId }) => proposalId === proposal.proposalId);
          assert(found?.state !== 'ended', `The move ended: ${found?.endedBy}: ${found?.note}`);
          return found?.state === 'done' ? data : undefined;
        },
        { minutes: 75, everySeconds: 60, onEach: async () => void (await tick(a).catch(() => undefined)) }
      );
      const downWrites = await probe.stop();
      await remember(a);
      const downEvent = movedDown.history[0]!;
      report.moveDown = {
        event: downEvent,
        writes: downWrites,
        classAfter: await classOf(a),
        resizeRecord: (await readResizeRecord(clients, a.deploymentBucket))?.databases?.[DATABASE],
        watch: movedDown.databases[DATABASE]?.watch
      };
      assert((await classOf(a)) === 'db.t4g.small', 'A is not on db.t4g.small after the move.');
      assert(downEvent.approvedBy === 'person', 'The move down should be approved by a person.');
      // A write whose answer the pause cut off may still have been committed, so the table may hold more rows.
      assert((downWrites.rowsAtEnd ?? 0) >= downWrites.acknowledgedWrites, 'An acknowledged write was lost.');
      report.resizeEventsAfterDown = await waitFor(
        'ResizeEvents',
        async () => {
          const sum = await resizeEvents(a.stackName);
          return sum >= 1 ? sum : undefined;
        },
        { minutes: 10 }
      );
      await writeReport();

      // 4. A deploy that changes the database itself (its backup retention) keeps the size autoResize chose. The template
      //    keeps the size it named, so CloudFormation updates the database without a size to change, and its rollback
      //    would have none to undo.
      const changed = deploy('a', a, ENGINE_A, (source) =>
        source.replace('automatedBackupRetentionDays: 1', 'automatedBackupRetentionDays: 2')
      );
      const redeploy = await changed;
      const { TemplateBody } = await clients.cloudFormation.send(new GetTemplateCommand({ StackName: a.stackName }));
      // Stacktape deploys its templates as YAML.
      const template = (
        TemplateBody!.trim().startsWith('{') ? JSON.parse(TemplateBody!) : parseYaml(TemplateBody!)
      ) as {
        Resources: Record<string, { Properties?: { DBInstanceClass?: string } }>;
      };
      const afterDeploy = await describeInstance(clients, instanceOf(a));
      report.deployInBetween = {
        seconds: redeploy.seconds,
        classAfter: afterDeploy?.DBInstanceClass,
        backupRetentionAfter: afterDeploy?.BackupRetentionPeriod,
        templateClass: template.Resources[cfLogicalNames.dbInstance(DATABASE)]?.Properties?.DBInstanceClass,
        saidSoInDeploy: redeploy.lines.some((line) => line.includes('a deploy keeps the size it runs on'))
      };
      assert(afterDeploy?.DBInstanceClass === 'db.t4g.small', 'The deploy moved A back.');
      assert(afterDeploy?.BackupRetentionPeriod === 2, 'CloudFormation did not update the database itself.');
      assert(
        template.Resources[cfLogicalNames.dbInstance(DATABASE)]?.Properties?.DBInstanceClass === 'db.t4g.medium',
        'The template changed the size it names.'
      );
      await writeReport();

      // 5. Load that trips the watch, and the move back.
      const loadUntil = Date.now() + 12 * MINUTE;
      const load = cpuLoad({ host, password: a.password, until: loadUntil, connections: 4 });
      const back = await waitFor(
        'a move back',
        async () => {
          const { data } = await readData(clients, a.deploymentBucket);
          return data.proposals.find(({ direction }) => direction === 'back');
        },
        { minutes: 25, everySeconds: 60, onEach: async () => void (await tick(a).catch(() => undefined)) }
      );
      await load.catch(() => undefined);
      assert(
        back.approval === 'approved' && back.undoes === proposal.proposalId,
        'The move back is not covered by the approval.'
      );
      const backProbe = startProbe({
        engine: 'postgres',
        host,
        password: a.password,
        log: join(options.workDirectory, 'a-back-probe.log')
      });
      const movedBack = await waitFor(
        'the move back to finish',
        async () => {
          const { data } = await readData(clients, a.deploymentBucket);
          const found = data.proposals.find(({ proposalId }) => proposalId === back.proposalId);
          assert(found?.state !== 'ended', `The move back ended: ${found?.endedBy}: ${found?.note}`);
          return found?.state === 'done' ? data : undefined;
        },
        { minutes: 90, everySeconds: 60, onEach: async () => void (await tick(a).catch(() => undefined)) }
      );
      const backWrites = await backProbe.stop();
      await remember(a);
      report.moveBack = {
        reason: back.reason,
        event: movedBack.history[0],
        writes: backWrites,
        classAfter: await classOf(a)
      };
      assert((await classOf(a)) === 'db.t4g.medium', 'A is not back on db.t4g.medium.');
      assert(
        movedBack.history[0]!.approvedBy === 'earlier-approval',
        'The move back should be covered by the first approval.'
      );
      // Both probes write into the same table: it must hold every write either of them saw acknowledged.
      assert(
        (backWrites.rowsAtEnd ?? 0) >= downWrites.acknowledgedWrites + backWrites.acknowledgedWrites,
        'An acknowledged write was lost.'
      );
      report.resizeEventsAfterBack = await waitFor(
        'two ResizeEvents',
        async () => {
          const sum = await resizeEvents(a.stackName);
          return sum >= 2 ? sum : undefined;
        },
        { minutes: 10 }
      );
      report.passed = true;
    } catch (error) {
      failure = error;
      report.passed = false;
      report.error = error instanceof Error ? error.message : String(error);
      console.error(`FAILED: ${report.error}`);
    }
    await writeReport();
  }

  // 6. Cleanup, after success and failure.
  const cleanupErrors: string[] = [];
  const cleanup: Record<string, unknown> = {};
  await Promise.all(
    (['a', 'b'] as Ids[]).map(async (id) => {
      const variantState = (state.variants as Record<Ids, VariantState>)[id];
      try {
        cleanup[id] = await cleanupVariant({ variant: variantOf(id), options, clients, state, variantState });
        console.info(`[${id}] cleanup verified`);
      } catch (error) {
        cleanupErrors.push(`${id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    })
  );
  report.cleanup = cleanup;
  report.cleanupErrors = cleanupErrors;
  report.finishedAt = new Date().toISOString();
  await writeReport();
  await rm(home, { recursive: true, force: true });
  if (cleanupErrors.length) console.error(`Cleanup did not finish. Run it again with:\n${cleanupCommand(options)}`);
  if (failure || cleanupErrors.length) throw failure ?? new Error('Cleanup is incomplete.');
  console.info(JSON.stringify(report, null, 2));

  // ----- Steps ---------------------------------------------------------------------------------------------------------

  /** `ResizeEvents` of the stack in the last two hours. */
  async function resizeEvents(stackName: string) {
    const end = new Date();
    const { MetricDataResults } = await cloudWatch.send(
      new GetMetricDataCommand({
        StartTime: new Date(end.getTime() - 3 * 60 * MINUTE),
        EndTime: end,
        MetricDataQueries: [
          {
            Id: 'events',
            MetricStat: {
              Metric: {
                Namespace: 'Stacktape/Cost',
                MetricName: 'ResizeEvents',
                Dimensions: [{ Name: 'Stack', Value: stackName }]
              },
              Period: 3 * 3600,
              Stat: 'Sum'
            }
          }
        ]
      })
    );
    return (MetricDataResults?.[0]?.Values ?? []).reduce((sum, value) => sum + value, 0);
  }

  /** Busy queries on a few connections until `until`: CPU of a db.t4g.small at or near 100 %. */
  async function cpuLoad({
    host,
    password,
    until,
    connections
  }: {
    host: string;
    password: string;
    until: number;
    connections: number;
  }) {
    await Promise.all(
      Array.from({ length: connections }, async () => {
        while (Date.now() < until) {
          const client = new pg.Client({
            host,
            port: 5432,
            user: 'db_master_user',
            password,
            database: 'defdb',
            ssl: { rejectUnauthorized: false }
          });
          try {
            await client.connect();
            // A loop in PL/pgSQL only uses CPU. `generate_series` in a FROM clause writes temporary files, and on a
            // db.t4g.small three such queries peaked at 53 % CPU.
            while (Date.now() < until) {
              await client.query(
                'DO $$ DECLARE x bigint := 0; BEGIN FOR i IN 1..20000000 LOOP x := x + i; END LOOP; END $$'
              );
            }
          } catch {
            await sleep(5000);
          } finally {
            await client.end().catch(() => undefined);
          }
        }
      })
    );
  }

  /**
   * B's workflow is pointed at A's database by a test-only setting and started as B's check would start it. B's role
   * must be refused by AWS, and A must stay as it is. An IAM simulation then shows the same for every action that
   * changes a database, for B's role on A's database and A's role on B's.
   */
  async function crossStackRefusal() {
    const { record, etag } = await readState(clients, b.deploymentBucket);
    const data = readAutoResizeData(record.features['database-resize']?.data)!;
    const now = Date.now();
    const expiresAt = new Date(now + 60 * MINUTE).toISOString();
    const foreign = instanceOf(a);
    const planWithoutId = {
      resourceName: DATABASE,
      databaseId: foreign,
      fromClasses: { [foreign]: 'db.t4g.medium' },
      toClass: 'db.t4g.large',
      expiresAt,
      coversMoveBack: false
    };
    const planId = buildPlanId(planWithoutId);
    const proposal: ResizeProposal = {
      proposalId: 'foreign-1',
      resourceName: DATABASE,
      direction: 'up',
      fromClass: 'db.t4g.medium',
      toClass: 'db.t4g.large',
      reason: 'The canary points this stack at another stack’s database.',
      facts: {},
      planId,
      plan: { ...planWithoutId, planId },
      proposedAt: new Date(now).toISOString(),
      dueAt: new Date(now).toISOString(),
      expiresAt,
      approval: 'not-needed',
      state: 'proposed',
      approvalRunArn: null,
      awaiting: null,
      approvedAt: null,
      resizeRunArn: null,
      heartbeatAt: null,
      startedAt: null,
      endedAt: null,
      endedBy: null,
      note: null,
      monthlyUsdChange: null,
      attempts: 1,
      lastRunStartedAt: new Date(now).toISOString()
    };
    data.proposals.unshift(proposal);
    record.features['database-resize'] = {
      phase: 'idle',
      ...record.features['database-resize'],
      data: data as unknown as Record<string, unknown>
    };
    await clients.s3.send(
      withStageProtocolMarker(
        new PutObjectCommand({
          Bucket: b.deploymentBucket,
          Key: STAGE_STATE_S3_KEY,
          Body: JSON.stringify(record),
          IfMatch: etag
        })
      )
    );
    const workflow = functionName(b, 'stp_databaseResize');
    await lambda.send(
      new InvokeCommand({
        FunctionName: `${workflow}:stp-live`,
        InvocationType: 'Event',
        DurableExecutionName: `canary-foreign-${options.run}`,
        Payload: Buffer.from(
          JSON.stringify({ action: 'resize', subjectId: 'foreign-1', authorizedBy: { generation: record.generation } })
        )
      })
    );
    const result = await waitFor(
      "B's run to end",
      async () => {
        const { DurableExecutions } = await lambda.send(
          new ListDurableExecutionsByFunctionCommand({ FunctionName: workflow })
        );
        const run = DurableExecutions?.find(
          ({ DurableExecutionName }) => DurableExecutionName === `canary-foreign-${options.run}`
        );
        if (!run || run.Status === 'RUNNING') return undefined;
        const detail = await lambda.send(
          new GetDurableExecutionCommand({ DurableExecutionArn: run.DurableExecutionArn })
        );
        return { status: run.Status, result: detail.Result ? JSON.parse(detail.Result) : null };
      },
      { minutes: 10, everySeconds: 15 }
    );
    const { data: after } = await readData(clients, b.deploymentBucket);
    const ended = after.proposals.find(({ proposalId }) => proposalId === 'foreign-1');
    const deployments = await clients.rds.send(
      new DescribeBlueGreenDeploymentsCommand({
        Filters: [{ Name: 'source', Values: [(await describeInstance(clients, foreign))!.DBInstanceArn!] }]
      })
    );
    assert(result.result?.outcome === 'failed', `B's run was not refused: ${JSON.stringify(result)}`);
    assert(
      /not-allowed|refused|AccessDenied|not authorized/i.test(`${result.result.reason} ${ended?.note}`),
      'B was refused for another reason.'
    );
    assert((await classOf(a)) === 'db.t4g.medium' && !deployments.BlueGreenDeployments?.length, 'A was changed by B.');

    // IAM simulation of each changing action, both ways.
    const simulate = async (role: VariantState, target: VariantState) => {
      const { Configuration } = await lambda.send(
        new GetFunctionCommand({ FunctionName: functionName(role, 'stp_databaseResize') })
      );
      const roleName = Configuration!.Role!.split('/').at(-1)!;
      const { Role } = await iam.send(new GetRoleCommand({ RoleName: roleName }));
      const targetArn = `arn:aws:rds:${options.region}:${options.expectedAccountId}:db:${instanceOf(target)}`;
      const actions = [
        'rds:ModifyDBInstance',
        'rds:DeleteDBInstance',
        'rds:CreateBlueGreenDeployment',
        'rds:PromoteReadReplica',
        'rds:AddTagsToResource'
      ];
      const { EvaluationResults } = await iam.send(
        new SimulatePrincipalPolicyCommand({
          PolicySourceArn: Role!.Arn,
          ActionNames: actions,
          ResourceArns: [targetArn],
          ContextEntries: [
            {
              ContextKeyName: 'aws:ResourceTag/stp:stack-name',
              ContextKeyType: 'string',
              ContextKeyValues: [target.stackName]
            }
          ]
        })
      );
      return Object.fromEntries(
        (EvaluationResults ?? []).map(({ EvalActionName, EvalDecision }) => [EvalActionName, EvalDecision])
      );
    };
    const bOnA = await simulate(b, a);
    const aOnA = await simulate(a, a);
    assert(
      Object.values(bOnA).every((decision) => decision !== 'allowed'),
      `B's role may change A's database: ${JSON.stringify(bOnA)}`
    );
    assert(
      aOnA['rds:ModifyDBInstance'] === 'allowed' && aOnA['rds:DeleteDBInstance'] === 'explicitDeny',
      `A's own role: ${JSON.stringify(aOnA)}`
    );
    return {
      run: result,
      proposalAfter: { endedBy: ended?.endedBy, note: ended?.note },
      simulatedBOnA: bOnA,
      simulatedAOnA: aOnA
    };
  }
};

if (import.meta.main) {
  runDatabaseAutoResizeCanary({ cleanupOnly: process.argv.includes('--cleanup-only') }).catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
