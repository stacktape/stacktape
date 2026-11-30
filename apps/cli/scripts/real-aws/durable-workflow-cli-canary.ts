/**
 * Real-AWS check of the run controls of a durable workflow: the `workflow` CLI commands and the `@stacktape/workflows`
 * start helper.
 *
 * It deploys `_test-stacks/durable-workflow-cli` through the source-built CLI on local AWS credentials (no Console),
 * then, with `--agent` output:
 * 1. starts a run with an ID twice: the second start returns the same run and starts nothing; the same ID with
 *    another payload is refused;
 * 2. lists the runs and shows one;
 * 3. waits until a run asks for approval, approves it from the CLI, and reads the answer in the run's output;
 * 4. rejects another approval run;
 * 5. stops a run during its 30-minute wait;
 * 6. reruns a failed run (new ID, same input), then reruns every failed run since the canary started;
 * 7. starts a run with `--wait` and reads its output;
 * 8. starts and approves runs from the connected function through `@stacktape/workflows`;
 * 9. deletes the stack and checks with AWS that the functions, roles and log groups are gone.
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
import { GetRoleCommand, IAMClient } from '@aws-sdk/client-iam';
import { GetFunctionCommand, InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { fromIni } from '@aws-sdk/credential-providers';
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
  gone,
  isRecord,
  readStackResources,
  readState,
  resolveCanaryOptions,
  sleep,
  writeState
} from './source-cli-canary';

type State = BaseState & { functionNames?: string[]; roleNames?: string[]; logGroupNames?: string[] };
type Runner = ReturnType<typeof createSourceCliRunner>;
type Clients = {
  cloudFormation: CloudFormationClient;
  iam: IAMClient;
  lambda: LambdaClient;
  logs: CloudWatchLogsClient;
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
    iam: new IAMClient(config),
    lambda: new LambdaClient(config),
    logs: new CloudWatchLogsClient(config),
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
      const run = await show(runId).catch(() => undefined);
      if (run && until(run)) return run;
      assert(Date.now() - startedAt < RUN_TIMEOUT_MS, `Run ${runId} did not reach "${what}" within 3 minutes.`);
      await sleep(3000);
    }
  };
  return { call, refusal, show, awaitRun };
};

const steps = (run: Json) => (Array.isArray(run.steps) ? (run.steps as Json[]) : []);
const waitingCallbacks = (run: Json) =>
  Array.isArray(run.waitingCallbacks) ? (run.waitingCallbacks as { callbackId: string }[]) : [];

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
  assert(first.started === true, 'The first start did not start a run.');
  assert(second.started === false, 'The second start with the same ID and payload started another run.');
  assert(first.runArn === second.runArn, 'The two starts with one ID returned different runs.');
  const conflict = await cli.refusal('start', [...workflow, '--runId', approvalId, '--payload', '{"case":"quick"}']);
  await record('startConflict', conflict.slice(0, 600));
  assert(conflict.includes('WORKFLOW_RUN_ID_TAKEN'), 'The same ID with another payload was not refused.');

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
  const rerunAll = await cli.call('rerun', [...workflow, '--startTime', canaryStartedAt]);
  const rerunAllIds = (Array.isArray(rerunAll.reruns) ? (rerunAll.reruns as Json[]) : []).map(
    ({ fromRunId }) => fromRunId
  );
  await record('rerunAllFailed', rerunAll);
  for (const expected of [failId, rejectId, rerunOne.runId]) {
    assert(rerunAllIds.includes(expected), `Rerunning all failed runs skipped ${String(expected)}.`);
  }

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
  await cli.call('start', [...workflow, '--runId', helperApprovalId, '--payload', '{"case":"approval"}']);
  const helperWaiting = await cli.awaitRun(
    helperApprovalId,
    (r) => waitingCallbacks(r).length === 1,
    'waiting for approval'
  );
  await invokeStarter(clients, starterFunctionName, {
    action: 'approve',
    callbackId: waitingCallbacks(helperWaiting)[0]!.callbackId,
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

  // Lambda keeps a durable function in `Deleting` until its runs end, and the rerun of the rejected approval waits for
  // an answer again. Stop every run still in progress so the delete finishes.
  const running = await cli.call('runs', [...workflow, '--runStatus', 'RUNNING', '--limit', '50']);
  const stoppedAtEnd: string[] = [];
  for (const { runId } of Array.isArray(running.runs) ? (running.runs as Json[]) : []) {
    await cli.call('stop', [...workflow, '--runId', String(runId)]);
    stoppedAtEnd.push(String(runId));
  }
  await record('stoppedBeforeDelete', stoppedAtEnd);
};

const cleanup = async (clients: Clients, options: CanaryOptions, runner: Runner, stackName: string) => {
  const state = await readState<State>(options, stackName);
  const stack = await describeStack(clients.cloudFormation, stackName);
  const verification: Json = {};
  if (stack) {
    assertOwned(stack, options.owner, state.stackId);
    mergeOwned(state, describeOwned(await readStackResources(clients.cloudFormation, stackName)));
    await writeState(options, state);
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
  state.cleanupVerifiedAt = new Date().toISOString();
  await writeState(options, state);
  return verification;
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
      report.cleanup = await cleanup(clients, options, runner, stackName);
      return;
    }
    assert(
      !(await describeStack(clients.cloudFormation, stackName)),
      `Refusing to mutate existing stack ${stackName}.`
    );
    const run = options.owner.replace(/[^\w-]/g, '-').slice(0, 24);
    const state: State = {
      accountId: options.expectedAccountId,
      region: options.region,
      projectName: options.projectName,
      stage: STAGE,
      stackName,
      owner: options.owner,
      awsAccountName: 'local credentials'
    };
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
    bodyError = error;
  } finally {
    if (!cleanupOnly && deployAttempted) {
      try {
        report.cleanup = await cleanup(clients, options, runner, stackName);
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
