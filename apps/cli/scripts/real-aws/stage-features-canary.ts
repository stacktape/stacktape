/**
 * Real-AWS check of the foundation for the features that act inside a stack (sleep, spend protection): the internal
 * workflow type, the stage check, the settings and state records, the lease those share
 * with the CLI, and the reconcile before a deploy or delete.
 *
 * It uses the `example` feature, which a test-only variable turns on, on `_test-stacks/stage-features` (one function),
 * through the source-built CLI on local AWS credentials (no Console). Three throwaway stacks of one project:
 *
 * - stage `aa`, feature on: the stack the scenario works on;
 * - stage `bb`, feature on, told to tag stage `aa`'s function: proves the role is refused on another stack;
 * - stage `cc`, feature off: proves such a stack gets nothing, and the same template as on `main`.
 *
 * Steps:
 *  1. Deploy `aa`. The workflow, its `stp-live` alias, the stage check, its rule and the stack info marker exist; the
 *     settings and state records are in the deployment bucket.
 *  2. The scheduled rule runs the check, which starts an example run, which tags the function.
 *  3. `workflow start|stop|rerun|approve|reject` refuse the internal workflow; `workflow runs` lists its runs.
 *  4. With the stack's lease held from outside, a run backs off without changing anything; with the lease given back
 *     in time, a run waits and then makes its change.
 *  5. Stage `bb`'s run is refused by AWS on stage `aa`'s function. The check reports the failure once, through
 *     the stack's service function. A rollback of `bb` goes back to the settings of the release it restores.
 *  6. A full deploy while a run is in progress needs no confirmation and leaves the run on its version.
 *  7. A run is stopped half-way while it holds the lease. The next deploy (a code-only fast deploy, no `--yes`) waits
 *     for the lease, clears what the run left, and succeeds.
 *  8. A deploy that turns the feature off, with runs in progress and no `--yes`, removes the workflow without asking,
 *     ends its runs and removes the feature's tag.
 *  9. Deploy `cc` with the feature off: nothing of the feature is in it. With `..._MAIN_CHECKOUT`, its template equals
 *     the one the CLI of `main` compiles. With `..._CLI_BINARY`, an installed CLI turns the feature on for that stack,
 *     the run of the shipped artifact makes its change, and the installed CLI turns the feature off again.
 * 10. Turn the feature on again on `aa`, start a run, and delete the stack with the run in progress.
 * 11. Delete `bb` and `cc`, and check with AWS that every function, role, log group, bucket and repository is gone.
 *
 * A run takes about 30 minutes and a few cents. The guardrails are those of `source-cli-canary.ts`.
 *
 *   STP_AWS_STAGE_FEATURES_CANARY_DEPLOY=1 STP_AWS_STAGE_FEATURES_CANARY_EXPECTED_ACCOUNT_ID=<12 digits>
 *   STP_AWS_STAGE_FEATURES_CANARY_PROFILE=<name> STP_AWS_STAGE_FEATURES_CANARY_OWNER=<run id>
 *   STP_AWS_STAGE_FEATURES_CANARY_STATE_FILE=<absolute path> [STP_AWS_STAGE_FEATURES_CANARY_REPORT=<absolute path>]
 *   [STP_AWS_STAGE_FEATURES_CANARY_REGION=eu-west-1]
 *   [STP_AWS_STAGE_FEATURES_CANARY_MAIN_CHECKOUT=<root of a checkout of main, installed, dev artifacts built>]
 *   [STP_AWS_STAGE_FEATURES_CANARY_CLI_BINARY=<a release binary with its helper-lambdas folder beside it>]
 *   pnpm --filter @stacktape/cli run test:real-aws-stage-features-canary [-- --cleanup-only]
 */
import {
  CloudFormationClient,
  DeleteStackCommand,
  GetTemplateCommand,
  waitUntilStackDeleteComplete,
  type StackResource
} from '@aws-sdk/client-cloudformation';
import { CloudWatchLogsClient } from '@aws-sdk/client-cloudwatch-logs';
import {
  DeleteRepositoryCommand,
  DescribeRepositoriesCommand,
  ECRClient,
  ListTagsForResourceCommand
} from '@aws-sdk/client-ecr';
import { DescribeRuleCommand, EventBridgeClient, ListTargetsByRuleCommand } from '@aws-sdk/client-eventbridge';
import { GetRoleCommand, IAMClient, SimulatePrincipalPolicyCommand } from '@aws-sdk/client-iam';
import {
  GetAliasCommand,
  GetDurableExecutionCommand,
  GetDurableExecutionHistoryCommand,
  GetFunctionCommand,
  InvokeCommand,
  LambdaClient,
  ListDurableExecutionsByFunctionCommand,
  ListTagsCommand,
  StopDurableExecutionCommand,
  type ExecutionStatus
} from '@aws-sdk/client-lambda';
import {
  DeleteBucketCommand,
  GetBucketPolicyCommand,
  GetBucketTaggingCommand,
  GetObjectCommand,
  HeadBucketCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client
} from '@aws-sdk/client-s3';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { fromIni } from '@aws-sdk/credential-providers';
import { acquireStackLock, STACK_LOCK_S3_KEY } from '@domain-services/stack-operation-lock/lock';
import { EXAMPLE_CALLS } from '@helper-lambdas/exampleInternalWorkflow/contract';
import { createRuntimeRecordStore } from '@helper-lambdas/stage-runtime/record-store';
import { internalWorkflowResourceName, STAGE_CHECK_RESOURCE_NAME } from '@domain-services/stacktape-features/names';
import { STAGE_WRITE_GATE_SID } from '@domain-services/stacktape-features/stage-records';
import { EXAMPLE_TAG_NAME } from '@helper-lambdas/exampleInternalWorkflow/contract';
import {
  STAGE_PROTOCOL_USER_AGENT,
  STAGE_RUNTIME_ENV,
  STAGE_SETTINGS_S3_KEY_PREFIX,
  STAGE_STATE_BACKUP_S3_KEY,
  STAGE_STATE_S3_KEY,
  stageSettingsS3Key
} from '@helper-lambdas/stage-runtime/contracts';
import type { RecordStore } from '@helper-lambdas/stage-runtime/record-store';
import type { StageSettingsRecord } from '@helper-lambdas/stage-runtime/stage-settings';
import type { StageStateRecord } from '@helper-lambdas/stage-runtime/stage-state';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { getGloballyUniqueStackHash } from '@stacktape/naming/stack-identity';
import { outputNames } from '@stacktape/naming/stack-output-names';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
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
import { asError } from './caught-error';

type StageName = 'aa' | 'bb' | 'cc';
type StackState = {
  stackName: string;
  stackId?: string;
  deploymentBucket: string;
  imageRepository: string;
  functionNames: string[];
  roleNames: string[];
  logGroupNames: string[];
};
type State = BaseState & {
  workDirectory?: string;
  /** The empty home the CLI runs with, so that it finds no stored Stacktape login. */
  cliHome?: string;
  /** Recorded before the first deploy of each stack. Names derive from the unique project name. */
  stacks: Record<StageName, StackState>;
};
type Runner = ReturnType<typeof createSourceCliRunner>;
type Clients = {
  cloudFormation: CloudFormationClient;
  ecr: ECRClient;
  events: EventBridgeClient;
  iam: IAMClient;
  lambda: LambdaClient;
  logs: CloudWatchLogsClient;
  s3: S3Client;
  /** Without the marker, as a Stacktape version from before these features sends its requests. */
  s3OfAnOlderCli: S3Client;
  sts: STSClient;
};
type Json = Record<string, unknown>;

const PREFIX = 'STP_AWS_STAGE_FEATURES_CANARY_';
const SCRIPT = 'test:real-aws-stage-features-canary';
const STAGES: StageName[] = ['aa', 'bb', 'cc'];
/**
 * The stage each stack is deployed as. Stack `bb` tries to change a function of stack `aa`, and its name is the start
 * of that stack's name (`…-qq` and `…-qq-zz`): a role that named its resources by a pattern would reach across here.
 * None of the names says whether the stage is production.
 */
const STAGE_NAMES: Record<StageName, string> = { aa: 'qq-zz', bb: 'qq', cc: 'cc' };
const FIXTURE_DIRECTORY = join(CLI_DIRECTORY, '_test-stacks', 'stage-features');
const WORKFLOW = internalWorkflowResourceName('example');
const TARGET = 'target';
const FEATURE_ON = { STP_INTERNAL_EXAMPLE_FEATURE: '1' };
/** Runs stay in progress this long after their change, so a deploy or delete always finds one. */
const LINGER = { STP_INTERNAL_EXAMPLE_LINGER_SECONDS: '900' };
const OPEN_STATUSES = ['RUNNING', 'PAUSING', 'PAUSED'] as ExecutionStatus[];

export const resolveOptions = (env = process.env) =>
  resolveCanaryOptions(env, { prefix: PREFIX, projectPrefix: 'stp-sf-' });

