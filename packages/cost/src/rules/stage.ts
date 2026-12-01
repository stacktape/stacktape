import { DEFAULT_NAT_INSTANCE_SIZE } from '@stacktape/config/nat';
import {
  databaseInstanceLineId,
  lineCostUsd,
  loadBalancerLineId,
  monthlyTotalOf,
  natGatewayDataLineId,
  natGatewayIpLineId,
  natGatewayLineId,
  natInstanceLineId,
  round,
  seriesOf,
  valuesSince
} from '../cost-lines';
import type { ConfigValue, CostEffect, Finding } from '../findings';
import { HOURS_PER_MONTH, metricSubjects, products, type StageSnapshot } from '../snapshot';
import {
  daysBetween,
  fewOf,
  investigation,
  isNonProduction,
  observedDays,
  pricedChange,
  nonProductionNote,
  usd,
  type CostRule,
  type RuleContext
} from './rule';

const GIB = 1024 ** 3;

/** Every response an application load balancer counts: sent to a target, redirected, fixed, or its own 4xx and 5xx. */
const LOAD_BALANCER_RESPONSES = [
  'requests',
  'redirects',
  'fixedResponses',
  'loadBalancer4xx',
  'loadBalancer5xx'
] as const;

const priceOf = (snapshot: StageSnapshot, productName: string) => snapshot.prices[productName]?.unitPriceUsd;

// ---------------------------------------------------------------------------------------------------------------
// NAT gateways

