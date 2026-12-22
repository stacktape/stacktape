import {
  DeleteParameterCommand,
  GetParameterCommand,
  ParameterAlreadyExists,
  ParameterNotFound,
  ParameterType,
  PutParameterCommand,
  SSMClient
} from '@aws-sdk/client-ssm';
import { setTimeout as delay } from 'node:timers/promises';
import {
  createDevNetworkAws,
  type DevNetwork,
  type DevNetworkAws,
  ensureDevNetwork,
  REPLACE_DEV_NETWORK_HINTS,
  wakeDevBox,
  waitForDevBoxOnline
} from '@domain-services/dev-network';
import { SharedResourceStackManager, type SharedStackDetails } from '@domain-services/shared-resource-stack-manager';
import {
  getDevNetworkGatewayKeyParameterName,
  getDevNetworkGatewayParameterName,
  getDevNetworkGatewayStackName,
  getTunnelStackName
} from '@stacktape/naming/shared-stacks';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { CliError } from '@utils/errors';
import { omitRequestInputFromDebugLog } from 'src/aws/client-instrumentation';
import { getGatewayInstallScript } from './gateway-install';
import {
  createGatewayKey,
  GATEWAY_HEALTH_PATH,
  GATEWAY_STATUS_PATH,
  GATEWAY_TICKET_HEADER,
  type GatewayTicket,
  signGatewayTicket
} from './gateway-protocol';
import { TUNNEL_GATEWAY_VERSION } from './gateway-source';
import {
  buildGatewayStackTemplate,
  buildRelayTunnelStackTemplate,
  CLOUDFRONT_ORIGIN_SECURITY_GROUP_NAME,
  GATEWAY_STACK_CONTRACT_VERSION,
  GATEWAY_STACK_KIND,
  RELAY_TUNNEL_CONTRACT_VERSION
} from './gateway-template';
import { trackAwsClock } from './lease';
import { TUNNEL_KIND } from './template';

/**
 * The `relay` transport of `stacktape tunnel --websockets`: the tunnel's CloudFront distribution reaches the gateway on
 * the dev box of the account's dev network, and the CLI holds one WebSocket to that gateway (see `relay-client.ts`).
 * This module creates what that needs and brings the gateway up.
 */

export type RelayTunnelEndpoint = {
  name: string;
  stackName: string;
  url: string;
  distributionId: string;
  networkName: string;
  contractVersion: number;
};

/** How the gateway is asked over HTTPS: `fetch`, or a substitute in tests. */
type FetchGateway = (url: string, init: RequestInit) => Promise<Response>;

/** The AWS operations of the relay transport, narrow so the flow can be tested with fakes. */
export type RelayTransportAws = {
  network: DevNetworkAws;
  findSecurityGroupId: (input: { vpcId: string; groupName: string }) => Promise<string | undefined>;
  rebootBox: (instanceId: string) => Promise<void>;
  /** The decrypted value of a SecureString parameter, or `undefined` when it does not exist. */
  readSecret: (name: string) => Promise<string | undefined>;
  /** Creates a SecureString parameter; one that exists keeps its value. */
  createSecret: (name: string, value: string) => Promise<void>;
  deleteSecret: (name: string) => Promise<void>;
  /** AWS time, for ticket expiry. */
  now: () => number;
  fetch?: FetchGateway;
};

/**
 * The relay transport's AWS operations. The key is read and written with its own SSM client, whose `--debug` log lines
 * leave out the request input, so the key never appears in a log; its answers also give the AWS time for tickets.
 */
