import { expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// Each test runs the CLI code in several child processes, which Windows starts slowly.
const CHILD_TIMEOUT_MS = 20_000;
setDefaultTimeout(60_000);

const collector = (status = 200) => {
  const requests: { body: string; pathname: string }[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const bytes = Buffer.from(await request.arrayBuffer());
      requests.push({
        body:
          request.headers.get('content-encoding') === 'gzip'
            ? Buffer.from(Bun.gunzipSync(bytes)).toString()
            : bytes.toString(),
        pathname: new URL(request.url).pathname
      });
      return Response.json({ status: status === 200 ? 1 : 0 }, { status });
    }
  });

  const run = async (
    mode: 'completion' | 'failure' | 'config-failure' | 'init' | 'page-crash' | 'exception' | 'hint' | 'workflow',
    disabled = false,
    {
      account = 'signed-in',
      environment = {}
    }: {
      /** Without an account, whether the process has shown the telemetry notice. */
      account?: 'signed-in' | 'account-free' | 'account-free-before-notice';
      environment?: Record<string, string>;
    } = {}
  ) => {
    const home = await mkdtemp(join(tmpdir(), 'stacktape-telemetry-'));
    const child = Bun.spawn(
      [
        process.execPath,
        '--no-env-file',
        '--preload',
        join(import.meta.dir, '../../scripts/test-preload.ts'),
        ...(account === 'signed-in'
          ? ['--preload', join(import.meta.dir, 'telemetry-signed-in.fixture.ts')]
          : account === 'account-free'
            ? ['--preload', join(import.meta.dir, 'telemetry-account-free.fixture.ts')]
            : []),
        mode === 'init'
          ? join(import.meta.dir, '../init/telemetry-init.fixture.ts')
          : mode === 'page-crash'
            ? join(import.meta.dir, '../init/telemetry-page-crash.fixture.ts')
            : mode === 'workflow'
              ? join(import.meta.dir, '../aws/durable-executions-privacy.fixture.ts')
              : join(import.meta.dir, 'telemetry-completion.fixture.ts'),
        mode
      ],
      {
        cwd: resolve(import.meta.dir, '../..'),
        env: {
          PATH: process.env.PATH,
          HOME: home,
          USERPROFILE: home,
          // Bun keeps this cache in the home directory, so an empty home would transpile the CLI again in every run.
          BUN_RUNTIME_TRANSPILER_CACHE_PATH: join(tmpdir(), 'stacktape-telemetry-transpiler-cache'),
          POSTHOG_PROJECT_TOKEN: 'phc_synthetic_test',
          POSTHOG_HOST: `http://127.0.0.1:${server.port}`,
          POSTHOG_ENVIRONMENT: 'test',
          TZ: 'Europe/Prague',
          STP_DISABLE_TELEMETRY: disabled ? '1' : '0',
          ...(mode === 'failure'
            ? { CLAUDECODE: '1', GITHUB_ACTIONS: 'true', CODESPACES: 'true', STP_TELEMETRY_INTERNAL: '1' }
            : {}),
          ...environment
        },
        stdout: 'pipe',
        stderr: 'pipe'
      }
    );
    const stdout = new Response(child.stdout).text();
    const stderr = new Response(child.stderr).text();
    const timeout = setTimeout(() => child.kill(), CHILD_TIMEOUT_MS);
    try {
      expect(await child.exited).toBe(0);
      expect(await stderr).toBe('');
      return (await stdout).trim();
    } finally {
      clearTimeout(timeout);
      if (child.exitCode === null) child.kill();
      await child.exited;
      await rm(home, { recursive: true, force: true });
    }
  };
  return { requests, run, stop: () => server.stop(true) };
};