export const natGatewayLowTraffic: CostRule = {
  id: 'nat-gateway-low-traffic',
  version: 3,
  kind: 'investigate',
  reads:
    'bytes through each NAT gateway per hour, their peak bytes per second and most active connections (AWS/NATGateway)',
  minimumDays: 7,
  minimumCoverage: 1,
  prices: '',
  investigates:
    'Stacktape-managed NAT gateways whose data and list price suggest a NAT instance would cost less. It never prices: AWS publishes no connection limit for an instance, so whether one carries the stage’s connections cannot be checked.',
  exclusions: [
    'Gateways declared by hand in the template: `stackConfig.nat` does not change them.',
    'Stages in the shared network: their NAT is not theirs, and moving a deployed stage needs a delete.',
    'Gateways younger than 7 days, or whose metrics could not be read completely.',
    'When the instance with its address would not list at least $1 a month lower.'
  ],
  run: (context) => {
    const { snapshot } = context;
    const managed = snapshot.natGateways.filter((gateway) => gateway.managedByStacktape);
    if (!managed.length) return [];
    const youngest = managed.reduce((latest, gateway) => (gateway.createdAt > latest ? gateway.createdAt : latest), '');
    const days = observedDays(snapshot, youngest);
    if (days < context.minimumDays) return [];
    const lineCost = (id: string) => {
      const line = context.priced.lines.find((candidate) => candidate.id === id);
      return line ? lineCostUsd(line) : null;
    };
    let gatewaysUsd = 0;
    let monthlyGb = 0;
    let peakBytesPerSecond: number | null = 0;
    let peakConnections: number | null = 0;
    // Series read completely out of the four each gateway has; the byte counters are needed to get here at all.
    let seriesRead = 0;
    for (const gateway of managed) {
      const costs = [
        lineCost(natGatewayLineId(gateway.natGatewayId)),
        lineCost(natGatewayIpLineId(gateway.natGatewayId)),
        lineCost(natGatewayDataLineId(gateway.natGatewayId))
      ];
      if (costs.some((cost) => cost === null)) return [];
      gatewaysUsd += costs.reduce<number>((sum, cost) => sum + (cost ?? 0), 0);
      const dataLine = context.priced.lines.find((line) => line.id === natGatewayDataLineId(gateway.natGatewayId));
      monthlyGb += dataLine?.quantityPerMonth ?? 0;
      const subject = metricSubjects.natGateway(gateway.natGatewayId);
      const peak = seriesOf(snapshot, subject, 'peakBytesPerSecond');
      const connections = seriesOf(snapshot, subject, 'activeConnectionsMax');
      seriesRead += 2 + (peak ? 1 : 0) + (connections ? 1 : 0);
      const peakValues = valuesSince(peak, gateway.createdAt).filter((value): value is number => value !== null);
      const connectionValues = valuesSince(connections, gateway.createdAt).filter(
        (value): value is number => value !== null
      );
      peakBytesPerSecond =
        peakBytesPerSecond === null || !peakValues.length ? null : Math.max(peakBytesPerSecond, ...peakValues);
      peakConnections =
        peakConnections === null || !connectionValues.length ? null : Math.max(peakConnections, ...connectionValues);
    }
    const instanceRate = priceOf(snapshot, products.ec2Instance(DEFAULT_NAT_INSTANCE_SIZE));
    const ipRate = priceOf(snapshot, products.publicIpv4());
    if (instanceRate === undefined || ipRate === undefined) return [];
    const instanceUsd = (instanceRate + ipRate) * HOURS_PER_MONTH;
    if (gatewaysUsd - instanceUsd < 1) return [];
    const zones = managed.length;
    const peakMbps = peakBytesPerSecond === null ? null : (peakBytesPerSecond * 8) / 1_000_000;
    return [
      investigation({
        rule: natGatewayLowTraffic,
        snapshot,
        title: `A ${DEFAULT_NAT_INSTANCE_SIZE} NAT instance may cost less than the NAT gateway${zones > 1 ? 's' : ''} of ${snapshot.stage}.`,
        evidence: {
          windowDays: round(days, 1),
          coverage: round(seriesRead / (managed.length * 4), 2),
          facts: {
            natGateways: zones,
            gatewaysMonthlyUsd: round(gatewaysUsd, 2),
            instanceWithAddressMonthlyUsd: round(instanceUsd, 2),
            monthlyGb: round(monthlyGb, 1),
            ...(peakMbps !== null ? { peakMbps: round(peakMbps, 1) } : {}),
            ...(peakConnections !== null ? { peakActiveConnections: Math.round(peakConnections) } : {})
          },
          summary: `${zones} NAT gateway${zones > 1 ? 's' : ''} list at ${usd(gatewaysUsd)} a month with about ${round(monthlyGb, 1)} GB of data${peakMbps !== null ? `, at most ${round(peakMbps, 1)} Mbit/s` : ''}${peakConnections !== null ? ` and ${Math.round(peakConnections)} connections at once` : ''}.${peakBytesPerSecond === null || peakConnections === null ? ' Its peak throughput or connections could not be read, so compare them yourself.' : ''} One ${DEFAULT_NAT_INSTANCE_SIZE} with its address lists at ${usd(instanceUsd)}, before its disk, the failover check and traffic between zones.`
        },
        risk: 'needs-approval',
        warnings: [
          `A ${DEFAULT_NAT_INSTANCE_SIZE} sustains 32 Mbit/s and bursts to 5 Gbit/s while it has credits; AWS publishes no limit on its connections. Compare both with the peaks above.`,
          `Outbound traffic would leave from a new IP address: update any allowlist that names the current address${zones > 1 ? 'es' : ''}.`,
          zones > 1
            ? `One NAT instance runs in one zone: during a zone outage, or while the instance is replaced, private resources have no outbound internet. \`nat: 'ha-ec2'\` keeps one per zone.`
            : 'While a NAT instance is replaced, private resources have no outbound internet.'
        ]
      })
    ];
  }
};

// ---------------------------------------------------------------------------------------------------------------
// Load balancers

