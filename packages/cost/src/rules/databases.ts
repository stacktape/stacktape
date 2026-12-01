import { coverageSince, databaseInstanceLineId, maxOf, minOf, round, seriesOf } from '../cost-lines';
import type { CostEffect, Finding } from '../findings';
import {
  metricSubjects,
  products,
  smallerDatabaseClass,
  type DatabaseFacts,
  type DatabaseInstanceFacts
} from '../snapshot';
import {
  investigation,
  isNonProduction,
  observedDays,
  percent,
  pricedChange,
  resourcePath,
  stageTypeReason,
  unpricedChange,
  type CostRule
} from './rule';

const MINIMUM_DAYS = 7;
const MINIMUM_COVERAGE = 0.8;
/** Peak CPU the smaller class may reach. */
const CPU_HEADROOM = 0.6;
/** Share of the smaller class's memory that must stay free at the lowest point seen. */
const FREE_MEMORY_SHARE = 0.25;
/** Share of the smaller class's default connection limit the peak may use. */
const CONNECTION_HEADROOM = 0.5;
const GIB = 1024 ** 3;

/**
 * The engines' default `max_connections`, which follows the instance's memory: PostgreSQL
 * `LEAST(DBInstanceClassMemory/9531392, 5000)`, MySQL and MariaDB `DBInstanceClassMemory/12582880`.
 */
const defaultMaxConnections = (engineType: string, memoryGib: number) => {
  const bytes = memoryGib * GIB;
  if (engineType.includes('postgres')) return Math.min(Math.floor(bytes / 9_531_392), 5000);
  if (engineType.includes('mysql') || engineType === 'mariadb') return Math.floor(bytes / 12_582_880);
  return null;
};

const SUPPORTED_ENGINES = new Set(['postgres', 'mysql', 'mariadb', 'aurora-postgresql', 'aurora-mysql']);

/** The one provisioned instance a size rule may look at: no replicas, readers or Serverless v2 instances. */
const singleInstance = (database: DatabaseFacts): DatabaseInstanceFacts | null => {
  if (database.kind === 'aurora-serverless-v2' || database.hasReplicas) return null;
  if (!SUPPORTED_ENGINES.has(database.engineType)) return null;
  const [instance, ...others] = database.instances;
  if (!instance || others.length || instance.instanceClass === 'db.serverless') return null;
  return instance;
};

const instanceSizePath = (database: DatabaseFacts) =>
  database.kind === 'rds'
    ? resourcePath(database.resourceName, 'engine', 'properties', 'primaryInstance', 'instanceSize')
    : resourcePath(database.resourceName, 'engine', 'properties', 'instances', 0, 'instanceSize');

