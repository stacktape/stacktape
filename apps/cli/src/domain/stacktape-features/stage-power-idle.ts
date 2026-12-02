import type { ConfigManager } from '@domain-services/config-manager';
import { resolveReferenceToApplicationLoadBalancer } from '@domain-services/config-manager/utils/application-load-balancers';
import { resolveReferenceToHttpApiGateway } from '@domain-services/config-manager/utils/http-api-gateways';
import {
  DEFAULT_IDLE_MINUTES,
  MAX_IDLE_MINUTES,
  MIN_IDLE_MINUTES,
  MIN_WHEN_IDLE_QUEUE_RETENTION_SECONDS,
  type PowerTarget,
  type VisitSwap,
  type WhenIdleSettings
} from '@helper-lambdas/stagePower/contract';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { CliError } from '@utils/errors';

/**
 * `sleep.whenIdle` in the stage's settings: how long the stage must go unused, the queues of its workers, and the
 * routes and load balancer rules a sleep swaps to the waker (`stage-waker.ts`). Where requests reach the stage, the
 * stage check finds in the stack itself.
 */

/** The Stacktape resource name of the waker. Its logical IDs come from it, as a user function's would. */
export const STAGE_WAKER_RESOURCE_NAME = 'stp_stageWaker';

const configError = (code: string, message: string, hints: string | string[]) =>
  new CliError({ category: 'CONFIG_VALIDATION', code, message, hints });

/**
 * One route or rule to swap, with what synthesis needs besides the logical IDs in the settings. `awsNameIsAddress`: the
 * load balancer's AWS address is one that callers use (`STAGE_WAKER_ENV.awsNameTargetGroups`).
 */
export type ResolvedVisitSwap = VisitSwap & {
  httpApiName?: string;
  loadBalancerName?: string;
  awsNameIsAddress?: boolean;
};

/** `stackConfig.sleep`, or `undefined` when the config leaves it out or turns it off with `false`. */
export const sleepConfigOf = (config: Pick<ConfigManager, 'stackConfig'>) => config.stackConfig.sleep || undefined;

/** `afterMinutes` of `sleep.whenIdle`, validated. `undefined` without `whenIdle`. */
const resolveIdleMinutes = (config: ConfigManager): number | undefined => {
  const raw = sleepConfigOf(config)?.whenIdle;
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

/**
 * Whether people or the stack's own functions reach a load balancer by its AWS address: an internal load balancer has
 * no other, and a load balancer with custom domains or certificates gives it as its `domain` parameter.
 */
const awsNameIsAddress = (loadBalancer: {
  interface?: string;
  customDomains?: unknown[];
  listeners?: { customCertificateArns?: unknown[] }[];
}) =>
  loadBalancer.interface === 'internal' ||
  Boolean(loadBalancer.customDomains?.length) ||
  Boolean(loadBalancer.listeners?.some(({ customCertificateArns }) => customCertificateArns?.length));

/**
 * The queues and swaps of the services a sleep stops. A service reached through a network load balancer cannot be
 * woken by a visit (a network load balancer has no function targets), so it is refused. So is a queue whose messages
 * could expire before a sleeping worker wakes for them.
 */
export const resolveVisitEntries = (
  config: ConfigManager,
  targets: PowerTarget[]
): { queues: WhenIdleSettings['queues']; swaps: ResolvedVisitSwap[] } => {
  const stopped = new Map(
    targets.flatMap((target) => (target.kind === 'service' ? [[target.logicalId, target.resourceName] as const] : []))
  );
  const swaps = new Map<string, ResolvedVisitSwap>();
  const sqsQueues = new Map(config.sqsQueues.map((queue) => [queue.name, queue]));
  const queues = new Map<string, WhenIdleSettings['queues'][number]>();

  for (const workload of config.allContainerWorkloads) {
    const resourceName = stopped.get(cfLogicalNames.ecsService(workload.name, false));
    if (!resourceName) continue;
    for (const name of (workload as { connectTo?: unknown[] }).connectTo ?? []) {
      const queue = typeof name === 'string' ? sqsQueues.get(name) : undefined;
      if (!queue) continue;
      const retention = queue.messageRetentionPeriodSeconds;
      if (retention !== undefined && retention < MIN_WHEN_IDLE_QUEUE_RETENTION_SECONDS) {
        throw configError(
          'CONFIG_SLEEP_WHEN_IDLE_QUEUE_RETENTION_TOO_SHORT',
          `\`sleep.whenIdle\` lets \`${resourceName}\` sleep, and it reads queue \`${queue.name}\`, which keeps a message for ${retention} seconds. A message can wait up to 5 minutes before Stacktape notices it and several more minutes while the stage wakes, so it could expire before \`${resourceName}\` reads it.`,
          [
            `List \`${resourceName}\` in \`sleep.keepAwake\`, so it keeps running and reads every message at once.`,
            `Or raise \`messageRetentionPeriodSeconds\` of \`${queue.name}\` to at least ${MIN_WHEN_IDLE_QUEUE_RETENTION_SECONDS} (1 hour).`
          ]
        );
      }
      queues.set(queue.name, { resourceName: queue.name, logicalId: cfLogicalNames.sqsQueue(queue.name) });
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
            loadBalancerName: loadBalancer.name,
            awsNameIsAddress: awsNameIsAddress(loadBalancer)
          });
        }
      }
    }
  }
  return { queues: [...queues.values()], swaps: [...swaps.values()] };
};

/**
 * Requests a minute that count as no traffic: the probes of the config's own uptime checks (each region probes on its
 * own; 3 regions and once a minute when not set). Any other request, a person's or a program's, counts as use.
 */
const backgroundRequestsPerMinute = (config: ConfigManager) =>
  config.uptimeChecks.reduce((total, check) => {
    const { regions, intervalSeconds } = check as { regions?: unknown[]; intervalSeconds?: number };
    return total + (regions?.length || 3) * Math.ceil(60 / (intervalSeconds || 60));
  }, 0);

/** The settings entry of `sleep.whenIdle`, or `undefined` without it. */
export const resolveWhenIdle = (config: ConfigManager, targets: PowerTarget[]): WhenIdleSettings | undefined => {
  const afterMinutes = resolveIdleMinutes(config);
  if (afterMinutes === undefined) return undefined;
  const { queues, swaps } = resolveVisitEntries(config, targets);
  return {
    afterMinutes,
    backgroundRequestsPerMinute: backgroundRequestsPerMinute(config),
    queues,
    // The settings hold logical IDs only; what synthesis needs besides stays out of the record.
    swaps: swaps.map(
      ({ httpApiName: _api, loadBalancerName: _loadBalancer, awsNameIsAddress: _awsName, ...swap }) => swap
    )
  };
};
