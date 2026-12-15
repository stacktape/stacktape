/**
 * `stacktape cost` only reads, needs a signed-in user, and never reports "nothing to save" when its rules did not run.
 * The source CLI runs as a child process against a control-plane fake with no connected AWS account and a loopback AWS
 * fake that records every request and answers only the stack list and the caller identity. A signed-in run must finish
 * without connecting an account, without a Console write and without a single AWS request that is not a read.
 */
import { stageSavingsInputSchema, type StageSavingsResponse } from '@stacktape/console-api/cost-findings';
import { afterAll, afterEach, beforeAll, describe, expect, test as bunTest } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildOperationsCli } from '../../scripts/operations/cli-process';
import { startControlPlaneFake } from './control-plane-fake';

const test = (name: string, fn: () => Promise<void>) => bunTest(name, fn, 120_000);

const cliRoot = resolve(import.meta.dir, '..', '..');

/** The current CLI source, bundled once: unlike `scripts/dev.ts` it finds helper Lambda artifacts under its cwd. */
let cli: Awaited<ReturnType<typeof buildOperationsCli>>;
beforeAll(async () => {
  cli = await buildOperationsCli();
}, 120_000);
afterAll(async () => {
  await cli?.close();
});
const ACCOUNT = '111111111111';
const API_KEY = 'cost-read-only-fake-do-not-use';
/** Placeholder local keys: the AWS fake accepts any signature. */
const LOCAL_KEY_ID = 'AKIAFAKECOSTSCAN';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** One AWS request, named the way each protocol names its operation. */
type AwsRequest = { operation: string; method: string; read: boolean };

const READ = /^(Describe|List|Get)[A-Z]/;

const stackInfo = {
  metadata: { deploymentBucket: { showDuringPrint: false, value: 'shop-dev-bucket' } },
  customOutputs: {},
  resources: {
    worker: {
      resourceType: 'function',
      referencableParams: {},
      links: {},
      outputs: {},
      cloudformationChildResources: { WorkerFunction: { cloudformationResourceType: 'AWS::Lambda::Function' } }
    }
  }
};

const describeStacksResponse = `<DescribeStacksResponse xmlns="http://cloudformation.amazonaws.com/doc/2010-05-15/">
  <DescribeStacksResult><Stacks><member>
    <StackName>shop-dev</StackName>
    <StackId>arn:aws:cloudformation:eu-west-1:${ACCOUNT}:stack/shop-dev/abc</StackId>
    <StackStatus>UPDATE_COMPLETE</StackStatus>
    <CreationTime>2026-06-01T00:00:00Z</CreationTime>
    <LastUpdatedTime>2026-11-20T00:00:00Z</LastUpdatedTime>
    <Tags>
      <member><Key>stp:stage</Key><Value>dev</Value></member>
      <member><Key>stp:project-name</Key><Value>shop</Value></member>
    </Tags>
    <Outputs>
      <member><OutputKey>StpDeploymentVersion</OutputKey><OutputValue>v000012</OutputValue></member>
      <member><OutputKey>StpStackInfoMap</OutputKey><OutputValue>${JSON.stringify(stackInfo)
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('"', '&quot;')}</OutputValue></member>
    </Outputs>
  </member></Stacks></DescribeStacksResult>
  <ResponseMetadata><RequestId>fake</RequestId></ResponseMetadata>
</DescribeStacksResponse>`;

const listStackResourcesResponse = `<ListStackResourcesResponse xmlns="http://cloudformation.amazonaws.com/doc/2010-05-15/">
  <ListStackResourcesResult><StackResourceSummaries><member>
    <LogicalResourceId>WorkerFunction</LogicalResourceId>
    <PhysicalResourceId>shop-dev-worker</PhysicalResourceId>
    <ResourceType>AWS::Lambda::Function</ResourceType>
    <ResourceStatus>CREATE_COMPLETE</ResourceStatus>
    <LastUpdatedTimestamp>2026-06-01T00:00:00Z</LastUpdatedTimestamp>
  </member></StackResourceSummaries></ListStackResourcesResult>
  <ResponseMetadata><RequestId>fake</RequestId></ResponseMetadata>
</ListStackResourcesResponse>`;

