import type { StacktapeConfig } from '@stacktape/config';
import { natInstancesMonthlyUsage, ROOT_VOLUME_GB } from '@stacktape/config/instance-footprint';
import { DEFAULT_NAT_INSTANCE_SIZE } from '@stacktape/config/nat';
import type { RdsEngine } from '@stacktape/config/relational-databases';
import type { StacktapeResourceDefinition } from '@stacktape/config/shared';
import { normalizeEngineType } from '@stacktape/config/relational-database-engines';
import type { PricingInfo, RegionalPricingInfo } from '../catalog';
import type { ProductCostInformation, ResourcePricingInformation, StackPricingEstimate } from '../estimator';
import type { PriceSource } from '../source';
import { ALL_REGIONS_MACRO, productsInfo, type ProductInfo } from './products';

/** The estimate assumes a 30-day month. */
export const HOURS_PER_MONTH = 24 * 30;

/** A product with how many of its units the resource uses. */
type PricedProduct = ProductInfo & {
  /** Units billed at the smallest configured size (tasks × vCPU, instances, GB). Defaults to 1. */
  multiplier?: number;
  /** Units at the largest configured size, when the resource scales. */
  upperThresholdMultiplier?: number;
  /** For a usage price: what one use is and what `multiplier` stands for, as people read it. */
  usageBasis?: { per: string; amount: string };
  /** See `ProductCostInformation.stopsWithCompute`. */
  stopsWithCompute?: boolean;
};

/** A charge that ends while the resource's compute is stopped (see `ProductCostInformation.stopsWithCompute`). */
const stopsWithCompute = (product: PricedProduct): PricedProduct => ({ ...product, stopsWithCompute: true });

const megabytes = (value: number) => `${value.toLocaleString('en-US')} MB`;
/** Lambda compute is billed per GB-second: the configured memory multiplies the price of every second. */
const perSecondOf = (memory: number, what = '') => ({
  per: 'each second of run time',
  amount: `${megabytes(memory)}${what}`
});

type ResourcePricingPlan = Omit<ResourcePricingInformation, 'priceInfo'> & {
  products: PricedProduct[];
  /** The resource cannot be priced from its configuration; shown to the user as the reason. */
  unpricedReason?: string;
};

export type EstimateContext = {
  region: string;
  /** The stage runs in the shared non-production network, whose NAT another stack pays for. */
  sharedNetwork?: boolean;
  /**
   * Aurora databases whose deployed cluster is I/O-Optimized (`aurora-iopt1`), by resource name. The config cannot
   * choose it; a scan of the deployed stage knows it, and they bill other rates and no I/O requests.
   */
  ioOptimizedDatabases?: readonly string[];
};

/** `GB-Mo`, `MiBps-Mo`, `GigaBytesMonth`. */
const isMonthlyUnit = (unit: string) => /(^|[^a-z])mo$|month/i.test(unit);
/** `Hrs`, `hours`, `ACU-Hr`, `LCU-Hrs`, `ReadCapacityUnit-Hrs`. */
const isHourlyUnit = (unit: string) => /(^|[^a-z])(hr|hrs|hour|hours)$/i.test(unit);

/** How many of a flat price's units a resource uses in one month, or undefined when the unit is not a period. */
const unitsPerMonth = (regionalPrice: RegionalPricingInfo, product?: Pick<ProductInfo, 'period'>) => {
  const { unit } = regionalPrice;
  if (product?.period === 'month' || isMonthlyUnit(unit)) return 1;
  if (isHourlyUnit(unit)) return HOURS_PER_MONTH;
  if (/second/i.test(unit)) return HOURS_PER_MONTH * 3600;
  return undefined;
};

export const calculateFlatMonthlyCost = (regionalPricing: RegionalPricingInfo) =>
  Number(regionalPricing.pricePerUnit) * (unitsPerMonth(regionalPricing) ?? HOURS_PER_MONTH);

/** The regional price of a product, falling back to the price that applies in every region. */
export const getRegionalPrice = (
  prices: PricingInfo,
  productName: string,
  region: string
): { pricePerUnit: number; unit: string } | undefined => {
  const regionalPrice = prices[productName]?.[region] ?? prices[productName]?.[ALL_REGIONS_MACRO];
  const rate = Number(regionalPrice?.pricePerUnit);
  if (
    !regionalPrice ||
    regionalPrice.currency !== 'USD' ||
    !regionalPrice.pricePerUnit.trim() ||
    !Number.isFinite(rate) ||
    rate < 0 ||
    !regionalPrice.unit?.trim()
  ) {
    return undefined;
  }
  return { pricePerUnit: rate, unit: regionalPrice.unit };
};

const isValidQuantity = (value: unknown) =>
  value === undefined || (typeof value === 'number' && value >= 0 && Number.isFinite(value));

const formatCostInfo = ({
  product,
  prices,
  region
}: {
  product: PricedProduct;
  prices: PricingInfo;
  region: string;
}): ProductCostInformation => {
  const regionalPrice = prices[product.name]?.[region] ?? prices[product.name]?.[ALL_REGIONS_MACRO];
  const rate = regionalPrice && getRegionalPrice(prices, product.name, region);
  const monthlyUnits = regionalPrice && unitsPerMonth(regionalPrice, product);
  // A quantity read from a value the estimator cannot interpret (for example an unresolved directive) is not a price.
  if (
    !rate ||
    !isValidQuantity(product.multiplier) ||
    !isValidQuantity(product.upperThresholdMultiplier) ||
    (product.priceModel === 'flat' && monthlyUnits === undefined)
  ) {
    return { unsupportedProduct: true, ...product };
  }
  const multiplier = product.multiplier ?? 1;
  return {
    pricePerUnit: rate.pricePerUnit,
    unit: rate.unit,
    adjustedPrice: rate.pricePerUnit * multiplier,
    pricePerMonth: product.priceModel === 'flat' && rate.pricePerUnit * monthlyUnits! * multiplier,
    pricePerMonthUpper:
      product.priceModel === 'flat' &&
      product.upperThresholdMultiplier !== undefined &&
      rate.pricePerUnit * monthlyUnits! * product.upperThresholdMultiplier,
    ADDITIONAL_METADATA: regionalPrice!.ADDITIONAL_METADATA,
    ...product
  };
};

const lambdaPricingDocs = { 'AWS Lambda pricing': 'https://aws.amazon.com/lambda/pricing/' };
const loadBalancerPricingDocs = { 'AWS Load Balancer pricing': 'https://aws.amazon.com/elasticloadbalancing/pricing/' };

/** A charge the estimate does not price. `fixed`: it bills whatever the traffic, so the fixed cost is incomplete. */
type NotPriced = { description: string; fixed: boolean };

const CLOUDFRONT_NOT_PRICED: NotPriced = {
  description: 'CloudFront requests and data transfer (the rates depend on where the viewers are)',
  fixed: false
};
/**
 * Cloud Map service discovery: one registered instance per running task, billed per month, and discovery calls per use.
 * The stack's private namespace is one Route 53 hosted zone, priced once for the stack (`SERVICE_DISCOVERY_KEY`).
 */
