import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { SQSClient } from '@aws-sdk/client-sqs';
import { randomUUID } from 'node:crypto';
import { homedir, hostname } from 'node:os';
import { sep } from 'node:path';
import { applicationManager } from '@application-services/application-manager';
import { globalStateManager } from '@application-services/global-state-manager';
import { tuiManager, UserCancelledError } from '@application-services/tui-manager';
import {
  createTunnelStacksAws,
  deleteTunnelEndpoint,
  ensureTunnelEndpoint,
  listTunnelEndpoints,
  readTunnelEndpoint,
  resolveTunnelName,
  tunnelTransportMismatchError
} from '@domain-services/tunnel';
import { startTunnelClient } from '@domain-services/tunnel/client';
import { startRelayTunnelClient } from '@domain-services/tunnel/relay-client';
import {
  createRelayTransportAws,
  prepareRelayTunnel,
  readRelayTunnelStatus,
  type RelayTunnelEndpoint,
  type RelayTransportAws
} from '@domain-services/tunnel/relay-transport';
import { getDevNetworkGatewayKeyParameterName } from '@stacktape/naming/shared-stacks';
import { wakeDevBox } from '@domain-services/dev-network';
import type { TunnelRequestLog } from '@domain-services/tunnel/local-app';
import { createLeaseStore, trackAwsClock } from '@domain-services/tunnel/lease';
import { isLeaseLive, type TunnelLease } from '@domain-services/tunnel/protocol';
import { awsSdkManager } from '@utils/aws-sdk-manager';
import { omitRequestInputFromDebugLog } from 'src/aws/client-instrumentation';
import { CliError, confirmationRequiredError } from '@utils/errors';
import { formatTimeWithZone } from '@utils/formatting';
import { canAskForConfirmation, isAgentMode } from '../_utils/agent-mode';
import { loadUserCredentials } from '../_utils/initialization';

export const TUNNEL_PASSWORD_ENV = 'STACKTAPE_TUNNEL_PASSWORD';

const formatAge = (milliseconds: number) => {
  const minutes = Math.max(0, Math.round(milliseconds / 60_000));
  if (minutes < 1) return 'less than a minute';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
};

/** Who holds a tunnel and since when, for messages: `Jane (jane-laptop, ~/shop), since 10:12 (5 min)`. */
export const describeHolder = (holder: TunnelLease, now = Date.now()) =>
  `${holder.label}, since ${formatTimeWithZone(new Date(holder.since), new Date(now))} (${formatAge(now - holder.since)})`;

/** This session as other sessions see it: the user, the machine and the directory. */
export const getSessionLabel = () => {
  const user = globalStateManager.userData;
  const home = homedir();
  const directory = globalStateManager.workingDir;
  const shownDirectory = directory.startsWith(`${home}${sep}`) ? `~${directory.slice(home.length)}` : directory;
  return `${user?.name || user?.email || process.env.USER || process.env.USERNAME || 'another developer'} (${hostname()}, ${shownDirectory})`;
};

export const createDataClients = () => {
  const dynamo = awsSdkManager.createClient(DynamoDBClient);
  const clock = trackAwsClock(dynamo);
  // Long polls wait up to 20 s for a request.
  const sqs = awsSdkManager.createClient(SQSClient, { requestTimeout: 30_000 });
  // Their requests carry the visitors' requests and the app's responses: `--debug` shows only operations and times.
  omitRequestInputFromDebugLog(dynamo);
  omitRequestInputFromDebugLog(sqs);
  return { dynamo, sqs, clock };
};

const tunnelInUseError = (name: string, holder: TunnelLease) =>
  new CliError({
    category: 'CLI',
    code: 'TUNNEL_IN_USE',
    message: `The tunnel \`${name}\` is served by another session: ${describeHolder(holder)}.`,
    hints: [
      'A tunnel passes requests to one machine at a time. Stop that session (Ctrl+C in its terminal),',
      `or run this command with \`--take-over\` to move the tunnel here; the other session then stops by itself.`,
      'To run a second tunnel at the same time, give it another name with `--name`.'
    ]
  });

/** One line per request: method, path, status and duration. */
export const formatRequestLine = ({ method, path, status, durationMs, error }: TunnelRequestLog) =>
  `${method.padEnd(6)} ${path} ${status || '---'} ${durationMs} ms${error ? ` (${error})` : ''}`;

