import type { ConfigManager } from '@domain-services/config-manager';
import { resolveReferenceToApplicationLoadBalancer } from '@domain-services/config-manager/utils/application-load-balancers';
import { resolveReferenceToHttpApiGateway } from '@domain-services/config-manager/utils/http-api-gateways';
import {
  BACKGROUND_REQUESTS_PER_MINUTE,
  DEFAULT_IDLE_MINUTES,
  type IdleEntryPoint,
  MAX_IDLE_MINUTES,
  MIN_IDLE_MINUTES,
  type PowerTarget,
  type VisitSwap,
  type WhenIdleSettings
} from '@helper-lambdas/stagePower/contract';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { CliError } from '@utils/errors';

/**
 * `sleep.whenIdle` in the stage's settings: how long the stage must go unused, where its traffic arrives, the queues of
 * its workers, and the routes and load balancer rules a sleep swaps to the waker (`stage-waker.ts`).
 */

/** The Stacktape resource name of the waker. Its logical IDs come from it, as a user function's would. */
export const STAGE_WAKER_RESOURCE_NAME = 'stp_stageWaker';

const configError = (code: string, message: string, hints: string | string[]) =>
  new CliError({ category: 'CONFIG_VALIDATION', code, message, hints });

/** One route or rule to swap, with the names synthesis needs besides the logical IDs in the settings. */
export type ResolvedVisitSwap = VisitSwap & { httpApiName?: string; loadBalancerName?: string };

/** `afterMinutes` of `sleep.whenIdle`, validated. `undefined` without `whenIdle`. */
const resolveIdleMinutes = (config: ConfigManager): number | undefined => {
  const raw = config.stackConfig.sleep?.whenIdle;
  if (!raw) return undefined;
  const minutes = raw === true ? DEFAULT_IDLE_MINUTES : (raw.afterMinutes ?? DEFAULT_IDLE_MINUTES);
  if (!Number.isInteger(minutes) || minutes < MIN_IDLE_MINUTES || minutes > MAX_IDLE_MINUTES) {
    throw configError(
      'CONFIG_SLEEP_WHEN_IDLE_MINUTES_INVALID',
      `\`sleep.whenIdle.afterMinutes\` is \`${String(minutes)}\`. It must be a whole number of minutes from ${MIN_IDLE_MINUTES} to ${MAX_IDLE_MINUTES}.`,
      `Stacktape checks every 5 minutes and reads request counts that arrive a minute or two late, so a stage needs at least ${MIN_IDLE_MINUTES} minutes without traffic before it can count as unused. Leave \`afterMinutes\` out for ${DEFAULT_IDLE_MINUTES}.`
    );
  }
  return minutes;
};

const displayName = (nameChain: string[] | undefined, name: string) => (nameChain?.length ? nameChain.join('.') : name);

/**
 * The entry points, queues and swaps of the services a sleep stops. A service reached through a network load
 * balancer cannot be woken by a visit (a network load balancer has no function targets), so it is refused.
 */
