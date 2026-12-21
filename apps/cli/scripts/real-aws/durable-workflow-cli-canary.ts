/**
 * Real-AWS check of the run controls of a durable workflow: the `workflow` CLI commands and the `@stacktape/workflows`
 * start helper.
 *
 * It deploys `_test-stacks/durable-workflow-cli` through the source-built CLI on local AWS credentials (no Console),
 * then, with `--agent` output:
 * 1. starts a run with an ID twice: the second start returns the same run and starts nothing; two starts of one ID at
 *    the same moment report one `started` and one `existing`; the same ID with another payload is refused; a payload with other whitespace, key order and a number beyond 2^53 compares as the
 *    same JSON, and one digit more is a different payload;
 * 2. lists the runs and shows one;
 * 3. waits until a run asks for approval, approves it from the CLI, and reads the answer in the run's output;
 * 4. rejects another approval run;
 * 5. stops a run during its 30-minute wait;
 * 6. reruns a failed run (new ID, same input), then reruns every failed run since the canary started, first with
 *    `--limit 1` (the rest is reported as remaining) and then again, which finds the earlier reruns instead of starting
 *    them twice;
 * 7. starts a run with `--wait` and reads its output;
 * 8. starts and approves runs from the connected function through `@stacktape/workflows` (the callback ID comes from
 *    AWS: the CLI never prints it);
 * 9. stops every run still open with direct AWS calls and confirms they stopped (cleanup does this also after a
 *    failure), deletes the stack, and checks with AWS that the functions, roles, log groups, deployment bucket and image
 *    repository are gone.
 *
 * A run takes about 10 minutes and a few cents. The guardrails are those of `source-cli-canary.ts`.
 *
 *   STP_AWS_DURABLE_CLI_CANARY_DEPLOY=1 STP_AWS_DURABLE_CLI_CANARY_EXPECTED_ACCOUNT_ID=<12 digits>
 *   STP_AWS_DURABLE_CLI_CANARY_PROFILE=<name> STP_AWS_DURABLE_CLI_CANARY_OWNER=<run id>
 *   STP_AWS_DURABLE_CLI_CANARY_STATE_FILE=<absolute path> [STP_AWS_DURABLE_CLI_CANARY_REPORT=<absolute path>]
 *   [STP_AWS_DURABLE_CLI_CANARY_REGION=eu-west-1]
 *   pnpm --filter @stacktape/cli run test:real-aws-durable-cli-canary [-- --cleanup-only]
 */
