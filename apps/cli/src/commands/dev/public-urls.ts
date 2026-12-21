import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { tuiManager, UserCancelledError } from '@application-services/tui-manager';
import { wakeDevBox } from '@domain-services/dev-network';
import {
  type DevPublicEndpoint,
  type DevPublicEndpointSpec,
  type DevPublicEndpointTransport,
  getDevRelayEndpointName,
  getPublicAddressParamValues,
  isPublicEndpointResourceType
} from '@domain-services/tunnel/dev-endpoints';
import { startTunnelClient } from '@domain-services/tunnel/client';
import type { GatewayTicket } from '@domain-services/tunnel/gateway-protocol';
import type { LocalTarget } from '@domain-services/tunnel/local-app';
import { LEASE_DURATION_MS, type TunnelLease } from '@domain-services/tunnel/protocol';
import { startRelayTunnelClient } from '@domain-services/tunnel/relay-client';
import {
  createRelayTransportAws,
  prepareRelayGateway,
  type RelayTransportAws,
  waitForGateway
} from '@domain-services/tunnel/relay-transport';
import { CliError, confirmationRequiredError } from '@utils/errors';
import { devTuiManager } from 'src/app/tui-manager/dev/manager';
import { canAskForConfirmation } from '../_utils/agent-mode';
import { createDataClients, describeHolder, getSessionLabel, TUNNEL_PASSWORD_ENV } from '../tunnel';
import { agentLog } from './agent-logger';
import { createCleanupHook } from './cleanup-utils';
import { endDevSession } from './dev-network-session';

/**
 * Public URLs of `stacktape dev --public`: each public web service or frontend gets the address of its endpoint in the
 * dev stack, and this session passes the endpoint's requests to the port the workload listens on, on loopback. Only
 * those ports are ever reached: never the dev agent, a database or a port nobody made public.
 *
 * An endpoint uses one of the transports of `stacktape tunnel`: `serverless` by default, or `relay` with
 * `--websockets`, which carries WebSockets through a CloudFront distribution and the gateway on the dev box.
 */

/** Why a type of resource that runs locally cannot be public. */
const NOT_PUBLIC_REASONS: Record<string, string> = {
  'private-service': 'it has no public address when deployed either: only resources in its VPC reach it',
  'worker-service': 'it receives no requests: it has no address when deployed either',
  'multi-container-workload':
    'its public address belongs to its load balancer or HTTP API, which the dev stack deploys and which deployed functions can already reach',
  function: 'it runs in AWS: its function URL or HTTP API is public already',
  'batch-job': 'it runs in AWS and receives no requests'
};

type PublicCandidate = { name: string; type: string };

/**
 * The resources `--public` names, checked against what runs in this session: `all` means every web service and frontend
 * that runs. A name that cannot be public, or does not run, fails the start with the reason.
 */
