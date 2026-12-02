import {
  coverageSince,
  databaseAwakeShares,
  databaseInstanceLineId,
  databaseStorageLineId,
  maxOf,
  minOf,
  round,
  seriesOf
} from '../cost-lines';
import type { CostEffect, Finding } from '../findings';
import {
  HOURS_PER_MONTH,
  metricSubjects,
  products,
  smallerDatabaseClass,
  type DatabaseFacts,
  type DatabaseInstanceFacts,
  type MetricName,
  type SmallerClassFacts
} from '../snapshot';
import {
  investigation,
  isNonProduction,
  observedDays,
  percent,
  pricedChange,
  resourcePath,
  nonProductionNote,
  type CostRule
} from './rule';

const MINIMUM_DAYS = 7;
const MINIMUM_COVERAGE = 0.9;
/** Peak CPU the smaller class may reach. */
const CPU_HEADROOM = 0.6;
/** Share of the smaller class's memory that must stay free at the lowest point seen. */
const FREE_MEMORY_SHARE = 0.25;
/** Share of the smaller class's default connection limit the peak may use. */
const CONNECTION_HEADROOM = 0.5;
const GIB = 1024 ** 3;

/**
 * `DBInstanceClassMemory`: the class's memory less what RDS and the operating system keep, which AWS does not publish.
 * Assumed on the low side, at least 512 MiB or 10% of the memory, so a default limit computed from it is never above
 * AWS's: about 42 MySQL connections on a 1 GiB class, where AWS allows about 60.
 */
const dbInstanceClassMemoryBytes = (memoryGib: number) => memoryGib * GIB - Math.max(0.5 * GIB, 0.1 * memoryGib * GIB);

/**
 * The engines' default `max_connections`, which follows `DBInstanceClassMemory`: PostgreSQL
 * `LEAST(DBInstanceClassMemory/9531392, 5000)`, MySQL and MariaDB `DBInstanceClassMemory/12582880`. Aurora MySQL
 * follows AWS's table for its classes (90 on 4 GiB, 135 on 8 GiB, 1000 on 16 GiB and 1000 more for each doubling; we
 * measured 90 and 135 on db.t4g), which `GREATEST(log2(M/805306368)*45, log2(M/8187281408)*1000)` gives with each log2
 * rounded and M the class's memory.
 */
const defaultMaxConnections = (engineType: string, memoryGib: number) => {
  if (engineType === 'aurora-mysql') {
    const memory = memoryGib * GIB;
    return Math.max(
      Math.round(Math.log2(memory / 805_306_368)) * 45,
      Math.round(Math.log2(memory / 8_187_281_408)) * 1000
    );
  }
  const bytes = dbInstanceClassMemoryBytes(memoryGib);
  if (engineType.includes('postgres')) return Math.min(Math.floor(bytes / 9_531_392), 5000);
  if (engineType.includes('mysql') || engineType === 'mariadb') return Math.floor(bytes / 12_582_880);
  return null;
};

const SUPPORTED_ENGINES = new Set(['postgres', 'mysql', 'mariadb', 'aurora-postgresql', 'aurora-mysql']);

/** The one provisioned instance a size rule may look at: no replicas, readers or Serverless v2 instances. */
const singleInstance = (database: DatabaseFacts): DatabaseInstanceFacts | null => {
  if (database.kind === 'aurora-serverless-v2' || !SUPPORTED_ENGINES.has(database.engineType)) return null;
  const [instance, ...others] = database.instances;
  if (!instance || others.length || instance.instanceClass === 'db.serverless') return null;
  return instance;
};

/**
 * The CPU a burstable class sustains without paying for extra credits, as a share of each vCPU: `db.t3` and `db.t4g`
 * by size. Above it, RDS bills surplus credits (unlimited mode).
 */
