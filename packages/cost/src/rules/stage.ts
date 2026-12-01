import { DEFAULT_NAT_INSTANCE_SIZE } from '@stacktape/config/nat';
import {
  NAT_DATA_LINE_ID,
  databaseInstanceLineId,
  lineCostUsd,
  loadBalancerLineId,
  logStorageLineId,
  monthlyTotalOf,
  natGatewayIpLineId,
  natGatewayLineId,
  natInstanceLineId,
  round,
  seriesOf
} from '../cost-lines';
import type { ConfigValue, CostEffect, CostLine, Finding } from '../findings';
import { HOURS_PER_MONTH, metricSubjects, products, type StageSnapshot } from '../snapshot';
import { isPreviewStageName } from './databases';
import {
  daysBetween,
  investigation,
  isNonProduction,
  observedDays,
  pricedChange,
  stageTypeReason,
  unpricedChange,
  usd,
  type CostRule
} from './rule';

const GIB = 1024 ** 3;

// ---------------------------------------------------------------------------------------------------------------
// NAT gateways

/** Above this hourly average a `t4g.nano` NAT instance runs past its baseline bandwidth (32 Mbit/s) for long. */
const NAT_INSTANCE_MBPS = 25;

export const natGatewayLowTraffic: CostRule = {
  id: 'nat-gateway-low-traffic',
  version: 1,
  kind: 'change',
  reads: 'bytes through each NAT gateway per hour (AWS/NATGateway BytesInFromSource and BytesInFromDestination)',
  minimumDays: 7,
  minimumCoverage: 1,
  exclusions: [
    'Stages in the shared network: their NAT is not theirs to change, and moving a deployed stage needs a delete.',
    'Gateways that moved more than 25 Mbit/s on average in any hour, more than one NAT instance carries.',
    'When the NAT instance would not cost at least $1 a month less.'
  ],
  run: (context) => {
    const { snapshot } = context;
    const gateways = snapshot.natGateways;
    if (!gateways.length) return [];
    const youngest = gateways.reduce(
      (latest, gateway) => (gateway.createdAt > latest ? gateway.createdAt : latest),
      ''
    );
    const days = observedDays(snapshot, youngest);
    if (days < context.minimumDays) return [];

    const hourly: number[] = [];
    for (const gateway of gateways) {
      const subject = metricSubjects.natGateway(gateway.natGatewayId);
      for (const metric of ['bytesFromVpc', 'bytesFromInternet'] as const) {
        const series = seriesOf(snapshot, subject, metric);
        if (!series) return [];
        series.values.forEach((value, index) => {
          hourly[index] = (hourly[index] ?? 0) + (value ?? 0);
        });
      }
    }
    const peakMbps = (Math.max(0, ...hourly) * 8) / 3600 / 1_000_000;
    if (peakMbps > NAT_INSTANCE_MBPS) return [];
    const monthlyGb = context.priced.lines.find((line) => line.id === NAT_DATA_LINE_ID)?.quantityPerMonth ?? 0;

    const instance = linePriced(snapshot, {
      id: natInstanceLineId(snapshot.natInstances.length),
      label: `${DEFAULT_NAT_INSTANCE_SIZE} NAT instance`,
      productName: products.ec2Instance(DEFAULT_NAT_INSTANCE_SIZE),
      quantityPerMonth: HOURS_PER_MONTH,
      billsWithZeroTraffic: true
    });
    const instanceIp = linePriced(snapshot, {
      id: `${natInstanceLineId(snapshot.natInstances.length)}:public-ip`,
      label: 'public IPv4 address of the NAT instance',
      productName: products.publicIpv4(),
      quantityPerMonth: HOURS_PER_MONTH,
      billsWithZeroTraffic: true
    });
    if (!instance || !instanceIp) return [];

    const effects: CostEffect[] = [
      ...gateways.flatMap((gateway): CostEffect[] => [
        { kind: 'remove-line', lineId: natGatewayLineId(gateway.natGatewayId) },
        { kind: 'remove-line', lineId: natGatewayIpLineId(gateway.natGatewayId) }
      ]),
      { kind: 'remove-line', lineId: NAT_DATA_LINE_ID },
      { kind: 'add-line', line: instance },
      { kind: 'add-line', line: instanceIp }
    ];
    const zones = gateways.length;
    const finding = pricedChange({
      rule: natGatewayLowTraffic,
      snapshot,
      context,
      title: `Replace the NAT gateway${zones > 1 ? 's' : ''} of ${snapshot.stage} with a ${DEFAULT_NAT_INSTANCE_SIZE} NAT instance.`,
      evidence: {
        windowDays: round(days, 1),
        coverage: 1,
        facts: {
          natGateways: zones,
          monthlyGb: round(monthlyGb, 1),
          peakHourMbps: round(peakMbps, 2),
          instanceType: DEFAULT_NAT_INSTANCE_SIZE
        },
        summary: `${zones} NAT gateway${zones > 1 ? 's' : ''} moved about ${round(monthlyGb, 1)} GB a month, at most ${round(peakMbps, 2)} Mbit/s averaged over an hour. A gateway bills by the hour and per GB; the instance bills by the hour only.`
      },
      risk: 'needs-approval',
      warnings: [
        `Outbound traffic will leave from a new IP address. Update any allowlist that names the current address${zones > 1 ? 'es' : ''} (for example a database provider or a partner API).`,
        zones > 1
          ? `The stage now has a NAT gateway in each of ${zones} zones. One NAT instance runs in one zone: during a zone outage, or for a minute or two while the instance is replaced, private resources have no outbound internet. \`nat: 'ha-ec2'\` keeps an instance in each zone with failover, for more.`
          : `A NAT instance is replaced in a minute or two when it fails; private resources have no outbound internet until then. \`nat: 'ha-ec2'\` keeps a second instance with failover, for more.`,
        'The next deploy replaces the NAT, so open outbound connections drop once.'
      ],
      edits: [
        {
          path: ['stackConfig', 'nat'],
          expect: [{ state: 'absent' }, { state: 'present', value: 'gateway' }],
          set: { state: 'present', value: 'ec2' },
          stageScoped: true
        }
      ],
      effects
    });
    return finding ? [finding] : [];
  }
};