export const resolvePublicResourceNames = ({
  requested,
  running,
  configuredTypes
}: {
  /** The names given to `--public`, `all` included. */
  requested: ReadonlySet<string>;
  /** The workloads this session runs, with their resource types. */
  running: readonly PublicCandidate[];
  /** The type of every resource in the configuration. */
  configuredTypes: Readonly<Record<string, string | undefined>>;
}): Set<string> => {
  const eligible = running.filter(({ type }) => isPublicEndpointResourceType(type));
  if (requested.has('all')) {
    if (!eligible.length) {
      throw new CliError({
        category: 'CLI',
        code: 'CLI_DEV_PUBLIC_NOTHING_ELIGIBLE',
        message: '`--public all` found no web service or frontend in this session to make public.',
        hints: [
          'Web services, SSR frontends (Next.js, Astro, Nuxt, SvelteKit, SolidStart, TanStack Start, Remix) and hosting buckets with a `dev` command can have a public URL.',
          'Select one with `--resources`, or start without `--public`.'
        ]
      });
    }
    return new Set(eligible.map(({ name }) => name));
  }
  const names = new Set<string>();
  for (const name of requested) {
    const type = configuredTypes[name];
    if (!type) {
      throw new CliError({
        category: 'CLI',
        code: 'CLI_DEV_PUBLIC_RESOURCE_NOT_FOUND',
        message: `Resource \`${name}\` specified in \`--public\` does not exist.`,
        hints: eligible.length
          ? `Resources that can be public in this session: ${eligible.map((resource) => resource.name).join(', ')}.`
          : 'Only web services and frontends that run in this session can be public.'
      });
    }
    if (!isPublicEndpointResourceType(type)) {
      throw new CliError({
        category: 'CLI',
        code: 'CLI_DEV_PUBLIC_RESOURCE_NOT_ELIGIBLE',
        message: `\`${name}\` is a \`${type}\`, which cannot have a public URL in dev mode: ${
          NOT_PUBLIC_REASONS[type] ?? 'it does not run on your machine in dev mode'
        }.`,
        hints: [
          'Web services, SSR frontends and hosting buckets with a `dev` command can have a public URL.',
          ...(eligible.length
            ? [`Resources that can be public in this session: ${eligible.map((resource) => resource.name).join(', ')}.`]
            : [])
        ]
      });
    }
    if (!running.some((resource) => resource.name === name)) {
      throw new CliError({
        category: 'CLI',
        code: 'CLI_DEV_PUBLIC_RESOURCE_NOT_RUNNING',
        message: `\`${name}\` does not run in this session, so it cannot have a public URL here.`,
        hints:
          type === 'hosting-bucket'
            ? 'A hosting bucket runs in dev mode only with a `dev` command. Add `dev.command` to it, or leave it out of `--public`.'
            : `Add it to \`--resources\`, or leave it out of \`--public\`.`
      });
    }
    names.add(name);
  }
  return names;
};

/**
 * A start that finds its stage's agent running reports that agent; when it asks for public URLs or a password the
 * running session does not have, it fails instead: reporting the agent would leave a resource private, or its URL
 * open, without a word.
 */