/**
 * Answers GetCallerIdentity, DescribeStacks and ListStackResources; refuses every other request with AccessDenied, so the scan reads as
 * far as it can and reports the rest as unreadable. Records the operation of every request, whatever its protocol:
 * the query protocol's `Action`, the JSON protocol's `X-Amz-Target`, the CBOR protocol's path, or a REST method.
 */
const startAwsFake = async () => {
  const requests: AwsRequest[] = [];
  const server = createServer(async (request: IncomingMessage, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString('utf8');
    const method = request.method ?? 'GET';
    const target = request.headers['x-amz-target'];
    const path = request.url ?? '/';
    const cborOperation = /\/operation\/([A-Za-z]+)/.exec(path)?.[1];
    const queryAction =
      request.headers['content-type']?.includes('x-www-form-urlencoded') && new URLSearchParams(body).get('Action');
    const operation =
      (typeof target === 'string' ? target.split('.').at(-1) : undefined) ??
      cborOperation ??
      (queryAction || `${method} ${path.split('?')[0]}`);
    const named = typeof target === 'string' || cborOperation || queryAction;
    requests.push({ operation, method, read: named ? READ.test(operation) : method === 'GET' || method === 'HEAD' });

    if (operation === 'GetCallerIdentity') {
      response.writeHead(200, { 'content-type': 'text/xml' });
      response.end(`<GetCallerIdentityResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/">
  <GetCallerIdentityResult><Arn>arn:aws:iam::${ACCOUNT}:user/cost</Arn><UserId>AIDAFAKE</UserId><Account>${ACCOUNT}</Account></GetCallerIdentityResult>
  <ResponseMetadata><RequestId>fake</RequestId></ResponseMetadata>
</GetCallerIdentityResponse>`);
      return;
    }
    if (operation === 'DescribeStacks' || operation === 'ListStackResources') {
      response.writeHead(200, { 'content-type': 'text/xml' });
      response.end(operation === 'DescribeStacks' ? describeStacksResponse : listStackResourcesResponse);
      return;
    }
    // JSON and REST-JSON services (ECS, Logs, Lambda) read a JSON error; the others read XML.
    if (typeof target === 'string' || path.startsWith('/2015-03-31/')) {
      response.writeHead(403, {
        'content-type': 'application/json',
        'x-amzn-errortype': 'AccessDeniedException'
      });
      response.end(JSON.stringify({ __type: 'AccessDeniedException', message: 'The AWS fake refuses this.' }));
      return;
    }
    response.writeHead(403, { 'content-type': 'text/xml' });
    response.end(
      '<ErrorResponse><Error><Type>Sender</Type><Code>AccessDenied</Code><Message>The AWS fake refuses this.</Message></Error><RequestId>fake</RequestId></ErrorResponse>'
    );
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('The AWS fake did not bind a TCP port.');
  cleanups.push(
    () =>
      new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      })
  );
  return { endpoint: `http://127.0.0.1:${address.port}`, requests };
};

const NO_FINDINGS: StageSavingsResponse = { proposed: [], tooLittleHistory: [] };

const runCost = async ({
  consoleEndpoint,
  awsEndpoint,
  signedIn = true,
  args = []
}: {
  consoleEndpoint: string;
  awsEndpoint: string;
  signedIn?: boolean;
  args?: string[];
}) => {
  const home = await mkdtemp(join(tmpdir(), 'stacktape-cost-read-only-'));
  cleanups.push(() => rm(home, { recursive: true, force: true }));
  // `cost` never deploys a helper Lambda; an empty artifact directory satisfies the startup inventory, so the test
  // does not depend on artifacts built in the checkout (CI's PR tier builds none).
  await mkdir(join(home, '__stacktape-dist', 'dev', 'helper-lambdas'), { recursive: true });
  const child = Bun.spawn(
    [
      process.execPath,
      '--preload',
      join(cliRoot, 'scripts', 'network-guard-preload.ts'),
      cli.path,
      'cost',
      '--region',
      'eu-west-1',
      '--outputFormat',
      'jsonl',
      ...args
    ],
    {
      cwd: home,
      env: {
        PATH: process.env.PATH ?? '',
        HOME: home,
        XDG_CONFIG_HOME: join(home, '.config'),
        XDG_CACHE_HOME: join(home, '.cache'),
        TMPDIR: tmpdir(),
        CI: '1',
        NO_COLOR: '1',
        AWS_EC2_METADATA_DISABLED: 'true',
        AWS_ENDPOINT_URL: awsEndpoint,
        AWS_ACCESS_KEY_ID: LOCAL_KEY_ID,
        AWS_SECRET_ACCESS_KEY: 'cost-read-only-fake',
        ...(signedIn && { STACKTAPE_API_KEY: API_KEY }),
        STP_CUSTOM_TRPC_API_ENDPOINT: consoleEndpoint,
        SKIP_LOADING_ENV: '1',
        STP_DISABLE_TELEMETRY: '1',
        STP_SKIP_COST_DISCOVERY: '1',
        STP_DEV_MODE: 'true'
      },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe'
    }
  );
  const timeout = setTimeout(() => child.kill('SIGKILL'), 100_000);
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited
  ]);
  clearTimeout(timeout);
  return { exitCode, stdout, stderr };
};