const cloudMapProducts = ({ minimum, maximum }: { minimum: number; maximum?: number }): PricedProduct[] => [
  stopsWithCompute({
    ...productsInfo.AWSCloudMap.registeredResource(),
    multiplier: minimum,
    upperThresholdMultiplier: maximum
  }),
  productsInfo.AWSCloudMap.apiCalls()
];

const taskCountOf = (properties: { scaling?: { minInstances?: number; maxInstances?: number } } | undefined) => ({
  minimum: properties?.scaling?.minInstances ?? 1,
  maximum: properties?.scaling?.maxInstances
});

/**
 * How a workload's tasks are found in the stack's private namespace: through Cloud Map service discovery, which bills
 * each registered task and discovery call (an HTTP API integration), or through ECS Service Connect, whose Cloud Map
 * use AWS includes (`service-connect` events, a private service without a load balancer). Either way the namespace is
 * a Route 53 hosted zone.
 */
type NamespaceUse = 'cloud-map' | 'service-connect' | null;

const containerEventsNamespaceUse = (containers: unknown): NamespaceUse => {
  const types = new Set(
    (Array.isArray(containers) ? containers : []).flatMap((container) =>
      Array.isArray((container as { events?: unknown } | null)?.events)
        ? (container as { events: unknown[] }).events.map((event) => (event as { type?: unknown } | null)?.type)
        : []
    )
  );
  return types.has('http-api-gateway') ? 'cloud-map' : types.has('service-connect') ? 'service-connect' : null;
};

const namespaceUseOf = (resource: StacktapeResourceDefinition): NamespaceUse => {
  const properties = (resource as { properties?: { loadBalancing?: { type?: string }; containers?: unknown } })
    .properties;
  if (resource.type === 'multi-container-workload') return containerEventsNamespaceUse(properties?.containers);
  if (resource.type === 'private-service')
    return properties?.loadBalancing?.type === 'application-load-balancer' ? null : 'service-connect';
  if (resource.type === 'web-service')
    return (properties?.loadBalancing?.type ?? 'http-api-gateway') === 'http-api-gateway' ? 'cloud-map' : null;
  return null;
};

/**
 * How many metrics each alarm type watches, from the alarm definitions the CLI synthesizes
 * (`resource-resolvers/_utils/alarms`). CloudWatch bills every metric of an alarm, metric math included.
 */
const ALARM_METRICS: Record<string, number> = {
  'lambda-error-rate': 2,
  'lambda-duration': 1,
  'http-api-gateway-error-rate': 3,
  'http-api-gateway-latency': 1,
  'application-load-balancer-error-rate': 3,
  // Two per target group; counted for one.
  'application-load-balancer-unhealthy-targets': 2,
  'sqs-queue-not-empty': 4,
  'sqs-queue-received-messages-count': 1,
  'database-free-storage': 1,
  'database-read-latency': 1,
  'database-write-latency': 1,
  'database-cpu-utilization': 1,
  'database-free-memory': 1,
  'database-connection-count': 1,
  'durable-workflow-failed-runs': 2,
  'durable-workflow-timed-out-runs': 2
};
/** On Aurora, these alarms watch the metric of every instance in the cluster. */
const PER_AURORA_INSTANCE = new Set(['database-cpu-utilization', 'database-free-memory', 'database-connection-count']);

const alarmTypeOf = (alarm: unknown) => (alarm as { trigger?: { type?: unknown } } | null)?.trigger?.type;

/** Alarm metrics of a resource's authored alarms plus built-in ones, and what could not be counted. */
const alarmPlan = (
  alarms: unknown,
  { auroraInstances = 1, builtInMetrics = 0 }: { auroraInstances?: number; builtInMetrics?: number } = {}
): { products: PricedProduct[]; notPriced: NotPriced[] } => {
  const notPriced: NotPriced[] = [];
  let metrics = builtInMetrics;
  if (alarms !== undefined && !Array.isArray(alarms)) {
    notPriced.push({ description: 'CloudWatch alarms (their definition could not be read)', fixed: true });
  }
  for (const alarm of Array.isArray(alarms) ? alarms : []) {
    const type = alarmTypeOf(alarm);
    const perAlarm = typeof type === 'string' && Object.hasOwn(ALARM_METRICS, type) ? ALARM_METRICS[type] : undefined;
    if (perAlarm === undefined) {
      notPriced.push({ description: `a CloudWatch alarm of type ${String(type)}`, fixed: true });
      continue;
    }
    metrics += perAlarm * (PER_AURORA_INSTANCE.has(type as string) ? auroraInstances : 1);
    if (type === 'application-load-balancer-unhealthy-targets') {
      notPriced.push({ description: 'unhealthy-target alarm metrics beyond one target group', fixed: true });
    }
  }
  return {
    products: metrics ? [{ ...productsInfo.AmazonCloudWatch.alarm(), multiplier: metrics }] : [],
    notPriced
  };
};

/** Every function, task and job writes logs to CloudWatch Logs: billed per GB ingested and per GB-month stored. */
const logProducts = (): PricedProduct[] => [
  productsInfo.AmazonCloudWatch.logsIngestion(),
  productsInfo.AmazonCloudWatch.logsStorage()
];

type ContainerWorkloadProperties = {
  resources: {
    cpu?: number;
    memory?: number;
    instanceTypes?: string[];
    architecture?: 'x86_64' | 'arm64';
    /** Added by the Spot feature; read defensively so the estimate does not depend on it landing first. */
    useSpotInstances?: boolean | { onDemandInstances?: number };
  };
  scaling?: { minInstances?: number; maxInstances?: number };
  usePrivateSubnetsWithNAT?: boolean;
};

/**
 * Containers: Fargate tasks priced by vCPU and memory for their architecture, or EC2 instances for `instanceTypes`.
 * A task in a public subnet has a public IPv4 address; one behind the stack's NAT has none. Spot tasks have no fixed
 * price (AWS publishes no Spot rates in its price files), so they are listed as usage at the on-demand ceiling.
 */