const BURSTABLE_BASELINE_PERCENT: Record<string, number> = {
  micro: 10,
  small: 20,
  medium: 20,
  large: 30,
  xlarge: 40,
  '2xlarge': 40
};
const isBurstable = (instanceClass: string) => /^db\.t\d/.test(instanceClass);
const baselinePercentOf = (instanceClass: string) => BURSTABLE_BASELINE_PERCENT[instanceClass.split('.')[2] ?? ''];
/** Share of a class's storage baseline (throughput and IOPS) the observed peaks may use. */
const STORAGE_HEADROOM = 0.7;
/** Engines a plain RDS move is offered for: the ones Blue/Green and the plain resize both cover. */
const RESIZABLE_RDS_ENGINES = new Set(['postgres', 'mysql', 'mariadb']);

type DatabasePeaks = {
  peakCpu: number;
  lowestFreeBytes: number;
  peakConnections: number;
  /** Null when the series was not read: a burstable or storage check that needs it cannot pass. */
  busiestHourCpu: number | null;
  peakThroughputBytes: number | null;
  peakIops: number | null;
};

/** Why a smaller class may not hold the instance: `known` when it was checked and fails, not when it is unknown. */
type Misfit = { known: boolean; reason: string };

/** The first reason `target` does not hold what the instance did at its peaks, or null when it does. */
const misfitOn = ({
  peaks,
  engineType,
  current,
  target,
  smaller
}: {
  peaks: DatabasePeaks;
  engineType: string;
  current: { vcpu: number; memoryGib: number };
  target: { vcpu: number; memoryGib: number };
  smaller: SmallerClassFacts;
}): Misfit | null => {
  const scale = current.vcpu / target.vcpu;
  if (peaks.peakCpu * scale > CPU_HEADROOM * 100)
    return { known: true, reason: `its CPU would peak above 60% on ${smaller.instanceClass}` };
  const usedGib = current.memoryGib - peaks.lowestFreeBytes / GIB;
  if ((target.memoryGib - usedGib) / target.memoryGib < FREE_MEMORY_SHARE)
    return { known: true, reason: `less than a quarter of the memory of ${smaller.instanceClass} would stay free` };
  const maxConnections = defaultMaxConnections(engineType, target.memoryGib);
  if (maxConnections === null || peaks.peakConnections > maxConnections * CONNECTION_HEADROOM)
    return { known: true, reason: `its connections would pass half the default limit of ${smaller.instanceClass}` };
  if (isBurstable(smaller.instanceClass)) {
    const baseline = baselinePercentOf(smaller.instanceClass);
    if (baseline === undefined || peaks.busiestHourCpu === null)
      return { known: false, reason: `the CPU baseline of ${smaller.instanceClass} could not be checked` };
    if (peaks.busiestHourCpu * scale > baseline)
      return {
        known: true,
        reason: `an hour of its CPU would average above the ${baseline}% ${smaller.instanceClass} sustains without extra credits`
      };
  }
  if (!smaller.ebsBaseline || peaks.peakThroughputBytes === null || peaks.peakIops === null)
    return { known: false, reason: `the storage throughput and IOPS of ${smaller.instanceClass} could not be checked` };
  if (peaks.peakThroughputBytes / 1_000_000 > STORAGE_HEADROOM * smaller.ebsBaseline.throughputMBps)
    return { known: true, reason: `its storage throughput would pass 70% of what ${smaller.instanceClass} sustains` };
  if (peaks.peakIops > STORAGE_HEADROOM * smaller.ebsBaseline.iops)
    return { known: true, reason: `its IOPS would pass 70% of what ${smaller.instanceClass} sustains` };
  return null;
};

const SUM_OF_MAXIMA = (a: number | null, b: number | null) => (a === null || b === null ? null : a + b);

