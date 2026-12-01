import type { CostLine } from './findings';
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
  /** What could not be priced, in plain words. Each one is missing from the totals. */
  notPriced: string[];
  /** Price products the snapshot had no price for. */
  missingPrices: string[];
};

export const lineCostUsd = (line: CostLine) => line.quantityPerMonth * line.unitPriceUsd;

export const seriesOf = (snapshot: StageSnapshot, subject: string, metric: MetricName): MetricSeries | undefined =>
  snapshot.metrics[metricKey(subject, metric)];

/** The share of the window with a datapoint. Counted metrics (requests, bytes) are complete once read. */
export const coverageOf = (series: MetricSeries | undefined, metric: MetricName): number => {
  if (!series || !series.values.length) return 0;
  if (COUNTED_METRICS.has(metric)) return 1;
  return series.values.filter((value) => value !== null).length / series.values.length;
};

/** Coverage of a utilization series from `since` on: the hours with a datapoint, as a share of those hours. */
export const coverageSince = (series: MetricSeries | undefined, since: string): number => {
  const values = valuesSince(series, since);
  return values.length ? values.filter((value) => value !== null).length / values.length : 0;
};

export const maxOf = (series: MetricSeries | undefined, since?: string): number | null => {
  const values = valuesSince(series, since).filter((value): value is number => value !== null);
  return values.length ? Math.max(...values) : null;
};

export const minOf = (series: MetricSeries | undefined, since?: string): number | null => {
  const values = valuesSince(series, since).filter((value): value is number => value !== null);
  return values.length ? Math.min(...values) : null;
};

/** A counted metric's total over the window (missing hours count as zero), scaled to a month. */
export const monthlyTotalOf = (series: MetricSeries | undefined): number | null => {
  if (!series || !series.values.length) return null;
  const total = series.values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  return (total * HOURS_PER_MONTH) / series.values.length;
};

/** Values from the hour that contains `since` on. Without `since`, the whole window. */
export const valuesSince = (series: MetricSeries | undefined, since?: string): Array<number | null> => {
  if (!series) return [];
  if (!since) return series.values;
  const first = Math.max(0, Math.floor((Date.parse(since) - Date.parse(series.start)) / (series.periodSeconds * 1000)));
  return series.values.slice(first);
};

/**
 * The stage as cost lines at the snapshot's regional list prices. Running capacity and stored data bill with zero
 * traffic; observed usage (NAT data, function time, log ingestion) depends on use and is projected from the window.
 */