const containerWorkloadProducts = (properties: ContainerWorkloadProperties): PricedProduct[] => {
  const { resources, scaling, usePrivateSubnetsWithNAT } = properties;
  const minimum = scaling?.minInstances ?? 1;
  const maximum = scaling?.maxInstances;
  if (resources.instanceTypes?.length) {
    return [
      {
        ...productsInfo.AmazonEC2.instance({ instanceType: resources.instanceTypes[0], operatingSystem: 'Linux' }),
        multiplier: minimum,
        upperThresholdMultiplier: maximum
      },
      { ...productsInfo.AmazonEC2.publicIp(), multiplier: minimum, upperThresholdMultiplier: maximum },
      ...logProducts()
    ];
  }
  const cpuArchitecture = resources.architecture === 'arm64' ? 'ARM' : 'AMD64';
  const cpu = Number(resources.cpu);
  const memoryGb = Number(resources.memory) / 1024;
  const spot = resources.useSpotInstances;
  const spotTasks =
    spot === true ? minimum : typeof spot === 'object' ? Math.max(0, minimum - (spot.onDemandInstances ?? 0)) : 0;
  const onDemandTasks = minimum - spotTasks;
  const upperOnDemand = maximum === undefined ? undefined : spot ? onDemandTasks : maximum;
  const spotNote = `on Spot (${spotTasks} task${spotTasks === 1 ? '' : 's'}; the Spot price changes and is at most this rate)`;
  const fargate = ({
    taskCount,
    upperTaskCount,
    onSpot
  }: {
    taskCount: number;
    upperTaskCount?: number;
    onSpot?: boolean;
  }) =>
    [
      {
        product: productsInfo.AmazonECS.cpu({ cpuArchitecture, operatingSystem: 'Linux' }),
        unitsPerTask: cpu,
        unitName: 'vCPU'
      },
      {
        product: productsInfo.AmazonECS.memory({ cpuArchitecture, operatingSystem: 'Linux' }),
        unitsPerTask: memoryGb,
        unitName: 'GB'
      }
    ].map(({ product, unitsPerTask, unitName }): PricedProduct => ({
      name: product.name,
      description: onSpot ? `${product.description} ${spotNote}` : product.description,
      priceModel: onSpot ? 'pay-per-use' : product.priceModel,
      stopsWithCompute: true,
      multiplier: taskCount * unitsPerTask,
      upperThresholdMultiplier: upperTaskCount === undefined ? undefined : upperTaskCount * unitsPerTask,
      usageBasis: onSpot
        ? {
            per: 'each hour on Spot',
            amount: `${taskCount} task${taskCount === 1 ? '' : 's'} × ${unitsPerTask} ${unitName}`
          }
        : undefined
    }));
  return [
    ...fargate({ taskCount: onDemandTasks, upperTaskCount: upperOnDemand }),
    ...(spotTasks ? fargate({ taskCount: spotTasks, onSpot: true }) : []),
    ...(usePrivateSubnetsWithNAT
      ? []
      : [
          stopsWithCompute({
            ...productsInfo.AmazonEC2.publicIp(),
            multiplier: minimum,
            upperThresholdMultiplier: maximum
          })
        ]),
    ...logProducts()
  ];
};

const containerComment = (resources: ContainerWorkloadProperties['resources']) =>
  resources.instanceTypes && (resources.cpu || resources.memory)
    ? 'When specifying both memory + cpu and instanceTypes the estimation might be less precise.'
    : (resources.instanceTypes?.length || 0) > 1
      ? 'When multiple instanceTypes are specified, the estimations might be less precise.'
      : undefined;

const functionProducts = ({
  memory = 1024,
  storage = 512,
  architecture,
  provisionedConcurrency
}: {
  memory?: number;
  storage?: number;
  architecture?: string;
  provisionedConcurrency?: number;
}): PricedProduct[] => {
  const arm = architecture === 'arm64';
  const onDemandCompute = arm ? productsInfo.AWSLambda.durationArm() : productsInfo.AWSLambda.duration();
  return [
    {
      ...onDemandCompute,
      ...(provisionedConcurrency
        ? { description: `${onDemandCompute.description} above provisioned concurrency` }
        : {}),
      multiplier: memory / 1024,
      usageBasis: perSecondOf(memory)
    },
    // The first 512 MB of ephemeral storage are free.
    ...(storage > 512
      ? [
          {
            ...productsInfo.AWSLambda.ephemeralStorage(),
            multiplier: (storage - 512) / 1024,
            usageBasis: perSecondOf(storage, ' of ephemeral storage')
          }
        ]
      : []),
    productsInfo.AWSLambda.request(),
    ...(provisionedConcurrency
      ? [
          {
            ...productsInfo.AWSLambda.provisionedConcurrency({ arm }),
            multiplier: (provisionedConcurrency * memory) / 1024
          },
          {
            ...productsInfo.AWSLambda.durationProvisioned({ arm }),
            multiplier: memory / 1024,
            usageBasis: perSecondOf(memory)
          }
        ]
      : []),
    ...logProducts()
  ];
};

const ssrWebPlan = ({ memory, useEdgeLambda }: { memory?: number; useEdgeLambda?: boolean }) => ({
  products: [
    productsInfo.AmazonS3.storage(),
    ...(useEdgeLambda
      ? [
          {
            ...productsInfo.AWSLambda.durationEdge(),
            multiplier: (memory || 1024) / 1024,
            usageBasis: perSecondOf(memory || 1024)
          },
          productsInfo.AWSLambda.requestEdge()
        ]
      : [
          {
            ...productsInfo.AWSLambda.duration(),
            multiplier: (memory || 1024) / 1024,
            usageBasis: perSecondOf(memory || 1024)
          },
          productsInfo.AWSLambda.request()
        ]),
    ...logProducts()
  ],
  notPriced: [CLOUDFRONT_NOT_PRICED]
});

/** A load balancer spans the stack's three public subnets: an internet-facing one has a public IPv4 address in each. */
const LOAD_BALANCER_ZONES = 3;

const loadBalancerProducts = ({
  type,
  internal
}: {
  type: 'application' | 'network';
  internal: boolean;
}): PricedProduct[] => [
  productsInfo.AmazonEC2.loadBalancer({ type }),
  productsInfo.AmazonEC2.loadBalancerLcu({ type }),
  ...(internal ? [] : [{ ...productsInfo.AmazonEC2.publicIp(), multiplier: LOAD_BALANCER_ZONES }])
];

const cdnNotPriced = (properties: unknown): NotPriced[] =>
  (properties as { cdn?: { enabled?: boolean } } | undefined)?.cdn?.enabled ? [CLOUDFRONT_NOT_PRICED] : [];