const linePriced = (snapshot: StageSnapshot, line: Omit<CostLine, 'unit' | 'unitPriceUsd'>): CostLine | null => {
  const price = snapshot.prices[line.productName];
  return price ? { ...line, unit: price.unit, unitPriceUsd: price.unitPriceUsd } : null;
};

// ---------------------------------------------------------------------------------------------------------------
// Load balancers

export const loadBalancerNoRequests: CostRule = {
  id: 'load-balancer-no-requests',
  version: 1,
  kind: 'investigate',
  reads: 'requests per hour of each application load balancer (AWS/ApplicationELB RequestCount)',
  minimumDays: 14,
  minimumCoverage: 1,
  exclusions: ['Load balancers younger than the window.', 'Network load balancers, which do not count requests.'],
  run: (context) => {
    const { snapshot } = context;
    const findings: Finding[] = [];
    for (const loadBalancer of snapshot.loadBalancers) {
      if (loadBalancer.kind !== 'application') continue;
      if (observedDays(snapshot, loadBalancer.createdAt) < Math.min(context.minimumDays, snapshot.windowDays)) continue;
      const requests = monthlyTotalOf(
        seriesOf(snapshot, metricSubjects.loadBalancer(loadBalancer.metricDimension), 'requests')
      );
      if (requests === null || requests > 0) continue;
      const line = context.priced.lines.find(
        (candidate) => candidate.id === loadBalancerLineId(loadBalancer.metricDimension)
      );
      const monthlyUsd = line ? lineCostUsd(line) : null;
      const owner = loadBalancer.resourceName ? ` of ${loadBalancer.resourceName}` : '';
      findings.push(
        investigation({
          rule: loadBalancerNoRequests,
          snapshot,
          ...(loadBalancer.resourceName ? { resourceName: loadBalancer.resourceName } : {}),
          ...(loadBalancer.resourceType ? { resourceType: loadBalancer.resourceType } : {}),
          physicalResourceId: loadBalancer.arn,
          title: `The load balancer${owner} had no requests in ${snapshot.windowDays} days.`,
          evidence: {
            windowDays: snapshot.windowDays,
            coverage: 1,
            facts: { requests: 0, ...(monthlyUsd !== null ? { monthlyUsd: round(monthlyUsd, 2) } : {}) },
            summary: `CloudWatch counted no requests in ${snapshot.windowDays} days.${monthlyUsd !== null ? ` The load balancer bills ${usd(monthlyUsd)} a month by the hour.` : ''}`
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
  version: 1,
  kind: 'investigate',
  reads: 'the stack’s last CloudFormation update',
  minimumDays: STALE_PREVIEW_DAYS,
  minimumCoverage: 0,
  exclusions: ['Stages without a preview word in their name (`pr-12`, `preview`).'],
  run: ({ snapshot, priced }) => {
    if (!isPreviewStageName(snapshot.stage) || !isNonProduction(snapshot)) return [];
    const days = daysBetween(snapshot.lastInfrastructureChangeAt, snapshot.takenAt);
    if (days < STALE_PREVIEW_DAYS) return [];
    const zeroTrafficUsd = priced.lines
      .filter((line) => line.billsWithZeroTraffic)
      .reduce((sum, line) => sum + lineCostUsd(line), 0);
    const since = snapshot.lastInfrastructureChangeAt.slice(0, 10);
    return [
      investigation({
        rule: previewStageStale,
        snapshot,
        title: `The preview stage ${snapshot.stage} had no infrastructure deploy since ${since}.`,
        evidence: {
          windowDays: Math.floor(days),
          coverage: 1,
          facts: { daysSinceInfrastructureDeploy: Math.floor(days), zeroTrafficMonthlyUsd: round(zeroTrafficUsd, 2) },
          summary: `CloudFormation shows no change for ${Math.floor(days)} days. Code-only deploys do not show there, so check the pull request before deleting. The stage bills ${usd(zeroTrafficUsd)} a month with no traffic.`
        },
        risk: 'needs-approval',
        warnings: ['Deleting the stage deletes its data.']
      })
    ];
  }
};

// ---------------------------------------------------------------------------------------------------------------
// Log retention

/** Retention the rule proposes: two weeks outside production, three months in production. */
const PROPOSED_RETENTION_DAYS = { 'non-production': 14, production: 90 } as const;
/** Lambda functions, containers and databases keep logs this long when the config says nothing. */
const DEFAULT_RETENTION_DAYS = 90;

export const logRetentionLong: CostRule = {
  id: 'log-retention-long',
  version: 1,
  kind: 'change',
  reads: 'stored bytes and retention of each log group, and its incoming bytes per hour (AWS/Logs)',
  minimumDays: 0,
  minimumCoverage: 0,
  exclusions: [
    'Log groups the config cannot set (not tied to a function or service).',
    'Log groups that never expire, or in the infrequent access class.',
    'When shorter retention would save less than $1 a month.'
  ],
  run: (context) => {
    const { snapshot } = context;
    const findings: Finding[] = [];
    const target = PROPOSED_RETENTION_DAYS[snapshot.stageType.type];
    for (const logGroup of snapshot.logGroups) {
      if (!logGroup.resourceName || !logGroup.retentionConfigPath || logGroup.retentionDays === null) continue;
      if (logGroup.logClass !== 'standard' || logGroup.retentionDays <= target) continue;
      const ageDays = Math.max(1, daysBetween(logGroup.createdAt, snapshot.takenAt));
      const heldDays = Math.min(logGroup.retentionDays, ageDays);
      if (heldDays <= target) continue;
      const kept = target / heldDays;
      const ingestion = context.priced.lines.find((line) => line.id === `log:${logGroup.logGroupName}:ingestion`);
      const expect: ConfigValue = logGroup.retentionDays;
      const finding = pricedChange({
        rule: logRetentionLong,
        snapshot,
        context,
        resourceName: logGroup.resourceName,
        physicalResourceId: logGroup.logGroupName,
        title: `Keep the logs of ${logGroup.resourceName} for ${target} days instead of ${logGroup.retentionDays}.`,
        evidence: {
          windowDays: Math.floor(heldDays),
          coverage: 1,
          facts: {
            retentionDays: logGroup.retentionDays,
            proposedRetentionDays: target,
            storedGb: round(logGroup.storedBytes / GIB, 2)
          },
          summary: `The log group holds ${round(logGroup.storedBytes / GIB, 1)} GB from up to ${Math.floor(heldDays)} days. Kept for ${target} days, about ${Math.round(kept * 100)}% of it would remain if logging stays at the same rate.`
        },
        risk: snapshot.stageType.type === 'production' ? 'needs-approval' : 'none',
        warnings: [
          `Shorter retention lowers stored logs only. Logs are also billed when they arrive${ingestion ? ` (${usd(lineCostUsd(ingestion))} a month at the observed rate)` : ''}, and this does not change that.`,
          ...(snapshot.stageType.type === 'production'
            ? ['Check that no audit or compliance rule needs logs kept longer.']
            : [])
        ],
        edits: [
          {
            resourceName: logGroup.resourceName,
            path: logGroup.retentionConfigPath,
            expect:
              expect === DEFAULT_RETENTION_DAYS
                ? [{ state: 'absent' }, { state: 'present', value: expect }]
                : [{ state: 'present', value: expect }],
            set: { state: 'present', value: target },
            stageScoped: true
          }
        ],
        effects: [{ kind: 'scale-quantity', lineId: logStorageLineId(logGroup.logGroupName), factor: kept }]
      });
      if (finding) findings.push(finding);
    }
    return findings;
  }
};

// ---------------------------------------------------------------------------------------------------------------
// Sleep

/** An hour with at most this many requests is quiet, whatever the background noise. */
const QUIET_FLOOR_REQUESTS = 30;
/** Hours above this multiple of the quietest tenth of hours count as used. */
const QUIET_NOISE_MULTIPLE = 3;
/**
 * Background traffic (uptime checks, bots) is at most this many requests an hour. A stage whose quietest hours are
 * busier than this is used around the clock, never idle.
 */
const BACKGROUND_CAP_REQUESTS = 100;
/** The used hours must carry at least this share of the requests, or use is spread over the day. */
const ACTIVE_TRAFFIC_SHARE = 0.8;
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
/** The stage check that runs sleep: one 1-second run at 128 MB every 5 minutes. An estimate, labelled as one. */
const STAGE_CHECK_GB_SECONDS_PER_MONTH = ((HOURS_PER_MONTH * 60) / 5) * 1 * 0.125;

/** The cost lines sleep stops: Fargate tasks with rolling updates, provisioned databases and NAT instances. */
const stoppableLineIds = (snapshot: StageSnapshot) => {
  const ids: string[] = [];
  for (const service of snapshot.containerServices) {
    if (service.capacity !== 'fargate' || service.deploymentController !== 'ecs') continue;
    ids.push(`${service.resourceName}:fargate-vcpu`, `${service.resourceName}:fargate-memory`);
    if (service.publicIp) ids.push(`${service.resourceName}:public-ip`);
  }
  for (const database of snapshot.databases) {
    if (database.kind === 'aurora-serverless-v2' || database.hasReplicas) continue;
    if (!['postgres', 'mysql', 'mariadb', 'aurora-postgresql', 'aurora-mysql'].includes(database.engineType)) continue;
    for (const instance of database.instances) {
      if (instance.instanceClass !== 'db.serverless')
        ids.push(databaseInstanceLineId(database.resourceName, instance.identifier));
    }
  }
  snapshot.natInstances.forEach((_, index) => ids.push(natInstanceLineId(index)));
  return ids;
};

const percentile = (values: number[], share: number) => {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] ?? 0;
};

const hourLabel = (hour: number) => `${String(hour).padStart(2, '0')}:00`;

/** Requests per hour at all entry points, from the stack's creation on, or null when none was readable. */
const entryPointRequests = (snapshot: StageSnapshot) => {
  const series = [
    ...snapshot.loadBalancers
      .filter((loadBalancer) => loadBalancer.kind === 'application')
      .map((loadBalancer) => seriesOf(snapshot, metricSubjects.loadBalancer(loadBalancer.metricDimension), 'requests')),
    ...snapshot.httpApis.map((api) => seriesOf(snapshot, metricSubjects.httpApi(api.apiId), 'requests'))
  ].filter((candidate) => candidate !== undefined);
  if (!series.length) return null;
  const start = Date.parse(series[0]!.start);
  // From the hour the stack was created in; hours before it are not quiet, they did not exist.
  const first = Math.max(0, Math.floor((Date.parse(snapshot.stackCreatedAt) - start) / 3_600_000));
  const hours = series[0]!.values.length;
  const counts: Array<{ at: Date; requests: number }> = [];
  for (let index = first; index < hours; index++) {
    counts.push({
      at: new Date(start + index * 3_600_000),
      requests: series.reduce((sum, candidate) => sum + (candidate.values[index] ?? 0), 0)
    });
  }
  return counts;
};

export const nonProductionAlwaysOn: CostRule = {
  id: 'non-production-always-on',
  version: 1,
  kind: 'change',
  reads: 'requests per hour at the stage’s load balancers and HTTP APIs, and what sleep can stop',
  minimumDays: 7,
  minimumCoverage: 1,
  exclusions: [
    'Stages that are not positively non-production, or already use `sleep`.',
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
    const stillBillingWarning = `While asleep, the stage still bills ${usd(stillBillingUsd)} a month: ${stillBilling.map((line) => line.label).join(', ') || 'nothing priced'}. Sleeping never makes a stage free.`;

    const counts = entryPointRequests(snapshot);
    if (counts && !counts.length) return [];
    if (!counts) {
      return [
        investigation({
          rule: nonProductionAlwaysOn,
          snapshot,
          title: `The non-production stage ${snapshot.stage} runs all day, and nothing shows when it is used.`,
          evidence: {
            windowDays: snapshot.windowDays,
            coverage: 0,
            facts: { stoppableMonthlyUsd: round(stoppableUsd, 2) },
            summary: `Sleep could stop ${usd(stoppableUsd)} a month of capacity. The stage has no load balancer or HTTP API whose requests would show its quiet hours. The stage is non-production: ${stageTypeReason(snapshot)}.`
          },
          risk: 'non-production',
          warnings: [stillBillingWarning]
        })
      ];
    }

    const quietest = percentile(
      counts.map((count) => count.requests),
      0.1
    );
    const quietLimit = Math.max(
      QUIET_FLOOR_REQUESTS,
      QUIET_NOISE_MULTIPLE * Math.min(quietest, BACKGROUND_CAP_REQUESTS)
    );
    const active = counts.filter((count) => count.requests > quietLimit);
    const total = counts.reduce((sum, count) => sum + count.requests, 0);
    const activeTotal = active.reduce((sum, count) => sum + count.requests, 0);
    const days = round(counts.length / 24, 1);
    const baseWarnings = [
      'While the stage sleeps, its URLs do not answer until someone wakes it (`stacktape stage wake`, the Console) or its awake hours start.',
      'Scheduled functions that use a stopped database fail while the stage sleeps. List what must stay up in `sleep.keepAwake`.',
      stillBillingWarning
    ];

    if (!active.length) {
      if (quietest > BACKGROUND_CAP_REQUESTS) return [];
      return [
        unpricedChange({
          rule: nonProductionAlwaysOn,
          snapshot,
          title: `Let the non-production stage ${snapshot.stage} sleep when nobody uses it.`,
          evidence: {
            windowDays: days,
            coverage: 1,
            facts: {
              stoppableMonthlyUsd: round(stoppableUsd, 2),
              busiestHourRequests: Math.max(0, ...counts.map((count) => count.requests)),
              quietLimitRequests: quietLimit
            },
            summary: `No hour in ${days} days had more than ${quietLimit} requests. How long the stage would sleep depends on future visits, so the saving is not estimated. Sleep could stop ${usd(stoppableUsd)} a month of capacity. The stage is non-production: ${stageTypeReason(snapshot)}.`
          },
          risk: 'non-production',
          warnings: baseWarnings,
          edits: [
            {
              path: ['sleep'],
              expect: [{ state: 'absent' }],
              set: { state: 'present', value: { whenIdle: true } },
              stageScoped: true
            }
          ]
        })
      ];
    }
    if (activeTotal < ACTIVE_TRAFFIC_SHARE * total) return [];

    const activeDays = [...new Set(active.map((count) => count.at.getUTCDay()))].toSorted((a, b) => a - b);
    const from = Math.max(0, Math.min(...active.map((count) => count.at.getUTCHours())) - 1);
    const to = Math.min(24, Math.max(...active.map((count) => count.at.getUTCHours())) + 2);
    if (to - from >= 22 && activeDays.length === 7) return [];
    const awakeShare = (activeDays.length * (to - from)) / (7 * 24);

    const lambdaRate = snapshot.prices[products.lambdaCompute('x86_64')];
    const effects: CostEffect[] = [
      ...stoppableLines.map((line): CostEffect => ({ kind: 'scale-quantity', lineId: line.id, factor: awakeShare })),
      ...(lambdaRate
        ? [
            {
              kind: 'add-line' as const,
              line: {
                id: 'sleep:stage-check',
                label: 'stage check that runs sleep (estimate: a 1-second run every 5 minutes)',
                productName: products.lambdaCompute('x86_64'),
                unit: lambdaRate.unit,
                unitPriceUsd: lambdaRate.unitPriceUsd,
                quantityPerMonth: STAGE_CHECK_GB_SECONDS_PER_MONTH,
                billsWithZeroTraffic: true
              }
            }
          ]
        : [])
    ];
    const awakeHours: { [property: string]: ConfigValue } = {
      timezone: 'UTC',
      ...(activeDays.length < 7 ? { days: activeDays.map((day) => WEEKDAYS[day]!) } : {}),
      from: hourLabel(from),
      to: to === 24 ? '24:00' : hourLabel(to)
    };
    const dayWords = activeDays.length === 7 ? 'every day' : activeDays.map((day) => WEEKDAYS[day]).join(', ');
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
        summary: `In ${days} days, ${Math.round((activeTotal / Math.max(total, 1)) * 100)}% of requests came ${dayWords} between ${hourLabel(from)} and ${hourLabel(to % 24)} UTC; other hours had at most ${quietLimit}. Sleep would stop ${usd(stoppableUsd)} a month of capacity outside those hours. The stage is non-production: ${stageTypeReason(snapshot)}.`
      },
      risk: 'non-production',
      warnings: [
        'The hours are in UTC, read from when requests arrived. Set `timezone` and the hours to your team’s.',
        ...baseWarnings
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
