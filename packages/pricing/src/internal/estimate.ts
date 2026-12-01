import type { StacktapeConfig } from '@stacktape/config';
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
};

type ResourcePricingPlan = Omit<ResourcePricingInformation, 'priceInfo'> & {
  products: PricedProduct[];
  /** The resource cannot be priced from its configuration; shown to the user as the reason. */
  unpricedReason?: string;
};

export type EstimateContext = {
  region: string;
  /** The stage runs in the shared non-production network, whose NAT another stack pays for. */
  sharedNetwork?: boolean;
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

/** Alarm metrics configured on a resource. Each standard alarm watches one metric. */
const alarmProducts = (alarms: unknown[] | undefined, extraMetrics = 0): PricedProduct[] => {
  const count = (alarms?.length ?? 0) + extraMetrics;
  return count ? [{ ...productsInfo.AmazonCloudWatch.alarm(), multiplier: count }] : [];
};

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
      { ...productsInfo.AmazonEC2.publicIp(), multiplier: minimum, upperThresholdMultiplier: maximum }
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
      { product: productsInfo.AmazonECS.cpu({ cpuArchitecture, operatingSystem: 'Linux' }), unitsPerTask: cpu },
      { product: productsInfo.AmazonECS.memory({ cpuArchitecture, operatingSystem: 'Linux' }), unitsPerTask: memoryGb }
    ].map(({ product, unitsPerTask }): PricedProduct => ({
      name: product.name,
      description: onSpot ? `${product.description} ${spotNote}` : product.description,
      priceModel: onSpot ? 'pay-per-use' : product.priceModel,
      multiplier: taskCount * unitsPerTask,
      upperThresholdMultiplier: upperTaskCount === undefined ? undefined : upperTaskCount * unitsPerTask
    }));
  return [
    ...fargate({ taskCount: onDemandTasks, upperTaskCount: upperOnDemand }),
    ...(spotTasks ? fargate({ taskCount: spotTasks, onSpot: true }) : []),
    ...(usePrivateSubnetsWithNAT
      ? []
      : [{ ...productsInfo.AmazonEC2.publicIp(), multiplier: minimum, upperThresholdMultiplier: maximum }])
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
  return [
    { ...(arm ? productsInfo.AWSLambda.durationArm() : productsInfo.AWSLambda.duration()), multiplier: memory / 1024 },
    // The first 512 MB of ephemeral storage are free.
    ...(storage > 512 ? [{ ...productsInfo.AWSLambda.ephemeralStorage(), multiplier: (storage - 512) / 1024 }] : []),
    productsInfo.AWSLambda.request(),
    ...(provisionedConcurrency
      ? [
          {
            ...productsInfo.AWSLambda.provisionedConcurrency({ arm }),
            multiplier: (provisionedConcurrency * memory) / 1024
          }
        ]
      : [])
  ];
};

const ssrWebProducts = ({ memory, useEdgeLambda }: { memory?: number; useEdgeLambda?: boolean }): PricedProduct[] => [
  productsInfo.AmazonS3.storage(),
  productsInfo.AmazonCloudFront.requests(),
  ...(useEdgeLambda
    ? [
        { ...productsInfo.AWSLambda.durationEdge(), multiplier: (memory || 1024) / 1024 },
        productsInfo.AWSLambda.requestEdge()
      ]
    : [{ ...productsInfo.AWSLambda.duration(), multiplier: (memory || 1024) / 1024 }, productsInfo.AWSLambda.request()])
];

const loadBalancerProducts = ({
  type,
  internal
}: {
  type: 'application' | 'network';
  internal: boolean;
}): PricedProduct[] => [
  productsInfo.AmazonEC2.loadBalancer({ type }),
  productsInfo.AmazonEC2.loadBalancerLcu({ type }),
  // An internet-facing load balancer has a public IPv4 address in each of its two availability zones.
  ...(internal ? [] : [{ ...productsInfo.AmazonEC2.publicIp(), multiplier: 2 }])
];

