import type { CliError } from '@utils/errors';
import { describe, expect, test } from 'bun:test';
import type { DevNetwork, DevNetworkAws, DevBoxState } from '@domain-services/dev-network';
import type { SharedStackDetails } from '@domain-services/shared-resource-stack-manager';
import type { CloudFormationTemplate } from '@stacktape/cloudformation/resource';
import { verifyGatewayTicket } from './gateway-protocol';
import { TUNNEL_GATEWAY_VERSION } from './gateway-source';
import { ensureTunnelEndpoint, type TunnelStacksAws } from './index';
import {
  checkGatewayHealth,
  createTicketSigner,
  ensureGatewayKey,
  ensureTunnelGateway,
  listNetworkRelayTunnels,
  readRelayTunnelStatus,
  type RelayTransportAws,
  type RelayTunnelEndpoint,
  waitForGateway
} from './relay-transport';

// CloudFormation as an in-memory map: a create or update completes at once, and its outputs are the template's literal
// outputs plus the values below for those CloudFormation computes.

const network: DevNetwork = {
  stackName: 'stacktape-dev-network',
  vpcId: 'vpc-1',
  privateSubnetIds: ['subnet-a', 'subnet-b'],
  lambdaSecurityGroupId: 'sg-lambda',
  boxInstanceId: 'i-box',
  boxPrivateIp: '10.230.9.138',
  keeperFunctionName: 'stacktape-dev-network-keeper'
};

const COMPUTED: Record<string, string> = {
  VpcOriginId: 'vo_1',
  OfflinePageDomain: 'offline.lambda-url.eu-west-1.on.aws',
  DistributionId: 'E1',
  TunnelUrl: 'https://d1.cloudfront.net'
};

const createStacks = () => {
  const stacks = new Map<string, SharedStackDetails>();
  const calls: Array<{ action: 'create' | 'update'; stackName: string; parameters: Record<string, string> }> = [];
  const deploy = (
    action: 'create' | 'update',
    input: {
      stackName: string;
      template: CloudFormationTemplate;
      parameters: Array<{ ParameterKey: string; ParameterValue: string }>;
    }
  ) => {
    calls.push({
      action,
      stackName: input.stackName,
      parameters: Object.fromEntries(
        input.parameters.map(({ ParameterKey, ParameterValue }) => [ParameterKey, ParameterValue])
      )
    });
    stacks.set(input.stackName, {
      StackId: `${input.stackName}-id`,
      StackName: input.stackName,
      StackStatus: action === 'create' ? 'CREATE_COMPLETE' : 'UPDATE_COMPLETE',
      Parameters: input.parameters,
      Outputs: Object.entries(input.template.Outputs ?? {}).map(([OutputKey, { Value }]) => ({
        OutputKey,
        OutputValue: typeof Value === 'string' ? Value : COMPUTED[OutputKey]
      }))
    });
  };
  return {
    stacks,
    calls,
    adapter: {
      get: async (stackName: string) => stacks.get(stackName),
      create: async (input: Parameters<typeof deploy>[1]) => deploy('create', input),
      update: async (input: Parameters<typeof deploy>[1]) => deploy('update', input),
      delete: async (stackName: string) => void stacks.delete(stackName),
      listResources: async () => [],
      getTemplate: async () => ({})
    }
  };
};

const fakeAws = ({
  boxStates = ['running'],
  health = [],
  securityGroup = 'sg-cloudfront',
  ssmOnline = true,
  ssmOnlineAfterReboot = true
}: {
  /** The box state of each describe; the last one repeats. */
  boxStates?: string[];
  /** The gateway's answers, one per health check; the last one repeats. */
  health?: Array<{ status: number; body?: string } | 'error'>;
  securityGroup?: string;
  /** Whether the box's SSM agent is connected before a reboot. */
  ssmOnline?: boolean;
  ssmOnlineAfterReboot?: boolean;
} = {}) => {
  let online = ssmOnline;
  const cloudFormation = createStacks();
  const events: string[] = [];
  const secrets = new Map<string, string>();
  let describes = 0;
  let checks = 0;
  const box = (): DevBoxState => ({
    state: boxStates[Math.min(describes++, boxStates.length - 1)],
    privateDnsName: 'ip-10-230-9-138.eu-west-1.compute.internal',
    securityGroupIds: ['sg-box']
  });
  const aws: RelayTransportAws = {
    network: {
      stacks: cloudFormation.adapter,
      describeBox: async () => box(),
      startBox: async () => void events.push('start box'),
      isBoxOnline: async () => online,
      runOnBox: async ({ comment }) => void events.push(`run: ${comment}`)
    } as unknown as DevNetworkAws,
    rebootBox: async () => {
      events.push('reboot box');
      online = ssmOnlineAfterReboot;
    },
    findSecurityGroupId: async ({ vpcId, groupName }) => {
      events.push(`find ${groupName} in ${vpcId}`);
      return securityGroup;
    },
    readSecret: async (name) => secrets.get(name),
    createSecret: async (name, value) => void (secrets.has(name) || secrets.set(name, value)),
    deleteSecret: async (name) => void secrets.delete(name),
    now: Date.now,
    fetch: (async (url: string) => {
      const answer = health[Math.min(checks++, health.length - 1)] ?? { status: 200, body: '{"version":1}' };
      events.push(`fetch ${new URL(url).pathname}`);
      if (answer === 'error') throw new Error('getaddrinfo ENOTFOUND d1.cloudfront.net');
      return new Response(answer.body ?? '', { status: answer.status });
    }) as unknown as typeof fetch
  };
  return { aws, events, secrets, cloudFormation };
};

