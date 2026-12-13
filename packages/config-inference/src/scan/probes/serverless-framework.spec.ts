/**
 * The serverless.yml importer: declared functions arrive with their declared triggers.
 *
 * The property under protection is the trigger gap: a handler the framework invokes over HTTP must
 * not compose into a function nothing can call. And the reverse discipline — a handler whose file
 * does not exist, or an event kind whose wiring belongs to another stack, is an honest non-claim.
 */

import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'bun:test';
import { assembleCandidateFacts } from '../assemble';
import { lambdaSourceProbe } from './lambda-source';
import { serverlessFrameworkProbe } from './serverless-framework';

let root: string;

afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

const makeRepo = async (files: Record<string, string>): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), 'stp-sls-'));
  await Promise.all(
    Object.entries(files).map(async ([path, contents]) => {
      const absolute = join(directory, path);
      await mkdir(join(absolute, '..'), { recursive: true });
      await writeFile(absolute, contents, 'utf8');
    })
  );
  return directory;
};

describe('the serverless framework probe', () => {
  it('reads functions with their HTTP routes and schedules', async () => {
    root = await makeRepo({
      'serverless.yml': [
        'service: orders',
        'provider:',
        '  name: aws',
        '  runtime: nodejs20.x',
        'functions:',
        '  createOrder:',
        '    handler: src/handlers/create.main',
        '    events:',
        '      - httpApi: POST /orders',
        '# additional configuration\n'.repeat(410),
        '  nightlyReport:',
        '    handler: src/handlers/report.main',
        '    events:',
        '      - schedule: rate(1 day)',
        ''
      ].join('\n'),
      'src/handlers/create.ts': 'export const main = async () => ({ statusCode: 201 });',
      'src/handlers/report.ts': 'export const main = async () => undefined;'
    });

    const { facts } = await assembleCandidateFacts({
      root,
      probes: [serverlessFrameworkProbe]
    });

    const create = facts.services.find((entry) => entry.name === 'createOrder');
    expect(create).toMatchObject({
      functionEntrypoint: 'src/handlers/create.ts',
      executionModel: 'per-request',
      language: 'typescript'
    });
    expect(create?.functionTriggers).toEqual([{ type: 'http', method: 'POST', path: '/orders' }]);

    const report = facts.services.find((entry) => entry.name === 'nightlyReport');
    expect(report?.functionTriggers).toEqual([{ type: 'schedule', rate: 'rate(1 day)' }]);
  });

  it('keeps IAM routes, and leaves out routes and events it cannot carry safely', async () => {
    root = await makeRepo({
      'serverless.yml': [
        'service: orders',
        'provider:',
        '  name: aws',
        '  timeout: 30',
        '  memorySize: 512',
        'functions:',
        '  api:',
        '    handler: handler.handler',
        '    timeout: 60',
        '    events:',
        '      - httpApi:',
        '          method: get',
        '          path: /internal',
        '          authorizer:',
        '            type: aws_iam',
        '      - httpApi:',
        '          method: get',
        '          path: /me',
        '          authorizer:',
        '            name: jwtAuth',
        '      - http:',
        '          method: post',
        '          path: partners',
        '          private: true',
        '      - sqs:',
        '          arn: !GetAtt Jobs.Arn',
        '          enabled: false',
        '      - sqs:',
        '          arn: !GetAtt Jobs.Arn',
        '          filterPatterns:',
        '            - body: { kind: [paid] }',
        '      - schedule:',
        '          rate: cron(0 9 * * ? *)',
        '          method: scheduler',
        '          timezone: Europe/Bratislava',
        '      - schedule:',
        '          rate: rate(1 day)',
        '          enabled: ${self:custom.nightly}',
        'resources:',
        '  Resources:',
        '    Jobs:',
        '      Type: AWS::SQS::Queue',
        ''
      ].join('\n'),
      'handler.js': 'exports.handler = async () => ({ statusCode: 200 });'
    });

    const { facts } = await assembleCandidateFacts({ root, probes: [serverlessFrameworkProbe] });
    const api = facts.services.find((entry) => entry.name === 'api');
    expect(api).toMatchObject({ functionTimeoutSeconds: 60, functionMemoryMb: 512 });
    expect(api?.functionHandler).toBeUndefined();
    expect(api?.functionTriggers).toEqual([
      { type: 'http', method: 'GET', path: '/internal', authorization: 'aws-iam' },
      {
        type: 'unmapped',
        reason: 'protected-route',
        sourceType: 'the HTTP route GET /me, which serverless.yml protects with the "jwtAuth" authorizer'
      },
      {
        type: 'unmapped',
        reason: 'protected-route',
        sourceType: 'the HTTP route POST /partners, which serverless.yml protects with an API key (private: true)'
      },
      { type: 'unmapped', reason: 'disabled', sourceType: 'the event from the jobQueue queue' },
      {
        type: 'unmapped',
        sourceType: "messages from the jobQueue queue that match its filterPatterns, which Stacktape can't filter"
      },
      { type: 'unmapped', sourceType: 'the schedule cron(0 9 * * ? *) with the Europe/Bratislava time zone' },
      // A variable init cannot resolve may be on or off; the schedule is left out and the import gap names it.
      { type: 'unmapped', reason: 'import-gap', sourceType: 'the schedule event 7' }
    ]);
    expect(facts.importGaps).toContainEqual({
      file: 'serverless.yml',
      object: 'functions.api.events.6',
      keys: ['schedule.enabled'],
      effect: 'omitted',
      concern: 'execution'
    });
  });

  it('refuses filters and payloads whose values are Serverless variables', async () => {
    root = await makeRepo({
      'serverless.yml': [
        'service: orders',
        'provider:',
        '  name: aws',
        'functions:',
        '  api:',
        '    handler: handler.handler',
        '    events:',
        '      - s3:',
        '          bucket: !Ref Files',
        '          event: s3:ObjectCreated:*',
        '          rules:',
        '            - prefix: ${self:custom.prefix}',
        '      - s3:',
        '          bucket: !Ref Files',
        '          event: s3:ObjectRemoved:*',
        '          rules:',
        '            - prefix: incoming/',
        '            - suffix: .csv',
        '      - sns:',
        '          arn: !Ref Orders',
        '          filterPolicy:',
        '            stage:',
        '              - ${sls:stage}',
        '      - schedule:',
        '          rate: rate(1 hour)',
        '          input:',
        '            tenant: ${env:TENANT}',
        'resources:',
        '  Resources:',
        '    Files:',
        '      Type: AWS::S3::Bucket',
        '    Orders:',
        '      Type: AWS::SNS::Topic',
        ''
      ].join('\n'),
      'handler.js': 'exports.handler = async () => undefined;'
    });

    const { facts } = await assembleCandidateFacts({ root, probes: [serverlessFrameworkProbe] });
    expect(facts.services[0]?.functionTriggers).toEqual([
      {
        type: 'unmapped',
        sourceType: "objects in the storageBucket bucket that match key rules Stacktape couldn't resolve"
      },
      {
        type: 'object-storage',
        dependencyName: 'storageBucket',
        eventType: 's3:ObjectRemoved:*',
        keyPrefix: 'incoming/',
        keySuffix: '.csv'
      },
      {
        type: 'unmapped',
        sourceType: "messages from the notificationsTopic topic that match a filterPolicy Stacktape couldn't resolve"
      },
      { type: 'unmapped', sourceType: "the schedule rate(1 hour) with an input Stacktape couldn't resolve" }
    ]);
  });

  it('skips a function whose handler file does not exist, rather than fabricating a path', async () => {
    root = await makeRepo({
      'serverless.yml': ['service: orders', 'functions:', '  ghost:', '    handler: src/missing.main', ''].join('\n')
    });

    const { facts } = await assembleCandidateFacts({
      root,
      probes: [serverlessFrameworkProbe]
    });
    expect(facts.services).toEqual([]);
  });

  it('quiets the pattern-matcher so declared handlers are not minted twice', async () => {
    root = await makeRepo({
      'serverless.yml': ['service: orders', 'functions:', '  create:', '    handler: handlers/create.handler', ''].join(
        '\n'
      ),
      'handlers/create.js': 'exports.handler = async () => ({ statusCode: 200 });'
    });

    const { facts } = await assembleCandidateFacts({
      root,
      probes: [serverlessFrameworkProbe, lambdaSourceProbe]
    });

    // One function, from the manifest that names its events — not a second from the file pattern.
    expect(facts.services.length).toBe(1);
    expect(facts.services[0]?.name).toBe('create');
  });

  it('imports local CloudFormation resources, trigger wiring, and environment names without values', async () => {
    root = await makeRepo({
      'serverless.yml': [
        'service: orders',
        'provider:',
        '  name: aws',
        '  environment:',
        '    TABLE_NAME: !Ref OrdersTable',
        '    STRIPE_SECRET_KEY: ${ssm:/orders/stripe}',
        'functions:',
        '  worker:',
        '    handler: src/worker.handler',
        '    events:',
        '      - sqs:',
        '          arn: !GetAtt JobsQueue.Arn',
        '          batchSize: 5',
        'resources:',
        '  Resources:',
        '    JobsQueue:',
        '      Type: AWS::SQS::Queue',
        '    OrdersTable:',
        '      Type: AWS::DynamoDB::Table',
        ''
      ].join('\n'),
      'src/worker.ts': 'export const handler = async () => undefined;'
    });

    const { facts } = await assembleCandidateFacts({
      root,
      probes: [serverlessFrameworkProbe]
    });
    const worker = facts.services.find((entry) => entry.name === 'worker');
    const byKind = Object.fromEntries(facts.dependencies.map((entry) => [entry.kind, entry]));

    expect(worker?.functionTriggers).toEqual([{ type: 'queue', dependencyName: 'jobQueue', batchSize: 5 }]);
    expect(worker?.environmentVariables.find((entry) => entry.name === 'TABLE_NAME')).toMatchObject({
      role: 'infra-dependency',
      dependencyName: 'mainTable'
    });
    expect(worker?.environmentVariables.find((entry) => entry.name === 'STRIPE_SECRET_KEY')?.role).toBe(
      'third-party-secret'
    );
    expect(byKind.queue).toMatchObject({
      consumedBy: ['worker'],
      hostingEvidence: 'deployment-manifest'
    });
    expect(byKind.queue?.currentlyHostedOn).toBeUndefined();
    expect(byKind.dynamodb).toMatchObject({
      consumedBy: ['worker'],
      addressedBy: ['TABLE_NAME']
    });
    expect(JSON.stringify(facts)).not.toContain('/orders/stripe');
  });

  it('resolves a provider environment name used as a local resource property', async () => {
    root = await makeRepo({
      'serverless.yml': [
        'service: todos',
        'provider:',
        '  name: aws',
        '  environment:',
        '    DYNAMODB_TABLE: ${self:service}-${sls:stage}',
        'functions:',
        '  create:',
        '    handler: todos/create.handler',
        'resources:',
        '  Resources:',
        '    TodosTable:',
        '      Type: AWS::DynamoDB::Table',
        '      Properties:',
        '        TableName: ${self:provider.environment.DYNAMODB_TABLE}',
        ''
      ].join('\n'),
      'todos/create.js': 'exports.handler = async () => ({ statusCode: 201 });'
    });

    const { facts } = await assembleCandidateFacts({
      root,
      probes: [serverlessFrameworkProbe]
    });
    const create = facts.services.find((entry) => entry.name === 'create');
    const table = facts.dependencies.find((entry) => entry.kind === 'dynamodb');

    expect(create?.environmentVariables).toContainEqual(
      expect.objectContaining({
        name: 'DYNAMODB_TABLE',
        role: 'infra-dependency',
        dependencyName: 'mainTable'
      })
    );
    expect(table).toMatchObject({
      consumedBy: ['create'],
      addressedBy: ['DYNAMODB_TABLE']
    });
  });

  it('resolves a custom-name expression shared by an environment variable and local resource', async () => {
    root = await makeRepo({
      'serverless.yml': [
        'service: todos',
        'custom:',
        '  tableName: ${self:service}-${sls:stage}-todos',
        'provider:',
        '  name: aws',
        '  environment:',
        '    TODOS_TABLE: ${self:custom.tableName}',
        'functions:',
        '  create:',
        '    handler: todos/create.handler',
        'resources:',
        '  Resources:',
        '    TodosTable:',
        '      Type: AWS::DynamoDB::Table',
        '      Properties:',
        '        TableName: ${self:custom.tableName}',
        ''
      ].join('\n'),
      'todos/create.js': 'exports.handler = async () => ({ statusCode: 201 });'
    });

    const { facts } = await assembleCandidateFacts({
      root,
      probes: [serverlessFrameworkProbe]
    });
    const create = facts.services.find((entry) => entry.name === 'create');

    expect(create?.environmentVariables).toContainEqual(
      expect.objectContaining({
        name: 'TODOS_TABLE',
        role: 'infra-dependency',
        dependencyName: 'mainTable'
      })
    );
    expect(facts.dependencies[0]).toMatchObject({
      consumedBy: ['create'],
      addressedBy: ['TODOS_TABLE']
    });
  });

  it('preserves unsupported event declarations as explicit gaps instead of claiming there is no event', async () => {
    root = await makeRepo({
      'serverless.yml': [
        'service: realtime',
        'functions:',
        '  connect:',
        '    handler: handler.connect',
        '    events:',
        '      - websocket:',
        '          route: $connect',
        '  consume:',
        '    handler: handler.consume',
        '    events:',
        '      - stream:',
        '          type: kinesis',
        '          arn: external-stream',
        ''
      ].join('\n'),
      'handler.js': 'exports.connect = async () => {}; exports.consume = async () => {};'
    });

    const { facts } = await assembleCandidateFacts({
      root,
      probes: [serverlessFrameworkProbe]
    });

    expect(facts.services.find((service) => service.name === 'connect')?.functionTriggers).toEqual([
      { type: 'unmapped', sourceType: 'a WebSocket route' }
    ]);
    expect(facts.services.find((service) => service.name === 'consume')?.functionTriggers).toEqual([
      { type: 'unmapped', sourceType: 'a Kinesis or DynamoDB stream event' }
    ]);
  });

  it('imports Serverless Lift storage and queue constructs with their consumers', async () => {
    root = await makeRepo({
      'serverless.yml': [
        'service: media',
        'constructs:',
        '  inputBucket:',
        '    type: storage',
        '  outputBucket:',
        '    type: storage',
        '  jobs:',
        '    type: queue',
        '    worker:',
        '      handler: handler.consume',
        'functions:',
        '  replicate:',
        '    handler: handler.replicate',
        '    environment:',
        '      OUTPUT_BUCKET: ${construct:outputBucket.bucketName}',
        '    events:',
        '      - s3:',
        '          bucket: ${construct:inputBucket.bucketName}',
        '          existing: true',
        ''
      ].join('\n'),
      'handler.js': 'exports.replicate = async () => {}; exports.consume = async () => {};'
    });

    const { facts } = await assembleCandidateFacts({
      root,
      probes: [serverlessFrameworkProbe]
    });
    const replicate = facts.services.find((service) => service.name === 'replicate');
    const worker = facts.services.find((service) => service.name === 'jobsWorker');

    expect(facts.dependencies.map((dependency) => dependency.name).toSorted()).toEqual([
      'inputBucket',
      'jobQueue',
      'outputBucket'
    ]);
    expect(replicate?.functionTriggers).toEqual([{ type: 'object-storage', dependencyName: 'inputBucket' }]);
    expect(replicate?.environmentVariables).toContainEqual(
      expect.objectContaining({
        name: 'OUTPUT_BUCKET',
        dependencyName: 'outputBucket'
      })
    );
    expect(worker?.functionTriggers).toEqual([{ type: 'queue', dependencyName: 'jobQueue' }]);
  });
});
