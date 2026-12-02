/**
 * Real-AWS scenario for `stacktape cost`: a read-only scan of a deployed stage finds what it should, prices it
 * plausibly, never guesses with too little data and never copies an environment value.
 *
 * It deploys `_test-stacks/cost-command` (one oversized web service behind an HTTP API, reaching the internet
 * through the stage's own NAT gateways, on a stage marked non-production only by `stackConfig.stageType`) with the
 * source-built CLI and no Stacktape account, sends traffic, and waits until CloudWatch has the hour with the traffic and
 * a few minutes of the quiet hour after it. Then:
 * 1. `stacktape cost` as a user runs it, once for the agent result and once for the text a person reads. The stack is
 *    minutes old, so the rules that need a week of history must say nothing; the Spot finding (no history needed) must
 *    carry its edit and warnings without a saving; the arm64 investigation has no figure; the stage type must come from
 *    the deployed config; the estimate must be the deploy estimate of the deployed config, plausible for eu-west-1 list
 *    prices; the output must not contain the service's environment value.
 * 2. The same scan in-process with the history minimum lowered to zero (a qualification-only option of `runCostRules`;
 *    its amounts belong in no document or example) and a window that ends after the current hour, so the rules see the
 *    data there is: the idle service must get the CPU-only resize with the exact saving of its vCPU line; the NAT
 *    gateways either `ha-ec2` priced below what the gateways cost (when their peaks were read for every hour) or an
 *    investigation without a figure; sleep, when priced, an edit at `stackConfig.sleep` the installed schema accepts;
 *    and the stage total must apply every priced change once, repriced together rather than added up.
 * 3. Delete the stack and confirm with AWS that the stack, its deployment bucket and its NAT gateways are gone.
 *
 * Guardrails (docs/testing/live-aws.md): an explicit opt-in; STS must resolve the profile to the expected account; a new
 * `v4costcanary-` project carrying the run's owner tag; recovery state written before the first deploy; cleanup in
 * `finally` after success or failure, verified with AWS; one exact `--cleanup-only` command when cleanup does not
 * finish. Credentials never appear in commands, logs or the report. The stack lives under an hour: the NAT gateways and
 * one 1 vCPU task cost about $0.20 in that time.
 *
 *   STP_AWS_COST_CANARY_DEPLOY=1 STP_AWS_COST_CANARY_EXPECTED_ACCOUNT_ID=<12 digits> STP_AWS_COST_CANARY_PROFILE=<name>
 *   STP_AWS_COST_CANARY_OWNER=<run id> STP_AWS_COST_CANARY_STATE_FILE=<absolute path>
 *   [STP_AWS_COST_CANARY_REPORT=<absolute path>] [STP_AWS_COST_CANARY_PROJECT_NAME=v4costcanary-…]
 *   [STP_AWS_COST_CANARY_REGION=eu-west-1]
 *   pnpm --filter @stacktape/cli run test:real-aws-cost-canary [-- --cleanup-only]
 */
