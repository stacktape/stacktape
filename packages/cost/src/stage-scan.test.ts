import { describe, expect, test } from 'bun:test';
import type { StacktapeConfig } from '@stacktape/config';
import { findPricedDirectives, resolveKnownDirectives } from './stage-scan';

const SECRET = "$Secret('value')";
const PARAM = "$ResourceParam('db', 'connectionString')";
const ARGS = "$CliArgs('size')";

const configOf = (resources: Record<string, unknown>, stackConfig?: Record<string, unknown>) =>
  ({ serviceName: 'shop', resources, ...(stackConfig ? { stackConfig } : {}) }) as unknown as StacktapeConfig;

/** A web service, a database and a function as most stacks have them, with directives only where no price depends. */
const realistic = () => ({
  api: {
    type: 'web-service',
    properties: {
      packaging: { type: 'stacktape-image-buildpack', properties: { entryfilePath: 'src/index.ts' } },
      resources: { cpu: 0.25, memory: 512 },
      environment: [
        { name: 'DATABASE_URL', value: PARAM },
        { name: 'STRIPE_KEY', value: SECRET }
      ],
      connectTo: ['db']
    }
  },
  db: {
    type: 'relational-database',
    properties: {
      credentials: { masterUserName: SECRET, masterUserPassword: SECRET },
      engine: { type: 'postgres', properties: { primaryInstance: { instanceSize: 'db.t4g.micro' } } }
    }
  },
  worker: {
    type: 'function',
    properties: {
      packaging: { type: 'stacktape-lambda-buildpack', properties: { entryfilePath: 'src/worker.ts' } },
      memory: 1024,
      environment: [{ name: 'DATABASE_URL', value: PARAM }]
    }
  }
});

describe('findPricedDirectives', () => {
  test('a web service and a database with a $Secret() password and $ResourceParam() environment have none', () => {
    expect(findPricedDirectives(configOf(realistic()))).toEqual([]);
  });

  // Each case puts a directive where it cannot change the price: the stack must still be compared.
  test.each([
    [
      'redis password',
      { type: 'redis-cluster', properties: { defaultUserPassword: SECRET, instanceSize: 'cache.t4g.micro' } }
    ],
    [
      'MongoDB Atlas admin',
      {
        type: 'mongo-db-atlas-cluster',
        properties: { clusterTier: 'M10', adminUserCredentials: { userName: SECRET, password: SECRET } }
      }
    ],
    [
      'user pool identity provider',
      {
        type: 'user-auth-pool',
        properties: {
          identityProviders: [{ type: 'Google', clientId: PARAM, clientSecret: SECRET, providerDetails: { x: SECRET } }]
        }
      }
    ],
    [
      'hosting bucket injected environment',
      { type: 'hosting-bucket', properties: { injectEnvironment: [{ name: 'API', value: PARAM }] } }
    ],
    ['deployment script parameters', { type: 'deployment-script', properties: { parameters: { url: PARAM } } }],
    [
      'custom resource properties',
      { type: 'custom-resource-instance', properties: { resourceProperties: { token: SECRET } } }
    ],
    [
      'log forwarding key',
      {
        type: 'function',
        properties: { logging: { logForwarding: { type: 'datadog', properties: { apiKey: SECRET } } } }
      }
    ],
    [
      'database name',
      { type: 'relational-database', properties: { dbName: PARAM, engine: { type: 'postgres', properties: {} } } }
    ],
    [
      'description and tags',
      { type: 'function', properties: { description: PARAM, tags: [{ name: 'owner', value: PARAM }] } }
    ],
    ['certificate', { type: 'application-load-balancer', properties: { customCertificateArns: [PARAM] } }],
    ['encryption key', { type: 'kinesis-stream', properties: { kmsKeyArn: PARAM } }],
    [
      'container secrets',
      { type: 'batch-job', properties: { container: { secrets: [{ name: 'KEY', value: SECRET }] } } }
    ],
    [
      'alarm description',
      {
        type: 'function',
        properties: {
          alarms: [{ trigger: { type: 'lambda-error-rate', properties: { thresholdPercent: 5 } }, description: PARAM }]
        }
      }
    ]
  ])('%s does not count', (_name, resource) => {
    expect(findPricedDirectives(configOf({ ...realistic(), other: resource }))).toEqual([]);
  });

  // Each case puts a directive into a setting the estimate reads: that resource is named and the comparison skipped.
  test.each([
    ['service CPU', { type: 'web-service', properties: { resources: { cpu: ARGS, memory: 512 } } }],
    ['function memory', { type: 'function', properties: { memory: ARGS } }],
    [
      'database instance size',
      {
        type: 'relational-database',
        properties: { engine: { type: 'postgres', properties: { primaryInstance: { instanceSize: ARGS } } } }
      }
    ],
    ['database engine', { type: 'relational-database', properties: { engine: { type: ARGS } } }],
    ['scaling', { type: 'web-service', properties: { scaling: { minInstances: ARGS } } }],
    ['redis size', { type: 'redis-cluster', properties: { defaultUserPassword: SECRET, instanceSize: ARGS } }],
    ['Atlas tier', { type: 'mongo-db-atlas-cluster', properties: { clusterTier: ARGS } }],
    ['private subnets', { type: 'worker-service', properties: { usePrivateSubnetsWithNAT: ARGS } }],
    ['alarms', { type: 'function', properties: { alarms: ARGS } }],
    ['overrides', { type: 'function', overrides: { lambda: { MemorySize: ARGS } } }]
  ])('%s counts', (_name, resource) => {
    expect(findPricedDirectives(configOf({ ...realistic(), other: resource }))).toEqual(['other']);
  });

  test('the NAT and the VPC count', () => {
    expect(findPricedDirectives(configOf(realistic(), { nat: { type: 'ec2', instanceSize: ARGS } }))).toEqual([
      'stackConfig.nat'
    ]);
    expect(findPricedDirectives(configOf(realistic(), { vpc: { reuseVpc: { vpcId: PARAM } } }))).toEqual([
      'stackConfig.vpc'
    ]);
  });
});