export const oversizedDatabase: CostRule = {
  id: 'oversized-database',
  label: 'oversized database',
  version: 4,
  kind: 'change',
  reads:
    'hourly maximum and average CPU, lowest freeable memory, most connections, and highest read and write throughput and IOPS of the instance (AWS/RDS); RDS events of the last 14 days; the classes AWS offers for its engine, version and storage, and their storage bandwidth',
  minimumDays: MINIMUM_DAYS,
  minimumCoverage: MINIMUM_COVERAGE,
  prices:
    'A plain PostgreSQL, MySQL or MariaDB instance without read replicas, when a smaller class of the same family that AWS offers for its engine, version, storage type and Multi-AZ setting would keep, at the peaks of at least 7 days at this class: CPU under 60%, a quarter of its memory free, connections under half its default limit, storage throughput and IOPS under 70% of the class’s baseline, and, for a burstable class, every hour’s average CPU at or under its baseline. The smallest class that keeps all of these is proposed.',
  investigates:
    'The next smaller class would keep CPU, memory and connections within those limits, but its storage limits, its CPU baseline or whether AWS offers it could not be checked. Aurora clusters too: their move is a temporary instance and two switches, not priced here.',
  exclusions: [
    'Databases with read replicas or Aurora readers, and Serverless v2.',
    'Oracle and SQL Server.',
    'Databases whose config sets `autoResize`: Stacktape already moves them between sizes.',
    'Instances whose class changed in the last 7 days, or whose RDS events could not be read completely.',
    'The smallest size of a family.'
  ],
  run: (context) => {
    const { snapshot } = context;
    const findings: Finding[] = [];
    for (const database of snapshot.databases) {
      if (database.autoResize === true) continue;
      const instance = singleInstance(database);
      if (!instance?.classSince) continue;
      const since = instance.classSince;
      const days = observedDays(snapshot, since);
      if (days < context.minimumDays) {
        context.tooLittleHistory?.(days, database.resourceName);
        continue;
      }
      const subject = metricSubjects.databaseInstance(instance.identifier);
      const read = (metric: MetricName) => seriesOf(snapshot, subject, metric);
      const coverage = Math.min(
        coverageSince(read('cpuMaxPercent'), 'cpuMaxPercent', since),
        coverageSince(read('freeableMemoryMinBytes'), 'freeableMemoryMinBytes', since),
        coverageSince(read('connectionsMax'), 'connectionsMax', since)
      );
      if (coverage < MINIMUM_COVERAGE) continue;
      const peakCpu = maxOf(read('cpuMaxPercent'), since);
      const lowestFreeBytes = minOf(read('freeableMemoryMinBytes'), since);
      const peakConnections = maxOf(read('connectionsMax'), since);
      if (peakCpu === null || lowestFreeBytes === null || peakConnections === null) continue;
      // A series below the coverage minimum counts as not read.
      const covered = (metric: MetricName) =>
        coverageSince(read(metric), metric, since) >= MINIMUM_COVERAGE ? maxOf(read(metric), since) : null;
      const peaks: DatabasePeaks = {
        peakCpu,
        lowestFreeBytes,
        peakConnections,
        busiestHourCpu: covered('cpuAvgPercent'),
        peakThroughputBytes: SUM_OF_MAXIMA(covered('readThroughputMaxBytes'), covered('writeThroughputMaxBytes')),
        peakIops: SUM_OF_MAXIMA(covered('readIopsMax'), covered('writeIopsMax'))
      };
      const currentProduct = products.databaseInstance(instance.instanceClass, database.engineType, instance.multiAz);
      const current = snapshot.prices[currentProduct];
      if (!current?.memoryGib || !current.vcpu) continue;
      const priceOfClass = (instanceClass: string) =>
        snapshot.prices[products.databaseInstance(instanceClass, database.engineType, instance.multiAz)];

      // Plain RDS with its smaller classes read: walk down while each class fits, and price the smallest that does.
      const plainRds = database.kind === 'rds' && RESIZABLE_RDS_ENGINES.has(database.engineType);
      const candidates: SmallerClassFacts[] =
        plainRds && instance.smallerClasses
          ? instance.smallerClasses
          : [
              {
                instanceClass: smallerDatabaseClass(instance.instanceClass) ?? '',
                orderable: false,
                ebsBaseline: null
              }
            ];
      let chosen: { smaller: SmallerClassFacts; price: NonNullable<ReturnType<typeof priceOfClass>> } | null = null;
      let stop: Misfit | null = null;
      const orderabilityKnown = plainRds && instance.smallerClasses !== undefined;
      for (const smaller of candidates) {
        if (orderabilityKnown && !smaller.orderable) {
          stop = {
            known: true,
            reason: `AWS does not offer ${smaller.instanceClass} for this engine version, storage and Multi-AZ setting in ${snapshot.region}`
          };
          break;
        }
        const price = smaller.instanceClass ? priceOfClass(smaller.instanceClass) : undefined;
        if (!price?.vcpu || !price.memoryGib) {
          stop = {
            known: false,
            reason: `${smaller.instanceClass || 'a smaller class'} has no price in the price list`
          };
          break;
        }
        const target = { vcpu: price.vcpu, memoryGib: price.memoryGib };
        const misfit = misfitOn({
          peaks,
          engineType: database.engineType,
          current: { vcpu: current.vcpu, memoryGib: current.memoryGib },
          target,
          smaller
        });
        // Without the classes read, the next smaller one fails here: its storage bandwidth is unknown.
        if (misfit) {
          stop = misfit;
          break;
        }
        chosen = { smaller, price };
      }

      const name = database.resourceName;
      const autoResizeExample = (smallest: string) => ({ smallest, largest: instance.instanceClass });
      // `autoResize` moves RDS PostgreSQL, MySQL and MariaDB; Aurora is not supported by it yet.
      const autoResizeSupported = (smallest: string) =>
        plainRds &&
        context.supportsEdit({
          resourceType: 'relational-database',
          path: resourcePath(name, 'autoResize'),
          value: autoResizeExample(smallest)
        });
      const facts = {
        instanceClass: instance.instanceClass,
        peakCpuPercent: round(peakCpu, 1),
        memoryGib: current.memoryGib,
        lowestFreeableMemoryGib: round(lowestFreeBytes / GIB, 2),
        peakConnections: Math.round(peakConnections),
        ...(peaks.peakThroughputBytes !== null
          ? { peakStorageThroughputMBps: round(peaks.peakThroughputBytes / 1_000_000, 1) }
          : {}),
        ...(peaks.peakIops !== null ? { peakIops: Math.round(peaks.peakIops) } : {})
      };
      const seen = `In ${Math.round(days)} days at this class, ${name} peaked at ${percent(peakCpu)} CPU and ${Math.round(peakConnections)} connections${peaks.peakThroughputBytes !== null ? `, ${round(peaks.peakThroughputBytes / 1_000_000, 1)} MB/s and ${Math.round(peaks.peakIops ?? 0)} IOPS of storage` : ''}, and kept at least ${round(lowestFreeBytes / GIB, 1)} of its ${current.memoryGib} GB memory free.`;

      if (!chosen) {
        // Only an unknown stops at the next smaller class: something a person can check. A known misfit is silent.
        const next = candidates[0];
        if (!stop || stop.known || !next?.instanceClass) continue;
        const nextPrice = priceOfClass(next.instanceClass);
        findings.push(
          investigation({
            rule: oversizedDatabase,
            snapshot,
            resourceName: name,
            resourceType: 'relational-database',
            physicalResourceId: instance.identifier,
            title: `The database ${name} may fit on ${next.instanceClass} instead of ${instance.instanceClass}.`,
            evidence: {
              windowDays: round(days, 1),
              coverage,
              facts: {
                ...facts,
                smallerInstanceClass: next.instanceClass,
                ...(nextPrice?.memoryGib ? { smallerMemoryGib: nextPrice.memoryGib } : {})
              },
              summary: `${seen} CPU, memory and connections would fit ${next.instanceClass}, but no saving is shown: ${stop.reason}.`
            },
            risk: 'needs-approval',
            warnings: [
              'Check that the smaller class sustains the database’s storage throughput and IOPS at its busiest; a class with half the memory often has a lower storage bandwidth too.',
              database.kind === 'rds'
                ? 'A plain resize restarts the database: about two minutes without connections. An eligible database can move with a pause of about 15 seconds instead.'
                : 'A plain resize restarts the instance: about two and a half minutes without connections. Stacktape can move a cluster with a pause of about 20 seconds through a temporary instance.'
            ]
          })
        );
        continue;
      }

      const { smaller, price } = chosen;
      const finding = pricedChange({
        rule: oversizedDatabase,
        snapshot,
        context,
        resourceName: name,
        resourceType: 'relational-database',
        physicalResourceId: instance.identifier,
        schemaContext: [{ path: resourcePath(name, 'engine', 'type'), value: database.engineType }],
        title: `Move the database ${name} from ${instance.instanceClass} to ${smaller.instanceClass}.`,
        evidence: {
          windowDays: round(days, 1),
          coverage,
          facts: {
            ...facts,
            smallerInstanceClass: smaller.instanceClass,
            smallerMemoryGib: price.memoryGib!,
            smallerVcpu: price.vcpu!,
            ...(smaller.ebsBaseline
              ? {
                  smallerStorageThroughputMBps: smaller.ebsBaseline.throughputMBps,
                  smallerIops: smaller.ebsBaseline.iops
                }
              : {})
          },
          summary: `${seen} ${smaller.instanceClass} (${price.vcpu} vCPU, ${price.memoryGib} GB) keeps CPU under 60%, a quarter of its memory free, connections under half its default limit and storage under 70% of its ${smaller.ebsBaseline!.throughputMBps} MB/s and ${smaller.ebsBaseline!.iops} IOPS baseline${isBurstable(smaller.instanceClass) ? `, and every hour's CPU at or under its ${baselinePercentOf(smaller.instanceClass)}% baseline` : ''}.${stop ? ` A class smaller still does not fit: ${stop.reason}.` : ''}`
        },
        risk: 'needs-approval',
        warnings: [
          'A plain resize restarts the database: about two minutes without connections. An eligible database moves with a pause of about 15 seconds instead (AWS Blue/Green), and the previous instance bills until the first deploy after 24 hours.',
          'Peaks of the last two weeks say nothing about a month-end job or a launch: check what the database does on its busiest days.',
          ...(autoResizeSupported(smaller.instanceClass)
            ? [
                `With \`autoResize: { smallest: ${smaller.instanceClass}, largest: ${instance.instanceClass} }\` instead, Stacktape keeps the size right within those bounds.`
              ]
            : [])
        ],
        edits: [
          {
            resourceName: name,
            path: resourcePath(name, 'engine', 'properties', 'primaryInstance', 'instanceSize'),
            expect: [{ state: 'present', value: instance.instanceClass }],
            set: { state: 'present', value: smaller.instanceClass },
            stageScoped: true
          }
        ],
        effects: [
          {
            kind: 'set-unit-price',
            lineId: databaseInstanceLineId(name, instance.identifier),
            unitPriceUsd: price.unitPriceUsd,
            productName: products.databaseInstance(smaller.instanceClass, database.engineType, instance.multiAz)
          }
        ]
      });
      if (finding) findings.push(finding);
    }
    return findings;
  }
};