import { ApplicationAutoScalingClient } from '@aws-sdk/client-application-auto-scaling';
import { AutoScalingClient } from '@aws-sdk/client-auto-scaling';
import {
  CloudFormationClient,
  DeleteStackCommand,
  DescribeStacksCommand,
  waitUntilStackDeleteComplete,
  type Stack
} from '@aws-sdk/client-cloudformation';
import { CloudWatchClient, GetMetricDataCommand } from '@aws-sdk/client-cloudwatch';
import { CloudWatchLogsClient } from '@aws-sdk/client-cloudwatch-logs';
import { DescribeNatGatewaysCommand, EC2Client } from '@aws-sdk/client-ec2';
import { ECSClient } from '@aws-sdk/client-ecs';
import { ApiGatewayV2Client, GetApiCommand } from '@aws-sdk/client-apigatewayv2';
import { ElasticLoadBalancingV2Client } from '@aws-sdk/client-elastic-load-balancing-v2';
import { LambdaClient } from '@aws-sdk/client-lambda';
import { RDSClient } from '@aws-sdk/client-rds';
import { HeadBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { fromIni } from '@aws-sdk/credential-providers';
import type { ChangeFinding, Finding, InvestigateFinding } from '@stacktape/cost/findings';
import { runCostRules } from '@stacktape/cost/rules';
import { stageCost, stageScenario } from '@stacktape/cost/scenario';
import {
  SCAN_WINDOW_DAYS,
  buildSnapshot,
  metricRequests,
  priceProducts,
  resolvePrices,
  windowEndFor
} from '@stacktape/cost/snapshot';
import { createSnapshotPriceSource } from '@stacktape/pricing/source';
import { createConfigEditSupport } from '../../src/domain/cost/config-options';
import { whatIfFeeUsd } from '../../src/domain/cost/fee';
import { readOnlyGuard } from '../../src/domain/cost/read-only-guard';
import type { CostAgentResultV1 } from '../../src/domain/cost/report';
import {
  listStacktapeStacks,
  readMetrics,
  readStageFacts,
  type ConsoleStageTypes,
  type CostScanClients
} from '../../src/domain/cost/stage-facts';
import { loadPriceSnapshot } from '../../src/domain/price-estimate/snapshot';
import { createFetchHandler } from '../../src/aws/fetch-handler';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

type Environment = Record<string, string | undefined>;
type Options = {
  expectedAccountId: string;
  profile: string;
  region: string;
  projectName: string;
  owner: string;
  stateFile: string;
  reportFile?: string;
};
type State = {
  accountId: string;
  region: string;
  projectName: string;
  stage: string;
  stackName: string;
  owner: string;
  workDirectory: string;
  cliHome: string;
  stackId?: string;
  deploymentBucket?: string;
  natGatewayIds?: string[];
  cleanupVerifiedAt?: string;
};

const PREFIX = 'STP_AWS_COST_CANARY_';
const STAGE = 'canary';
const OWNER_TAG = 'stacktape-canary-owner';
const CLI_DIRECTORY = join(import.meta.dir, '..', '..');
const FIXTURE = join(CLI_DIRECTORY, '_test-stacks', 'cost-command', 'stacktape.yml');
const COMMAND_TIMEOUT_MS = 40 * 60 * 1000;
const METRICS_TIMEOUT_MS = 20 * 60 * 1000;

const assert: (condition: unknown, message: string) => asserts condition = (condition, message) => {
  if (!condition) throw new Error(message);
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const sleep = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

export const resolveOptions = (env: Environment = process.env): Options => {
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
  const projectName =
    env[`${PREFIX}PROJECT_NAME`]?.trim() || `v4costcanary-${Date.now().toString(36)}-${randomBytes(2).toString('hex')}`;
  assert(
    projectName.length <= 40 && /^v4costcanary-[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(projectName),
    `${PREFIX}PROJECT_NAME must start with v4costcanary- and contain only lowercase letters, digits and dashes.`
  );
  const owner = env[`${PREFIX}OWNER`]?.trim() ?? '';
  assert(/^[\w.:-]{1,128}$/.test(owner), `${PREFIX}OWNER must identify this run.`);
  const stateFile = env[`${PREFIX}STATE_FILE`]?.trim() ?? '';
  assert(isAbsolute(stateFile), `${PREFIX}STATE_FILE must be an absolute path.`);
  const reportFile = env[`${PREFIX}REPORT`]?.trim();
  assert(!reportFile || isAbsolute(reportFile), `${PREFIX}REPORT must be an absolute path.`);
  return { expectedAccountId, profile, region, projectName, owner, stateFile, ...(reportFile && { reportFile }) };
};

const sdkConfig = ({ profile, region }: Options) => ({
  credentials: fromIni({ profile }),
  region,
  maxAttempts: 6,
  ignoreConfiguredEndpointUrls: true,
  requestHandler: createFetchHandler({ requestTimeout: 20_000 })
});

const createClients = (options: Options) => {
  const config = sdkConfig(options);
  return {
    cloudFormation: new CloudFormationClient(config),
    ec2: new EC2Client(config),
    s3: new S3Client(config),
    sts: new STSClient(config),
    httpApis: new ApiGatewayV2Client(config),
    cloudWatch: new CloudWatchClient(config)
  };
};
type Clients = ReturnType<typeof createClients>;

/** The scan's clients, with the same guard as the command: anything but a read is refused before it is sent. */
const scanClients = (options: Options): CostScanClients => {
  const config = sdkConfig(options);
  const guarded = <TClient extends { middlewareStack: { use: (plugin: typeof readOnlyGuard) => void } }>(
    client: TClient
  ) => {
    client.middlewareStack.use(readOnlyGuard);
    return client;
  };
  return {
    cloudFormation: guarded(new CloudFormationClient(config)),
    ecs: guarded(new ECSClient(config)),
    rds: guarded(new RDSClient(config)),
    ec2: guarded(new EC2Client(config)),
    loadBalancers: guarded(new ElasticLoadBalancingV2Client(config)),
    logs: guarded(new CloudWatchLogsClient(config)),
    cloudWatch: guarded(new CloudWatchClient(config)),
    lambda: guarded(new LambdaClient(config)),
    autoScaling: guarded(new AutoScalingClient(config)),
    applicationAutoScaling: guarded(new ApplicationAutoScalingClient(config)),
    httpApis: guarded(new ApiGatewayV2Client(config)),
    s3: guarded(new S3Client(config))
  };
};

/** The canary runs without a Stacktape account, so no Console stage type applies. */
const NOT_SIGNED_IN: ConsoleStageTypes = { state: 'not-signed-in' };

const describeStack = async (client: CloudFormationClient, stackName: string): Promise<Stack | undefined> => {
  try {
    return (await client.send(new DescribeStacksCommand({ StackName: stackName }))).Stacks?.[0];
  } catch (error) {
    if (error instanceof Error && error.name === 'ValidationError' && /does not exist/i.test(error.message)) {
      return undefined;
    }
    throw error;
  }
};

const assertOwned = (stack: Stack, options: Options, state?: State) => {
  const owner = stack.Tags?.find(({ Key }) => Key === OWNER_TAG)?.Value;
  assert(owner === options.owner, `Refusing to touch ${stack.StackName}: its owner tag is ${owner ?? 'missing'}.`);
  assert(!state?.stackId || state.stackId === stack.StackId, `Refusing to touch ${stack.StackName}: its id changed.`);
};

const writeState = (options: Options, state: State) =>
  writeFile(options.stateFile, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });

const readState = async (options: Options, stackName: string): Promise<State> => {
  const state = JSON.parse(await readFile(options.stateFile, 'utf8')) as State;
  assert(state.accountId === options.expectedAccountId, 'The state file belongs to another AWS account.');
  assert(state.owner === options.owner && state.stackName === stackName, 'The state file belongs to another run.');
  return state;
};

let activeChild: ReturnType<typeof Bun.spawn> | undefined;
const stopActiveChild = (signal: NodeJS.Signals = 'SIGTERM') => {
  if (!activeChild) return;
  try {
    process.kill(-activeChild.pid, signal);
  } catch {
    activeChild.kill(signal);
  }
};

/** The source CLI with a temporary home: no stored Stacktape login applies, AWS credentials come from the profile. */
const sourceCliEnvironment = (options: Options, state: State, invocationId: string): Environment => {
  const developerHome = process.env.HOME ?? homedir();
  const env: Environment = {
    ...process.env,
    HOME: state.cliHome,
    USERPROFILE: state.cliHome,
    STACKTAPE_CREDENTIAL_STORE: 'file',
    AWS_CONFIG_FILE: process.env.AWS_CONFIG_FILE ?? join(developerHome, '.aws', 'config'),
    AWS_SHARED_CREDENTIALS_FILE: process.env.AWS_SHARED_CREDENTIALS_FILE ?? join(developerHome, '.aws', 'credentials'),
    AWS_PROFILE: options.profile,
    AWS_DEFAULT_PROFILE: options.profile,
    AWS_SDK_LOAD_CONFIG: '1',
    AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: 'true',
    STP_DISABLE_TELEMETRY: '1',
    STP_INVOCATION_ID: invocationId
  };
  for (const name of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'STACKTAPE_API_KEY']) {
    delete env[name];
  }
  return env;
};

const runSourceCli = async ({
  options,
  state,
  args,
  invocationId,
  agent = true
}: {
  options: Options;
  state: State;
  args: string[];
  invocationId: string;
  /** False runs it as a person would, with the text output delivered as JSON lines. */
  agent?: boolean;
}) => {
  const startedAt = Date.now();
  const child = Bun.spawn({
    cmd: ['bun', 'run', 'scripts/dev.ts', ...args, ...(agent ? ['--agent'] : ['--outputFormat', 'jsonl'])],
    cwd: CLI_DIRECTORY,
    env: sourceCliEnvironment(options, state, invocationId),
    stdout: 'pipe',
    stderr: 'pipe',
    detached: true
  });
  activeChild = child;
  const timer = setTimeout(() => stopActiveChild('SIGKILL'), COMMAND_TIMEOUT_MS);
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited
  ]).finally(() => {
    clearTimeout(timer);
    activeChild = undefined;
  });
  await rm(join(CLI_DIRECTORY, '.stacktape', invocationId), { recursive: true, force: true });
  const records = stdout
    .split(/\r?\n/)
    .filter((line) => line.trim().startsWith('{'))
    .flatMap((line) => {
      try {
        const value: unknown = JSON.parse(line);
        return isRecord(value) ? [value] : [];
      } catch {
        return [];
      }
    });
  const result = records.findLast((record) => record.type === 'result');
  assert(
    exitCode === 0 && result?.ok === true,
    `CLI ${args[0]} failed (${exitCode}): ${String(result?.code)}: ${String(result?.message)}\n${stderr.trim().slice(-2000)}`
  );
  const text = records
    .filter((record) => record.type === 'log' && typeof record.message === 'string')
    .map((record) => String(record.message));
  return { stdout, result, text, seconds: Math.round((Date.now() - startedAt) / 100) / 10 };
};

