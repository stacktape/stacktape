import { afterEach, describe, expect, test } from 'bun:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { DevPublicEndpoint } from '@domain-services/tunnel/dev-endpoints';
import type { LocalTarget } from '@domain-services/tunnel/local-app';
import type {
  startTunnelClient,
  TunnelClient,
  TunnelClientOptions,
  TunnelSessionEnd
} from '@domain-services/tunnel/client';
import type { TunnelLease } from '@domain-services/tunnel/protocol';
import type { RelayTunnelClientOptions, startRelayTunnelClient } from '@domain-services/tunnel/relay-client';
import { UserCancelledError } from '@application-services/tui-manager';
import { CliError } from '@utils/errors';
import { createFrontendStatusReporter } from './frontend-status';
import {
  arePublicUrlsPasswordProtected,
  assertRunningAgentServesPublicUrls,
  assertWebSocketsWithPublic,
  claimReplacedPublicUrls,
  confirmPublicUrlTransportChanges,
  getPublicAddressParams,
  getPublicUrl,
  getPublicUrls,
  isPublicUrlWithWebSockets,
  planDevPublicEndpoints,
  resetPublicUrlSession,
  resolvePublicEndpointTransports,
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
    transport: 'serverless' as const,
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
      const ended = new Promise<TunnelSessionEnd>((resolveEnd) => endings.set(table, resolveEnd));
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
    // The gateway of a `relay` endpoint holds its sessions by host; its holders never expire on their own.
    const relayed: RelayTunnelClientOptions[] = [];
    const startRelayClient = (async (options: RelayTunnelClientOptions) => {
      const host = new URL(options.url).host;
      const holder = holders[host];
      if (holder && holder.expiresAt > clock && !options.takeOver) return { started: false, holder };
      relayed.push(options);
      const ended = new Promise<TunnelSessionEnd>((resolveEnd) => endings.set(host, resolveEnd));
      return {
        started: true,
        client: {
          ended,
          stop: async () => {
            stopped.push(host);
            endings.get(host)?.({ reason: 'stopped' });
          },
          stats: () => ({ streams: 0, connected: true }),
          dropConnection: () => {}
        }
      };
    }) as typeof startRelayTunnelClient;
    const ended: { code: string; message: string; agentPort?: number }[] = [];
    const slept: number[] = [];
    const deps = {
      startClient,
      startRelayClient,
      now: () => clock,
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
    return { deps, taken, relayed, stopped, endings, ended, slept, now: () => clock };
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

  const relayEndpoint = (resourceName: string) => ({
    transport: 'relay' as const,
    resourceName,
    url: `https://${resourceName}.cloudfront.net`,
    distributionId: `E${resourceName}`,
    origin: {
      networkName: 'stp-dev-network-eu-west-1',
      vpcOriginId: 'vo_1',
      originDomain: 'ip-10-0-0-1.eu-west-1.compute.internal',
      offlinePageDomain: 'off.lambda-url.eu-west-1.on.aws'
    }
  });
  const relay = {
    stackName: 'shop-dev',
    signTicket: async () => 'ticket',
    onReconnectFailed: async () => {}
  };

  test('a public URL with WebSockets is served through the gateway, next to one without', async () => {
    const { deps, taken, relayed } = fakeClients();
    await startPublicUrlSession(
      {
        workloads: [
          { name: 'api', resourceType: 'web-service', endpoint: endpoint('api') },
          { name: 'web', resourceType: 'nextjs-web', endpoint: relayEndpoint('web') }
        ],
        password: 'secret',
        takeOver: false,
        relay
      },
      deps
    );
    expect(taken.map(({ table }) => table)).toEqual(['table-api']);
    expect(relayed).toHaveLength(1);
    expect(relayed[0]).toMatchObject({
      url: 'https://web.cloudfront.net',
      name: 'shop-dev-web-public',
      password: 'secret',
      takeOver: false
    });
    expect(isPublicUrlWithWebSockets('web')).toBeTrue();
    expect(isPublicUrlWithWebSockets('api')).toBeFalse();
    expect(getPublicAddressParams('web')).toEqual({ url: 'https://web.cloudfront.net' });
    // The same rules as without WebSockets: nothing is reached until the app serves, and nothing while it is down.
    const target = relayed[0]!.port as () => LocalTarget | undefined;
    expect(target()).toBeUndefined();
    servePublicUrl('web', { port: 3000, host: '127.0.0.1' });
    expect(target()).toEqual({ port: 3000, host: '127.0.0.1' });
    servePublicUrl('web', undefined);
    expect(target()).toBeUndefined();
  });

  test('a public URL with WebSockets that another session serves fails the start and releases what it took', async () => {
    const holder = { session: 'other', label: 'Joe (desktop, ~/shop)', since: 900_000, expiresAt: Infinity };
    const { deps, stopped } = fakeClients({ 'web.cloudfront.net': holder });
    const error = (await startPublicUrlSession(
      {
        workloads: [
          { name: 'api', resourceType: 'web-service', endpoint: endpoint('api') },
          { name: 'web', resourceType: 'nextjs-web', endpoint: relayEndpoint('web') }
        ],
        takeOver: false,
        relay
      },
      deps
    ).catch((caught: unknown) => caught)) as CliError;
    expect(error.code).toBe('DEV_PUBLIC_URL_IN_USE');
    expect(error.message).toContain('https://web.cloudfront.net');
    expect(stopped).toEqual(['table-api']);
  });

  test("a gateway's hold of an earlier session of this developer is waited out for about a lease time", async () => {
    const holder = { session: 'crashed', label: LABEL, since: 900_000, expiresAt: Infinity };
    const { deps, slept } = fakeClients({ 'web.cloudfront.net': holder });
    const error = (await startPublicUrlSession(
      {
        workloads: [{ name: 'web', resourceType: 'nextjs-web', endpoint: relayEndpoint('web') }],
        takeOver: false,
        relay
      },
      deps
    ).catch((caught: unknown) => caught)) as CliError;
    expect(error.code).toBe('DEV_PUBLIC_URL_IN_USE');
    const waited = slept.reduce((sum, ms) => sum + ms, 0);
    expect(waited).toBeGreaterThanOrEqual(45_000);
    expect(waited).toBeLessThan(65_000);
  });

  test('a public URL with WebSockets that another session took over stops this session', async () => {
    const { deps, endings, ended } = fakeClients();
    await startPublicUrlSession(
      {
        workloads: [{ name: 'web', resourceType: 'nextjs-web', endpoint: relayEndpoint('web') }],
        takeOver: true,
        relay
      },
      deps
    );
    endings.get('web.cloudfront.net')!({
      reason: 'taken-over',
      holder: { session: '', label: 'Joe (desktop, ~/shop)', since: 1, expiresAt: Infinity }
    });
    await delay(0);
    expect(ended[0]).toMatchObject({ code: 'DEV_PUBLIC_URL_TAKEN_OVER' });
  });

  // A start that changes a URL's transport replaces its address. Another session that serves the old address must
  // refuse that, or with --take-over stop, as at any start.
  test('a changed transport takes the lease of the address it replaces, as a start does, until the deployment', async () => {
    const holder = { session: 'other', label: 'Joe (desktop, ~/shop)', since: 900_000, expiresAt: 1_040_000 };
    const relayHolder = { ...holder, expiresAt: Infinity };

    const refused = fakeClients({ 'table-api': holder });
    const error = (await claimReplacedPublicUrls(
      { endpoints: [endpoint('api')], takeOver: false, relay: async () => relay },
      refused.deps
    ).catch((caught: unknown) => caught)) as CliError;
    expect(error.code).toBe('DEV_PUBLIC_URL_IN_USE');
    expect(error.message).toContain('Joe (desktop, ~/shop)');
    expect(refused.taken).toEqual([]);

    const taking = fakeClients({ 'table-api': holder, 'web.cloudfront.net': relayHolder });
    const gatewayUrls: string[][] = [];
    const release = await claimReplacedPublicUrls(
      {
        endpoints: [endpoint('api'), relayEndpoint('web')],
        takeOver: true,
        relay: async (urls) => {
          gatewayUrls.push(urls);
          return relay;
        }
      },
      taking.deps
    );
    expect(gatewayUrls).toEqual([['https://web.cloudfront.net']]);
    expect(taking.taken).toMatchObject([{ table: 'table-api', takeOver: true }]);
    expect(taking.relayed).toMatchObject([{ url: 'https://web.cloudfront.net', takeOver: true }]);
    // Held until the deployment removed the old endpoints: the other session notices at its next renewal.
    expect(taking.stopped).toEqual([]);
    await release();
    expect(taking.stopped.sort()).toEqual(['table-api', 'web.cloudfront.net']);

    // With the dev box stopped, no session can hold an address with WebSockets.
    const boxStopped = fakeClients({ 'web.cloudfront.net': relayHolder });
    await (
      await claimReplacedPublicUrls(
        { endpoints: [relayEndpoint('web')], takeOver: false, relay: async () => undefined },
        boxStopped.deps
      )
    )();
    expect(boxStopped.relayed).toEqual([]);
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

describe('--websockets', () => {
  const deployed = new Map([
    ['api', { transport: 'serverless' as const, url: 'https://api.lambda-url.eu-west-1.on.aws' }],
    ['web', { transport: 'relay' as const, url: 'https://web.cloudfront.net' }]
  ]);

  test('chooses the transport of new public URLs; existing ones keep theirs without it', () => {
    const { transports, changes } = resolvePublicEndpointTransports({
      publicNames: new Set(['api', 'web', 'docs']),
      websockets: undefined,
      deployed
    });
    expect(Object.fromEntries(transports)).toEqual({ api: 'serverless', web: 'relay', docs: 'serverless' });
    expect(changes).toEqual([]);
    expect(
      Object.fromEntries(
        resolvePublicEndpointTransports({ publicNames: new Set(['docs']), websockets: true, deployed }).transports
      )
    ).toEqual({ api: 'serverless', web: 'relay', docs: 'relay' });
  });

  test('a session without --public keeps every endpoint as it is', () => {
    const { transports, changes } = resolvePublicEndpointTransports({
      publicNames: new Set(),
      websockets: undefined,
      deployed
    });
    expect(Object.fromEntries(transports)).toEqual({ api: 'serverless', web: 'relay' });
    expect(changes).toEqual([]);
  });

  test('lists the existing public URLs whose address a changed transport replaces', () => {
    expect(
      resolvePublicEndpointTransports({ publicNames: new Set(['api', 'web']), websockets: true, deployed }).changes
    ).toEqual([{ name: 'api', from: 'serverless', to: 'relay', url: 'https://api.lambda-url.eu-west-1.on.aws' }]);
    expect(
      resolvePublicEndpointTransports({ publicNames: new Set(['api', 'web']), websockets: false, deployed }).changes
    ).toEqual([{ name: 'web', from: 'relay', to: 'serverless', url: 'https://web.cloudfront.net' }]);
  });

  // A start reads the deployed endpoints before the dev network, which can take minutes; another session of the stage
  // may deploy its endpoint meanwhile. The plan made from the reading taken right before the template keeps it.
  test('the plan keeps an endpoint another session deployed after this one first read the stack', () => {
    const origin = {
      networkName: 'net',
      vpcOriginId: 'vo-1',
      originDomain: 'origin.example',
      offlinePageDomain: 'offline.example'
    };
    const served = new Map([['api', 'relay' as const]]);
    const firstReading = new Map<string, DevPublicEndpoint>();
    const freshReading = new Map<string, DevPublicEndpoint>([
      [
        'web',
        {
          transport: 'relay',
          resourceName: 'web',
          url: 'https://web.cloudfront.net',
          distributionId: 'E1',
          origin
        }
      ],
      [
        'docs',
        {
          transport: 'serverless',
          resourceName: 'docs',
          url: 'https://docs.lambda-url.on.aws',
          queueUrl: 'https://sqs.eu-west-1.amazonaws.com/1/q',
          tableName: 'table',
          functionName: 'shop-dev-docs-public'
        }
      ]
    ]);
    expect([...planDevPublicEndpoints({ served, deployed: firstReading, relayOrigin: origin }).keys()]).toEqual([
      'api'
    ]);
    const plan = planDevPublicEndpoints({ served, deployed: freshReading, relayOrigin: undefined });
    expect(Object.fromEntries(plan)).toEqual({
      web: { transport: 'relay', origin },
      docs: { transport: 'serverless' },
      // Without a relay this session prepared, a served relay endpoint without a deployed origin cannot lead anywhere.
      api: { transport: 'serverless' }
    });
  });

  test('needs --public', () => {
    expect(() => assertWebSocketsWithPublic({ websockets: true, hasPublic: false })).toThrow(
      expect.objectContaining({ code: 'CLI_DEV_WEBSOCKETS_WITHOUT_PUBLIC' })
    );
    expect(() => assertWebSocketsWithPublic({ websockets: undefined, hasPublic: false })).not.toThrow();
    expect(() => assertWebSocketsWithPublic({ websockets: false, hasPublic: true })).not.toThrow();
  });

  const change = {
    name: 'api',
    from: 'serverless' as const,
    to: 'relay' as const,
    url: 'https://api.lambda-url.eu-west-1.on.aws'
  };

  test('a changed address needs confirmation: --yes, or an answer in a terminal', async () => {
    const said: string[] = [];
    await confirmPublicUrlTransportChanges({
      changes: [change],
      autoConfirm: true,
      canAsk: () => false,
      info: (message) => said.push(message)
    });
    expect(said[0]).toContain('https://api.lambda-url.eu-west-1.on.aws');
    expect(said[0]).toContain('new address replaces it');

    const refused = (await confirmPublicUrlTransportChanges({
      changes: [change],
      autoConfirm: false,
      canAsk: () => false,
      info: () => {}
    }).catch((caught: unknown) => caught)) as CliError;
    expect(refused.code).toBe('CONFIRMATION_REQUIRED');
    expect(refused.message).toContain('https://api.lambda-url.eu-west-1.on.aws');
    expect(String(refused.hints)).toContain('--yes');

    const asked: string[] = [];
    await confirmPublicUrlTransportChanges({
      changes: [change],
      autoConfirm: false,
      canAsk: () => true,
      prompt: async (message) => {
        asked.push(message);
        return true;
      },
      info: () => {}
    });
    expect(asked[0]).toContain('Replace the address?');

    const declined = await confirmPublicUrlTransportChanges({
      changes: [{ ...change, from: 'relay', to: 'serverless', url: 'https://web.cloudfront.net' }],
      autoConfirm: false,
      canAsk: () => true,
      prompt: async () => false,
      info: () => {}
    }).catch((caught: unknown) => caught);
    expect(declined).toBeInstanceOf(UserCancelledError);
  });

  test('a start without a changed address asks nothing', async () => {
    await confirmPublicUrlTransportChanges({
      changes: [],
      autoConfirm: false,
      canAsk: () => false,
      prompt: async () => {
        throw new Error('asked');
      }
    });
  });

  test('a running session whose public URLs are of another kind is not reused', () => {
    const payload = {
      port: 7331,
      workloads: [
        { name: 'api', publicUrl: 'https://api.lambda-url.eu-west-1.on.aws' },
        { name: 'web', publicUrl: 'https://web.cloudfront.net', publicUrlWebSockets: true }
      ]
    };
    const check = (names: string[], websockets?: boolean) => {
      try {
        assertRunningAgentServesPublicUrls({
          payload,
          requested: { names: new Set(names), password: false, websockets }
        });
      } catch (error) {
        return (error as CliError).message;
      }
      return undefined;
    };
    expect(check(['web'], true)).toBeUndefined();
    expect(check(['api'], false)).toBeUndefined();
    expect(check(['api', 'web'])).toBeUndefined();
    expect(check(['api'], true)).toContain('carries no WebSockets');
    expect(check(['all'], false)).toContain('`web`');
  });
});
