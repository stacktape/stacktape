import {
  coverageSince,
  databaseInstanceLineId,
  databaseStorageLineId,
  maxOf,
  minOf,
  round,
  seriesOf
} from '../cost-lines';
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
  usd,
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
  if (database.kind === 'aurora-serverless-v2' || !SUPPORTED_ENGINES.has(database.engineType)) return null;
  const [instance, ...others] = database.instances;
  if (!instance || others.length || instance.instanceClass === 'db.serverless') return null;
  return instance;
};

export const oversizedDatabase: CostRule = {
  id: 'oversized-database',
  version: 2,
  kind: 'investigate',
  reads:
    'hourly maximum CPU, lowest freeable memory and most connections of the instance (AWS/RDS), and RDS events of the last 14 days',
  minimumDays: MINIMUM_DAYS,
  minimumCoverage: MINIMUM_COVERAGE,
  prices: '',
  investigates:
    'The next smaller class of the same family would keep CPU under 60%, a quarter of its memory free and connections under half its default limit at the peaks seen. It never prices: whether the smaller class sustains the storage throughput and IOPS the database uses cannot be checked from the price list.',
  exclusions: [
    'Databases with read replicas or Aurora readers, and Serverless v2.',
    'Oracle and SQL Server.',
    'Instances whose class changed in the last 7 days, or whose RDS events could not be read completely.',
    'The smallest size of a family.'
  ],
  run: (context) => {
    const { snapshot } = context;
    const findings: Finding[] = [];
    for (const database of snapshot.databases) {
      const instance = singleInstance(database);
      if (!instance?.classSince) continue;
      const since = instance.classSince;
      const days = observedDays(snapshot, since);
      if (days < context.minimumDays) continue;
      const subject = metricSubjects.databaseInstance(instance.identifier);
      const cpu = seriesOf(snapshot, subject, 'cpuMaxPercent');
      const freeable = seriesOf(snapshot, subject, 'freeableMemoryMinBytes');
      const connections = seriesOf(snapshot, subject, 'connectionsMax');
      const coverage = Math.min(
        coverageSince(cpu, 'cpuMaxPercent', since),
        coverageSince(freeable, 'freeableMemoryMinBytes', since),
        coverageSince(connections, 'connectionsMax', since)
      );
      if (coverage < MINIMUM_COVERAGE) continue;
      const peakCpu = maxOf(cpu, since);
      const lowestFreeBytes = minOf(freeable, since);
      const peakConnections = maxOf(connections, since);
      const current =
        snapshot.prices[products.databaseInstance(instance.instanceClass, database.engineType, instance.multiAz)];
      const smaller = smallerDatabaseClass(instance.instanceClass);
      const target = smaller
        ? snapshot.prices[products.databaseInstance(smaller, database.engineType, instance.multiAz)]
        : undefined;
      if (peakCpu === null || lowestFreeBytes === null || peakConnections === null) continue;
      if (!smaller || !current?.memoryGib || !current.vcpu || !target?.memoryGib || !target.vcpu) continue;
      const usedGib = current.memoryGib - lowestFreeBytes / GIB;
      const maxConnections = defaultMaxConnections(database.engineType, target.memoryGib);
      const fits =
        (peakCpu * current.vcpu) / target.vcpu <= CPU_HEADROOM * 100 &&
        (target.memoryGib - usedGib) / target.memoryGib >= FREE_MEMORY_SHARE &&
        maxConnections !== null &&
        peakConnections <= maxConnections * CONNECTION_HEADROOM;
      if (!fits) continue;
      const differenceUsd = (current.unitPriceUsd - target.unitPriceUsd) * 730;
      const autoResizeExample = { smallest: smaller, largest: instance.instanceClass };
      const autoResize =
        context.supportsOption({ resourceType: 'relational-database', example: { autoResize: autoResizeExample } }) ||
        context.supportsOption({
          resourceType: 'relational-database',
          example: { engine: { type: database.engineType, properties: { autoResize: autoResizeExample } } }
        });
      findings.push(
        investigation({
          rule: oversizedDatabase,
          snapshot,
          resourceName: database.resourceName,
          resourceType: 'relational-database',
          physicalResourceId: instance.identifier,
          title: `The database ${database.resourceName} may fit on ${smaller} instead of ${instance.instanceClass}.`,
          evidence: {
            windowDays: round(days, 1),
            coverage,
            facts: {
              instanceClass: instance.instanceClass,
              smallerInstanceClass: smaller,
              peakCpuPercent: round(peakCpu, 1),
              memoryGib: current.memoryGib,
              smallerMemoryGib: target.memoryGib,
              lowestFreeableMemoryGib: round(lowestFreeBytes / GIB, 2),
              peakConnections: Math.round(peakConnections),
              listPriceDifferenceUsdPerMonth: round(differenceUsd, 2)
            },
            summary: `In ${Math.round(days)} days at this class, ${database.resourceName} peaked at ${percent(peakCpu)} CPU and ${Math.round(peakConnections)} connections, and kept at least ${round(lowestFreeBytes / GIB, 1)} of its ${current.memoryGib} GB memory free. ${smaller} has ${target.memoryGib} GB and lists ${usd(differenceUsd)} a month lower. Its storage throughput and IOPS limits were not checked.`
          },
          risk: 'needs-approval',
          warnings: [
            'Check that the smaller class sustains the database’s storage throughput and IOPS at its busiest; a class with half the memory often has a lower storage bandwidth too.',
            'Changing the instance class restarts the database. A plain resize takes about two minutes without connections.',
            ...(autoResize
              ? ['With `autoResize: { smallest, largest }`, Stacktape keeps the size right within the bounds you set.']
              : [])
          ]
        })
      );
    }
    return findings;
  }
};