const relationalDatabasePlan = (
  resource: Extract<StacktapeResourceDefinition, { type: 'relational-database' }>,
  ioOptimized: boolean
): { products: PricedProduct[]; notPriced: NotPriced[]; comment?: string } => {
  const { engine, accessibility, alarms } = resource.properties;
  const databaseEngine = normalizeEngineType(engine.type);
  const publicIp = accessibility?.forceDisablePublicIp ? [] : [productsInfo.AmazonEC2.publicIp()];
  const backups: NotPriced = { description: 'backup storage beyond the size of the database', fixed: false };
  // Aurora storage grows with the data, so it is usage-priced. Aurora Standard also bills every I/O request;
  // I/O-Optimized bills none, at a higher storage rate.
  const auroraUsage: PricedProduct[] = ioOptimized
    ? [productsInfo.AmazonRDS.auroraIoOptimizedStorage()]
    : [
        {
          ...productsInfo.AmazonRDS.storage({ databaseEngine }),
          priceModel: 'pay-per-use',
          description: 'Aurora storage'
        },
        productsInfo.AmazonRDS.auroraIoRequests()
      ];
  if (engine.type === 'aurora-mysql-serverless-v2' || engine.type === 'aurora-postgresql-serverless-v2') {
    const minCapacity = engine.properties?.minCapacity ?? 0;
    const maxCapacity = engine.properties?.maxCapacity ?? 10;
    const alarmsPlan = alarmPlan(alarms);
    return {
      products: [
        stopsWithCompute({
          ...(ioOptimized
            ? productsInfo.AmazonRDS.serverlessV2IoOptimized({ databaseEngine })
            : productsInfo.AmazonRDS.serverlessV2({ databaseEngine })),
          multiplier: minCapacity,
          upperThresholdMultiplier: maxCapacity
        }),
        ...auroraUsage,
        ...publicIp,
        ...alarmsPlan.products
      ],
      notPriced: [backups, ...alarmsPlan.notPriced],
      comment:
        minCapacity === 0
          ? 'The minimum capacity is 0, so the database pauses after a quiet period and its capacity costs nothing while paused. Storage still bills.'
          : undefined
    };
  }
  if (engine.type === 'aurora-mysql' || engine.type === 'aurora-postgresql') {
    const instances = engine.properties.instances;
    const alarmsPlan = alarmPlan(alarms, { auroraInstances: instances.length });
    return {
      products: [
        ...instances.flatMap(({ instanceSize }) =>
          [
            stopsWithCompute(
              ioOptimized
                ? productsInfo.AmazonRDS.instanceIoOptimized({ databaseEngine, instanceType: instanceSize })
                : productsInfo.AmazonRDS.instance({ databaseEngine, instanceType: instanceSize })
            )
          ].concat(publicIp)
        ),
        ...auroraUsage,
        ...alarmsPlan.products
      ],
      notPriced: [backups, ...alarmsPlan.notPriced]
    };
  }
  const { primaryInstance, storage, readReplicas } = (engine as RdsEngine).properties;
  const instanceWithStorage = ({ instanceSize, multiAz }: { instanceSize: string; multiAz?: boolean }) => [
    stopsWithCompute(
      multiAz
        ? productsInfo.AmazonRDS.instanceMultiAz({ databaseEngine, instanceType: instanceSize })
        : productsInfo.AmazonRDS.instance({ databaseEngine, instanceType: instanceSize })
    ),
    ...publicIp,
    {
      ...productsInfo.AmazonRDS.gp3Storage({ databaseEngine, multiAz: Boolean(multiAz) }),
      multiplier: storage?.initialSize ?? 20,
      upperThresholdMultiplier: storage?.maxSize ?? 200
    }
  ];
  const alarmsPlan = alarmPlan(alarms);
  return {
    products: [
      ...instanceWithStorage(primaryInstance),
      ...(readReplicas ?? []).flatMap((replica) => instanceWithStorage(replica)),
      ...alarmsPlan.products
    ],
    notPriced: [backups, ...alarmsPlan.notPriced]
  };
};

/** OpenSearch nodes of one kind; none when the type is not set (AWS then picks it, so it is not priced). */
const openSearchInstances = (instanceType: string | undefined, count: number | undefined): PricedProduct[] =>
  instanceType ? [{ ...productsInfo.AmazonES.instance({ instanceType }), multiplier: count ?? 1 }] : [];

const UNPRICED_TYPES: Record<string, string> = {
  'aws-cdk-construct': 'Stacktape cannot see which resources the construct creates.',
  'appsync-api': 'Stacktape cannot price AppSync APIs yet.',
  'websocket-api-gateway': 'Stacktape cannot price WebSocket APIs yet.',
  'dsql-database': 'Stacktape cannot price Aurora DSQL yet.',
  'email-sender': 'Stacktape cannot price SES email sending yet.',
  'sns-topic': 'Stacktape cannot price SNS topics yet.',
  'kinesis-stream': 'Stacktape cannot price Kinesis streams yet.',
  'kafka-cluster': 'Stacktape cannot price MSK clusters yet.',
  convex: 'Stacktape cannot price self-hosted Convex yet.',
  'user-auth-pool': 'Cognito bills monthly active users at a rate that depends on the user pool feature plan.'
};

