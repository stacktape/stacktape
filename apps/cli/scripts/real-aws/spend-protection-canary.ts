/**
 * Real-AWS scenario for spend protection (`stackConfig.spendProtection`).
 *
 * It deploys `_test-stacks/spend-protection` twice, on local AWS credentials and without the Console: stage `aa`, which
 * the config marks as non-production, and stage `bb`, whose settings are told (by a test-only variable) to aim lever 3
 * at stage `aa`'s function. Then it:
 *
 * 1. gives `aa`'s worker a normal of $0.005 an hour with 48 hours of history in its state record, because a real normal
 *    needs a day of data; `bb` keeps none, so only the absolute rule applies there;
 * 2. sends both queues a bounded burst of independent messages (the worker never sends one, so AWS's recursion
 *    detection plays no part) and calls the HTTP API, while it records how late each meter's data arrives;
 * 3. waits for the scheduled check: `aa` must alert and disable the trigger by itself, with messages waiting in the
 *    queue; `bb` must alert without a stop;
 * 4. starts `aa`'s workflow by hand with a forged target, which must be refused;
 * 5. deploys `aa` during the stop: the stop must stay;
 * 6. undoes the stop: the trigger must be exactly as before and the waiting messages processed;
 * 7. approves a stop on `bb` that its settings aim at `aa`'s function: AWS must refuse the workflow's role, and an IAM
 *    simulation shows the role's changing permissions reach only its own stack;
 * 8. reports what the check itself costs, then deletes both stacks and verifies that nothing is left.
 *
 * A run takes about 50 minutes and a few cents.
 */
import {
  CloudFormationClient,
  DeleteStackCommand,
  waitUntilStackDeleteComplete,
  type StackResource
} from '@aws-sdk/client-cloudformation';
import { CloudWatchClient, GetMetricDataCommand, type MetricDataQuery } from '@aws-sdk/client-cloudwatch';
import { CloudWatchLogsClient, FilterLogEventsCommand } from '@aws-sdk/client-cloudwatch-logs';
import { GetRoleCommand, IAMClient, SimulatePrincipalPolicyCommand } from '@aws-sdk/client-iam';
import {
  GetDurableExecutionCommand,
  GetEventSourceMappingCommand,
  GetFunctionCommand,
  GetFunctionConcurrencyCommand,
  InvokeCommand,
  LambdaClient,
  ListDurableExecutionsByFunctionCommand,
  StopDurableExecutionCommand,
  type ExecutionStatus
} from '@aws-sdk/client-lambda';
import {
  DeleteBucketCommand,
  GetBucketTaggingCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client
} from '@aws-sdk/client-s3';
import { GetQueueAttributesCommand, SendMessageBatchCommand, SQSClient } from '@aws-sdk/client-sqs';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { fromIni } from '@aws-sdk/credential-providers';
import { internalWorkflowResourceName, STAGE_CHECK_RESOURCE_NAME } from '@domain-services/stacktape-features/names';
import { SPEND_TEST_FOREIGN_FUNCTION_ENV } from '@domain-services/stacktape-features/spend-protection/feature';
import {
  CHECK_SECONDS_PER_TICK,
  estimateMonitoringCost
} from '@domain-services/stacktape-features/spend-protection/prices';
import type { SpendData, SpendStop } from '@helper-lambdas/spendStop/contract';
import { STAGE_STATE_S3_KEY } from '@helper-lambdas/stage-runtime/contracts';
import { withStageProtocolMarker } from '@helper-lambdas/stage-runtime/record-store';
import type { StageStateRecord } from '@helper-lambdas/stage-runtime/stage-state';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { getGloballyUniqueStackHash } from '@stacktape/naming/stack-identity';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assert,
  assertOwned,
  type BaseState,
  type CanaryOptions,
  CLI_DIRECTORY,
  cleanupCommand,
  createSourceCliRunner,
  deleteLogGroups,
  describeStack,
  emptyBucket,
  type Environment,
  gone,
  isMissing,
  isRecord,
  OWNER_TAG,
  readStackResources,
  readState,
  resolveCanaryOptions,
  sleep,
  writeState
} from './source-cli-canary';

type StageName = 'aa' | 'bb';
type StackState = {
  stackName: string;
  stackId?: string;
  deploymentBucket: string;
  functionNames: string[];
  roleNames: string[];
  logGroupNames: string[];
};
type State = BaseState & { workDirectory?: string; cliHome?: string; stacks: Record<StageName, StackState> };
type Clients = {
  cloudFormation: CloudFormationClient;
  cloudWatch: CloudWatchClient;
  iam: IAMClient;
  lambda: LambdaClient;
  logs: CloudWatchLogsClient;
  s3: S3Client;
  sqs: SQSClient;
  sts: STSClient;
};
type Json = Record<string, unknown>;

const PREFIX = 'STP_AWS_SPEND_PROTECTION_CANARY_';
const SCRIPT = 'test:real-aws-spend-protection-canary';
const STAGES: StageName[] = ['aa', 'bb'];
const FIXTURE_DIRECTORY = join(CLI_DIRECTORY, '_test-stacks', 'spend-protection');
const WORKFLOW = internalWorkflowResourceName('spend-stop');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Messages a second to each queue: each takes the worker 2 s at 1 GB, about $0.24 an hour, five times the alert level. */
const MESSAGES_PER_SECOND = 2;
/** The burst never runs longer than this. */
const BURST_LIMIT_MS = 40 * MINUTE;

export const resolveOptions = (env = process.env) =>
  resolveCanaryOptions(env, { prefix: PREFIX, projectPrefix: 'stp-sp-' });

const createClients = ({ profile, region }: CanaryOptions): Clients => {
  const config = { credentials: fromIni({ profile }), region, maxAttempts: 6, ignoreConfiguredEndpointUrls: true };
  return {
    cloudFormation: new CloudFormationClient(config),
    cloudWatch: new CloudWatchClient(config),
    iam: new IAMClient(config),
    lambda: new LambdaClient(config),
    logs: new CloudWatchLogsClient(config),
    s3: new S3Client(config),
    sqs: new SQSClient(config),
    sts: new STSClient(config)
  };
};

