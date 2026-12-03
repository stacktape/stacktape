import { afterEach, describe, expect, test } from 'bun:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { LocalTarget } from '@domain-services/tunnel/local-app';
import type {
  startTunnelClient,
  TunnelClient,
  TunnelClientOptions,
  TunnelSessionEnd
} from '@domain-services/tunnel/client';
import type { TunnelLease } from '@domain-services/tunnel/protocol';
import { CliError } from '@utils/errors';
import { createFrontendStatusReporter } from './frontend-status';
import {
  arePublicUrlsPasswordProtected,
  assertRunningAgentServesPublicUrls,
  getPublicAddressParams,
  getPublicUrl,
  getPublicUrls,
  resetPublicUrlSession,
  resolvePublicResourceNames,
  resolvePublicUrlPassword,
  servePublicUrl,
  startPublicUrlSession,
  stopPublicUrls
} from './public-urls';

const configuredTypes = {
  api: 'web-service',
  web: 'nextjs-web',
  site: 'hosting-bucket',
  internal: 'private-service',
  jobs: 'worker-service',
  mcw: 'multi-container-workload',
  fn: 'function'
};
const running = [
  { name: 'api', type: 'web-service' },
  { name: 'web', type: 'nextjs-web' },
  { name: 'internal', type: 'private-service' },
  { name: 'jobs', type: 'worker-service' },
  { name: 'fn', type: 'function' }
];

const resolve = (requested: string[], runningResources = running) =>
  resolvePublicResourceNames({ requested: new Set(requested), running: runningResources, configuredTypes });

const errorOf = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error as { code: string; message: string; hints?: string[] | string };
  }
  throw new Error('expected an error');
};

describe('--public', () => {
  test('nothing requested makes nothing public', () => {
    expect(resolve([])).toEqual(new Set());
  });

  test('all means every web service and frontend that runs in the session', () => {
    expect(resolve(['all'])).toEqual(new Set(['api', 'web']));
  });

  test('all without one in the session fails and says what can be public', () => {
    const error = errorOf(() => resolve(['all'], [{ name: 'internal', type: 'private-service' }]));
    expect(error.code).toBe('CLI_DEV_PUBLIC_NOTHING_ELIGIBLE');
  });

  test('names a selection of the eligible resources', () => {
    expect(resolve(['web'])).toEqual(new Set(['web']));
  });

  test('a private or worker service is refused with the reason', () => {
    const privateError = errorOf(() => resolve(['internal']));
    expect(privateError.code).toBe('CLI_DEV_PUBLIC_RESOURCE_NOT_ELIGIBLE');
    expect(privateError.message).toContain('private-service');
    expect(privateError.message).toContain('only resources in its VPC reach it');
    const workerError = errorOf(() => resolve(['jobs']));
    expect(workerError.message).toContain('receives no requests');
    expect(errorOf(() => resolve(['mcw'])).message).toContain('load balancer or HTTP API');
    expect(errorOf(() => resolve(['fn'])).message).toContain('runs in AWS');
  });

  test('an unknown name or one that does not run in the session is refused', () => {
    expect(errorOf(() => resolve(['nope'])).code).toBe('CLI_DEV_PUBLIC_RESOURCE_NOT_FOUND');
    const notRunning = errorOf(() => resolve(['site']));
    expect(notRunning.code).toBe('CLI_DEV_PUBLIC_RESOURCE_NOT_RUNNING');
    expect(String(notRunning.hints)).toContain('dev.command');
  });
});

describe('the password of public URLs', () => {
  test('comes from --password or STACKTAPE_TUNNEL_PASSWORD', () => {
    expect(resolvePublicUrlPassword({ argPassword: 'secret', hasPublic: true, environment: {} })).toBe('secret');
    expect(
      resolvePublicUrlPassword({
        argPassword: undefined,
        hasPublic: true,
        environment: { STACKTAPE_TUNNEL_PASSWORD: 'from-env' }
      })
    ).toBe('from-env');
    expect(resolvePublicUrlPassword({ argPassword: undefined, hasPublic: true, environment: {} })).toBeUndefined();
  });

  test('is ignored from the environment without --public and refused as an argument', () => {
    expect(
      resolvePublicUrlPassword({
        argPassword: undefined,
        hasPublic: false,
        environment: { STACKTAPE_TUNNEL_PASSWORD: 'from-env' }
      })
    ).toBeUndefined();
    expect(
      errorOf(() => resolvePublicUrlPassword({ argPassword: 'secret', hasPublic: false, environment: {} })).code
    ).toBe('CLI_DEV_PASSWORD_WITHOUT_PUBLIC');
    expect(errorOf(() => resolvePublicUrlPassword({ argPassword: '', hasPublic: true, environment: {} })).code).toBe(
      'TUNNEL_PASSWORD_EMPTY'
    );
  });
});

