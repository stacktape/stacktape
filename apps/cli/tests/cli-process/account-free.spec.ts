/**
 * Without a Stacktape API key the CLI works account-free on local AWS credentials. The source CLI runs as a child
 * process against a loopback AWS fake; the Stacktape API endpoint points at a listener that records every connection,
 * so each scenario proves that nothing reached the Stacktape API. A signed-in run of the same starter config, against
 * the control-plane fake, shows that the two stacks differ only in what Console features add.
 */
import { afterAll, afterEach, beforeAll, expect, test as bunTest } from 'bun:test';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { parse } from 'yaml';
import { buildOperationsCli } from '../../scripts/operations/cli-process';
import { startControlPlaneFake } from './control-plane-fake';

/** Each scenario starts the source CLI as a child process, which takes several seconds. */
const test = (name: string, fn: () => Promise<void>) => bunTest(name, fn, 120_000);

const cliRoot = resolve(import.meta.dir, '..', '..');
const ACCOUNT = '555555555555';
const STARTER = join(cliRoot, 'starter-projects', 'lambda-api-dynamo-db');

let cli: Awaited<ReturnType<typeof buildOperationsCli>>;
beforeAll(async () => {
  cli = await buildOperationsCli();
}, 120_000);
afterAll(() => cli?.close());

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const closeServer = (server: { close: (callback: () => void) => unknown }) => () =>
  new Promise<void>((done) => {
    server.close(() => done());
  });