export const assertRunningAgentServesPublicUrls = ({
  payload,
  requested
}: {
  payload: {
    port: number;
    workloads?: { name: string; publicUrl?: string; publicUrlWebSockets?: boolean }[];
    publicUrlsPasswordProtected?: boolean;
    /** The workloads of the running session that can have a public URL: what `--public all` selects there. */
    publicUrlCandidates?: string[];
  };
  /** The resources of `--public`, whether the start sets a password for them, and its `--websockets`. */
  requested: { names: ReadonlySet<string>; password: boolean; websockets?: boolean };
}) => {
  if (!requested.names.size) return;
  const publicNames = (payload.workloads ?? []).filter(({ publicUrl }) => publicUrl).map(({ name }) => name);
  // `all` selects every workload of the session that can be public; an agent that does not report them (an older CLI)
  // is held to at least one.
  const selected = requested.names.has('all') ? (payload.publicUrlCandidates ?? []) : [...requested.names];
  const missing =
    requested.names.has('all') && !payload.publicUrlCandidates
      ? publicNames.length
        ? []
        : ['all']
      : selected.filter((name) => !publicNames.includes(name));
  const stop = `Stop it with \`stacktape dev stop --agent-port ${payload.port}\`, then start dev mode again with the options you need.`;
  if (missing.length) {
    throw new CliError({
      category: 'CLI',
      code: 'DEV_SESSION_PUBLIC_URLS_MISMATCH',
      message: `Dev mode for this stage already runs (agent port ${payload.port}), and ${
        missing[0] === 'all' && !payload.publicUrlCandidates
          ? 'it serves no public URL'
          : `it does not serve ${missing.map((name) => `\`${name}\``).join(', ')} at a public URL`
      }${publicNames.length ? `; its public resources are ${publicNames.join(', ')}` : ''}.`,
      hints: stop
    });
  }
  if (requested.websockets !== undefined) {
    const named = (payload.workloads ?? []).filter(
      ({ name, publicUrl }) => publicUrl && (requested.names.has('all') || requested.names.has(name))
    );
    const other = named.filter(({ publicUrlWebSockets }) => Boolean(publicUrlWebSockets) !== requested.websockets);
    if (other.length) {
      throw new CliError({
        category: 'CLI',
        code: 'DEV_SESSION_PUBLIC_URLS_MISMATCH',
        message: `Dev mode for this stage already runs (agent port ${payload.port}), and the public URL of ${other
          .map(({ name }) => `\`${name}\``)
          .join(', ')} ${requested.websockets ? 'carries no WebSockets' : 'carries WebSockets'}.`,
        hints: stop
      });
    }
  }
  if (requested.password && !payload.publicUrlsPasswordProtected) {
    throw new CliError({
      category: 'CLI',
      code: 'DEV_SESSION_PUBLIC_URLS_MISMATCH',
      message: `Dev mode for this stage already runs (agent port ${payload.port}), and its public URLs have no password: anyone who has an address reaches them.`,
      hints: stop
    });
  }
};

/** The password of the public URLs: `--password`, or `STACKTAPE_TUNNEL_PASSWORD`. Only with `--public`. */
export const resolvePublicUrlPassword = ({
  argPassword,
  hasPublic,
  environment = process.env
}: {
  argPassword: string | undefined;
  hasPublic: boolean;
  environment?: NodeJS.ProcessEnv;
}): string | undefined => {
  if (argPassword !== undefined && !hasPublic) {
    throw new CliError({
      category: 'CLI',
      code: 'CLI_DEV_PASSWORD_WITHOUT_PUBLIC',
      message: '`--password` protects public URLs, and this session has none.',
      hints: 'Add `--public <resource>` to give a web service or frontend a public URL, or leave out `--password`.'
    });
  }
  if (!hasPublic) return undefined;
  const password = argPassword ?? (environment[TUNNEL_PASSWORD_ENV] || undefined);
  if (password !== undefined && !password) {
    throw new CliError({
      category: 'CLI',
      code: 'TUNNEL_PASSWORD_EMPTY',
      message: 'The password of the public URLs is empty.',
      hints: 'Pass a non-empty `--password`, or leave it out to make the URLs reachable without one.'
    });
  }
  return password;
};

/**
 * `--websockets` chooses the transport of the endpoints of `--public`; without `--public` it has nothing to choose for.
 */
export const assertWebSocketsWithPublic = ({ websockets, hasPublic }: { websockets?: boolean; hasPublic: boolean }) => {
  if (websockets === undefined || hasPublic) return;
  throw new CliError({
    category: 'CLI',
    code: 'CLI_DEV_WEBSOCKETS_WITHOUT_PUBLIC',
    message: '`--websockets` chooses the kind of the public URLs of `--public`, and this start makes nothing public.',
    hints: 'Add `--public <resource>`, for example `--public web --websockets`, or leave out `--websockets`.'
  });
};

export type PublicUrlTransportChange = {
  name: string;
  from: DevPublicEndpointTransport;
  to: DevPublicEndpointTransport;
  /** The address that the change replaces. */
  url: string;
};

/**
 * The transport of every public endpoint the dev stack has after this start. An endpoint keeps the transport it was
 * created with, and with it its address: only `--websockets` (or `--websockets false`) decides the transport of the
 * resources of `--public`, and an existing endpoint whose transport that changes is listed in `changes`, because it
 * gets a new address.
 */
export const resolvePublicEndpointTransports = ({
  publicNames,
  websockets,
  deployed
}: {
  /** The resources this session makes public. */
  publicNames: ReadonlySet<string>;
  /** `--websockets`: `true`, `false`, or `undefined` when it was not given. */
  websockets: boolean | undefined;
  /** The endpoints the deployed dev stack has. */
  deployed: ReadonlyMap<string, Pick<DevPublicEndpoint, 'transport' | 'url'>>;
}) => {
  const transports = new Map<string, DevPublicEndpointTransport>(
    [...deployed].map(([name, { transport }]) => [name, transport])
  );
  const changes: PublicUrlTransportChange[] = [];
  for (const name of publicNames) {
    const current = deployed.get(name);
    const wanted: DevPublicEndpointTransport =
      websockets === undefined ? (current?.transport ?? 'serverless') : websockets ? 'relay' : 'serverless';
    if (current && current.transport !== wanted)
      changes.push({ name, from: current.transport, to: wanted, url: current.url });
    transports.set(name, wanted);
  }
  return { transports, changes };
};

/**
 * The public endpoints the dev stack gets: each deployed one keeps its transport, and the ones this session serves get
 * the transports it decided (`served`). Built from a reading of the deployed stack taken right before its template is
 * built, so an endpoint another session added meanwhile stays. A relay endpoint leads to `relayOrigin` when this
 * session prepared the relay, else where it was deployed to lead.
 */
export const planDevPublicEndpoints = ({
  served,
  deployed,
  relayOrigin
}: {
  served: ReadonlyMap<string, DevPublicEndpointTransport>;
  deployed: ReadonlyMap<string, DevPublicEndpoint>;
  relayOrigin: Extract<DevPublicEndpointSpec, { transport: 'relay' }>['origin'] | undefined;
}) => {
  const transports = new Map<string, DevPublicEndpointTransport>(
    [...deployed].map(([name, { transport }]) => [name, transport])
  );
  for (const [name, transport] of served) transports.set(name, transport);
  const endpoints = new Map<string, DevPublicEndpointSpec>();
  for (const [name, transport] of transports) {
    const deployedEndpoint = deployed.get(name);
    const origin = relayOrigin ?? (deployedEndpoint?.transport === 'relay' ? deployedEndpoint.origin : undefined);
    endpoints.set(name, transport === 'relay' && origin ? { transport, origin } : { transport: 'serverless' });
  }
  return endpoints;
};

const describeTransportChange = ({ name, to, url }: PublicUrlTransportChange) =>
  to === 'relay'
    ? `The public URL of ${name}, ${url}, carries no WebSockets. With --websockets, a new address replaces it: webhooks, callbacks and links that use ${url} stop working. The new address costs about $0.01 per hour while dev mode serves it.`
    : `The public URL of ${name}, ${url}, carries WebSockets. With --websockets false, a new address without WebSockets replaces it: webhooks, callbacks and links that use ${url} stop working.`;

/**
 * Asks before a start changes the transport of an existing public URL, which replaces its address: in a terminal it
 * asks, elsewhere (`--agent`, CI) it needs `--yes`.
 */
export const confirmPublicUrlTransportChanges = async ({
  changes,
  autoConfirm,
  canAsk = canAskForConfirmation,
  prompt = (message) => tuiManager.promptConfirm({ message }),
  info = (message) => tuiManager.info(message)
}: {
  changes: readonly PublicUrlTransportChange[];
  /** `--yes`. */
  autoConfirm: boolean;
  canAsk?: () => boolean;
  prompt?: (message: string) => Promise<boolean>;
  info?: (message: string) => void;
}) => {
  if (!changes.length) return;
  const described = changes.map(describeTransportChange).join(' ');
  if (autoConfirm) {
    info(described);
    return;
  }
  if (!canAsk()) {
    const back = changes[0]!.to === 'relay' ? 'without --websockets' : 'without --websockets false';
    throw confirmationRequiredError({
      message: `${described} Replacing the address of a public URL needs confirmation.`,
      hints: [
        'Run the command in a terminal to confirm, or add `--yes`. `--agent` does not confirm it.',
        `To keep the current address, start ${back}.`
      ]
    });
  }
  if (!(await prompt(`${described} Replace the address?`))) {
    info('Operation canceled. The public URL keeps its address.');
    throw new UserCancelledError();
  }
};

/** How the session reaches the gateway on the dev box for its `relay` endpoints. */
export type PublicUrlRelay = {
  /** The dev stack's name, which names the endpoints for the gateway. */
  stackName: string;
  signTicket: (claims: Omit<GatewayTicket, 'v' | 'exp'>) => Promise<string>;
  /** Called after a failed reconnection: starts the dev box when someone stopped it. */
  onReconnectFailed: () => Promise<void>;
};

const formatSeconds = (milliseconds: number) => `${Math.round(milliseconds / 1000)} s`;

/**
 * What the `relay` endpoints of a start need before the dev stack deploys: the dev network, its CloudFront VPC origin
 * and the gateway key. The first ones in an account and region take about 17 minutes, which the developer is told
 * first; later starts take a second or two.
 */
export const preparePublicUrlRelay = async ({
  info,
  aws = createRelayTransportAws()
}: {
  info: (message: string) => void;
  aws?: RelayTransportAws;
}) => {
  const prepared = await prepareRelayGateway({
    aws,
    onNetworkCreate: () =>
      info(
        'Creating the dev network of this AWS account and region, which carries public URLs with WebSockets: a VPC with a small EC2 instance, the dev box. This takes about 5 minutes and happens once per account and region. The box costs about $0.01 per hour while dev mode serves such a URL and stops itself 30 minutes after; stopped, it costs about $0.75 per month for its disk.'
      ),
    onGatewayCreate: () =>
      info(
        'Connecting CloudFront to the dev box (a CloudFront VPC origin), which public URLs with WebSockets go through. This takes about 8 minutes and happens once per account and region.'
      ),
    onGatewayUpgrade: () => info('Updating the tunnel gateway of the dev network to this Stacktape version.')
  });
  return { ...prepared, aws };
};

/**
 * Waits after the dev stack's deployment until the gateway answers through each `relay` endpoint: starts the dev box
 * when it is stopped, and installs or updates the gateway on it.
 */
export const waitForPublicUrlRelay = async ({
  prepared,
  stackName,
  urls,
  info
}: {
  prepared: Awaited<ReturnType<typeof preparePublicUrlRelay>>;
  stackName: string;
  urls: readonly string[];
  info: (message: string) => void;
}): Promise<PublicUrlRelay> => {
  const { aws, network } = prepared;
  await prepared.admitted;
  let lastWaitReport = 0;
  // One after the other: the first one installs the gateway when the box needs it, the others find it answering.
  for (const url of urls) {
    await waitForGateway({
      aws,
      network,
      url,
      onBoxStart: () => info('Starting the dev box for the public URLs with WebSockets. This takes about 30 seconds.'),
      onBoxReboot: () =>
        info("The dev box's SSM agent did not connect within 3 minutes. Restarting the box once (about a minute)."),
      onInstall: (reason) =>
        info(
          reason === 'missing'
            ? 'Installing the tunnel gateway on the dev box.'
            : `Updating the tunnel gateway on the dev box from version ${reason.version}. Other WebSocket tunnels of the box reconnect within seconds.`
        ),
      onWaiting: ({ elapsedMs, detail }) => {
        if (elapsedMs - lastWaitReport < 20_000) return;
        lastWaitReport = elapsedMs;
        info(`Waiting for the tunnel gateway to answer through CloudFront (${formatSeconds(elapsedMs)}: ${detail}).`);
      }
    });
  }
  return {
    stackName,
    signTicket: prepared.signTicket,
    // Someone may stop the dev box while the session runs; it is started again, as the start did.
    onReconnectFailed: async () => {
      const box = await aws.network.describeBox(network.boxInstanceId);
      if (box?.state !== 'stopped' && box?.state !== 'stopping') return;
      info('The dev box stopped. Starting it again for the public URLs with WebSockets (about 30 seconds).');
      await wakeDevBox({ aws: aws.network, instanceId: network.boxInstanceId, stackName: network.stackName });
    }
  };
};

/** What both transports' clients give the session: how it ends, and how to stop it. */
type PublicUrlClient = {
  ended: Promise<{ reason: 'stopped' } | { reason: 'taken-over'; holder?: TunnelLease }>;
  stop: () => Promise<void>;
};

type PublicWorkload = {
  name: string;
  resourceType: string;
  endpoint: DevPublicEndpoint;
  /** Where the workload listens now; `undefined` while it starts, restarts or does not run. */
  target?: LocalTarget;
  client?: PublicUrlClient;
  /** The port last reported to the developer, so a restart on the same port is not reported again. */
  reportedPort?: number;
  /** Whether the developer was told how to get WebSockets, once a visitor's WebSocket was refused. */
  webSocketHinted?: boolean;
};

type PublicUrlSession = {
  workloads: Map<string, PublicWorkload>;
  password?: string;
  stopped: boolean;
};

let session: PublicUrlSession | undefined;

/** Tells the developer, in the dashboard or the log, what happened to a public URL. */
const report = (name: string, message: string, level: 'info' | 'warn' = 'info') => {
  // The running dashboard writes the agent log itself in agent mode.
  if (devTuiManager.running) {
    devTuiManager.log(name, message, level);
    return;
  }
  if (devTuiManager.agentMode) agentLog(name, message, level);
  if (level === 'warn') tuiManager.warn(`[${name}] ${message}`);
  else tuiManager.info(`[${name}] ${message}`);
};

/** The longest a start waits for a lease that an earlier session of this developer on this machine left behind. */
const OWN_STALE_LEASE_WAIT_MS = LEASE_DURATION_MS + 5_000;

type PublicUrlDeps = {
  startClient: typeof startTunnelClient;
  startRelayClient: typeof startRelayTunnelClient;
  createClients: () => Pick<ReturnType<typeof createDataClients>, 'sqs' | 'dynamo' | 'clock'>;
  sleep: (ms: number) => Promise<unknown>;
  /** The time of the waits for `relay` endpoints, whose holds the gateway times on the box. */
  now: () => number;
  label: () => string;
  /** Ends the session once another session took one of its public URLs over. */
  endSession: (args: { code: string; message: string; agentPort?: number }) => void;
};

const defaultDeps = (): PublicUrlDeps => ({
  startClient: startTunnelClient,
  startRelayClient: startRelayTunnelClient,
  createClients: createDataClients,
  sleep: delay,
  now: Date.now,
  label: getSessionLabel,
  endSession: endDevSession
});

/**
 * Takes the lease of one public URL. Another session's lease fails the start, unless it is an earlier session of this
 * developer on this machine that ended without releasing it (a crash): then the start waits until that lease expires.
 */
const takePublicUrl = async ({
  workload,
  identity,
  password,
  takeOver,
  clients,
  relay,
  deps,
  quiet = false
}: {
  workload: PublicWorkload;
  identity: { session: string; label: string };
  password?: string;
  takeOver: boolean;
  clients: () => ReturnType<PublicUrlDeps['createClients']>;
  relay?: PublicUrlRelay;
  deps: PublicUrlDeps;
  /** Reports nothing about the connection: the endpoint is about to be removed (`claimReplacedPublicUrls`). */
  quiet?: boolean;
}): Promise<PublicUrlClient> => {
  const warn = (message: string) => {
    if (!quiet) report(workload.name, message, 'warn');
  };
  const now = () => (workload.endpoint.transport === 'relay' ? deps.now() : clients().clock.now());
  const waitUntil = now() + OWN_STALE_LEASE_WAIT_MS;
  let waiting = false;
  const connect = async () => {
    const { endpoint } = workload;
    if (endpoint.transport === 'relay') {
      if (!relay)
        throw new Error(`The public URL of ${workload.name} carries WebSockets, but the session has no gateway.`);
      return deps.startRelayClient({
        url: endpoint.url,
        name: getDevRelayEndpointName(relay.stackName, workload.name),
        port: () => workload.target,
        password,
        identity,
        takeOver,
        signTicket: relay.signTicket,
        onWarning: warn,
        onReconnected: () => {
          if (!quiet) report(workload.name, 'The public URL is connected to the tunnel gateway again.');
        },
        onReconnectFailed: quiet ? async () => {} : relay.onReconnectFailed
      });
    }
    const { sqs, dynamo, clock } = clients();
    return deps.startClient({
      sqs,
      dynamo,
      endpoint,
      port: () => workload.target,
      password,
      identity,
      takeOver,
      now: clock.now,
      onWarning: warn,
      onWebSocketRefused: () => {
        if (workload.webSocketHinted) return;
        workload.webSocketHinted = true;
        report(
          workload.name,
          `A visitor tried to open a WebSocket, which this public URL cannot carry. For WebSockets, start dev mode with \`--public ${workload.name} --websockets\`: it costs about $0.01 per hour while dev mode runs, and ${workload.name} gets a new address.`
        );
      }
    });
  };
  for (;;) {
    const started = await connect();
    if ('client' in started) return started.client;
    const { holder } = started;
    const at = now();
    if (holder.label === identity.label && at < waitUntil) {
      // The gateway of a `relay` endpoint does not say when its hold ends: it closes a session silent for 45 s.
      const expiresAt = Number.isFinite(holder.expiresAt) ? holder.expiresAt : waitUntil;
      if (!waiting) {
        waiting = true;
        report(
          workload.name,
          `The public URL of ${workload.name} is still held by an earlier dev session of yours on this machine, which probably ended without releasing it. Waiting up to ${Math.ceil(
            Math.max(expiresAt - at, 0) / 1000
          )} s for that hold to expire.`
        );
      }
      await deps.sleep(Math.min(Math.max(expiresAt - at + 500, 1_000), 10_000));
      continue;
    }
    throw new CliError({
      category: 'CLI',
      code: 'DEV_PUBLIC_URL_IN_USE',
      message: `The public URL of \`${workload.name}\` (${workload.endpoint.url}) is served by another dev session: ${describeHolder(holder, at)}.`,
      hints: [
        'A public URL leads to one machine at a time. Stop that session, or start dev mode with `--take-over` to move the URL here; the other session then stops by itself.',
        `To run this session without the public URL, leave \`${workload.name}\` out of \`--public\`.`
      ]
    });
  }
};