/** What a resource is billed for, from its configuration alone. Synchronous; prices are read once for the stack. */
const getResourcePlan = (resource: StacktapeResourceDefinition, ioOptimized = false): ResourcePricingPlan => {
  if (Object.hasOwn(UNPRICED_TYPES, resource.type)) {
    return { products: [], unpricedReason: UNPRICED_TYPES[resource.type] };
  }
  if (resource.type.startsWith('agentcore-')) {
    return { products: [], unpricedReason: 'Stacktape cannot price Bedrock AgentCore resources yet.' };
  }
  switch (resource.type) {
    case 'application-load-balancer':
    case 'network-load-balancer': {
      const alarmsPlan = alarmPlan(
        resource.type === 'application-load-balancer' ? resource.properties?.alarms : undefined
      );
      return {
        products: [
          ...loadBalancerProducts({
            type: resource.type === 'application-load-balancer' ? 'application' : 'network',
            internal: resource.properties?.interface === 'internal'
          }),
          ...alarmsPlan.products
        ],
        notPriced: alarmsPlan.notPriced,
        relatedAwsPricingDocs: loadBalancerPricingDocs,
        underTheHoodLink: 'https://docs.stacktape.com/other-resources/application-load-balancers/#under-the-hood'
      };
    }
    case 'bastion':
      return {
        // Its instance runs in an Auto Scaling group: stopped, the group has no instance, address or volume.
        products: [
          productsInfo.AmazonEC2.publicIp(),
          productsInfo.AmazonEC2.instance({
            instanceType: resource.properties?.instanceSize || 't3.micro',
            operatingSystem: 'Linux'
          }),
          {
            ...productsInfo.AmazonEC2.ebsGp3Storage(),
            description: 'bastion root volume (gp3)',
            multiplier: ROOT_VOLUME_GB
          }
        ].map(stopsWithCompute),
        relatedAwsPricingDocs: { 'AWS EC2 pricing': 'https://aws.amazon.com/ec2/pricing/on-demand/' },
        underTheHoodLink: 'https://docs.stacktape.com/security-resources/bastions/#overview'
      };
    case 'batch-job':
      return {
        products: logProducts(),
        notPriced: [
          { description: 'job compute (it depends on how long jobs run and the instances AWS picks)', fixed: false }
        ],
        relatedAwsPricingDocs: { 'AWS EC2 pricing': 'https://aws.amazon.com/ec2/pricing/on-demand/' },
        underTheHoodLink: 'https://docs.stacktape.com/compute-resources/batch-jobs/#under-the-hood'
      };
    case 'bucket':
      return {
        products: [
          productsInfo.AmazonS3.storage(),
          productsInfo.AmazonS3.apiGetRequests(),
          productsInfo.AmazonS3.apiPutRequests()
        ],
        notPriced: cdnNotPriced(resource.properties),
        relatedAwsPricingDocs: { 'AWS S3 pricing': 'https://aws.amazon.com/s3/pricing/' },
        underTheHoodLink: 'https://docs.stacktape.com/other-resources/buckets/#under-the-hood'
      };
    case 'custom-resource-definition':
    case 'deployment-script':
      return {
        products: [productsInfo.AWSLambda.duration(), productsInfo.AWSLambda.request(), ...logProducts()],
        notPriced:
          resource.type === 'deployment-script'
            ? [{ description: 'resources the script creates outside the stack', fixed: false }]
            : [],
        relatedAwsPricingDocs: lambdaPricingDocs,
        ...(resource.type === 'deployment-script'
          ? { underTheHoodLink: 'https://docs.stacktape.com/other-resources/deployment-scripts/' }
          : {})
      };
    case 'custom-resource-instance':
      return {
        products: [],
        notPriced: [{ description: 'resources the custom resource creates', fixed: false }]
      };
    case 'dynamo-db-table': {
      const { provisionedThroughput, enablePointInTimeRecovery } = resource.properties ?? {};
      return {
        products: [
          productsInfo.AmazonDynamoDB.storage(),
          ...(enablePointInTimeRecovery ? [productsInfo.AmazonDynamoDB.pitrStorage()] : []),
          ...(provisionedThroughput
            ? [
                {
                  ...productsInfo.AmazonDynamoDB.provisionedReadCapacity(),
                  multiplier: provisionedThroughput.readUnits,
                  upperThresholdMultiplier: provisionedThroughput.readScaling?.maxUnits
                },
                {
                  ...productsInfo.AmazonDynamoDB.provisionedWriteCapacity(),
                  multiplier: provisionedThroughput.writeUnits,
                  upperThresholdMultiplier: provisionedThroughput.writeScaling?.maxUnits
                }
              ]
            : [productsInfo.AmazonDynamoDB.onDemandReadCapacity(), productsInfo.AmazonDynamoDB.onDemandWriteCapacity()])
        ],
        relatedAwsPricingDocs: { 'AWS DynamoDB pricing': 'https://aws.amazon.com/dynamodb/pricing/' },
        underTheHoodLink: 'https://docs.stacktape.com/database-resources/dynamo-db-tables/#under-the-hood'
      };
    }
    case 'edge-lambda-function':
      return {
        products: [
          {
            ...productsInfo.AWSLambda.durationEdge(),
            multiplier: (resource.properties.memory || 128) / 1024,
            usageBasis: perSecondOf(resource.properties.memory || 128)
          },
          productsInfo.AWSLambda.requestEdge(),
          ...logProducts()
        ],
        relatedAwsPricingDocs: lambdaPricingDocs,
        underTheHoodLink: 'https://docs.stacktape.com/compute-resources/edge-lambda-functions/#under-the-hood'
      };
    case 'event-bus':
      return {
        products: [productsInfo.AWSEvents.publishedMessages()],
        relatedAwsPricingDocs: { 'AWS EventBus pricing': 'https://aws.amazon.com/eventbridge/pricing/' },
        underTheHoodLink: 'https://docs.stacktape.com/other-resources/event-buses/#overview'
      };
    case 'durable-workflow': {
      // Two built-in run alarms watch two metrics each. A user alarm of the same kind replaces the built-in one.
      const builtInKinds = ['durable-workflow-failed-runs', 'durable-workflow-timed-out-runs'];
      const alarms = Array.isArray(resource.properties.alarms) ? resource.properties.alarms : [];
      const replacedBuiltIns = builtInKinds.filter((kind) => alarms.some((alarm) => alarmTypeOf(alarm) === kind));
      const alarmsPlan = alarmPlan(resource.properties.alarms, {
        builtInMetrics: (builtInKinds.length - replacedBuiltIns.length) * ALARM_METRICS['durable-workflow-failed-runs']
      });
      return {
        products: [
          ...functionProducts(resource.properties),
          productsInfo.AWSLambda.durableOperations(),
          productsInfo.AWSLambda.durableDataWritten(),
          productsInfo.AWSLambda.durableDataRetained(),
          ...alarmsPlan.products
        ],
        notPriced: [
          { description: 'the custom CloudWatch metrics and invocations of the failed-run check', fixed: true },
          ...alarmsPlan.notPriced
        ],
        relatedAwsPricingDocs: {
          'AWS Lambda pricing (durable functions: operations, data written and retained)':
            'https://aws.amazon.com/lambda/pricing/',
          'CloudWatch pricing (alarms and custom metrics)': 'https://aws.amazon.com/cloudwatch/pricing/'
        },
        underTheHoodLink: 'https://docs.stacktape.com/compute-resources/durable-workflows/'
      };
    }
    case 'function': {
      const alarmsPlan = alarmPlan(resource.properties.alarms);
      return {
        products: [...functionProducts(resource.properties), ...alarmsPlan.products],
        notPriced: alarmsPlan.notPriced,
        relatedAwsPricingDocs: lambdaPricingDocs,
        underTheHoodLink: 'https://docs.stacktape.com/compute-resources/lambda-functions/#under-the-hood'
      };
    }
    case 'hosting-bucket':
      return {
        products: [productsInfo.AmazonS3.storage()],
        notPriced: [CLOUDFRONT_NOT_PRICED],
        relatedAwsPricingDocs: {
          'AWS S3 pricing': 'https://aws.amazon.com/s3/pricing/',
          'AWS CloudFront (CDN) pricing': 'https://aws.amazon.com/cloudfront/pricing/'
        },
        underTheHoodLink: 'https://docs.stacktape.com/other-resources/hosting-buckets/#under-the-hood'
      };
    case 'http-api-gateway': {
      const alarmsPlan = alarmPlan(resource.properties?.alarms);
      return {
        products: [productsInfo.AmazonApiGateway.httpApiRequests(), ...alarmsPlan.products],
        notPriced: [...cdnNotPriced(resource.properties), ...alarmsPlan.notPriced],
        relatedAwsPricingDocs: {
          'AWS HTTP API Gateway pricing': 'https://aws.amazon.com/api-gateway/pricing/#HTTP_APIs',
          'AWS CloudFront (CDN) pricing': 'https://aws.amazon.com/cloudfront/pricing/'
        },
        underTheHoodLink: 'https://docs.stacktape.com/other-resources/http-api-gateways/'
      };
    }
    case 'mongo-db-atlas-cluster':
      return {
        products: [],
        thirdParty: [
          { vendor: 'MongoDB Atlas', description: `cluster tier ${String(resource.properties?.clusterTier)}` }
        ],
        relatedAwsPricingDocs: { 'Atlas Mongo pricing': 'https://www.mongodb.com/pricing' },
        underTheHoodLink: 'https://docs.stacktape.com/3rd-party-resources/mongo-db-atlas-clusters/'
      };
    case 'multi-container-workload':
    case 'worker-service':
      return {
        products: [
          ...containerWorkloadProducts(resource.properties as ContainerWorkloadProperties),
          ...(namespaceUseOf(resource) === 'cloud-map'
            ? cloudMapProducts(taskCountOf(resource.properties as ContainerWorkloadProperties))
            : [])
        ],
        relatedAwsPricingDocs: {
          'AWS ECS Fargate pricing': 'https://aws.amazon.com/fargate/pricing/',
          'AWS EC2 instances pricing': 'https://aws.amazon.com/ec2/pricing/on-demand/'
        },
        customComment: containerComment(resource.properties.resources as ContainerWorkloadProperties['resources']),
        underTheHoodLink:
          resource.type === 'worker-service'
            ? 'https://docs.stacktape.com/compute-resources/worker-services/#under-the-hood'
            : 'https://docs.stacktape.com/compute-resources/multi-container-workloads/#under-the-hood'
      };
    case 'private-service':
      return {
        products: [
          ...containerWorkloadProducts(resource.properties as ContainerWorkloadProperties),
          ...(resource.properties.loadBalancing?.type === 'application-load-balancer'
            ? loadBalancerProducts({ type: 'application', internal: true })
            : [])
        ],
        relatedAwsPricingDocs: {
          'AWS ECS Fargate pricing': 'https://aws.amazon.com/fargate/pricing/',
          'AWS EC2 instances pricing': 'https://aws.amazon.com/ec2/pricing/on-demand/',
          'AWS Load Balancer pricing': 'https://aws.amazon.com/elasticloadbalancing/pricing/'
        },
        customComment: containerComment(resource.properties.resources as ContainerWorkloadProperties['resources']),
        underTheHoodLink: 'https://docs.stacktape.com/compute-resources/private-services/#under-the-hood'
      };
    case 'web-service': {
      // `http-api-gateway` is also the default when `loadBalancing` is not set.
      const loadBalancing = resource.properties.loadBalancing?.type ?? 'http-api-gateway';
      const alarmsPlan = alarmPlan(resource.properties.alarms);
      return {
        products: [
          ...containerWorkloadProducts(resource.properties as ContainerWorkloadProperties),
          ...(loadBalancing === 'application-load-balancer'
            ? loadBalancerProducts({ type: 'application', internal: false })
            : loadBalancing === 'network-load-balancer'
              ? loadBalancerProducts({ type: 'network', internal: false })
              : [
                  productsInfo.AmazonApiGateway.httpApiRequests(),
                  // Behind an HTTP API, the integration reaches the tasks through Cloud Map.
                  ...cloudMapProducts(taskCountOf(resource.properties as ContainerWorkloadProperties))
                ]),
          ...alarmsPlan.products
        ],
        notPriced: [...cdnNotPriced(resource.properties), ...alarmsPlan.notPriced],
        relatedAwsPricingDocs: {
          'AWS ECS Fargate pricing': 'https://aws.amazon.com/fargate/pricing/',
          'AWS EC2 instances pricing': 'https://aws.amazon.com/ec2/pricing/on-demand/',
          'AWS Load Balancer pricing': 'https://aws.amazon.com/elasticloadbalancing/pricing/',
          'AWS HTTP API Gateway pricing': 'https://aws.amazon.com/api-gateway/pricing/'
        },
        customComment: containerComment(resource.properties.resources as ContainerWorkloadProperties['resources']),
        underTheHoodLink: 'https://docs.stacktape.com/compute-resources/web-services/#under-the-hood'
      };
    }
    case 'nextjs-web':
      return {
        ...ssrWebPlan({
          memory: resource.properties?.serverLambda?.memory,
          useEdgeLambda: resource.properties?.useEdgeLambda
        }),
        relatedAwsPricingDocs: {
          'AWS S3 pricing': 'https://aws.amazon.com/s3/pricing/',
          'AWS Lambda pricing': 'https://aws.amazon.com/lambda/pricing/',
          'AWS CloudFront (CDN) pricing': 'https://aws.amazon.com/cloudfront/pricing/'
        },
        underTheHoodLink: 'https://docs.stacktape.com/compute-resources/nextjs-website/#under-the-hood'
      };
    case 'astro-web':
    case 'nuxt-web':
    case 'sveltekit-web':
    case 'solidstart-web':
    case 'tanstack-web':
    case 'remix-web':
      return {
        ...ssrWebPlan({
          memory: (resource.properties as { serverLambda?: { memory?: number } } | undefined)?.serverLambda?.memory
        }),
        relatedAwsPricingDocs: {
          'AWS S3 pricing': 'https://aws.amazon.com/s3/pricing/',
          'AWS Lambda pricing': 'https://aws.amazon.com/lambda/pricing/',
          'AWS CloudFront (CDN) pricing': 'https://aws.amazon.com/cloudfront/pricing/'
        }
      };
    case 'open-search-domain': {
      const clusterConfig = resource.properties?.clusterConfig;
      const storage = resource.properties?.storage;
      // gp3 includes 3,000 IOPS and 125 MiB/s; only what is configured above that is billed.
      const extraIops = Math.max(0, (storage?.iops ?? 0) - 3000);
      const extraThroughput = Math.max(0, (storage?.throughput ?? 0) - 125);
      return {
        products: [
          ...openSearchInstances(clusterConfig?.instanceType, clusterConfig?.instanceCount),
          ...(clusterConfig?.dedicatedMasterCount
            ? openSearchInstances(clusterConfig.dedicatedMasterType, clusterConfig.dedicatedMasterCount)
            : []),
          ...(clusterConfig?.warmCount ? openSearchInstances(clusterConfig.warmType, clusterConfig.warmCount) : []),
          { ...productsInfo.AmazonES.storage({ storageMedia: 'GP3' }), multiplier: storage?.size ?? 10 },
          ...(extraIops ? [{ ...productsInfo.AmazonES.storageIops(), multiplier: extraIops }] : []),
          ...(extraThroughput ? [{ ...productsInfo.AmazonES.storageThroughput(), multiplier: extraThroughput }] : [])
        ],
        notPriced: [
          ...(clusterConfig?.instanceType
            ? []
            : [{ description: 'the data nodes AWS picks when no instance type is set', fixed: true }]),
          ...(clusterConfig?.dedicatedMasterCount && !clusterConfig.dedicatedMasterType
            ? [{ description: 'dedicated master nodes without an instance type', fixed: true }]
            : []),
          ...(clusterConfig?.warmCount && !clusterConfig.warmType
            ? [{ description: 'UltraWarm nodes without an instance type', fixed: true }]
            : [])
        ],
        relatedAwsPricingDocs: { 'AWS OpenSearch pricing': 'https://aws.amazon.com/opensearch-service/pricing/' },
        underTheHoodLink: 'https://docs.stacktape.com/database-resources/open-search-domains/'
      };
    }
    case 'redis': {
      const { engine } = resource.properties;
      if (engine.type === 'valkey-serverless') {
        const storage = productsInfo.AmazonElastiCache.serverlessStorage({ engine: 'valkey' });
        return {
          products: [
            // Valkey Serverless bills at least 100 MB of data stored, every hour.
            {
              ...storage,
              priceModel: 'flat',
              description: `${storage.description}, the 100 MB minimum`,
              multiplier: 0.1
            },
            { ...storage, description: `${storage.description} above 100 MB` },
            productsInfo.AmazonElastiCache.serverlessEcpu({ engine: 'valkey' })
          ],
          relatedAwsPricingDocs: { 'AWS Elasticache pricing': 'https://aws.amazon.com/elasticache/pricing/' },
          underTheHoodLink: 'https://docs.stacktape.com/resources/databases/redis/'
        };
      }
      return {
        products: [
          {
            ...productsInfo.AmazonElastiCache.instance({
              instanceType: engine.properties.instanceSize,
              engine: engine.type === 'valkey' ? 'valkey' : 'redis'
            }),
            multiplier:
              ((engine.properties.numReplicaNodes ?? 0) + 1) *
              (engine.properties.enableSharding ? engine.properties.numShards || 1 : 1)
          }
        ],
        relatedAwsPricingDocs: { 'AWS Elasticache pricing': 'https://aws.amazon.com/elasticache/pricing/' },
        underTheHoodLink: 'https://docs.stacktape.com/resources/databases/redis/'
      };
    }
    case 'relational-database': {
      const { products, notPriced, comment } = relationalDatabasePlan(resource, ioOptimized);
      return {
        products,
        notPriced,
        customComment: comment,
        relatedAwsPricingDocs: { 'AWS RDS pricing': 'https://aws.amazon.com/rds/pricing/' },
        underTheHoodLink: 'https://docs.stacktape.com/database-resources/relational-databases/#under-the-hood'
      };
    }
    case 'sqs-queue': {
      const alarmsPlan = alarmPlan(resource.properties?.alarms);
      return {
        products: alarmsPlan.products,
        notPriced: [{ description: 'SQS requests', fixed: false }, ...alarmsPlan.notPriced],
        relatedAwsPricingDocs: { 'AWS SQS pricing': 'https://aws.amazon.com/sqs/pricing/' },
        underTheHoodLink: 'https://docs.stacktape.com/other-resources/sqs-queues/'
      };
    }
    case 'state-machine':
      return {
        products: [],
        notPriced: [{ description: 'Step Functions state transitions', fixed: false }],
        relatedAwsPricingDocs: { 'AWS Step Functions pricing': 'https://aws.amazon.com/step-functions/pricing/' },
        underTheHoodLink: 'https://docs.stacktape.com/other-resources/state-machines/'
      };
    case 'uptime-check':
      return {
        products: [],
        notPriced: [
          { description: 'the scheduled check functions (usually within the Lambda free tier)', fixed: false }
        ],
        relatedAwsPricingDocs: lambdaPricingDocs
      };
    case 'synthetic-test':
      return {
        products: [],
        notPriced: [{ description: 'CloudWatch Synthetics canary runs', fixed: true }],
        relatedAwsPricingDocs: { 'CloudWatch pricing (Synthetics)': 'https://aws.amazon.com/cloudwatch/pricing/' }
      };
    case 'upstash-redis':
      return {
        products: [],
        thirdParty: [{ vendor: 'Upstash', description: 'Redis commands and storage' }],
        relatedAwsPricingDocs: { 'Upstash pricing': 'https://upstash.com/pricing' },
        underTheHoodLink: 'https://docs.stacktape.com/3rd-party-resources/upstash-redis/'
      };
    case 'web-app-firewall':
      return {
        products: [
          productsInfo.awswaf.firewall(),
          { ...productsInfo.awswaf.firewallRule(), multiplier: resource.properties?.rules?.length || 2 },
          productsInfo.awswaf.firewallRequests()
        ],
        relatedAwsPricingDocs: { 'AWS WAF pricing': 'https://aws.amazon.com/waf/pricing/' },
        underTheHoodLink: 'https://docs.stacktape.com/security-resources/web-app-firewalls/'
      };
    case 'efs-filesystem':
      return {
        products: [
          productsInfo.AmazonEFS.storage(),
          ...(resource.properties?.throughputMode === 'provisioned'
            ? [
                {
                  ...productsInfo.AmazonEFS.provisionedThroughput(),
                  multiplier: resource.properties?.provisionedThroughputInMibps || 1
                }
              ]
            : resource.properties?.throughputMode === 'bursting'
              ? []
              : [productsInfo.AmazonEFS.elasticReads(), productsInfo.AmazonEFS.elasticWrites()])
        ],
        relatedAwsPricingDocs: { 'AWS EFS pricing': 'https://aws.amazon.com/efs/pricing/' },
        underTheHoodLink: 'https://docs.stacktape.com/other-resources/efs-filesystems/#under-the-hood'
      };
    default:
      return { products: [], unpricedReason: `Stacktape cannot price ${resource.type} resources yet.` };
  }
};