test('command completion sends argument keys without values, while opt-out sends nothing', async () => {
  const { requests, run, stop } = collector();
  try {
    expect(await run('completion')).toBe('command-completed');
    expect(requests).toHaveLength(1);
    expect(requests[0]!.pathname).toBe('/batch/');
    const event = JSON.parse(requests[0]!.body).batch[0];
    expect(event.event).toBe('cli_command_completed');
    expect(event.properties).toMatchObject({
      app: 'cli',
      app_version: 'dev',
      environment: 'test',
      command: 'version',
      outcome: 'success',
      args_keys: ['apiKey', 'projectName', 'stage'],
      // Nobody has logged in: no person profile for the anonymous machine identity.
      $process_person_profile: false,
      is_ci: false,
      timezone: 'Europe/Prague'
    });
    expect(event.properties.error_code).toBeUndefined();
    // PostHog derives the country and city from the sender's IP address before it discards the address.
    expect(event.properties).not.toHaveProperty('$geoip_disable');
    // Nothing detected is nothing sent, and a success carries no error text.
    for (const absent of ['agent', 'ci_provider', 'host_kind', 'internal', 'error_message', 'error_category']) {
      expect(event.properties).not.toHaveProperty(absent);
    }
    for (const value of [
      'synthetic-api-key-value',
      'synthetic-private-project-value',
      'synthetic-private-stage-value'
    ]) {
      expect(requests[0]!.body).not.toContain(value);
    }
    requests.length = 0;
    expect(await run('failure')).toBe('command-completed');
    expect(JSON.parse(requests[0]!.body).batch[0].properties).toMatchObject({
      outcome: 'error',
      error_code: 'DEPLOY_FAILED',
      error_category: 'STACK',
      // What the user saw, as one plain line, masked like a crash report.
      error_message:
        'Stack synthetic-stack failed for [redacted:email]@example.com in account [REDACTED_AWS_ACCOUNT_ID] with token=[REDACTED]',
      // Where it ran: the spec's own environment marks a coding agent, a CI system and a Stacktape machine.
      arch: process.arch,
      is_ci: true,
      ci_provider: 'github-actions',
      agent: 'claude-code',
      host_kind: 'codespaces',
      is_tty: false,
      internal: true
    });
    for (const value of ['user@example.com', '123456789012', 'secret-value']) {
      expect(requests[0]!.body).not.toContain(value);
    }
    requests.length = 0;
    // A configuration error quotes the configuration, where a value can be a secret no mask recognizes: its category
    // is sent, its message never.
    expect(await run('config-failure')).toBe('command-completed');
    const configFailure = JSON.parse(requests[0]!.body).batch[0].properties;
    expect(configFailure).toMatchObject({ error_code: 'CONFIG_SCHEMA_INVALID', error_category: 'CONFIG_VALIDATION' });
    expect(configFailure).not.toHaveProperty('error_message');
    expect(requests[0]!.body).not.toContain('synthetic-plaintext-password');
    requests.length = 0;
    expect(await run('completion', true)).toBe('command-completed');
    expect(requests).toHaveLength(0);
  } finally {
    await stop();
  }
});

test('commands are reported as they are typed, and an unknown one stays masked', async () => {
  const { requests, run, stop } = collector();
  try {
    for (const [command, reported] of [
      ['aws:call', 'aws call'],
      ['info:stacks', 'stack list'],
      ['errors:resolve', 'error resolve'],
      // Masking alone reports `secret [REDACTED]`.
      ['secret:get', 'secret get'],
      // A mistyped command is what the user typed.
      ['secret:synthetic-secret-value', 'secret:[REDACTED]']
    ]) {
      requests.length = 0;
      expect(await run('completion', false, { environment: { FIXTURE_COMMAND: JSON.stringify(command) } })).toBe(
        'command-completed'
      );
      expect(JSON.parse(requests[0]!.body).batch[0].properties.command).toBe(reported);
    }
  } finally {
    await stop();
  }
});