export const loadBalancerNoRequests: CostRule = {
  id: 'load-balancer-no-requests',
  version: 3,
  kind: 'investigate',
  reads:
    'requests sent to targets, redirects, fixed responses and its own 4xx and 5xx responses per hour of each application load balancer (AWS/ApplicationELB)',
  minimumDays: 14,
  minimumCoverage: 1,
  prices: '',
  investigates:
    'An application load balancer counted no response of any kind in 14 days: no request to a target, redirect, fixed response, or 4xx or 5xx of its own (such as an authentication 401).',
  exclusions: [
    'Load balancers younger than the window, or whose metrics could not be read completely.',
    'Network load balancers, which do not count requests.'
  ],
  run: (context) => {
    const { snapshot } = context;
    const findings: Finding[] = [];
    for (const loadBalancer of snapshot.loadBalancers) {
      if (loadBalancer.kind !== 'application') continue;
      if (observedDays(snapshot, loadBalancer.createdAt) < Math.min(context.minimumDays, snapshot.windowDays)) continue;
      const subject = metricSubjects.loadBalancer(loadBalancer.metricDimension);
      const counts = LOAD_BALANCER_RESPONSES.map((metric) => monthlyTotalOf(seriesOf(snapshot, subject, metric)));
      if (counts.some((count) => count === null || count > 0)) continue;
      const line = context.priced.lines.find(
        (candidate) => candidate.id === loadBalancerLineId(loadBalancer.metricDimension)
      );
      const monthlyUsd = line ? lineCostUsd(line) : null;
      const owner = loadBalancer.resourceName ? ` of ${loadBalancer.resourceName}` : ` ${loadBalancer.metricDimension}`;
      findings.push(
        investigation({
          rule: loadBalancerNoRequests,
          snapshot,
          // One owner can have several load balancers: the ARN keeps their keys apart.
          ...(loadBalancer.resourceName ? { resourceName: loadBalancer.resourceName } : {}),
          targetId: loadBalancer.arn,
          ...(loadBalancer.resourceType ? { resourceType: loadBalancer.resourceType } : {}),
          physicalResourceId: loadBalancer.arn,
          title: `The load balancer${owner} had no requests in ${snapshot.windowDays} days.`,
          evidence: {
            windowDays: snapshot.windowDays,
            coverage: 1,
            facts: {
              requestsToTargets: 0,
              redirects: 0,
              fixedResponses: 0,
              loadBalancerResponses: 0,
              ...(monthlyUsd !== null ? { monthlyUsd: round(monthlyUsd, 2) } : {})
            },
            summary: `CloudWatch counted no response of any kind in ${snapshot.windowDays} days: no request sent to a target, no redirect, no fixed response, no error or authentication response from the load balancer itself.${monthlyUsd !== null ? ` The load balancer lists at ${usd(monthlyUsd)} a month by the hour.` : ''}`
          },
          risk: 'needs-approval',
          warnings: [
            'No traffic does not prove it can go: check that no DNS record, partner or scheduled job still points at it.'
          ]
        })
      );
    }
    return findings;
  }
};

// ---------------------------------------------------------------------------------------------------------------
// Previews

const STALE_PREVIEW_DAYS = 14;

export const previewStageStale: CostRule = {
  id: 'preview-stage-stale',
  version: 2,
  kind: 'investigate',
  reads: 'the stack’s last CloudFormation update, on a stage a trusted source marks as a pull-request preview',
  minimumDays: STALE_PREVIEW_DAYS,
  minimumCoverage: 0,
  prices: '',
  investigates: 'A preview had no infrastructure deploy for 14 days. Code-only deploys do not show in CloudFormation.',
  exclusions: ['Stages no trusted source marks as previews. A name like `pr-12` or `preview` is not enough.'],
  run: ({ snapshot }) => {
    if (!snapshot.preview) return [];
    const days = daysBetween(snapshot.lastInfrastructureChangeAt, snapshot.takenAt);
    if (days < STALE_PREVIEW_DAYS) return [];
    const since = snapshot.lastInfrastructureChangeAt.slice(0, 10);
    return [
      investigation({
        rule: previewStageStale,
        snapshot,
        title: `The preview stage ${snapshot.stage} had no infrastructure deploy since ${since}.`,
        evidence: {
          windowDays: Math.floor(days),
          coverage: 1,
          facts: { daysSinceInfrastructureDeploy: Math.floor(days) },
          summary: `CloudFormation shows no change for ${Math.floor(days)} days. Code-only deploys do not show there, so check the pull request before deleting.`
        },
        risk: 'needs-approval',
        warnings: ['Deleting the stage deletes its data.']
      })
    ];
  }
};