export const createRelayTransportAws = (): RelayTransportAws => {
  const ssm = awsSdkManager.createClient(SSMClient);
  omitRequestInputFromDebugLog(ssm);
  const clock = trackAwsClock(ssm);
  return {
    network: createDevNetworkAws(),
    findSecurityGroupId: (input) => awsSdkManager.ec2.findSecurityGroupId(input),
    rebootBox: (instanceId) => awsSdkManager.ec2.rebootInstance(instanceId),
    readSecret: async (name) => {
      try {
        const { Parameter } = await ssm.send(new GetParameterCommand({ Name: name, WithDecryption: true }));
        return Parameter?.Value || undefined;
      } catch (error) {
        if (error instanceof ParameterNotFound) return undefined;
        throw error;
      }
    },
    createSecret: async (name, value) => {
      try {
        await ssm.send(
          new PutParameterCommand({
            Name: name,
            Value: value,
            Type: ParameterType.SECURE_STRING,
            Overwrite: false,
            Description:
              'Signs the tickets of `stacktape tunnel --websockets`. Delete it to make the old tickets invalid.'
          })
        );
      } catch (error) {
        if (!(error instanceof ParameterAlreadyExists)) throw error;
      }
    },
    deleteSecret: async (name) => {
      try {
        await ssm.send(new DeleteParameterCommand({ Name: name }));
      } catch (error) {
        if (!(error instanceof ParameterNotFound)) throw error;
      }
    },
    now: clock.now
  };
};

export const output = (stack: SharedStackDetails | undefined, key: string) =>
  stack?.Outputs?.find(({ OutputKey }) => OutputKey === key)?.OutputValue;

/** Which transport a tunnel's stack carries. Stacks of CLIs before `--websockets` have no `Transport` output. */
export const readTunnelTransport = (stack: SharedStackDetails): 'serverless' | 'relay' =>
  output(stack, 'Transport') === 'relay' ? 'relay' : 'serverless';

export const toRelayEndpoint = (stack: SharedStackDetails): RelayTunnelEndpoint | undefined => {
  const name = output(stack, 'OwnershipKey');
  const url = output(stack, 'TunnelUrl');
  const distributionId = output(stack, 'DistributionId');
  const networkName = output(stack, 'NetworkName');
  if (output(stack, 'ResourceKind') !== TUNNEL_KIND || readTunnelTransport(stack) !== 'relay') return undefined;
  if (!name || !url || !distributionId || !networkName) return undefined;
  return {
    name,
    stackName: stack.StackName ?? getTunnelStackName(name),
    url,
    distributionId,
    networkName,
    contractVersion: Number(output(stack, 'ContractVersion'))
  };
};

/**
 * The gateway stack of the network, created on first use (about 8 minutes: CloudFront creates the VPC origin) and
 * updated when this CLI carries a newer gateway. CloudFront creates its security group in the VPC together with the VPC
 * origin, so a new stack is updated right after with the rule that admits it to the gateway's port: `admitted` settles
 * when that is done.
 */