/** A plan plus what the configuration adds around it: CloudFormation overrides the estimate cannot see. */
const getResourcePricingPlan = (resource: StacktapeResourceDefinition, ioOptimized = false): ResourcePricingPlan => {
  const plan = getResourcePlan(resource, ioOptimized);
  const overrides = (resource as { overrides?: unknown }).overrides;
  if (overrides && typeof overrides === 'object' && Object.keys(overrides).length) {
    plan.notPriced = [
      ...(plan.notPriced ?? []),
      { description: 'changes made by its CloudFormation overrides', fixed: true }
    ];
  }
  return plan;
};

/** The breakdown key of the stack-level NAT entry; it is not a resource name, which cannot contain a space. */
export const NAT_BREAKDOWN_KEY = 'vpc nat';
/** The breakdown key for raw CloudFormation resources in the configuration. */
export const CLOUDFORMATION_RESOURCES_KEY = 'cloudformation resources';
/** The breakdown key of the stack's service discovery namespace, which workloads registered in Cloud Map share. */
export const SERVICE_DISCOVERY_KEY = 'service discovery';

/**
 * NAT is a stack-level cost that exists when a container workload uses the private subnets or when `vpc.nat` is set
 * and a function joins the VPC. Each zone costs one gateway (or one instance) plus its public IP. In the shared
 * non-production network, the stage uses the shared NAT instance, which its own stack pays for.
 */