const createClients = ({ profile, region }: CanaryOptions): Clients => {
  const config = { credentials: fromIni({ profile }), region, maxAttempts: 6, ignoreConfiguredEndpointUrls: true };
  return {
    cloudFormation: new CloudFormationClient(config),
    ecr: new ECRClient(config),
    events: new EventBridgeClient(config),
    iam: new IAMClient(config),
    lambda: new LambdaClient(config),
    logs: new CloudWatchLogsClient(config),
    // Marked like the CLI's requests: the bucket of a stack with a feature refuses lock and record writes without it.
    s3: new S3Client({ ...config, customUserAgent: [STAGE_PROTOCOL_USER_AGENT.split('/') as [string, string]] }),
    s3OfAnOlderCli: new S3Client(config),
    sts: new STSClient(config)
  };
};

const stackStateOf = (options: CanaryOptions, stage: StageName): StackState => {
  const stackName = `${options.projectName}-${STAGE_NAMES[stage]}`;
  const stackHash = getGloballyUniqueStackHash({
    region: options.region,
    stackName,
    accountId: options.expectedAccountId
  });
  return {
    stackName,
    deploymentBucket: awsResourceNames.deploymentBucket(stackHash),
    imageRepository: awsResourceNames.deploymentEcrRepo(stackHash),
    // The names the CLI gives the functions, so cleanup can check them even when the stack never listed them.
    functionNames: [
      awsResourceNames.lambda(TARGET, stackName),
      awsResourceNames.lambda(WORKFLOW, stackName),
      awsResourceNames.lambda(STAGE_CHECK_RESOURCE_NAME, stackName),
      awsResourceNames.stpServiceLambda(stackName)
    ],
    roleNames: [],
    logGroupNames: []
  };
};

const bucketExists = (clients: Clients, bucket: string) =>
  clients.s3.send(new HeadBucketCommand({ Bucket: bucket })).then(
    () => true,
    (error: unknown) => {
      if (isMissing(error, ['NotFound', 'NoSuchBucket'])) return false;
      throw error;
    }
  );

const findRepository = (clients: Clients, repositoryName: string) =>
  clients.ecr.send(new DescribeRepositoriesCommand({ repositoryNames: [repositoryName] })).then(
    ({ repositories }) => repositories?.[0],
    (error: unknown) => {
      if (isMissing(error, ['RepositoryNotFoundException'])) return undefined;
      throw error;
    }
  );

const recordOwned = (stack: StackState, resources: StackResource[]) => {
  const physical = (type: string) =>
    resources
      .filter(({ ResourceType }) => ResourceType === type)
      .flatMap(({ PhysicalResourceId }) => PhysicalResourceId ?? []);
  stack.functionNames = [...new Set([...stack.functionNames, ...physical('AWS::Lambda::Function')])];
  stack.roleNames = [...new Set([...stack.roleNames, ...physical('AWS::IAM::Role')])];
  stack.logGroupNames = [...new Set([...stack.logGroupNames, ...physical('AWS::Logs::LogGroup')])];
};

const readObject = async (clients: Clients, bucket: string, key: string) => {
  try {
    const response = await clients.s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    return { etag: response.ETag as string, body: (await response.Body?.transformToString()) ?? '' };
  } catch (error) {
    if (isMissing(error, ['NoSuchKey', 'NoSuchBucket'])) return undefined;
    throw error;
  }
};

const readStageState = async (clients: Clients, bucket: string) => {
  const stored = await readObject(clients, bucket, STAGE_STATE_S3_KEY);
  return stored && (JSON.parse(stored.body) as StageStateRecord);
};

/**
 * The stack's lease, on the canary's own credentials. The same store the functions in the stack use: it reports S3's
 * times with the lock, without which nobody takes a lease over, and it marks its requests like a current CLI.
 */
const leaseStore = (clients: Clients, bucket: string): RecordStore =>
  createRuntimeRecordStore({ s3: clients.s3, bucketName: bucket, s3Key: STACK_LOCK_S3_KEY });

/** What the canary knows about one deployed stack with the feature on. */
type Deployed = {
  stage: StageName;
  stack: StackState;
  stackId: string;
  workflowFunction: string;
  checkFunction: string;
  targetFunction: string;
  targetArn: string;
};

const listRuns = async (clients: Clients, functionName: string, statuses?: ExecutionStatus[]) => {
  const { DurableExecutions = [] } = await clients.lambda
    .send(
      new ListDurableExecutionsByFunctionCommand({
        FunctionName: functionName,
        MaxItems: 100,
        ...(statuses && { Statuses: statuses })
      })
    )
    .catch((error: unknown) => {
      if (isMissing(error, ['ResourceNotFoundException'])) return { DurableExecutions: [] };
      throw error;
    });
  return DurableExecutions;
};

const openRuns = async (clients: Clients, functionName: string) =>
  (await Promise.all(OPEN_STATUSES.map((status) => listRuns(clients, functionName, [status])))).flat();

const drainRuns = async (clients: Clients, functionName: string) => {
  const runs = await openRuns(clients, functionName);
  await Promise.all(
    runs.map(({ DurableExecutionArn }) =>
      clients.lambda.send(new StopDurableExecutionCommand({ DurableExecutionArn })).catch(() => {})
    )
  );
  return runs.length;
};

const until = async <T>(what: string, timeoutMs: number, probe: () => Promise<T | undefined | false>): Promise<T> => {
  const startedAt = Date.now();
  for (;;) {
    const value = await probe();
    if (value) return value;
    assert(
      Date.now() - startedAt < timeoutMs,
      `Timed out after ${Math.round(timeoutMs / 1000)} s waiting for: ${what}.`
    );
    await sleep(3000);
  }
};

/** Invokes the stage check with a tick, as its scheduled rule does, and returns what it answers. */
const invokeCheck = async (clients: Clients, deployed: Deployed) => {
  const configuration = await clients.lambda.send(new GetFunctionCommand({ FunctionName: deployed.checkFunction }));
  const settingsRevision = configuration.Configuration?.Environment?.Variables?.[STAGE_RUNTIME_ENV.settingsRevision];
  assert(settingsRevision, 'The stage check has no settings revision.');
  const response = await clients.lambda.send(
    new InvokeCommand({
      FunctionName: deployed.checkFunction,
      Payload: Buffer.from(
        JSON.stringify({
          stacktapeStageCheck: { stackId: deployed.stackId, settingsRevision, time: new Date().toISOString() }
        })
      )
    })
  );
  assert(!response.FunctionError, `The stage check failed: ${Buffer.from(response.Payload ?? []).toString()}`);
  return JSON.parse(Buffer.from(response.Payload ?? []).toString()) as Json;
};

/**
 * A tick that runs the checks. The example check starts one run, and the tick's answer names it: the check gives the
 * run an ID from its own clock, not from the time in the event.
 */
const tick = async (clients: Clients, deployed: Deployed) => {
  // The example check starts no run while an operation is in flight. The stack's own scheduled tick may have started
  // one a moment ago, so wait for it: the callers expect this tick to start a run.
  await until('the example operation in flight to end', 5 * 60_000, async () => {
    const operation = (await readStageState(clients, deployed.stack.deploymentBucket))?.features.example?.operation;
    return !operation || Date.parse(operation.dueBy) <= Date.now();
  });
  // One tick a second at most: the example run's ID has the second in it.
  await sleep(1100);
  const result = await invokeCheck(clients, deployed);
  assert(result.status === 'ran', `The stage check did not run: ${JSON.stringify(result)}`);
  const [started] = result.runsStarted as { runId: string }[];
  assert(started, `The stage check started no run: ${JSON.stringify(result)}`);
  return { result, runId: started.runId };
};

/** A tick that must be dropped, for the reason given: the checks do not run and nothing is started. */
const droppedTick = async (clients: Clients, deployed: Deployed, reason: string) => {
  const result = await invokeCheck(clients, deployed);
  assert(
    result.status === 'dropped' && result.reason === reason,
    `The stage check was not dropped as "${reason}": ${JSON.stringify(result)}`
  );
  return result;
};

/**
 * A tick while the stage is paused, for the reason given: the checks that work while paused run (`whilePaused`), and
 * nothing is started.
 */
const pausedTick = async (clients: Clients, deployed: Deployed, paused: string) => {
  const result = await invokeCheck(clients, deployed);
  assert(
    result.status === 'ran' && result.paused === paused && !(result.runsStarted as unknown[]).length,
    `The stage check did not run paused as "${paused}" without starting a run: ${JSON.stringify(result)}`
  );
  return result;
};

/** Starts a run of the example workflow directly, as anyone who may invoke the function can. */
const startRunDirectly = async (clients: Clients, deployed: Deployed, runId: string) => {
  const generation = (await readStageState(clients, deployed.stack.deploymentBucket))!.generation;
  await clients.lambda.send(
    new InvokeCommand({
      FunctionName: `${deployed.workflowFunction}:${awsResourceNames.lambdaStpAlias()}`,
      InvocationType: 'Event',
      DurableExecutionName: runId,
      Payload: Buffer.from(JSON.stringify({ action: 'touch', authorizedBy: { generation } }))
    })
  );
  return findRun(clients, deployed, runId);
};