/** Peak CPU above this means the instance is busy enough that Serverless v2 is unlikely to be cheaper. */
const SERVERLESS_CANDIDATE_PEAK_CPU = 50;

export const auroraServerlessV2Candidate: CostRule = {
  id: 'aurora-serverless-v2-candidate',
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
  run: ({ snapshot, minimumDays }) => {
    const findings: Finding[] = [];
    for (const database of snapshot.databases) {
      if (database.kind !== 'aurora' || database.auroraStorage !== 'standard') continue;
      const instance = singleInstance(database);
      if (!instance?.classSince || observedDays(snapshot, instance.classSince) < minimumDays) continue;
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

export const nonProductionMultiAzDatabase: CostRule = {
  id: 'non-production-multi-az-database',
  version: 2,
  kind: 'change',
  reads: 'the instance’s Multi-AZ setting and storage, Single-AZ and Multi-AZ list prices, and the stage type',
  minimumDays: 0,
  minimumCoverage: 0,
  prices:
    'A plain RDS instance with a standby on a stage that is positively non-production, when both the Multi-AZ and the Single-AZ rates of its instance and storage are in the price list.',
  investigates: 'Never.',
  exclusions: [
    'Stages that are not positively non-production, or whose stage type could not be read.',
    'Aurora, where the standby is a separate reader.',
    'Storage types without both rates in the price list.'
  ],
  run: (context) => {
    const { snapshot } = context;
    if (!isNonProduction(snapshot)) return [];
    const findings: Finding[] = [];
    for (const database of snapshot.databases) {
      if (database.kind !== 'rds') continue;
      const option = {
        resourceType: 'relational-database',
        example: { engine: { type: database.engineType, properties: { primaryInstance: { multiAz: false } } } }
      };
      if (!context.supportsOption(option)) continue;
      const instance = database.instances.find((candidate) => candidate.role === 'standalone' && candidate.multiAz);
      if (!instance) continue;
      const name = database.resourceName;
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
        title: `Turn off the standby of the database ${name} on this non-production stage.`,
        evidence: {
          windowDays: 0,
          coverage: 1,
          facts: { instanceClass: instance.instanceClass, multiAz: true },
          summary: `${name} keeps a standby instance in a second zone, billed at the Multi-AZ rates of its instance and storage. The stage is non-production: ${stageTypeReason(snapshot)}.`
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
