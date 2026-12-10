import { describe, expect, test } from 'bun:test';
import type { SpendSubject } from '../../../spendStop/contract';
import { testPrices } from './spend.fixture';
import { hourlyRate, metricsPerSubject, NOT_COUNTED, watchedSubjects } from './meters';

const physicalIds = {
  WorkerFunction: { physicalId: 'shop-staging-worker', type: 'AWS::Lambda::Function' },
  WebCluster: { physicalId: 'shop-staging-web-cluster', type: 'AWS::ECS::Cluster' },
  WebService: {
    physicalId: 'arn:aws:ecs:eu-west-1:1:service/shop-staging-web-cluster/shop-web-Abc',
    type: 'AWS::ECS::Service'
  },
  DbInstance0: { physicalId: 'shop-db-0', type: 'AWS::RDS::DBInstance' },
  DbInstance1: { physicalId: 'shop-db-1', type: 'AWS::RDS::DBInstance' },
  OrdersTable: { physicalId: 'shop-orders', type: 'AWS::DynamoDB::GlobalTable' },
  ApiHttpApi: { physicalId: 'a1b2c3', type: 'AWS::ApiGatewayV2::Api' },
  WorkerLogGroup: { physicalId: '/aws/lambda/shop-staging-worker', type: 'AWS::Logs::LogGroup' },
  NatGateway0: { physicalId: 'nat-0123', type: 'AWS::EC2::NatGateway' },
  CdnDistribution0: { physicalId: 'E123', type: 'AWS::CloudFront::Distribution' }
};

const subjects: SpendSubject[] = [
  {
    meter: 'lambda',
    resourceName: 'worker',
    functionName: 'shop-staging-worker',
    functionLogicalId: 'WorkerFunction',
    memoryMb: 1024,
    arm: false,
    provisionedConcurrency: false,
    triggers: [],
    otherIngress: [],
    publicIngress: false
  },
  {
    meter: 'fargate',
    resourceName: 'web',
    clusterLogicalId: 'WebCluster',
    serviceLogicalId: 'WebService',
    scaling: null,
    vcpu: 1,
    memoryGb: 2,
    arm: false
  },
  { meter: 'aurora-acu', resourceName: 'db', instanceLogicalIds: ['DbInstance0', 'DbInstance1'] },
  { meter: 'dynamodb-requests', resourceName: 'orders', tableLogicalId: 'OrdersTable' },
  { meter: 'http-api-requests', resourceName: 'api', apiLogicalId: 'ApiHttpApi' },
  { meter: 'log-ingestion', resourceName: 'worker', logGroupLogicalIds: ['WorkerLogGroup'] }
];

const watched = watchedSubjects({ subjects, discover: ['nat-data', 'cdn-data'], physicalIds, prices: testPrices });
const subject = (key: string) => watched.find((candidate) => candidate.key === key)!;
const GIB = 1024 ** 3;

describe('spend meters', () => {
  test('a function: duration times configured memory, plus requests, counting each invocation once', () => {
    const lambda = subject('worker:lambda');
    expect(lambda.queries.map(({ metricName, stat }) => `${metricName}/${stat}`)).toEqual([
      'Duration/Sum',
      'Invocations/Sum'
    ]);
    // 100 one-second invocations at 1 GiB are 100 GB-seconds, not 100 × 100.
    const usd = lambda.windowUsd([100 * 1000, 100])!;
    expect(usd).toBeCloseTo(100 * 0.0000166667 + 100 * 0.0000002, 12);
    expect(hourlyRate(usd)).toBeCloseTo(usd * 12, 12);
  });

  test('a container service: task minutes of the window times the task shape', () => {
    const fargate = subject('web:fargate');
    expect(fargate.queries[0]!.dimensions).toEqual([
      { Name: 'ClusterName', Value: 'shop-staging-web-cluster' },
      { Name: 'ServiceName', Value: 'shop-web-Abc' }
    ]);
    // Three tasks for the whole five minutes: 15 task-minutes, a quarter of an hour.
    expect(fargate.windowUsd([15])!).toBeCloseTo(0.25 * (1 * 0.04048 + 2 * 0.004445), 10);
  });

  test('Aurora: the average capacity of each instance for the window', () => {
    const aurora = subject('db:aurora-acu');
    expect(aurora.queries).toHaveLength(2);
    expect(aurora.windowUsd([2, 0.5])!).toBeCloseTo((2.5 / 12) * 0.14, 10);
  });

  test('DynamoDB, HTTP API and log ingestion', () => {
    expect(subject('orders:dynamodb-requests').windowUsd([1_000_000, 2_000_000])!).toBeCloseTo(0.705 + 0.283, 10);
    expect(subject('api:http-api-requests').windowUsd([1_000_000])!).toBeCloseTo(1.11, 10);
    expect(subject('worker:log-ingestion').windowUsd([2 * GIB])!).toBeCloseTo(1.14, 10);
  });

  test('NAT gateways and CDNs are found by their type; NAT counts each byte once, plus internet egress', () => {
    const nat = subject('NatGateway0:nat-data');
    expect(nat.windowUsd([1 * GIB, 3 * GIB])!).toBeCloseTo(4 * 0.048 + 1 * 0.09, 10);
    const cdn = subject('CdnDistribution0:cdn-data');
    expect(cdn.queries[0]!.usEast1).toBe(true);
    expect(cdn.windowUsd([10 * GIB])!).toBeCloseTo(0.85, 10);
  });

  test('a resource missing from the stack is not watched, and an unknown price estimates nothing', () => {
    const without = watchedSubjects({
      subjects,
      discover: [],
      physicalIds: { WorkerFunction: physicalIds.WorkerFunction },
      prices: { ...testPrices, lambdaRequest: null }
    });
    expect(without.map(({ key }) => key)).toEqual(['worker:lambda']);
    expect(without[0]!.windowUsd([1000, 1])).toBeNull();
  });

  test('metric counts and what each meter does not count', () => {
    expect(subjects.map(metricsPerSubject)).toEqual([2, 1, 2, 2, 1, 1]);
    for (const list of Object.values(NOT_COUNTED)) expect(list.length).toBeGreaterThan(0);
  });
});