test('unexpected CLI errors send a useful exception envelope without user or credential values', async () => {
  const { requests, run, stop } = collector();
  try {
    expect(JSON.parse(await run('exception')).id).toMatch(/^[0-9a-f-]{36}$/);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.pathname).toBe('/batch/');
    const event = JSON.parse(requests[0]!.body).batch[0];
    expect(event.event).toBe('$exception');
    expect(event.properties).toMatchObject({
      app: 'cli',
      environment: 'test',
      command: 'aws call',
      mechanism: 'command_handler'
    });
    expect(event.properties.$exception_list[0].value).toBe(
      'Failed for [redacted:email]@example.com in account [REDACTED_AWS_ACCOUNT_ID] with token=[REDACTED] at /home/[user]/app'
    );
    expect(event.properties).toMatchObject({
      app_version: 'dev',
      error_tracking_id: JSON.parse(requests[0]!.body).batch[0].properties.error_tracking_id,
      platform: process.platform,
      arch: process.arch,
      runtime_version: `bun ${process.versions.bun}`,
      $process_person_profile: false
    });
    // Executable frames keep their fixed path whatever the working directory, so the source map resolves them.
    const frames = event.properties.$exception_list[0].stacktrace.frames;
    expect(frames).toHaveLength(2);
    expect(frames.map((frame: { filename: string }) => frame.filename)).toEqual([
      '/$bunfs/root/stacktape',
      '/$bunfs/root/stacktape'
    ]);
    for (const value of ['user@example.com', '123456789012', 'secret-value', 'synthetic-user']) {
      expect(requests[0]!.body).not.toContain(value);
    }
  } finally {
    await stop();
  }
});

test('a failed workflow callback or start sends no callback ID, payload, answer or reason anywhere', async () => {
  const secrets = [
    'Ab9hZXiHsyntheticCallbackToken0001',
    'synthetic-workflow-payload-value',
    'synthetic-approval-answer-value',
    'synthetic-rejection-reason-value'
  ];
  const { requests, run, stop } = collector();
  try {
    const shown = JSON.parse(await run('workflow')) as { command: string; code: string; recordedArgs: object }[];
    expect(shown.map(({ command, code }) => [command, code])).toEqual([
      ['workflow:approve', 'AWS_REQUEST_FAILED'],
      ['workflow:reject', 'AWS_REQUEST_FAILED'],
      ['workflow:start', 'AWS_REQUEST_FAILED'],
      ['workflow:resume', 'AWS_REQUEST_FAILED']
    ]);
    // The Console operation record keeps the target, never the run data.
    expect(shown[0]!.recordedArgs).toEqual({ resourceName: 'jobs', stage: 'prod' });
    // PostHog got a completion event and an exception report per failure.
    const events = requests.flatMap(({ body }) => JSON.parse(body).batch as { event: string }[]);
    expect(events.filter(({ event }) => event === 'cli_command_completed')).toHaveLength(4);
    expect(events.filter(({ event }) => event === '$exception')).toHaveLength(4);
    for (const secret of secrets) {
      expect(JSON.stringify(shown)).not.toContain(secret);
      for (const { body } of requests) expect(body).not.toContain(secret);
    }
  } finally {
    await stop();
  }
});

test('init sends categories and measured outcomes without repository content, and respects opt-out', async () => {
  const { requests, run, stop } = collector();
  try {
    expect(await run('init')).toBe('init-completed');
    expect(requests).toHaveLength(1);
    const event = JSON.parse(requests[0]!.body).batch[0];
    expect(event.event).toBe('init_completed');
    expect(event.properties).toMatchObject({
      app: 'cli',
      environment: 'test',
      reached: 'deploy_failed',
      deploy_error_code: 'DEPLOY_FAILED',
      repairs: [true, false],
      analysis_duration_ms: 1200,
      deploy_duration_ms: 3400,
      mode: 'custom',
      capacity: 'performance',
      preferences_changed: 1,
      frameworks: ['express'],
      resource_types: ['web-service'],
      service_count: 1
    });
    for (const value of [
      'customer-project-name',
      'customer-service-name',
      '/private/repository',
      'customerResourceName',
      'private failure message',
      'private log line'
    ]) {
      expect(requests[0]!.body).not.toContain(value);
    }
    requests.length = 0;
    expect(await run('init', true)).toBe('init-completed');
    expect(requests).toHaveLength(0);
  } finally {
    await stop();
  }
});