export const oversizedDatabase: CostRule = {
  id: 'oversized-database',
  version: 1,
  kind: 'change',
  reads: 'hourly maximum CPU, lowest freeable memory and most connections of the instance (AWS/RDS)',
  minimumDays: MINIMUM_DAYS,
  minimumCoverage: MINIMUM_COVERAGE,
  exclusions: [
    'Databases with read replicas or Aurora readers, and Serverless v2.',
    'Oracle and SQL Server.',
    'Instances whose class changed less than 7 days ago.',
    'The smallest size of a family.'
  ],
  run: (context) => {
    const { snapshot } = context;
    const findings: Finding[] = [];
    for (const database of snapshot.databases) {
      const instance = singleInstance(database);
      if (!instance) continue;
      const days = observedDays(snapshot, instance.classSince);
      if (days < context.minimumDays) continue;
      const subject = metricSubjects.databaseInstance(instance.identifier);
      const cpu = seriesOf(snapshot, subject, 'cpuMaxPercent');
      const freeable = seriesOf(snapshot, subject, 'freeableMemoryMinBytes');
      const connections = seriesOf(snapshot, subject, 'connectionsMax');
      const since = instance.classSince;
      const coverage = Math.min(
        coverageSince(cpu, since),
        coverageSince(freeable, since),
        coverageSince(connections, since)
      );
      if (coverage < MINIMUM_COVERAGE) continue;
      const peakCpu = maxOf(cpu, since);
      const lowestFreeBytes = minOf(freeable, since);
      const peakConnections = maxOf(connections, since);
      const current = snapshot.prices[products.databaseInstance(instance.instanceClass, database.engineType)];
      if (peakCpu === null || lowestFreeBytes === null || peakConnections === null) continue;
      if (!current?.memoryGib || !current.vcpu) continue;
      const usedGib = current.memoryGib - lowestFreeBytes / GIB;

      // The smallest of up to two smaller classes that still fits what was seen.
      let target: { instanceClass: string; vcpu: number; memoryGib: number; unitPriceUsd: number } | null = null;
      let candidate = smallerDatabaseClass(instance.instanceClass);
      for (let step = 0; step < 2 && candidate; step++) {
        const price = snapshot.prices[products.databaseInstance(candidate, database.engineType)];
        if (!price?.memoryGib || !price.vcpu) break;
        const projectedCpu = (peakCpu * current.vcpu) / price.vcpu;
        const projectedFreeShare = (price.memoryGib - usedGib) / price.memoryGib;
        const maxConnections = defaultMaxConnections(database.engineType, price.memoryGib);
        const fits =
          projectedCpu <= CPU_HEADROOM * 100 &&
          projectedFreeShare >= FREE_MEMORY_SHARE &&
          maxConnections !== null &&
          peakConnections <= maxConnections * CONNECTION_HEADROOM;
        if (!fits) break;
        target = {
          instanceClass: candidate,
          vcpu: price.vcpu,
          memoryGib: price.memoryGib,
          unitPriceUsd: price.unitPriceUsd
        };
        candidate = smallerDatabaseClass(candidate);
      }
      if (!target) continue;

      const name = database.resourceName;
      const effects: CostEffect[] = [
        {
          kind: 'set-unit-price',
          lineId: databaseInstanceLineId(name, instance.identifier),
          unitPriceUsd: target.unitPriceUsd,
          productName: products.databaseInstance(target.instanceClass, database.engineType)
        }
      ];
      const finding = pricedChange({
        rule: oversizedDatabase,
        snapshot,
        context,
        resourceName: name,
        resourceType: 'relational-database',
        physicalResourceId: instance.identifier,
        title: `Run the database ${name} on ${target.instanceClass} instead of ${instance.instanceClass}.`,
        evidence: {
          windowDays: round(days, 1),
          coverage,
          facts: {
            instanceClass: instance.instanceClass,
            targetInstanceClass: target.instanceClass,
            peakCpuPercent: round(peakCpu, 1),
            memoryGib: current.memoryGib,
            targetMemoryGib: target.memoryGib,
            lowestFreeableMemoryGib: round(lowestFreeBytes / GIB, 2),
            peakConnections: Math.round(peakConnections)
          },
          summary: `In ${Math.round(days)} days ${name} peaked at ${percent(peakCpu)} CPU and ${Math.round(peakConnections)} connections, and never had less than ${round(lowestFreeBytes / GIB, 1)} of its ${current.memoryGib} GB memory free. ${target.instanceClass} has ${target.memoryGib} GB.`
        },
        risk: 'needs-approval',
        warnings: [
          'Changing the instance class restarts the database. A plain resize takes about two minutes without connections.',
          'Less memory means a smaller cache: queries that read a lot of data can get slower.',
          'With `autoResize: { smallest, largest }`, Stacktape keeps the size right within the bounds you set.'
        ],
        edits: [
          {
            resourceName: name,
            path: instanceSizePath(database),
            expect: [{ state: 'present', value: instance.instanceClass }],
            set: { state: 'present', value: target.instanceClass },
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

/** Peak CPU above this means the instance is busy enough that Serverless v2 is unlikely to be cheaper. */
const SERVERLESS_CANDIDATE_PEAK_CPU = 50;

export const auroraServerlessV2Candidate: CostRule = {
  id: 'aurora-serverless-v2-candidate',
  version: 1,
  kind: 'investigate',
  reads: 'the instance and Serverless v2 capacity prices, and hourly maximum CPU of the instance',
  minimumDays: MINIMUM_DAYS,
  minimumCoverage: MINIMUM_COVERAGE,
  exclusions: ['Clusters with more than one instance.', 'Instances whose CPU peaked at 50% or more.'],
  run: ({ snapshot, minimumDays }) => {
    const findings: Finding[] = [];
    for (const database of snapshot.databases) {
      if (database.kind !== 'aurora') continue;
      const instance = singleInstance(database);
      if (!instance || observedDays(snapshot, instance.classSince) < minimumDays) continue;
      const cpu = seriesOf(snapshot, metricSubjects.databaseInstance(instance.identifier), 'cpuMaxPercent');
      const coverage = coverageSince(cpu, instance.classSince);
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
            'Moving to Serverless v2 changes the engine type in the config; test it on a non-production stage first.'
          ]
        })
      );
    }
    return findings;
  }
};

export const nonProductionMultiAzDatabase: CostRule = {
  id: 'non-production-multi-az-database',
  version: 1,
  kind: 'change',
  reads: 'the instance’s Multi-AZ setting',
  minimumDays: 0,
  minimumCoverage: 0,
  exclusions: ['Stages that are not positively non-production.', 'Aurora, where the standby is a separate reader.'],
  run: (context) => {
    const { snapshot } = context;
    if (!isNonProduction(snapshot)) return [];
    const findings: Finding[] = [];
    for (const database of snapshot.databases) {
      if (database.kind !== 'rds') continue;
      const instance = database.instances.find((candidate) => candidate.role === 'standalone' && candidate.multiAz);
      if (!instance) continue;
      const name = database.resourceName;
      const effects: CostEffect[] = [
        { kind: 'scale-quantity', lineId: databaseInstanceLineId(name, instance.identifier), factor: 0.5 },
        ...(database.storageGib !== null
          ? [{ kind: 'scale-quantity' as const, lineId: `${name}:storage`, factor: 0.5 }]
          : [])
      ];
      const finding = pricedChange({
        rule: nonProductionMultiAzDatabase,
        snapshot,
        context,
        resourceName: name,
        resourceType: 'relational-database',
        physicalResourceId: instance.identifier,
        title: `Turn off the standby of the database ${name} on this non-production stage.`,
        evidence: {
          windowDays: 0,
          coverage: 1,
          facts: { instanceClass: instance.instanceClass, multiAz: true },
          summary: `${name} keeps a standby instance in a second zone, which doubles its instance and storage cost. The stage is non-production: ${stageTypeReason(snapshot)}.`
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

/** `pr-12`, `pr12`, `preview`, `preview-login`: a name with a preview word. */
export const isPreviewStageName = (stage: string) =>
  stage
    .toLowerCase()
    .split(/[-_.]/)
    .map((token) => token.replace(/(?<=[a-z])\d+$/, ''))
    .some((token) => token === 'pr' || token === 'preview');

export const previewDatabaseDeletionProtection: CostRule = {
  id: 'preview-database-deletion-protection',
  version: 1,
  kind: 'change',
  reads: 'the database’s deletion protection',
  minimumDays: 0,
  minimumCoverage: 0,
  exclusions: ['Stages without a preview word in their name (`pr-12`, `preview`).'],
  run: ({ snapshot }) => {
    if (!isPreviewStageName(snapshot.stage) || !isNonProduction(snapshot)) return [];
    return snapshot.databases
      .filter((database) => database.deletionProtection)
      .map((database) =>
        unpricedChange({
          rule: previewDatabaseDeletionProtection,
          snapshot,
          resourceName: database.resourceName,
          resourceType: 'relational-database',
          title: `The database ${database.resourceName} is protected from deletion, so deleting this preview fails and it keeps billing.`,
          evidence: {
            windowDays: 0,
            coverage: 1,
            facts: { deletionProtection: true },
            summary: `${snapshot.stage} looks like a preview stage, and its database ${database.resourceName} has deletion protection on.`
          },
          risk: 'non-production',
          warnings: [],
          edits: [
            {
              resourceName: database.resourceName,
              path: resourcePath(database.resourceName, 'deletionProtection'),
              expect: [{ state: 'present', value: true }],
              set: { state: 'present', value: false },
              stageScoped: true
            }
          ]
        })
      );
  }
};
