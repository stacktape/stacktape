import { randomUUID } from 'node:crypto';
import { tuiManager } from '@application-services/tui-manager';
import {
  getPublicAddressParamValues,
  isPublicEndpointResourceType,
  type DevPublicEndpoint
} from '@domain-services/tunnel/dev-endpoints';
import { startTunnelClient, type TunnelClient } from '@domain-services/tunnel/client';
import { CliError } from '@utils/errors';
import { devTuiManager } from 'src/app/tui-manager/dev/manager';
import { createDataClients, describeHolder, getSessionLabel, TUNNEL_PASSWORD_ENV } from '../tunnel';
import { agentLog } from './agent-logger';
import { createCleanupHook } from './cleanup-utils';

/**
 * Public URLs of `stacktape dev --public`: each public web service or frontend gets the address of its endpoint in the
 * dev stack, and this session passes the endpoint's requests to the port the workload listens on, on loopback. Only
 * those ports are ever reached: never the dev agent, a database or a port nobody made public.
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

type PublicWorkload = {
  name: string;
  resourceType: string;
  endpoint: DevPublicEndpoint;
  port?: number;
  client?: TunnelClient;
  /** A start of the client in progress. */
  starting?: Promise<void>;
  /** Why the address does not reach this session, when it does not. */
  problem?: string;
};

type PublicUrlSession = {
  workloads: Map<string, PublicWorkload>;
  password?: string;
  takeOver: boolean;
  identity: { session: string; label: string };
  clients?: ReturnType<typeof createDataClients>;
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

const setProblem = (workload: PublicWorkload, problem: string | undefined) => {
  workload.problem = problem;
  devTuiManager.setWorkloadPublicUrl(workload.name, { publicUrl: workload.endpoint.url, publicUrlProblem: problem });
};

/**
 * Starts the session's public URLs: the endpoints of the public workloads, read from the dev stack. Nothing is served
 * until a workload's port is known (`servePublicUrl`).
 */
export const startPublicUrlSession = ({
  workloads,
  password,
  takeOver
}: {
  workloads: { name: string; resourceType: string; endpoint: DevPublicEndpoint }[];
  password?: string;
  takeOver: boolean;
}) => {
  session = {
    workloads: new Map(workloads.map((workload) => [workload.name, { ...workload }])),
    password,
    takeOver,
    identity: { session: randomUUID(), label: getSessionLabel() },
    stopped: false
  };
};

/** The public URL of `name` in this session, when it is public. */
export const getPublicUrl = (name: string) => session?.workloads.get(name)?.endpoint.url;

/** The public URLs of this session, by workload. */
export const getPublicUrls = (): Record<string, string> =>
  Object.fromEntries([...(session?.workloads.values() ?? [])].map(({ name, endpoint }) => [name, endpoint.url]));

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
 * Serves the public URL of `name` from `port` on loopback, once the workload listens there. The first call takes the
 * endpoint's lease; a later call with another port moves the URL to it without a new lease.
 */
export const servePublicUrl = (name: string, port: number | undefined) => {
  const workload = session?.workloads.get(name);
  if (!session || !workload || !port || session.stopped) return;
  const previous = workload.port;
  workload.port = port;
  if (workload.client || workload.starting) {
    if (previous !== port) report(name, `The public URL now leads to port ${port}.`);
    return;
  }
  const current = session;
  workload.starting = (async () => {
    current.clients ??= createDataClients();
    const { sqs, dynamo, clock } = current.clients;
    try {
      const started = await startTunnelClient({
        sqs,
        dynamo,
        endpoint: workload.endpoint,
        port: () => workload.port!,
        password: current.password,
        identity: current.identity,
        takeOver: current.takeOver,
        now: clock.now,
        onWarning: (message) => report(name, message, 'warn')
      });
      if ('holder' in started) {
        setProblem(
          workload,
          `Another session serves this public URL: ${describeHolder(started.holder)}. Requests to ${workload.endpoint.url} reach that session. Start dev mode with \`--take-over\` to move it here.`
        );
        report(name, workload.problem!, 'warn');
        return;
      }
      const { client } = started;
      if (current.stopped) {
        await client.stop();
        return;
      }
      workload.client = client;
      setProblem(workload, undefined);
      report(name, `Public URL ${workload.endpoint.url} serves port ${workload.port} on this machine.`);
      void client.ended.then((end) => {
        if (end.reason !== 'taken-over' || current.stopped) return;
        workload.client = undefined;
        setProblem(
          workload,
          `Another session took this public URL over${end.holder ? `: ${end.holder.label}` : ''}. Requests to ${workload.endpoint.url} reach that session now.`
        );
        report(name, workload.problem!, 'warn');
      });
    } catch (error) {
      setProblem(workload, `The public URL does not reach this session: ${(error as Error).message}`);
      report(name, workload.problem!, 'warn');
    } finally {
      workload.starting = undefined;
    }
  })();
};

/** Stops serving every public URL and releases the leases, so visitors get the offline page at once. */
export const stopPublicUrls = async () => {
  const current = session;
  if (!current || current.stopped) return;
  current.stopped = true;
  await Promise.allSettled([...current.workloads.values()].map((workload) => workload.starting));
  await Promise.allSettled([...current.workloads.values()].map((workload) => workload.client?.stop()));
};

export const registerPublicUrlCleanupHook = createCleanupHook('public-urls', stopPublicUrls);

/** For tests: forgets the session. */
export const resetPublicUrlSession = () => {
  session = undefined;
};