const stackStateOf = (options: CanaryOptions, stage: StageName): StackState => {
  const stackName = `${options.projectName}-${stage}`;
  const stackHash = getGloballyUniqueStackHash({
    region: options.region,
    stackName,
    accountId: options.expectedAccountId
  });
  return {
    stackName,
    deploymentBucket: awsResourceNames.deploymentBucket(stackHash),
    functionNames: [
      awsResourceNames.lambda('worker', stackName),
      awsResourceNames.lambda('report', stackName),
      awsResourceNames.lambda(WORKFLOW, stackName),
      awsResourceNames.lambda(STAGE_CHECK_RESOURCE_NAME, stackName),
      awsResourceNames.stpServiceLambda(stackName)
    ],
    roleNames: [],
    logGroupNames: []
  };
};

const recordOwned = (stack: StackState, resources: StackResource[]) => {
  const physical = (type: string) =>
    resources
      .filter(({ ResourceType }) => ResourceType === type)
      .flatMap(({ PhysicalResourceId }) => PhysicalResourceId ?? []);
  stack.functionNames = [...new Set([...stack.functionNames, ...physical('AWS::Lambda::Function')])];
  stack.roleNames = [...new Set([...stack.roleNames, ...physical('AWS::IAM::Role')])];
  stack.logGroupNames = [...new Set([...stack.logGroupNames, ...physical('AWS::Logs::LogGroup')])];
};

const bucketExists = (clients: Clients, bucket: string) =>
  clients.s3.send(new HeadBucketCommand({ Bucket: bucket })).then(
    () => true,
    (error: unknown) => {
      if (isMissing(error, ['NotFound', 'NoSuchBucket'])) return false;
      throw error;
    }
  );

const readStateRecord = async (clients: Clients, bucket: string) => {
  const response = await clients.s3.send(new GetObjectCommand({ Bucket: bucket, Key: STAGE_STATE_S3_KEY }));
  return {
    etag: response.ETag as string,
    record: JSON.parse((await response.Body?.transformToString()) ?? '{}') as StageStateRecord
  };
};

const spendData = async (clients: Clients, bucket: string) =>
  (await readStateRecord(clients, bucket)).record.features['spend-stop']?.data as unknown as SpendData | undefined;

/** Changes the spend data in a stage's state record, with a conditional write like every other writer. */
const updateSpendData = async (clients: Clients, bucket: string, change: (data: SpendData) => void) => {
  for (let attempt = 0; attempt < 6; attempt++) {
    const { etag, record } = await readStateRecord(clients, bucket);
    const feature = record.features['spend-stop'] ?? { phase: 'watching' };
    const data = (feature.data as unknown as SpendData | undefined) ?? {
      formatVersion: 1,
      events: [],
      stops: [],
      baselines: {},
      firstSeen: {},
      deploys: [],
      stackUsdPerHour: null,
      lastWindowEnd: null
    };
    change(data);
    record.features['spend-stop'] = { ...feature, data: data as unknown as Record<string, unknown> };
    try {
      // Marked like every writer that knows the stage's records: the bucket refuses other writes to the state record.
      await clients.s3.send(
        withStageProtocolMarker(
          new PutObjectCommand({ Bucket: bucket, Key: STAGE_STATE_S3_KEY, Body: JSON.stringify(record), IfMatch: etag })
        )
      );
      return;
    } catch (error) {
      const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode ?? 0;
      if (![409, 412].includes(status)) throw error;
    }
  }
  throw new Error('The state record kept changing.');
};

const until = async <T>(
  what: string,
  timeoutMs: number,
  probe: () => Promise<T | undefined | false>,
  everyMs = 5000
): Promise<T> => {
  const startedAt = Date.now();
  for (;;) {
    const value = await probe();
    if (value) return value;
    assert(
      Date.now() - startedAt < timeoutMs,
      `Timed out after ${Math.round(timeoutMs / 1000)} s waiting for: ${what}.`
    );
    await sleep(everyMs);
  }
};

const mappingState = async (clients: Clients, uuid: string) =>
  (await clients.lambda.send(new GetEventSourceMappingCommand({ UUID: uuid }))).State;

const queueDepth = async (clients: Clients, queueUrl: string) => {
  const { Attributes = {} } = await clients.sqs.send(
    new GetQueueAttributesCommand({
      QueueUrl: queueUrl,
      AttributeNames: ['ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesNotVisible']
    })
  );
  return (
    Number(Attributes.ApproximateNumberOfMessages ?? 0) + Number(Attributes.ApproximateNumberOfMessagesNotVisible ?? 0)
  );
};

const openRuns = async (clients: Clients, functionName: string) =>
  (
    await Promise.all(
      (['RUNNING', 'PAUSING', 'PAUSED'] as ExecutionStatus[]).map((status) =>
        clients.lambda
          .send(
            new ListDurableExecutionsByFunctionCommand({ FunctionName: functionName, Statuses: [status], MaxItems: 50 })
          )
          .then(
            ({ DurableExecutions = [] }) => DurableExecutions,
            (error: unknown) => {
              if (isMissing(error, ['ResourceNotFoundException'])) return [];
              throw error;
            }
          )
      )
    )
  ).flat();

const withoutConsole = (home: string): Environment => {
  const developerHome = process.env.HOME ?? homedir();
  return {
    HOME: home,
    USERPROFILE: home,
    STACKTAPE_CREDENTIAL_STORE: 'file',
    AWS_CONFIG_FILE: process.env.AWS_CONFIG_FILE ?? join(developerHome, '.aws', 'config'),
    AWS_SHARED_CREDENTIALS_FILE: process.env.AWS_SHARED_CREDENTIALS_FILE ?? join(developerHome, '.aws', 'credentials')
  };
};

/**
 * How late CloudWatch data arrives. CloudWatch shows a minute's data while the minute is still running and adds to it
 * as data comes in, so the probe records, for each one-minute bucket, the last time its value changed, relative to the
 * end of the minute. Polled every 20 seconds while the burst runs and for two minutes after it.
 */