export const resolveVisitEntries = (
  config: ConfigManager,
  targets: PowerTarget[]
): { entryPoints: IdleEntryPoint[]; queues: WhenIdleSettings['queues']; swaps: ResolvedVisitSwap[] } => {
  const stopped = new Map(
    targets.flatMap((target) => (target.kind === 'service' ? [[target.logicalId, target.resourceName] as const] : []))
  );
  const entryPoints = new Map<string, IdleEntryPoint>();
  const swaps = new Map<string, ResolvedVisitSwap>();
  const queueNames = new Set(config.sqsQueues.map(({ name }) => name));
  const queues = new Map<string, WhenIdleSettings['queues'][number]>();

  for (const workload of config.allContainerWorkloads) {
    const resourceName = stopped.get(cfLogicalNames.ecsService(workload.name, false));
    if (!resourceName) continue;
    for (const name of (workload as { connectTo?: unknown[] }).connectTo ?? []) {
      if (typeof name === 'string' && queueNames.has(name)) {
        queues.set(name, { resourceName: name, logicalId: cfLogicalNames.sqsQueue(name) });
      }
    }
    for (const container of workload.containers) {
      for (const event of container.events ?? []) {
        if (event.type === 'network-load-balancer') {
          throw configError(
            'CONFIG_SLEEP_WHEN_IDLE_NO_WAKE_PATH',
            `\`sleep.whenIdle\` cannot wake \`${resourceName}\` when someone opens it: it is reached through a network load balancer, which cannot send a request to the function that wakes the stage.`,
            [
              `List \`${resourceName}\` in \`sleep.keepAwake\`, so it keeps running.`,
              'Or use `sleep.awakeHours` without `whenIdle` for this stage.'
            ]
          );
        }
        if (event.type === 'http-api-gateway') {
          const { httpApiGatewayName, method, path, containerPort } = event.properties;
          const api = resolveReferenceToHttpApiGateway({
            activeConfig: config,
            stpResourceReference: httpApiGatewayName,
            referencedFrom: workload.name
          });
          const apiLogicalId = cfLogicalNames.httpApi(api.name);
          entryPoints.set(apiLogicalId, {
            kind: 'http-api',
            resourceName: displayName(api.nameChain, api.name),
            logicalId: apiLogicalId
          });
          const routeLogicalId = cfLogicalNames.httpApiRoute({ method, path, stpResourceName: api.name });
          swaps.set(routeLogicalId, {
            kind: 'http-api-route',
            resourceName,
            apiLogicalId,
            routeLogicalId,
            integrationLogicalId: cfLogicalNames.httpApiContainerWorkloadIntegration({
              stpResourceName: workload.name,
              stpHttpApiGatewayName: api.name,
              targetContainerPort: containerPort
            }),
            wakerIntegrationLogicalId: cfLogicalNames.httpApiLambdaIntegration({
              stpResourceName: STAGE_WAKER_RESOURCE_NAME,
              stpHttpApiGatewayName: api.name
            }),
            httpApiName: api.name
          });
        }
        if (event.type === 'application-load-balancer') {
          const reference = resolveReferenceToApplicationLoadBalancer(
            event.properties,
            workload.name,
            workload.type,
            true,
            config
          );
          const { loadBalancer, listenerPort, priority, containerPort } = reference;
          const loadBalancerLogicalId = cfLogicalNames.loadBalancer(loadBalancer.name);
          entryPoints.set(loadBalancerLogicalId, {
            kind: 'load-balancer',
            resourceName: displayName(loadBalancer.nameChain, loadBalancer.name),
            logicalId: loadBalancerLogicalId
          });
          const ruleLogicalId = cfLogicalNames.listenerRule(listenerPort, loadBalancer.name, priority);
          swaps.set(ruleLogicalId, {
            kind: 'listener-rule',
            resourceName,
            ruleLogicalId,
            targetGroupLogicalId: cfLogicalNames.targetGroup({
              stpResourceName: workload.name,
              loadBalancerName: loadBalancer.name,
              targetContainerPort: containerPort
            }),
            wakerTargetGroupLogicalId: cfLogicalNames.targetGroup({
              stpResourceName: STAGE_WAKER_RESOURCE_NAME,
              loadBalancerName: loadBalancer.name
            }),
            loadBalancerName: loadBalancer.name
          });
        }
      }
    }
  }
  return { entryPoints: [...entryPoints.values()], queues: [...queues.values()], swaps: [...swaps.values()] };
};

/**
 * Requests a minute that count as no traffic: what an outside monitor or a bot makes, plus the probes of the config's
 * own uptime checks (each region probes on its own; 3 regions and once a minute when not set).
 */
const backgroundRequestsPerMinute = (config: ConfigManager) =>
  BACKGROUND_REQUESTS_PER_MINUTE +
  config.uptimeChecks.reduce((total, check) => {
    const { regions, intervalSeconds } = check as { regions?: unknown[]; intervalSeconds?: number };
    return total + (regions?.length || 3) * Math.ceil(60 / (intervalSeconds || 60));
  }, 0);

/** The settings entry of `sleep.whenIdle`, or `undefined` without it. */
export const resolveWhenIdle = (config: ConfigManager, targets: PowerTarget[]): WhenIdleSettings | undefined => {
  const afterMinutes = resolveIdleMinutes(config);
  if (afterMinutes === undefined) return undefined;
  const { entryPoints, queues, swaps } = resolveVisitEntries(config, targets);
  return {
    afterMinutes,
    backgroundRequestsPerMinute: backgroundRequestsPerMinute(config),
    entryPoints,
    queues,
    // The settings hold logical IDs only; the names synthesis needs stay out of the record.
    swaps: swaps.map(({ httpApiName: _api, loadBalancerName: _loadBalancer, ...swap }) => swap)
  };
};