/**
 * NAT instances as `stacktape cost` prices them too (`natInstancesMonthlyUsage`): the instances, their addresses and
 * root volumes, and for `ha-ec2` the failover check. Each quantity is already per month.
 */
const natInstanceProducts = ({
  type,
  zones,
  instanceSize
}: {
  type: 'ec2' | 'ha-ec2';
  zones: number;
  instanceSize?: string;
}): PricedProduct[] => {
  const usage = natInstancesMonthlyUsage({ type, zones, hoursPerMonth: HOURS_PER_MONTH });
  const monthly = { period: 'month' as const, priceModel: 'flat' as const };
  // Stopped, the instances' Auto Scaling groups have no instance or volume. The Elastic IP addresses stay allocated.
  return [
    stopsWithCompute({
      ...productsInfo.AmazonEC2.instance({
        instanceType: instanceSize || DEFAULT_NAT_INSTANCE_SIZE,
        operatingSystem: 'Linux'
      }),
      ...monthly,
      multiplier: usage.instanceHours
    }),
    { ...productsInfo.AmazonEC2.publicIp(), ...monthly, multiplier: usage.publicIpHours },
    stopsWithCompute({
      ...productsInfo.AmazonEC2.ebsGp3Storage(),
      description: 'NAT instance root volumes (gp3)',
      ...monthly,
      multiplier: usage.rootVolumeGb
    }),
    ...(usage.failoverCheck
      ? [
          {
            ...productsInfo.AWSLambda.duration(),
            description: 'NAT failover check (estimate: a 1-second run of a 2 GB function every minute)',
            ...monthly,
            multiplier: usage.failoverCheck.gbSeconds
          },
          {
            ...productsInfo.AWSLambda.request(),
            description: 'runs of the NAT failover check',
            ...monthly,
            multiplier: usage.failoverCheck.runs
          }
        ]
      : [])
  ];
};