describe('gateway stack', () => {
  test('is created first without the ingress rule, then admits the CloudFront security group', async () => {
    const { aws, cloudFormation, events } = fakeAws();
    const gateway = await ensureTunnelGateway({ aws, network, boxSecurityGroupId: 'sg-box', pollIntervalMs: 1 });
    await gateway.admitted;
    expect(gateway).toMatchObject({ vpcOriginId: 'vo_1', offlinePageDomain: COMPUTED.OfflinePageDomain });
    expect(cloudFormation.calls).toEqual([
      {
        action: 'create',
        stackName: 'stacktape-dev-network-gateway',
        parameters: { BoxInstanceId: 'i-box', BoxSecurityGroupId: 'sg-box', OriginSecurityGroupId: '' }
      },
      {
        action: 'update',
        stackName: 'stacktape-dev-network-gateway',
        parameters: { BoxInstanceId: 'i-box', BoxSecurityGroupId: 'sg-box', OriginSecurityGroupId: 'sg-cloudfront' }
      }
    ]);
    expect(events).toEqual(['find CloudFront-VPCOrigins-Service-SG in vpc-1']);

    // The next tunnel finds it complete and changes nothing.
    const again = await ensureTunnelGateway({ aws, network, boxSecurityGroupId: 'sg-box', pollIntervalMs: 1 });
    await again.admitted;
    expect(cloudFormation.calls).toHaveLength(2);
  });

  test('a missing CloudFront security group fails the admission with a readable error', async () => {
    const { aws } = fakeAws({ securityGroup: '' });
    const gateway = await ensureTunnelGateway({ aws, network, boxSecurityGroupId: 'sg-box', pollIntervalMs: 1 });
    await expect(gateway.admitted).rejects.toThrow('CloudFront-VPCOrigins-Service-SG is not in the VPC vpc-1');
  });
});

test('the gateway key is created once and kept', async () => {
  const { aws, secrets } = fakeAws();
  const first = await ensureGatewayKey({ aws, networkName: network.stackName });
  const second = await ensureGatewayKey({ aws, networkName: network.stackName });
  expect(first).toBe(second);
  expect([...secrets.keys()]).toEqual(['/stacktape/dev-network/stacktape-dev-network/gateway-key']);
});