/**
 * Starts the session's public URLs once the dev stack is deployed, before any workload runs: takes the lease of every
 * public workload's endpoint, so another session's hold fails the start instead of sending this session's callers to
 * another machine. Nothing is served until a workload's address is known (`servePublicUrl`); until then visitors get
 * a page that says the app is not running. A failed start releases every lease it took.
 */
export const startPublicUrlSession = async (
  {
    workloads,
    password,
    takeOver,
    agentPort,
    relay
  }: {
    workloads: { name: string; resourceType: string; endpoint: DevPublicEndpoint }[];
    password?: string;
    takeOver: boolean;
    /** The agent's port in `--agent` mode, where the reason of a self-ended session is recorded. */
    agentPort?: number;
    /** How `relay` endpoints reach the gateway; required when a workload's endpoint is one. */
    relay?: PublicUrlRelay;
  },
  overrides: Partial<PublicUrlDeps> = {}
) => {
  const deps = { ...defaultDeps(), ...overrides };
  const current: PublicUrlSession = {
    workloads: new Map(workloads.map((workload) => [workload.name, { ...workload }])),
    password,
    stopped: false
  };
  session = current;
  if (!workloads.length) return;
  const identity = { session: randomUUID(), label: deps.label() };
  let created: ReturnType<PublicUrlDeps['createClients']> | undefined;
  // Only `serverless` endpoints use SQS and DynamoDB.
  const clients = () => (created ??= deps.createClients());
  const results = await Promise.allSettled(
    [...current.workloads.values()].map(async (workload) => {
      workload.client = await takePublicUrl({ workload, identity, password, takeOver, clients, relay, deps });
    })
  );
  const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
  if (failure) {
    await stopPublicUrls();
    throw failure.reason;
  }
  for (const workload of current.workloads.values()) {
    void workload.client!.ended.then((end) => {
      if (end.reason !== 'taken-over' || current.stopped) return;
      workload.client = undefined;
      const by = end.holder?.label ?? 'Another session';
      deps.endSession({
        code: 'DEV_PUBLIC_URL_TAKEN_OVER',
        message:
          `${by} took over the public URL of ${workload.name} (${workload.endpoint.url}), so its requests now reach that machine. ` +
          'This session stopped: its workloads and deployed functions use that address, which no longer leads here. ' +
          'To move it back, run `stacktape dev` again with --take-over.',
        agentPort
      });
    });
  }
};