export const ensureTunnelGateway = async ({
  aws,
  network,
  boxSecurityGroupId,
  onCreate,
  onUpgrade,
  pollIntervalMs = 5000
}: {
  aws: RelayTransportAws;
  network: DevNetwork;
  boxSecurityGroupId: string;
  onCreate?: () => void;
  onUpgrade?: () => void;
  pollIntervalMs?: number;
}) => {
  const stackName = getDevNetworkGatewayStackName(network.stackName);
  const existing = await aws.network.stacks.get(stackName);
  if (
    existing &&
    Number(output(existing, 'ContractVersion')) < GATEWAY_STACK_CONTRACT_VERSION &&
    !existing.StackStatus?.endsWith('_IN_PROGRESS')
  )
    onUpgrade?.();
  if (existing?.StackStatus === 'ROLLBACK_COMPLETE' || existing?.StackStatus === 'DELETE_FAILED') {
    throw new CliError({
      category: 'CLOUDFORMATION',
      code: 'TUNNEL_GATEWAY_BROKEN',
      message: `The tunnel gateway stack \`${stackName}\` is in a failed state (${existing.StackStatus}${existing.StackStatusReason ? `: ${existing.StackStatusReason}` : ''}).`,
      hints: [
        'Delete it in the CloudFormation console, or delete the dev network with `stacktape dev network delete`, then run the command again.'
      ]
    });
  }
  const manager = new SharedResourceStackManager({
    adapter: aws.network.stacks,
    pollIntervalMs,
    // CloudFront takes about 8 minutes to create or delete a VPC origin.
    maxWaitMs: 30 * 60_000
  });
  const ensure = (originSecurityGroupId: string) =>
    manager.ensure({
      kind: GATEWAY_STACK_KIND,
      contractVersion: GATEWAY_STACK_CONTRACT_VERSION,
      ownershipKey: network.stackName,
      stackName,
      parameters: {
        BoxInstanceId: network.boxInstanceId,
        BoxSecurityGroupId: boxSecurityGroupId,
        OriginSecurityGroupId: originSecurityGroupId
      },
      // An empty security group means "not looked up yet", never "remove the rule".
      mergeParameters: ({ desired, existing: current }) => ({
        ...desired,
        OriginSecurityGroupId: desired.OriginSecurityGroupId || current.OriginSecurityGroupId || ''
      }),
      template: buildGatewayStackTemplate({ networkName: network.stackName }),
      beforeCreate: async () => onCreate?.(),
      recreateAfterDeletion: true
    });
  await ensure('');
  const stack = await aws.network.stacks.get(stackName);
  const vpcOriginId = output(stack, 'VpcOriginId');
  const offlinePageDomain = output(stack, 'OfflinePageDomain');
  if (!vpcOriginId || !offlinePageDomain) {
    throw new CliError({
      category: 'CLOUDFORMATION',
      code: 'TUNNEL_GATEWAY_OUTPUTS_MISSING',
      message: `The tunnel gateway stack \`${stackName}\` has no VPC origin.`,
      hints: 'Delete it in the CloudFormation console, then run the command again.'
    });
  }
  const admit = async () => {
    const admitted = stack?.Parameters?.find(({ ParameterKey }) => ParameterKey === 'OriginSecurityGroupId');
    if (admitted?.ParameterValue) return;
    const originSecurityGroupId = await aws.findSecurityGroupId({
      vpcId: network.vpcId,
      groupName: CLOUDFRONT_ORIGIN_SECURITY_GROUP_NAME
    });
    if (!originSecurityGroupId) {
      throw new CliError({
        category: 'AWS',
        code: 'TUNNEL_GATEWAY_ORIGIN_GROUP_MISSING',
        message: `CloudFront created the VPC origin of the dev network ${network.stackName}, but its security group ${CLOUDFRONT_ORIGIN_SECURITY_GROUP_NAME} is not in the VPC ${network.vpcId}.`,
        hints: 'Run the command again in a minute. If it fails again, check the VPC origin in the CloudFront console.'
      });
    }
    await ensure(originSecurityGroupId);
  };
  // The rule takes about a minute; a new tunnel's distribution is created meanwhile. Whoever awaits `admitted` sees a
  // failure; until then it must not count as unhandled.
  const admitted = admit();
  admitted.catch(() => {});
  return { stackName, vpcOriginId, offlinePageDomain, admitted };
};

/** The network's gateway key, created by the first `--websockets` tunnel of the network. */
export const ensureGatewayKey = async ({ aws, networkName }: { aws: RelayTransportAws; networkName: string }) => {
  const name = getDevNetworkGatewayKeyParameterName(networkName);
  const existing = await aws.readSecret(name);
  if (existing) return existing;
  await aws.createSecret(name, createGatewayKey());
  // Two first tunnels may create it at once: the one that was first keeps its value.
  const key = await aws.readSecret(name);
  if (!key) throw new Error(`The gateway key ${name} could not be read after it was created.`);
  return key;
};

/** The tunnel's distribution, created on first use (about 4 minutes) and updated in place, keeping its address. */
export const ensureRelayTunnelStack = async ({
  aws,
  name,
  networkName,
  vpcOriginId,
  originDomain,
  offlinePageDomain,
  onCreate,
  pollIntervalMs = 5000
}: {
  aws: RelayTransportAws;
  name: string;
  networkName: string;
  vpcOriginId: string;
  originDomain: string;
  offlinePageDomain: string;
  onCreate?: () => void;
  pollIntervalMs?: number;
}) => {
  const stackName = getTunnelStackName(name);
  const manager = new SharedResourceStackManager({
    adapter: aws.network.stacks,
    pollIntervalMs,
    maxWaitMs: 20 * 60_000
  });
  const { action } = await manager.ensure({
    kind: TUNNEL_KIND,
    contractVersion: RELAY_TUNNEL_CONTRACT_VERSION,
    ownershipKey: name,
    stackName,
    parameters: { VpcOriginId: vpcOriginId, OriginDomain: originDomain, OfflinePageDomain: offlinePageDomain },
    template: buildRelayTunnelStackTemplate({ tunnelName: name, networkName }),
    beforeCreate: async () => onCreate?.(),
    recreateAfterDeletion: true
  });
  const stack = await aws.network.stacks.get(stackName);
  const endpoint = stack && toRelayEndpoint(stack);
  if (!endpoint) {
    throw new CliError({
      category: 'CLOUDFORMATION',
      code: 'TUNNEL_ENDPOINT_OUTPUTS_MISSING',
      message: `The stack of the tunnel \`${name}\` (\`${stackName}\`) has no address.`,
      hints: [`Delete it with \`stacktape tunnel delete --name ${name}\`, then run \`stacktape tunnel\` again.`]
    });
  }
  return { endpoint, action };
};