const createLatencyProbe = (clients: Clients, queries: { meter: string; query: Omit<MetricDataQuery, 'Id'> }[]) => {
  const changes = new Map<string, { value: number; changedAt: number }>();
  const poll = async () => {
    const end = new Date(Math.floor(Date.now() / MINUTE) * MINUTE + MINUTE);
    const start = new Date(end.getTime() - 20 * MINUTE);
    const { MetricDataResults = [] } = await clients.cloudWatch.send(
      new GetMetricDataCommand({
        StartTime: start,
        EndTime: end,
        MetricDataQueries: queries.map(({ query }, index) => ({ ...query, Id: `m${index}` }) as MetricDataQuery)
      })
    );
    const now = Date.now();
    for (const result of MetricDataResults) {
      const meter = queries[Number(result.Id!.slice(1))]!.meter;
      (result.Timestamps ?? []).forEach((timestamp, index) => {
        const key = `${meter}@${new Date(timestamp).getTime()}`;
        const value = result.Values?.[index] ?? 0;
        const previous = changes.get(key);
        if (!previous || previous.value !== value) changes.set(key, { value, changedAt: now });
      });
    }
  };
  /** Only minutes that started after `from` and ended before `to`: full minutes of traffic. */
  const summary = (from: number, to: number) => {
    const byMeter: Record<string, number[]> = {};
    for (const [key, { changedAt }] of changes) {
      const [meter, bucket] = key.split('@') as [string, string];
      const bucketStart = Number(bucket);
      if (bucketStart < from || bucketStart + MINUTE > to) continue;
      (byMeter[meter] ??= []).push(Math.round((changedAt - (bucketStart + MINUTE)) / 1000));
    }
    return Object.fromEntries(
      Object.entries(byMeter).map(([meter, delays]) => {
        const sorted = delays.toSorted((a, b) => a - b);
        return [
          meter,
          {
            minutes: sorted.length,
            medianSecondsAfterMinuteEnd: sorted[Math.floor(sorted.length / 2)],
            p90SecondsAfterMinuteEnd: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.9))],
            maxSecondsAfterMinuteEnd: sorted.at(-1)
          }
        ];
      })
    );
  };
  return { poll, summary };
};

/** Every matching log event. A page can be empty and still have a next one: CloudWatch Logs scans in slices. */
const filterAllLogEvents = async (clients: Clients, logGroupName: string, filterPattern: string) => {
  const events: { message?: string }[] = [];
  let nextToken: string | undefined;
  do {
    const page = await clients.logs.send(new FilterLogEventsCommand({ logGroupName, filterPattern, nextToken }));
    events.push(...(page.events ?? []));
    nextToken = page.nextToken;
  } while (nextToken && events.length < 1000);
  return events;
};

/** A log line of a function, in plain or JSON log format, as the object the code logged. */
const loggedObject = (message: string): Json | undefined => {
  for (const candidate of [message, message.slice(message.indexOf('{'))]) {
    try {
      const value = JSON.parse(candidate) as unknown;
      if (!isRecord(value)) continue;
      if (typeof value.message === 'string' && value.message.trim().startsWith('{')) return loggedObject(value.message);
      return value;
    } catch {
      // Not this form.
    }
  }
  return undefined;
};

const cleanupStack = async ({
  clients,
  options,
  runner,
  state,
  stage,
  home
}: {
  clients: Clients;
  options: CanaryOptions;
  runner: ReturnType<typeof createSourceCliRunner>;
  state: State;
  stage: StageName;
  home: string;
}) => {
  const stackState = state.stacks[stage];
  const { stackName } = stackState;
  const verification: Json = {};
  const stack = await describeStack(clients.cloudFormation, stackName);
  if (stack) {
    assertOwned(stack, options.owner, stackState.stackId);
    recordOwned(stackState, await readStackResources(clients.cloudFormation, stackName));
    await writeState(options, state);
    const runs = await openRuns(clients, awsResourceNames.lambda(WORKFLOW, stackName));
    await Promise.all(
      runs.map(({ DurableExecutionArn }) =>
        clients.lambda.send(new StopDurableExecutionCommand({ DurableExecutionArn })).catch(() => {})
      )
    );
    if (stack.StackStatus !== 'DELETE_IN_PROGRESS') {
      try {
        await runner.run({
          args: [
            'delete',
            ...(state.workDirectory ? ['--configPath', join(state.workDirectory, 'stacktape.yml')] : []),
            '--projectName',
            options.projectName,
            '--stage',
            stage,
            '--region',
            options.region,
            '--profile',
            options.profile,
            '--autoConfirmOperation'
          ],
          fixture: withoutConsole(home),
          invocationId: `spend-protection-canary-cleanup-${stage}-${Date.now()}`
        });
        verification.deletedBy = 'stacktape delete';
      } catch (cliError) {
        verification.cliDeleteError = String(cliError).slice(0, 600);
        await clients.cloudFormation.send(new DeleteStackCommand({ StackName: stack.StackId }));
        verification.deletedBy = 'CloudFormation DeleteStack after a failed stacktape delete';
      }
    }
    const waited = await waitUntilStackDeleteComplete(
      { client: clients.cloudFormation, maxWaitTime: 30 * 60, minDelay: 10, maxDelay: 30 },
      { StackName: stack.StackId }
    );
    assert(waited.state === 'SUCCESS', `CloudFormation did not confirm deletion of ${stackName}: ${waited.state}.`);
  }
  assert(!(await describeStack(clients.cloudFormation, stackName)), `${stackName} still exists.`);
  const functionGone = (name: string) =>
    gone(() => clients.lambda.send(new GetFunctionCommand({ FunctionName: name })), ['ResourceNotFoundException']);
  // Lambda deletes a durable function asynchronously, a few minutes after the stack is gone.
  const deadline = Date.now() + 10 * MINUTE;
  for (const name of stackState.functionNames) {
    while (Date.now() < deadline && !(await functionGone(name))) await sleep(15_000);
  }
  const leftovers: string[] = [];
  for (const name of stackState.functionNames) if (!(await functionGone(name))) leftovers.push(`function ${name}`);
  for (const name of stackState.roleNames) {
    if (
      !(await gone(
        () => clients.iam.send(new GetRoleCommand({ RoleName: name })),
        ['NoSuchEntityException', 'NoSuchEntity']
      ))
    ) {
      leftovers.push(`role ${name}`);
    }
  }
  assert(!leftovers.length, `Deleting ${stackName} left owned resources: ${leftovers.join(', ')}.`);
  verification.absent = { functions: stackState.functionNames.length, roles: stackState.roleNames.length };
  verification.logGroups = await deleteLogGroups(clients.logs, [
    ...stackState.logGroupNames,
    ...stackState.functionNames.map((name) => `/aws/lambda/${name}`)
  ]);
  const bucket = stackState.deploymentBucket;
  if (await bucketExists(clients, bucket)) {
    const { TagSet } = await clients.s3.send(new GetBucketTaggingCommand({ Bucket: bucket }));
    const owner = TagSet?.find(({ Key }) => Key === OWNER_TAG)?.Value;
    assert(owner === options.owner, `Refusing to delete bucket ${bucket}: its owner tag is ${owner ?? 'missing'}.`);
    await emptyBucket(clients.s3, bucket);
    await clients.s3.send(new DeleteBucketCommand({ Bucket: bucket }));
    verification.deploymentBucketDeleted = bucket;
  }
  assert(!(await bucketExists(clients, bucket)), `The deployment bucket ${bucket} still exists.`);
  return verification;
};