/**
 * Takes the leases of the public URLs whose address a changed transport replaces, under the rules of a start: another
 * session's lease refuses the change with `DEV_PUBLIC_URL_IN_USE`, and with `takeOver` that session stops as one whose
 * URL was taken over. The leases must stay until the deployment removed the old endpoints (the returned release):
 * a session whose lease was taken notices at its next renewal, and a released lease would let it renew. A `relay`
 * endpoint can be held only through the gateway on a running dev box; `relay` returns `undefined` when the box is
 * stopped, and nobody holds such an endpoint then.
 */
export const claimReplacedPublicUrls = async (
  {
    endpoints,
    takeOver,
    relay
  }: {
    endpoints: readonly DevPublicEndpoint[];
    takeOver: boolean;
    /** Connects to the gateway for the `relay` endpoints at `urls`. */
    relay: (urls: string[]) => Promise<PublicUrlRelay | undefined>;
  },
  overrides: Partial<PublicUrlDeps> = {}
): Promise<() => Promise<void>> => {
  if (!endpoints.length) return async () => {};
  const deps = { ...defaultDeps(), ...overrides };
  const identity = { session: randomUUID(), label: deps.label() };
  let created: ReturnType<PublicUrlDeps['createClients']> | undefined;
  const clients = () => (created ??= deps.createClients());
  const relayUrls = endpoints.flatMap((endpoint) => (endpoint.transport === 'relay' ? [endpoint.url] : []));
  const gateway = relayUrls.length ? await relay(relayUrls) : undefined;
  const taken: PublicUrlClient[] = [];
  const release = async () => {
    await Promise.allSettled(taken.splice(0).map((client) => client.stop()));
  };
  const results = await Promise.allSettled(
    endpoints
      .filter((endpoint) => endpoint.transport === 'serverless' || gateway)
      .map(async (endpoint) => {
        const workload = { name: endpoint.resourceName, resourceType: '', endpoint };
        taken.push(await takePublicUrl({ workload, identity, takeOver, clients, relay: gateway, deps, quiet: true }));
      })
  );
  const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
  if (failure) {
    await release();
    throw failure.reason;
  }
  return release;
};