/** Peak CPU above this means the instance is busy enough that Serverless v2 is unlikely to be cheaper. */
const SERVERLESS_CANDIDATE_PEAK_CPU = 50;

export const auroraServerlessV2Candidate: CostRule = {
  id: 'aurora-serverless-v2-candidate',
  label: 'Aurora that may be cheaper on Serverless v2',
  version: 2,
  kind: 'investigate',
  reads:
    'the instance and Serverless v2 capacity prices of the cluster’s storage configuration, and hourly maximum CPU of the instance',
  minimumDays: MINIMUM_DAYS,
  minimumCoverage: MINIMUM_COVERAGE,
  prices: '',
  investigates:
    'A one-instance provisioned Aurora cluster on standard storage whose CPU stayed under 50%. Shows the break-even capacity: a provisioned instance reports no capacity units, so no saving can be known.',
  exclusions: [
    'Clusters with more than one instance.',
    'Instances whose CPU peaked at 50% or more.',
    'I/O-Optimized clusters, whose rates are not in the price list.'
  ],
  run: ({ snapshot, minimumDays, tooLittleHistory }) => {
    const findings: Finding[] = [];
    for (const database of snapshot.databases) {
      if (database.kind !== 'aurora' || database.auroraStorage !== 'standard') continue;
      const instance = singleInstance(database);
      if (!instance?.classSince) continue;
      const days = observedDays(snapshot, instance.classSince);
      if (days < minimumDays) {
        tooLittleHistory?.(days, database.resourceName);
        continue;
      }
      const cpu = seriesOf(snapshot, metricSubjects.databaseInstance(instance.identifier), 'cpuMaxPercent');
      const coverage = coverageSince(cpu, 'cpuMaxPercent', instance.classSince);
      const peakCpu = maxOf(cpu, instance.classSince);
      if (coverage < MINIMUM_COVERAGE || peakCpu === null || peakCpu >= SERVERLESS_CANDIDATE_PEAK_CPU) continue;
      const instancePrice = snapshot.prices[products.databaseInstance(instance.instanceClass, database.engineType)];
      const acuPrice = snapshot.prices[products.serverlessV2Acu(database.engineType)];
      if (!instancePrice || !acuPrice) continue;
      const breakEvenAcu = instancePrice.unitPriceUsd / acuPrice.unitPriceUsd;
      findings.push(
        investigation({
          rule: auroraServerlessV2Candidate,
          snapshot,
          resourceName: database.resourceName,
          resourceType: 'relational-database',
          physicalResourceId: instance.identifier,
          title: `Aurora Serverless v2 would cost less than the ${instance.instanceClass} instance of ${database.resourceName} only while it averages under ${round(breakEvenAcu, 1)} capacity units.`,
          evidence: {
            windowDays: snapshot.windowDays,
            coverage,
            facts: {
              instanceClass: instance.instanceClass,
              instanceUsdPerHour: instancePrice.unitPriceUsd,
              acuUsdPerHour: acuPrice.unitPriceUsd,
              breakEvenAcu: round(breakEvenAcu, 2),
              peakCpuPercent: round(peakCpu, 1)
            },
            summary: `The instance peaked at ${percent(peakCpu)} CPU. A provisioned instance reports no capacity units, so how many Serverless v2 would use cannot be known before trying.`
          },
          risk: 'needs-approval',
          warnings: [
            'Moving to Serverless v2 changes the engine type in the config; try it on a non-production stage first.'
          ]
        })
      );
    }
    return findings;
  }
};