const stackArgs = (options: Options) => [
  '--projectName',
  options.projectName,
  '--stage',
  STAGE,
  '--region',
  options.region,
  '--profile',
  options.profile
];

const httpApiUrl = async (clients: Clients, apiId: string) => {
  const api = await clients.httpApis.send(new GetApiCommand({ ApiId: apiId }));
  assert(api.ApiEndpoint, 'The HTTP API of the canary stage has no endpoint.');
  return api.ApiEndpoint;
};

/** Requests spread over a few minutes, so the busy hour stands out from the background. */
const sendTraffic = async (url: string, requests: number) => {
  let ok = 0;
  for (let index = 0; index < requests; index += 1) {
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
    if (response?.ok) ok += 1;
    await sleep(500);
  }
  return ok;
};

/** Waits until CloudWatch has a datapoint for the service's CPU and the HTTP API's requests. */
const waitForMetrics = async (clients: Clients, clusterName: string, serviceName: string, apiId: string) => {
  const deadline = Date.now() + METRICS_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const now = new Date();
    const response = await clients.cloudWatch.send(
      new GetMetricDataCommand({
        StartTime: new Date(now.getTime() - 3 * 3_600_000),
        EndTime: now,
        MetricDataQueries: [
          {
            Id: 'cpu',
            MetricStat: {
              Metric: {
                Namespace: 'AWS/ECS',
                MetricName: 'CPUUtilization',
                Dimensions: [
                  { Name: 'ClusterName', Value: clusterName },
                  { Name: 'ServiceName', Value: serviceName }
                ]
              },
              Period: 60,
              Stat: 'Maximum'
            }
          },
          {
            Id: 'requests',
            MetricStat: {
              Metric: {
                Namespace: 'AWS/ApiGateway',
                MetricName: 'Count',
                Dimensions: [{ Name: 'ApiId', Value: apiId }]
              },
              Period: 60,
              Stat: 'Sum'
            }
          }
        ]
      })
    );
    const counts = Object.fromEntries(
      (response.MetricDataResults ?? []).map((result) => [result.Id, result.Values?.length ?? 0])
    );
    if ((counts.cpu ?? 0) > 0 && (counts.requests ?? 0) > 0) return;
    await sleep(30_000);
  }
  throw new Error('CloudWatch had no ECS and HTTP API metrics for the canary after 20 minutes.');
};