const relationalDatabaseProducts = (
  resource: Extract<StacktapeResourceDefinition, { type: 'relational-database' }>
): { products: PricedProduct[]; comment?: string } => {
  const { engine, accessibility, alarms } = resource.properties;
  const databaseEngine = normalizeEngineType(engine.type);
  const publicIp = accessibility?.forceDisablePublicIp ? [] : [productsInfo.AmazonEC2.publicIp()];
  // Aurora storage grows with the data, so it is usage-priced.
  const auroraStorage: PricedProduct = {
    ...productsInfo.AmazonRDS.storage({ databaseEngine }),
    priceModel: 'pay-per-use',
    description: 'Aurora storage'
  };
  if (engine.type === 'aurora-mysql-serverless-v2' || engine.type === 'aurora-postgresql-serverless-v2') {
    const minCapacity = engine.properties?.minCapacity ?? 0;
    const maxCapacity = engine.properties?.maxCapacity ?? 10;
    const capacity: PricedProduct =
      minCapacity === 0
        ? {
            ...productsInfo.AmazonRDS.serverlessV2({ databaseEngine }),
            priceModel: 'pay-per-use',
            description: 'Aurora Serverless v2 capacity while it runs (it pauses when idle)'
          }
        : {
            ...productsInfo.AmazonRDS.serverlessV2({ databaseEngine }),
            multiplier: minCapacity,
            upperThresholdMultiplier: maxCapacity
          };
    return {
      products: [capacity, auroraStorage, ...publicIp, ...alarmProducts(alarms)],
      comment:
        minCapacity === 0
          ? 'The minimum capacity is 0, so the database pauses after a quiet period and its capacity costs nothing while paused. Storage still bills.'
          : undefined
    };
  }
  if (engine.type === 'aurora-mysql' || engine.type === 'aurora-postgresql') {
    return {
      products: [
        ...engine.properties.instances.flatMap(({ instanceSize }) => [
          productsInfo.AmazonRDS.instance({ databaseEngine, instanceType: instanceSize }),
          ...publicIp
        ]),
        auroraStorage,
        ...alarmProducts(alarms)
      ]
    };
  }
  const { primaryInstance, storage, readReplicas } = (engine as RdsEngine).properties;
  const instanceWithStorage = ({ instanceSize, multiAz }: { instanceSize: string; multiAz?: boolean }) => [
    { ...productsInfo.AmazonRDS.instance({ databaseEngine, instanceType: instanceSize }), multiplier: multiAz ? 2 : 1 },
    ...publicIp,
    {
      ...productsInfo.AmazonRDS.storage({ databaseEngine }),
      multiplier: (multiAz ? 2 : 1) * (storage?.initialSize ?? 20),
      upperThresholdMultiplier: (multiAz ? 2 : 1) * (storage?.maxSize ?? 200)
    }
  ];
  return {
    products: [
      ...instanceWithStorage(primaryInstance),
      ...(readReplicas ?? []).flatMap((replica) => instanceWithStorage(replica)),
      ...alarmProducts(alarms)
    ]
  };
};

const UNPRICED_TYPES: Record<string, string> = {
  'aws-cdk-construct': 'Stacktape cannot see which resources the construct creates.',
  'appsync-api': 'Stacktape cannot price AppSync APIs yet.',
  'websocket-api-gateway': 'Stacktape cannot price WebSocket APIs yet.',
  'dsql-database': 'Stacktape cannot price Aurora DSQL yet.',
  'email-sender': 'Stacktape cannot price SES email sending yet.',
  'sns-topic': 'Stacktape cannot price SNS topics yet.',
  'kinesis-stream': 'Stacktape cannot price Kinesis streams yet.',
  'kafka-cluster': 'Stacktape cannot price MSK clusters yet.',
  convex: 'Stacktape cannot price self-hosted Convex yet.'
};