/** For a database the stage's sleep stops: the hours the saving counts. */
const sleepHours = (awakeShare: number | null | undefined) =>
  typeof awakeShare === 'number' && awakeShare < 1
    ? ` The stage's sleep stops it outside its awake hours, so the saving counts the instance for about ${Math.round(HOURS_PER_MONTH * awakeShare)} hours a month; storage bills all month.`
    : '';

export const nonProductionMultiAzDatabase: CostRule = {
  id: 'non-production-multi-az-database',
  label: 'database standby on a non-production stage',
  version: 3,
  kind: 'change',
  reads: 'the instance’s Multi-AZ setting and storage, Single-AZ and Multi-AZ list prices, and the stage type',
  minimumDays: 0,
  minimumCoverage: 0,
  prices:
    'A plain RDS instance with a standby on a stage that is positively non-production, when both the Multi-AZ and the Single-AZ rates of its instance and storage are in the price list. On a stage that already sleeps, the instance is priced for the hours its awake hours keep it running; storage bills all month.',
  investigates:
    'A standby on a stage that already sleeps by hand or when unused, where the hours the instance runs cannot be told.',
  exclusions: [
    'Stages that are not positively non-production, or whose stage type could not be read.',
    'Aurora, where the standby is a separate reader.',
    'Storage types without both rates in the price list.'
  ],
  run: (context) => {
    const { snapshot } = context;
    if (!isNonProduction(snapshot)) return [];
    const findings: Finding[] = [];
    const awakeShares = databaseAwakeShares(snapshot);
    for (const database of snapshot.databases) {
      if (database.kind !== 'rds') continue;
      const instance = database.instances.find((candidate) => candidate.role === 'standalone' && candidate.multiAz);
      if (!instance) continue;
      const name = database.resourceName;
      const title = `Turn off the standby of the database ${name} on this non-production stage.`;
      // The stage's sleep stops the instance for hours that only a person or idleness decides.
      if (awakeShares.get(name) === null) {
        findings.push(
          investigation({
            rule: nonProductionMultiAzDatabase,
            snapshot,
            resourceName: name,
            resourceType: 'relational-database',
            physicalResourceId: instance.identifier,
            title,
            evidence: {
              windowDays: 0,
              coverage: 0,
              facts: { instanceClass: instance.instanceClass, multiAz: true },
              summary: `${name} keeps a standby instance in a second zone, billed at the Multi-AZ rates of its instance and storage. No saving is estimated: the stage sleeps, and how many hours ${name} runs a month cannot be told from its awake hours. ${nonProductionNote(snapshot)}`
            },
            risk: 'non-production',
            warnings: [
              'Without a standby, the database is unavailable during a zone outage and while some maintenance runs.'
            ]
          })
        );
        continue;
      }
      const singleProduct = products.databaseInstance(instance.instanceClass, database.engineType, false);
      const singlePrice = snapshot.prices[singleProduct];
      if (!singlePrice) continue;
      const effects: CostEffect[] = [
        {
          kind: 'set-unit-price',
          lineId: databaseInstanceLineId(name, instance.identifier),
          unitPriceUsd: singlePrice.unitPriceUsd,
          productName: singleProduct
        }
      ];
      if (instance.storage) {
        const storageProduct = products.databaseStorage(instance.storage.type, database.engineType, false);
        const storagePrice = storageProduct ? snapshot.prices[storageProduct] : undefined;
        const storageLine = context.priced.lines.find(
          (line) => line.id === databaseStorageLineId(name, instance.identifier)
        );
        if (!storageProduct || !storagePrice || !storageLine) continue;
        effects.push({
          kind: 'set-unit-price',
          lineId: storageLine.id,
          unitPriceUsd: storagePrice.unitPriceUsd,
          productName: storageProduct
        });
      }
      if (!context.priced.lines.some((line) => line.id === databaseInstanceLineId(name, instance.identifier))) continue;
      const finding = pricedChange({
        rule: nonProductionMultiAzDatabase,
        snapshot,
        context,
        resourceName: name,
        resourceType: 'relational-database',
        physicalResourceId: instance.identifier,
        schemaContext: [{ path: resourcePath(name, 'engine', 'type'), value: database.engineType }],
        title,
        evidence: {
          windowDays: 0,
          coverage: 1,
          facts: { instanceClass: instance.instanceClass, multiAz: true },
          summary: `${name} keeps a standby instance in a second zone, billed at the Multi-AZ rates of its instance and storage.${sleepHours(awakeShares.get(name))} ${nonProductionNote(snapshot)}`
        },
        risk: 'non-production',
        warnings: [
          'Without a standby, the database is unavailable during a zone outage and while some maintenance runs.',
          'The change itself causes a short interruption while RDS removes the standby.'
        ],
        edits: [
          {
            resourceName: name,
            path: resourcePath(name, 'engine', 'properties', 'primaryInstance', 'multiAz'),
            expect: [{ state: 'present', value: true }],
            set: { state: 'present', value: false },
            stageScoped: true
          }
        ],
        effects
      });
      if (finding) findings.push(finding);
    }
    return findings;
  }
};