export type GatewayHealth =
  | { kind: 'up'; version: number }
  /** CloudFront reached the box, but nothing listens on the gateway's port. */
  | { kind: 'refused' }
  /** CloudFront could not reach the box (stopped, starting, or not admitted yet), or the address is new. */
  | { kind: 'unreachable'; detail: string };

/** Asks the gateway through the tunnel's distribution. */
/**
 * Who gave an answer that is not the gateway's health, and why: CloudFront's own error pages carry `x-cache: Error from
 * cloudfront` and a sentence that says what went wrong; the offline page is a function URL, which adds
 * `x-amzn-requestid`. The gateway itself answers its health path with 200 only.
 */
const describeNonGatewayAnswer = (response: Response, body: string) => {
  const fromCloudFront = /error from cloudfront/i.test(response.headers.get('x-cache') ?? '');
  const who = response.headers.get('x-amzn-requestid')
    ? 'the offline page'
    : fromCloudFront
      ? 'CloudFront itself'
      : 'the origin';
  const reason = body
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^\s*\d{3} ERROR\s*/i, '')
    .replace(/\s*Generated by cloudfront.*$/i, '')
    .trim()
    .slice(0, 200);
  return `CloudFront answered ${response.status} (${who}${reason ? `: ${reason}` : ''})`;
};

export const checkGatewayHealth = async ({
  url,
  fetchImpl = fetch,
  timeoutMs = 10_000
}: {
  url: string;
  fetchImpl?: FetchGateway;
  timeoutMs?: number;
}): Promise<GatewayHealth> => {
  try {
    const response = await fetchImpl(`${url}${GATEWAY_HEALTH_PATH}`, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'cache-control': 'no-cache' }
    });
    const body = await response.text();
    if (response.status === 200) {
      const version = Number((JSON.parse(body) as { version?: unknown }).version);
      if (Number.isFinite(version)) return { kind: 'up', version };
      return { kind: 'unreachable', detail: 'the gateway answered without a version' };
    }
    if (response.status === 502) return { kind: 'refused' };
    return { kind: 'unreachable', detail: describeNonGatewayAnswer(response, body) };
  } catch (error) {
    return { kind: 'unreachable', detail: (error as Error).message };
  }
};

/** Installs the gateway service on the running box, or updates it, and restarts it. */
export const installGateway = async ({ aws, network }: { aws: RelayTransportAws; network: DevNetwork }) => {
  await aws.network.runOnBox({
    instanceId: network.boxInstanceId,
    script: getGatewayInstallScript({
      sourceParameterName: getDevNetworkGatewayParameterName(network.stackName),
      keyParameterName: getDevNetworkGatewayKeyParameterName(network.stackName)
    }),
    comment: `Stacktape: install the tunnel gateway of the dev box of ${network.stackName}`
  });
};

/**
 * Starts the box when it is stopped and resolves once the gateway answers through the tunnel's distribution with this
 * CLI's gateway version or a newer one. The gateway is installed through SSM when the box does not run it yet (a box
 * whose first `--websockets` tunnel this is), or runs an older one; at most twice.
 */