test('rejected analytics does not fail command completion, init or error reporting', async () => {
  // A permanent provider rejection exercises SDK failure without retry delays.
  const { requests, run, stop } = collector(400);
  try {
    expect(await run('completion')).toBe('command-completed');
    expect(await run('init')).toBe('init-completed');
    // The SDK returns after attempting delivery; a tracking ID does not promise ingestion succeeded.
    expect(JSON.parse(await run('exception')).id).toMatch(/^[0-9a-f-]{36}$/);
    expect(requests.map(({ body }) => JSON.parse(body).batch[0].event)).toEqual([
      'cli_command_completed',
      'init_completed',
      '$exception'
    ]);
  } finally {
    await stop();
  }
});

const eventsIn = (requests: { body: string }[]) =>
  requests.flatMap(
    ({ body }) =>
      JSON.parse(body).batch as { event: string; distinct_id: string; properties: Record<string, unknown> }[]
  );

/** The SDK describes itself in every event: its name, its version and that it is not a browser. */
const withoutSdkProperties = ({
  $lib: _library,
  $lib_version: _version,
  $is_server: _isServer,
  ...properties
}: Record<string, unknown>) => properties;

test('without an account nothing is sent before the notice, in CI or after an opt-out, and never an exception', async () => {
  const { requests, run, stop } = collector();
  try {
    for (const [account, disabled, environment] of [
      ['account-free-before-notice', false, {}],
      ['account-free', false, { CI: 'true' }],
      // A CI system that does not set `CI`.
      ['account-free', false, { JENKINS_URL: 'https://jenkins.example.com' }],
      ['account-free', false, { DO_NOT_TRACK: '1' }],
      ['account-free', true, {}]
    ] as const) {
      expect(await run('completion', disabled, { account, environment })).toBe('command-completed');
      expect(await run('init', disabled, { account, environment })).toBe('init-completed');
    }
    expect(JSON.parse(await run('exception', false, { account: 'account-free' }))).toEqual({ id: null });
    expect(requests).toEqual([]);
  } finally {
    await stop();
  }
});

test('without an account a command reports only fixed labels, counts, durations and random IDs', async () => {
  const { requests, run, stop } = collector();
  try {
    const environment = { CLAUDECODE: '1', CODESPACES: 'true', STP_TELEMETRY_INTERNAL: '1', GITHUB_ACTIONS: '' };
    expect(await run('failure', false, { account: 'account-free', environment })).toBe('command-completed');
    const [{ event, distinct_id, properties }] = eventsIn(requests);
    expect({ event, distinct_id }).toEqual({
      event: 'cli_command_completed',
      distinct_id: 'synthetic-install-id'
    });
    const sent = withoutSdkProperties(properties);
    expect(sent).toEqual({
      app: 'cli',
      app_version: 'dev',
      environment: 'test',
      schema_version: 1,
      internal: true,
      command: 'deploy',
      outcome: 'error',
      error_code: 'DEPLOY_FAILED',
      error_category: 'STACK',
      failed_phase: 'DEPLOY',
      aws_error_code: 'AccessDenied',
      // A type from the user's own CloudFormation registry is never named.
      failed_resource_types: ['AWS::ECS::Service', 'other'],
      duration_ms: expect.any(Number),
      resource_types: ['dynamo-db-table', 'web-service'],
      resource_count: 3,
      platform: process.platform,
      arch: process.arch,
      is_ci: false,
      is_tty: false,
      agent: 'claude-code',
      host_kind: 'codespaces',
      timezone: 'Europe/Prague',
      invocation_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      $process_person_profile: false
    });
    expect(requests[0]!.body.toLowerCase()).not.toContain('private');

    // The resource types belong to `deploy` and `dev` only.
    requests.length = 0;
    await run('completion', false, { account: 'account-free' });
    for (const absent of ['resource_types', 'resource_count', 'internal', 'agent', 'host_kind', 'error_category']) {
      expect(eventsIn(requests)[0]!.properties).not.toHaveProperty(absent);
    }
  } finally {
    await stop();
  }
});

