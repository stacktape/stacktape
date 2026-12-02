import { ROOT_VOLUME_GB } from '@stacktape/config/instance-footprint';
import type { CostLine } from './findings';
import { planSleep, unstoppableServiceReason } from './sleep-plan';
import {
  COUNTED_METRICS,
  HOURS_PER_MONTH,
  metricKey,
  metricSubjects,
  products,
  type MetricName,
  type MetricSeries,
  type StageSnapshot
} from './snapshot';

const GIB = 1024 ** 3;

export type PricedStage = {
  lines: CostLine[];
  /** The ids of lines the stage has but that could not be priced, so a change to them has no figure. */
  missingLineIds: string[];
  /** What could not be priced, in plain words. None of it is in a total. */
  notPriced: string[];
  /**
   * Price products the stage runs on that the price snapshot has no price for. While this is not empty, the stage's
   * cost is unknown: a total would leave out something that bills.
   */
  missingPrices: string[];
};

export const lineCostUsd = (line: CostLine) => line.quantityPerMonth * line.unitPriceUsd;

export const seriesOf = (snapshot: StageSnapshot, subject: string, metric: MetricName): MetricSeries | undefined =>
  snapshot.metrics[metricKey(subject, metric)];

/** Values from the hour that contains `since` on. Without `since`, the whole window. */
export const valuesSince = (series: MetricSeries | undefined, since?: string | null): Array<number | null> => {
  if (!series) return [];
  if (!since) return series.values;
  const first = Math.max(0, Math.floor((Date.parse(since) - Date.parse(series.start)) / (series.periodSeconds * 1000)));
  return series.values.slice(first);
};

/**
 * The share of hours from `since` on with a datapoint. A series that was not read completely has none: it is absent
 * from the snapshot, and its coverage is 0. Counted metrics (requests, bytes) of a series read completely have no gaps:
 * an hour without a datapoint had nothing to count.
 */
export const coverageSince = (series: MetricSeries | undefined, metric: MetricName, since?: string | null): number => {
  const values = valuesSince(series, since);
  if (!values.length) return 0;
  if (COUNTED_METRICS.has(metric)) return 1;
  return values.filter((value) => value !== null).length / values.length;
};

export const maxOf = (series: MetricSeries | undefined, since?: string | null): number | null => {
  const values = valuesSince(series, since).filter((value): value is number => value !== null);
  return values.length ? Math.max(...values) : null;
};

export const minOf = (series: MetricSeries | undefined, since?: string | null): number | null => {
  const values = valuesSince(series, since).filter((value): value is number => value !== null);
  return values.length ? Math.min(...values) : null;
};

/**
 * A counted metric's total from `since` on, projected to a month. Null when the series was not read completely, so a
 * caller never mistakes an unreadable meter for an idle one.
 */
export const monthlyTotalOf = (series: MetricSeries | undefined, since?: string | null): number | null => {
  const values = valuesSince(series, since);
  if (!series || !values.length) return null;
  const total = values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  return (total * HOURS_PER_MONTH) / values.length;
};

/**
 * `planSleep` (the plan a deploy writes) on the stage's resources: what a sleep with these `connectTo` and `keepAwake`
 * stops and what it keeps running. A service that is not on Fargate with rolling updates keeps running.
 */
export const planSleepOf = (
  snapshot: StageSnapshot,
  connections: NonNullable<StageSnapshot['connections']>,
  whenIdle?: boolean
) => {
  const owners = [...new Set(snapshot.containerServices.map((service) => service.resourceName))];
  const servicesOf = (name: string) => snapshot.containerServices.filter((service) => service.resourceName === name);
  return planSleep({
    connectTo: connections.connectTo,
    keepAwake: connections.keepAwake,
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
    nat: snapshot.natInstances.length ? 'instances' : snapshot.natGateways.length ? 'gateways' : 'none',
    ...(whenIdle ? { whenIdle } : {})
  });
};

/**
 * The share of the month each database's instances run under the stage's own sleep, by resource name: 1 when the
 * stage does not sleep or its sleep keeps the database running; the awake share of `awakeHours` when its sleep stops
 * the database; null when the stage sleeps but how long the database runs cannot be told (sleep by hand or `whenIdle`
 * only, or a deployed config the scan could not read). With `whenIdle` and `awakeHours`, the database runs at least
 * the awake share, so a saving priced on it is never more than the real one. Storage bills all month either way.
 */