export const waitForGateway = async ({
  aws,
  network,
  url,
  onBoxStart,
  onBoxReboot,
  onInstall,
  onWaiting,
  timeoutMs = 12 * 60_000,
  pollMs = 3000,
  installAfterMs = 45_000,
  ssmTimeoutMs = 3 * 60_000
}: {
  aws: RelayTransportAws;
  network: DevNetwork;
  url: string;
  onBoxStart?: () => void;
  onBoxReboot?: () => void;
  onInstall?: (reason: 'missing' | { version: number }) => void;
  /** Called every poll while the gateway does not answer, with what was seen last. */
  onWaiting?: (input: { elapsedMs: number; detail: string }) => void;
  timeoutMs?: number;
  pollMs?: number;
  /** How long the box's SSM agent may take to connect before the box is rebooted once. */
  ssmTimeoutMs?: number;
  /** How long a running box may leave the gateway unreachable before it is installed. */
  installAfterMs?: number;
}) => {
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  let installs = 0;
  let runningSince: number | undefined;
  let last = '';
  let rebooted = false;
  const waitForSsm = async () => {
    const wait = (waitMs: number) =>
      waitForDevBoxOnline({
        aws: aws.network,
        instanceId: network.boxInstanceId,
        stackName: network.stackName,
        timeoutMs: waitMs,
        pollMs
      });
    if (rebooted) return wait(ssmTimeoutMs);
    try {
      await wait(ssmTimeoutMs);
    } catch (error) {
      if (!(error instanceof CliError) || error.code !== 'DEV_BOX_SSM_TIMEOUT') throw error;
      // An SSM agent that started before the box had credentials can stay asleep for a long time, even after the
      // box's watcher restarted it once. At boot the credentials are there; with SSM offline no session uses the box.
      rebooted = true;
      onBoxReboot?.();
      await aws.rebootBox(network.boxInstanceId);
      try {
        await wait(ssmTimeoutMs);
      } catch (afterReboot) {
        if (!(afterReboot instanceof CliError) || afterReboot.code !== 'DEV_BOX_SSM_TIMEOUT') throw afterReboot;
        throw new CliError({
          category: 'AWS',
          code: 'DEV_BOX_SSM_TIMEOUT',
          message: `The dev box ${network.boxInstanceId} runs, but its SSM agent did not connect, also after a restart, so the tunnel gateway cannot be installed on it.`,
          hints: [
            'The box needs outbound internet for SSM; check the instance in the EC2 console.',
            ...REPLACE_DEV_NETWORK_HINTS
          ]
        });
      }
    }
  };
  const install = async (reason: 'missing' | { version: number }) => {
    installs++;
    onInstall?.(reason);
    await waitForSsm();
    await installGateway({ aws, network });
    runningSince = Date.now();
  };
  while (Date.now() < deadline) {
    const box = await aws.network.describeBox(network.boxInstanceId);
    if (box?.state !== 'running') {
      runningSince = undefined;
      await wakeDevBox({
        aws: aws.network,
        instanceId: network.boxInstanceId,
        stackName: network.stackName,
        onStart: onBoxStart,
        pollMs
      });
      continue;
    }
    runningSince ??= Date.now();
    const health = await checkGatewayHealth({ url, fetchImpl: aws.fetch });
    if (health.kind === 'up') {
      if (health.version >= TUNNEL_GATEWAY_VERSION || installs >= 2) return { version: health.version };
      await install({ version: health.version });
      continue;
    }
    last = health.kind === 'refused' ? 'nothing listens on the gateway port' : health.detail;
    const stalled = health.kind === 'refused' || Date.now() - runningSince > installAfterMs;
    if (stalled && installs < 2) {
      await install('missing');
      continue;
    }
    onWaiting?.({ elapsedMs: Date.now() - startedAt, detail: last });
    await delay(pollMs);
  }
  throw new CliError({
    category: 'AWS',
    code: 'TUNNEL_GATEWAY_TIMEOUT',
    message: `The tunnel gateway on the dev box of ${network.stackName} did not answer within ${Math.round(timeoutMs / 60_000)} minutes (${last || 'no answer'}).`,
    hints: [
      'A new address can take a few minutes to work everywhere. Run the command again.',
      `The gateway's log on the box: \`journalctl -u stacktape-gateway\` (connect with SSM Session Manager to ${network.boxInstanceId}).`
    ]
  });
};

/**
 * Signs tickets with the network's key and AWS time. `measureClock` measures AWS time again before each ticket: the
 * machine's clock can be stepped while a session runs, and a ticket signed with a stale offset can be expired already.
 */