// ---------------------------------------------------------------------------------------------------------------
// Log retention

/** Retention a person could consider: two weeks outside production, three months in production. */
const SHORTER_RETENTION_DAYS = { 'non-production': 14, production: 90 } as const;

export const logRetentionLong: CostRule = {
  id: 'log-retention-long',
  version: 2,
  kind: 'investigate',
  reads: 'stored bytes and retention of each log group, and its incoming bytes per hour (AWS/Logs)',
  minimumDays: 0,
  minimumCoverage: 0,
  prices: '',
  investigates:
    'A log group keeps logs longer than 14 days outside production, or 90 in production, and stores at least $1 a month. It never prices: how old the stored bytes are is not known, so the share a shorter retention deletes is not either.',
  exclusions: [
    'Log groups the config cannot set (not tied to a function or service).',
    'Log groups that never expire, or in the infrequent access class.',
    'Log groups storing less than $1 a month.'
  ],
  run: (context) => {
    const { snapshot } = context;
    const findings: Finding[] = [];
    const shorter = SHORTER_RETENTION_DAYS[snapshot.stageType.type];
    const storageRate = priceOf(snapshot, products.logsStorage());
    if (storageRate === undefined) return [];
    for (const logGroup of snapshot.logGroups) {
      if (!logGroup.resourceName || !logGroup.retentionConfigPath || logGroup.retentionDays === null) continue;
      if (logGroup.logClass !== 'standard' || logGroup.retentionDays <= shorter) continue;
      const storedUsd = (logGroup.storedBytes / GIB) * storageRate;
      if (storedUsd < 1) continue;
      findings.push(
        investigation({
          rule: logRetentionLong,
          snapshot,
          resourceName: logGroup.resourceName,
          targetId: logGroup.logGroupName,
          physicalResourceId: logGroup.logGroupName,
          title: `The logs of ${logGroup.resourceName} are kept for ${logGroup.retentionDays} days.`,
          evidence: {
            windowDays: 0,
            coverage: 1,
            facts: {
              retentionDays: logGroup.retentionDays,
              storedGb: round(logGroup.storedBytes / GIB, 2),
              storedMonthlyUsd: round(storedUsd, 2)
            },
            summary: `The log group stores ${round(logGroup.storedBytes / GIB, 1)} GB, listed at ${usd(storedUsd)} a month. How old those bytes are is not known, so what a shorter retention would delete is not either.`
          },
          risk: 'needs-approval',
          warnings: [
            'A shorter retention deletes older logs for good. Check that no audit, incident review or compliance rule needs them.',
            'Logs are also billed when they arrive; retention does not change that.'
          ]
        })
      );
    }
    return findings;
  }
};

// ---------------------------------------------------------------------------------------------------------------
// Sleep

/** Quiet hours may carry this much above the background (the quietest hour) without counting as used. */
const QUIET_MARGIN = { requests: 2, share: 0.1 };
/** The used hours must carry at least this share of the requests, or use is spread over the day. */
const ACTIVE_TRAFFIC_SHARE = 0.8;
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
/** The stage check that runs sleep: one 1-second run at 128 MB every 5 minutes. An estimate, labelled as one. */
const STAGE_CHECK_RUNS_PER_MONTH = (HOURS_PER_MONTH * 60) / 5;
const STAGE_CHECK_GB_SECONDS_PER_MONTH = STAGE_CHECK_RUNS_PER_MONTH * 1 * 0.125;