/** Stands in for the Stacktape API: it records each connection and closes it without answering. */
const startApiListener = async () => {
  const connections: number[] = [];
  const server = createTcpServer((socket) => {
    connections.push(Date.now());
    socket.destroy();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  cleanups.push(closeServer(server));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('The API listener did not bind a TCP port.');
  return { endpoint: `http://127.0.0.1:${address.port}`, connections };
};

/** Answers GetCallerIdentity and reports every stack as missing; refuses everything else. */
const startAwsFake = async () => {
  const actions: string[] = [];
  const server = createServer(async (request: IncomingMessage, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const parameters = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
    const target = request.headers['x-amz-target'];
    const action = parameters.get('Action') ?? (typeof target === 'string' ? target.split('.').at(-1)! : 'unknown');
    actions.push(action);
    if (action === 'GetCallerIdentity') {
      response.writeHead(200, { 'content-type': 'text/xml' });
      response.end(`<GetCallerIdentityResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/">
  <GetCallerIdentityResult><Arn>arn:aws:iam::${ACCOUNT}:user/developer</Arn><UserId>AIDAFAKE</UserId><Account>${ACCOUNT}</Account></GetCallerIdentityResult>
  <ResponseMetadata><RequestId>fake</RequestId></ResponseMetadata>
</GetCallerIdentityResponse>`);
      return;
    }
    const missingStack = action === 'DescribeStacks' || action === 'ListStackResources';
    response.writeHead(400, { 'content-type': 'text/xml' });
    response.end(`<ErrorResponse><Error><Type>Sender</Type><Code>${missingStack ? 'ValidationError' : 'AccessDenied'}</Code>
<Message>${missingStack ? `Stack with id ${parameters.get('StackName')} does not exist` : `The AWS fake refuses ${action}.`}</Message></Error><RequestId>fake</RequestId></ErrorResponse>`);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  cleanups.push(() => {
    server.closeAllConnections();
    return closeServer(server)();
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('The AWS fake did not bind a TCP port.');
  return { endpoint: `http://127.0.0.1:${address.port}`, actions };
};

/** An isolated HOME with the starter's config, plus `files` written relative to the project. */
const createProject = async (files: Record<string, string> = {}) => {
  const home = await mkdtemp(join(tmpdir(), 'stacktape-account-free-'));
  cleanups.push(() => rm(home, { recursive: true, force: true }));
  const project = join(home, 'project');
  await mkdir(join(home, '.aws'), { recursive: true });
  await mkdir(join(project, 'src'), { recursive: true });
  await writeFile(join(home, '.aws', 'config'), '');
  if (!files['stacktape.ts']) {
    await writeFile(join(project, 'stacktape.yml'), await readFile(join(STARTER, 'stacktape.yml'), 'utf8'));
  }
  await writeFile(join(project, 'package.json'), '{ "name": "starter", "private": true }');
  await writeFile(join(project, 'src', 'index.ts'), 'export const handler = async () => ({ statusCode: 200 });\n');
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(project, name)), { recursive: true });
    await writeFile(join(project, name), content);
  }
  // Synthesis names the helper Lambda artifacts (`pnpm --filter @stacktape/cli build:dev-artifacts` builds them).
  await cp(
    join(cliRoot, '__stacktape-dist', 'dev', 'helper-lambdas'),
    join(project, '__stacktape-dist', 'dev', 'helper-lambdas'),
    {
      recursive: true
    }
  );
  return { home, project };
};

type JsonlRecord = { type?: string; code?: string; message?: string; ok?: boolean; data?: unknown };

const runCli = async ({
  home,
  cwd,
  args,
  apiEndpoint,
  awsEndpoint,
  environment = {},
  output = ['--outputFormat', 'jsonl']
}: {
  home: string;
  cwd: string;
  args: string[];
  apiEndpoint: string;
  awsEndpoint: string;
  environment?: Record<string, string>;
  output?: string[];
}) => {
  const child = Bun.spawn(
    [
      process.execPath,
      '--no-env-file',
      '--preload',
      join(cliRoot, 'scripts', 'network-guard-preload.ts'),
      cli.path,
      ...args,
      ...output
    ],
    {
      cwd,
      env: {
        PATH: process.env.PATH ?? '',
        HOME: home,
        XDG_CONFIG_HOME: join(home, '.config'),
        XDG_CACHE_HOME: join(home, '.cache'),
        TMPDIR: tmpdir(),
        CI: '1',
        NO_COLOR: '1',
        STP_DEV_MODE: 'true',
        AWS_EC2_METADATA_DISABLED: 'true',
        AWS_ACCESS_KEY_ID: 'AKIAFAKEACCOUNTFREE',
        AWS_SECRET_ACCESS_KEY: 'fake',
        AWS_ENDPOINT_URL: awsEndpoint,
        STP_CUSTOM_TRPC_API_ENDPOINT: apiEndpoint,
        STP_DISABLE_TELEMETRY: '1',
        STP_SKIP_COST_DISCOVERY: '1',
        ...environment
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
  const records = stdout
    .split('\n')
    .filter((line) => line.trim().startsWith('{'))
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as JsonlRecord];
      } catch {
        return [];
      }
    });
  return {
    exitCode,
    output: stdout + stderr,
    results: records.filter((record) => record.type === 'result'),
    error: records.find((record) => record.ok === false)
  };
};

type Template = { Resources: Record<string, { Type: string; Properties?: Record<string, unknown> }> };

/** The starter's own dependency, a package inside the project, so installing it needs no registry. */
const LOCAL_DEPENDENCY = {
  'package.json': '{ "name": "starter", "private": true, "dependencies": { "greeting": "file:./greeting" } }',
  'greeting/package.json': '{ "name": "greeting", "version": "1.0.0", "main": "index.js" }',
  'greeting/index.js': "module.exports = 'hello from an installed package';\n"
};

const synthesize = async ({ apiKey, files }: { apiKey?: string; files?: Record<string, string> }) => {
  const aws = await startAwsFake();
  const { home, project } = await createProject({ ...LOCAL_DEPENDENCY, ...files });
  const api = apiKey
    ? await startControlPlaneFake({ projectName: 'starter' }).then((fake) => {
        cleanups.push(fake.close);
        return { endpoint: fake.endpoint, connections: fake.calls };
      })
    : await startApiListener();
  const outFile = join(home, 'template.yml');
  const run = await runCli({
    home,
    cwd: project,
    args: ['synth', '--projectName', 'starter', '--stage', 'test', '--region', 'eu-west-1', '--outFile', outFile],
    apiEndpoint: api.endpoint,
    awsEndpoint: aws.endpoint,
    // The AWS fake refuses a budgets request, as an account without the permission does.
    environment: { STP_SKIP_COST_DISCOVERY: '', ...(apiKey && { STACKTAPE_API_KEY: apiKey }) }
  });
  expect(run.exitCode, run.output).toBe(0);
  return {
    template: parse(await readFile(outFile, 'utf8')) as Template,
    apiConnections: api.connections,
    awsActions: aws.actions,
    installedDependencies: existsSync(join(project, 'node_modules'))
  };
};

const serviceLambdaEnvironment = (template: Template) =>
  (
    template.Resources.StacktapeServiceLambdaCustomResourceFunction?.Properties?.Environment as
      | { Variables: Record<string, unknown> }
      | undefined
  )?.Variables ?? {};

test('account-free synth contacts no Stacktape API and differs from a Console stack only by Console additions', async () => {
  const accountFree = await synthesize({});
  const withConsole = await synthesize({ apiKey: 'account-free-spec-fake-do-not-use' });
  expect(accountFree.apiConnections).toEqual([]);
  // The template needs neither the stack's spend nor the packages its functions are built from.
  expect(accountFree.awsActions).not.toContain('DescribeBudgets');
  expect(accountFree.installedDependencies).toBe(false);

  const free = accountFree.template.Resources;
  const console = withConsole.template.Resources;
  // Nothing exists only without the Console.
  expect(Object.keys(free).filter((id) => !console[id])).toEqual([]);
  // The Console adds the default domain of the HTTP API and error tracking; nothing else.
  expect(
    Object.keys(console)
      .filter((id) => !free[id])
      .toSorted()
  ).toEqual([
    'ApiGatewayApiMapping',
    'ApiGatewayDefaultDomainCustomResource',
    'ApiGatewayDomainName',
    'ApiIssueDetectionSubscriptionFilter',
    'StpDefaultDomainCertCustomResource',
    'StpIssueDetectionLogsPermission'
  ]);
  // Every shared resource is identical, except the service Lambda's Console endpoint and default-domain permissions.
  const changed = Object.keys(free).filter((id) => JSON.stringify(free[id]) !== JSON.stringify(console[id]));
  expect(changed.toSorted()).toEqual(['StacktapeServiceLambdaCustomResourceFunction', 'StacktapeServiceLambdaRole']);
  const freeEnvironment = serviceLambdaEnvironment(accountFree.template);
  const { STACKTAPE_TRPC_API_ENDPOINT, ...consoleEnvironment } = serviceLambdaEnvironment(withConsole.template);
  expect(STACKTAPE_TRPC_API_ENDPOINT).toBeDefined();
  expect(freeEnvironment).toEqual(consoleEnvironment);
});

test('synth installs dependencies for a synthetic test, whose script it bundles into the template', async () => {
  const starter = await readFile(join(STARTER, 'stacktape.yml'), 'utf8');
  const { template, installedDependencies } = await synthesize({
    files: {
      'stacktape.yml': starter.replace(
        'resources:\n',
        'resources:\n  journey:\n    type: synthetic-test\n    properties:\n      test:\n        type: api\n        properties:\n          scriptPath: ./src/journey.ts\n'
      ),
      'src/journey.ts': "import greeting from 'greeting';\nexport const handler = async () => greeting;\n"
    }
  });
  expect(installedDependencies).toBe(true);
  expect(JSON.stringify(template)).toContain('hello from an installed package');
});

const TRANSFORMED_CONFIG = `import { readFileSync } from 'node:fs';
import { defineConfig, Bucket } from 'stacktape';

export default defineConfig(() => ({
  scripts: { check: { type: 'local-script', properties: { executeCommand: 'true' } } },
  resources: { files: new Bucket() },
  finalTransform: (template) => ({
    ...template,
    Description: readFileSync('node_modules/greeting/index.js', 'utf8')
  })
}));
`;

const RESOURCE_TRANSFORM_CONFIG = `import { readFileSync } from 'node:fs';
import { defineConfig, Bucket } from 'stacktape';

export default defineConfig(() => ({
  scripts: { check: { type: 'local-script', properties: { executeCommand: 'true' } } },
  resources: {
    files: new Bucket({
      transforms: {
        bucket: (properties) => ({ ...properties, BucketName: readFileSync('node_modules/greeting/index.js', 'utf8') })
      }
    })
  }
}));
`;

/** A bucket and a stack output that is formatted, and its arguments read, when the template is built. */
const yamlConfig = ({ greeting, directives = '' }: Record<string, string>) => `${directives}scripts:
  check:
    type: local-script
    properties:
      executeCommand: 'true'
resources:
  files:
    type: bucket
    properties: {}
stackConfig:
  outputs:
    - name: greeting
      value: $CfFormat('{}', ${greeting})
`;

// Each runs or reads something of the project while the template is built, after the install.
for (const [name, files] of [
  ['a template transform', { 'stacktape.ts': TRANSFORMED_CONFIG }],
  ['a resource transform', { 'stacktape.ts': RESOURCE_TRANSFORM_CONFIG }],
  [
    'a custom directive used by one that resolves late',
    {
      'stacktape.yml': yamlConfig({
        directives: 'directives:\n  - name: Greeting\n    filePath: ./src/greeting.ts:readGreeting\n',
        greeting: '$Greeting()'
      }),
      'src/greeting.ts': `import { readFileSync } from 'node:fs';
export const readGreeting = () => readFileSync('node_modules/greeting/index.js', 'utf8');
`
    }
  ],
  [
    'a late $File',
    {
      'greeting/text.json': '{ "text": "hello from an installed package" }',
      'stacktape.yml': yamlConfig({ greeting: "$File('./node_modules/greeting/text.json').text" })
    }
  ],
  [
    'a $FileRaw inside another late argument',
    {
      'stacktape.yml': yamlConfig({
        greeting: "$Format('{}-{}', $Stage(), $FileRaw('./node_modules/greeting/index.js'))"
      })
    }
  ]
] as [string, Record<string, string>][]) {
  test(`synth installs the dependencies that ${name} reads`, async () => {
    const { template, installedDependencies } = await synthesize({ files });
    expect(installedDependencies).toBe(true);
    expect(JSON.stringify(template)).toContain('hello from an installed package');
  });
}

// The template depends on files that validation has already found in the installed, older package.
for (const { name, current, stale, resource } of [
  {
    name: 'an AppSync schema',
    current: { text: 'currentField', files: { 'schema.graphql': 'type Query { currentField: String }' } },
    stale: { text: 'staleField', files: { 'schema.graphql': 'type Query { staleField: String }' } },
    resource: `type: appsync-api
    properties:
      schemaFilePath: ./node_modules/greeting/schema.graphql
      authentication:
        type: aws-iam`
  },
  {
    name: 'the handler of a Java function',
    current: { text: 'current.Handler', files: { 'Handler.java': 'package current;\npublic class Handler {}\n' } },
    stale: { text: 'stale.Handler', files: { 'Handler.java': 'package stale;\npublic class Handler {}\n' } },
    resource: `type: function
    properties:
      packaging:
        type: buildpack
        properties:
          entryfilePath: ./node_modules/greeting/Handler.java`
  },
  {
    name: 'the asset directory of a TanStack app',
    current: { text: '"assets/*', files: {} },
    stale: { text: '"_build/*', files: { 'app.config.ts': 'export default {};' } },
    resource: `type: tanstack-web
    properties:
      appDirectory: ./node_modules/greeting`
  }
]) {
  test(`synth updates the dependencies before it reads ${name} from them`, async () => {
    const inDirectory = (directory: string, files: Record<string, string>) =>
      Object.fromEntries(Object.entries(files).map(([file, contents]) => [`${directory}/${file}`, contents]));
    const { template } = await synthesize({
      files: {
        'stacktape.yml': `scripts:
  check:
    type: local-script
    properties:
      executeCommand: 'true'
resources:
  subject:
    ${resource}
`,
        ...inDirectory('greeting', current.files),
        ...inDirectory('node_modules/greeting', {
          'package.json': '{ "name": "greeting", "version": "0.0.1" }',
          ...stale.files
        })
      }
    });
    expect(JSON.stringify(template)).toContain(current.text);
    expect(JSON.stringify(template)).not.toContain(stale.text);
  });
}

test('synth installs nothing for late directives that only read the configuration', async () => {
  const { installedDependencies } = await synthesize({
    files: { 'stacktape.yml': yamlConfig({ greeting: "$ResourceParam('files', 'arn')" }) }
  });
  expect(installedDependencies).toBe(false);
});

test('a Console-only config feature fails account-free validation with the fix', async () => {
  const aws = await startAwsFake();
  const api = await startApiListener();
  const starter = await readFile(join(STARTER, 'stacktape.yml'), 'utf8');
  const { home, project } = await createProject({
    'stacktape.yml': starter.replace(
      'resources:\n',
      'resources:\n  homepage:\n    type: uptime-check\n    properties:\n      url: https://example.com\n'
    )
  });
  const run = await runCli({
    home,
    cwd: project,
    args: ['validate', '--projectName', 'starter', '--stage', 'test', '--region', 'eu-west-1'],
    apiEndpoint: api.endpoint,
    awsEndpoint: aws.endpoint
  });
  expect(run.exitCode, run.output).not.toBe(0);
  expect(run.error?.code, run.output).toBe('CONFIG_NEEDS_CONSOLE');
  expect(run.error?.message).toContain(
    'Uptime checks (`homepage`) need the Stacktape Console (free up to $200/month of AWS spend). Run: stacktape connect — your stacks are added as they are, no redeploy. Or remove the uptime-check resources.'
  );
  expect(api.connections).toEqual([]);
});

test('Console commands say they need sign-in and why, without contacting the API', async () => {
  const aws = await startAwsFake();
  const api = await startApiListener();
  const { home, project } = await createProject();
  const orgList = await runCli({
    home,
    cwd: project,
    args: ['org:list'],
    apiEndpoint: api.endpoint,
    awsEndpoint: aws.endpoint
  });
  expect(orgList.error?.code, orgList.output).toBe('CONSOLE_SIGN_IN_REQUIRED');
  expect(orgList.error?.message).toBe(
    'stacktape org list needs the Stacktape Console, because organizations are kept in the Stacktape Console.'
  );
  const runner = await runCli({
    home,
    cwd: project,
    args: ['deploy', '--runner', 'ec2', '--projectName', 'starter', '--stage', 'test', '--region', 'eu-west-1'],
    apiEndpoint: api.endpoint,
    awsEndpoint: aws.endpoint
  });
  expect(runner.error?.message, runner.output).toBe(
    'stacktape deploy --runner ec2 needs the Stacktape Console, because remote runners run in the Stacktape Console.'
  );
  const connect = await runCli({
    home,
    cwd: project,
    args: ['connect', '--agent'],
    output: [],
    apiEndpoint: api.endpoint,
    awsEndpoint: aws.endpoint
  });
  expect(connect.results, connect.output).toHaveLength(1);
  expect(connect.results[0]).toMatchObject({ ok: false, code: 'STACKTAPE_API_KEY_MISSING' });
  expect(api.connections).toEqual([]);
  expect(aws.actions).toEqual([]);
});

/** Records PostHog requests: the event properties each one carries. */
const startPostHogFake = async () => {
  const events: { event: string; distinct_id: string; properties: Record<string, unknown> }[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    let body = Buffer.concat(chunks);
    if (request.headers['content-encoding'] === 'gzip' || body[0] === 0x1f) body = gunzipSync(body);
    const parsed = JSON.parse(body.toString('utf8')) as { batch?: typeof events } & (typeof events)[number];
    events.push(...(parsed.batch ?? [parsed]));
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{"status":1}');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  cleanups.push(() => {
    server.closeAllConnections();
    return closeServer(server)();
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('The PostHog fake did not bind a TCP port.');
  /** Waits until the CLI's reports have arrived, then returns and forgets them. */
  const takeEvents = async (count: number) => {
    for (let attempt = 0; attempt < 50 && events.length < count; attempt++) await Bun.sleep(100);
    return events.splice(0);
  };
  return { host: `http://127.0.0.1:${address.port}`, events, takeEvents };
};

test('connect on an account already connected finds the stacks deployed since and reports them', async () => {
  const aws = await startAwsFake();
  const { home, project } = await createProject();
  const api = await startControlPlaneFake({
    projectName: 'starter',
    awsAccountId: ACCOUNT,
    existingStacks: {
      projects: [
        {
          name: 'starter',
          created: true,
          stages: [
            { stage: 'test', region: 'eu-west-1' },
            { stage: 'production', region: 'eu-west-1' }
          ]
        }
      ],
      skippedRegions: ['us-east-1']
    }
  });
  cleanups.push(api.close);
  const connect = await runCli({
    home,
    cwd: project,
    args: ['connect', '--agent'],
    output: [],
    apiEndpoint: api.endpoint,
    awsEndpoint: aws.endpoint,
    // No region configured anywhere, as on a fresh machine: connect must not need one.
    environment: { STACKTAPE_API_KEY: 'stp-cli-process-connect' }
  });
  expect(connect.exitCode, connect.output).toBe(0);
  // The account is already connected: no new connection, one search for its stacks through that connection.
  expect(api.calls.filter(({ procedure }) => procedure === 'findExistingStacksFromCli')).toEqual([
    {
      procedure: 'findExistingStacksFromCli',
      input: { connectionId: 'aws-connection-cli-process-account' },
      apiKey: 'stp-cli-process-connect'
    }
  ]);
  expect(api.unexpectedProcedures).toEqual([]);
  expect(connect.output).toContain('Found 2 stages of 1 project in this account; 1 project added to the Console.');
  expect(connect.output).toContain('Could not read stacks in us-east-1; stacks there are not listed yet.');
  expect(connect.results.at(-1)).toMatchObject({
    ok: true,
    data: {
      result: {
        awsAccountId: ACCOUNT,
        existingStacks: {
          stages: [
            { projectName: 'starter', stage: 'test', region: 'eu-west-1' },
            { projectName: 'starter', stage: 'production', region: 'eu-west-1' }
          ],
          newProjects: ['starter'],
          skippedRegions: ['us-east-1']
        }
      }
    }
  });
});

test('account-free telemetry shows its notice first, sends only allowlisted fields, and stays off in CI', async () => {
  const aws = await startAwsFake();
  const api = await startApiListener();
  const posthog = await startPostHogFake();
  const { home, project } = await createProject();
  const telemetry = {
    STP_DISABLE_TELEMETRY: '0',
    POSTHOG_PROJECT_TOKEN: 'account-free-spec',
    POSTHOG_HOST: posthog.host,
    CI: '',
    TZ: 'Europe/Prague'
  };
  const versionArgs = { home, cwd: project, args: ['version'], apiEndpoint: api.endpoint, awsEndpoint: aws.endpoint };

  // Machine-readable output cannot show the notice, so nothing is sent.
  await runCli({ ...versionArgs, environment: telemetry });
  // CI never sends.
  await runCli({ ...versionArgs, environment: { ...telemetry, CI: 'true' }, output: ['--outputFormat', 'plain'] });
  // DO_NOT_TRACK turns it off.
  await runCli({
    ...versionArgs,
    environment: { ...telemetry, DO_NOT_TRACK: '1' },
    output: ['--outputFormat', 'plain']
  });
  await Bun.sleep(1000);
  expect(posthog.events).toEqual([]);

  const readable = { environment: telemetry, output: ['--outputFormat', 'plain'] };
  // An install that saw the notice of an older CLI sees the current one before anything is sent.
  const stateFile = join(home, '.stacktape', 'persisted-state.json');
  const state = JSON.parse(await readFile(stateFile, 'utf8')) as Record<string, unknown>;
  await writeFile(stateFile, JSON.stringify({ ...state, telemetryNoticeShown: true }));
  const first = await runCli({ ...versionArgs, ...readable });
  expect(first.output).toContain('Stacktape sends anonymous usage data');
  const versionEvents = await posthog.takeEvents(1);
  expect(versionEvents).toHaveLength(1);
  const [{ event, distinct_id, properties }] = versionEvents;
  expect(event).toBe('cli_command_completed');
  expect(distinct_id).toBe(state.systemId as string);
  const sent = Object.keys(properties).filter((key) => !key.startsWith('$'));
  expect(sent.toSorted()).toEqual(
    [
      'app',
      'app_version',
      'arch',
      'command',
      'duration_ms',
      'environment',
      'invocation_id',
      'is_ci',
      'is_tty',
      'outcome',
      'platform',
      'schema_version',
      'timezone'
    ].toSorted()
  );
  expect(properties).toMatchObject({ command: 'version', outcome: 'success', is_ci: false, timezone: 'Europe/Prague' });
  // PostHog derives the country and city from the sender's IP address before it discards the address.
  expect(properties).not.toHaveProperty('$geoip_disable');

  // Shown once per machine. The AWS fake refuses the deploy after the config was loaded.
  const deploy = await runCli({
    ...versionArgs,
    ...readable,
    args: ['deploy', '--projectName', 'starter', '--stage', 'private-stage', '--region', 'eu-west-1']
  });
  expect(deploy.exitCode).not.toBe(0);
  expect(deploy.output).not.toContain('Stacktape sends anonymous usage data');
  const [deployed] = await posthog.takeEvents(1);
  expect(deployed!.properties).toMatchObject({
    command: 'deploy',
    outcome: 'error',
    error_category: expect.any(String),
    resource_types: ['dynamo-db-table', 'function', 'http-api-gateway'],
    resource_count: expect.any(Number)
  });
  for (const value of [ACCOUNT, 'private-stage', 'starter', home]) {
    expect(JSON.stringify(deployed)).not.toContain(value);
  }
  expect(api.connections).toEqual([]);
});

test('a run told to leave the API key aside works as without an account and reports as the signed-in user', async () => {
  const aws = await startAwsFake();
  const api = await startApiListener();
  const posthog = await startPostHogFake();
  const { home, project } = await createProject();
  // Signed in: the key is stored on this machine, and in the environment as well.
  await mkdir(join(home, '.stacktape'), { recursive: true });
  await writeFile(
    join(home, '.stacktape', 'persisted-state.json'),
    JSON.stringify({ systemId: 'install-id', cliArgsDefaults: {}, otherDefaults: {}, apiKey: 'stored-key' })
  );
  const run = await runCli({
    home,
    cwd: project,
    args: ['deploy', '--projectName', 'starter', '--stage', 'test', '--region', 'eu-west-1', '--agent'],
    output: [],
    apiEndpoint: api.endpoint,
    awsEndpoint: aws.endpoint,
    environment: {
      STP_ACCOUNT_FREE_RUN: JSON.stringify({ userId: 'user-1', organizationId: 'org-1' }),
      STACKTAPE_API_KEY: 'environment-key',
      STACKTAPE_CREDENTIAL_STORE: 'file',
      STP_DISABLE_TELEMETRY: '0',
      POSTHOG_PROJECT_TOKEN: 'account-free-spec',
      POSTHOG_HOST: posthog.host,
      CI: ''
    }
  });
  // It reached AWS with the local credentials, where the fake refuses the deploy, and never asked Stacktape.
  expect(aws.actions, run.output).toContain('GetCallerIdentity');
  expect(run.error?.code, run.output).not.toContain('AWS_ACCOUNT');
  expect(api.connections).toEqual([]);

  const [{ event, distinct_id, properties }] = await posthog.takeEvents(1);
  expect({ event, distinct_id }).toEqual({ event: 'cli_command_completed', distinct_id: 'user-1' });
  // What a signed-in run reports, which the account-free allowlist would drop.
  expect(properties).toMatchObject({ command: 'deploy', outcome: 'error', $groups: { organization: 'org-1' } });
  expect(properties).toHaveProperty('args_keys');
  expect(properties).not.toHaveProperty('$process_person_profile');
});

test('a machine marked as internal once stays marked in shells without the variable', async () => {
  const aws = await startAwsFake();
  const api = await startApiListener();
  const posthog = await startPostHogFake();
  const telemetry = {
    STP_DISABLE_TELEMETRY: '0',
    POSTHOG_PROJECT_TOKEN: 'account-free-spec',
    POSTHOG_HOST: posthog.host,
    CI: ''
  };
  const internalOf = async (home: string, cwd: string, mark: string) => {
    await runCli({
      home,
      cwd,
      args: ['version'],
      apiEndpoint: api.endpoint,
      awsEndpoint: aws.endpoint,
      environment: { ...telemetry, STP_TELEMETRY_INTERNAL: mark },
      output: ['--outputFormat', 'plain']
    });
    const [event] = await posthog.takeEvents(1);
    return event!.properties.internal;
  };
  const ours = await createProject();
  expect(await internalOf(ours.home, ours.project, '')).toBeUndefined();
  expect(await internalOf(ours.home, ours.project, '1')).toBe(true);
  expect(await internalOf(ours.home, ours.project, '')).toBe(true);
  expect(await internalOf(ours.home, ours.project, '0')).toBeUndefined();
  const customer = await createProject();
  expect(await internalOf(customer.home, customer.project, '')).toBeUndefined();
});

test('signing in links the install ID to the user once, and never in CI', async () => {
  const aws = await startAwsFake();
  const posthog = await startPostHogFake();
  const { home, project } = await createProject();
  const api = await startControlPlaneFake({
    projectName: 'starter',
    awsAccountId: ACCOUNT,
    existingStacks: { projects: [], skippedRegions: [] }
  });
  cleanups.push(api.close);
  const run = (cliHome: string, args: string[], environment: Record<string, string> = {}) =>
    runCli({
      home: cliHome,
      cwd: project,
      args,
      output: ['--outputFormat', 'plain'],
      apiEndpoint: api.endpoint,
      awsEndpoint: aws.endpoint,
      environment: {
        STP_DISABLE_TELEMETRY: '0',
        STACKTAPE_CREDENTIAL_STORE: 'file',
        POSTHOG_PROJECT_TOKEN: 'account-free-spec',
        POSTHOG_HOST: posthog.host,
        CI: '',
        ...environment
      }
    });
  const eventNames = (events: { event: string }[]) => events.map(({ event }) => event).toSorted();

  // Used without an account first, so there is an install ID to link.
  await run(home, ['version']);
  const [anonymous] = await posthog.takeEvents(1);
  const installId = anonymous!.distinct_id;

  // `connect` with a key the CLI did not have before, as after the sign-in inside it.
  const apiKey = { STACKTAPE_API_KEY: 'stp-cli-process-link' };
  const connect = await run(home, ['connect'], apiKey);
  expect(connect.exitCode, connect.output).toBe(0);
  const connected = await posthog.takeEvents(3);
  expect(eventNames(connected)).toEqual(['$create_alias', '$identify', 'cli_command_completed']);
  expect(connected.every(({ distinct_id }) => distinct_id === 'user-cli-process')).toBe(true);
  expect(connected.find(({ event }) => event === '$create_alias')!.properties).toMatchObject({
    distinct_id: 'user-cli-process',
    alias: installId
  });

  // Every later command that loads the same user, login included, finds the install already linked.
  const login = await run(home, ['login', '--apiKey', 'stp-cli-process-link']);
  expect(login.exitCode, login.output).toBe(0);
  expect(eventNames(await posthog.takeEvents(1))).toEqual(['cli_command_completed']);
  await run(home, ['whoami'], apiKey);
  expect(eventNames(await posthog.takeEvents(1))).toEqual(['cli_command_completed']);

  // In CI every run can be a new install: none of them is linked, not even by `login`.
  const ci = await createProject();
  const ciLogin = await run(ci.home, ['login', '--apiKey', 'stp-cli-process-link'], { CI: 'true' });
  expect(ciLogin.exitCode, ciLogin.output).toBe(0);
  const ciEvents = await posthog.takeEvents(1);
  expect(eventNames(ciEvents)).toEqual(['cli_command_completed']);
  expect(ciEvents[0]!.properties).toMatchObject({ command: 'login', is_ci: true });

  // Outside CI, `login` links a machine that has not been linked yet.
  const fresh = await createProject();
  await run(fresh.home, ['login', '--apiKey', 'stp-cli-process-link']);
  expect(eventNames(await posthog.takeEvents(3))).toEqual(['$create_alias', '$identify', 'cli_command_completed']);
});