const cleanup = async (clients: Clients, options: CanaryOptions, runner: ReturnType<typeof createSourceCliRunner>) => {
  const state = await readState<State>(options, `${options.projectName}-aa`);
  const verification: Json = {};
  const failures: string[] = [];
  const home = await mkdtemp(join(tmpdir(), 'stp-spend-canary-home-'));
  try {
    for (const stage of STAGES) {
      try {
        verification[stage] = await cleanupStack({ clients, options, runner, state, stage, home });
      } catch (error) {
        failures.push(`${stage}: ${String(error)}`);
      }
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
  assert(!failures.length, `Cleanup failed for ${failures.join('; ')}`);
  if (state.workDirectory) await rm(state.workDirectory, { recursive: true, force: true });
  if (state.cliHome) await rm(state.cliHome, { recursive: true, force: true });
  state.cleanupVerifiedAt = new Date().toISOString();
  await writeState(options, state);
  return verification;
};

export const runSpendProtectionCanary = async ({ cleanupOnly = false }: { cleanupOnly?: boolean } = {}) => {
  const options = resolveOptions();
  const clients = createClients(options);
  const runner = createSourceCliRunner(options, `${PREFIX}OWNER`);
  const report: Json = {
    kind: 'stacktape-spend-protection-canary',
    startedAt: new Date().toISOString(),
    region: options.region,
    projectName: options.projectName,
    owner: options.owner,
    steps: {}
  };
  const steps = report.steps as Json;
  const writeReport = () =>
    options.reportFile ? writeFile(options.reportFile, `${JSON.stringify(report, null, 2)}\n`) : Promise.resolve();
  const step = async <T>(name: string, body: () => Promise<T>): Promise<T> => {
    const startedAt = Date.now();
    console.info(`[spend-protection] ${name}`);
    try {
      const value = await body();
      steps[name] = { ...(isRecord(value) ? value : {}), seconds: Math.round((Date.now() - startedAt) / 1000) };
      await writeReport();
      return value;
    } catch (error) {
      steps[name] = { failed: String(error).slice(0, 2000), seconds: Math.round((Date.now() - startedAt) / 1000) };
      await writeReport();
      throw error;
    }
  };
  let deployAttempted = false;
  let bodyError: unknown;
  let cleanupError: unknown;

  try {
    const identity = await clients.sts.send(new GetCallerIdentityCommand({}));
    assert(
      identity.Account === options.expectedAccountId,
      `AWS credentials resolved to account ${identity.Account}, not the expected ${options.expectedAccountId}.`
    );
    report.accountId = identity.Account;
    if (cleanupOnly) {
      report.cleanup = await cleanup(clients, options, runner);
      return;
    }
    const state: State = {
      accountId: options.expectedAccountId,
      region: options.region,
      projectName: options.projectName,
      stage: 'aa',
      stackName: `${options.projectName}-aa`,
      owner: options.owner,
      awsAccountName: 'local credentials',
      stacks: { aa: stackStateOf(options, 'aa'), bb: stackStateOf(options, 'bb') }
    };
    for (const stackState of Object.values(state.stacks)) {
      assert(
        !(await describeStack(clients.cloudFormation, stackState.stackName)),
        `Refusing to mutate existing stack ${stackState.stackName}.`
      );
      assert(!(await bucketExists(clients, stackState.deploymentBucket)), `${stackState.deploymentBucket} exists.`);
    }
    state.workDirectory = await mkdtemp(join(tmpdir(), 'stp-spend-canary-'));
    state.cliHome = await mkdtemp(join(tmpdir(), 'stp-spend-canary-home-'));
    await writeState(options, state);
    await cp(FIXTURE_DIRECTORY, state.workDirectory, { recursive: true });
    const configPath = join(state.workDirectory, 'stacktape.yml');
    await writeFile(
      configPath,
      (await readFile(configPath, 'utf8')).replace(
        /(name: stacktape-canary-owner\n\s+value: )local/,
        `$1${options.owner}`
      )
    );
    const run = options.owner.replace(/[^\w-]/g, '-').slice(0, 24);
    let invocations = 0;
    const cli = (
      command: string,
      stage: StageName,
      { fixture = {}, args = [] }: { fixture?: Environment; args?: string[] } = {}
    ) =>
      runner.run({
        args: [
          command,
          '--configPath',
          configPath,
          '--projectName',
          options.projectName,
          '--stage',
          stage,
          '--region',
          options.region,
          '--profile',
          options.profile,
          ...args
        ],
        fixture: { ...withoutConsole(state.cliHome!), ...fixture },
        invocationId: `spend-canary-${command.replace(':', '-')}-${stage}-${run}-${++invocations}`
      });
    const cliText = (records: unknown) => JSON.stringify(records);
    const commandResult = (result: Json) => (isRecord(result.data) ? (result.data.result as Json) : {});
    const aaReport = awsResourceNames.lambda('report', state.stacks.aa.stackName);
    const foreign = { [SPEND_TEST_FOREIGN_FUNCTION_ENV]: aaReport };

    deployAttempted = true;
    const deployed = await step('1 deploy two stages with spend protection', async () => {
      // One after the other: each source-CLI run builds the CLI first.
      const aa = await cli('deploy', 'aa', { args: ['--autoConfirmOperation'] });
      const bb = await cli('deploy', 'bb', { args: ['--autoConfirmOperation'], fixture: foreign });
      const notice = cliText(aa.records).match(/Spend protection watches [^"]*?a month[^"]*?function\./)?.[0];
      assert(notice, 'The deploy did not print what the monitoring costs.');
      const describe = async (stage: StageName) => {
        const stackState = state.stacks[stage];
        const stack = await describeStack(clients.cloudFormation, stackState.stackName);
        assert(stack?.StackId, `${stackState.stackName} does not exist after the deploy.`);
        assertOwned(stack, options.owner);
        stackState.stackId = stack.StackId;
        const resources = await readStackResources(clients.cloudFormation, stackState.stackName);
        recordOwned(stackState, resources);
        await writeState(options, state);
        const physical = (logicalId: string) =>
          resources.find(({ LogicalResourceId }) => LogicalResourceId === logicalId)?.PhysicalResourceId;
        const mapping = physical(cfLogicalNames.eventSourceMapping('worker', 0));
        const queueUrl = physical(cfLogicalNames.sqsQueue('jobs'));
        const apiId = physical(cfLogicalNames.httpApi('api'));
        assert(mapping && queueUrl && apiId, `Stage ${stage} is missing its mapping, queue or API.`);
        return {
          stage,
          bucket: stackState.deploymentBucket,
          stackName: stackState.stackName,
          mapping,
          queueUrl,
          apiUrl: `https://${apiId}.execute-api.${options.region}.amazonaws.com/report`,
          worker: awsResourceNames.lambda('worker', stackState.stackName),
          report: awsResourceNames.lambda('report', stackState.stackName),
          workflow: awsResourceNames.lambda(WORKFLOW, stackState.stackName),
          check: awsResourceNames.lambda(STAGE_CHECK_RESOURCE_NAME, stackState.stackName)
        };
      };
      const result = { aa: await describe('aa'), bb: await describe('bb') };
      assert(
        (await mappingState(clients, result.aa.mapping)) === 'Enabled',
        'The trigger is not enabled after the deploy.'
      );
      return { ...result, deployMs: { aa: aa.durationMs, bb: bb.durationMs }, notice };
    });
    const { aa, bb } = deployed;

    await step('2 give aa a normal; bb keeps none', async () => {
      // A real normal needs a day of history. Everything after this uses what AWS reports.
      await updateSpendData(clients, aa.bucket, (data) => {
        const past = new Date(Date.now() - 48 * HOUR).toISOString();
        data.firstSeen['worker:lambda'] = past;
        data.baselines['worker:lambda'] = { usdPerHour: 0.005, historyHours: 48, computedAt: new Date().toISOString() };
        data.deploys = [];
      });
      return { aaNormalUsdPerHour: 0.005 };
    });

    const burst = await step('3 burst of independent traffic until the check alerts and stops', async () => {
      const startedAt = Date.now();
      const latency = createLatencyProbe(clients, [
        ...(['Duration', 'Invocations'] as const).map((metricName) => ({
          meter: `lambda-${metricName}`,
          query: {
            MetricStat: {
              Metric: {
                Namespace: 'AWS/Lambda',
                MetricName: metricName,
                Dimensions: [{ Name: 'FunctionName', Value: aa.worker }]
              },
              Period: 60,
              Stat: 'Sum'
            }
          }
        })),
        {
          meter: 'log-ingestion',
          query: {
            MetricStat: {
              Metric: {
                Namespace: 'AWS/Logs',
                MetricName: 'IncomingBytes',
                Dimensions: [{ Name: 'LogGroupName', Value: `/aws/lambda/${aa.worker}` }]
              },
              Period: 60,
              Stat: 'Sum'
            }
          }
        },
        {
          meter: 'http-api',
          query: {
            MetricStat: {
              Metric: {
                Namespace: 'AWS/ApiGateway',
                MetricName: 'Count',
                Dimensions: [{ Name: 'ApiId', Value: aa.apiUrl.slice(8).split('.')[0]! }]
              },
              Period: 60,
              Stat: 'Sum'
            }
          }
        },
        {
          meter: 'sqs-sent',
          query: {
            MetricStat: {
              Metric: {
                Namespace: 'AWS/SQS',
                MetricName: 'NumberOfMessagesSent',
                Dimensions: [{ Name: 'QueueName', Value: aa.queueUrl.split('/').at(-1)! }]
              },
              Period: 60,
              Stat: 'Sum'
            }
          }
        }
      ]);
      let sent = 0;
      let sendingEndedAt = 0;
      let stopActiveAt: number | undefined;
      let aaEvent: SpendData['events'][number] | undefined;
      let bbEvent: SpendData['events'][number] | undefined;
      let aaStop: SpendStop | undefined;
      let lastPoll = 0;
      for (let second = 0; ; second++) {
        const now = Date.now();
        assert(now - startedAt < BURST_LIMIT_MS, `No stop within ${BURST_LIMIT_MS / MINUTE} minutes of the burst.`);
        // Keep sending for 90 s after the stop, so messages wait in the queue.
        if (stopActiveAt && now - stopActiveAt > 90_000 && bbEvent) {
          sendingEndedAt = now;
          break;
        }
        const entries = Array.from({ length: MESSAGES_PER_SECOND }, (_, index) => ({
          Id: `m${index}`,
          MessageBody: JSON.stringify({ n: sent + index, at: now })
        }));
        await Promise.all([
          clients.sqs.send(new SendMessageBatchCommand({ QueueUrl: aa.queueUrl, Entries: entries })),
          clients.sqs.send(new SendMessageBatchCommand({ QueueUrl: bb.queueUrl, Entries: entries })),
          fetch(aa.apiUrl)
            .then((response) => response.arrayBuffer())
            .catch(() => undefined)
        ]);
        sent += MESSAGES_PER_SECOND;
        if (now - lastPoll > 20_000) {
          lastPoll = now;
          await latency.poll().catch((error: unknown) => console.warn(`latency probe: ${String(error)}`));
          const [aaData, bbData] = await Promise.all([spendData(clients, aa.bucket), spendData(clients, bb.bucket)]);
          aaEvent ??= aaData?.events.find(
            ({ resourceName, meter, alertedAt }) => resourceName === 'worker' && meter === 'lambda' && alertedAt
          );
          bbEvent ??= bbData?.events.find(
            ({ resourceName, meter, alertedAt }) => resourceName === 'worker' && meter === 'lambda' && alertedAt
          );
          aaStop = aaData?.stops.find(({ eventId }) => eventId === aaEvent?.eventId);
          if (aaStop?.state === 'active' && !stopActiveAt) {
            stopActiveAt = Date.now();
            console.info(`[spend-protection] stop active after ${Math.round((stopActiveAt - startedAt) / 1000)} s`);
          }
          if (aaStop?.state === 'released') throw new Error(`The stop ended early: ${JSON.stringify(aaStop)}`);
        }
        await sleep(Math.max(0, 1000 - (Date.now() - now)));
      }
      // Let late data arrive for the latency summary.
      for (let poll = 0; poll < 7; poll++) {
        await sleep(20_000);
        await latency.poll().catch(() => undefined);
      }
      const seconds = (at: string | null | undefined) => (at ? Math.round((Date.parse(at) - startedAt) / 1000) : null);
      return {
        messagesSent: sent,
        burstSeconds: Math.round((Date.now() - startedAt) / 1000),
        aa: {
          event: aaEvent,
          stop: aaStop,
          alertAfterSeconds: seconds(aaEvent?.alertedAt),
          stopAfterSeconds: seconds(aaStop?.startedAt)
        },
        bb: { event: bbEvent, alertAfterSeconds: seconds(bbEvent?.alertedAt) },
        dataLatency: latency.summary(startedAt, sendingEndedAt)
      };
    });

    await step('4 assert the stop: trigger disabled, messages wait, an expiry, the metric', async () => {
      const { event, stop: aaStop } = burst.aa;
      assert(event && aaStop, 'aa has no event or stop.');
      assert(event.normalUsdPerHour === 0.005, `aa's event has the normal ${event.normalUsdPerHour}.`);
      assert(aaStop.lever === 'disable-trigger' && aaStop.automatic, `Unexpected stop: ${JSON.stringify(aaStop)}`);
      assert((await mappingState(clients, aa.mapping)) === 'Disabled', 'The trigger is not disabled.');
      const waiting = await queueDepth(clients, aa.queueUrl);
      assert(waiting > 0, 'No messages wait in the queue during the stop.');
      const expiresInHours = (Date.parse(aaStop.expiresAt!) - Date.parse(aaStop.startedAt!)) / HOUR;
      assert(expiresInHours > 1 && expiresInHours <= 24, `The stop expires after ${expiresInHours} hours.`);
      assert(
        isRecord(aaStop.before) &&
          JSON.stringify(aaStop.before).includes(aa.mapping) &&
          JSON.stringify(aaStop.before).includes('"Enabled"'),
        `The stop did not record the mapping and its state: ${JSON.stringify(aaStop.before)}`
      );
      const { MetricDataResults = [] } = await clients.cloudWatch.send(
        new GetMetricDataCommand({
          StartTime: new Date(Date.now() - HOUR),
          EndTime: new Date(),
          MetricDataQueries: [
            {
              Id: 'stack',
              MetricStat: {
                Metric: {
                  Namespace: 'Stacktape/Cost',
                  MetricName: 'EstimatedSpendUsdPerHour',
                  Dimensions: [{ Name: 'Stack', Value: aa.stackName }]
                },
                Period: 300,
                Stat: 'Maximum'
              }
            },
            {
              Id: 'resource',
              MetricStat: {
                Metric: {
                  Namespace: 'Stacktape/Cost',
                  MetricName: 'EstimatedSpendUsdPerHour',
                  Dimensions: [
                    { Name: 'Stack', Value: aa.stackName },
                    { Name: 'Resource', Value: 'worker' }
                  ]
                },
                Period: 300,
                Stat: 'Maximum'
              }
            }
          ]
        })
      );
      const values = Object.fromEntries(MetricDataResults.map(({ Id, Values }) => [Id, Values ?? []]));
      assert(values.stack?.length, 'No EstimatedSpendUsdPerHour for the stack.');
      assert(values.resource?.length, 'No EstimatedSpendUsdPerHour for the resource over its threshold.');
      const bbEvent = burst.bb.event;
      assert(
        bbEvent && bbEvent.normalUsdPerHour === null && bbEvent.noStopReason?.includes('history'),
        `bb: ${JSON.stringify(bbEvent)}`
      );
      const bbData = await spendData(clients, bb.bucket);
      assert(!bbData?.stops.length, 'bb has a stop although it has no normal.');
      return {
        messagesWaiting: waiting,
        expiresInHours: Math.round(expiresInHours * 10) / 10,
        stackMetricMax: Math.max(...values.stack),
        resourceMetricMax: Math.max(...values.resource!),
        aaMessage: event.noStopReason ?? 'stop proposed and carried out'
      };
    });

    await step('5 a run started by hand with a forged target is refused', async () => {
      const results: Json = {};
      for (const [name, payload] of Object.entries({
        // Without the check's generation, a stop is refused before anything else is read.
        withoutGeneration: { action: 'stop', subjectId: 'forged-stop', functionName: bb.worker },
        // With the current generation copied from the state record, as a forger with read access could: the stop ID
        // is looked up and not found, and the forged target is never read.
        unknownStop: {
          action: 'stop',
          subjectId: 'forged-stop',
          authorizedBy: { generation: (await readStateRecord(clients, aa.bucket)).record.generation },
          functionName: bb.worker,
          target: `arn:aws:lambda:${options.region}:${options.expectedAccountId}:function:${bb.worker}`
        },
        // A person's action on the stop in effect, naming another resource: refused, the stop is not waiting.
        activeStop: { action: 'approve', subjectId: burst.aa.stop!.stopId, resourceName: 'report' }
      })) {
        const runName = `forged-${name}-${Date.now().toString(36)}`;
        await clients.lambda.send(
          new InvokeCommand({
            FunctionName: `${aa.workflow}:stp-live`,
            InvocationType: 'Event',
            DurableExecutionName: runName,
            Payload: Buffer.from(JSON.stringify(payload))
          })
        );
        const outcome = await until(`the forged run ${runName} to end`, 3 * MINUTE, async () => {
          const { DurableExecutions = [] } = await clients.lambda.send(
            new ListDurableExecutionsByFunctionCommand({
              FunctionName: aa.workflow,
              DurableExecutionName: runName,
              MaxItems: 5
            })
          );
          const arn = DurableExecutions[0]?.DurableExecutionArn;
          if (!arn) return undefined;
          const execution = await clients.lambda.send(new GetDurableExecutionCommand({ DurableExecutionArn: arn }));
          return execution.Status === 'SUCCEEDED' ? (JSON.parse(execution.Result ?? '{}') as Json) : undefined;
        });
        assert(outcome.outcome === 'refused', `The forged run ${name} was not refused: ${JSON.stringify(outcome)}`);
        results[name] = outcome;
      }
      assert((await mappingState(clients, aa.mapping)) === 'Disabled', 'A forged run changed the stop.');
      const bbMapping = await mappingState(clients, bb.mapping);
      assert(bbMapping === 'Enabled', 'A forged run changed bb.');
      return results;
    });

    await step('6 a deploy during the stop keeps it', async () => {
      await writeFile(configPath, (await readFile(configPath, 'utf8')).replace("value: '1'", "value: '2'"));
      const result = await cli('deploy', 'aa', { args: ['--autoConfirmOperation'] });
      const text = cliText(result.records);
      assert(
        text.includes('Spend protection stopped worker') && text.includes('keeps the stop'),
        'The deploy did not say what is stopped.'
      );
      assert((await mappingState(clients, aa.mapping)) === 'Disabled', 'The deploy ended the stop.');
      const data = await spendData(clients, aa.bucket);
      const kept = data?.stops.find(({ stopId }) => stopId === burst.aa.stop!.stopId);
      assert(kept?.state === 'active', `The stop is ${kept?.state} after the deploy.`);
      assert(data?.deploys[0]?.operation === 'deploy', 'The deploy was not recorded.');
      return { deployMs: result.durationMs, messagesWaiting: await queueDepth(clients, aa.queueUrl) };
    });

    await step('7 undo restores exactly what was there, and the waiting messages are processed', async () => {
      const stopId = burst.aa.stop!.stopId;
      const listed = commandResult((await cli('spend:list', 'aa')).result);
      assert(JSON.stringify(listed.stops).includes(stopId), '`spend list` does not show the stop.');
      const undone = commandResult((await cli('spend:undo', 'aa', { args: [stopId] })).result);
      assert(
        isRecord(undone.stop) && undone.stop.state === 'released' && undone.stop.endedBy === 'person',
        `Undo: ${JSON.stringify(undone)}`
      );
      const after = await mappingState(clients, aa.mapping);
      assert(after === 'Enabled' || after === 'Enabling', `The trigger is ${after} after the undo.`);
      const drainedAt = await until(
        'the waiting messages to be processed',
        10 * MINUTE,
        async () => (await queueDepth(clients, aa.queueUrl)) === 0 && Date.now(),
        10_000
      );
      return { mappingAfter: await mappingState(clients, aa.mapping), drained: new Date(drainedAt).toISOString() };
    });

    await step("8 bb's role is refused on aa's function", async () => {
      const stopId = 'report.lambda.forged.zero-concurrency';
      await updateSpendData(clients, bb.bucket, (data) => {
        data.stops.unshift({
          stopId,
          eventId: 'report.lambda.forged',
          resourceName: 'report',
          meter: 'lambda',
          lever: 'zero-concurrency',
          state: 'proposed',
          automatic: false,
          proposedAt: new Date().toISOString(),
          startedAt: null,
          expiresAt: new Date(Date.now() + HOUR).toISOString(),
          estimatedUsdPerHour: 1,
          heldBack: null,
          projectedUsdNotSpent: null,
          before: null,
          approvedAt: null,
          endedAt: null,
          endedBy: null,
          note: null
        });
      });
      const approved = commandResult(
        (await cli('spend:approve', 'bb', { args: [stopId, '--autoConfirmOperation'], fixture: foreign })).result
      );
      assert(
        isRecord(approved.stop) &&
          approved.stop.endedBy === 'refused' &&
          String(approved.stop.note).includes('AccessDenied'),
        `The approval was not refused by AWS: ${JSON.stringify(approved)}`
      );
      const { ReservedConcurrentExecutions } = await clients.lambda.send(
        new GetFunctionConcurrencyCommand({ FunctionName: aa.report })
      );
      assert(ReservedConcurrentExecutions === undefined, "aa's function got a reserved concurrency.");
      // The changing permissions of bb's workflow role, simulated against its own resources and aa's.
      const roleName = (
        await clients.lambda.send(new GetFunctionCommand({ FunctionName: bb.workflow }))
      ).Configuration?.Role?.split('/').at(-1);
      const roleArn = `arn:aws:iam::${options.expectedAccountId}:role/${roleName}`;
      const functionArn = (name: string) =>
        `arn:aws:lambda:${options.region}:${options.expectedAccountId}:function:${name}`;
      const mappingArn = (uuid: string) =>
        `arn:aws:lambda:${options.region}:${options.expectedAccountId}:event-source-mapping:${uuid}`;
      const simulate = async (action: string, resource: string) => {
        const { EvaluationResults = [] } = await clients.iam.send(
          new SimulatePrincipalPolicyCommand({
            PolicySourceArn: roleArn,
            ActionNames: [action],
            ResourceArns: [resource]
          })
        );
        return EvaluationResults[0]?.EvalDecision;
      };
      const decisions = {
        putConcurrencyOwn: await simulate('lambda:PutFunctionConcurrency', functionArn(bb.report)),
        putConcurrencyOther: await simulate('lambda:PutFunctionConcurrency', functionArn(aa.report)),
        updateMappingOwn: await simulate('lambda:UpdateEventSourceMapping', mappingArn(bb.mapping)),
        updateMappingOther: await simulate('lambda:UpdateEventSourceMapping', mappingArn(aa.mapping))
      };
      assert(
        decisions.putConcurrencyOwn === 'allowed' &&
          decisions.updateMappingOwn === 'allowed' &&
          decisions.putConcurrencyOther !== 'allowed' &&
          decisions.updateMappingOther !== 'allowed',
        `Unexpected IAM decisions: ${JSON.stringify(decisions)}`
      );
      return { note: approved.stop.note, decisions };
    });

    await step('9 what the check itself cost', async () => {
      const events = await filterAllLogEvents(clients, `/aws/lambda/${aa.check}`, '"spend checked"');
      const ticks = events.flatMap(({ message = '' }) => {
        const entry = loggedObject(message);
        return entry?.message === 'spend checked' ? [entry] : [];
      });
      const tickEvents = await filterAllLogEvents(clients, `/aws/lambda/${aa.check}`, '"stage check ran"');
      // How long the spend check took in each tick, from the tick's own log line.
      const spendCheckMs = tickEvents.flatMap(({ message = '' }) => {
        const checks = loggedObject(message)?.checks;
        return Array.isArray(checks)
          ? checks.flatMap((check) => (isRecord(check) && check.check === 'spend' ? [Number(check.ms)] : []))
          : [];
      });
      const { MetricDataResults = [] } = await clients.cloudWatch.send(
        new GetMetricDataCommand({
          StartTime: new Date(Date.now() - 2 * HOUR),
          EndTime: new Date(),
          MetricDataQueries: (['Average', 'Maximum', 'SampleCount'] as const).map((stat) => ({
            Id: stat.toLowerCase(),
            MetricStat: {
              Metric: {
                Namespace: 'AWS/Lambda',
                MetricName: 'Duration',
                Dimensions: [{ Name: 'FunctionName', Value: aa.check }]
              },
              Period: 7200,
              Stat: stat
            }
          }))
        })
      );
      const value = (id: string) => MetricDataResults.find(({ Id }) => Id === id)?.Values?.[0] ?? null;
      const metrics = Number(ticks.at(-1)?.metrics ?? 0);
      // A stack with 5, 20 and 100 functions: three metrics each (duration, invocations, log ingestion). CloudWatch bills
      // per metric requested, so the bill follows from the count; the time of the batched reads is measured here.
      const sizes: Json = {};
      for (const functions of [5, 20, 100]) {
        const queries = Array.from({ length: functions }, (_, index) => [
          ['AWS/Lambda', 'Duration', 'FunctionName', `${aa.stackName}-f${index}`],
          ['AWS/Lambda', 'Invocations', 'FunctionName', `${aa.stackName}-f${index}`],
          ['AWS/Logs', 'IncomingBytes', 'LogGroupName', `/aws/lambda/${aa.stackName}-f${index}`]
        ])
          .flat()
          .map(([namespace, metricName, dimension, dimensionValue], index) => ({
            Id: `m${index}`,
            MetricStat: {
              Metric: {
                Namespace: namespace,
                MetricName: metricName,
                Dimensions: [{ Name: dimension!, Value: dimensionValue! }]
              },
              Period: 300,
              Stat: 'Sum'
            }
          }));
        const end = Math.floor(Date.now() / 300_000) * 300_000;
        const tickStartedAt = Date.now();
        await clients.cloudWatch.send(
          new GetMetricDataCommand({
            StartTime: new Date(end - 30 * MINUTE),
            EndTime: new Date(end),
            MetricDataQueries: queries
          })
        );
        const tickMs = Date.now() - tickStartedAt;
        const baselineStartedAt = Date.now();
        for (let from = 0; from < queries.length; from += 50) {
          await clients.cloudWatch.send(
            new GetMetricDataCommand({
              StartTime: new Date(end - 7 * 24 * HOUR),
              EndTime: new Date(end),
              MetricDataQueries: queries.slice(from, from + 50).map((query, index) => ({ ...query, Id: `m${index}` }))
            })
          );
        }
        sizes[`${functions} functions`] = {
          metrics: queries.length,
          tickReadMs: tickMs,
          hourlyBaselineReadMs: Date.now() - baselineStartedAt,
          monthly: estimateMonitoringCost({ metrics: queries.length, region: options.region })
        };
      }
      return {
        ...(ticks.length ? {} : { logSample: events[0]?.message?.slice(0, 400) ?? null }),
        sizes,
        ticks: ticks.length,
        metricsPerTick: metrics,
        spendCheckMs,
        checkDurationMs: { average: value('average'), maximum: value('maximum'), invocations: value('samplecount') },
        assumedSecondsPerTick: CHECK_SECONDS_PER_TICK,
        monthlyEstimate: estimateMonitoringCost({ metrics, region: options.region })
      };
    });
  } catch (error) {
    bodyError = error;
  } finally {
    if (!cleanupOnly && deployAttempted) {
      try {
        report.cleanup = await cleanup(clients, options, runner);
      } catch (error) {
        cleanupError = error;
        report.cleanup = { failed: String(error), recoveryCommand: cleanupCommand(options, PREFIX, SCRIPT) };
      }
    }
    await runner.dispose();
    report.finishedAt = new Date().toISOString();
    report.result = bodyError || cleanupError ? 'failed' : 'passed';
    if (bodyError) report.error = String(bodyError);
    await writeReport();
    for (const client of Object.values(clients)) client.destroy();
  }
  if (cleanupError) {
    console.error(
      `Cleanup did not finish. Keep ${options.stateFile} and run:\n${cleanupCommand(options, PREFIX, SCRIPT)}`
    );
  }
  if (bodyError && cleanupError)
    throw new AggregateError([bodyError, cleanupError], 'The canary and its cleanup failed.');
  if (bodyError) throw bodyError;
  if (cleanupError) throw cleanupError;
  console.info(`Spend protection canary passed for project ${options.projectName}, and its deletion was verified.`);
};

if (import.meta.main) {
  runSpendProtectionCanary({ cleanupOnly: process.argv.includes('--cleanup-only') }).catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