const byRule = (findings: Finding[], ruleId: string) => findings.find((finding) => finding.ruleId === ruleId);

/** Step 1: the shipped command, as a user runs it. */
const checkCliScan = async (options: Options, state: State, report: Record<string, unknown>, secret: string) => {
  const { stdout, result, seconds } = await runSourceCli({
    options,
    state,
    args: ['cost', ...stackArgs(options)],
    invocationId: `cost-canary-scan-${Date.now()}`
  });
  assert(!stdout.includes(secret), 'The scan output contains the service environment value.');
  const scan = (isRecord(result?.data) ? result.data.result : undefined) as CostAgentResultV1 | undefined;
  assert(scan?.schemaVersion === 'stacktape.cost.v1', 'The agent result has no stacktape.cost.v1 schema.');
  assert(scan.findingFormatVersion === 1, 'The finding format version is not 1.');
  const stage = scan.stages.find((candidate) => candidate.stackName === state.stackName);
  assert(stage, 'The scan did not include the canary stage.');
  assert(
    stage.stageType.type === 'non-production' && stage.stageType.decidedBy.includes('stackConfig.stageType'),
    `The stage type was not read from the deployed config: ${JSON.stringify(stage.stageType)}.`
  );
  assert(!stage.unreadable.length, `The scan could not read: ${stage.unreadable.join('; ')}.`);
  // The deploy estimate of the deployed config. eu-west-1 list prices: 1 vCPU + 2 GB Fargate is about $36 a month, a
  // NAT gateway about $33 plus $3.65 for its address. The HTTP API bills per request only.
  assert(stage.estimate.basis === 'deployed-config', `The stage has no estimate: ${JSON.stringify(stage.estimate)}.`);
  const fixedUsd = stage.estimate.summary.fixed.monthlyUsd;
  assert(fixedUsd > 36 + 33 && fixedUsd < 400, `The fixed estimate ${fixedUsd} is not plausible.`);
  for (const ruleId of ['oversized-fargate-service', 'nat-gateway-low-traffic', 'non-production-always-on']) {
    assert(
      !byRule(stage.findings, ruleId),
      `${ruleId} spoke about a stack minutes old; it must wait for a week of data.`
    );
  }
  const spot = byRule(stage.findings, 'non-production-container-on-demand') as ChangeFinding | undefined;
  assert(spot?.kind === 'change' && spot.monthlySavingUsd === null, 'The Spot finding is missing or carries a saving.');
  assert(
    spot.edits[0]?.path.join('.') === 'resources.web.properties.resources.useSpotInstances' &&
      spot.edits[0].stageScoped &&
      spot.warnings.some((warning) => warning.includes('two minutes')),
    'The Spot finding lacks its edit or warnings.'
  );
  const arm = byRule(stage.findings, 'x86-may-run-on-arm64');
  assert(arm?.kind === 'investigate' && arm.monthlySavingUsd === null, 'The arm64 investigation is missing or priced.');
  for (const finding of stage.findings.filter((candidate) => candidate.kind === 'investigate')) {
    assert(
      !('edits' in finding) && !/\$\d/.test(finding.title),
      `The investigation ${finding.ruleId} offers an edit or a figure.`
    );
  }
  assert(stage.savingUsd === null, `No priced change applies, yet the stage saves ${String(stage.savingUsd)}.`);
  assert(scan.metricReads.metrics > 0 && scan.metricReads.estimatedCostUsd < 0.01, 'Metric reads were not reported.');
  assert(scan.prices.asOf && ['downloaded', 'cached', 'bundled'].includes(scan.prices.source), 'Prices were not read.');
  // The HTTP API bills per request, which the scan does not measure, so the amount is at most a lower bound. The
  // service's Cloud Map registration has no price in the snapshot: the cost is then unknown, never a lower number.
  assert(
    stage.estimate.notMeasured.some((charge) => charge.startsWith('HTTP API requests')),
    `The estimate does not say the HTTP API requests were not measured: ${JSON.stringify(stage.estimate.notMeasured)}.`
  );
  assert(
    (stage.estimate.knownMonthlyUsd === null) === stage.estimate.unknownBecause.length > 0,
    `The known cost ${String(stage.estimate.knownMonthlyUsd)} disagrees with ${JSON.stringify(stage.estimate.unknownBecause)}.`
  );
  if (scan.totals.nowUsd === null || scan.totals.notMeasured.length) {
    assert(scan.fee.kind === 'withheld', 'The fee is shown for an unknown or incomplete total.');
  } else {
    assert(
      scan.fee.kind === 'what-if' && scan.fee.feeBeforeUsd === whatIfFeeUsd(scan.totals.nowUsd),
      'The fee what-if does not use the fee helper.'
    );
  }

  // What a person sees: the same scan without --agent.
  const person = await runSourceCli({
    options,
    state,
    args: ['cost', ...stackArgs(options)],
    invocationId: `cost-canary-text-${Date.now()}`,
    agent: false
  });
  assert(!person.stdout.includes(secret), 'The text output contains the service environment value.');
  assert(
    person.text.some((line) => line.includes(state.stackName)),
    'The text output does not name the stage.'
  );
  report.cliScan = {
    seconds,
    estimate: stage.estimate,
    findings: stage.findings.map(({ ruleId, kind, monthlySavingUsd, title }) => ({
      ruleId,
      kind,
      monthlySavingUsd,
      title
    })),
    metricReads: scan.metricReads,
    prices: scan.prices,
    totals: scan.totals,
    fee: scan.fee,
    text: person.text
  };
};