type ConnectInput = {
  name: string;
  region: string;
  port: number;
  password: string | undefined;
  identity: { session: string; label: string };
  takeOver: boolean;
  info: (line: string) => void;
  onRequest: (log: TunnelRequestLog) => void;
  onWarning: (message: string) => void;
};

type ConnectedTunnel =
  | {
      client: {
        ended: Promise<{ reason: 'stopped' } | { reason: 'taken-over'; holder?: TunnelLease }>;
        stop: () => Promise<void>;
      };
      url: string;
      action: 'create' | 'upgrade' | 'reuse';
    }
  | { holder: TunnelLease };

/** The hint a `serverless` tunnel prints once, when a visitor's browser opens a WebSocket it cannot carry. */
export const getWebSocketHint = (name: string) =>
  `A visitor tried to open a WebSocket, which this tunnel cannot carry. For WebSockets, run \`stacktape tunnel --websockets --name ${name}-ws\`: it costs about $0.01 per hour while it runs, and it gets a new address.`;

/** The `serverless` transport: the tunnel's function URL, and SQS and DynamoDB between it and this machine. */
const connectServerlessTunnel = async ({
  stacks,
  name,
  region,
  port,
  password,
  identity,
  takeOver,
  info,
  onRequest,
  onWarning
}: ConnectInput & { stacks: ReturnType<typeof createTunnelStacksAws> }): Promise<ConnectedTunnel> => {
  const { endpoint, action } = await ensureTunnelEndpoint({
    aws: stacks,
    name,
    onCreate: () =>
      info(`Creating the public address of ${name} in ${region}. This takes about a minute and happens only once.`),
    onUpgrade: () => info(`Updating the tunnel ${name} to this Stacktape version. Its address stays the same.`),
    onProgress: ({ elapsedMs, done, total }) => {
      if (Math.round(elapsedMs / 1000) % 9 < 3)
        info(`  ${done} of ${total} resources ready (${Math.round(elapsedMs / 1000)} s)`);
    }
  });
  const { dynamo, sqs, clock } = createDataClients();
  let hinted = false;
  const started = await startTunnelClient({
    sqs,
    dynamo,
    endpoint,
    port,
    password,
    identity,
    takeOver,
    now: clock.now,
    onRequest,
    onWarning,
    onWebSocketRefused: () => {
      if (hinted) return;
      hinted = true;
      tuiManager.info(getWebSocketHint(name));
    }
  });
  if ('holder' in started) return { holder: started.holder };
  return { client: started.client, url: endpoint.url, action };
};

const formatSeconds = (milliseconds: number) => `${Math.round(milliseconds / 1000)} s`;