test('without an account init and Console hints are reported without a person profile', async () => {
  const { requests, run, stop } = collector();
  try {
    const environment = { STP_TELEMETRY_INTERNAL: '1' };
    expect(await run('init', false, { account: 'account-free', environment })).toBe('init-completed');
    expect(eventsIn(requests)).toHaveLength(1);
    expect(eventsIn(requests)[0]).toMatchObject({
      event: 'init_completed',
      distinct_id: 'synthetic-install-id',
      properties: {
        reached: 'deploy_failed',
        frameworks: ['express'],
        resource_types: ['web-service'],
        internal: true,
        invocation_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        $process_person_profile: false
      }
    });
    expect(requests[0]!.body.toLowerCase()).not.toContain('customer');
    expect(requests[0]!.body.toLowerCase()).not.toContain('private ');

    requests.length = 0;
    expect(await run('hint', false, { account: 'account-free', environment })).toContain('stacktape connect');
    const hint = withoutSdkProperties(eventsIn(requests)[0]!.properties);
    expect(eventsIn(requests).map(({ event }) => event)).toEqual(['cli_console_hint_shown']);
    expect(hint).toEqual({
      app: 'cli',
      app_version: 'dev',
      environment: 'test',
      schema_version: 1,
      hint: 'first_deploy',
      internal: true,
      $process_person_profile: false
    });
  } finally {
    await stop();
  }
});

test("every event from Stacktape's own machines is marked internal, crash reports included", async () => {
  const { requests, run, stop } = collector();
  try {
    const environment = { STP_TELEMETRY_INTERNAL: '1' };
    await run('completion', false, { environment });
    await run('init', false, { environment });
    await run('exception', false, { environment });
    expect(eventsIn(requests).map(({ event, properties }) => [event, properties.internal])).toEqual([
      ['cli_command_completed', true],
      ['init_completed', true],
      ['$exception', true]
    ]);
  } finally {
    await stop();
  }
});

test('a crash of the init page is an exception with our code places, and without an account nothing of the project', async () => {
  const { requests, run, stop } = collector();
  try {
    expect(await run('page-crash', false, { account: 'account-free' })).toBe('crash-reported');
    const [event] = eventsIn(requests);
    expect(event).toMatchObject({
      event: '$exception',
      distinct_id: 'synthetic-install-id',
      properties: {
        app: 'cli',
        environment: 'test',
        mechanism: 'init_page',
        screen: 'review',
        page_stopped: true,
        $process_person_profile: false,
        $exception_list: [
          {
            type: 'TypeError',
            value: 'The init page crashed on "review"',
            stacktrace: {
              frames: [
                { function: 'renderRoot', filename: 'init-ui/assets/index.js', lineno: 4 },
                { function: 'ReviewList', filename: 'init-ui/assets/index.js', lineno: 9 }
              ]
            }
          }
        ]
      }
    });
    expect(requests[0]!.body).not.toContain('customer');
    expect(requests[0]!.body).not.toContain('127.0.0.1');

    // Signed in, the message comes too: crash reports are part of what signed-in users are told about.
    requests.length = 0;
    await run('page-crash');
    expect(JSON.stringify(eventsIn(requests)[0]!.properties.$exception_list)).toContain('Cannot read properties');

    requests.length = 0;
    await run('page-crash', false, { account: 'account-free-before-notice' });
    await run('page-crash', true);
    expect(requests).toHaveLength(0);
  } finally {
    await stop();
  }
});
