import type { NormalizedRelationalDatabaseEngine } from '@stacktape/config/relational-database-engines';

/** A product the estimator asks prices for. Its name is the key in the price table and the snapshot. */
export type ProductInfo = {
  name: string;
  description: string;
  /** `flat` is billed for every hour (or month) the resource exists; `pay-per-use` only for what is used. */
  priceModel: 'flat' | 'pay-per-use';
  /** A flat price quoted per month although its unit does not say so (CloudWatch alarms: unit "Alarms"). */
  period?: 'month';
  /** Set for a charge billed by another company than AWS. */
  vendor?: string;
};

export const ALL_REGIONS_MACRO = 'ALL_REGIONS';

export const productsInfo = {
  AmazonECS: {
    cpu: ({
      cpuArchitecture = 'AMD64',
      operatingSystem = 'Linux'
    }: {
      cpuArchitecture?: 'AMD64' | 'ARM';
      operatingSystem?: 'Windows' | 'Linux';
    }) => {
      return {
        name: `ECS-cpu-${cpuArchitecture || 'AMD64'}-${operatingSystem || 'Linux'}`,
        description: 'Fargate vCPU',
        priceModel: 'flat'
      };
    },
    memory: ({
      cpuArchitecture = 'AMD64',
      operatingSystem = 'Linux'
    }: {
      cpuArchitecture?: 'AMD64' | 'ARM';
      operatingSystem?: 'Windows' | 'Linux';
    }) => {
      return {
        name: `ECS-memory-${cpuArchitecture || 'AMD64'}-${operatingSystem || 'Linux'}`,
        description: 'Fargate memory (GB)',
        priceModel: 'flat'
      };
    },
    storage: () => {
      return { name: 'ECS-storage', description: 'Fargate ephemeral storage', priceModel: 'flat' };
    }
  },
  AmazonEFS: {
    storage: () => {
      return { name: 'EFS-storage', description: 'EFS storage', priceModel: 'pay-per-use' };
    },
    elasticReads: () => {
      return { name: 'EFS-elastic-reads', description: 'EFS reads', priceModel: 'pay-per-use' };
    },
    elasticWrites: () => {
      return { name: 'EFS-elastic-writes', description: 'EFS writes', priceModel: 'pay-per-use' };
    },
    provisionedThroughput: () => {
      return {
        name: 'EFS-provisioned-throughput',
        description: 'EFS provisioned throughput',
        priceModel: 'flat'
      };
    }
  },
  AmazonElastiCache: {
    /** Redis OSS keeps the historical name; Valkey nodes have their own, lower rate. */
    instance: ({ instanceType, engine = 'redis' }: { instanceType: string; engine?: 'redis' | 'valkey' }) => ({
      name:
        engine === 'valkey' ? `ElastiCache-instance-valkey-${instanceType}` : `ElastiCache-instance-${instanceType}`,
      description: engine === 'valkey' ? 'ElastiCache Valkey node' : 'ElastiCache Redis OSS node',
      priceModel: 'flat'
    }),
    /** Historical name, now only the Redis OSS data-storage rate. The estimator uses the engine-specific meters. */
    serverless: () => ({
      name: 'ElastiCache-serverless',
      description: 'ElastiCache Serverless data stored (Redis OSS)',
      priceModel: 'pay-per-use'
    }),
    serverlessStorage: ({ engine }: { engine: 'redis' | 'valkey' }): ProductInfo => ({
      name: `ElastiCache-serverless-storage-${engine}`,
      description: `ElastiCache Serverless data stored (${engine === 'valkey' ? 'Valkey' : 'Redis OSS'})`,
      priceModel: 'pay-per-use'
    }),
    serverlessEcpu: ({ engine }: { engine: 'redis' | 'valkey' }): ProductInfo => ({
      name: `ElastiCache-serverless-ecpu-${engine}`,
      description: `ElastiCache Serverless processing units (${engine === 'valkey' ? 'Valkey' : 'Redis OSS'})`,
      priceModel: 'pay-per-use'
    })
  },

  AmazonVPC: {
    natGateway: (): ProductInfo => ({
      name: 'VPC-nat-gateway',
      description: 'NAT Gateway hours',
      priceModel: 'flat'
    }),
    natGatewayData: (): ProductInfo => ({
      name: 'VPC-nat-gateway-data',
      description: 'Data processed by the NAT Gateways',
      priceModel: 'pay-per-use'
    })
  },
  AmazonEC2: {
    /** gp3 EBS volumes, such as the root volume of an instance. */
    ebsGp3Storage: (): ProductInfo => ({
      name: 'EC2-ebs-gp3-storage',
      description: 'EBS gp3 volume storage',
      priceModel: 'flat'
    }),
    publicIp: () => {
      return {
        name: 'EC2-public-ip',
        description: 'Public IPv4 address',
        priceModel: 'flat'
      };
    },
    instance: ({ instanceType, operatingSystem }: { instanceType: string; operatingSystem: string | 'Linux' }) => {
      return {
        name: `EC2-instance-${instanceType}-${operatingSystem}`,
        description: 'EC2 instance',
        priceModel: 'flat'
      };
    },
    loadBalancer: ({ type }: { type: 'network' | 'application' }) => {
      return {
        name: `EC2-load-balancer-${type}`,
        description: `${type === 'application' ? 'Application' : 'Network'} load balancer`,
        priceModel: 'flat'
      };
    },
    loadBalancerLcu: ({ type }: { type: 'network' | 'application' }) => {
      return {
        name: `EC2-load-balancer-lcu-${type}`,
        description: `${type === 'application' ? 'Application' : 'Network'} load balancer capacity units`,
        priceModel: 'pay-per-use'
      };
    }
  },
  AmazonRDS: {
    instance: ({
      instanceType,
      databaseEngine
    }: {
      instanceType: string;
      databaseEngine: NormalizedRelationalDatabaseEngine;
    }) => {
      return {
        name: `RDS-instance-${instanceType}-${databaseEngine}`,
        description: 'Database instance',
        priceModel: 'flat'
      };
    },
    serverless: ({ databaseEngine }: { databaseEngine: NormalizedRelationalDatabaseEngine }) => {
      return {
        name: `RDS-serverless-${databaseEngine}`,
        description: 'Aurora Serverless v1 capacity',
        priceModel: 'flat'
      };
    },
    serverlessV2: ({ databaseEngine }: { databaseEngine: NormalizedRelationalDatabaseEngine }) => {
      return {
        name: `RDS-serverless-V2-${databaseEngine}`,
        description: 'Aurora Serverless v2 capacity',
        priceModel: 'flat'
      };
    },
    instanceMultiAz: ({
      instanceType,
      databaseEngine
    }: {
      instanceType: string;
      databaseEngine: NormalizedRelationalDatabaseEngine;
    }): ProductInfo => ({
      name: `RDS-instance-multi-az-${instanceType}-${databaseEngine}`,
      description: 'Database instance (Multi-AZ)',
      priceModel: 'flat'
    }),
    /** gp3, the storage type Stacktape creates for RDS instances. */
    gp3Storage: ({
      databaseEngine,
      multiAz
    }: {
      databaseEngine: NormalizedRelationalDatabaseEngine;
      multiAz: boolean;
    }): ProductInfo => ({
      name: multiAz ? `RDS-gp3-storage-multi-az-${databaseEngine}` : `RDS-gp3-storage-${databaseEngine}`,
      description: multiAz ? 'Database storage (gp3, Multi-AZ)' : 'Database storage (gp3)',
      priceModel: 'flat'
    }),
    /** Aurora I/O-Optimized clusters bill other instance, capacity and storage rates, and no I/O requests. */
    instanceIoOptimized: ({
      instanceType,
      databaseEngine
    }: {
      instanceType: string;
      databaseEngine: NormalizedRelationalDatabaseEngine;
    }): ProductInfo => ({
      name: `RDS-instance-io-optimized-${instanceType}-${databaseEngine}`,
      description: 'Database instance (Aurora I/O-Optimized)',
      priceModel: 'flat'
    }),
    serverlessV2IoOptimized: ({
      databaseEngine
    }: {
      databaseEngine: NormalizedRelationalDatabaseEngine;
    }): ProductInfo => ({
      name: `RDS-serverless-V2-io-optimized-${databaseEngine}`,
      description: 'Aurora Serverless v2 capacity (I/O-Optimized)',
      priceModel: 'flat'
    }),
    auroraIoOptimizedStorage: (): ProductInfo => ({
      name: 'RDS-aurora-io-optimized-storage',
      description: 'Aurora storage (I/O-Optimized)',
      priceModel: 'pay-per-use'
    }),
    auroraIoRequests: (): ProductInfo => ({
      name: 'RDS-aurora-io-requests',
      description: 'Aurora I/O requests',
      priceModel: 'pay-per-use'
    }),
    /** gp2 for RDS instances (historical); Aurora storage for Aurora engines. */
    storage: ({ databaseEngine }: { databaseEngine: NormalizedRelationalDatabaseEngine }) => {
      return {
        name: `RDS-gp2-storage-${databaseEngine}`,
        description: 'Database storage',
        priceModel: 'flat'
      };
    }
  },
  AtlasMongo: {
    cluster: ({ clusterTier }: { clusterTier: string }): ProductInfo => {
      const simplifiedTier = String(clusterTier).split('_')[0].split(' ')[0];
      return {
        name: `Atlas-MongoDB-${simplifiedTier}`,
        description: 'MongoDB Atlas cluster',
        priceModel: 'flat',
        vendor: 'MongoDB Atlas'
      };
    }
  },
  awswaf: {
    firewall: () => ({ name: 'WAF-firewall', description: 'Web application firewall', priceModel: 'flat' }),
    firewallRule: () => ({
      name: 'WAF-firewall-rule',
      description: 'Firewall rules and rule groups',
      priceModel: 'flat'
    }),
    firewallRequests: () => ({
      name: 'WAF-firewall-requests',
      description: 'Requests inspected by the firewall',
      priceModel: 'pay-per-use'
    })
  },
  AmazonES: {
    instance: ({ instanceType }: { instanceType: string }) => {
      return {
        name: `OpenSearch-instance-${instanceType}`,
        description: 'OpenSearch instance',
        priceModel: 'flat'
      };
    },
    serverless: () => {
      return {
        name: 'OpenSearch-serverless',
        description: 'OpenSearch Serverless',
        priceModel: 'pay-per-use'
      };
    },
    storage: ({ storageMedia }: { storageMedia: 'GP2' | 'GP3' | 'Managed-Storage' }) => {
      return { name: `OpenSearch-storage-${storageMedia}`, description: 'OpenSearch storage', priceModel: 'flat' };
    },
    storageIops: () => {
      return {
        name: 'OpenSearch-storage-iops',
        description: 'OpenSearch storage IOPS (3,000 IOPS free for volumes up to 1024 GiB)',
        priceModel: 'flat'
      };
    },
    storageThroughput: () => {
      return {
        name: 'OpenSearch-storage-throughput',
        description: 'OpenSearch storage throughput (125 MiB/s free for volumes up to 170 GiB)',
        priceModel: 'flat'
      };
    }
  },
  AmazonS3: {
    storage: () => ({
      name: 'S3-storage',
      description: 'S3 storage',
      priceModel: 'pay-per-use'
    }),
    apiPutRequests: () => ({
      name: 'S3-put-requests',
      description: 'S3 PUT, COPY, POST and LIST requests',
      priceModel: 'pay-per-use'
    }),
    apiGetRequests: () => ({
      name: 'S3-get-requests',
      description: 'S3 GET and other requests',
      priceModel: 'pay-per-use'
    })
  },
  AmazonDynamoDB: {
    provisionedWriteCapacity: () => ({
      name: 'DynamoDB-provisioned-write',
      description: 'DynamoDB provisioned write capacity',
      priceModel: 'flat'
    }),
    provisionedReadCapacity: () => ({
      name: 'DynamoDB-provisioned-read',
      description: 'DynamoDB provisioned read capacity',
      priceModel: 'flat'
    }),
    onDemandWriteCapacity: () => ({
      name: 'DynamoDB-onDemand-write',
      description: 'DynamoDB writes',
      priceModel: 'pay-per-use'
    }),
    onDemandReadCapacity: () => ({
      name: 'DynamoDB-onDemand-read',
      description: 'DynamoDB reads',
      priceModel: 'pay-per-use'
    }),
    storage: () => ({
      name: 'DynamoDB-storage',
      description: 'DynamoDB storage',
      priceModel: 'pay-per-use'
    }),
    pitrStorage: () => ({
      name: 'DynamoDB-pitr-storage',
      description: 'DynamoDB point-in-time recovery storage',
      priceModel: 'pay-per-use'
    })
  },
  AmazonApiGateway: {
    httpApiRequests: () => ({
      name: 'ApiGateway-http-api-requests',
      description: 'HTTP API requests',
      priceModel: 'pay-per-use'
    })
  },
  AWSLambda: {
    request: () => ({
      name: 'Lambda-price-per-request',
      description: 'Lambda requests',
      priceModel: 'pay-per-use'
    }),
    duration: () => ({
      name: 'Lambda-execution-time',
      description: 'Lambda compute',
      priceModel: 'pay-per-use'
    }),
    ephemeralStorage: () => ({
      name: 'Lambda-price-for-storage',
      description: 'Lambda ephemeral storage above 512 MB',
      priceModel: 'pay-per-use'
    }),
    requestEdge: () => ({
      name: 'Lambda-edge-price-per-request',
      description: 'Lambda@Edge requests',
      priceModel: 'pay-per-use'
    }),
    durationEdge: () => ({
      name: 'Lambda-edge-execution-time',
      description: 'Lambda@Edge compute',
      priceModel: 'pay-per-use'
    }),
    durationProvisioned: ({ arm }: { arm: boolean }): ProductInfo => ({
      name: arm ? 'Lambda-execution-time-provisioned-arm' : 'Lambda-execution-time-provisioned',
      description: arm
        ? 'Lambda compute within provisioned concurrency (arm64)'
        : 'Lambda compute within provisioned concurrency',
      priceModel: 'pay-per-use'
    }),
    durationArm: (): ProductInfo => ({
      name: 'Lambda-execution-time-arm',
      description: 'Lambda compute (arm64)',
      priceModel: 'pay-per-use'
    }),
    provisionedConcurrency: ({ arm }: { arm: boolean }): ProductInfo => ({
      name: arm ? 'Lambda-provisioned-concurrency-arm' : 'Lambda-provisioned-concurrency',
      description: 'Provisioned concurrency (billed every second it is configured)',
      priceModel: 'flat'
    }),
    durableOperations: (): ProductInfo => ({
      name: 'Lambda-durable-operations',
      description: 'Durable operations (each step, wait and callback of a run)',
      priceModel: 'pay-per-use'
    }),
    durableDataWritten: (): ProductInfo => ({
      name: 'Lambda-durable-data-written',
      description: 'Data written by durable runs',
      priceModel: 'pay-per-use'
    }),
    durableDataRetained: (): ProductInfo => ({
      name: 'Lambda-durable-data-retained',
      description: 'Run history retained',
      priceModel: 'pay-per-use'
    })
  },
  AmazonCloudWatch: {
    alarm: (): ProductInfo => ({
      name: 'CloudWatch-alarm',
      description: 'CloudWatch alarms (per metric an alarm watches)',
      priceModel: 'flat',
      period: 'month'
    }),
    logsIngestion: (): ProductInfo => ({
      name: 'CloudWatch-logs-ingestion',
      description: 'Log data ingested into CloudWatch',
      priceModel: 'pay-per-use'
    }),
    logsStorage: (): ProductInfo => ({
      name: 'CloudWatch-logs-storage',
      description: 'Log data stored in CloudWatch',
      priceModel: 'pay-per-use'
    }),
    /** A custom metric, billed per metric and month (the first price tier). */
    customMetric: (): ProductInfo => ({
      name: 'CloudWatch-custom-metric',
      description: 'CloudWatch custom metrics',
      priceModel: 'flat',
      period: 'month'
    })
  },
  AWSCloudMap: {
    /** One registered service instance (a running task), billed per month. */
    registeredResource: (): ProductInfo => ({
      name: 'CloudMap-registered-resource',
      description: 'Cloud Map registered instances (one per running task)',
      priceModel: 'flat',
      period: 'month'
    }),
    apiCalls: (): ProductInfo => ({
      name: 'CloudMap-api-calls',
      description: 'Cloud Map discovery calls',
      priceModel: 'pay-per-use'
    })
  },
  AmazonRoute53: {
    /** A hosted zone, billed per month (the first 25 zones of an account). */
    hostedZone: (): ProductInfo => ({
      name: 'Route53-hosted-zone',
      description: 'Route 53 hosted zone',
      priceModel: 'flat',
      period: 'month'
    })
  },
  AWSEvents: {
    publishedMessages: () => ({
      name: 'Events-published-messages',
      description: 'EventBridge events',
      priceModel: 'pay-per-use'
    })
  },
  AmazonCloudFront: {
    requests: () => ({
      name: 'CloudFront-price-per-10000-req',
      description: 'CloudFront requests',
      priceModel: 'pay-per-use'
    })
  },

  UpstashRedis: {
    commands: (): ProductInfo => ({
      name: 'UpstashRedis-price-per-100k-commands',
      description: 'Upstash commands',
      priceModel: 'pay-per-use',
      vendor: 'Upstash'
    })
  },
  AmazonCognito: {
    mau: () => ({
      name: 'Cognito-mau',
      description: 'Cognito monthly active users',
      priceModel: 'pay-per-use'
    })
  }
} as const satisfies Record<string, Record<string, (options: never) => ProductInfo>>;