import {
  CloudFormationClient,
  DeleteStackCommand,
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
import { GetRoleCommand, IAMClient } from '@aws-sdk/client-iam';
import {
  type ExecutionStatus,
  GetDurableExecutionCommand,
  GetDurableExecutionHistoryCommand,
  GetFunctionCommand,
  InvokeCommand,
  LambdaClient,
  ListDurableExecutionsByFunctionCommand,
  StopDurableExecutionCommand
} from '@aws-sdk/client-lambda';
import { DeleteBucketCommand, GetBucketTaggingCommand, HeadBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { fromIni } from '@aws-sdk/credential-providers';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { getGloballyUniqueStackHash } from '@stacktape/naming/stack-identity';
import { writeFile } from 'node:fs/promises';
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
  gone,
  isMissing,
  OWNER_TAG,
  readStackResources,
  readState,
  resolveCanaryOptions,
  sleep,
  writeState
} from './source-cli-canary';
import { asError } from './caught-error';
import { isRecord } from '@stacktape/config-inference/scan/probe';

type State = BaseState & {
  functionNames?: string[];
  roleNames?: string[];
  logGroupNames?: string[];
  /** Recorded before the deploy: the CLI creates these before the stack exists, and `delete` removes them after it. */
  workflowFunctionName?: string;
  deploymentBucket?: string;
  imageRepository?: string;
};
type Runner = ReturnType<typeof createSourceCliRunner>;
type Clients = {
  cloudFormation: CloudFormationClient;
  ecr: ECRClient;
  iam: IAMClient;
  lambda: LambdaClient;
  logs: CloudWatchLogsClient;
  s3: S3Client;
  sts: STSClient;
};
type Json = Record<string, unknown>;

const PREFIX = 'STP_AWS_DURABLE_CLI_CANARY_';
const SCRIPT = 'test:real-aws-durable-cli-canary';
const STAGE = 'canary';
const FIXTURE_DIRECTORY = join(CLI_DIRECTORY, '_test-stacks', 'durable-workflow-cli');
const CONFIG_PATH = '_test-stacks/durable-workflow-cli/stacktape.ts';
const WORKFLOW = 'jobs';
const RUN_TIMEOUT_MS = 3 * 60 * 1000;

export const resolveOptions = (env = process.env) =>
  resolveCanaryOptions(env, { prefix: PREFIX, projectPrefix: 'stp-dw-cli-' });

const createClients = ({ profile, region }: CanaryOptions): Clients => {
  const config = { credentials: fromIni({ profile }), region, maxAttempts: 6, ignoreConfiguredEndpointUrls: true };
  return {
    cloudFormation: new CloudFormationClient(config),
    ecr: new ECRClient(config),
    iam: new IAMClient(config),
    lambda: new LambdaClient(config),
    logs: new CloudWatchLogsClient(config),
    s3: new S3Client(config),
    sts: new STSClient(config)
  };
};

const describeOwned = (resources: StackResource[]) => {
  const physical = (type: string) =>
    resources
      .filter(({ ResourceType }) => ResourceType === type)
      .flatMap(({ PhysicalResourceId }) => PhysicalResourceId ?? []);
  return {
    functionNames: physical('AWS::Lambda::Function'),
    roleNames: physical('AWS::IAM::Role'),
    logGroupNames: physical('AWS::Logs::LogGroup')
  };
};

/**
 * The names this run's stack gets outside CloudFormation: the workflow function, and the deployment bucket and image
 * repository the CLI creates before the stack. They derive from the unique stack name, account and region, so state
 * files written before they were recorded get the same names.
 */
const derivedNames = ({ accountId, region, stackName }: Pick<State, 'accountId' | 'region' | 'stackName'>) => {
  const stackHash = getGloballyUniqueStackHash({ region, stackName, accountId });
  return {
    workflowFunctionName: awsResourceNames.lambda(WORKFLOW, stackName),
    deploymentBucket: awsResourceNames.deploymentBucket(stackHash),
    imageRepository: awsResourceNames.deploymentEcrRepo(stackHash)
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

const mergeOwned = (state: State, owned: ReturnType<typeof describeOwned>) => {
  for (const [key, values] of Object.entries(owned) as [keyof typeof owned, string[]][]) {
    state[key] = [...new Set([...(state[key] ?? []), ...values])];
  }
};

/** The `workflow` commands of one deployed stack, returning each command's JSON result. */
const workflowCli = (runner: Runner, options: CanaryOptions, run: string) => {
  let count = 0;
  const target = ['--projectName', options.projectName, '--stage', STAGE, '--region', options.region];
  const call = async (command: string, args: string[]): Promise<Json> => {
    const { result } = await runner.run({
      args: [`workflow:${command}`, ...args, ...target, '--profile', options.profile],
      invocationId: `durable-cli-canary-${command}-${run}-${++count}`
    });
    const value = isRecord(result.data) ? result.data.result : undefined;
    assert(isRecord(value), `workflow ${command} returned no result.`);
    return value;
  };
  /** The CLI error of a command that must fail. */
  const refusal = async (command: string, args: string[]) => {
    try {
      await call(command, args);
    } catch (error) {
      return String(error);
    }
    throw new Error(`workflow ${command} ${args.join(' ')} succeeded but must fail.`);
  };
  const show = (runId: string) => call('show', ['--resourceName', WORKFLOW, '--runId', runId]);
  const awaitRun = async (runId: string, until: (run: Json) => boolean, what: string) => {
    const startedAt = Date.now();
    for (;;) {
      const shown = await show(runId).catch(() => undefined);
      if (shown && until(shown)) return shown;
      assert(Date.now() - startedAt < RUN_TIMEOUT_MS, `Run ${runId} did not reach "${what}" within 3 minutes.`);
      await sleep(3000);
    }
  };
  return { call, refusal, show, awaitRun };
};

const steps = (run: Json) => (Array.isArray(run.steps) ? (run.steps as Json[]) : []);
const waitingCallbacks = (run: Json) =>
  Array.isArray(run.waitingCallbacks) ? (run.waitingCallbacks as { stepId: string }[]) : [];

/** The callback ID a waiting run gives its submitter step, read from AWS: the CLI never shows it. */
const callbackIdFromAws = async (clients: Clients, runArn: string) => {
  const history = await clients.lambda.send(
    new GetDurableExecutionHistoryCommand({ DurableExecutionArn: runArn, IncludeExecutionData: false })
  );
  const callbackId = history.Events?.find((event) => event.CallbackStartedDetails?.CallbackId)?.CallbackStartedDetails
    ?.CallbackId;
  assert(callbackId, `Run ${runArn} has no callback.`);
  return callbackId;
};

const OPEN_STATUSES: ExecutionStatus[] = ['RUNNING', 'PAUSING', 'PAUSED'];

/**
 * Stops every open run of the workflow with direct AWS calls and waits until AWS reports each one stopped. Lambda keeps
 * a durable function in `Deleting` until its runs end, so a run left waiting would hold up the stack deletion.
 */
const drainRuns = async (clients: Clients, functionName: string) => {
  const open: string[] = [];
  for (const status of OPEN_STATUSES) {
    let marker: string | undefined;
    do {
      const page = await clients.lambda
        .send(
          new ListDurableExecutionsByFunctionCommand({
            FunctionName: functionName,
            Statuses: [status],
            MaxItems: 1000,
            Marker: marker
          })
        )
        .catch((error: unknown) => {
          if ((error as Error).name === 'ResourceNotFoundException')
            return { DurableExecutions: [], NextMarker: undefined };
          throw error;
        });
      open.push(...(page.DurableExecutions ?? []).flatMap(({ DurableExecutionArn }) => DurableExecutionArn ?? []));
      marker = page.NextMarker;
    } while (marker);
  }
  for (const runArn of open) {
    await clients.lambda.send(
      new StopDurableExecutionCommand({
        DurableExecutionArn: runArn,
        Error: { ErrorType: 'CanaryCleanup', ErrorMessage: 'Stopped before deleting the canary stack.' }
      })
    );
  }
  const deadline = Date.now() + 2 * 60_000;
  for (const runArn of open) {
    for (;;) {
      const { Status } = await clients.lambda.send(new GetDurableExecutionCommand({ DurableExecutionArn: runArn }));
      if (Status && !OPEN_STATUSES.includes(Status)) break;
      assert(Date.now() < deadline, `Run ${runArn} did not stop within 2 minutes (status ${String(Status)}).`);
      await sleep(3000);
    }
  }
  return open.length;
};

const invokeStarter = async (clients: Clients, functionName: string, request: Json) => {
  const response = await clients.lambda.send(
    new InvokeCommand({ FunctionName: functionName, Payload: new TextEncoder().encode(JSON.stringify(request)) })
  );
  const payload = response.Payload ? new TextDecoder().decode(response.Payload) : '';
  assert(!response.FunctionError, `The starter function failed: ${payload.slice(0, 1500)}`);
  return JSON.parse(payload) as Json;
};

/** Every step the brief lists for the run controls, in order. Reports what each one showed. */
const runControlSteps = async ({
  cli,
  clients,
  starterFunctionName,
  run,
  report,
  writeReport
}: {
  cli: ReturnType<typeof workflowCli>;
  clients: Clients;
  starterFunctionName: string;
  run: string;
  report: Json;
  writeReport: () => Promise<unknown>;
}) => {
  const workflow = ['--resourceName', WORKFLOW];
  const canaryStartedAt = new Date(Date.now() - 60_000).toISOString();
  const record = async (name: string, value: unknown) => {
    report[name] = value;
    await writeReport();
  };

  // 1. The same ID twice is one run; another payload under that ID is refused.
  const approvalId = `approval-${run}`.slice(0, 64);
  const first = await cli.call('start', [...workflow, '--runId', approvalId, '--payload', '{"case":"approval"}']);
  const second = await cli.call('start', [...workflow, '--runId', approvalId, '--payload', '{"case":"approval"}']);
  await record('startTwice', { first, second });
  assert(first.started === true && first.outcome === 'started', 'The first start did not start a run.');
  assert(
    second.started === false && second.outcome === 'existing',
    'The second start with the same ID and payload started another run.'
  );
  assert(first.runArn === second.runArn, 'The two starts with one ID returned different runs.');
  // Two starts of one new ID at the same moment: the run carries the trace ID of the start that created it, so exactly
  // one of them reports it started the run.
  const raceId = `race-${run}`.slice(0, 64);
  const race = await Promise.all(
    [1, 2].map(() => cli.call('start', [...workflow, '--runId', raceId, '--payload', '{"case":"quick"}']))
  );
  await record(
    'startRace',
    race.map(({ outcome, runArn }) => ({ outcome, runArn }))
  );
  assert(
    race
      .map(({ outcome }) => String(outcome))
      .toSorted()
      .join(',') === 'existing,started',
    `Two concurrent starts of one ID reported ${race.map(({ outcome }) => String(outcome)).join(' and ')}.`
  );
  const conflict = await cli.refusal('start', [...workflow, '--runId', approvalId, '--payload', '{"case":"quick"}']);
  await record('startConflict', conflict.slice(0, 600));
  assert(conflict.includes('WORKFLOW_RUN_ID_TAKEN'), 'The same ID with another payload was not refused.');

  // Payloads compare as JSON: whitespace and key order do not matter, numbers keep every digit.
  const exactId = `exact-${run}`.slice(0, 64);
  const exactPayload = '{ "note": "exact",\n  "case": "quick", "big": 9007199254740993 }';
  const exactFirst = await cli.call('start', [...workflow, '--runId', exactId, '--payload', exactPayload]);
  const exactAgain = await cli.call('start', [
    ...workflow,
    '--runId',
    exactId,
    '--payload',
    '{"big":9007199254740993,"case":"quick","note":"exact"}'
  ]);
  const exactConflict = await cli.refusal('start', [
    ...workflow,
    '--runId',
    exactId,
    '--payload',
    '{"big":9007199254740992,"case":"quick","note":"exact"}'
  ]);
  const stored = await clients.lambda.send(
    new GetDurableExecutionCommand({ DurableExecutionArn: String(exactFirst.runArn), IncludeExecutionData: true })
  );
  await record('exactPayload', {
    first: exactFirst.started,
    again: exactAgain.started,
    conflict: exactConflict.slice(0, 300),
    storedInputPayload: stored.InputPayload
  });
  assert(exactFirst.started === true, 'The exact-payload run did not start.');
  assert(exactAgain.started === false, 'The same JSON with other whitespace and key order started another run.');
  assert(exactConflict.includes('WORKFLOW_RUN_ID_TAKEN'), 'A number one digit apart was taken for the same payload.');

  // 2. List and show.
  await sleep(2000);
  const listed = await cli.call('runs', [...workflow, '--limit', '10']);
  const listedRuns = Array.isArray(listed.runs) ? (listed.runs as Json[]) : [];
  await record('runs', listedRuns);
  assert(
    listedRuns.some(({ runId }) => runId === approvalId),
    'workflow runs does not list the run.'
  );

  // 3. Approve the waiting callback.
  const waiting = await cli.awaitRun(approvalId, (r) => waitingCallbacks(r).length === 1, 'waiting for approval');
  await record('waitingForApproval', { status: waiting.status, steps: steps(waiting) });
  const approved = await cli.call('approve', [
    ...workflow,
    '--runId',
    approvalId,
    '--result',
    '{"approvedBy":"canary"}'
  ]);
  const afterApproval = await cli.awaitRun(approvalId, (r) => r.status === 'SUCCEEDED', 'succeeded');
  await record('approve', { approved, output: afterApproval.output });
  assert(
    JSON.stringify(afterApproval.output).includes('canary'),
    'The approved run does not carry the approval in its output.'
  );

  // 4. Reject another approval.
  const rejectId = `reject-${run}`.slice(0, 64);
  await cli.call('start', [...workflow, '--runId', rejectId, '--payload', '{"case":"approval"}']);
  await cli.awaitRun(rejectId, (r) => waitingCallbacks(r).length === 1, 'waiting for approval');
  await cli.call('reject', [...workflow, '--runId', rejectId, '--reason', 'Rejected by the canary']);
  const rejected = await cli.awaitRun(rejectId, (r) => r.status === 'FAILED', 'failed');
  await record('reject', { status: rejected.status, error: rejected.error });
  assert(JSON.stringify(rejected.error).includes('Rejected by the canary'), 'The run failed without the reason.');

  // 5. Stop a run during its wait.
  const waitId = `wait-${run}`.slice(0, 64);
  await cli.call('start', [...workflow, '--runId', waitId, '--payload', '{"case":"wait"}']);
  await cli.awaitRun(waitId, (r) => steps(r).some(({ status }) => status === 'waiting'), 'waiting');
  const stopped = await cli.call('stop', [...workflow, '--runId', waitId]);
  const afterStop = await cli.awaitRun(waitId, (r) => r.status === 'STOPPED', 'stopped');
  await record('stop', { stopped, steps: steps(afterStop) });
  assert(
    steps(afterStop).some(({ status }) => status === 'not-finished'),
    'The stopped run does not show its wait as not finished.'
  );

  // 6. Rerun a failed run, then every failed run since the start of the canary.
  const failId = `fail-${run}`.slice(0, 64);
  const failure = await cli.refusal('start', [
    ...workflow,
    '--runId',
    failId,
    '--payload',
    '{"case":"fail","note":"original"}',
    '--wait'
  ]);
  await record('failedRun', failure.slice(0, 600));
  assert(failure.includes('WORKFLOW_RUN_FAILED'), 'start --wait of a failing run did not fail.');
  const rerun = await cli.call('rerun', [...workflow, '--runId', failId]);
  const [rerunOne] = Array.isArray(rerun.reruns) ? (rerun.reruns as Json[]) : [];
  assert(
    typeof rerunOne?.runId === 'string' && rerunOne.runId.startsWith(`${failId}-rerun-`),
    'The rerun has no new ID.'
  );
  const rerunRun = await cli.awaitRun(rerunOne.runId, (r) => r.status === 'FAILED', 'failed');
  await record('rerunOne', { rerun, input: rerunRun.input, status: rerunRun.status });
  assert(
    JSON.stringify(rerunRun.input) === JSON.stringify({ case: 'fail', note: 'original' }),
    'The rerun did not use the original input.'
  );
  await sleep(2000);
  const reruns = (result: Json) => (Array.isArray(result.reruns) ? (result.reruns as Json[]) : []);
  const rerunFirstBatch = await cli.call('rerun', [...workflow, '--startTime', canaryStartedAt, '--limit', '1']);
  await record('rerunAllFailedLimited', rerunFirstBatch);
  assert(
    reruns(rerunFirstBatch).length === 1 && reruns(rerunFirstBatch)[0]!.started === true,
    'The limited rerun did not start exactly one run.'
  );
  assert(
    rerunFirstBatch.remaining === 2 && rerunFirstBatch.complete === false,
    `The limited rerun reported ${String(rerunFirstBatch.remaining)} remaining runs, not 2.`
  );
  const rerunAll = await cli.call('rerun', [...workflow, '--startTime', canaryStartedAt]);
  await record('rerunAllFailed', rerunAll);
  const rerunAllIds = reruns(rerunAll).map(({ fromRunId }) => fromRunId);
  for (const expected of [failId, rejectId, rerunOne.runId]) {
    assert(rerunAllIds.includes(expected), `Rerunning all failed runs skipped ${String(expected)}.`);
  }
  // The run the limited batch started, and the single rerun of the failed run, are found again, not started twice.
  const firstBatchRerun = reruns(rerunFirstBatch)[0]!;
  assert(
    reruns(rerunAll).some(({ runId, started }) => runId === firstBatchRerun.runId && started === false),
    'The second batch started the rerun of the first batch again.'
  );
  assert(
    reruns(rerunAll).some(({ runId, started }) => runId === rerunOne.runId && started === false),
    'The batch started a second rerun of the run rerun before.'
  );
  assert(rerunAll.complete === true && rerunAll.remaining === 0, 'The second batch left runs.');

  // 7. --wait returns the output.
  const quick = await cli.call('start', [...workflow, '--payload', '{"case":"quick","note":"waited"}', '--wait']);
  await record('startAndWait', quick);
  assert(quick.status === 'SUCCEEDED', `start --wait ended ${String(quick.status)}.`);
  assert(JSON.stringify(quick.output).includes('waited'), 'start --wait did not print the output.');

  // 8. The start helper inside a connected function.
  const helperId = `helper-${run}`.slice(0, 64);
  const helperStart = await invokeStarter(clients, starterFunctionName, {
    action: 'start',
    id: helperId,
    note: 'from the helper'
  });
  const helperRun = await cli.awaitRun(helperId, (r) => r.status === 'SUCCEEDED', 'succeeded');
  const helperApprovalId = `helper-approval-${run}`.slice(0, 64);
  const helperApprovalRun = await cli.call('start', [
    ...workflow,
    '--runId',
    helperApprovalId,
    '--payload',
    '{"case":"approval"}'
  ]);
  const helperWaiting = await cli.awaitRun(
    helperApprovalId,
    (r) => waitingCallbacks(r).length === 1,
    'waiting for approval'
  );
  assert(!JSON.stringify(helperWaiting).includes('callbackId'), 'workflow show returned a callback ID.');
  await invokeStarter(clients, starterFunctionName, {
    action: 'approve',
    callbackId: await callbackIdFromAws(clients, String(helperApprovalRun.runArn)),
    by: 'helper'
  });
  const helperApproved = await cli.awaitRun(helperApprovalId, (r) => r.status === 'SUCCEEDED', 'succeeded');
  await record('startHelper', {
    helperStart,
    output: helperRun.output,
    approvedOutput: helperApproved.output
  });
  assert(helperStart.id === helperId && helperStart.again === helperId, 'The helper did not return the run ID.');
  assert(JSON.stringify(helperRun.output).includes('from the helper'), 'The helper run lost its payload.');
  assert(JSON.stringify(helperApproved.output).includes('helper'), 'The helper approval did not reach the run.');
  const helperRuns = await cli.call('runs', [...workflow, '--limit', '50']);
  const sameIdRuns = (Array.isArray(helperRuns.runs) ? (helperRuns.runs as Json[]) : []).filter(
    ({ runId }) => runId === helperId
  );
  assert(sameIdRuns.length === 1, `The helper's two starts with one ID made ${sameIdRuns.length} runs.`);

  // The rerun of the rejected approval waits for an answer again; cleanup stops it and every other open run.
};

const cleanup = async (clients: Clients, options: CanaryOptions, runner: Runner, stackName: string) => {
  const state = await readState<State>(options, stackName);
  // Every name below is looked up in the options' region; a state file from another region would find nothing there
  // and pass as cleaned up.
  assert(
    state.region === options.region,
    `The state file is for region ${state.region}, not ${options.region}. Run the cleanup with ${PREFIX}REGION=${state.region}.`
  );
  const names = derivedNames(state);
  state.workflowFunctionName ??= names.workflowFunctionName;
  state.deploymentBucket ??= names.deploymentBucket;
  state.imageRepository ??= names.imageRepository;
  const stack = await describeStack(clients.cloudFormation, stackName);
  const verification: Json = {};
  if (stack) {
    assertOwned(stack, options.owner, state.stackId);
    const resources = await readStackResources(clients.cloudFormation, stackName);
    mergeOwned(state, describeOwned(resources));
    // The workflow function is the owned stack's resource with the workflow's logical ID, whatever the state recorded.
    const workflowFunction = resources.find(
      ({ LogicalResourceId, ResourceType }) =>
        LogicalResourceId === cfLogicalNames.lambda(WORKFLOW) && ResourceType === 'AWS::Lambda::Function'
    )?.PhysicalResourceId;
    if (workflowFunction) state.workflowFunctionName = workflowFunction;
    await writeState(options, state);
    // Its open runs are stopped with direct AWS calls before the delete, so recovery works even when the CLI's run
    // controls are what failed.
    if (workflowFunction) verification.runsStopped = await drainRuns(clients, workflowFunction);
    try {
      await runner.run({
        args: [
          'delete',
          '--configPath',
          CONFIG_PATH,
          '--projectName',
          options.projectName,
          '--stage',
          STAGE,
          '--region',
          options.region,
          '--profile',
          options.profile,
          '--autoConfirmOperation'
        ],
        invocationId: `durable-cli-canary-delete-${Date.now()}`
      });
      verification.deletedBy = 'stacktape delete';
    } catch (cliError) {
      console.warn(`Stacktape delete failed; deleting the owned stack directly. ${String(cliError).slice(0, 600)}`);
      verification.cliDeleteError = String(cliError).slice(0, 600);
      await clients.cloudFormation.send(new DeleteStackCommand({ StackName: stack.StackId }));
      verification.deletedBy = 'CloudFormation DeleteStack after a failed stacktape delete';
    }
    const waited = await waitUntilStackDeleteComplete(
      { client: clients.cloudFormation, maxWaitTime: 30 * 60, minDelay: 10, maxDelay: 30 },
      { StackName: stack.StackId }
    );
    assert(waited.state === 'SUCCESS', `CloudFormation did not confirm deletion of ${stackName}: ${waited.state}.`);
  }
  assert(!(await describeStack(clients.cloudFormation, stackName)), `${stackName} still exists.`);
  const leftovers: string[] = [];
  // Lambda deletes a durable function asynchronously: it stays in `Deleting` for a few minutes after the stack is gone.
  for (const name of state.functionNames ?? []) {
    const deadline = Date.now() + 10 * 60_000;
    while (
      Date.now() < deadline &&
      !(await gone(
        () => clients.lambda.send(new GetFunctionCommand({ FunctionName: name })),
        ['ResourceNotFoundException']
      ))
    ) {
      await sleep(15_000);
    }
  }
  for (const name of state.functionNames ?? []) {
    if (
      !(await gone(
        () => clients.lambda.send(new GetFunctionCommand({ FunctionName: name })),
        ['ResourceNotFoundException']
      ))
    ) {
      leftovers.push(`function ${name}`);
    }
  }
  for (const name of state.roleNames ?? []) {
    if (
      !(await gone(
        () => clients.iam.send(new GetRoleCommand({ RoleName: name })),
        ['NoSuchEntityException', 'NoSuchEntity']
      ))
    ) {
      leftovers.push(`role ${name}`);
    }
  }
  assert(leftovers.length === 0, `Stack deletion left owned resources: ${leftovers.join(', ')}.`);
  verification.absent = { functions: state.functionNames?.length ?? 0, roles: state.roleNames?.length ?? 0 };
  verification.logGroups = await deleteLogGroups(clients.logs, [
    ...(state.logGroupNames ?? []),
    ...(state.functionNames ?? []).map((name) => `/aws/lambda/${name}`)
  ]);
  verification.artifactStores = await deleteArtifactStores(clients, options, state);
  state.cleanupVerifiedAt = new Date().toISOString();
  await writeState(options, state);
  return verification;
};

/**
 * The deployment bucket and image repository, which the CLI creates before the stack exists and `stacktape delete`
 * removes after it. A deploy interrupted before the stack, or a fallback deletion of the stack alone, leaves them. The
 * canary checked before the deploy that neither existed, and each must carry this run's owner tag (the stack's tags):
 * one without it, or whose tags cannot be read, is not deleted.
 */
const deleteArtifactStores = async (clients: Clients, options: CanaryOptions, state: State) => {
  const result: Json = {};
  const bucket = state.deploymentBucket;
  if (bucket) {
    if (await bucketExists(clients, bucket)) {
      const { TagSet } = await clients.s3.send(new GetBucketTaggingCommand({ Bucket: bucket }));
      const owner = TagSet?.find(({ Key }) => Key === OWNER_TAG)?.Value;
      assert(owner === options.owner, `Refusing to delete bucket ${bucket}: its owner tag is ${owner ?? 'missing'}.`);
      await emptyBucket(clients.s3, bucket);
      await clients.s3.send(new DeleteBucketCommand({ Bucket: bucket }));
      result.deploymentBucketDeleted = bucket;
    }
    assert(!(await bucketExists(clients, bucket)), `The deployment bucket ${bucket} still exists.`);
    result.deploymentBucket = 'absent';
  }
  const repositoryName = state.imageRepository;
  if (repositoryName) {
    const repository = await findRepository(clients, repositoryName);
    if (repository) {
      const { tags } = await clients.ecr.send(
        new ListTagsForResourceCommand({ resourceArn: repository.repositoryArn })
      );
      const owner = tags?.find(({ Key }) => Key === OWNER_TAG)?.Value;
      assert(
        owner === options.owner,
        `Refusing to delete repository ${repositoryName}: its owner tag is ${owner ?? 'missing'}.`
      );
      await clients.ecr.send(new DeleteRepositoryCommand({ repositoryName, force: true }));
      result.imageRepositoryDeleted = repositoryName;
    }
    assert(!(await findRepository(clients, repositoryName)), `The image repository ${repositoryName} still exists.`);
    result.imageRepository = 'absent';
  }
  return result;
};

const installFixture = async () => {
  const installed = Bun.spawn({
    cmd: ['npm', 'install', '--no-audit', '--no-fund', '--no-package-lock'],
    cwd: FIXTURE_DIRECTORY,
    stdout: 'pipe',
    stderr: 'pipe'
  });
  const [stderr, exitCode] = await Promise.all([new Response(installed.stderr).text(), installed.exited]);
  assert(exitCode === 0, `npm install in the fixture failed: ${stderr.slice(-800)}`);
};

export const runDurableWorkflowCliCanary = async ({ cleanupOnly = false }: { cleanupOnly?: boolean } = {}) => {
  const options = resolveOptions();
  const clients = createClients(options);
  const runner = createSourceCliRunner(options, `${PREFIX}OWNER`);
  const stackName = `${options.projectName}-${STAGE}`;
  const report: Json = {
    kind: 'stacktape-durable-workflow-cli-canary',
    startedAt: new Date().toISOString(),
    region: options.region,
    projectName: options.projectName,
    stage: STAGE,
    stackName,
    owner: options.owner
  };
  const writeReport = () =>
    options.reportFile ? writeFile(options.reportFile, `${JSON.stringify(report, null, 2)}\n`) : Promise.resolve();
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
      report.cleanup = await cleanup(clients, options, runner, stackName);
      return;
    }
    assert(
      !(await describeStack(clients.cloudFormation, stackName)),
      `Refusing to mutate existing stack ${stackName}.`
    );
    const run = options.owner.replace(/[^\w-]/g, '-').slice(0, 24);
    const base = {
      accountId: options.expectedAccountId,
      region: options.region,
      projectName: options.projectName,
      stage: STAGE,
      stackName,
      owner: options.owner,
      awsAccountName: 'local credentials'
    };
    const state: State = { ...base, ...derivedNames(base) };
    // The CLI creates these outside CloudFormation before the stack. They must not exist yet, so whatever cleanup finds
    // under these names was created by this run (it also checks their owner tag).
    assert(!(await bucketExists(clients, state.deploymentBucket!)), `Bucket ${state.deploymentBucket} already exists.`);
    assert(
      !(await findRepository(clients, state.imageRepository!)),
      `Image repository ${state.imageRepository} already exists.`
    );
    await writeState(options, state);
    await installFixture();

    deployAttempted = true;
    const deploy = await runner.run({
      args: [
        'deploy',
        '--configPath',
        CONFIG_PATH,
        '--projectName',
        options.projectName,
        '--stage',
        STAGE,
        '--region',
        options.region,
        '--profile',
        options.profile,
        '--autoConfirmOperation'
      ],
      invocationId: `durable-cli-canary-deploy-${run}`
    });
    report.deployDurationMs = deploy.durationMs;
    const stack = await describeStack(clients.cloudFormation, stackName);
    assert(stack, `${stackName} does not exist after the deploy.`);
    assertOwned(stack, options.owner);
    state.stackId = stack.StackId;
    const resources = await readStackResources(clients.cloudFormation, stackName);
    mergeOwned(state, describeOwned(resources));
    await writeState(options, state);
    report.resources = resources.map(({ LogicalResourceId, ResourceType }) => `${LogicalResourceId} ${ResourceType}`);
    await writeReport();
    const starterFunctionName = state.functionNames?.find((name) => name.includes('starter'));
    assert(starterFunctionName, 'The starter function is missing from the stack.');

    await runControlSteps({
      cli: workflowCli(runner, options, run),
      clients,
      starterFunctionName,
      run,
      report,
      writeReport
    });
  } catch (error) {
    bodyError = asError(error);
  } finally {
    if (!cleanupOnly && deployAttempted) {
      try {
        report.cleanup = await cleanup(clients, options, runner, stackName);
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
  console.info(`Durable workflow CLI canary passed for ${stackName}, and its deletion was verified.`);
};

if (import.meta.main) {
  runDurableWorkflowCliCanary({ cleanupOnly: process.argv.includes('--cleanup-only') }).catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
