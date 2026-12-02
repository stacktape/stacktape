import { natInstancesMonthlyUsage, ROOT_VOLUME_GB } from '@stacktape/config/instance-footprint';
import { DEFAULT_NAT_INSTANCE_SIZE } from '@stacktape/config/nat';
import {
  bastionInstanceLineId,
  coverageSince,
  databaseInstanceLineId,
  lineCostUsd,
  loadBalancerLineId,
  maxOf,
  monthlyTotalOf,
  natGatewayDataLineId,
  natGatewayIpLineId,
  natGatewayLineId,
  natInstanceLineId,
  round,
  serverlessMinimumLineId,
  seriesOf,
  valuesSince
} from '../cost-lines';
import { cannotStopReason, planSleep, unstoppableServiceReason } from '../sleep-plan';
import type { ConfigValue, ConfigValueState, CostEffect, Finding } from '../findings';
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

/** A `t4g.nano` sustains 32 Mbit/s and bursts to 5 Gbit/s while it has network credits. */
const NAT_INSTANCE_BASELINE_BYTES_PER_SECOND = 32_000_000 / 8;
const NAT_INSTANCE_BURST_BYTES_PER_SECOND = 5_000_000_000 / 8;
/** Every hour's average may use at most this share of the baseline, so credits build up between bursts. */
const NAT_BASELINE_SHARE = 0.5;
/** Half of the connection tracking table of a `t4g.nano` (131,072 entries). */
const NAT_INSTANCE_CONNECTIONS = 65_536;

type GatewayTraffic = {
  natGatewayId: string;
  peakBytesPerSecond: number | null;
  busiestHourBytesPerSecond: number | null;
  peakConnections: number | null;
};

/** The traffic a NAT instance would carry in place of one gateway: from its peaks and its busiest hour. */
const gatewayTraffic = (snapshot: StageSnapshot, gateway: StageSnapshot['natGateways'][number]): GatewayTraffic => {
  const subject = metricSubjects.natGateway(gateway.natGatewayId);
  const definedMax = (metric: 'peakBytesPerSecond' | 'activeConnectionsMax') => {
    const series = seriesOf(snapshot, subject, metric);
    // Peaks are utilization: an hour without a datapoint is unknown, so every hour must have one.
    if (!series || coverageSince(series, metric, gateway.createdAt) < 1) return null;
    return maxOf(series, gateway.createdAt);
  };
  const fromVpc = valuesSince(seriesOf(snapshot, subject, 'bytesFromVpc'), gateway.createdAt);
  const fromInternet = valuesSince(seriesOf(snapshot, subject, 'bytesFromInternet'), gateway.createdAt);
  const busiestHour =
    fromVpc.length && fromVpc.length === fromInternet.length
      ? Math.max(...fromVpc.map((value, index) => (value ?? 0) + (fromInternet[index] ?? 0))) / 3600
      : null;
  return {
    natGatewayId: gateway.natGatewayId,
    peakBytesPerSecond: definedMax('peakBytesPerSecond'),
    busiestHourBytesPerSecond: busiestHour,
    peakConnections: definedMax('activeConnectionsMax')
  };
};

/** Why the gateway's traffic may not fit a NAT instance, or null when every check passed. */
const natInstanceMisfit = (traffic: GatewayTraffic): string | null => {
  if (
    traffic.peakBytesPerSecond === null ||
    traffic.peakConnections === null ||
    traffic.busiestHourBytesPerSecond === null
  )
    return `the peak throughput or connections of ${traffic.natGatewayId} could not be read for every hour`;
  if (traffic.peakBytesPerSecond > NAT_INSTANCE_BURST_BYTES_PER_SECOND)
    return `${traffic.natGatewayId} peaked above the 5 Gbit/s a ${DEFAULT_NAT_INSTANCE_SIZE} bursts to`;
  if (traffic.busiestHourBytesPerSecond > NAT_BASELINE_SHARE * NAT_INSTANCE_BASELINE_BYTES_PER_SECOND)
    return `an hour of ${traffic.natGatewayId} averaged more than half the 32 Mbit/s a ${DEFAULT_NAT_INSTANCE_SIZE} sustains`;
  if (traffic.peakConnections > NAT_INSTANCE_CONNECTIONS)
    return `${traffic.natGatewayId} held more than ${NAT_INSTANCE_CONNECTIONS.toLocaleString('en-US')} connections at once`;
  return null;
};