describe('waiting for the gateway', () => {
  const url = 'https://d1.cloudfront.net';

  test('starts a stopped box and waits until the gateway answers through CloudFront', async () => {
    const { aws, events } = fakeAws({
      boxStates: ['stopped', 'stopped', 'running'],
      health: [{ status: 503 }, { status: 200, body: `{"version":${TUNNEL_GATEWAY_VERSION}}` }]
    });
    const result = await waitForGateway({ aws, network, url, pollMs: 1 });
    expect(result).toEqual({ version: TUNNEL_GATEWAY_VERSION });
    expect(events).toEqual(['start box', 'fetch /__stacktape_tunnel/health', 'fetch /__stacktape_tunnel/health']);
  });

  test('installs the gateway on a box that does not run it, once', async () => {
    const { aws, events } = fakeAws({
      health: [{ status: 502 }, { status: 200, body: `{"version":${TUNNEL_GATEWAY_VERSION}}` }]
    });
    await waitForGateway({ aws, network, url, pollMs: 1 });
    expect(events).toEqual([
      'fetch /__stacktape_tunnel/health',
      'run: Stacktape: install the tunnel gateway of the dev box of stacktape-dev-network',
      'fetch /__stacktape_tunnel/health'
    ]);
  });

  test('installs it too when the box runs but CloudFront cannot reach the gateway for a while', async () => {
    const { aws, events } = fakeAws({
      health: [{ status: 503 }, { status: 503 }, { status: 200, body: `{"version":${TUNNEL_GATEWAY_VERSION}}` }]
    });
    await waitForGateway({ aws, network, url, pollMs: 5, installAfterMs: 1 });
    expect(events.filter((event) => event.startsWith('run:'))).toHaveLength(1);
  });

  test('reboots the box once when its SSM agent does not connect, then installs', async () => {
    const { aws, events } = fakeAws({
      ssmOnline: false,
      health: [{ status: 502 }, { status: 200, body: `{"version":${TUNNEL_GATEWAY_VERSION}}` }]
    });
    await waitForGateway({ aws, network, url, pollMs: 1, ssmTimeoutMs: 20 });
    expect(events).toEqual([
      'fetch /__stacktape_tunnel/health',
      'reboot box',
      'run: Stacktape: install the tunnel gateway of the dev box of stacktape-dev-network',
      'fetch /__stacktape_tunnel/health'
    ]);
  });

  // A network created before the box installed nftables without dnf keeps its user data, and its box may never
  // connect: the user must learn how to get a new one.
  test('a box that does not connect after the reboot either says how to replace the dev network', async () => {
    const { aws, events } = fakeAws({ ssmOnline: false, ssmOnlineAfterReboot: false, health: [{ status: 502 }] });
    const error = await waitForGateway({ aws, network, url, pollMs: 1, ssmTimeoutMs: 20 }).then(
      () => undefined,
      (failure: CliError) => failure
    );
    expect(error).toMatchObject({ code: 'DEV_BOX_SSM_TIMEOUT' });
    expect(error!.message).toContain('also after a restart');
    expect(error!.hints.join('\n')).toContain('stacktape dev network delete');
    expect(error!.hints.join('\n')).toContain('stacktape tunnel delete --name');
    expect(events.filter((event) => event === 'reboot box')).toHaveLength(1);
  });

  test('updates an older gateway', async () => {
    const { aws, events } = fakeAws({
      health: [
        { status: 200, body: '{"version":0}' },
        { status: 200, body: `{"version":${TUNNEL_GATEWAY_VERSION}}` }
      ]
    });
    const reasons: unknown[] = [];
    await waitForGateway({ aws, network, url, pollMs: 1, onInstall: (reason) => reasons.push(reason) });
    expect(reasons).toEqual([{ version: 0 }]);
    expect(events.filter((event) => event.startsWith('run:'))).toHaveLength(1);
  });

  test('gives up with the last thing it saw', async () => {
    const { aws } = fakeAws({ health: ['error'] });
    await expect(
      waitForGateway({ aws, network, url, pollMs: 1, timeoutMs: 30, installAfterMs: 60_000 })
    ).rejects.toThrow('getaddrinfo ENOTFOUND d1.cloudfront.net');
  });
});

test('health: a refused connection is told apart from an unreachable box', async () => {
  const answer = (status: number, body = '') => (async () => new Response(body, { status })) as unknown as typeof fetch;
  const url = 'https://d1.cloudfront.net';
  expect(await checkGatewayHealth({ url, fetchImpl: answer(200, '{"version":3}') })).toEqual({
    kind: 'up',
    version: 3
  });
  expect(await checkGatewayHealth({ url, fetchImpl: answer(502) })).toEqual({ kind: 'refused' });
  expect(await checkGatewayHealth({ url, fetchImpl: answer(503) })).toEqual({
    kind: 'unreachable',
    detail: 'CloudFront answered 503 (the origin)'
  });
  // A wait of 10 minutes on "CloudFront answered 403" did not say who refused (PR #638 canary).
  const cloudFrontPage = new Response(
    '<HTML><BODY><H1>403 ERROR</H1><H2>The request could not be satisfied.</H2><HR noshade size="1px">Bad request. We can\'t connect to the server for this app or website at this time.<BR clear="all"><HR noshade size="1px"><PRE>Generated by cloudfront (CloudFront)</PRE></BODY></HTML>',
    { status: 403, headers: { 'x-cache': 'Error from cloudfront' } }
  );
  expect(await checkGatewayHealth({ url, fetchImpl: (async () => cloudFrontPage) as unknown as typeof fetch })).toEqual(
    {
      kind: 'unreachable',
      detail:
        "CloudFront answered 403 (CloudFront itself: The request could not be satisfied. Bad request. We can't connect to the server for this app or website at this time.)"
    }
  );
  const offlinePage = new Response('Forbidden', { status: 403, headers: { 'x-amzn-requestid': 'r-1' } });
  expect(await checkGatewayHealth({ url, fetchImpl: (async () => offlinePage) as unknown as typeof fetch })).toEqual({
    kind: 'unreachable',
    detail: 'CloudFront answered 403 (the offline page: Forbidden)'
  });
});