describe('the public URL session', () => {
  afterEach(() => resetPublicUrlSession());

  const endpoint = (resourceName: string) => ({
    resourceName,
    url: `https://${resourceName}.lambda-url.eu-west-1.on.aws`,
    queueUrl: 'https://sqs.eu-west-1.amazonaws.com/1/q',
    tableName: `table-${resourceName}`,
    functionName: `stack-${resourceName}-public`
  });
  const LABEL = 'Jane (laptop, ~/shop)';

  /** A stand-in for the tunnel client: leases are taken from `holders`, by table, and recorded in `taken`. */
  const fakeClients = (holders: Record<string, TunnelLease | undefined> = {}) => {
    const taken: { table: string; takeOver: boolean; target: () => LocalTarget | undefined }[] = [];
    const stopped: string[] = [];
    const endings = new Map<string, (end: TunnelSessionEnd) => void>();
    let clock = 1_000_000;
    const startClient = (async (options: TunnelClientOptions) => {
      const table = options.endpoint.tableName;
      const holder = holders[table];
      if (holder && holder.expiresAt > clock && !options.takeOver) return { started: false, holder };
      taken.push({ table, takeOver: options.takeOver, target: options.port as () => LocalTarget | undefined });
      const lease = { ...options.identity, since: clock, expiresAt: clock + 45_000 };
      const ended = new Promise<TunnelSessionEnd>((resolve) => endings.set(table, resolve));
      const client: TunnelClient = {
        lease,
        ended,
        stop: async () => {
          stopped.push(table);
          endings.get(table)?.({ reason: 'stopped' });
        },
        stats: () => ({ inFlight: 0, pollers: 0 })
      };
      return { started: true, client };
    }) as typeof startTunnelClient;
    const ended: { code: string; message: string; agentPort?: number }[] = [];
    const slept: number[] = [];
    const deps = {
      startClient,
      createClients: () => ({ sqs: {} as never, dynamo: {} as never, clock: { now: () => clock } as never }),
      sleep: async (ms: number) => {
        slept.push(ms);
        clock += ms;
      },
      label: () => LABEL,
      endSession: (args: { code: string; message: string; agentPort?: number }) => {
        ended.push(args);
      }
    };
    return { deps, taken, stopped, endings, ended, slept, now: () => clock };
  };

  test('gives other local workloads the public address instead of the loopback one', async () => {
    const { deps } = fakeClients();
    await startPublicUrlSession(
      {
        workloads: [
          { name: 'api', resourceType: 'web-service', endpoint: endpoint('api') },
          { name: 'web', resourceType: 'nextjs-web', endpoint: endpoint('web') }
        ],
        takeOver: false
      },
      deps
    );
    expect(getPublicUrl('api')).toBe('https://api.lambda-url.eu-west-1.on.aws');
    expect(getPublicUrl('internal')).toBeUndefined();
    expect(getPublicUrls()).toEqual({
      api: 'https://api.lambda-url.eu-west-1.on.aws',
      web: 'https://web.lambda-url.eu-west-1.on.aws'
    });
    expect(getPublicAddressParams('api')).toEqual({
      url: 'https://api.lambda-url.eu-west-1.on.aws',
      domain: 'api.lambda-url.eu-west-1.on.aws'
    });
    expect(getPublicAddressParams('internal')).toBeUndefined();
    expect(arePublicUrlsPasswordProtected()).toBeFalse();
  });

  test('takes every lease at the start; a ready workload only sets where its URL leads', async () => {
    const { deps, taken } = fakeClients();
    await startPublicUrlSession(
      {
        workloads: [
          { name: 'api', resourceType: 'web-service', endpoint: endpoint('api') },
          { name: 'web', resourceType: 'nextjs-web', endpoint: endpoint('web') }
        ],
        password: 'secret',
        takeOver: false
      },
      deps
    );
    expect(taken.map(({ table }) => table).sort()).toEqual(['table-api', 'table-web']);
    const api = taken.find(({ table }) => table === 'table-api')!;
    // Until the workload serves, a visitor gets the page that says the app is not running.
    expect(api.target()).toBeUndefined();
    servePublicUrl('api', { port: 3000, host: '127.0.0.1' });
    expect(api.target()).toEqual({ port: 3000, host: '127.0.0.1' });
    servePublicUrl('api', { port: 3001, host: '::1' });
    expect(api.target()).toEqual({ port: 3001, host: '::1' });
    // A crashed or restarting workload leaves its port; the URL leads nowhere until it serves again.
    servePublicUrl('api', undefined);
    expect(api.target()).toBeUndefined();
    // Never a second lease.
    expect(taken).toHaveLength(2);
    expect(arePublicUrlsPasswordProtected()).toBeTrue();
  });

  test('a public URL that another session serves fails the start and releases the leases it took', async () => {
    const holder = { session: 'other', label: 'Joe (desktop, ~/shop)', since: 900_000, expiresAt: 1_040_000 };
    const { deps, stopped } = fakeClients({ 'table-web': holder });
    const start = startPublicUrlSession(
      {
        workloads: [
          { name: 'api', resourceType: 'web-service', endpoint: endpoint('api') },
          { name: 'web', resourceType: 'nextjs-web', endpoint: endpoint('web') }
        ],
        takeOver: false
      },
      deps
    );
    const error = (await start.catch((caught: unknown) => caught)) as CliError;
    expect(error).toBeInstanceOf(CliError);
    expect(error.code).toBe('DEV_PUBLIC_URL_IN_USE');
    expect(error.message).toContain('web');
    expect(error.message).toContain('Joe (desktop, ~/shop)');
    expect(error.hints?.join(' ')).toContain('--take-over');
    expect(stopped).toEqual(['table-api']);
  });

  test('--take-over takes a URL another session serves', async () => {
    const holder = { session: 'other', label: 'Joe (desktop, ~/shop)', since: 900_000, expiresAt: 1_040_000 };
    const { deps, taken } = fakeClients({ 'table-api': holder });
    await startPublicUrlSession(
      { workloads: [{ name: 'api', resourceType: 'web-service', endpoint: endpoint('api') }], takeOver: true },
      deps
    );
    expect(taken).toMatchObject([{ table: 'table-api', takeOver: true }]);
  });

  test('an earlier session of the same developer on this machine is waited out until its lease expires', async () => {
    const holder = { session: 'crashed', label: LABEL, since: 900_000, expiresAt: 1_030_000 };
    const { deps, taken, slept } = fakeClients({ 'table-api': holder });
    await startPublicUrlSession(
      { workloads: [{ name: 'api', resourceType: 'web-service', endpoint: endpoint('api') }], takeOver: false },
      deps
    );
    expect(slept.reduce((sum, ms) => sum + ms, 0)).toBeGreaterThanOrEqual(30_000);
    expect(taken).toHaveLength(1);
  });

  test('a lease of the same label that stays held fails the start after about one lease time', async () => {
    const holder = { session: 'other-terminal', label: LABEL, since: 900_000, expiresAt: 9_000_000 };
    const { deps, slept } = fakeClients({ 'table-api': holder });
    const error = (await startPublicUrlSession(
      { workloads: [{ name: 'api', resourceType: 'web-service', endpoint: endpoint('api') }], takeOver: false },
      deps
    ).catch((caught: unknown) => caught)) as CliError;
    expect(error.code).toBe('DEV_PUBLIC_URL_IN_USE');
    const waited = slept.reduce((sum, ms) => sum + ms, 0);
    expect(waited).toBeGreaterThanOrEqual(45_000);
    expect(waited).toBeLessThan(65_000);
  });

  test('a public URL taken over by another session stops this session with the reason', async () => {
    const { deps, endings, ended } = fakeClients();
    await startPublicUrlSession(
      {
        workloads: [{ name: 'api', resourceType: 'web-service', endpoint: endpoint('api') }],
        takeOver: true,
        agentPort: 7331
      },
      deps
    );
    endings.get('table-api')!({
      reason: 'taken-over',
      holder: { session: 'other', label: 'Joe (desktop, ~/shop)', since: 1, expiresAt: 2 }
    });
    await delay(0);
    expect(ended).toHaveLength(1);
    expect(ended[0]).toMatchObject({ code: 'DEV_PUBLIC_URL_TAKEN_OVER', agentPort: 7331 });
    expect(ended[0]!.message).toContain('Joe (desktop, ~/shop) took over the public URL of api');
    expect(ended[0]!.message).toContain('--take-over');
  });

  test('stopping the session releases every lease and ends nothing', async () => {
    const { deps, stopped, ended } = fakeClients();
    await startPublicUrlSession(
      {
        workloads: [
          { name: 'api', resourceType: 'web-service', endpoint: endpoint('api') },
          { name: 'web', resourceType: 'nextjs-web', endpoint: endpoint('web') }
        ],
        takeOver: false
      },
      deps
    );
    await stopPublicUrls();
    await delay(0);
    expect(stopped.sort()).toEqual(['table-api', 'table-web']);
    expect(ended).toEqual([]);
    // After the stop, nothing changes where a URL leads.
    servePublicUrl('api', { port: 3000 });
    await stopPublicUrls();
  });

  test('a frontend leads its public URL to its verified listener, and nowhere while it restarts or failed', async () => {
    const { deps, taken } = fakeClients();
    await startPublicUrlSession(
      { workloads: [{ name: 'web', resourceType: 'nextjs-web', endpoint: endpoint('web') }], takeOver: false },
      deps
    );
    const target = taken[0]!.target;
    const { onStateChange } = createFrontendStatusReporter('web');
    onStateChange({
      status: 'ready',
      port: 3001,
      url: 'http://web.dev.localhost:1385',
      listener: { host: '::1', port: 3001 }
    });
    expect(target()).toEqual({ host: '::1', port: 3001 });
    // A compile keeps it: the server still listens.
    onStateChange({ status: 'compiling', port: 3001, listener: { host: '::1', port: 3001 } });
    expect(target()).toEqual({ host: '::1', port: 3001 });
    onStateChange({ status: 'error', port: 3001, error: 'The dev server exited with code 1 after it was ready.' });
    expect(target()).toBeUndefined();
    onStateChange({
      status: 'ready',
      port: 3002,
      url: 'http://web.dev.localhost:1385',
      listener: { host: '127.0.0.1', port: 3002 }
    });
    expect(target()).toEqual({ host: '127.0.0.1', port: 3002 });
    // A restart: the old server stops first, and another program could take its port meanwhile.
    onStateChange({ status: 'starting' });
    expect(target()).toBeUndefined();
  });

  test('serves nothing without a session or for a workload that is not public', () => {
    servePublicUrl('api', { port: 3000 });
    expect(getPublicUrl('api')).toBeUndefined();
    expect(arePublicUrlsPasswordProtected()).toBeFalse();
  });
});