export const databaseAwakeShares = (snapshot: StageSnapshot): Map<string, number | null> => {
  const shares = new Map<string, number | null>();
  if (!snapshot.sleepConfigured) return shares;
  const existing = snapshot.existingSleep;
  if (!existing || !snapshot.connections) {
    for (const database of snapshot.databases) shares.set(database.resourceName, null);
    return shares;
  }
  const plan = planSleepOf(snapshot, snapshot.connections, existing.whenIdle);
  const stopped = new Set(plan.databases.map(({ resourceName }) => resourceName));
  for (const database of snapshot.databases) {
    shares.set(
      database.resourceName,
      stopped.has(database.resourceName) && !database.cannotStop ? existing.awakeShare : 1
    );
  }
  return shares;
};

/**
 * The stage as cost lines at the snapshot's regional list prices. Running capacity and stored data bill with zero
 * traffic; observed usage (NAT data, function time and requests, log ingestion) depends on use and is projected from
 * the window. Rules price their changes against these lines; `./scenario` reprices them.
 */
export const stageCostLines = (snapshot: StageSnapshot): PricedStage => {
  const lines: CostLine[] = [];
  const notPriced: string[] = [];
  const missingPrices = new Set<string>();
  const missingLineIds: string[] = [];
  const add = (line: Omit<CostLine, 'unitPriceUsd' | 'unit'>, what: string) => {
    const price = snapshot.prices[line.productName];
    if (!price) {
      notPriced.push(`${what}: no price in the price list`);
      missingPrices.add(line.productName);
      missingLineIds.push(line.id);
      return;
    }
    lines.push({ ...line, unit: price.unit, unitPriceUsd: price.unitPriceUsd });
  };
  const unknownUsage = (what: string) => {
    notPriced.push(what);
  };

  for (const service of snapshot.containerServices) {
    const name = service.resourceName;
    if (service.capacity === 'ec2') {
      for (const { instanceType, count } of service.ec2?.instances ?? []) {
        add(
          {
            id: `${name}:ec2:${instanceType}`,
            resourceName: name,
            label: `${count} × ${instanceType} instance${count === 1 ? '' : 's'} of ${name}`,
            productName: products.ec2Instance(instanceType),
            quantityPerMonth: count * HOURS_PER_MONTH,
            billsWithZeroTraffic: true
          },
          `${instanceType} instances of ${name}`
        );
      }
      continue;
    }
    if (service.capacity === 'fargate-spot') {
      unknownUsage(`${name} runs on Fargate Spot, whose prices change with demand and are not in AWS's price list`);
      continue;
    }
    if (service.cpuVcpu === null || service.memoryMiB === null) continue;
    // A scaling service always runs its minimum; tasks above it depend on load, which the scan does not measure.
    const tasks = service.autoscaling ? service.minCount : service.desiredCount;
    if (tasks === null) {
      unknownUsage(`tasks of ${name}: its scaling minimum could not be read`);
      continue;
    }
    if (service.autoscaling) unknownUsage(`tasks of ${name} above its minimum of ${tasks}, which depend on load`);
    if (tasks === 0) continue;
    const taskHours = tasks * HOURS_PER_MONTH;
    add(
      {
        id: `${name}:fargate-vcpu`,
        resourceName: name,
        label: `vCPU of ${name} (${tasks} × ${service.cpuVcpu} vCPU)`,
        productName: products.fargateCpu(service.architecture),
        quantityPerMonth: service.cpuVcpu * taskHours,
        billsWithZeroTraffic: true
      },
      `vCPU of ${name}`
    );
    add(
      {
        id: `${name}:fargate-memory`,
        resourceName: name,
        label: `memory of ${name} (${tasks} × ${service.memoryMiB / 1024} GB)`,
        productName: products.fargateMemory(service.architecture),
        quantityPerMonth: (service.memoryMiB / 1024) * taskHours,
        billsWithZeroTraffic: true
      },
      `memory of ${name}`
    );
    if (service.publicIp) {
      add(
        {
          id: `${name}:public-ip`,
          resourceName: name,
          label: `public IPv4 addresses of ${name}'s tasks`,
          productName: products.publicIpv4(),
          quantityPerMonth: taskHours,
          billsWithZeroTraffic: true
        },
        `public IPv4 addresses of ${name}`
      );
    }
    // Behind an HTTP API, each running task is registered in Cloud Map. Service Connect's registrations are free.
    if (service.serviceDiscovery === 'cloud-map') {
      add(
        {
          id: `${name}:cloud-map`,
          resourceName: name,
          label: `Cloud Map registrations of ${name}'s ${tasks} task${tasks === 1 ? '' : 's'}`,
          productName: products.cloudMapRegistration(),
          quantityPerMonth: tasks,
          billsWithZeroTraffic: true
        },
        `Cloud Map registrations of ${name}`
      );
      unknownUsage(`Cloud Map discovery calls of ${name}, which depend on use`);
    }
  }
  if (snapshot.containerServices.some((service) => service.serviceDiscovery)) {
    add(
      {
        id: SERVICE_DISCOVERY_ZONE_LINE_ID,
        label: 'Route 53 hosted zone of the private namespace the services find each other in',
        productName: products.hostedZone(),
        quantityPerMonth: 1,
        billsWithZeroTraffic: true
      },
      'hosted zone of the service discovery namespace'
    );
  }

  const awakeShares = databaseAwakeShares(snapshot);
  for (const database of snapshot.databases) {
    const name = database.resourceName;
    const ioOptimized = database.auroraStorage === 'io-optimized';
    // The stage's own sleep stops the instances outside its awake hours; their storage bills all month.
    const awakeShare = awakeShares.get(name) ?? 1;
    const awakeHours = HOURS_PER_MONTH * awakeShare;
    const asleep =
      awakeShare < 1 ? `, running about ${Math.round(awakeHours)} hours a month under the stage's sleep` : '';
    for (const instance of database.instances) {
      if (instance.instanceClass === 'db.serverless') continue;
      const standby = instance.multiAz ? ' with a standby in a second zone' : '';
      add(
        {
          id: databaseInstanceLineId(name, instance.identifier),
          resourceName: name,
          label: `${instance.instanceClass} ${instance.role === 'replica' ? 'read replica' : instance.role === 'reader' ? 'reader' : 'instance'} of ${name}${standby}${ioOptimized ? ' (I/O-Optimized)' : ''}${asleep}`,
          productName: ioOptimized
            ? products.databaseInstanceIoOptimized(instance.instanceClass, database.engineType)
            : products.databaseInstance(instance.instanceClass, database.engineType, instance.multiAz),
          quantityPerMonth: awakeHours,
          billsWithZeroTraffic: true,
          ...(awakeShare < 1 ? { sleepShare: awakeShare } : {})
        },
        `${instance.instanceClass} instance of ${name}`
      );
      if (instance.storage) {
        const storageProduct = products.databaseStorage(instance.storage.type, database.engineType, instance.multiAz);
        if (!storageProduct) {
          unknownUsage(`${instance.storage.type} storage of ${name}: this storage type is not in the price list`);
          missingPrices.add(`RDS ${instance.storage.type} storage`);
        } else {
          add(
            {
              id: databaseStorageLineId(name, instance.identifier),
              resourceName: name,
              label: `${instance.storage.gib} GB ${instance.storage.type} storage of ${name}${standby}`,
              productName: storageProduct,
              quantityPerMonth: instance.storage.gib,
              billsWithZeroTraffic: true
            },
            `storage of ${name}`
          );
        }
      }
    }
    if (database.kind !== 'rds')
      unknownUsage(
        `Aurora storage${ioOptimized ? '' : ' and I/O'} of ${name}, which depend${ioOptimized ? 's' : ''} on the data`
      );
    if (database.serverlessV2) {
      const serverlessInstances = database.instances.filter((instance) => instance.instanceClass === 'db.serverless');
      if (database.serverlessV2.minAcu > 0 && serverlessInstances.length) {
        add(
          {
            id: serverlessMinimumLineId(name),
            resourceName: name,
            label: `minimum capacity of ${name} (${serverlessInstances.length} × ${database.serverlessV2.minAcu} ACU)${ioOptimized ? ' (I/O-Optimized)' : ''}`,
            productName: ioOptimized
              ? products.serverlessV2AcuIoOptimized(database.engineType)
              : products.serverlessV2Acu(database.engineType),
            quantityPerMonth: database.serverlessV2.minAcu * serverlessInstances.length * awakeHours,
            billsWithZeroTraffic: true,
            ...(awakeShare < 1 ? { sleepShare: awakeShare } : {})
          },
          `minimum capacity of ${name}`
        );
      }
      unknownUsage(`Aurora capacity of ${name} above its minimum, which depends on use`);
    }
  }

  for (const gateway of snapshot.natGateways) {
    const id = gateway.natGatewayId;
    add(
      {
        id: natGatewayLineId(id),
        label: `NAT gateway ${id}`,
        productName: products.natGatewayHour(),
        quantityPerMonth: HOURS_PER_MONTH,
        billsWithZeroTraffic: true
      },
      `NAT gateway ${id}`
    );
    add(
      {
        id: natGatewayIpLineId(id),
        label: `public IPv4 address of NAT gateway ${id}`,
        productName: products.publicIpv4(),
        quantityPerMonth: HOURS_PER_MONTH,
        billsWithZeroTraffic: true
      },
      `public IPv4 address of NAT gateway ${id}`
    );
    const subject = metricSubjects.natGateway(id);
    const fromVpc = monthlyTotalOf(seriesOf(snapshot, subject, 'bytesFromVpc'), gateway.createdAt);
    const fromInternet = monthlyTotalOf(seriesOf(snapshot, subject, 'bytesFromInternet'), gateway.createdAt);
    if (fromVpc === null || fromInternet === null) {
      unknownUsage(`data processed by NAT gateway ${id}: its metrics could not be read`);
      continue;
    }
    const gb = (fromVpc + fromInternet) / GIB;
    add(
      {
        id: natGatewayDataLineId(id),
        label: `data through NAT gateway ${id} (${round(gb)} GB a month at the observed rate)`,
        productName: products.natGatewayData(),
        quantityPerMonth: gb,
        billsWithZeroTraffic: false
      },
      `data through NAT gateway ${id}`
    );
  }
  snapshot.natInstances.forEach((instance, index) => {
    add(
      {
        id: natInstanceLineId(index),
        label: `${instance.instanceType} NAT instance`,
        productName: products.ec2Instance(instance.instanceType),
        quantityPerMonth: HOURS_PER_MONTH,
        billsWithZeroTraffic: true
      },
      `${instance.instanceType} NAT instance`
    );
    add(
      {
        id: `${natInstanceLineId(index)}:public-ip`,
        label: 'public IPv4 address of the NAT instance',
        productName: products.publicIpv4(),
        quantityPerMonth: HOURS_PER_MONTH,
        billsWithZeroTraffic: true
      },
      'public IPv4 address of the NAT instance'
    );
    add(
      {
        id: `${natInstanceLineId(index)}:root-volume`,
        label: `${ROOT_VOLUME_GB} GB gp3 root volume of the NAT instance`,
        productName: products.ebsGp3Storage(),
        quantityPerMonth: ROOT_VOLUME_GB,
        billsWithZeroTraffic: true
      },
      'root volume of the NAT instance'
    );
  });

  for (const bastion of snapshot.bastions) {
    const name = bastion.resourceName;
    bastion.instanceTypes.forEach((instanceType, index) => {
      add(
        {
          id: bastionInstanceLineId(name, index),
          resourceName: name,
          label: `${instanceType} instance of the bastion ${name}`,
          productName: products.ec2Instance(instanceType),
          quantityPerMonth: HOURS_PER_MONTH,
          billsWithZeroTraffic: true
        },
        `${instanceType} instance of the bastion ${name}`
      );
      add(
        {
          id: `${bastionInstanceLineId(name, index)}:public-ip`,
          resourceName: name,
          label: `public IPv4 address of the bastion ${name}`,
          productName: products.publicIpv4(),
          quantityPerMonth: HOURS_PER_MONTH,
          billsWithZeroTraffic: true
        },
        `public IPv4 address of the bastion ${name}`
      );
      add(
        {
          id: `${bastionInstanceLineId(name, index)}:root-volume`,
          resourceName: name,
          label: `${ROOT_VOLUME_GB} GB gp3 root volume of the bastion ${name}`,
          productName: products.ebsGp3Storage(),
          quantityPerMonth: ROOT_VOLUME_GB,
          billsWithZeroTraffic: true
        },
        `root volume of the bastion ${name}`
      );
    });
  }

  for (const loadBalancer of snapshot.loadBalancers) {
    const owner = loadBalancer.resourceName ? ` of ${loadBalancer.resourceName}` : '';
    add(
      {
        id: loadBalancerLineId(loadBalancer.metricDimension),
        ...(loadBalancer.resourceName ? { resourceName: loadBalancer.resourceName } : {}),
        label: `${loadBalancer.kind} load balancer${owner}`,
        productName: products.loadBalancerHour(loadBalancer.kind),
        quantityPerMonth: HOURS_PER_MONTH,
        billsWithZeroTraffic: true
      },
      `load balancer${owner}`
    );
  }
  if (snapshot.loadBalancers.length) unknownUsage('load balancer capacity units, which depend on traffic');

  for (const fn of snapshot.functions) {
    const subject = metricSubjects.function(fn.functionName);
    const durationMs = monthlyTotalOf(seriesOf(snapshot, subject, 'durationMs'));
    const invocations = monthlyTotalOf(seriesOf(snapshot, subject, 'invocations'));
    if (durationMs === null || invocations === null) {
      unknownUsage(`compute time and requests of ${fn.resourceName}: its metrics could not be read`);
      continue;
    }
    if (durationMs > 0) {
      add(
        {
          id: functionLineId(fn.resourceName),
          resourceName: fn.resourceName,
          ...(fn.stacktapeOwn ? { stacktapeOwn: true as const } : {}),
          label: `compute time of ${fn.resourceName} at the observed rate`,
          productName: products.lambdaCompute(fn.architecture),
          quantityPerMonth: (durationMs / 1000) * (fn.memoryMiB / 1024),
          billsWithZeroTraffic: false
        },
        `compute time of ${fn.resourceName}`
      );
    }
    if (invocations > 0) {
      add(
        {
          id: `${fn.resourceName}:lambda-requests`,
          resourceName: fn.resourceName,
          ...(fn.stacktapeOwn ? { stacktapeOwn: true as const } : {}),
          label: `requests of ${fn.resourceName} at the observed rate`,
          productName: products.lambdaRequests(),
          quantityPerMonth: invocations,
          billsWithZeroTraffic: false
        },
        `requests of ${fn.resourceName}`
      );
    }
  }

  for (const logGroup of snapshot.logGroups) {
    const owner = logGroup.resourceName ?? logGroup.logGroupName;
    if (logGroup.logClass !== 'standard') {
      unknownUsage(`logs of ${owner} (infrequent access class)`);
      continue;
    }
    if (logGroup.storedBytes > 0) {
      add(
        {
          id: logStorageLineId(logGroup.logGroupName),
          ...(logGroup.resourceName ? { resourceName: logGroup.resourceName } : {}),
          ...(logGroup.stacktapeOwn ? { stacktapeOwn: true as const } : {}),
          label: `stored logs of ${owner}`,
          productName: products.logsStorage(),
          quantityPerMonth: logGroup.storedBytes / GIB,
          billsWithZeroTraffic: true
        },
        `stored logs of ${owner}`
      );
    }
    const incoming = monthlyTotalOf(
      seriesOf(snapshot, metricSubjects.logGroup(logGroup.logGroupName), 'incomingBytes')
    );
    if (incoming === null) {
      unknownUsage(`incoming logs of ${owner}: the metric could not be read`);
      continue;
    }
    if (incoming > 0) {
      add(
        {
          id: `log:${logGroup.logGroupName}:ingestion`,
          ...(logGroup.resourceName ? { resourceName: logGroup.resourceName } : {}),
          ...(logGroup.stacktapeOwn ? { stacktapeOwn: true as const } : {}),
          label: `incoming logs of ${owner} at the observed rate`,
          productName: products.logsIngestion(),
          quantityPerMonth: incoming / GIB,
          billsWithZeroTraffic: false
        },
        `incoming logs of ${owner}`
      );
    }
  }

  for (const resource of snapshot.notScanned) notPriced.push(`${resource.resourceName} (${resource.resourceType})`);
  return { lines, missingLineIds, notPriced, missingPrices: [...missingPrices].toSorted() };
};