/**
 * Step 2: the same reads in-process, with the history minimum lowered so the history rules run on real data. Its
 * amounts qualify the rules only; they belong in no document or example.
 */
const checkHistoryRules = async (options: Options, state: State, report: Record<string, unknown>, secret: string) => {
  const clients = scanClients(options);
  const [stack] = await listStacktapeStacks(clients, { stage: STAGE, projectName: options.projectName });
  assert(stack, 'The stack list does not include the canary stage.');
  // A window that ends after the current hour, so the minutes of data in it count.
  const takenAt = new Date(windowEndFor(new Date()).getTime() + 3_600_000);
  const identity = await createClients(options).sts.send(new GetCallerIdentityCommand({}));
  const { facts } = await readStageFacts({
    clients,
    stack,
    awsAccountId: identity.Account!,
    region: options.region,
    takenAt,
    windowDays: SCAN_WINDOW_DAYS,
    consoleStageTypes: NOT_SIGNED_IN
  });
  assert(!facts.unreadable.length, `The scan could not read: ${facts.unreadable.join('; ')}.`);
  const requests = metricRequests(facts);
  const metrics = await readMetrics({
    cloudWatch: clients.cloudWatch,
    requests,
    windowEnd: windowEndFor(takenAt),
    windowDays: SCAN_WINDOW_DAYS
  });
  assert(!metrics.unreadable.length, `CloudWatch did not return: ${metrics.unreadable.join(', ')}.`);
  const loaded = await loadPriceSnapshot();
  const catalog = await createSnapshotPriceSource(loaded.snapshot).getPrices(priceProducts(facts));
  const snapshot = buildSnapshot({
    facts,
    takenAt,
    metrics: metrics.series,
    prices: resolvePrices(catalog, options.region)
  });
  assert(!JSON.stringify(snapshot).includes(secret), 'The snapshot contains the service environment value.');
  const supportsEdit = createConfigEditSupport();
  const findings = runCostRules(snapshot, { minimumDaysOverride: 0, supportsEdit });
  // What the rules saw, so a failed assertion below explains itself.
  const hoursWithData = Object.fromEntries(
    Object.entries(snapshot.metrics).map(([key, series]) => [
      key,
      series.values.filter((value) => value !== null).length
    ])
  );
  report.historyInputs = {
    services: facts.containerServices.map(
      ({ resourceName, capacity, desiredCount, autoscaling, sizeSince, cpuVcpu, memoryMiB }) => ({
        resourceName,
        capacity,
        desiredCount,
        autoscaling,
        sizeSince,
        cpuVcpu,
        memoryMiB
      })
    ),
    natGateways: facts.natGateways,
    httpApis: facts.httpApis.length,
    hoursWithData,
    prices: { source: loaded.origin, asOf: loaded.snapshot.createdAt },
    findings: findings.map(({ ruleId, kind, monthlySavingUsd }) => ({ ruleId, kind, monthlySavingUsd }))
  };

  // The idle 1 vCPU, 2 GB task: CPU drops to the smallest size that allows 2 GB, memory stays.
  const resize = byRule(findings, 'oversized-fargate-service') as ChangeFinding | undefined;
  assert(resize?.kind === 'change', 'An idle 1 vCPU, 2 GB service did not get the CPU resize.');
  assert(
    resize.edits.length === 1 &&
      resize.edits[0]!.path.join('.') === 'resources.web.properties.resources.cpu' &&
      resize.edits[0]!.set.state === 'present' &&
      resize.edits[0]!.set.value === 0.25,
    `The resize edit is not CPU to 0.25 vCPU alone: ${JSON.stringify(resize.edits)}.`
  );
  const vcpuLine = stageCost(snapshot).lines.find((line) => line.id === 'web:fargate-vcpu');
  assert(vcpuLine, 'The stage has no vCPU line for web.');
  const expectedSaving = vcpuLine.quantityPerMonth * vcpuLine.unitPriceUsd * 0.75;
  assert(
    resize.monthlySavingUsd !== null && Math.abs(resize.monthlySavingUsd - expectedSaving) < 0.01,
    `The resize saving ${resize.monthlySavingUsd} is not three quarters of the vCPU line (${expectedSaving.toFixed(2)}).`
  );

  // Two quiet gateways: priced as `ha-ec2` when every hour's peaks were read, otherwise worth a look without a figure.
  const nat = byRule(findings, 'nat-gateway-low-traffic') as ChangeFinding | InvestigateFinding | undefined;
  assert(nat, 'The NAT gateways got no finding.');
  assert(
    nat.warnings.some((warning) => warning.includes('new IP address')) &&
      typeof nat.evidence.facts.gatewaysMonthlyUsd === 'number',
    'The NAT finding lacks its evidence or the address warning.'
  );
  if (nat.kind === 'change') {
    const gatewaysUsd = nat.evidence.facts.gatewaysMonthlyUsd as number;
    assert(
      nat.edits.length === 1 &&
        nat.edits[0]!.path.join('.') === 'stackConfig.nat' &&
        nat.edits[0]!.set.state === 'present' &&
        nat.edits[0]!.set.value === 'ha-ec2' &&
        nat.monthlySavingUsd !== null &&
        nat.monthlySavingUsd > 0 &&
        nat.monthlySavingUsd < gatewaysUsd,
      `The NAT change is not ha-ec2 priced below the gateways: ${JSON.stringify({ edits: nat.edits, saving: nat.monthlySavingUsd })}.`
    );
  } else {
    assert(nat.monthlySavingUsd === null && !('edits' in nat), 'The NAT investigation offers an edit or a figure.');
  }

  // Sleep is priced only with an edit this release accepts; otherwise it is at most an investigation.
  const sleepFinding = byRule(findings, 'non-production-always-on');
  assert(
    !sleepFinding ||
      sleepFinding.kind === 'investigate' ||
      (sleepFinding.edits[0]!.path.join('.') === 'stackConfig.sleep' &&
        supportsEdit({
          path: ['stackConfig', 'sleep'],
          value: sleepFinding.edits[0]!.set.state === 'present' ? sleepFinding.edits[0]!.set.value : null
        })),
    'Sleep is offered with an edit this release does not accept.'
  );

  // Every priced change applies once; changes to the same lines are repriced together, never added up.
  const scenario = stageScenario(snapshot, findings);
  const together = scenario.before.totalUsd - scenario.after.totalUsd;
  const priced = findings.filter((finding) => finding.kind === 'change' && finding.monthlySavingUsd !== null);
  const added = priced.reduce((sum, finding) => sum + finding.monthlySavingUsd!, 0);
  const largest = Math.max(0, ...priced.map((finding) => finding.monthlySavingUsd!));
  assert(
    scenario.applied.toSorted().join() ===
      priced
        .map((finding) => finding.key)
        .toSorted()
        .join() &&
      together <= added + 0.01 &&
      together >= largest - 0.01,
    `The stage total applies ${scenario.applied.join(', ')}, saving ${together.toFixed(2)} (added up ${added.toFixed(2)}).`
  );
  report.historyRules = {
    note: 'Qualification only: history minimum 0. These amounts belong in no document or example.',
    findings: findings.map(({ ruleId, kind, monthlySavingUsd, title }) => ({ ruleId, kind, monthlySavingUsd, title })),
    before: Math.round(scenario.before.totalUsd * 100) / 100,
    after: Math.round(scenario.after.totalUsd * 100) / 100,
    skipped: scenario.skipped
  };
};