describe('a start that finds its stage running', () => {
  const payload = {
    port: 7331,
    workloads: [{ name: 'api', publicUrl: 'https://api.lambda-url.eu-west-1.on.aws' }, { name: 'web' }],
    publicUrlsPasswordProtected: false
  };
  const mismatch = (run: () => void) => {
    try {
      run();
    } catch (error) {
      return error as CliError;
    }
    return undefined;
  };

  test('reports it when it serves what the start asks for', () => {
    expect(
      mismatch(() => assertRunningAgentServesPublicUrls({ payload, requested: { names: new Set(), password: false } }))
    ).toBeUndefined();
    expect(
      mismatch(() =>
        assertRunningAgentServesPublicUrls({ payload, requested: { names: new Set(['api']), password: false } })
      )
    ).toBeUndefined();
    expect(
      mismatch(() =>
        assertRunningAgentServesPublicUrls({ payload, requested: { names: new Set(['all']), password: false } })
      )
    ).toBeUndefined();
  });

  test('refuses it when a requested resource is not public there, and says how to restart', () => {
    const error = mismatch(() =>
      assertRunningAgentServesPublicUrls({ payload, requested: { names: new Set(['api', 'web']), password: false } })
    );
    expect(error?.code).toBe('DEV_SESSION_PUBLIC_URLS_MISMATCH');
    expect(error?.message).toContain('does not serve `web` at a public URL');
    expect(String(error?.hints)).toContain('stacktape dev stop --agent-port 7331');
    const none = mismatch(() =>
      assertRunningAgentServesPublicUrls({
        payload: { port: 7331, workloads: [{ name: 'api' }] },
        requested: { names: new Set(['all']), password: false }
      })
    );
    expect(none?.message).toContain('serves no public URL');
  });

  test('refuses it when the start sets a password and its public URLs have none', () => {
    const error = mismatch(() =>
      assertRunningAgentServesPublicUrls({ payload, requested: { names: new Set(['api']), password: true } })
    );
    expect(error?.code).toBe('DEV_SESSION_PUBLIC_URLS_MISMATCH');
    expect(error?.message).toContain('have no password');
    expect(
      mismatch(() =>
        assertRunningAgentServesPublicUrls({
          payload: { ...payload, publicUrlsPasswordProtected: true },
          requested: { names: new Set(['api']), password: true }
        })
      )
    ).toBeUndefined();
  });
});