/** What a resource is billed for, from its configuration alone. Synchronous; prices are read once for the stack. */
const getResourcePricingPlan = (resource: StacktapeResourceDefinition): ResourcePricingPlan => {
  if (Object.hasOwn(UNPRICED_TYPES, resource.type)) {
    return { products: [], unpricedReason: UNPRICED_TYPES[resource.type] };
  }
  if (resource.type.startsWith('agentcore-')) {
    return { products: [], unpricedReason: 'Stacktape cannot price Bedrock AgentCore resources yet.' };
  }
  switch (resource.type) {
    case 'application-load-balancer':
    case 'network-load-balancer':
      return {
        products: [
          ...loadBalancerProducts({
            type: resource.type === 'application-load-balancer' ? 'application' : 'network',
            internal: resource.properties?.interface === 'internal'
          }),
          ...(resource.type === 'application-load-balancer' ? alarmProducts(resource.properties?.alarms) : [])
        ],
        relatedAwsPricingDocs: loadBalancerPricingDocs,
        underTheHoodLink: 'https://docs.stacktape.com/other-resources/application-load-balancers/#under-the-hood'
      };
    case 'bastion':
      return {
        products: [
          productsInfo.AmazonEC2.publicIp(),
          productsInfo.AmazonEC2.instance({
            instanceType: resource.properties?.instanceSize || 't3.micro',
            operatingSystem: 'Linux'
          })
        ],
        relatedAwsPricingDocs: { 'AWS EC2 pricing': 'https://aws.amazon.com/ec2/pricing/on-demand/' },
        underTheHoodLink: 'https://docs.stacktape.com/security-resources/bastions/#overview'
      };
    case 'batch-job':
      return {
        products: [],
        customComment:
          'The price of the batch-job depends on the length of the the job and on the type of EC2 instances used by AWS to execute your job (AWS uses "optimal" strategy to choose instance that match your job demands)',
        relatedAwsPricingDocs: {
          'AWS EC2 pricing': 'https://aws.amazon.com/ec2/pricing/on-demand/',
          'Batch "optimal" strategy':
            'https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/aws-properties-batch-computeenvironment-computeresources.html#cfn-batch-computeenvironment-computeresources-instancetypes'
        },
        underTheHoodLink: 'https://docs.stacktape.com/compute-resources/batch-jobs/#under-the-hood'
      };
    case 'bucket':
      return {
        products: [
          productsInfo.AmazonS3.storage(),
          productsInfo.AmazonS3.apiGetRequests(),
          productsInfo.AmazonS3.apiPutRequests()
        ],
        relatedAwsPricingDocs: { 'AWS S3 pricing': 'https://aws.amazon.com/s3/pricing/' },
        underTheHoodLink: 'https://docs.stacktape.com/other-resources/buckets/#under-the-hood'
      };
    case 'custom-resource-definition':
    case 'deployment-script':
      return {
        products: [productsInfo.AWSLambda.duration(), productsInfo.AWSLambda.request()],
        customComment:
          resource.type === 'deployment-script'
            ? 'You are only paying for the amount of time your deployment is executing during deploy (this price is usually negligible).\nIf your deployment script creates other resources, you will be charged for them.'
            : 'You are only paying for the amount of time your custom resource is executing during deploy (this price is usually negligible).',
        relatedAwsPricingDocs: lambdaPricingDocs,
        ...(resource.type === 'deployment-script'
          ? { underTheHoodLink: 'https://docs.stacktape.com/other-resources/deployment-scripts/' }
          : {})
      };
    case 'custom-resource-instance':
      return {
        products: [],
        customComment:
          'You are not paying for custom-resource-instance. Small (negligible) prices can be attributed to the custom-resource-definition.\nIf your custom resource creates other resources, you will be charged for them.'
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
          { ...productsInfo.AWSLambda.durationEdge(), multiplier: (resource.properties.memory || 128) / 1024 },
          productsInfo.AWSLambda.requestEdge()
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
      // Each workflow has two built-in run alarms, each watching two metrics. A user alarm of the same kind replaces
      // the built-in one; any other alarm adds one metric.
      const builtInKinds = ['durable-workflow-failed-runs', 'durable-workflow-timed-out-runs'];
      const alarms = resource.properties.alarms ?? [];
      const replacedBuiltIns = builtInKinds.filter((kind) => alarms.some(({ trigger }) => trigger.type === kind));
      return {
        products: [
          ...functionProducts(resource.properties),
          productsInfo.AWSLambda.durableOperations(),
          productsInfo.AWSLambda.durableDataWritten(),
          productsInfo.AWSLambda.durableDataRetained(),
          ...alarmProducts(alarms, (builtInKinds.length - replacedBuiltIns.length) * 2)
        ],
        customComment:
          'The check of failed runs runs once a minute in the stack service function: 43,200 short invocations, about $0.30 a month in us-east-1. The AWS free tiers cover most of it in small accounts.',
        relatedAwsPricingDocs: {
          'AWS Lambda pricing (durable functions: operations, data written and retained)':
            'https://aws.amazon.com/lambda/pricing/',
          'CloudWatch pricing (alarms and custom metrics)': 'https://aws.amazon.com/cloudwatch/pricing/'
        },
        underTheHoodLink: 'https://docs.stacktape.com/compute-resources/durable-workflows/'
      };
    }
    case 'function':
      return {
        products: [...functionProducts(resource.properties), ...alarmProducts(resource.properties.alarms)],
        relatedAwsPricingDocs: lambdaPricingDocs,
        underTheHoodLink: 'https://docs.stacktape.com/compute-resources/lambda-functions/#under-the-hood'
      };
    case 'hosting-bucket':
      return {
        products: [productsInfo.AmazonS3.storage(), productsInfo.AmazonCloudFront.requests()],
        relatedAwsPricingDocs: {
          'AWS S3 pricing': 'https://aws.amazon.com/s3/pricing/',
          'AWS CloudFront (CDN) pricing': 'https://aws.amazon.com/cloudfront/pricing/'
        },
        underTheHoodLink: 'https://docs.stacktape.com/other-resources/hosting-buckets/#under-the-hood'
      };
    case 'http-api-gateway':
      return {
        products: [
          productsInfo.AmazonApiGateway.httpApiRequests(),
          ...(resource.properties?.cdn?.enabled ? [productsInfo.AmazonCloudFront.requests()] : []),
          ...alarmProducts(resource.properties?.alarms)
        ],
        relatedAwsPricingDocs: {
          'AWS HTTP API Gateway pricing': 'https://aws.amazon.com/api-gateway/pricing/#HTTP_APIs',
          'AWS CloudFront (CDN) pricing': 'https://aws.amazon.com/cloudfront/pricing/'
        },
        underTheHoodLink: 'https://docs.stacktape.com/other-resources/http-api-gateways/'
      };
    case 'mongo-db-atlas-cluster':
      return {
        products: [productsInfo.AtlasMongo.cluster({ clusterTier: resource.properties?.clusterTier })],
        relatedAwsPricingDocs: { 'Atlas Mongo pricing': 'https://www.mongodb.com/pricing' },
        customComment: 'MongoDB Atlas bills this cluster, not AWS.',
        underTheHoodLink: 'https://docs.stacktape.com/3rd-party-resources/mongo-db-atlas-clusters/'
      };
    case 'multi-container-workload':
    case 'worker-service':
      return {
        products: containerWorkloadProducts(resource.properties as ContainerWorkloadProperties),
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
      const loadBalancing = resource.properties.loadBalancing?.type;
      return {
        products: [
          ...containerWorkloadProducts(resource.properties as ContainerWorkloadProperties),
          ...(loadBalancing === 'application-load-balancer'
            ? loadBalancerProducts({ type: 'application', internal: false })
            : loadBalancing === 'network-load-balancer'
              ? loadBalancerProducts({ type: 'network', internal: false })
              : [productsInfo.AmazonApiGateway.httpApiRequests()]),
          ...alarmProducts(resource.properties.alarms)
        ],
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
        products: ssrWebProducts({
          memory: resource.properties?.serverLambda?.memory,
          useEdgeLambda: resource.properties?.useEdgeLambda
        }),
        relatedAwsPricingDocs: {
          'AWS S3 pricing': 'https://aws.amazon.com/s3/pricing/',
          'AWS Lambda pricing': 'https://aws.amazon.com/lambda/pricing/',
          'AWS CloudFront (CDN) pricing': 'https://aws.amazon.com/cloudfront/pricing/'
        },
        customComment: 'A server-rendered site is serverless, so you pay only for requests, compute time and storage.',
        underTheHoodLink: 'https://docs.stacktape.com/compute-resources/nextjs-website/#under-the-hood'
      };
    case 'astro-web':
    case 'nuxt-web':
    case 'sveltekit-web':
    case 'solidstart-web':
    case 'tanstack-web':
    case 'remix-web':
      return {
        products: ssrWebProducts({
          memory: (resource.properties as { serverLambda?: { memory?: number } } | undefined)?.serverLambda?.memory
        }),
        relatedAwsPricingDocs: {
          'AWS S3 pricing': 'https://aws.amazon.com/s3/pricing/',
          'AWS Lambda pricing': 'https://aws.amazon.com/lambda/pricing/',
          'AWS CloudFront (CDN) pricing': 'https://aws.amazon.com/cloudfront/pricing/'
        },
        customComment: 'A server-rendered site is serverless, so you pay only for requests, compute time and storage.'
      };
    case 'open-search-domain': {
      const clusterConfig = resource.properties?.clusterConfig;
      const storage = resource.properties?.storage;
      return {
        products: [
          {
            ...productsInfo.AmazonES.instance({ instanceType: clusterConfig?.instanceType || 'm4.large.search' }),
            multiplier: clusterConfig?.instanceCount ?? 1
          },
          ...(clusterConfig?.dedicatedMasterCount
            ? [
                {
                  ...productsInfo.AmazonES.instance({
                    instanceType: clusterConfig.dedicatedMasterType || 'm4.large.search'
                  }),
                  multiplier: clusterConfig.dedicatedMasterCount
                }
              ]
            : []),
          ...(clusterConfig?.warmCount
            ? [
                {
                  ...productsInfo.AmazonES.instance({
                    instanceType: clusterConfig.warmType || 'ultrawarm1.medium.search'
                  }),
                  multiplier: clusterConfig.warmCount
                }
              ]
            : []),
          {
            ...productsInfo.AmazonES.storage({ storageMedia: storage?.iops || storage?.throughput ? 'GP3' : 'GP2' }),
            multiplier: storage?.size
          },
          ...(storage?.iops ? [{ ...productsInfo.AmazonES.storageIops(), multiplier: storage.iops }] : []),
          ...(storage?.throughput
            ? [{ ...productsInfo.AmazonES.storageThroughput(), multiplier: storage.throughput }]
            : [])
        ],
        relatedAwsPricingDocs: { 'AWS OpenSearch pricing': 'https://aws.amazon.com/opensearch-service/pricing/' },
        underTheHoodLink: 'https://docs.stacktape.com/database-resources/open-search-domains/'
      };
    }
    case 'redis': {
      const { engine } = resource.properties;
      if (engine.type === 'valkey-serverless') {
        return {
          products: [productsInfo.AmazonElastiCache.serverless()],
          relatedAwsPricingDocs: { 'AWS Elasticache pricing': 'https://aws.amazon.com/elasticache/pricing/' },
          customComment:
            'Billed per GB stored and per request. The listed rates are for Redis OSS; Valkey Serverless costs 33% less, with a 100 MB minimum (about $6/month when idle in us-east-1).',
          underTheHoodLink: 'https://docs.stacktape.com/resources/databases/redis/'
        };
      }
      // The price catalog holds Redis OSS node prices; AWS prices Valkey nodes 20% lower.
      const engineMultiplier = engine.type === 'valkey' ? 0.8 : 1;
      return {
        products: [
          {
            ...productsInfo.AmazonElastiCache.instance({ instanceType: engine.properties.instanceSize }),
            multiplier:
              ((engine.properties.numReplicaNodes ?? 0) + 1) *
              (engine.properties.enableSharding ? engine.properties.numShards || 1 : 1) *
              engineMultiplier
          }
        ],
        relatedAwsPricingDocs: { 'AWS Elasticache pricing': 'https://aws.amazon.com/elasticache/pricing/' },
        underTheHoodLink: 'https://docs.stacktape.com/resources/databases/redis/'
      };
    }
    case 'relational-database': {
      const { products, comment } = relationalDatabaseProducts(resource);
      return {
        products,
        customComment: comment,
        relatedAwsPricingDocs: { 'AWS RDS pricing': 'https://aws.amazon.com/rds/pricing/' },
        underTheHoodLink: 'https://docs.stacktape.com/database-resources/relational-databases/#under-the-hood'
      };
    }
    case 'sqs-queue':
      return {
        products: [...alarmProducts(resource.properties?.alarms)],
        customComment: 'Billed per request.',
        relatedAwsPricingDocs: { 'AWS SQS pricing': 'https://aws.amazon.com/sqs/pricing/' },
        underTheHoodLink: 'https://docs.stacktape.com/other-resources/sqs-queues/'
      };
    case 'state-machine':
      return {
        products: [],
        customComment: 'Billed per state transition.',
        relatedAwsPricingDocs: { 'AWS Step Functions pricing': 'https://aws.amazon.com/step-functions/pricing/' },
        underTheHoodLink: 'https://docs.stacktape.com/other-resources/state-machines/'
      };
    case 'uptime-check':
      return {
        products: [],
        customComment:
          'Uptime checks run as tiny scheduled Lambda functions in your account. Their cost is usually fully covered by the AWS Lambda free tier; beyond it, expect cents per month per monitored region.',
        relatedAwsPricingDocs: lambdaPricingDocs
      };
    case 'synthetic-test':
      return {
        products: [],
        customComment:
          'CloudWatch Synthetics charges ~$0.0012 per run (first 100 runs/month free), plus the underlying Lambda, S3 and CloudWatch Logs usage. A browser test at rate(5 minutes) costs roughly $15-20/month all-in; an API test lands closer to $11-13. Slower schedules cost proportionally less.',
        relatedAwsPricingDocs: { 'CloudWatch pricing (Synthetics)': 'https://aws.amazon.com/cloudwatch/pricing/' }
      };
    case 'upstash-redis':
      return {
        products: [productsInfo.UpstashRedis.commands()],
        relatedAwsPricingDocs: { 'Upstash pricing': 'https://upstash.com/pricing' },
        underTheHoodLink: 'https://docs.stacktape.com/3rd-party-resources/upstash-redis/'
      };
    case 'user-auth-pool':
      return {
        products: [productsInfo.AmazonCognito.mau()],
        relatedAwsPricingDocs: { 'AWS Cognito pricing': 'https://aws.amazon.com/cognito/pricing/' },
        underTheHoodLink: 'https://docs.stacktape.com/security-resources/user-auth-pools/'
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

/** The breakdown key of the stack-level NAT entry; it is not a resource name, which cannot contain a space. */
export const NAT_BREAKDOWN_KEY = 'vpc nat';

/**
 * NAT is a stack-level cost that exists when a container workload uses the private subnets or when `vpc.nat` is set
 * and a function joins the VPC. Each zone costs one gateway (or one instance) plus its public IP. In the shared
 * non-production network, the stage uses the shared NAT instance, which its own stack pays for.
 */
const getNatPricingPlan = (stackConfig: StacktapeConfig, context: EstimateContext): ResourcePricingPlan | null => {
  // A reused VPC brings its owner's NAT; this stack pays nothing for it.
  if (stackConfig.stackConfig?.vpc?.reuseVpc) return null;
  const rawNat = stackConfig.stackConfig?.nat;
  const nat = typeof rawNat === 'string' ? { type: rawNat } : rawNat;
  const resources = Object.values(stackConfig.resources ?? {});
  const containerUsesNat = resources.some(
    (resource) =>
      (resource as { properties?: { usePrivateSubnetsWithNAT?: boolean } }).properties?.usePrivateSubnetsWithNAT
  );
  const functionUsesNat =
    Boolean(nat) &&
    resources.some(
      (resource) => (resource as { properties?: { joinDefaultVpc?: boolean } }).properties?.joinDefaultVpc
    );
  if (!containerUsesNat && !functionUsesNat) return null;
  if (context.sharedNetwork) {
    return {
      products: [],
      customComment:
        'This stage uses the shared NAT instance of the non-production network in this region. Its stack pays for it once for all such stages.'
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
        : [
            {
              ...productsInfo.AmazonEC2.instance({
                instanceType: nat?.instanceSize || DEFAULT_NAT_INSTANCE_SIZE,
                operatingSystem: 'Linux'
              }),
              multiplier: zones
            },
            { ...productsInfo.AmazonEC2.publicIp(), multiplier: zones }
          ],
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
    ...Object.fromEntries(Object.entries(details).filter(([, value]) => value !== undefined))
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
  for (const [resourceName, resource] of Object.entries(stackConfig.resources ?? {})) {
    try {
      const plan = getResourcePricingPlan(resource);
      if (plan.unpricedReason) unpricedReasons[resourceName] = plan.unpricedReason;
      else plans[resourceName] = plan;
    } catch (error) {
      console.error(error);
      unpricedReasons[resourceName] = 'Its configuration could not be read for pricing.';
    }
  }
  try {
    const natPlan = getNatPricingPlan(stackConfig, context);
    if (natPlan) plans[NAT_BREAKDOWN_KEY] = natPlan;
  } catch (error) {
    console.error(error);
    unpricedReasons[NAT_BREAKDOWN_KEY] = 'The NAT configuration could not be read for pricing.';
  }

  const productNames = Object.values(plans).flatMap(({ products }) => products.map(({ name }) => name));
  const prices = productNames.length
    ? await priceSource.getPrices(productNames).catch((error): PricingInfo => {
        // Every product is then reported without a price, never as free.
        console.error(error);
        return {};
      })
    : {};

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