/** The cost lines sleep stops: Fargate tasks with rolling updates, provisioned databases and NAT instances. */
const stoppableLineIds = (snapshot: StageSnapshot) => {
  const ids: string[] = [];
  for (const service of snapshot.containerServices) {
    if (service.capacity !== 'fargate' || service.deploymentController !== 'ecs') continue;
    ids.push(`${service.resourceName}:fargate-vcpu`, `${service.resourceName}:fargate-memory`);
    if (service.publicIp) ids.push(`${service.resourceName}:public-ip`);
  }
  for (const database of snapshot.databases) {
    if (database.kind === 'aurora-serverless-v2' || database.instances.some((instance) => instance.role === 'replica'))
      continue;
    if (!['postgres', 'mysql', 'mariadb', 'aurora-postgresql', 'aurora-mysql'].includes(database.engineType)) continue;
    for (const instance of database.instances) {
      if (instance.instanceClass !== 'db.serverless')
        ids.push(databaseInstanceLineId(database.resourceName, instance.identifier));
    }
  }
  snapshot.natInstances.forEach((_, index) => ids.push(natInstanceLineId(index)));
  return ids;
};

const hourLabel = (hour: number) => `${String(hour).padStart(2, '0')}:00`;

type EntryPointActivity =
  | { measured: true; counts: Array<{ at: Date; requests: number }> }
  | { measured: false; reason: string };

/**
 * Requests per hour at every entry point of the stage, from the hour the youngest one was created. Unmeasured when an
 * entry point's metrics were not read completely or its age is unknown, so no hour is mistaken for a quiet one.
 */
const entryPointActivity = (snapshot: StageSnapshot): EntryPointActivity => {
  const entryPoints = [
    ...snapshot.loadBalancers
      .filter((loadBalancer) => loadBalancer.kind === 'application')
      .map((loadBalancer) => ({
        name: loadBalancer.resourceName ?? loadBalancer.metricDimension,
        createdAt: loadBalancer.createdAt as string | null,
        series: LOAD_BALANCER_RESPONSES.map((metric) =>
          seriesOf(snapshot, metricSubjects.loadBalancer(loadBalancer.metricDimension), metric)
        )
      })),
    ...snapshot.httpApis.map((api) => ({
      name: api.resourceName,
      createdAt: api.createdAt,
      series: [seriesOf(snapshot, metricSubjects.httpApi(api.apiId), 'requests')]
    }))
  ];
  if (!entryPoints.length)
    return { measured: false, reason: 'it has no load balancer or HTTP API whose requests would show when it is used' };
  const unread = entryPoints.find((entryPoint) => entryPoint.series.some((series) => !series));
  if (unread) return { measured: false, reason: `the requests of ${unread.name} could not be read completely` };
  const unknownAge = entryPoints.find((entryPoint) => !entryPoint.createdAt);
  if (unknownAge) return { measured: false, reason: `when ${unknownAge.name} was created could not be read` };
  const youngest = entryPoints.reduce(
    (latest, entryPoint) => (entryPoint.createdAt! > latest ? entryPoint.createdAt! : latest),
    snapshot.stackCreatedAt
  );
  const allSeries = entryPoints.flatMap(
    (entryPoint) => entryPoint.series as NonNullable<(typeof entryPoint.series)[number]>[]
  );
  const start = Date.parse(allSeries[0]!.start);
  const first = Math.max(0, Math.ceil((Date.parse(youngest) - start) / 3_600_000));
  const counts: Array<{ at: Date; requests: number }> = [];
  for (let index = first; index < allSeries[0]!.values.length; index++) {
    counts.push({
      at: new Date(start + index * 3_600_000),
      requests: allSeries.reduce((sum, series) => sum + (series.values[index] ?? 0), 0)
    });
  }
  return { measured: true, counts };
};

/** Why priced sleep is not offered, or null when it can be. */
const unpricedSleepReason = (context: RuleContext, activity: EntryPointActivity): string | null => {
  if (context.snapshot.entryPointGaps.length)
    return `the scan may have missed an entry point: ${fewOf(context.snapshot.entryPointGaps, '; ')}`;
  if (context.snapshot.backgroundWork.length)
    return `${fewOf(context.snapshot.backgroundWork)} can work without a request, and request metrics cannot show when`;
  if (activity.measured === false) return activity.reason;
  if (activity.counts.length < context.minimumDays * 24) return 'its entry points have less than a week of requests';
  return null;
};