/** The `relay` transport (`--websockets`): the tunnel's CloudFront distribution and the gateway on the dev box. */
const connectRelayTunnel = async ({
  name,
  region,
  port,
  password,
  identity,
  takeOver,
  info,
  onRequest,
  onWarning
}: ConnectInput): Promise<ConnectedTunnel> => {
  const aws = createRelayTransportAws();
  let lastWaitReport = 0;
  const prepared = await prepareRelayTunnel({
    aws,
    name,
    onNetworkCreate: () =>
      info(
        `Creating the dev network of ${region}: a VPC with a small EC2 instance, the dev box, which carries --websockets tunnels and \`stacktape dev\` sessions. This takes about 5 minutes and happens once per account and region. The box costs about $0.01 per hour while a tunnel runs and stops itself 30 minutes after the last one; stopped, it costs about $0.75 per month for its disk.`
      ),
    onGatewayCreate: () =>
      info(
        `Connecting CloudFront to the dev box (a CloudFront VPC origin). This takes about 8 minutes and happens once per account and region.`
      ),
    onGatewayUpgrade: () => info('Updating the tunnel gateway of the dev network to this Stacktape version.'),
    onTunnelCreate: () =>
      info(
        `Creating the public address of ${name} (a CloudFront distribution). This takes about 4 minutes and happens only once.`
      ),
    onBoxStart: () => info('Starting the dev box. This takes about 30 seconds.'),
    onBoxReboot: () =>
      info("The dev box's SSM agent did not connect within 3 minutes. Restarting the box once (about a minute)."),
    onInstall: (reason) =>
      info(
        reason === 'missing'
          ? 'Installing the tunnel gateway on the dev box.'
          : `Updating the tunnel gateway on the dev box from version ${reason.version}. Other --websockets tunnels of the box reconnect within seconds.`
      ),
    onWaiting: ({ elapsedMs, detail }) => {
      if (elapsedMs - lastWaitReport < 20_000) return;
      lastWaitReport = elapsedMs;
      info(`  Waiting for the tunnel gateway to answer through CloudFront (${formatSeconds(elapsedMs)}: ${detail}).`);
    }
  });
  const started = await startRelayTunnelClient({
    url: prepared.endpoint.url,
    name,
    port,
    password,
    identity,
    takeOver,
    signTicket: prepared.signTicket,
    onRequest,
    onWarning,
    onReconnected: () => info('Connected to the tunnel gateway again.'),
    // Someone may stop the dev box while the tunnel runs; it is started again, as the first run would.
    onReconnectFailed: async () => {
      const box = await aws.network.describeBox(prepared.network.boxInstanceId);
      if (box?.state !== 'stopped' && box?.state !== 'stopping') return;
      info('The dev box stopped. Starting it again (about 30 seconds).');
      await wakeDevBox({
        aws: aws.network,
        instanceId: prepared.network.boxInstanceId,
        stackName: prepared.network.stackName
      });
    }
  });
  if ('holder' in started) return { holder: started.holder };
  return { client: started.client, url: prepared.endpoint.url, action: prepared.action };
};

/**
 * `stacktape tunnel`: gives a local port a public HTTPS address until the command stops. The endpoint stack is created
 * on the first run of a name and kept, so the address stays the same between runs.
 */
export const commandTunnel = async () => {
  const { args, region } = await loadUserCredentials();
  const agent = isAgentMode(args);
  const port = Number(args.port);
  const { name, derived } = resolveTunnelName({ name: args.name, directory: globalStateManager.workingDir });
  const passwordFromArgs = args.password !== undefined;
  const password = args.password ?? (process.env[TUNNEL_PASSWORD_ENV] || undefined);
  // The password was visible in the process list until now; the title is what `ps` shows from here on.
  if (passwordFromArgs) process.title = 'stacktape tunnel';
  if (password !== undefined && !password) {
    throw new CliError({
      category: 'CLI',
      code: 'TUNNEL_PASSWORD_EMPTY',
      message: 'The tunnel password is empty.',
      hints: 'Pass a non-empty `--password`, or leave it out to make the tunnel public.'
    });
  }
  const info = (line: string) => {
    if (!agent) tuiManager.info(line);
  };
  info(
    derived ? `Tunnel name: ${name} (from the directory name; choose another with --name).` : `Tunnel name: ${name}.`
  );
  const stacks = createTunnelStacksAws();
  const existing = await readTunnelEndpoint(stacks, name);
  if (existing?.transport === 'serverless' && args.websockets)
    throw tunnelTransportMismatchError({ name, existing: 'serverless', requested: 'relay' });
  const transport = args.websockets || existing?.transport === 'relay' ? 'relay' : 'serverless';
  if (transport === 'relay' && !args.websockets)
    info(`The tunnel ${name} was created with --websockets, so it carries WebSockets; this run keeps that.`);
  const identity = { session: randomUUID(), label: getSessionLabel() };
  const onRequest = (log: TunnelRequestLog) => {
    if (agent) tuiManager.info(JSON.stringify({ event: 'request', ...log }));
    else tuiManager.info(formatRequestLine(log));
  };
  const onWarning = (message: string) => tuiManager.warn(message);
  const connected =
    transport === 'relay'
      ? await connectRelayTunnel({
          name,
          region,
          port,
          password,
          identity,
          takeOver: Boolean(args.takeOver),
          info,
          onRequest,
          onWarning
        })
      : await connectServerlessTunnel({
          stacks,
          name,
          region,
          port,
          password,
          identity,
          takeOver: Boolean(args.takeOver),
          info,
          onRequest,
          onWarning
        });
  if ('holder' in connected) throw tunnelInUseError(name, connected.holder);
  const { client, url, action } = connected;
  let stopping: Promise<void> | undefined;
  const stop = () => (stopping ??= client.stop());
  // Released at once on Ctrl+C, so visitors get the offline page without waiting for the rest of the shutdown.
  const onSignal = () => void stop();
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  applicationManager.registerCleanUpHook(async () => {
    await stop();
  });

  if (agent) {
    tuiManager.info(
      JSON.stringify({ event: 'ready', url, name, region, port, transport, created: action === 'create' })
    );
  } else {
    tuiManager.printBox({
      title: `Tunnel ${name} is live`,
      lines: [
        tuiManager.makeBold(url),
        `→ localhost:${port}${password !== undefined ? ' (password required)' : ''}${transport === 'relay' ? ', WebSockets included' : ''}`,
        '',
        'The address stays the same until `stacktape tunnel delete`. Press Ctrl+C to stop.'
      ]
    });
  }
  const end = await client.ended;
  process.off('SIGINT', onSignal);
  process.off('SIGTERM', onSignal);
  if (end.reason === 'taken-over') {
    throw new CliError({
      category: 'CLI',
      code: 'TUNNEL_TAKEN_OVER',
      message: `Another session took the tunnel \`${name}\` over${end.holder ? `: ${end.holder.label}` : ''}. This session stopped.`,
      hints: `Run \`stacktape tunnel --name ${name} --take-over\` to take it back.`
    });
  }
  return { url, name };
};