describe('directives the scan can resolve itself', () => {
  test('`$Stage()`, `$Region()` and `$AwsAccountId()` are replaced, so a size set from them is priced', () => {
    const config = configOf(
      {
        db: {
          type: 'relational-database',
          properties: {
            engine: { type: 'postgres', properties: { primaryInstance: { instanceSize: '$Stage()' } } },
            tagsFrom: ['$Region()', '$AwsAccountId()']
          }
        }
      },
      { nat: '$Stage()' }
    );
    expect(findPricedDirectives(config)).toEqual(['db', 'stackConfig.nat']);
    const resolved = resolveKnownDirectives(config, {
      stage: 'db.t4g.micro',
      region: 'eu-west-1',
      awsAccountId: '111111111111'
    });
    expect(findPricedDirectives(resolved)).toEqual([]);
    expect(resolved.resources.db).toMatchObject({
      properties: {
        engine: { properties: { primaryInstance: { instanceSize: 'db.t4g.micro' } } },
        tagsFrom: ['eu-west-1', '111111111111']
      }
    });
  });

  test.each([
    ['production', undefined, { instanceSize: 'db.r6g.large', multiAz: true }],
    ['staging', undefined, { instanceSize: 'db.t4g.micro', multiAz: false }],
    ['staging', 'production', { instanceSize: 'db.r6g.large', multiAz: true }]
  ])(
    '`$IsProd()` and `$IfProd()` on %s with the stage type %s give what was deployed',
    (stage, stageType, expected) => {
      const primaryInstance = { instanceSize: "$IfProd('db.r6g.large', 'db.t4g.micro')", multiAz: '$IsProd()' };
      const config = configOf(
        {
          db: {
            type: 'relational-database',
            properties: { engine: { type: 'postgres', properties: { primaryInstance } } }
          }
        },
        stageType ? { stageType } : undefined
      );
      const resolved = resolveKnownDirectives(config, { stage, region: 'eu-west-1', awsAccountId: '1' });
      expect(findPricedDirectives(resolved)).toEqual([]);
      expect(resolved.resources.db).toMatchObject({
        properties: { engine: { properties: { primaryInstance: expected } } }
      });
    }
  );

  test('other directives, and a directive inside a longer value, stay as written', () => {
    const config = configOf({
      api: { type: 'web-service', properties: { resources: { cpu: ARGS }, name: 'api-$Stage()' } }
    });
    const resolved = resolveKnownDirectives(config, { stage: 'dev', region: 'eu-west-1', awsAccountId: '1' });
    expect(findPricedDirectives(resolved)).toEqual(['api']);
    expect(resolved.resources.api).toMatchObject({ properties: { name: 'api-$Stage()' } });
  });

  test('a user pool’s sender address and triggers never stop the comparison', () => {
    expect(
      findPricedDirectives(
        configOf({
          auth: {
            type: 'user-auth-pool',
            properties: {
              emailConfiguration: { sesAddressArn: PARAM },
              hooks: { postConfirmation: PARAM, customMessage: PARAM }
            }
          }
        })
      )
    ).toEqual([]);
  });
});