/** The public URL of `name` in this session, when it is public. */
export const getPublicUrl = (name: string) => session?.workloads.get(name)?.endpoint.url;

/** The public URLs of this session, by workload. */
export const getPublicUrls = (): Record<string, string> =>
  Object.fromEntries([...(session?.workloads.values() ?? [])].map(({ name, endpoint }) => [name, endpoint.url]));

/** Whether the public URL of `name` in this session carries WebSockets. */
export const isPublicUrlWithWebSockets = (name: string) => session?.workloads.get(name)?.endpoint.transport === 'relay';

/** Whether visitors of this session's public URLs must give a password. Never the password itself. */
export const arePublicUrlsPasswordProtected = () => session?.password !== undefined;

/**
 * Whether `candidate` is the password of this session's public URLs, compared in constant time over digests of equal
 * length. Neither password is returned or logged.
 */
export const publicUrlPasswordMatches = (candidate: string) => {
  const password = session?.password;
  if (password === undefined) return false;
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(candidate), digest(password));
};

/**
 * The parameters other local workloads get for a public workload instead of its loopback address: its URL and, where
 * the type has one, its host.
 */
export const getPublicAddressParams = (name: string): Record<string, string> | undefined => {
  const workload = session?.workloads.get(name);
  return workload
    ? getPublicAddressParamValues({ resourceType: workload.resourceType, url: workload.endpoint.url })
    : undefined;
};