const getNatPricingPlan = (stackConfig: StacktapeConfig, context: EstimateContext): ResourcePricingPlan | null => {
  // A reused VPC brings its owner's NAT; this stack pays nothing for it.
  if (stackConfig.stackConfig?.vpc?.reuseVpc) return null;
  const rawNat = stackConfig.stackConfig?.nat;
  const nat = typeof rawNat === 'string' ? { type: rawNat } : rawNat;
  const resources = Object.values(stackConfig.resources ?? {});
  const containerUsesNat = resources.some(
    (resource) =>
      (resource as { properties?: { usePrivateSubnetsWithNAT?: boolean } } | null)?.properties?.usePrivateSubnetsWithNAT
  );
  const functionUsesNat =
    Boolean(nat) &&
    resources.some(
      (resource) => (resource as { properties?: { joinDefaultVpc?: boolean } } | null)?.properties?.joinDefaultVpc
    );
  if (!containerUsesNat && !functionUsesNat) return null;
  if (context.sharedNetwork) {
    return {
      products: [],
      notes: [
        'This stage uses the shared NAT instance of the non-production network in this region. Its stack pays for it once for all such stages.'
      ]
    };
  }
  const type = nat?.type ?? 'gateway';
  const zones = type === 'ec2' ? 1 : (nat?.availabilityZones ?? 2);
  return {
    products:
      type === 'gateway'
        ? [
            { ...productsInfo.AmazonVPC.natGateway(), multiplier: zones },
            { ...productsInfo.AmazonEC2.publicIp(), multiplier: zones },
            productsInfo.AmazonVPC.natGatewayData()
          ]
        : natInstanceProducts({ type: type === 'ec2' ? 'ec2' : 'ha-ec2', zones, instanceSize: nat?.instanceSize }),
    customComment:
      type === 'gateway'
        ? `${zones} NAT Gateway${zones > 1 ? 's' : ''} (one per availability zone), plus a charge per GB they process.`
        : type === 'ec2'
          ? '1 NAT instance (no failover). Data transfer out of AWS is charged at the EC2 rate; there is no per-GB NAT processing charge.'
          : `${zones} NAT instances (one per availability zone, automatic failover). Data transfer out of AWS is charged at the EC2 rate; there is no per-GB NAT processing charge.`,
    relatedAwsPricingDocs:
      type === 'gateway'
        ? { 'AWS NAT Gateway pricing': 'https://aws.amazon.com/vpc/pricing/' }
        : { 'AWS EC2 pricing': 'https://aws.amazon.com/ec2/pricing/on-demand/' }
  };
};

const toResourcePricingInformation = (
  { products, unpricedReason: _unpricedReason, ...details }: ResourcePricingPlan,
  prices: PricingInfo,
  region: string
): ResourcePricingInformation => {
  const costBreakdown = products.map((product) => formatCostInfo({ product, prices, region }));
  return {
    priceInfo: {
      totalMonthlyFlat: costBreakdown.reduce(
        (sum, { pricePerMonth }) => sum + (typeof pricePerMonth === 'number' ? pricePerMonth : 0),
        0
      ),
      incomplete: costBreakdown.some(({ unsupportedProduct }) => unsupportedProduct === true),
      costBreakdown
    },
    ...Object.fromEntries(
      Object.entries(details).filter(([, value]) => value !== undefined && !(Array.isArray(value) && !value.length))
    )
  };
};

/**
 * Prices a configuration from one read of `priceSource`. Each resource is planned on its own, so one resource the
 * estimator cannot handle is listed in `unpricedResources` without losing the others.
 */
export const estimateStackPrice = async ({
  stackConfig,
  priceSource,
  context
}: {
  stackConfig: StacktapeConfig;
  priceSource: PriceSource;
  context: EstimateContext;
}): Promise<StackPricingEstimate> => {
  const plans: Record<string, ResourcePricingPlan> = {};
  const unpricedReasons: Record<string, string> = {};
  const resources = stackConfig.resources;
  if (resources !== undefined && (typeof resources !== 'object' || resources === null || Array.isArray(resources))) {
    throw new TypeError('The configuration has no readable `resources` map.');
  }
  for (const [resourceName, resource] of Object.entries(resources ?? {})) {
    try {
      if (
        typeof resource !== 'object' ||
        resource === null ||
        typeof (resource as { type?: unknown }).type !== 'string'
      ) {
        unpricedReasons[resourceName] = 'Its configuration has no resource type.';
        continue;
      }
      const plan = getResourcePricingPlan(resource, context.ioOptimizedDatabases?.includes(resourceName) === true);
      if (plan.unpricedReason) unpricedReasons[resourceName] = plan.unpricedReason;
      else plans[resourceName] = plan;
    } catch {
      unpricedReasons[resourceName] = 'Its configuration could not be read for pricing.';
    }
  }
  try {
    const natPlan = getNatPricingPlan(stackConfig, context);
    if (natPlan) plans[NAT_BREAKDOWN_KEY] = natPlan;
  } catch {
    unpricedReasons[NAT_BREAKDOWN_KEY] = 'The NAT configuration could not be read for pricing.';
  }
  // Workloads found through Cloud Map or Service Connect share the stack's private namespace: one Route 53 hosted zone.
  if (
    Object.entries(resources ?? {}).some(
      ([resourceName, resource]) => plans[resourceName] && namespaceUseOf(resource as StacktapeResourceDefinition)
    )
  ) {
    plans[SERVICE_DISCOVERY_KEY] = {
      products: [productsInfo.AmazonRoute53.hostedZone()],
      customComment: 'The private namespace the stack’s workloads find each other in: one Route 53 hosted zone.',
      relatedAwsPricingDocs: {
        'AWS Cloud Map pricing': 'https://aws.amazon.com/cloud-map/pricing/',
        'Route 53 pricing': 'https://aws.amazon.com/route53/pricing/'
      }
    };
  }
  const rawCloudformationResources = (stackConfig as { cloudformationResources?: unknown }).cloudformationResources;
  const cloudformationResourceCount =
    rawCloudformationResources && typeof rawCloudformationResources === 'object'
      ? Object.keys(rawCloudformationResources).length
      : 0;
  if (cloudformationResourceCount) {
    unpricedReasons[CLOUDFORMATION_RESOURCES_KEY] =
      `${cloudformationResourceCount} CloudFormation resource${cloudformationResourceCount === 1 ? ' is' : 's are'} defined directly; Stacktape does not price them.`;
  }

  const productNames = Object.values(plans).flatMap(({ products }) => products.map(({ name }) => name));
  // Every product is then reported without a price, never as free.
  const prices = productNames.length ? await priceSource.getPrices(productNames).catch((): PricingInfo => ({})) : {};

  const resourcesBreakdown: Record<string, ResourcePricingInformation> = {};
  for (const [resourceName, plan] of Object.entries(plans)) {
    resourcesBreakdown[resourceName] = toResourcePricingInformation(plan, prices, context.region);
  }
  const unpricedResources = Object.keys(unpricedReasons).toSorted();
  return {
    flatMonthlyCost: Object.values(resourcesBreakdown).reduce(
      (sum, { priceInfo }) => sum + priceInfo.totalMonthlyFlat,
      0
    ),
    incomplete:
      unpricedResources.length > 0 || Object.values(resourcesBreakdown).some(({ priceInfo }) => priceInfo.incomplete),
    unpricedResources,
    unpricedReasons,
    resourcesBreakdown
  };
};