/**
 * Reads who serves `--websockets` tunnels from their gateways, with each network's key read once. A tunnel whose box is
 * stopped is served by nobody.
 */
const createRelayStatusReader = (aws: RelayTransportAws = createRelayTransportAws()) => {
  const keys = new Map<string, Promise<string | undefined>>();
  return {
    read: async (endpoint: RelayTunnelEndpoint) => {
      const keyName = getDevNetworkGatewayKeyParameterName(endpoint.networkName);
      if (!keys.has(keyName)) keys.set(keyName, aws.readSecret(keyName));
      const key = await keys.get(keyName)!.catch(() => undefined);
      if (!key) return { known: false as const, reason: `the gateway key ${keyName} could not be read` };
      return readRelayTunnelStatus({ endpoint, key, now: aws.now });
    }
  };
};

/** `stacktape tunnel list`: the tunnels of the account and region, with their addresses and who serves them. */
export const commandTunnelList = async () => {
  const { args, region } = await loadUserCredentials();
  const stacks = createTunnelStacksAws();
  const endpoints = await listTunnelEndpoints(stacks);
  const { dynamo, clock } = createDataClients();
  const now = clock.now;
  const relay = endpoints.some(({ relayEndpoint }) => relayEndpoint) ? createRelayStatusReader() : undefined;
  const tunnels = await Promise.all(
    endpoints.map(async ({ stack, transport, endpoint, relayEndpoint }) => {
      let holder: { label: string; since: number } | undefined;
      if (endpoint) {
        const lease = await createLeaseStore({ dynamo, tableName: endpoint.tableName, now })
          .read()
          .catch(() => undefined);
        if (isLeaseLive(lease, now())) holder = lease;
      }
      if (relayEndpoint && relay) {
        const status = await relay.read(relayEndpoint);
        if (status.known && status.session) holder = status.session;
      }
      return {
        name: endpoint?.name ?? relayEndpoint?.name ?? stack.StackName,
        url: endpoint?.url ?? relayEndpoint?.url ?? null,
        transport,
        stackName: stack.StackName,
        stackStatus: stack.StackStatus,
        online: Boolean(holder),
        servedBy: holder?.label ?? null,
        since: holder ? new Date(holder.since).toISOString() : null
      };
    })
  );
  const result = { region, tunnels };
  if (isAgentMode(args)) {
    tuiManager.info(JSON.stringify(result, null, 2));
    return result;
  }
  if (!tunnels.length) {
    tuiManager.info(`There are no tunnels in ${region}. Create one with \`stacktape tunnel --port <port>\`.`);
    return result;
  }
  tuiManager.printTable({
    header: ['Name', 'Address', 'Transport', 'Status'],
    rows: tunnels.map((tunnel) => [
      tunnel.name ?? '',
      tunnel.url ?? '(no address)',
      tunnel.transport === 'relay' ? 'relay (WebSockets)' : 'serverless',
      tunnel.online
        ? `online: ${tunnel.servedBy}, since ${formatTimeWithZone(new Date(tunnel.since!), new Date())}`
        : tunnel.stackStatus?.endsWith('_COMPLETE') && tunnel.url
          ? 'offline'
          : `stack ${tunnel.stackStatus}`
    ])
  });
  return result;
};