/**
 * Points the public URL of `name` at where the workload listens, once it serves there, or at nothing while it starts,
 * restarts or does not run (`undefined`): another program could take a port the workload left. It never takes a lease;
 * `startPublicUrlSession` did.
 */
export const servePublicUrl = (name: string, target: LocalTarget | undefined) => {
  const workload = session?.workloads.get(name);
  if (!session || !workload || session.stopped) return;
  workload.target = target;
  devTuiManager.setWorkloadPublicUrl(name, {
    publicUrl: workload.endpoint.url,
    publicUrlProblem: target ? undefined : 'the app is not running; visitors get a page that says so',
    publicUrlWebSockets: workload.endpoint.transport === 'relay'
  });
  if (!target || target.port === workload.reportedPort) return;
  const moved = workload.reportedPort !== undefined;
  workload.reportedPort = target.port;
  report(
    name,
    moved
      ? `The public URL now leads to port ${target.port}.`
      : `Public URL ${workload.endpoint.url} serves port ${target.port} on this machine${
          workload.endpoint.transport === 'relay' ? ', WebSockets included' : ''
        }.`
  );
};

/** Stops serving every public URL and releases the leases, so visitors get the offline page at once. */
export const stopPublicUrls = async () => {
  const current = session;
  if (!current || current.stopped) return;
  current.stopped = true;
  await Promise.allSettled([...current.workloads.values()].map(async (workload) => workload.client?.stop()));
};

export const registerPublicUrlCleanupHook = createCleanupHook('public-urls', stopPublicUrls);

/** For tests: forgets the session. */
export const resetPublicUrlSession = () => {
  session = undefined;
};