const isMissing = (error: unknown, names: string[]) =>
  error instanceof Error && (names.includes(error.name) || /not ?found|does not exist/i.test(error.message));

const cleanup = async (clients: Clients, options: Options, stackName: string) => {
  const state = await readState(options, stackName);
  const stack = await describeStack(clients.cloudFormation, stackName);
  const verification: Record<string, unknown> = {};
  if (stack) {
    assertOwned(stack, options, state);
    try {
      await runSourceCli({
        options,
        state,
        args: ['delete', ...stackArgs(options), '--autoConfirmOperation'],
        invocationId: `cost-canary-delete-${Date.now()}`
      });
      verification.deletedBy = 'stacktape delete';
    } catch (cliError) {
      console.warn(`Stacktape delete failed; deleting the owned stack directly. ${String(cliError).slice(0, 400)}`);
      await clients.cloudFormation.send(new DeleteStackCommand({ StackName: stack.StackId }));
      verification.deletedBy = 'CloudFormation DeleteStack after a failed stacktape delete';
    }
    const waited = await waitUntilStackDeleteComplete(
      { client: clients.cloudFormation, maxWaitTime: 30 * 60, minDelay: 5, maxDelay: 20 },
      { StackName: stack.StackId! }
    );
    assert(waited.state === 'SUCCESS', `CloudFormation did not confirm deletion of ${stackName}: ${waited.state}.`);
  }
  assert(!(await describeStack(clients.cloudFormation, stackName)), `${stackName} still exists.`);
  verification.stack = 'absent';
  if (state.deploymentBucket) {
    const gone = await clients.s3.send(new HeadBucketCommand({ Bucket: state.deploymentBucket })).then(
      () => false,
      (error: unknown) => isMissing(error, ['NotFound', 'NoSuchBucket'])
    );
    assert(gone, `The deployment bucket ${state.deploymentBucket} still exists.`);
    verification.deploymentBucket = 'absent';
  }
  if (state.natGatewayIds?.length) {
    const response = await clients.ec2.send(new DescribeNatGatewaysCommand({ NatGatewayIds: state.natGatewayIds }));
    const remaining = (response.NatGateways ?? []).filter(
      (gateway) => !['deleted', 'deleting'].includes(gateway.State ?? '')
    );
    assert(
      !remaining.length,
      `NAT gateways still exist: ${remaining.map((gateway) => gateway.NatGatewayId).join(', ')}.`
    );
    verification.natGateways = `${state.natGatewayIds.length} deleted`;
  }
  await rm(state.workDirectory, { recursive: true, force: true });
  await rm(state.cliHome, { recursive: true, force: true });
  await writeState(options, { ...state, cleanupVerifiedAt: new Date().toISOString() });
  return verification;
};