export const createTicketSigner =
  ({ key, now, measureClock }: { key: string; now: () => number; measureClock?: () => Promise<unknown> }) =>
  async (claims: Omit<GatewayTicket, 'v' | 'exp'>) => {
    // Without an answer, the last measurement stays: a ticket the gateway refuses then says so.
    await measureClock?.().catch(() => {});
    return signGatewayTicket({ key, claims, now: now() });
  };

export type RelayTunnelStatus =
  | { known: true; session: { label: string; since: number; session: string } | null }
  | { known: false; reason: string };

/**
 * Who serves the tunnel, as its gateway knows. A gateway CloudFront cannot reach (a stopped box) serves nobody.
 */
export const readRelayTunnelStatus = async ({
  endpoint,
  key,
  now,
  fetchImpl = fetch
}: {
  endpoint: RelayTunnelEndpoint;
  key: string;
  now: () => number;
  fetchImpl?: FetchGateway;
}): Promise<RelayTunnelStatus> => {
  const ticket = signGatewayTicket({
    key,
    claims: {
      purpose: 'status',
      host: new URL(endpoint.url).host,
      name: endpoint.name,
      session: '',
      label: '',
      takeOver: false
    },
    now: now()
  });
  try {
    const response = await fetchImpl(`${endpoint.url}${GATEWAY_STATUS_PATH}`, {
      headers: { [GATEWAY_TICKET_HEADER]: ticket, 'cache-control': 'no-cache' },
      signal: AbortSignal.timeout(10_000)
    });
    const body = await response.text();
    if ([502, 503, 504].includes(response.status)) return { known: true, session: null };
    if (response.status !== 200) return { known: false, reason: `the gateway answered ${response.status}` };
    const { session } = JSON.parse(body) as { session: { label: string; since: number; session: string } | null };
    return { known: true, session: session ?? null };
  } catch (error) {
    return { known: false, reason: (error as Error).message };
  }
};

/** What a `--websockets` distribution points at: the dev network's VPC origin, the box, and the offline page. */
export type RelayOrigin = {
  networkName: string;
  vpcOriginId: string;
  /** The dev box's private DNS name. */
  originDomain: string;
  offlinePageDomain: string;
};

/**
 * What every `--websockets` address of a network needs before its distribution can be created: the dev network, the
 * network's gateway stack and key. `admitted` settles once CloudFront's VPC origin may reach the gateway's port; a new
 * distribution can be created meanwhile.
 */
export const prepareRelayGateway = async ({
  aws,
  onNetworkCreate,
  onGatewayCreate,
  onGatewayUpgrade
}: {
  aws: RelayTransportAws;
  onNetworkCreate?: () => void;
  onGatewayCreate?: () => void;
  onGatewayUpgrade?: () => void;
}) => {
  const {
    network,
    ready,
    action: networkAction
  } = await ensureDevNetwork({
    aws: aws.network,
    onCreate: () => onNetworkCreate?.()
  });
  await ready;
  const box = await aws.network.describeBox(network.boxInstanceId);
  const boxSecurityGroupId = box?.securityGroupIds?.[0];
  if (!box?.privateDnsName || !boxSecurityGroupId) {
    throw new CliError({
      category: 'AWS',
      code: 'DEV_BOX_UNKNOWN',
      message: `The dev box ${network.boxInstanceId} of ${network.stackName} has no private DNS name or security group.`,
      hints: 'Delete the dev network with `stacktape dev network delete`, then run the command again.'
    });
  }
  const gateway = await ensureTunnelGateway({
    aws,
    network,
    boxSecurityGroupId,
    onCreate: onGatewayCreate,
    onUpgrade: onGatewayUpgrade
  });
  const key = await ensureGatewayKey({ aws, networkName: network.stackName });
  const origin: RelayOrigin = {
    networkName: network.stackName,
    vpcOriginId: gateway.vpcOriginId,
    originDomain: box.privateDnsName,
    offlinePageDomain: gateway.offlinePageDomain
  };
  return {
    network,
    networkAction,
    origin,
    admitted: gateway.admitted,
    key,
    // Any answer of the SSM client measures AWS time (`trackAwsClock`); reading the key is one it is allowed.
    signTicket: createTicketSigner({
      key,
      now: aws.now,
      measureClock: () => aws.readSecret(getDevNetworkGatewayKeyParameterName(network.stackName))
    })
  };
};