const findRun = (clients: Clients, deployed: Deployed, runId: string) =>
  until(`run ${runId} to be listed`, 60_000, async () =>
    (await listRuns(clients, deployed.workflowFunction)).find(
      ({ DurableExecutionName }) => DurableExecutionName === runId
    )
  );

const runResult = async (clients: Clients, runArn: string) => {
  const run = await clients.lambda.send(
    new GetDurableExecutionCommand({ DurableExecutionArn: runArn, IncludeExecutionData: true })
  );
  return { status: run.Status, result: run.Result ? (JSON.parse(run.Result) as Json) : undefined };
};

const stepNames = async (clients: Clients, runArn: string) => {
  const { Events = [] } = await clients.lambda.send(
    new GetDurableExecutionHistoryCommand({ DurableExecutionArn: runArn, MaxItems: 200 })
  );
  return Events.flatMap(({ Name }) => (Name ? [Name] : []));
};

const touchTag = async (clients: Clients, functionArn: string) =>
  (await clients.lambda.send(new ListTagsCommand({ Resource: functionArn }))).Tags?.[EXAMPLE_TAG_NAME];

const cliText = (records: unknown) => JSON.stringify(records);

const stackInfoOf = async (clients: Clients, stackName: string) => {
  const stack = await describeStack(clients.cloudFormation, stackName);
  const raw = stack?.Outputs?.find(({ OutputKey }) => OutputKey === outputNames.stackInfoMap())?.OutputValue;
  assert(raw, `${stackName} has no stack info output.`);
  return JSON.parse(raw) as { metadata: Json; resources: Record<string, { resourceType: string; outputs?: Json }> };
};

const deployedTemplateOf = async (clients: Clients, stackName: string) => {
  const { TemplateBody } = await clients.cloudFormation.send(
    new GetTemplateCommand({ StackName: stackName, TemplateStage: 'Original' })
  );
  assert(TemplateBody, `${stackName} has no template.`);
  return (TemplateBody.trim().startsWith('{') ? JSON.parse(TemplateBody) : parseYaml(TemplateBody)) as {
    Resources: Record<string, { Type: string; Properties?: Json }>;
  };
};

/** The logical IDs and the stack info metadata a feature adds. A stack without a feature must have none of them. */
const featureTraces = (
  template: { Resources: Record<string, unknown> },
  stackInfo?: { metadata: Json; resources: Record<string, unknown> }
) => [
  ...Object.keys(template.Resources).filter((logicalId) => /^Stp(Example|StageCheck)/.test(logicalId)),
  ...(JSON.stringify(template).includes(STAGE_RUNTIME_ENV.settingsRevision) ? ['settings revision variable'] : []),
  ...(stackInfo?.metadata.stageSettingsRevision ? ['stageSettingsRevision metadata'] : []),
  ...Object.keys(stackInfo?.resources ?? {}).filter((name) => name.startsWith('stp_'))
];

/**
 * The environment of a CLI that must not find a stored Stacktape login: an empty home, and the developer's AWS profile
 * files. The CLI then works without the Console, on local AWS credentials.
 */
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
  runner: Runner;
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
    // Open runs are stopped with direct AWS calls first, so recovery works even when the CLI is what failed.
    verification.runsStopped = await drainRuns(clients, awsResourceNames.lambda(WORKFLOW, stackName));
    if (stack.StackStatus === 'DELETE_IN_PROGRESS') {
      // A delete that is already running is only waited for.
      verification.deletedBy = 'a delete that was already in progress';
    } else {
      try {
        await runner.run({
          args: [
            'delete',
            ...(state.workDirectory ? ['--configPath', join(state.workDirectory, 'stacktape.yml')] : []),
            '--projectName',
            options.projectName,
            '--stage',
            STAGE_NAMES[stage],
            '--region',
            options.region,
            '--profile',
            options.profile,
            '--autoConfirmOperation'
          ],
          fixture: withoutConsole(home),
          invocationId: `stage-features-canary-cleanup-${stage}-${Date.now()}`
        });
        verification.deletedBy = 'stacktape delete';
      } catch (cliError) {
        console.warn(`Stacktape delete failed; deleting the owned stack directly. ${String(cliError).slice(0, 600)}`);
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
  Object.assign(verification, await verifyStackGone({ clients, options, stackState }));
  return verification;
};

/** Checks with AWS that nothing of a stack is left, and removes the log groups and stores a failed deploy can leave. */
const verifyStackGone = async ({
  clients,
  options,
  stackState
}: {
  clients: Clients;
  options: CanaryOptions;
  stackState: StackState;
}) => {
  const { stackName } = stackState;
  assert(!(await describeStack(clients.cloudFormation, stackName)), `${stackName} still exists.`);
  const functionGone = (name: string) =>
    gone(() => clients.lambda.send(new GetFunctionCommand({ FunctionName: name })), ['ResourceNotFoundException']);
  // Lambda deletes a durable function asynchronously: it stays in `Deleting` for a few minutes after the stack is gone.
  const deadline = Date.now() + 10 * 60_000;
  for (const name of stackState.functionNames) {
    while (Date.now() < deadline && !(await functionGone(name))) await sleep(15_000);
  }
  const leftovers: string[] = [];
  for (const name of stackState.functionNames) {
    if (!(await functionGone(name))) leftovers.push(`function ${name}`);
  }
  for (const name of stackState.roleNames) {
    const roleGone = await gone(
      () => clients.iam.send(new GetRoleCommand({ RoleName: name })),
      ['NoSuchEntityException', 'NoSuchEntity']
    );
    if (!roleGone) leftovers.push(`role ${name}`);
  }
  assert(leftovers.length === 0, `Deleting ${stackName} left owned resources: ${leftovers.join(', ')}.`);
  const result: Json = {
    absent: { functions: stackState.functionNames.length, roles: stackState.roleNames.length },
    logGroups: await deleteLogGroups(clients.logs, [
      ...stackState.logGroupNames,
      ...stackState.functionNames.map((name) => `/aws/lambda/${name}`)
    ])
  };
  const bucket = stackState.deploymentBucket;
  if (await bucketExists(clients, bucket)) {
    const { TagSet } = await clients.s3.send(new GetBucketTaggingCommand({ Bucket: bucket }));
    const owner = TagSet?.find(({ Key }) => Key === OWNER_TAG)?.Value;
    assert(owner === options.owner, `Refusing to delete bucket ${bucket}: its owner tag is ${owner ?? 'missing'}.`);
    await emptyBucket(clients.s3, bucket);
    await clients.s3.send(new DeleteBucketCommand({ Bucket: bucket }));
    result.deploymentBucketDeleted = bucket;
  }
  assert(!(await bucketExists(clients, bucket)), `The deployment bucket ${bucket} still exists.`);
  const repository = await findRepository(clients, stackState.imageRepository);
  if (repository) {
    const { tags } = await clients.ecr.send(new ListTagsForResourceCommand({ resourceArn: repository.repositoryArn }));
    const owner = tags?.find(({ Key }) => Key === OWNER_TAG)?.Value;
    assert(owner === options.owner, `Refusing to delete repository ${stackState.imageRepository}: owner ${owner}.`);
    await clients.ecr.send(new DeleteRepositoryCommand({ repositoryName: stackState.imageRepository, force: true }));
    result.imageRepositoryDeleted = stackState.imageRepository;
  }
  assert(!(await findRepository(clients, stackState.imageRepository)), 'The image repository still exists.');
  result.artifactStores = 'absent';
  return result;
};

const cleanup = async (clients: Clients, options: CanaryOptions, runner: Runner) => {
  const state = await readState<State>(options, `${options.projectName}-${STAGE_NAMES.aa}`);
  assert(
    state.region === options.region,
    `The state file is for region ${state.region}, not ${options.region}. Run the cleanup with ${PREFIX}REGION=${state.region}.`
  );
  const verification: Json = {};
  const failures: string[] = [];
  // A home of its own: the run's home may be gone when the cleanup runs later, on its own.
  const home = await mkdtemp(join(tmpdir(), 'stp-stage-features-canary-home-'));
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

/** Runs the CLI of a checkout from its sources, without the Console and without the example feature. */
const runCheckoutCli = async ({
  checkout,
  options,
  home,
  args
}: {
  checkout: string;
  options: CanaryOptions;
  home: string;
  args: string[];
}) => {
  const env: Environment = {
    ...process.env,
    ...withoutConsole(home),
    AWS_PROFILE: options.profile,
    AWS_SDK_LOAD_CONFIG: '1',
    STP_DISABLE_TELEMETRY: '1'
  };
  for (const name of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'STACKTAPE_API_KEY']) {
    delete env[name];
  }
  for (const name of Object.keys(FEATURE_ON)) delete env[name];
  const child = Bun.spawn({
    cmd: [
      'pnpm',
      'dev:cli',
      ...args,
      '--projectName',
      options.projectName,
      '--region',
      options.region,
      '--profile',
      options.profile,
      '--agent'
    ],
    cwd: checkout,
    env,
    stdout: 'pipe',
    stderr: 'pipe'
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited
  ]);
  return { stdout, stderr, exitCode };
};

/** Compiles the fixture's template with the CLI of another checkout, for the comparison with `main`. */
const synthWith = async ({
  checkout,
  options,
  configPath,
  stage,
  outFile,
  home
}: {
  checkout: string;
  options: CanaryOptions;
  configPath: string;
  stage: StageName;
  outFile: string;
  home: string;
}) => {
  const { stdout, stderr, exitCode } = await runCheckoutCli({
    checkout,
    options,
    home,
    args: ['synth', '--configPath', configPath, '--stage', STAGE_NAMES[stage], '--outFile', outFile]
  });
  assert(exitCode === 0, `synth in ${checkout} failed (${exitCode}): ${stdout.slice(-800)}\n${stderr.slice(-800)}`);
  const manifest = JSON.parse(
    await readFile(join(checkout, 'apps/cli/__stacktape-dist/dev/helper-lambdas/manifest.json'), 'utf8')
  ) as Record<string, string>;
  // A helper function's digest depends on the folder it was built in, so each checkout has its own.
  let text = await readFile(outFile, 'utf8');
  for (const [name, fileName] of Object.entries(manifest)) {
    const digest = fileName.slice(name.length + 1, -'.zip'.length);
    text = text.replaceAll(digest, `<digest of ${name}>`);
  }
  return text;
};

/**
 * Runs an installed CLI: the release binary with its helper functions beside it. It gets an empty home, so it finds
 * no stored Stacktape login and works without an account, and the developer's AWS profile files.
 */
const runInstalledCli = async ({
  binary,
  home,
  options,
  args,
  fixture = {}
}: {
  binary: string;
  home: string;
  options: CanaryOptions;
  args: string[];
  fixture?: Environment;
}) => {
  const env: Environment = {
    ...process.env,
    ...withoutConsole(home),
    AWS_PROFILE: options.profile,
    AWS_DEFAULT_PROFILE: options.profile,
    AWS_SDK_LOAD_CONFIG: '1',
    AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: 'true',
    STP_DISABLE_TELEMETRY: '1',
    ...fixture
  };
  for (const name of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'STACKTAPE_API_KEY']) {
    delete env[name];
  }
  const child = Bun.spawn({ cmd: [binary, ...args, '--agent'], cwd: home, env, stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited
  ]);
  assert(
    exitCode === 0,
    `The installed CLI failed (${exitCode}) on ${args[0]}: ${stdout.trim().slice(-1200)}\n${stderr.trim().slice(-600)}`
  );
};