const mbps = (bytesPerSecond: number) => round((bytesPerSecond * 8) / 1_000_000, 1);

export const natGatewayLowTraffic: CostRule = {
  id: 'nat-gateway-low-traffic',
  version: 4,
  kind: 'change',
  reads:
    'bytes through each NAT gateway per hour, their peak bytes per second and most active connections (AWS/NATGateway)',
  minimumDays: 7,
  minimumCoverage: 1,
  prices: `Every Stacktape-managed gateway's peaks were read for every hour since it was created, at least 7 days: its peak stayed under the 5 Gbit/s a ${DEFAULT_NAT_INSTANCE_SIZE} bursts to, no hour averaged more than half of the 32 Mbit/s it sustains, and it never held more than 65,536 connections (half of the instance's connection table). The figure adds each instance's address, its 8 GB gp3 disk and an estimate of the failover check.`,
  investigates:
    'Stacktape-managed NAT gateways whose data and list price suggest a NAT instance would cost less, but whose peaks could not be read or are above what an instance carries.',
  exclusions: [
    'Gateways declared by hand in the template: `stackConfig.nat` does not change them.',
    'Stages in the shared network: their NAT is not theirs, and moving a deployed stage needs a delete.',
    'Gateways younger than 7 days, or whose byte counts could not be read completely.',
    'When the instances would not list at least $1 a month lower.'
  ],
  run: (context) => {
    const { snapshot } = context;
    const managed = snapshot.natGateways.filter((gateway) => gateway.managedByStacktape);
    if (!managed.length) return [];
    const youngest = managed.reduce((latest, gateway) => (gateway.createdAt > latest ? gateway.createdAt : latest), '');
    const days = observedDays(snapshot, youngest);
    if (days < context.minimumDays) return [];
    const lineOf = (id: string) => context.priced.lines.find((candidate) => candidate.id === id);
    const gatewayLineIds = managed.flatMap((gateway) => [
      natGatewayLineId(gateway.natGatewayId),
      natGatewayIpLineId(gateway.natGatewayId),
      natGatewayDataLineId(gateway.natGatewayId)
    ]);
    const gatewayLines = gatewayLineIds.map(lineOf);
    if (gatewayLines.some((line) => !line)) return [];
    const gatewaysUsd = gatewayLines.reduce((sum, line) => sum + lineCostUsd(line!), 0);
    const monthlyGb = managed.reduce(
      (sum, gateway) => sum + (lineOf(natGatewayDataLineId(gateway.natGatewayId))?.quantityPerMonth ?? 0),
      0
    );

    const zones = managed.length;
    // The same usage the deploy estimate prices for `ha-ec2`.
    const usage = natInstancesMonthlyUsage({ type: 'ha-ec2', zones, hoursPerMonth: HOURS_PER_MONTH });
    const failoverCheck = usage.failoverCheck!;
    const instanceProduct = products.ec2Instance(DEFAULT_NAT_INSTANCE_SIZE);
    const instanceRate = snapshot.prices[instanceProduct];
    const ipRate = snapshot.prices[products.publicIpv4()];
    const volumeRate = snapshot.prices[products.ebsGp3Storage()];
    const lambdaRate = snapshot.prices[products.lambdaCompute('x86_64')];
    const requestRate = snapshot.prices[products.lambdaRequests()];
    if (!instanceRate || !ipRate) return [];
    const instanceUsd = instanceRate.unitPriceUsd * usage.instanceHours + ipRate.unitPriceUsd * usage.publicIpHours;
    if (gatewaysUsd - instanceUsd < 1) return [];

    const traffic = managed.map((gateway) => gatewayTraffic(snapshot, gateway));
    const peakBytes = traffic.every((item) => item.peakBytesPerSecond !== null)
      ? Math.max(...traffic.map((item) => item.peakBytesPerSecond!))
      : null;
    const peakConnections = traffic.every((item) => item.peakConnections !== null)
      ? Math.max(...traffic.map((item) => item.peakConnections!))
      : null;
    const busiestHour = traffic.every((item) => item.busiestHourBytesPerSecond !== null)
      ? Math.max(...traffic.map((item) => item.busiestHourBytesPerSecond!))
      : null;
    const facts = {
      natGateways: zones,
      gatewaysMonthlyUsd: round(gatewaysUsd, 2),
      monthlyGb: round(monthlyGb, 1),
      ...(peakBytes !== null ? { peakMbps: mbps(peakBytes) } : {}),
      ...(busiestHour !== null ? { busiestHourMbps: mbps(busiestHour) } : {}),
      ...(peakConnections !== null ? { peakActiveConnections: Math.round(peakConnections) } : {})
    };
    const seen = `${zones} NAT gateways list at ${usd(gatewaysUsd)} a month with about ${round(monthlyGb, 1)} GB of data${peakBytes !== null ? `, at most ${mbps(peakBytes)} Mbit/s` : ''}${busiestHour !== null ? ` (${mbps(busiestHour)} Mbit/s in the busiest hour)` : ''}${peakConnections !== null ? ` and ${Math.round(peakConnections)} connections at once` : ''}.`;
    const addressWarning = `Outbound traffic would leave from new IP addresses: update any allowlist that names the current ones.`;
    const failoverWarning = `With \`ha-ec2\`, a zone whose instance fails has no outbound internet for about a minute, until its traffic moves to another zone's instance.`;

    const misfit = traffic.map(natInstanceMisfit).find((reason) => reason !== null);
    const target: ConfigValue | null =
      zones === 2 ? 'ha-ec2' : zones === 3 ? { type: 'ha-ec2', availabilityZones: 3 } : null;
    if (misfit || !target || !volumeRate || !lambdaRate || !requestRate) {
      const reason =
        misfit ??
        (!target
          ? `the config cannot express ${zones} NAT instances`
          : 'the price of the instance’s disk or of the failover check is not in the price list');
      return [
        investigation({
          rule: natGatewayLowTraffic,
          snapshot,
          title: `${zones} ${DEFAULT_NAT_INSTANCE_SIZE} NAT instances may cost less than the NAT gateways of ${snapshot.stage}.`,
          evidence: {
            windowDays: round(days, 1),
            coverage: round(
              traffic.filter((item) => item.peakBytesPerSecond !== null && item.peakConnections !== null).length /
                zones,
              2
            ),
            facts: { ...facts, instancesWithAddressesMonthlyUsd: round(instanceUsd, 2) },
            summary: `${seen} ${zones} ${DEFAULT_NAT_INSTANCE_SIZE} instances with their addresses list at ${usd(instanceUsd)}, before their disks and the failover check. No saving is estimated: ${reason}.`
          },
          risk: 'needs-approval',
          warnings: [
            `A ${DEFAULT_NAT_INSTANCE_SIZE} sustains 32 Mbit/s and bursts to 5 Gbit/s while it has credits. Compare both with the peaks above.`,
            addressWarning,
            failoverWarning
          ]
        })
      ];
    }

    const effects: CostEffect[] = [
      ...gatewayLineIds.map((lineId): CostEffect => ({ kind: 'remove-line', lineId })),
      {
        kind: 'add-line',
        line: {
          id: 'nat-instance:proposed',
          label: `${zones} × ${DEFAULT_NAT_INSTANCE_SIZE} NAT instance`,
          productName: instanceProduct,
          unit: instanceRate.unit,
          unitPriceUsd: instanceRate.unitPriceUsd,
          quantityPerMonth: usage.instanceHours,
          billsWithZeroTraffic: true
        }
      },
      {
        kind: 'add-line',
        line: {
          id: 'nat-instance:proposed:public-ip',
          label: `public IPv4 addresses of ${zones} NAT instances`,
          productName: products.publicIpv4(),
          unit: ipRate.unit,
          unitPriceUsd: ipRate.unitPriceUsd,
          quantityPerMonth: usage.publicIpHours,
          billsWithZeroTraffic: true
        }
      },
      {
        kind: 'add-line',
        line: {
          id: 'nat-instance:proposed:volume',
          label: `${ROOT_VOLUME_GB} GB gp3 disks of ${zones} NAT instances`,
          productName: products.ebsGp3Storage(),
          unit: volumeRate.unit,
          unitPriceUsd: volumeRate.unitPriceUsd,
          quantityPerMonth: usage.rootVolumeGb,
          billsWithZeroTraffic: true
        }
      },
      {
        kind: 'add-line',
        line: {
          id: 'nat-instance:proposed:failover-check',
          label: 'NAT failover check (estimate: a 1-second run of a 2 GB function every minute)',
          productName: products.lambdaCompute('x86_64'),
          unit: lambdaRate.unit,
          unitPriceUsd: lambdaRate.unitPriceUsd,
          quantityPerMonth: failoverCheck.gbSeconds,
          billsWithZeroTraffic: true
        }
      },
      {
        kind: 'add-line',
        line: {
          id: 'nat-instance:proposed:failover-check-requests',
          label: 'runs of the NAT failover check',
          productName: products.lambdaRequests(),
          unit: requestRate.unit,
          unitPriceUsd: requestRate.unitPriceUsd,
          quantityPerMonth: failoverCheck.runs,
          billsWithZeroTraffic: true
        }
      }
    ];
    const gateway: ConfigValueState[] =
      zones === 2
        ? [
            { state: 'absent' },
            { state: 'present', value: 'gateway' },
            { state: 'present', value: { type: 'gateway' } },
            { state: 'present', value: { type: 'gateway', availabilityZones: 2 } }
          ]
        : [{ state: 'present', value: { type: 'gateway', availabilityZones: 3 } }];
    const finding = pricedChange({
      rule: natGatewayLowTraffic,
      snapshot,
      context,
      title: `Replace the ${zones} NAT gateways of ${snapshot.stage} with ${DEFAULT_NAT_INSTANCE_SIZE} NAT instances.`,
      evidence: {
        windowDays: round(days, 1),
        coverage: 1,
        facts,
        summary: `${seen} That fits a ${DEFAULT_NAT_INSTANCE_SIZE} in each zone: under its 5 Gbit/s burst, no hour above half its 32 Mbit/s baseline, and under half its connection table. The figure includes the instances’ addresses, disks and an estimate of the failover check.`
      },
      risk: 'needs-approval',
      warnings: [
        addressWarning,
        failoverWarning,
        'Traffic that grows past these peaks would slow down on an instance, where a gateway scales by itself.',
        'The peaks come from CloudWatch periods, so bursts shorter than a period are not visible in them.'
      ],
      edits: [
        { path: ['stackConfig', 'nat'], expect: gateway, set: { state: 'present', value: target }, stageScoped: true }
      ],
      effects
    });
    return finding ? [finding] : [];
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
/** `sleep.awakeHours.days` names, by `Date.getUTCDay()`. */
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;
/**
 * The stage check that runs sleep: a 1-second run every 5 minutes at the 256 MB a deploy gives it
 * (`stack-additions.ts`). The duration is an estimate, labelled as one.
 */
const STAGE_CHECK_RUNS_PER_MONTH = (HOURS_PER_MONTH * 60) / 5;
const STAGE_CHECK_MEMORY_GB = 0.25;
const STAGE_CHECK_GB_SECONDS_PER_MONTH = STAGE_CHECK_RUNS_PER_MONTH * 1 * STAGE_CHECK_MEMORY_GB;
/**
 * Sleep publishes one custom metric, `WakeSeconds`, once per wake. CloudWatch bills a custom metric for the hours in
 * which it publishes, so with one wake per awake day it bills about that many hours of the month. Wakes by hand add a
 * few more hours.
 */
const sleepMetricMonths = (awakeDaysPerWeek: number) => (awakeDaysPerWeek * (30 / 7)) / HOURS_PER_MONTH;
/**
 * Billed hours each awake period adds beyond its awake hours: the check runs every 5 minutes, and a database takes
 * minutes to start before `from` is useful and to stop after `to`.
 */
const TRANSITION_HOURS = 0.25;
/** Regions where sleep cannot run: they have no durable functions. */
const REGIONS_WITHOUT_SLEEP = new Set(['me-south-1']);

/**
 * What a sleep of this stage would stop, as the deployed sleep would: `planSleep` (the plan a deploy writes) on the
 * stage's resources, `connectTo` and `keepAwake`, then the checks the workflow makes before each stop. A service that
 * is not on Fargate with rolling updates, and a database AWS cannot stop (a read replica in another stack, for
 * example), keep running. Returns the cost line ids that stop, what keeps running and why, and what makes the figure
 * unknown. Null without the deployed config, which says what connects to what.
 */
const sleepTargets = (snapshot: StageSnapshot, priced: { missingLineIds: string[] }) => {
  if (!snapshot.connections) return null;
  const owners = [...new Set(snapshot.containerServices.map((service) => service.resourceName))];
  const servicesOf = (name: string) => snapshot.containerServices.filter((service) => service.resourceName === name);
  const plan = planSleep({
    connectTo: snapshot.connections.connectTo,
    keepAwake: snapshot.connections.keepAwake,
    services: owners.map((resourceName) => ({
      resourceName,
      unstoppable: unstoppableServiceReason({
        onEc2: servicesOf(resourceName).some((service) => service.capacity === 'ec2' || service.daemon),
        gradual: servicesOf(resourceName).some((service) => service.deploymentController !== 'ecs')
      })
    })),
    databases: snapshot.databases.map((database) => ({
      resourceName: database.resourceName,
      aurora: database.kind !== 'rds',
      pausing: database.kind === 'aurora-serverless-v2' && (database.serverlessV2?.minAcu ?? 0) === 0,
      readReplicas: database.instances.some((instance) => instance.role === 'replica')
    })),
    bastions: snapshot.bastions.map((bastion) => bastion.resourceName),
    nat: snapshot.natInstances.length ? 'instances' : snapshot.natGateways.length ? 'gateways' : 'none'
  });
  const keptRunning = [...plan.stillBilling];
  const unknown: string[] = [];
  const ids: string[] = [];
  for (const name of plan.services) {
    for (const service of servicesOf(name)) {
      if (service.capacity === 'fargate-spot') unknown.push(`the Fargate Spot capacity of ${name} has no list price`);
      else if (
        service.cpuVcpu === null ||
        service.memoryMiB === null ||
        (service.autoscaling && service.minCount === null)
      )
        unknown.push(`the size of ${name} could not be read`);
    }
    ids.push(`${name}:fargate-vcpu`, `${name}:fargate-memory`, `${name}:public-ip`, `${name}:cloud-map`);
  }
  const stoppedDatabases = new Set(plan.databases.map(({ resourceName }) => resourceName));
  for (const database of snapshot.databases) {
    if (!stoppedDatabases.has(database.resourceName)) continue;
    if (database.cannotStop) {
      keptRunning.push({ resourceName: database.resourceName, reason: cannotStopReason(database.cannotStop) });
      continue;
    }
    for (const instance of database.instances)
      ids.push(databaseInstanceLineId(database.resourceName, instance.identifier));
    ids.push(serverlessMinimumLineId(database.resourceName));
  }
  for (const bastion of snapshot.bastions) {
    if (!plan.bastions.includes(bastion.resourceName)) continue;
    bastion.instanceTypes.forEach((_, index) => {
      const id = bastionInstanceLineId(bastion.resourceName, index);
      ids.push(id, `${id}:public-ip`, `${id}:root-volume`);
    });
  }
  // A NAT instance stops with its root volume; its Elastic IP address keeps billing.
  if (plan.natInstancesStop)
    snapshot.natInstances.forEach((_, index) =>
      ids.push(natInstanceLineId(index), `${natInstanceLineId(index)}:root-volume`)
    );
  const lineIds = new Set(ids);
  for (const id of priced.missingLineIds)
    if (lineIds.has(id)) unknown.push(`a price of ${id} is not in the price list`);
  return { lineIds, keptRunning, unknown };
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
  version: 4,
  kind: 'change',
  reads:
    'requests per hour at the stage’s load balancers and HTTP APIs, what else can work without a request, and what sleep stops: Fargate services, databases without read replicas, NAT instances and bastions',
  minimumDays: 7,
  minimumCoverage: 1,
  prices:
    'Every entry point’s requests were read completely for at least 7 days since the youngest was created, nothing in the stage works without a request (workers, queue, stream or scheduled triggers, batch jobs, state machines), at least 80% of requests fall in the proposed awake hours, and the installed Stacktape accepts `sleep` with awake hours. Quiet hours carry at most the quietest hour’s requests plus 10% (at least 2). The figure counts 15 more minutes for each awake period (sleep checks every 5 minutes, and a database takes minutes to start and stop) and adds what sleep itself costs: its stage check (an estimate) and two custom metrics. Storage, load balancers, NAT gateways, a NAT instance’s address and Aurora storage keep billing and are not in the saving.',
  investigates:
    'A positively non-production stage runs capacity sleep could stop around the clock, but one of the conditions for a figure is not met.',
  exclusions: [
    'Stages that are not positively non-production, whose stage type could not be read, or that already use `sleep`.',
    'Regions where sleep cannot run (me-south-1).',
    'Stages used around the clock: fewer than 80% of requests fall in the busy hours.',
    'Stages where what sleep can stop costs less than $1 a month.'
  ],
  run: (context) => {
    const { snapshot } = context;
    if (!isNonProduction(snapshot) || snapshot.sleepConfigured || REGIONS_WITHOUT_SLEEP.has(snapshot.region)) return [];
    if (observedDays(snapshot, snapshot.stackCreatedAt) < context.minimumDays) return [];
    const targets = sleepTargets(snapshot, context.priced);
    if (!targets) return [];
    const stoppable = targets.lineIds;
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
    const aurora = snapshot.databases.some((database) => database.kind !== 'rds');
    const stillBillingWarning = `While asleep, the stage still bills ${usd(stillBillingUsd)} a month for what this scan prices: ${stillBillingList}${aurora ? ', and Aurora storage, which it does not' : ''}. A sleeping stage costs less, not nothing.`;
    const kept = targets.keptRunning.filter(({ resourceName }) => resourceName !== 'NAT gateway');
    const keptWarning = kept.length
      ? [
          `Sleep keeps running: ${kept
            .slice(0, 4)
            .map(({ resourceName, reason }) => `${resourceName} (${reason.replace(/\.$/, '')})`)
            .join('; ')}${kept.length > 4 ? ` and ${kept.length - 4} more` : ''}.`
        ]
      : [];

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
        warnings: [stillBillingWarning, ...keptWarning]
      })
    ];
    if (notPricedBecause || !activity.measured) return investigate(notPricedBecause ?? 'its activity is not measured');
    // A saving that leaves out something sleep stops would be a number for part of the change.
    if (targets.unknown.length) return investigate(targets.unknown.join('; '));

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
    const awakeShare = Math.min(1, (activeDays.length * (to - from + TRANSITION_HOURS)) / (7 * 24));
    const lambdaRate = snapshot.prices[products.lambdaCompute('x86_64')];
    const requestRate = snapshot.prices[products.lambdaRequests()];
    const metricRate = snapshot.prices[products.customMetric()];
    if (!lambdaRate || !requestRate || !metricRate)
      return investigate('the price of the stage check or the metrics that run sleep is not in the price list');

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
      },
      {
        kind: 'add-line',
        line: {
          id: 'sleep:metrics',
          label: 'custom metric sleep writes once a wake (WakeSeconds)',
          productName: products.customMetric(),
          unit: metricRate.unit,
          unitPriceUsd: metricRate.unitPriceUsd,
          quantityPerMonth: sleepMetricMonths(activeDays.length),
          billsWithZeroTraffic: true
        }
      }
    ];
    // Days always written out: without them, sleep keeps the stage awake Monday to Friday.
    const awakeHours: { [property: string]: ConfigValue } = {
      timezone: 'UTC',
      days: activeDays.map((day) => WEEKDAYS[day]!),
      from: hourLabel(from),
      to: to === 24 ? '24:00' : hourLabel(to)
    };
    // The edit itself, with its hours, must be one the installed config accepts.
    if (!context.supportsEdit({ path: ['stackConfig', 'sleep'], value: { awakeHours } }))
      return investigate('this Stacktape version cannot configure sleep with awake hours yet');
    const dayWords = activeDays.length === 7 ? 'every day' : activeDays.map((day) => WEEKDAYS[day]).join(', ');
    const days = round(counts.length / 24, 1);
    const stopsDatabase = snapshot.databases.some(
      (database) =>
        stoppable.has(serverlessMinimumLineId(database.resourceName)) ||
        database.instances.some((instance) =>
          stoppable.has(databaseInstanceLineId(database.resourceName, instance.identifier))
        )
    );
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
        ...(stopsDatabase
          ? [
              'AWS starts a stopped database again after 7 days. Sleep stops it again at its next check, within about 5 minutes.'
            ]
          : []),
        stillBillingWarning,
        ...keptWarning
      ],
      edits: [
        {
          path: ['stackConfig', 'sleep'],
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