export const stageCostLines = (snapshot: StageSnapshot): PricedStage => {
  const lines: CostLine[] = [];
  const notPriced: string[] = [];
  const missingPrices = new Set<string>();
  const add = (line: Omit<CostLine, 'unitPriceUsd' | 'unit'>, what: string) => {
    const price = snapshot.prices[line.productName];
    if (!price) {
      notPriced.push(what);
      missingPrices.add(line.productName);
      return;
    }
    lines.push({ ...line, unit: price.unit, unitPriceUsd: price.unitPriceUsd });
  };

  for (const service of snapshot.containerServices) {
    const name = service.resourceName;
    if (service.capacity === 'ec2') {
      const instanceType = service.ec2?.instanceTypes[0];
      if (!instanceType || !service.ec2?.instanceCount) continue;
      add(
        {
          id: `${name}:ec2-instances`,
          resourceName: name,
          label: `${service.ec2.instanceCount} × ${instanceType} instance of ${name}`,
          productName: products.ec2Instance(instanceType),
          quantityPerMonth: service.ec2.instanceCount * HOURS_PER_MONTH,
          billsWithZeroTraffic: true
        },
        `EC2 instances of ${name}`
      );
      continue;
    }
    if (service.capacity === 'fargate-spot') {
      notPriced.push(`${name} runs on Fargate Spot, whose prices change with demand and are not in AWS's price list`);
      continue;
    }
    if (service.cpuVcpu === null || service.memoryMiB === null) continue;
    const taskHours = service.desiredCount * HOURS_PER_MONTH;
    add(
      {
        id: `${name}:fargate-vcpu`,
        resourceName: name,
        label: `vCPU of ${name} (${service.desiredCount} × ${service.cpuVcpu} vCPU)`,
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
        label: `memory of ${name} (${service.desiredCount} × ${service.memoryMiB / 1024} GB)`,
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
  }

  for (const database of snapshot.databases) {
    const name = database.resourceName;
    for (const instance of database.instances) {
      if (instance.instanceClass === 'db.serverless') continue;
      add(
        {
          id: databaseInstanceLineId(name, instance.identifier),
          resourceName: name,
          label: `${instance.instanceClass} instance of ${name}${instance.multiAz ? ' with a standby in a second zone' : ''}`,
          productName: products.databaseInstance(instance.instanceClass, database.engineType),
          // A Multi-AZ instance bills its standby too.
          quantityPerMonth: HOURS_PER_MONTH * (instance.multiAz ? 2 : 1),
          billsWithZeroTraffic: true
        },
        `${instance.instanceClass} instance of ${name}`
      );
    }
    if (database.storageGib !== null) {
      const multiAz = database.instances.some((instance) => instance.multiAz);
      add(
        {
          id: `${name}:storage`,
          resourceName: name,
          label: `${database.storageGib} GB storage of ${name}${multiAz ? ', twice for the standby' : ''}`,
          productName: products.databaseStorage(database.engineType),
          quantityPerMonth: database.storageGib * (multiAz ? 2 : 1),
          billsWithZeroTraffic: true
        },
        `storage of ${name}`
      );
    } else if (database.kind !== 'rds') {
      notPriced.push(`Aurora storage and I/O of ${name}, which depend on the data`);
    }
    if (database.serverlessV2) {
      const serverlessInstances = database.instances.filter((instance) => instance.instanceClass === 'db.serverless');
      if (database.serverlessV2.minAcu > 0) {
        add(
          {
            id: `${name}:minimum-acu`,
            resourceName: name,
            label: `minimum capacity of ${name} (${serverlessInstances.length} × ${database.serverlessV2.minAcu} ACU)`,
            productName: products.serverlessV2Acu(database.engineType),
            quantityPerMonth: database.serverlessV2.minAcu * serverlessInstances.length * HOURS_PER_MONTH,
            billsWithZeroTraffic: true
          },
          `minimum capacity of ${name}`
        );
      }
      notPriced.push(`Aurora capacity of ${name} above its minimum, which depends on use`);
    }
  }

  const natBytes = snapshot.natGateways.reduce<number | null>((total, gateway) => {
    const subject = metricSubjects.natGateway(gateway.natGatewayId);
    const fromVpc = monthlyTotalOf(seriesOf(snapshot, subject, 'bytesFromVpc'));
    const fromInternet = monthlyTotalOf(seriesOf(snapshot, subject, 'bytesFromInternet'));
    if (total === null || fromVpc === null || fromInternet === null) return null;
    return total + fromVpc + fromInternet;
  }, 0);
  for (const gateway of snapshot.natGateways) {
    add(
      {
        id: natGatewayLineId(gateway.natGatewayId),
        label: `NAT gateway ${gateway.natGatewayId}`,
        productName: products.natGatewayHour(),
        quantityPerMonth: HOURS_PER_MONTH,
        billsWithZeroTraffic: true
      },
      `NAT gateway ${gateway.natGatewayId}`
    );
    add(
      {
        id: natGatewayIpLineId(gateway.natGatewayId),
        label: `public IPv4 address of NAT gateway ${gateway.natGatewayId}`,
        productName: products.publicIpv4(),
        quantityPerMonth: HOURS_PER_MONTH,
        billsWithZeroTraffic: true
      },
      `public IPv4 address of NAT gateway ${gateway.natGatewayId}`
    );
  }
  if (snapshot.natGateways.length) {
    if (natBytes === null) notPriced.push('data processed by the NAT gateways (metrics not readable)');
    else
      add(
        {
          id: NAT_DATA_LINE_ID,
          label: `data through the NAT gateways (${round(natBytes / GIB)} GB a month at the observed rate)`,
          productName: products.natGatewayData(),
          quantityPerMonth: natBytes / GIB,
          billsWithZeroTraffic: false
        },
        'data through the NAT gateways'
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
        label: `public IPv4 address of the NAT instance`,
        productName: products.publicIpv4(),
        quantityPerMonth: HOURS_PER_MONTH,
        billsWithZeroTraffic: true
      },
      `public IPv4 address of the NAT instance`
    );
  });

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
  if (snapshot.loadBalancers.length) notPriced.push('load balancer capacity units, which depend on traffic');

  for (const fn of snapshot.functions) {
    const durationMs = monthlyTotalOf(seriesOf(snapshot, metricSubjects.function(fn.functionName), 'durationMs'));
    if (durationMs === null) {
      notPriced.push(`compute time of ${fn.resourceName} (metrics not readable)`);
      continue;
    }
    if (durationMs === 0) continue;
    add(
      {
        id: functionLineId(fn.resourceName),
        resourceName: fn.resourceName,
        label: `compute time of ${fn.resourceName} at the observed rate`,
        productName: products.lambdaCompute(fn.architecture),
        quantityPerMonth: (durationMs / 1000) * (fn.memoryMiB / 1024),
        billsWithZeroTraffic: false
      },
      `compute time of ${fn.resourceName}`
    );
  }
  if (snapshot.functions.length) notPriced.push('function requests');

  for (const logGroup of snapshot.logGroups) {
    if (logGroup.logClass !== 'standard') {
      notPriced.push(`logs of ${logGroup.logGroupName} (infrequent access class)`);
      continue;
    }
    if (logGroup.storedBytes > 0) {
      add(
        {
          id: logStorageLineId(logGroup.logGroupName),
          ...(logGroup.resourceName ? { resourceName: logGroup.resourceName } : {}),
          label: `stored logs of ${logGroup.resourceName ?? logGroup.logGroupName}`,
          productName: products.logsStorage(),
          quantityPerMonth: logGroup.storedBytes / GIB,
          billsWithZeroTraffic: true
        },
        `stored logs of ${logGroup.logGroupName}`
      );
    }
    const incoming = monthlyTotalOf(
      seriesOf(snapshot, metricSubjects.logGroup(logGroup.logGroupName), 'incomingBytes')
    );
    if (incoming) {
      add(
        {
          id: `log:${logGroup.logGroupName}:ingestion`,
          ...(logGroup.resourceName ? { resourceName: logGroup.resourceName } : {}),
          label: `incoming logs of ${logGroup.resourceName ?? logGroup.logGroupName} at the observed rate`,
          productName: products.logsIngestion(),
          quantityPerMonth: incoming / GIB,
          billsWithZeroTraffic: false
        },
        `incoming logs of ${logGroup.logGroupName}`
      );
    }
  }

  for (const resource of snapshot.notScanned) notPriced.push(`${resource.resourceName} (${resource.resourceType})`);
  return { lines, notPriced, missingPrices: [...missingPrices].toSorted() };
};

export const databaseInstanceLineId = (resourceName: string, identifier: string) =>
  `${resourceName}:instance:${identifier}`;
export const natGatewayLineId = (natGatewayId: string) => `nat:${natGatewayId}`;
export const natGatewayIpLineId = (natGatewayId: string) => `nat:${natGatewayId}:public-ip`;
export const NAT_DATA_LINE_ID = 'nat:data';
export const natInstanceLineId = (index: number) => `nat-instance:${index}`;
export const loadBalancerLineId = (metricDimension: string) => `lb:${metricDimension}`;
export const functionLineId = (resourceName: string) => `${resourceName}:lambda-compute`;
export const logStorageLineId = (logGroupName: string) => `log:${logGroupName}:storage`;

export const round = (value: number, digits = 1) => Math.round(value * 10 ** digits) / 10 ** digits;