describe('stacktape cost', () => {
  test('signed in without a connected account, it scans with local credentials and sends nothing but reads', async () => {
    const controlPlane = await startControlPlaneFake({
      projectName: 'shop',
      connectedAwsAccounts: [],
      stageSavings: () => NO_FINDINGS
    });
    cleanups.push(controlPlane.close);
    const aws = await startAwsFake();
    const run = await runCost({ consoleEndpoint: controlPlane.endpoint, awsEndpoint: aws.endpoint });

    expect(run.exitCode, run.stdout + run.stderr).toBe(0);
    // It reached the stage's resources: the stack list, its resources, the deployed config and the function.
    const operations = aws.requests.map(({ operation }) => operation);
    expect(operations).toContain('DescribeStacks');
    expect(operations).toContain('ListStackResources');
    expect(operations).toContain('GET /shop-dev-bucket/stp-template/v000012.yml');
    expect(operations.some((operation) => operation.includes('shop-dev-worker'))).toBe(true);
    // Not one request that creates, changes or deletes anything.
    expect(aws.requests.filter(({ read }) => !read)).toEqual([]);
    // The Console was asked for the stage types and for the savings, never for a connection, a recorded operation or
    // another write. The stage's cost is unknown (its config could not be read), so there is no fee line and the plan is
    // not asked for.
    expect(controlPlane.calls.map(({ procedure }) => procedure)).toEqual(['currentUserAndOrgData', 'stageSavings']);
    expect(controlPlane.calls.every(({ apiKey }) => apiKey === API_KEY)).toBe(true);
    // The endpoint's strict schema accepts what it was sent about the stage.
    expect(stageSavingsInputSchema.parse(controlPlane.calls[1]!.input)).toMatchObject({
      awsAccountId: ACCOUNT,
      stackName: 'shop-dev',
      functions: []
    });
    expect(controlPlane.unexpectedProcedures).toEqual([]);
    expect(run.stdout).toContain('shop-dev');
    expect(run.stdout).toContain('Stacktape fee: not shown, because the total of the scanned stacks is unknown.');
    expect(run.stdout).not.toContain('Connect an AWS account');
    if (process.env.COST_READ_ONLY_DEBUG) console.log(aws.requests, run.stdout);
  });

  test('prints what the rules answer, and offers no edit this CLI does not accept', async () => {
    const finding = (ruleId: string, title: string, property: string) => ({
      ruleId,
      ruleVersion: 1,
      key: `${ruleId}:worker`,
      awsAccountId: ACCOUNT,
      region: 'eu-west-1',
      stackName: 'shop-dev',
      stackId: `arn:aws:cloudformation:eu-west-1:${ACCOUNT}:stack/shop-dev/abc`,
      projectName: 'shop',
      stage: 'dev',
      deploymentVersion: 'v000012',
      resourceName: 'worker',
      resourceType: 'function',
      title,
      evidence: { windowDays: 14, coverage: 1, facts: {}, summary: 'Seen by the fake rules.' },
      risk: 'none' as const,
      warnings: [],
      kind: 'change' as const,
      monthlySavingUsd: null,
      edits: [
        {
          resourceName: 'worker',
          path: ['resources', 'worker', 'properties', property],
          expect: [{ state: 'absent' as const }],
          set: { state: 'present' as const, value: 'arm64' },
          stageScoped: false
        }
      ],
      effects: []
    });
    const controlPlane = await startControlPlaneFake({
      projectName: 'shop',
      connectedAwsAccounts: [],
      stageSavings: () => ({
        proposed: [
          { finding: finding('fake-known-option', 'Run worker on arm64', 'architecture') },
          { finding: finding('fake-newer-option', 'Use an option of a newer CLI', 'optionOfANewerCli') }
        ],
        tooLittleHistory: [
          { ruleId: 'fake-waits', label: 'the size of worker', minimumDays: 7, observedDays: 2, resourceName: 'worker' }
        ]
      })
    });
    cleanups.push(controlPlane.close);
    const aws = await startAwsFake();
    const run = await runCost({ consoleEndpoint: controlPlane.endpoint, awsEndpoint: aws.endpoint });

    expect(run.exitCode, run.stdout + run.stderr).toBe(0);
    expect(run.stdout).toContain('Run worker on arm64');
    expect(run.stdout).not.toContain('Use an option of a newer CLI');
    expect(run.stdout).toContain('Not checked yet, for lack of history:');
  });

  test('signed out, it says that it needs a free account before AWS or the Console is asked anything', async () => {
    const controlPlane = await startControlPlaneFake({
      projectName: 'shop',
      connectedAwsAccounts: [],
      stageSavings: () => NO_FINDINGS
    });
    cleanups.push(controlPlane.close);
    const aws = await startAwsFake();
    const run = await runCost({
      consoleEndpoint: controlPlane.endpoint,
      awsEndpoint: aws.endpoint,
      signedIn: false
    });

    expect(run.exitCode).not.toBe(0);
    expect(run.stdout).toContain('CONSOLE_SIGN_IN_REQUIRED');
    expect(run.stdout).toContain('A free account is enough');
    expect(run.stdout).toContain('stacktape login');
    expect(run.stdout).toContain('STACKTAPE_API_KEY');
    expect(aws.requests).toEqual([]);
    expect(controlPlane.calls).toEqual([]);
  });

  test('a Console that does not know the savings check fails the command, never "nothing to save"', async () => {
    const controlPlane = await startControlPlaneFake({ projectName: 'shop', connectedAwsAccounts: [] });
    cleanups.push(controlPlane.close);
    const aws = await startAwsFake();
    const run = await runCost({ consoleEndpoint: controlPlane.endpoint, awsEndpoint: aws.endpoint });

    expect(run.exitCode).not.toBe(0);
    expect(run.stdout).toContain('COST_SAVINGS_NOT_CHECKED');
    expect(run.stdout).toContain('your stages were not checked for savings');
    expect(run.stdout).toContain('stacktape upgrade');
    expect(run.stdout).not.toMatch(/nothing to change|no savings/i);
    expect(controlPlane.unexpectedProcedures).toEqual(['stageSavings']);
  });

  test('an unreachable Console fails the command before AWS is asked anything', async () => {
    const controlPlane = await startControlPlaneFake({ projectName: 'shop', connectedAwsAccounts: [] });
    await controlPlane.close();
    const aws = await startAwsFake();
    const run = await runCost({ consoleEndpoint: controlPlane.endpoint, awsEndpoint: aws.endpoint });

    expect(run.exitCode).not.toBe(0);
    expect(run.stdout).toContain('COST_SAVINGS_NOT_CHECKED');
    expect(run.stdout).toContain('your stages were not checked for savings');
    expect(run.stdout).not.toMatch(/nothing to change|no savings/i);
    expect(aws.requests).toEqual([]);
  });

  test('--aws-account is refused before AWS or the Console is asked anything', async () => {
    const controlPlane = await startControlPlaneFake({ projectName: 'shop', connectedAwsAccounts: [] });
    cleanups.push(controlPlane.close);
    const aws = await startAwsFake();
    const run = await runCost({
      consoleEndpoint: controlPlane.endpoint,
      awsEndpoint: aws.endpoint,
      args: ['--awsAccount', 'production']
    });

    expect(run.exitCode).not.toBe(0);
    expect(run.stdout).toContain('CLI_ARGUMENT_UNKNOWN');
    expect(aws.requests).toEqual([]);
    expect(controlPlane.calls).toEqual([]);
  });
});