export const previewDatabaseDeletionProtection: CostRule = {
  id: 'preview-database-deletion-protection',
  label: 'protected database on a preview stage',
  version: 2,
  kind: 'investigate',
  reads: 'the database’s deletion protection, on a stage a trusted source marks as a pull-request preview',
  minimumDays: 0,
  minimumCoverage: 0,
  prices: '',
  investigates:
    'A preview stage’s database has deletion protection on, so deleting the preview fails and it keeps billing. A guardrail or a deliberate choice can require the protection, so this is for a person to decide.',
  exclusions: ['Stages no trusted source marks as previews. A name like `pr-12` or `preview` is not enough.'],
  run: ({ snapshot }) => {
    if (!snapshot.preview) return [];
    return snapshot.databases
      .filter((database) => database.deletionProtection)
      .map((database) =>
        investigation({
          rule: previewDatabaseDeletionProtection,
          snapshot,
          resourceName: database.resourceName,
          resourceType: 'relational-database',
          title: `The database ${database.resourceName} is protected from deletion, so deleting this preview fails.`,
          evidence: {
            windowDays: 0,
            coverage: 1,
            facts: { deletionProtection: true },
            summary: `${snapshot.stage} is a pull-request preview, and its database ${database.resourceName} has deletion protection on.`
          },
          risk: 'needs-approval',
          warnings: ['Check that no guardrail or team rule requires the protection before you turn it off.']
        })
      );
  }
};