export const runStageFeaturesCanary = async ({ cleanupOnly = false }: { cleanupOnly?: boolean } = {}) => {
  const options = resolveOptions();
  const mainCheckout = process.env[`${PREFIX}MAIN_CHECKOUT`]?.trim() || undefined;
  const installedCli = process.env[`${PREFIX}CLI_BINARY`]?.trim() || undefined;
  const clients = createClients(options);
  const runner = createSourceCliRunner(options, `${PREFIX}OWNER`);
  const report: Json = {
    kind: 'stacktape-stage-features-canary',
    startedAt: new Date().toISOString(),
    region: options.region,
    projectName: options.projectName,
    owner: options.owner,
    steps: {}
  };
  const steps = report.steps as Json;
  const writeReport = () =>
    options.reportFile ? writeFile(options.reportFile, `${JSON.stringify(report, null, 2)}\n`) : Promise.resolve();
  // For working on one step: `..._SKIP=3,4,5b,5c` leaves out the steps whose numbers are listed. A full run skips none.
  const skipped = new Set((process.env[`${PREFIX}SKIP`] ?? '').split(',').filter(Boolean));
  /** `optionalStep` skips every step 5 when step 5a, which deploys stage b, is skipped. */
  const STAGE_B_SKIPPED = 'Step 5a, which deploys stage b, was skipped.';
  const optionalStep = async (name: string, body: () => Promise<unknown>) => {
    // Steps 5b and 5c work on stage b, which step 5a deploys.
    if (skipped.has(name.split(' ')[0]!) || (name.startsWith('5') && skipped.has('5a'))) {
      steps[name] = { skipped: true };
      return;
    }
    await step(name, body);
  };
  const step = async <T>(name: string, body: () => Promise<T>): Promise<T> => {
    const startedAt = Date.now();
    console.info(`[stage-features] ${name}`);
    try {
      const value = await body();
      steps[name] = { ...(isRecord(value) ? value : {}), seconds: Math.round((Date.now() - startedAt) / 1000) };
      await writeReport();
      return value;
    } catch (error) {
      steps[name] = { failed: String(error).slice(0, 1500), seconds: Math.round((Date.now() - startedAt) / 1000) };
      await writeReport();
      throw error;
    }
  };
  let deployAttempted = false;
  let bodyError: Error | undefined;
  let cleanupError: Error | undefined;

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
    const run = options.owner.replace(/[^\w-]/g, '-').slice(0, 24);
    const state: State = {
      accountId: options.expectedAccountId,
      region: options.region,
      projectName: options.projectName,
      stage: 'aa',
      stackName: `${options.projectName}-${STAGE_NAMES.aa}`,
      owner: options.owner,
      awsAccountName: 'local credentials',
      stacks: Object.fromEntries(STAGES.map((stage) => [stage, stackStateOf(options, stage)])) as State['stacks']
    };
    for (const stackState of Object.values(state.stacks)) {
      assert(
        !(await describeStack(clients.cloudFormation, stackState.stackName)),
        `Refusing to mutate existing stack ${stackState.stackName}.`
      );
      // The CLI creates these before the stack. They must not exist yet, so what cleanup finds was created by this run.
      assert(!(await bucketExists(clients, stackState.deploymentBucket)), `${stackState.deploymentBucket} exists.`);
      assert(!(await findRepository(clients, stackState.imageRepository)), `${stackState.imageRepository} exists.`);
    }
    state.workDirectory = await mkdtemp(join(tmpdir(), 'stp-stage-features-canary-'));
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
    const setRelease = async (release: string) => {
      const path = join(state.workDirectory!, 'src', 'target.mjs');
      await writeFile(
        path,
        (await readFile(path, 'utf8')).replace(/const RELEASE = '[^']*';/, `const RELEASE = '${release}';`)
      );
    };

    const cliHome = await mkdtemp(join(tmpdir(), 'stp-stage-features-canary-home-'));
    state.cliHome = cliHome;
    await writeState(options, state);
    let invocations = 0;
    const cli = (
      command: string,
      stage: StageName,
      { fixture = {}, confirm = false, args = [] }: { fixture?: Environment; confirm?: boolean; args?: string[] } = {}
    ) =>
      runner.run({
        args: [
          command,
          ...(command.startsWith('workflow:') ? [] : ['--configPath', configPath]),
          '--projectName',
          options.projectName,
          '--stage',
          STAGE_NAMES[stage],
          '--region',
          options.region,
          '--profile',
          options.profile,
          ...args,
          ...(confirm ? ['--autoConfirmOperation'] : [])
        ],
        fixture: { ...withoutConsole(cliHome), ...fixture },
        invocationId: `stage-features-canary-${command.replace(':', '-')}-${stage}-${run}-${++invocations}`
      });
    /** Fails unless the command is refused, and returns the refusal. */
    const refused = async (command: string, stage: StageName, args: string[]) => {
      try {
        await cli(command, stage, { args });
      } catch (error) {
        return String(error);
      }
      throw new Error(`${command} ${args.join(' ')} succeeded but must be refused.`);
    };
    const describeDeployed = async (stage: StageName): Promise<Deployed> => {
      const stackState = state.stacks[stage];
      const stack = await describeStack(clients.cloudFormation, stackState.stackName);
      assert(stack?.StackId, `${stackState.stackName} does not exist after the deploy.`);
      assertOwned(stack, options.owner);
      stackState.stackId = stack.StackId;
      recordOwned(stackState, await readStackResources(clients.cloudFormation, stackState.stackName));
      await writeState(options, state);
      const targetFunction = awsResourceNames.lambda(TARGET, stackState.stackName);
      return {
        stage,
        stack: stackState,
        stackId: stack.StackId,
        workflowFunction: awsResourceNames.lambda(WORKFLOW, stackState.stackName),
        checkFunction: awsResourceNames.lambda(STAGE_CHECK_RESOURCE_NAME, stackState.stackName),
        targetFunction,
        targetArn: `arn:aws:lambda:${options.region}:${options.expectedAccountId}:function:${targetFunction}`
      };
    };

    deployAttempted = true;

    // 1. Deploy stage a with the feature on.
    const a = await step('1 deploy stage a with the feature', async () => {
      await cli('deploy', 'aa', { fixture: { ...FEATURE_ON, ...LINGER }, confirm: true });
      const deployed = await describeDeployed('aa');
      const workflow = await clients.lambda.send(new GetFunctionCommand({ FunctionName: deployed.workflowFunction }));
      assert(workflow.Configuration?.DurableConfig, 'The workflow function has no DurableConfig.');
      assert(workflow.Configuration.Runtime === 'nodejs22.x', `Unexpected runtime ${workflow.Configuration.Runtime}.`);
      const alias = await clients.lambda.send(
        new GetAliasCommand({ FunctionName: deployed.workflowFunction, Name: awsResourceNames.lambdaStpAlias() })
      );
      assert(/^\d+$/.test(alias.FunctionVersion ?? ''), `The alias serves ${alias.FunctionVersion}, not a version.`);
      await clients.lambda.send(new GetFunctionCommand({ FunctionName: deployed.checkFunction }));
      const resources = await readStackResources(clients.cloudFormation, deployed.stack.stackName);
      const ruleName = resources.find(
        ({ LogicalResourceId }) => LogicalResourceId === cfLogicalNames.stageCheckScheduleRule()
      )?.PhysicalResourceId;
      assert(ruleName, 'The stage check rule is not in the stack.');
      const rule = await clients.events.send(new DescribeRuleCommand({ Name: ruleName }));
      assert(rule.State === 'ENABLED' && rule.ScheduleExpression === 'rate(5 minutes)', 'Unexpected rule.');
      const { Targets = [] } = await clients.events.send(new ListTargetsByRuleCommand({ Rule: ruleName }));
      assert(Targets.length === 1 && Targets[0]!.Arn?.endsWith(deployed.checkFunction), 'Unexpected rule target.');
      assert(
        resources.some(
          ({ LogicalResourceId }) => LogicalResourceId === cfLogicalNames.stageCheckScheduleRulePermission()
        ),
        'The rule has no invoke permission in the stack.'
      );
      const stackInfo = await stackInfoOf(clients, deployed.stack.stackName);
      const entry = stackInfo.resources[WORKFLOW];
      assert(entry?.resourceType === 'durable-workflow', `The stack info has no durable workflow named ${WORKFLOW}.`);
      assert(entry.outputs?.stacktapeFeature === 'example', 'The stack info marker is missing.');
      assert(entry.outputs.functionName === deployed.workflowFunction, 'The stack info names another function.');
      const revision = stackInfo.metadata.stageSettingsRevision as { value?: string } | undefined;
      assert(revision?.value, 'The stack info has no settings revision.');
      const settingsObject = await readObject(
        clients,
        deployed.stack.deploymentBucket,
        stageSettingsS3Key(revision.value)
      );
      assert(settingsObject, 'The settings record of the deployed revision is not in the bucket.');
      const settings = JSON.parse(settingsObject.body) as StageSettingsRecord;
      assert(settings.revision === revision.value && settings.features.example, 'Unexpected settings record.');
      // The stage is called `aa`: nothing says it is not production, so it counts as production.
      assert(
        settings.stageType.type === 'production' &&
          settings.stageType.source === 'unknown-name' &&
          settings.stageType.positivelyNonProduction === false,
        `Unexpected stage type ${JSON.stringify(settings.stageType)}.`
      );
      const stateRecord = await readStageState(clients, deployed.stack.deploymentBucket);
      assert(stateRecord?.formatVersion === 1, 'The state record is not in the bucket.');
      assert(
        stateRecord.settingsRevision === revision.value,
        'The state record does not name the deployed release as the one in effect.'
      );
      assert(
        await readObject(clients, deployed.stack.deploymentBucket, STAGE_STATE_BACKUP_S3_KEY),
        'The copy of the state record is not in the bucket.'
      );
      // The check may not invoke the stack's service function, which can change resources of any stack.
      const callerIdentity = await clients.sts.send(new GetCallerIdentityCommand({}));
      const partition = callerIdentity.Arn!.split(':')[1];
      const functionArn = (name: string) =>
        `arn:${partition}:lambda:${options.region}:${options.expectedAccountId}:function:${name}`;
      const mayInvoke = async (resourceArn: string) => {
        const { EvaluationResults = [] } = await clients.iam.send(
          new SimulatePrincipalPolicyCommand({
            PolicySourceArn: `arn:${partition}:iam::${options.expectedAccountId}:role/${awsResourceNames.lambdaRole(deployed.stack.stackName, options.region, STAGE_CHECK_RESOURCE_NAME, 'function')}`,
            ActionNames: ['lambda:InvokeFunction'],
            ResourceArns: [resourceArn]
          })
        );
        return EvaluationResults.map(({ EvalDecision }) => EvalDecision).join(',');
      };
      const invokeDecisions = {
        workflowAlias: await mayInvoke(
          `${functionArn(deployed.workflowFunction)}:${awsResourceNames.lambdaStpAlias()}`
        ),
        serviceFunction: await mayInvoke(functionArn(awsResourceNames.stpServiceLambda(deployed.stack.stackName))),
        userFunction: await mayInvoke(functionArn(deployed.targetFunction))
      };
      assert(
        invokeDecisions.workflowAlias === 'allowed' &&
          invokeDecisions.serviceFunction === 'implicitDeny' &&
          invokeDecisions.userFunction === 'implicitDeny',
        `The stage check's role may invoke something else than the internal workflow: ${JSON.stringify(invokeDecisions)}`
      );
      steps.stageCheckMayInvoke = invokeDecisions;
      // A Stacktape version from before these features cannot start an operation on this stack: its first write, of
      // the stack's lock, is refused. The condition can never hold, so neither request writes anything.
      const lockWrite = (s3: S3Client) =>
        s3
          .send(
            new PutObjectCommand({
              Bucket: deployed.stack.deploymentBucket,
              Key: STACK_LOCK_S3_KEY,
              Body: '{}',
              IfMatch: '"00000000000000000000000000000000"'
            })
          )
          .then(
            () => 'written',
            (error: unknown) => (error as { name?: string }).name ?? 'Error'
          );
      const [withoutMarker, withMarker] = [await lockWrite(clients.s3OfAnOlderCli), await lockWrite(clients.s3)];
      assert(withoutMarker === 'AccessDenied', `A lock write without the marker ended as ${withoutMarker}.`);
      assert(withMarker === 'PreconditionFailed', `A lock write with the marker ended as ${withMarker}.`);
      steps.olderCliLockWrite = { withoutMarker, withMarker };
      steps.resources = resources.map(({ LogicalResourceId, ResourceType }) => `${LogicalResourceId} ${ResourceType}`);
      // The run is meant to work without the Console: the service function then has no Stacktape API endpoint.
      const service = await clients.lambda.send(
        new GetFunctionCommand({ FunctionName: awsResourceNames.stpServiceLambda(deployed.stack.stackName) })
      );
      assert(
        !service.Configuration?.Environment?.Variables?.STACKTAPE_TRPC_API_ENDPOINT,
        'The CLI deployed through the Stacktape Console. The scenario must leave nothing there.'
      );
      return deployed;
    });

    // Stage b is deployed now, so the wait for stage a's first scheduled tick overlaps it.
    const skipsStageB = skipped.has('5a');
    const b = skipsStageB
      ? undefined
      : await step('5a deploy stage b, told to tag stage a', async () => {
          await cli('deploy', 'bb', {
            fixture: { ...FEATURE_ON, STP_INTERNAL_EXAMPLE_TARGET_FUNCTION: a.targetFunction },
            confirm: true
          });
          const deployed = await describeDeployed('bb');
          const settingsRevision = (await stackInfoOf(clients, deployed.stack.stackName)).metadata
            .stageSettingsRevision as { value: string };
          const settings = JSON.parse(
            (await readObject(clients, deployed.stack.deploymentBucket, stageSettingsS3Key(settingsRevision.value)))!
              .body
          ) as StageSettingsRecord;
          assert(
            (settings.features.example as { targetFunctionArn?: string }).targetFunctionArn === a.targetArn,
            "Stage b's settings do not name stage a's function."
          );
          return deployed;
        });

    // 5. Stage b's workflow is refused on stage a's function, and the check reports it once.
    await optionalStep('5b the role is refused on a function of another stack', async () => {
      if (!b) throw new Error(STAGE_B_SKIPPED);
      const { runId } = await tick(clients, b);
      const listed = await findRun(clients, b, runId);
      const ended = await until("stage b's run to end", 2 * 60_000, async () => {
        const current = await runResult(clients, listed.DurableExecutionArn!);
        return current.status === 'SUCCEEDED' ? current : undefined;
      });
      // Each of the three calls is allowed by another kind of statement of the role: the function's ARN attribute,
      // an ARN written out with its name, and this stack's tag. Stack b's name is the start of stack a's name.
      assert(
        ended.result?.outcome === 'failed' &&
          /AccessDenied/.test(String(ended.result.error)) &&
          JSON.stringify(ended.result.refused) === JSON.stringify(EXAMPLE_CALLS),
        `Stage b's run was not refused by AWS on every call: ${JSON.stringify(ended.result)}`
      );
      assert(
        a.stack.stackName.startsWith(`${b.stack.stackName}-`) && a.targetFunction.startsWith(b.stack.stackName),
        'The two stacks do not have names of which one starts with the other.'
      );
      // Stage a's function carries a tag only if stage a's own run put it there.
      const tagOnA = await touchTag(clients, a.targetArn);
      const ownTouch = (await readStageState(clients, a.stack.deploymentBucket))?.features.example?.data?.lastTouchedAt;
      assert(!tagOnA || tagOnA === ownTouch, "Stage b changed stage a's function.");
      const failed = (await readStageState(clients, b.stack.deploymentBucket))!.features.example!;
      assert(failed.failure && !failed.operation, 'The failure is not in the state record.');

      // The next tick reports the failure, unless stage b's own scheduled tick already did. Either way one alert is
      // out afterwards. The tick also starts another run, which fails the same way.
      const reporting = await tick(clients, b);
      assert(
        !(reporting.result.alertsNotSent as unknown[]).length,
        `Alert not sent: ${JSON.stringify(reporting.result)}`
      );
      const alerted = (await readStageState(clients, b.stack.deploymentBucket))!.alerts?.example;
      assert(alerted, `No alert is recorded after a failed run: ${JSON.stringify(reporting.result)}`);
      // No Console in this scenario, so the alert stays in the state record. With the Console, the check reports it
      // there itself; it has no permission to invoke the stack's service function (step 1).
      assert(alerted.reason === 'failed', `Unexpected alert ${JSON.stringify(alerted)}.`);
      const second = await findRun(clients, b, reporting.runId);
      await until(
        "stage b's second run to end",
        2 * 60_000,
        async () => (await runResult(clients, second.DurableExecutionArn!)).status === 'SUCCEEDED'
      );
      const again = await tick(clients, b);
      assert(
        (again.result.alerts as unknown[]).length === 0,
        'A second failure of the same kind raised a second alert.'
      );
      const stillAlerted = (await readStageState(clients, b.stack.deploymentBucket))!.alerts?.example;
      assert(
        stillAlerted?.raisedAt === alerted.raisedAt && stillAlerted.operationId === alerted.operationId,
        'The alert changed although the problem is the same.'
      );
      return { error: ended.result.error, alertRaisedAt: alerted.raisedAt, alertRaisedOnce: true };
    });

    // A rollback restores a template that names an earlier settings revision. Its record must still be there.
    await optionalStep('5c a rollback goes back to the settings of the release it restores', async () => {
      if (!b) throw new Error(STAGE_B_SKIPPED);
      const revisionOf = async () =>
        ((await stackInfoOf(clients, b.stack.stackName)).metadata.stageSettingsRevision as { value: string }).value;
      const functionRevision = async () =>
        (await clients.lambda.send(new GetFunctionCommand({ FunctionName: b.checkFunction }))).Configuration
          ?.Environment?.Variables?.[STAGE_RUNTIME_ENV.settingsRevision];
      const first = await revisionOf();
      const generationBefore = (await readStageState(clients, b.stack.deploymentBucket))!.generation;
      const fixture = { ...FEATURE_ON, STP_INTERNAL_EXAMPLE_TARGET_FUNCTION: a.targetFunction };
      await cli('deploy', 'bb', { fixture: { ...fixture, STP_INTERNAL_EXAMPLE_LINGER_SECONDS: '5' } });
      const second = await revisionOf();
      assert(second !== first && (await functionRevision()) === second, 'The deploy did not change the revision.');
      const inEffect = async () => (await readStageState(clients, b.stack.deploymentBucket))!.settingsRevision;
      assert((await inEffect()) === second, 'The state record does not name the deployed release.');
      await cli('rollback', 'bb', { fixture });
      assert((await revisionOf()) === first, 'The stack info does not name the restored revision.');
      assert((await functionRevision()) === first, 'The stage check does not use the restored revision.');
      assert((await inEffect()) === first, 'The state record does not name the restored release.');
      // The tick reads the settings of the restored revision. Without that record, or with another release named in
      // the state record, it would be dropped.
      const restored = await tick(clients, b);
      assert(
        restored.result.status === 'ran',
        `The tick after the rollback was dropped: ${JSON.stringify(restored.result)}`
      );
      const generationAfter = (await readStageState(clients, b.stack.deploymentBucket))!.generation;
      assert(generationAfter === generationBefore + 2, `Generation ${generationBefore} -> ${generationAfter}, not +2.`);
      return { firstRevision: first, secondRevision: second, generation: generationAfter };
    });

    // A Stacktape version from before these features would deploy over a stage without bringing back what a feature
    // changed. It is stopped at its first write, before it reaches CloudFormation.
    if (mainCheckout) {
      await optionalStep('5d an older Stacktape cannot start a deploy of a stack with a feature', async () => {
        if (!b) throw new Error(STAGE_B_SKIPPED);
        const describe = async () => {
          const stack = await describeStack(clients.cloudFormation, b.stack.stackName);
          return { status: stack?.StackStatus, updatedAt: stack?.LastUpdatedTime?.toISOString() };
        };
        const before = await describe();
        const { stdout, stderr, exitCode } = await runCheckoutCli({
          checkout: mainCheckout,
          options,
          home: cliHome,
          args: ['deploy', '--configPath', configPath, '--stage', STAGE_NAMES.bb, '--autoConfirmOperation']
        });
        const output = `${stdout}\n${stderr}`;
        assert(exitCode !== 0, `The deploy of the older version succeeded: ${output.slice(-600)}`);
        const refusal = /access ?denied|not authorized|explicit deny/iu.exec(output)?.[0];
        assert(refusal, `The older version failed for another reason: ${output.slice(-900)}`);
        // What the user of the older version reads, without the account's identifiers.
        const message = (/[^\n]*(?:access ?denied|not authorized|explicit deny)[^\n]*/iu.exec(output)?.[0] ?? '')
          .replaceAll(/\d{12}/gu, '<account>')
          .replaceAll(/arn:[^\s"',]+/gu, '<arn>')
          .slice(0, 400);
        const after = await describe();
        assert(
          JSON.stringify(after) === JSON.stringify(before),
          `The older version changed the stack: ${JSON.stringify({ before, after })}`
        );
        const stillThere = await stackInfoOf(clients, b.stack.stackName);
        assert(stillThere.resources[WORKFLOW], 'The workflow is gone after the refused deploy.');
        return { exitCode, refusal, message, stackStatus: after.status };
      });
    }

    // 2. The rule runs the check, which starts a run, which tags the function.
    await step('2 the scheduled check starts a run', async () => {
      const first = await until('a run started by the scheduled rule', 8 * 60_000, async () =>
        (await listRuns(clients, a.workflowFunction)).at(-1)
      );
      const stateRecord = await until('the run to record its change', 2 * 60_000, async () => {
        const [failed] = await listRuns(clients, a.workflowFunction, ['FAILED']);
        if (failed) {
          const { Error: runError } = await clients.lambda.send(
            new GetDurableExecutionCommand({ DurableExecutionArn: failed.DurableExecutionArn })
          );
          throw new Error(`The example run failed: ${runError?.ErrorType}: ${runError?.ErrorMessage}`);
        }
        // A run that ended without making its change says why in its result.
        const runOutcome = await runResult(clients, first.DurableExecutionArn!);
        assert(
          runOutcome.status !== 'SUCCEEDED' || runOutcome.result?.outcome === 'touched',
          `The scheduled run did not make its change: ${JSON.stringify(runOutcome.result)}`
        );
        const record = await readStageState(clients, a.stack.deploymentBucket);
        return record?.features.example?.data?.touches ? record : undefined;
      });
      const tag = await touchTag(clients, a.targetArn);
      assert(tag, 'The function does not carry the example tag.');
      assert(stateRecord.features.example?.phase === 'idle' && !stateRecord.features.example.operation, 'Bad state.');
      return { runId: first.DurableExecutionName, tag, touches: stateRecord.features.example?.data?.touches };
    });

    // 3. The generic workflow commands refuse the internal workflow.
    await optionalStep('3 workflow commands refuse the internal workflow', async () => {
      const refusals: Json = {};
      for (const [command, args] of [
        ['workflow:start', ['--payload', '{"action":"touch"}']],
        ['workflow:stop', ['--runId', 'anything']],
        ['workflow:resume', ['--runId', 'anything']],
        ['workflow:rerun', ['--runId', 'anything']],
        ['workflow:approve', ['--runId', 'anything']],
        ['workflow:reject', ['--runId', 'anything']]
      ] as const) {
        const refusal = await refused(command, 'aa', ['--resourceName', WORKFLOW, ...args]);
        assert(refusal.includes('WORKFLOW_MANAGED_BY_STACKTAPE'), `${command} failed for another reason: ${refusal}`);
        refusals[command] = 'refused';
      }
      const { result } = await cli('workflow:runs', 'aa', { args: ['--resourceName', WORKFLOW] });
      const runs = isRecord(result.data) && isRecord(result.data.result) ? result.data.result.runs : undefined;
      assert(Array.isArray(runs) && runs.length >= 1, 'workflow runs did not list the internal runs.');
      return { ...refusals, runsListed: runs.length };
    });

    // 4. The lease, held from outside as a deploy holds it.
    await optionalStep('4 a run backs off while the lease is held, and waits when it is given back', async () => {
      const store = leaseStore(clients, a.stack.deploymentBucket);
      const bucket = a.stack.deploymentBucket;
      const before = (await readStageState(clients, bucket))!.features.example!;
      await until('no example operation in flight', 5 * 60_000, async () => {
        const operation = (await readStageState(clients, bucket))?.features.example?.operation;
        return !operation || Date.parse(operation.dueBy) <= Date.now();
      });
      // A deploy that takes the lock and is then killed: it never renews and never releases.
      const killed = await acquireStackLock({
        store,
        invocationId: `canary-${run}-killed`,
        operation: 'deploy',
        heldBy: 'the stage features canary',
        setRenewTimer: () => () => {}
      });
      const killedAt = Date.now();
      // While it holds the lock, the stage check starts nothing.
      await droppedTick(clients, a, 'operation-in-progress');
      // A run that is started anyway backs off, and changes nothing.
      const backedOff = await startRunDirectly(clients, a, `canary-${run}-backs-off`);
      const ended = await until('the run to give up', 3 * 60_000, async () => {
        const current = await runResult(clients, backedOff.DurableExecutionArn!);
        return current.status === 'SUCCEEDED' ? current : undefined;
      });
      assert(ended.result?.outcome === 'backed-off', `The run did not back off: ${JSON.stringify(ended.result)}`);
      const afterBackOff = (await readStageState(clients, bucket))!.features.example!;
      assert(
        afterBackOff.data?.touches === before.data?.touches && !afterBackOff.operation,
        'The run that backed off changed the state.'
      );

      // The lease of the killed deploy ends. Nothing in the stack takes it over, and the next tick says once that the
      // stage is paused. It runs the checks that work while paused, and starts nothing. Without the Console the alert
      // stays in the state record.
      await until("the killed deploy's lease to end", 4 * 60_000, async () => Date.now() - killedAt > 125_000);
      const abandoned = await pausedTick(clients, a, 'operation-abandoned');
      const paused = (await readStageState(clients, bucket))!.paused;
      assert(
        paused?.key === `lease:${killed.tenureId}` && paused.alert?.reported === true,
        `The killed deploy was not recorded as the reason for a pause: ${JSON.stringify({ paused, abandoned })}`
      );
      const again = await pausedTick(clients, a, 'operation-abandoned');
      assert(!(again.alerts as unknown[] | undefined)?.length, 'The killed deploy was reported twice.');
      const stillKilled = JSON.parse((await readObject(clients, bucket, STACK_LOCK_S3_KEY))!.body) as Json;
      assert(stillKilled.invocationId === `canary-${run}-killed`, 'Something took over the lock of the killed deploy.');

      // The next CLI operation takes the lock over, as it does today, and gives it back.
      const next = await acquireStackLock({ store, invocationId: `canary-${run}-next`, operation: 'deploy' });
      assert(next.tookOverFrom?.invocationId === `canary-${run}-killed`, 'The next operation did not take over.');
      await next.release();

      // A run that finds the lock taken once waits and tries again.
      const heldBriefly = await acquireStackLock({ store, invocationId: `canary-${run}-brief`, operation: 'deploy' });
      const waiting = await startRunDirectly(clients, a, `canary-${run}-waits`);
      // Until the run found the lease taken once. Its next attempt is 20 seconds later.
      await until('the run to find the lease taken', 60_000, async () =>
        (await stepNames(clients, waiting.DurableExecutionArn!)).includes('lease-busy-1')
      );
      await heldBriefly.release();
      // Another run may make its change first (the scheduled tick starts runs too), so this run's own steps are read.
      const names = await until('the waiting run to make its change', 3 * 60_000, async () => {
        const seenSteps = await stepNames(clients, waiting.DurableExecutionArn!);
        return seenSteps.includes('touch') ? seenSteps : undefined;
      });
      assert(names.includes('begin-2'), `The run did not take the lease on a later attempt: ${names.join(', ')}`);
      const waited = await until('the change to be recorded', 60_000, async () => {
        const record = await readStageState(clients, bucket);
        return (record?.features.example?.data?.touches as number) > (before.data?.touches as number) ? record : false;
      });
      // With the lock free again, the next tick runs, and says that the stage is no longer paused.
      await tick(clients, a);
      assert(!(await readStageState(clients, bucket))!.paused, 'The pause is still recorded.');
      return {
        backedOffRun: `canary-${run}-backs-off`,
        waitedRun: `canary-${run}-waits`,
        pausedBy: paused.key.slice(0, 12),
        touches: waited.features.example?.data?.touches
      };
    });

    // 6. A full deploy with a run in progress: no confirmation, and the run keeps its version.
    await optionalStep('6 a full deploy with a run in progress', async () => {
      const lingering = await openRuns(clients, a.workflowFunction);
      assert(lingering.length >= 1, 'No run is in progress.');
      const generationBefore = (await readStageState(clients, a.stack.deploymentBucket))!.generation;
      const revisionBefore = (await stackInfoOf(clients, a.stack.stackName)).metadata.stageSettingsRevision as Json;
      // The hold changes the settings, so the template: this goes through CloudFormation. No `--yes`.
      await cli('deploy', 'aa', {
        fixture: { ...FEATURE_ON, ...LINGER, STP_INTERNAL_EXAMPLE_HOLD_SECONDS: '60' }
      });
      const revisionAfter = (await stackInfoOf(clients, a.stack.stackName)).metadata.stageSettingsRevision as Json;
      assert(revisionAfter.value !== revisionBefore.value, 'The settings revision did not change.');
      const { Contents = [] } = await clients.s3.send(
        new ListObjectsV2Command({ Bucket: a.stack.deploymentBucket, Prefix: STAGE_SETTINGS_S3_KEY_PREFIX })
      );
      assert(Contents.length >= 2, 'The settings record of the previous revision is gone: a rollback would need it.');
      const generationAfter = (await readStageState(clients, a.stack.deploymentBucket))!.generation;
      assert(generationAfter === generationBefore + 1, `Generation ${generationBefore} -> ${generationAfter}.`);
      const still = await openRuns(clients, a.workflowFunction);
      assert(
        lingering.every(({ DurableExecutionArn }) =>
          still.some((open) => open.DurableExecutionArn === DurableExecutionArn)
        ),
        'A run in progress was ended by a deploy that kept its workflow.'
      );
      return { runsInProgress: lingering.length, generation: generationAfter, settingsRecords: Contents.length };
    });

    // 7. A run dies while it holds the lease; the next deploy takes over and clears what it left.
    await step('7 a fast deploy after a run was stopped half-way', async () => {
      const { runId } = await tick(clients, a);
      const listed = await findRun(clients, a, runId);
      await until('the run to record its operation', 60_000, async () =>
        Boolean((await readStageState(clients, a.stack.deploymentBucket))?.features.example?.operation)
      );
      await clients.lambda.send(new StopDurableExecutionCommand({ DurableExecutionArn: listed.DurableExecutionArn }));
      const generationBefore = (await readStageState(clients, a.stack.deploymentBucket))!.generation;
      await setRelease('two');
      const startedAt = Date.now();
      const deploy = await cli('deploy', 'aa', {
        fixture: { ...FEATURE_ON, ...LINGER, STP_INTERNAL_EXAMPLE_HOLD_SECONDS: '60' }
      });
      const text = cliText(deploy.records);
      assert(/stopped without releasing|Waiting for another/.test(text), 'The deploy did not wait for the lease.');
      assert(text.includes('cancelled the \\"touch\\" operation'), 'The deploy did not report the reconcile.');
      const after = (await readStageState(clients, a.stack.deploymentBucket))!;
      assert(!after.features.example?.operation, "The stopped run's operation is still in the state record.");
      assert(after.generation === generationBefore + 1, 'The generation did not move.');
      const invoked = await clients.lambda.send(new InvokeCommand({ FunctionName: a.targetFunction }));
      const release = (JSON.parse(Buffer.from(invoked.Payload ?? []).toString()) as Json).release;
      assert(release === 'two', `The function runs release ${String(release)}.`);
      // Only the function's code changed, so the deploy must not go through CloudFormation: a stack with a feature
      // keeps its fast deploys.
      const fastPath = deploy.records.some(({ eventType }) => eventType === 'HOTSWAP_UPDATE');
      assert(fastPath, 'A code-only deploy of a stack with the feature did not take the fast path.');
      return { waitedSeconds: Math.round((Date.now() - startedAt) / 1000), fastPath, generation: after.generation };
    });

    // 8. Turning the feature off removes the workflow without asking, ends its runs, and undoes the feature.
    await step('8 a deploy that turns the feature off, with runs in progress', async () => {
      const touchesBefore = ((await readStageState(clients, a.stack.deploymentBucket))!.features.example?.data
        ?.touches ?? 0) as number;
      const { runId } = await tick(clients, a);
      await findRun(clients, a, runId);
      // The run holds the lease for a minute, makes its change, and then stays in progress.
      await until('a new run to make its change', 3 * 60_000, async () => {
        const record = await readStageState(clients, a.stack.deploymentBucket);
        return ((record?.features.example?.data?.touches ?? 0) as number) > touchesBefore;
      });
      const lingering = await openRuns(clients, a.workflowFunction);
      assert(lingering.length >= 1, 'No run is in progress.');
      assert(await touchTag(clients, a.targetArn), 'The function has no example tag before the feature is turned off.');
      // No feature variable and no `--yes`: a user's workflow with runs in progress would need a confirmation.
      const deploy = await cli('deploy', 'aa');
      assert(cliText(deploy.records).includes('removing its tag'), 'The deploy did not report undoing the feature.');
      const template = await deployedTemplateOf(clients, a.stack.stackName);
      const traces = featureTraces(template, await stackInfoOf(clients, a.stack.stackName));
      assert(!traces.length, `The stack still has: ${traces.join(', ')}`);
      const statuses = await Promise.all(
        lingering.map(({ DurableExecutionArn }) =>
          clients.lambda
            .send(new GetDurableExecutionCommand({ DurableExecutionArn }))
            .then(({ Status }) => Status as string)
            .catch(() => 'gone')
        )
      );
      assert(
        statuses.every((status) => !(OPEN_STATUSES as string[]).includes(status)),
        `Runs are still in progress: ${statuses.join(', ')}`
      );
      assert(
        statuses.some((status) => status === 'STOPPED' || status === 'gone'),
        `No run was ended by the deploy: ${statuses.join(', ')}`
      );
      // Without a feature, the bucket lets an older Stacktape version in again.
      const { Policy = '{}' } = await clients.s3
        .send(new GetBucketPolicyCommand({ Bucket: a.stack.deploymentBucket }))
        .catch(() => ({ Policy: '{}' }));
      assert(!Policy.includes(STAGE_WRITE_GATE_SID), 'The bucket still refuses older Stacktape versions.');
      const released = (await readStageState(clients, a.stack.deploymentBucket))!;
      assert(!released.settingsRevision, 'The state record still names a release with a feature.');
      assert(!(await touchTag(clients, a.targetArn)), 'The example tag is still on the function.');
      const record = await readStageState(clients, a.stack.deploymentBucket);
      assert(record && !record.features.example, 'The feature left state behind.');
      return { runsEnded: lingering.length, statuses: [...new Set(statuses)] };
    });

    // 9. A stack that never had the feature.
    await step('9 a stack with the feature off', async () => {
      await cli('deploy', 'cc', { confirm: true });
      const stackState = state.stacks.cc;
      const stack = await describeStack(clients.cloudFormation, stackState.stackName);
      assert(stack?.StackId, 'Stage c does not exist after the deploy.');
      stackState.stackId = stack.StackId;
      recordOwned(stackState, await readStackResources(clients.cloudFormation, stackState.stackName));
      await writeState(options, state);
      const template = await deployedTemplateOf(clients, stackState.stackName);
      const traces = featureTraces(template, await stackInfoOf(clients, stackState.stackName));
      assert(!traces.length, `A stack without the feature has: ${traces.join(', ')}`);
      const { Contents = [] } = await clients.s3.send(
        new ListObjectsV2Command({ Bucket: stackState.deploymentBucket })
      );
      const records = Contents.filter(
        ({ Key }) => Key === STAGE_STATE_S3_KEY || Key?.startsWith(STAGE_SETTINGS_S3_KEY_PREFIX)
      ).map(({ Key }) => Key);
      assert(!records.length, `A stack without the feature has stage records: ${records.join(', ')}`);
      // Stage a had the feature and lost it: its resources must be the same as those of the stack that never had it.
      const logicalIds = (value: { Resources: Record<string, unknown> }) => Object.keys(value.Resources).toSorted();
      const afterRemoval = logicalIds(await deployedTemplateOf(clients, a.stack.stackName));
      assert(
        JSON.stringify(afterRemoval) === JSON.stringify(logicalIds(template)),
        'The stack that lost the feature has other resources than the stack that never had it.'
      );
      if (!mainCheckout)
        return { resources: logicalIds(template).length, comparedWithMain: 'skipped: no main checkout given' };
      const [branch, main] = await Promise.all([
        synthWith({
          checkout: join(CLI_DIRECTORY, '..', '..'),
          options,
          configPath,
          stage: 'cc',
          outFile: join(state.workDirectory!, 'template-branch.yaml'),
          home: cliHome
        }),
        synthWith({
          checkout: mainCheckout,
          options,
          configPath,
          stage: 'cc',
          outFile: join(state.workDirectory!, 'template-main.yaml'),
          home: cliHome
        })
      ]);
      assert(branch === main, 'The template of a stack without the feature differs from the one main compiles.');
      return { resources: logicalIds(template).length, comparedWithMain: 'identical', templateBytes: branch.length };
    });

    // An installed CLI, on the stack that never had the feature: the first enable, and turning it off again.
    if (installedCli) {
      await step('9b an installed CLI turns the feature on and off', async () => {
        const home = await mkdtemp(join(tmpdir(), 'stp-stage-features-canary-home-'));
        try {
          const deployArgs = [
            'deploy',
            '--configPath',
            configPath,
            '--projectName',
            options.projectName,
            '--stage',
            'cc',
            '--region',
            options.region,
            '--profile',
            options.profile
          ];
          const manifest = JSON.parse(
            await readFile(join(dirname(installedCli), 'helper-lambdas', 'manifest.json'), 'utf8')
          ) as Record<string, string>;
          const shippedDigest = manifest[WORKFLOW]?.slice(WORKFLOW.length + 1, -'.zip'.length);
          assert(shippedDigest, 'The installed CLI does not ship the example workflow.');
          await runInstalledCli({ binary: installedCli, home, options, args: deployArgs, fixture: FEATURE_ON });
          const deployed = await describeDeployed('cc');
          const workflow = await clients.lambda.send(
            new GetFunctionCommand({ FunctionName: deployed.workflowFunction })
          );
          assert(
            workflow.Tags?.['stp:code-digest'] === shippedDigest,
            `The workflow runs ${workflow.Tags?.['stp:code-digest']}, not the shipped artifact ${shippedDigest}.`
          );
          const { runId } = await tick(clients, deployed);
          await findRun(clients, deployed, runId);
          await until('the run of the installed artifact to make its change', 2 * 60_000, async () =>
            Boolean((await readStageState(clients, deployed.stack.deploymentBucket))?.features.example?.data?.touches)
          );
          await runInstalledCli({ binary: installedCli, home, options, args: deployArgs });
          const traces = featureTraces(
            await deployedTemplateOf(clients, deployed.stack.stackName),
            await stackInfoOf(clients, deployed.stack.stackName)
          );
          assert(
            !traces.length,
            `After the installed CLI turned the feature off, the stack still has: ${traces.join(', ')}`
          );
          return { shippedDigest, runId };
        } finally {
          await rm(home, { recursive: true, force: true });
        }
      });
    }

    // 10. Delete with a run in progress.
    await step('10 delete with a run in progress', async () => {
      await cli('deploy', 'aa', { fixture: { ...FEATURE_ON, ...LINGER }, confirm: true });
      const again = await describeDeployed('aa');
      const { runId } = await tick(clients, again);
      await findRun(clients, again, runId);
      await until('the run to make its change', 2 * 60_000, async () =>
        Boolean((await readStageState(clients, again.stack.deploymentBucket))?.features.example?.data?.touches)
      );
      const lingering = await openRuns(clients, again.workflowFunction);
      assert(lingering.length >= 1, 'No run is in progress before the delete.');
      await cli('delete', 'aa', { confirm: true });
      // The delete command returns once CloudFormation has accepted it, and the rest finishes in the background.
      const deleted = await waitUntilStackDeleteComplete(
        { client: clients.cloudFormation, maxWaitTime: 30 * 60, minDelay: 10, maxDelay: 30 },
        { StackName: again.stackId }
      );
      assert(deleted.state === 'SUCCESS', `CloudFormation did not finish deleting stage aa: ${deleted.state}.`);
      return {
        runsInProgress: lingering.length,
        ...(await verifyStackGone({ clients, options, stackState: again.stack }))
      };
    });
  } catch (error) {
    bodyError = asError(error);
  } finally {
    if (!cleanupOnly && deployAttempted) {
      try {
        report.cleanup = await cleanup(clients, options, runner);
      } catch (error) {
        cleanupError = asError(error);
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
  if (bodyError && cleanupError) {
    throw new AggregateError([bodyError, cleanupError], 'The canary and its cleanup failed.');
  }
  if (bodyError) throw bodyError;
  if (cleanupError) throw cleanupError;
  console.info(`Stage features canary passed for project ${options.projectName}, and its deletion was verified.`);
};

if (import.meta.main) {
  runStageFeaturesCanary({ cleanupOnly: process.argv.includes('--cleanup-only') }).catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