export const databaseInstanceLineId = (resourceName: string, identifier: string) =>
  `${resourceName}:instance:${identifier}`;
export const databaseStorageLineId = (resourceName: string, identifier: string) =>
  `${resourceName}:storage:${identifier}`;
export const serverlessMinimumLineId = (resourceName: string) => `${resourceName}:minimum-acu`;
export const bastionInstanceLineId = (resourceName: string, index: number) => `${resourceName}:bastion:${index}`;
export const natGatewayLineId = (natGatewayId: string) => `nat:${natGatewayId}`;
export const natGatewayIpLineId = (natGatewayId: string) => `nat:${natGatewayId}:public-ip`;
export const natGatewayDataLineId = (natGatewayId: string) => `nat:${natGatewayId}:data`;
export const natInstanceLineId = (index: number) => `nat-instance:${index}`;
/** The stack's service discovery namespace: one hosted zone, whichever services use it. */
export const SERVICE_DISCOVERY_ZONE_LINE_ID = 'service-discovery:hosted-zone';
export const loadBalancerLineId = (metricDimension: string) => `lb:${metricDimension}`;
export const functionLineId = (resourceName: string) => `${resourceName}:lambda-compute`;
export const logStorageLineId = (logGroupName: string) => `log:${logGroupName}:storage`;

export const round = (value: number, digits = 1) => Math.round(value * 10 ** digits) / 10 ** digits;
