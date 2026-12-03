import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { tuiManager } from '@application-services/tui-manager';
import {
  getPublicAddressParamValues,
  isPublicEndpointResourceType,
  type DevPublicEndpoint
} from '@domain-services/tunnel/dev-endpoints';
import { startTunnelClient, type TunnelClient } from '@domain-services/tunnel/client';
import type { LocalTarget } from '@domain-services/tunnel/local-app';
import { LEASE_DURATION_MS } from '@domain-services/tunnel/protocol';
import { CliError } from '@utils/errors';
import { devTuiManager } from 'src/app/tui-manager/dev/manager';
import { createDataClients, describeHolder, getSessionLabel, TUNNEL_PASSWORD_ENV } from '../tunnel';
import { agentLog } from './agent-logger';
import { createCleanupHook } from './cleanup-utils';
import { endDevSession } from './dev-network-session';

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

/**
 * A start that finds its stage's agent running reports that agent; when it asks for public URLs or a password the
 * running session does not have, it fails instead: reporting the agent would leave a resource private, or its URL
 * open, without a word.
 */
export const assertRunningAgentServesPublicUrls = ({
  payload,
  requested
}: {
  payload: { port: number; workloads?: { name: string; publicUrl?: string }[]; publicUrlsPasswordProtected?: boolean };
  /** The resources of `--public`, and whether the start sets a password for them. */
  requested: { names: ReadonlySet<string>; password: boolean };
}) => {
  if (!requested.names.size) return;
  const publicNames = (payload.workloads ?? []).filter(({ publicUrl }) => publicUrl).map(({ name }) => name);
  const missing = requested.names.has('all')
    ? publicNames.length
      ? []
      : ['all']
    : [...requested.names].filter((name) => !publicNames.includes(name));
  const stop = `Stop it with \`stacktape dev stop --agent-port ${payload.port}\`, then start dev mode again with the options you need.`;
  if (missing.length) {
    throw new CliError({
      category: 'CLI',
      code: 'DEV_SESSION_PUBLIC_URLS_MISMATCH',
      message: `Dev mode for this stage already runs (agent port ${payload.port}), and ${
        missing[0] === 'all'
          ? 'it serves no public URL'
          : `it does not serve ${missing.map((name) => `\`${name}\``).join(', ')} at a public URL`
      }${publicNames.length ? `; its public resources are ${publicNames.join(', ')}` : ''}.`,
      hints: stop
    });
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

type PublicWorkload = {
  name: string;
  resourceType: string;
  endpoint: DevPublicEndpoint;
  /** Where the workload listens now; `undefined` while it starts, restarts or does not run. */
  target?: LocalTarget;
  client?: TunnelClient;
  /** The port last reported to the developer, so a restart on the same port is not reported again. */
  reportedPort?: number;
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
  createClients: () => Pick<ReturnType<typeof createDataClients>, 'sqs' | 'dynamo' | 'clock'>;
  sleep: (ms: number) => Promise<unknown>;
  label: () => string;
  /** Ends the session once another session took one of its public URLs over. */
  endSession: (args: { code: string; message: string; agentPort?: number }) => void;
};

const defaultDeps = (): PublicUrlDeps => ({
  startClient: startTunnelClient,
  createClients: createDataClients,
  sleep: delay,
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
  deps
}: {
  workload: PublicWorkload;
  identity: { session: string; label: string };
  password?: string;
  takeOver: boolean;
  clients: ReturnType<PublicUrlDeps['createClients']>;
  deps: PublicUrlDeps;
}): Promise<TunnelClient> => {
  const waitUntil = clients.clock.now() + OWN_STALE_LEASE_WAIT_MS;
  let waiting = false;
  for (;;) {
    const started = await deps.startClient({
      sqs: clients.sqs,
      dynamo: clients.dynamo,
      endpoint: workload.endpoint,
      port: () => workload.target,
      password,
      identity,
      takeOver,
      now: clients.clock.now,
      onWarning: (message) => report(workload.name, message, 'warn')
    });
    if ('client' in started) return started.client;
    const { holder } = started;
    const now = clients.clock.now();
    if (holder.label === identity.label && now < waitUntil) {
      if (!waiting) {
        waiting = true;
        report(
          workload.name,
          `The public URL of ${workload.name} is still held by an earlier dev session of yours on this machine, which probably ended without releasing it. Waiting up to ${Math.ceil(
            Math.max(holder.expiresAt - now, 0) / 1000
          )} s for that hold to expire.`
        );
      }
      await deps.sleep(Math.min(Math.max(holder.expiresAt - now + 500, 1_000), 10_000));
      continue;
    }
    throw new CliError({
      category: 'CLI',
      code: 'DEV_PUBLIC_URL_IN_USE',
      message: `The public URL of \`${workload.name}\` (${workload.endpoint.url}) is served by another dev session: ${describeHolder(holder, now)}.`,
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
    agentPort
  }: {
    workloads: { name: string; resourceType: string; endpoint: DevPublicEndpoint }[];
    password?: string;
    takeOver: boolean;
    /** The agent's port in `--agent` mode, where the reason of a self-ended session is recorded. */
    agentPort?: number;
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
  const clients = deps.createClients();
  const results = await Promise.allSettled(
    [...current.workloads.values()].map(async (workload) => {
      workload.client = await takePublicUrl({ workload, identity, password, takeOver, clients, deps });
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

/** The public URL of `name` in this session, when it is public. */
export const getPublicUrl = (name: string) => session?.workloads.get(name)?.endpoint.url;

/** The public URLs of this session, by workload. */
export const getPublicUrls = (): Record<string, string> =>
  Object.fromEntries([...(session?.workloads.values() ?? [])].map(({ name, endpoint }) => [name, endpoint.url]));

/** Whether visitors of this session's public URLs must give a password. Never the password itself. */
export const arePublicUrlsPasswordProtected = () => session?.password !== undefined;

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
    publicUrlProblem: target ? undefined : 'the app is not running; visitors get a page that says so'
  });
  if (!target || target.port === workload.reportedPort) return;
  const moved = workload.reportedPort !== undefined;
  workload.reportedPort = target.port;
  report(
    name,
    moved
      ? `The public URL now leads to port ${target.port}.`
      : `Public URL ${workload.endpoint.url} serves port ${target.port} on this machine.`
  );
};

/** Stops serving every public URL and releases the leases, so visitors get the offline page at once. */
export const stopPublicUrls = async () => {
  const current = session;
  if (!current || current.stopped) return;
  current.stopped = true;
  await Promise.allSettled([...current.workloads.values()].map((workload) => workload.client?.stop()));
};

export const registerPublicUrlCleanupHook = createCleanupHook('public-urls', stopPublicUrls);

/** For tests: forgets the session. */
export const resetPublicUrlSession = () => {
  session = undefined;
};