export const nonProductionAlwaysOn: CostRule = {
  id: 'non-production-always-on',
  version: 3,
  kind: 'change',
  reads:
    'requests per hour at the stage’s load balancers and HTTP APIs, what else can work without a request, and what sleep can stop',
  minimumDays: 7,
  minimumCoverage: 1,
  prices:
    'Every entry point’s requests were read completely for at least 7 days since the youngest was created, nothing in the stage works without a request (workers, queue, stream or scheduled triggers, batch jobs, state machines), at least 80% of requests fall in the proposed awake hours, and the installed Stacktape accepts `sleep`. Quiet hours carry at most the quietest hour’s requests plus 10% (at least 2).',
  investigates:
    'A positively non-production stage runs capacity sleep could stop around the clock, but one of the conditions for a figure is not met.',
  exclusions: [
    'Stages that are not positively non-production, whose stage type could not be read, or that already use `sleep`.',
    'Stages used around the clock: fewer than 80% of requests fall in the busy hours.',
    'Stages where what sleep can stop costs less than $1 a month.'
  ],
  run: (context) => {
    const { snapshot } = context;
    if (!isNonProduction(snapshot) || snapshot.sleepConfigured) return [];
    if (observedDays(snapshot, snapshot.stackCreatedAt) < context.minimumDays) return [];
    const stoppable = new Set(stoppableLineIds(snapshot));
    const stoppableLines = context.priced.lines.filter((line) => stoppable.has(line.id));
    const stoppableUsd = stoppableLines.reduce((sum, line) => sum + lineCostUsd(line), 0);
    if (stoppableUsd < 1) return [];
    const stillBilling = context.priced.lines.filter((line) => line.billsWithZeroTraffic && !stoppable.has(line.id));
    const stillBillingUsd = stillBilling.reduce((sum, line) => sum + lineCostUsd(line), 0);
    const stillBillingLabels = stillBilling.map((line) => line.label);
    const stillBillingList =
      stillBillingLabels.length > 4
        ? `${stillBillingLabels.slice(0, 4).join(', ')} and ${stillBillingLabels.length - 4} more`
        : stillBillingLabels.join(', ') || 'nothing priced';
    const stillBillingWarning = `While asleep, the stage still bills ${usd(stillBillingUsd)} a month for what this scan prices: ${stillBillingList}. Sleeping never makes a stage free.`;

    const activity = entryPointActivity(snapshot);
    const notPricedBecause = unpricedSleepReason(context, activity);
    const investigate = (reason: string) => [
      investigation({
        rule: nonProductionAlwaysOn,
        snapshot,
        title: `The non-production stage ${snapshot.stage} runs all day.`,
        evidence: {
          windowDays: snapshot.windowDays,
          coverage: activity.measured && !snapshot.entryPointGaps.length ? 1 : 0,
          facts: { stoppableMonthlyUsd: round(stoppableUsd, 2) },
          summary: `Capacity that sleep could stop lists at ${usd(stoppableUsd)} a month. No saving is estimated: ${reason}. ${nonProductionNote(snapshot)}`
        },
        risk: 'non-production',
        warnings: [stillBillingWarning]
      })
    ];
    if (notPricedBecause || !activity.measured) return investigate(notPricedBecause ?? 'its activity is not measured');

    const { counts } = activity;
    const background = Math.min(...counts.map((count) => count.requests));
    const quietLimit = background + Math.max(QUIET_MARGIN.requests, Math.ceil(background * QUIET_MARGIN.share));
    const active = counts.filter((count) => count.requests > quietLimit);
    if (!active.length) return investigate('no hour stood out from the background, so when it is used cannot be told');
    const total = counts.reduce((sum, count) => sum + count.requests, 0);
    const activeTotal = active.reduce((sum, count) => sum + count.requests, 0);
    if (activeTotal < ACTIVE_TRAFFIC_SHARE * total) return [];

    const activeDays = [...new Set(active.map((count) => count.at.getUTCDay()))].toSorted((a, b) => a - b);
    const from = Math.max(0, Math.min(...active.map((count) => count.at.getUTCHours())) - 1);
    const to = Math.min(24, Math.max(...active.map((count) => count.at.getUTCHours())) + 2);
    if (to - from >= 22 && activeDays.length === 7) return [];
    const awakeShare = (activeDays.length * (to - from)) / (7 * 24);
    const lambdaRate = snapshot.prices[products.lambdaCompute('x86_64')];
    const requestRate = snapshot.prices[products.lambdaRequests()];
    if (!lambdaRate || !requestRate)
      return investigate('the price of the stage check that runs sleep is not in the price list');

    const effects: CostEffect[] = [
      ...stoppableLines.map((line): CostEffect => ({ kind: 'scale-quantity', lineId: line.id, factor: awakeShare })),
      {
        kind: 'add-line',
        line: {
          id: 'sleep:stage-check',
          label: 'stage check that runs sleep (estimate: a 1-second run every 5 minutes)',
          productName: products.lambdaCompute('x86_64'),
          unit: lambdaRate.unit,
          unitPriceUsd: lambdaRate.unitPriceUsd,
          quantityPerMonth: STAGE_CHECK_GB_SECONDS_PER_MONTH,
          billsWithZeroTraffic: true
        }
      },
      {
        kind: 'add-line',
        line: {
          id: 'sleep:stage-check-requests',
          label: 'runs of the stage check that runs sleep',
          productName: products.lambdaRequests(),
          unit: requestRate.unit,
          unitPriceUsd: requestRate.unitPriceUsd,
          quantityPerMonth: STAGE_CHECK_RUNS_PER_MONTH,
          billsWithZeroTraffic: true
        }
      }
    ];
    const awakeHours: { [property: string]: ConfigValue } = {
      timezone: 'UTC',
      ...(activeDays.length < 7 ? { days: activeDays.map((day) => WEEKDAYS[day]!) } : {}),
      from: hourLabel(from),
      to: to === 24 ? '24:00' : hourLabel(to)
    };
    // The edit itself, with its hours, must be one the installed config accepts; `sleep: { whenIdle }` alone is not.
    if (!context.supportsEdit({ path: ['sleep'], value: { awakeHours } }))
      return investigate('this Stacktape version cannot configure sleep with awake hours yet');
    const dayWords = activeDays.length === 7 ? 'every day' : activeDays.map((day) => WEEKDAYS[day]).join(', ');
    const days = round(counts.length / 24, 1);
    const finding = pricedChange({
      rule: nonProductionAlwaysOn,
      snapshot,
      context,
      title: `Let the non-production stage ${snapshot.stage} sleep outside ${hourLabel(from)}–${hourLabel(to % 24)} UTC (${dayWords}).`,
      evidence: {
        windowDays: days,
        coverage: 1,
        facts: {
          busyHours: active.length,
          quietLimitRequests: quietLimit,
          busyShareOfRequests: round(activeTotal / Math.max(total, 1), 2),
          awakeHoursPerWeek: activeDays.length * (to - from),
          stoppableMonthlyUsd: round(stoppableUsd, 2)
        },
        summary: `In ${days} days, ${Math.round((activeTotal / Math.max(total, 1)) * 100)}% of requests came ${dayWords} between ${hourLabel(from)} and ${hourLabel(to % 24)} UTC; other hours had at most ${quietLimit}. Sleep would stop ${usd(stoppableUsd)} a month of capacity outside those hours. ${nonProductionNote(snapshot)}`
      },
      risk: 'non-production',
      warnings: [
        'The hours are in UTC, read from when requests arrived. Set `timezone` and the hours to your team’s.',
        'While the stage sleeps, its URLs do not answer until someone wakes it or its awake hours start.',
        stillBillingWarning
      ],
      edits: [
        {
          path: ['sleep'],
          expect: [{ state: 'absent' }],
          set: { state: 'present', value: { awakeHours } },
          stageScoped: true
        }
      ],
      effects
    });
    return finding ? [finding] : [];
  }
};