/**
 * Everything a `--websockets` tunnel needs before its client connects: the dev network, the network's gateway stack and
 * key, the tunnel's distribution, and a running box whose gateway answers.
 */
export const prepareRelayTunnel = async ({
  aws,
  name,
  onNetworkCreate,
  onGatewayCreate,
  onGatewayUpgrade,
  onTunnelCreate,
  onBoxStart,
  onBoxReboot,
  onInstall,
  onWaiting
}: {
  aws: RelayTransportAws;
  name: string;
  onNetworkCreate?: () => void;
  onGatewayCreate?: () => void;
  onGatewayUpgrade?: () => void;
  onTunnelCreate?: () => void;
  onBoxStart?: () => void;
  onBoxReboot?: () => void;
  onInstall?: (reason: 'missing' | { version: number }) => void;
  onWaiting?: (input: { elapsedMs: number; detail: string }) => void;
}) => {
  const { network, networkAction, origin, admitted, key, signTicket } = await prepareRelayGateway({
    aws,
    onNetworkCreate,
    onGatewayCreate,
    onGatewayUpgrade
  });
  const [{ endpoint, action }] = await Promise.all([
    ensureRelayTunnelStack({
      aws,
      name,
      networkName: network.stackName,
      vpcOriginId: origin.vpcOriginId,
      originDomain: origin.originDomain,
      offlinePageDomain: origin.offlinePageDomain,
      onCreate: onTunnelCreate
    }),
    admitted
  ]);
  await waitForGateway({ aws, network, url: endpoint.url, onBoxStart, onBoxReboot, onInstall, onWaiting });
  return { network, networkAction, endpoint, action, key, signTicket };
};

/** The `--websockets` tunnels of the network `networkName`, by their stacks. */
export const listNetworkRelayTunnels = (stacks: SharedStackDetails[], networkName: string) =>
  stacks
    .map((stack) => toRelayEndpoint(stack))
    .filter((endpoint): endpoint is RelayTunnelEndpoint => endpoint?.networkName === networkName);

/**
 * Deletes the network's gateway stack (about 8 minutes: CloudFront deletes the VPC origin) and its key. Run before the
 * network's own deletion, which fails while the VPC origin is in the network.
 */
export const deleteTunnelGateway = async ({
  aws,
  networkName,
  pollIntervalMs = 5000,
  timeoutMs = 30 * 60_000,
  onWaiting
}: {
  aws: RelayTransportAws;
  networkName: string;
  pollIntervalMs?: number;
  timeoutMs?: number;
  onWaiting?: (elapsedMs: number) => void;
}) => {
  const stackName = getDevNetworkGatewayStackName(networkName);
  const before = await aws.network.stacks.get(stackName);
  let deleted = false;
  if (before && before.StackStatus !== 'DELETE_COMPLETE') {
    await aws.network.stacks.delete(stackName);
    const startedAt = Date.now();
    for (;;) {
      const stack = await aws.network.stacks.get(stackName);
      if (!stack || stack.StackStatus === 'DELETE_COMPLETE' || stack.StackId !== before.StackId) break;
      if (stack.StackStatus === 'DELETE_FAILED' || Date.now() - startedAt > timeoutMs) {
        throw new CliError({
          category: 'CLOUDFORMATION',
          code: 'TUNNEL_GATEWAY_DELETE_FAILED',
          message: `The tunnel gateway stack \`${stackName}\` ${stack.StackStatus === 'DELETE_FAILED' ? `could not be deleted: ${stack.StackStatusReason ?? 'no reason given'}` : 'is still being deleted'}.`,
          hints: 'Check the stack in the CloudFormation console, then run the command again.'
        });
      }
      onWaiting?.(Date.now() - startedAt);
      await delay(pollIntervalMs);
    }
    deleted = true;
  }
  await aws.deleteSecret(getDevNetworkGatewayKeyParameterName(networkName));
  return { deleted };
};