const cleanupCommand = (options: Options) =>
  [
    `${PREFIX}DEPLOY=1`,
    `${PREFIX}EXPECTED_ACCOUNT_ID=${options.expectedAccountId}`,
    `${PREFIX}PROFILE=${options.profile}`,
    `${PREFIX}REGION=${options.region}`,
    `${PREFIX}PROJECT_NAME=${options.projectName}`,
    `${PREFIX}OWNER=${options.owner}`,
    `${PREFIX}STATE_FILE=${options.stateFile}`,
    'pnpm --filter @stacktape/cli run test:real-aws-cost-canary -- --cleanup-only'
  ].join(' ');

export const runCostCanary = async ({ cleanupOnly = false }: { cleanupOnly?: boolean } = {}) => {
  const options = resolveOptions();
  const clients = createClients(options);
  const stackName = `${options.projectName}-${STAGE}`;
  const report: Record<string, unknown> = { kind: 'stacktape-cost-canary', region: options.region, stackName };
  const writeReport = () =>
    options.reportFile ? writeFile(options.reportFile, `${JSON.stringify(report, null, 2)}\n`) : Promise.resolve();
  let deployAttempted = false;
  let bodyError: unknown;
  let cleanupError: unknown;
  const onSignal = (signal: NodeJS.Signals) => stopActiveChild(signal);
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  try {
    const identity = await clients.sts.send(new GetCallerIdentityCommand({}));
    assert(
      identity.Account === options.expectedAccountId,
      `AWS credentials resolved to account ${identity.Account}, not the expected ${options.expectedAccountId}.`
    );
    if (cleanupOnly) {
      report.cleanup = await cleanup(clients, options, stackName);
      return;
    }
    assert(
      !(await describeStack(clients.cloudFormation, stackName)),
      `Refusing to mutate existing stack ${stackName}.`
    );
    const workDirectory = await mkdtemp(join(tmpdir(), 'stacktape-cost-canary-'));
    const state: State = {
      accountId: options.expectedAccountId,
      region: options.region,
      projectName: options.projectName,
      stage: STAGE,
      stackName,
      owner: options.owner,
      workDirectory,
      cliHome: join(workDirectory, 'home')
    };
    await mkdir(state.cliHome, { recursive: true });
    await writeState(options, state);
    const secret = `costcanary-env-${randomBytes(8).toString('hex')}`;
    const config = (await readFile(FIXTURE, 'utf8'))
      .replace(/(name: stacktape-canary-owner\n\s+value: )local/, `$1${options.owner}`)
      .replace(/(name: CANARY_VALUE\n\s+value: )local-placeholder/, `$1${secret}`);
    assert(config.includes(secret) && config.includes(options.owner), 'The fixture placeholders were not replaced.');
    await writeFile(join(workDirectory, 'stacktape.yml'), config);

    // A rejected preflight above authorizes no cleanup; from here on, cleanup always runs.
    deployAttempted = true;
    const deploy = await runSourceCli({
      options,
      state,
      args: [
        'deploy',
        '--configPath',
        join(workDirectory, 'stacktape.yml'),
        '--currentWorkingDirectory',
        workDirectory,
        ...stackArgs(options),
        '--autoConfirmOperation'
      ],
      invocationId: `cost-canary-deploy-${Date.now()}`
    });
    report.deploySeconds = deploy.seconds;
    const stack = await describeStack(clients.cloudFormation, stackName);
    assert(stack?.StackId, `${stackName} was not created.`);
    assertOwned(stack, options);
    const [scanned] = await listStacktapeStacks(clients, { stage: STAGE, projectName: options.projectName });
    const bucket = scanned?.stackInfo?.metadata?.deploymentBucket?.value;
    const facts = scanned
      ? (
          await readStageFacts({
            clients: scanClients(options),
            stack: scanned,
            awsAccountId: options.expectedAccountId,
            region: options.region,
            takenAt: new Date(),
            windowDays: SCAN_WINDOW_DAYS,
            consoleStageTypes: NOT_SIGNED_IN
          })
        ).facts
      : undefined;
    Object.assign(state, {
      stackId: stack.StackId,
      ...(typeof bucket === 'string' ? { deploymentBucket: bucket } : {}),
      natGatewayIds: facts?.natGateways.map((gateway) => gateway.natGatewayId) ?? []
    });
    await writeState(options, state);
    const service = facts?.containerServices[0];
    const api = facts?.httpApis[0];
    assert(service && api?.resourceName === 'web', 'The scan did not find the web service and its HTTP API.');
    assert(facts.natGateways.length > 0, 'The stage has no NAT gateway of its own.');

    report.okRequests = await sendTraffic(await httpApiUrl(clients, api.apiId), 240);
    assert(Number(report.okRequests) > 200, `Only ${String(report.okRequests)} of 240 requests succeeded.`);
    await waitForMetrics(clients, service.clusterName, service.serviceName, api.apiId);
    await checkCliScan(options, state, report, secret);
    await checkHistoryRules(options, state, report, secret);
  } catch (error) {
    bodyError = error;
  } finally {
    if (deployAttempted) {
      try {
        report.cleanup = await cleanup(clients, options, stackName);
      } catch (error) {
        cleanupError = error;
      }
    }
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    if (bodyError) report.error = String(bodyError);
    if (cleanupError) report.cleanupError = String(cleanupError);
    await writeReport();
  }
  console.info(JSON.stringify(report, null, 2));
  if (cleanupError) {
    console.error(`Cleanup did not finish. Run:\n${cleanupCommand(options)}`);
    throw cleanupError;
  }
  if (bodyError) throw bodyError;
};

if (import.meta.main) {
  runCostCanary({ cleanupOnly: process.argv.includes('--cleanup-only') }).catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