/**
 * `tunnel delete` refuses while a session serves the tunnel, and when it cannot tell: deleting a served tunnel takes
 * its address away from someone who is using it.
 */
export const assertNoTunnelSession = async ({
  name,
  readLease,
  now
}: {
  name: string;
  readLease: () => Promise<TunnelLease | undefined>;
  now: () => number;
}) => {
  let holder: TunnelLease | undefined;
  try {
    holder = await readLease();
  } catch (error) {
    throw new CliError({
      category: 'CLI',
      code: 'TUNNEL_SESSION_UNKNOWN',
      message: `Cannot tell whether a session serves the tunnel \`${name}\`: reading its lease failed (${(error as Error).message}).`,
      hints: 'Try again once AWS answers, or pass `--force` to delete the tunnel anyway.'
    });
  }
  if (isLeaseLive(holder, now())) {
    throw new CliError({
      category: 'CLI',
      code: 'TUNNEL_IN_USE',
      message: `The tunnel \`${name}\` is served by a running session: ${describeHolder(holder)}.`,
      hints: 'Stop that session first (Ctrl+C in its terminal), or pass `--force` to delete the tunnel anyway.'
    });
  }
};

/** `stacktape tunnel delete`: deletes a tunnel's stack, and with it the address. */
export const commandTunnelDelete = async () => {
  const { args, region } = await loadUserCredentials();
  const { name } = resolveTunnelName({ name: args.name, directory: globalStateManager.workingDir });
  const stacks = createTunnelStacksAws();
  const existing = await readTunnelEndpoint(stacks, name);
  if (!existing) {
    const result = { region, name, deleted: false };
    if (isAgentMode(args)) tuiManager.info(JSON.stringify(result, null, 2));
    else
      tuiManager.info(
        `There is no tunnel \`${name}\` in ${region}. \`stacktape tunnel list --region ${region}\` lists the tunnels there.`
      );
    return result;
  }
  if (existing.endpoint && !args.force) {
    const { dynamo, clock } = createDataClients();
    const leases = createLeaseStore({ dynamo, tableName: existing.endpoint.tableName, now: clock.now });
    await assertNoTunnelSession({ name, readLease: leases.read, now: clock.now });
  }
  const { relayEndpoint } = existing;
  if (relayEndpoint && !args.force) {
    const relay = createRelayStatusReader();
    await assertNoTunnelSession({
      name,
      readLease: async () => {
        const status = await relay.read(relayEndpoint);
        if ('reason' in status) throw new Error(status.reason);
        return status.session ? { ...status.session, expiresAt: Number.POSITIVE_INFINITY } : undefined;
      },
      now: Date.now
    });
  }
  const url = existing.endpoint?.url ?? relayEndpoint?.url;
  if (!args.autoConfirmOperation) {
    if (!canAskForConfirmation()) {
      throw confirmationRequiredError({
        message: `Deleting the tunnel ${name} needs confirmation.`,
        hints: 'Run it in a terminal, or add `--yes`. `--agent` does not confirm it.'
      });
    }
    const proceed = await tuiManager.promptConfirm({
      message: `Delete the tunnel ${name}${url ? ` and its address ${url}` : ''}? A new tunnel gets a new address.`
    });
    if (!proceed) {
      tuiManager.info('Operation canceled.');
      throw new UserCancelledError();
    }
  }
  if (!isAgentMode(args))
    tuiManager.info(
      `Deleting the tunnel ${name} in ${region}${existing.transport === 'relay' ? '. CloudFront disables its distribution before deleting it, which takes about 5 minutes' : ''}...`
    );
  await deleteTunnelEndpoint({ aws: stacks, name });
  const result = { region, name, transport: existing.transport, deleted: true };
  if (isAgentMode(args)) tuiManager.info(JSON.stringify(result, null, 2));
  else tuiManager.success(`Deleted the tunnel ${name}.`);
  return result;
};