describe('status', () => {
  const endpoint: RelayTunnelEndpoint = {
    name: 'shop',
    stackName: 'stacktape-tunnel-shop',
    url: 'https://d1.cloudfront.net',
    distributionId: 'E1',
    networkName: network.stackName,
    contractVersion: 1
  };
  const key = 'test-key';

  test('asks with a status ticket for the tunnel host and reads the session', async () => {
    let ticket: string | null = null;
    const status = await readRelayTunnelStatus({
      endpoint,
      key,
      now: Date.now,
      fetchImpl: (async (_url: string, init: RequestInit) => {
        ticket = new Headers(init.headers).get('x-stacktape-tunnel-ticket');
        return new Response(JSON.stringify({ version: 1, session: { label: 'Alice', since: 5, session: 's' } }));
      }) as unknown as typeof fetch
    });
    expect(status).toEqual({ known: true, session: { label: 'Alice', since: 5, session: 's' } });
    expect(verifyGatewayTicket({ key, ticket: ticket!, now: Date.now() })).toMatchObject({
      purpose: 'status',
      host: 'd1.cloudfront.net',
      name: 'shop'
    });
  });

  test('a box CloudFront cannot reach serves nobody; a failed request is unknown', async () => {
    const offline = await readRelayTunnelStatus({
      endpoint,
      key,
      now: Date.now,
      fetchImpl: (async () => new Response('offline', { status: 503 })) as unknown as typeof fetch
    });
    expect(offline).toEqual({ known: true, session: null });
    const failed = await readRelayTunnelStatus({
      endpoint,
      key,
      now: Date.now,
      fetchImpl: (async () => {
        throw new Error('socket hang up');
      }) as unknown as typeof fetch
    });
    expect(failed).toEqual({ known: false, reason: 'socket hang up' });
  });
});

describe('transport of a name', () => {
  const relayStack = (name: string, networkName: string): SharedStackDetails => ({
    StackName: `stacktape-tunnel-${name}`,
    StackStatus: 'CREATE_COMPLETE',
    Outputs: Object.entries({
      ResourceKind: 'tunnel',
      OwnershipKey: name,
      ContractVersion: '1',
      Transport: 'relay',
      NetworkName: networkName,
      DistributionId: 'E1',
      TunnelUrl: 'https://d1.cloudfront.net'
    }).map(([OutputKey, OutputValue]) => ({ OutputKey, OutputValue }))
  });

  test('the serverless path never changes a relay tunnel', async () => {
    const calls: string[] = [];
    const aws = {
      get: async () => relayStack('shop', network.stackName),
      create: async () => void calls.push('create'),
      update: async () => void calls.push('update')
    } as unknown as TunnelStacksAws;
    await expect(ensureTunnelEndpoint({ aws, name: 'shop' })).rejects.toThrow(
      'The tunnel `shop` was created with `--websockets`'
    );
    expect(calls).toEqual([]);
  });

  test('the relay tunnels of a network are found by their stacks', () => {
    const found = listNetworkRelayTunnels(
      [relayStack('shop', network.stackName), relayStack('blog', 'stacktape-dev-network-other')],
      network.stackName
    );
    expect(found.map(({ name }) => name)).toEqual(['shop']);
  });
});

// The machine's clock can be stepped while a session runs (WSL corrects it every 30 s): each ticket is signed after AWS
// time was measured again, so a stale offset cannot hand the gateway an expired ticket.
test('a ticket is signed with AWS time measured right before it', async () => {
  let offsetMs = -120_000;
  const measured: number[] = [];
  const sign = createTicketSigner({
    key: 'k',
    now: () => Date.now() + offsetMs,
    measureClock: async () => {
      measured.push(Date.now());
      offsetMs = 0;
    }
  });
  const claims = {
    purpose: 'serve' as const,
    host: 'd1.cloudfront.net',
    name: 'n',
    session: 's',
    label: 'l',
    takeOver: false
  };
  const ticket = await sign(claims);
  expect(measured).toHaveLength(1);
  expect(verifyGatewayTicket({ key: 'k', ticket, now: Date.now() })).toMatchObject({ host: 'd1.cloudfront.net' });
  // A measurement that fails keeps the last offset instead of failing the connection.
  const failing = createTicketSigner({
    key: 'k',
    now: Date.now,
    measureClock: async () => Promise.reject(new Error('x'))
  });
  expect(verifyGatewayTicket({ key: 'k', ticket: await failing(claims), now: Date.now() })).toBeDefined();
});
