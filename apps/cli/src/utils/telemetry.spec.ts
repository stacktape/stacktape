import { expect, test } from 'bun:test';
import { join, resolve } from 'node:path';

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
    mode: 'completion' | 'failure' | 'config-failure' | 'init' | 'exception' | 'workflow',
    disabled = false,
    { signedIn = true }: { signedIn?: boolean } = {}
  ) => {
    const child = Bun.spawn(
      [
        process.execPath,
        '--no-env-file',
        '--preload',
        join(import.meta.dir, '../../scripts/test-preload.ts'),
        ...(signedIn ? ['--preload', join(import.meta.dir, 'telemetry-signed-in.fixture.ts')] : []),
        mode === 'init'
          ? join(import.meta.dir, '../init/telemetry-init.fixture.ts')
          : mode === 'workflow'
            ? join(import.meta.dir, '../aws/durable-executions-privacy.fixture.ts')
            : join(import.meta.dir, 'telemetry-completion.fixture.ts'),
        mode
      ],
      {
        cwd: resolve(import.meta.dir, '../..'),
        env: {
          PATH: process.env.PATH,
          POSTHOG_PROJECT_TOKEN: 'phc_synthetic_test',
          POSTHOG_HOST: `http://127.0.0.1:${server.port}`,
          POSTHOG_ENVIRONMENT: 'test',
          TZ: 'Europe/Prague',
          STP_DISABLE_TELEMETRY: disabled ? '1' : '0',
          ...(mode === 'failure'
            ? { CLAUDECODE: '1', GITHUB_ACTIONS: 'true', CODESPACES: 'true', STP_TELEMETRY_INTERNAL: '1' }
            : {})
        },
        stdout: 'pipe',
        stderr: 'pipe'
      }
    );
    const stdout = new Response(child.stdout).text();
    const stderr = new Response(child.stderr).text();
    const timeout = setTimeout(() => child.kill(), 5000);
    try {
      expect(await child.exited).toBe(0);
      expect(await stderr).toBe('');
      return (await stdout).trim();
    } finally {
      clearTimeout(timeout);
      if (child.exitCode === null) child.kill();
      await child.exited;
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
    stop();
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
    expect(event.properties).toMatchObject({ app: 'cli', environment: 'test', mechanism: 'command_handler' });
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
    stop();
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
    stop();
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
      verification: 'inconclusive',
      verification_passed_services: 1,
      verification_skipped_services: 1,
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
      'private result text',
      'customerResourceName',
      'private-worker-name',
      'privateWorkerResource',
      'private failure message',
      'private log line'
    ]) {
      expect(requests[0]!.body).not.toContain(value);
    }
    requests.length = 0;
    expect(await run('init', true)).toBe('init-completed');
    expect(requests).toHaveLength(0);
  } finally {
    stop();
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
    stop();
  }
});

test('without an account only the allowlisted completion is sent: no exception, init or argument data', async () => {
  const { requests, run, stop } = collector();
  try {
    // The notice was not shown in these processes, so nothing at all is sent; the CLI-process spec covers the notice.
    expect(await run('completion', false, { signedIn: false })).toBe('command-completed');
    expect(await run('init', false, { signedIn: false })).toBe('init-completed');
    expect(JSON.parse(await run('exception', false, { signedIn: false }))).toEqual({ id: null });
    expect(requests).toEqual([]);
  } finally {
    stop();
  }
});
