import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { crc32 } from 'node:zlib';
import { executeAwsSdkCommand } from './executor';

// SQS answers an IAM denial with HTTP 400 and its JSON-protocol error type, as it did for the dev agent's `ListQueues`.
const crc32Base64 = (bytes: Uint8Array) => {
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(bytes));
  return checksum.toString('base64');
};
const chunksOf = function* (bytes: Uint8Array) {
  for (let offset = 0; offset < bytes.length; offset += 16_384) yield bytes.subarray(offset, offset + 16_384);
};

let server: Server;
/** The last request body of an operation that takes a time or binary input, and the response it gets. */
let lastBody: unknown;
const RESPONSES: Record<string, unknown> = {
  GetItem: { Item: { id: { S: '1' }, photo: { B: '/9j/4AA=' }, parts: { L: [{ BS: ['aGVsbG8='] }] } } },
  GetWebACL: {
    WebACL: { Rules: [{ Name: 'r', Statement: { ByteMatchStatement: { SearchString: 'aGVsbG8=' } } }] }
  }
};
let endpoint: string;
const requests: string[] = [];

const TOKEN = 'template_literal_not_a_real_secret';
/** Deployed templates by stack name: the places a literal value hides in, as the review of #394 found them. */
const TEMPLATES: Record<string, unknown> = {
  direct: {
    Resources: {
      Task: {
        Type: 'AWS::ECS::TaskDefinition',
        Properties: { ContainerDefinitions: [{ Name: 'app', Environment: [{ Name: 'API_TOKEN', Value: TOKEN }] }] }
      }
    }
  },
  conditionalEcs: {
    Conditions: { UseToken: { 'Fn::Equals': ['enabled', 'enabled'] } },
    Resources: {
      Task: {
        Type: 'AWS::ECS::TaskDefinition',
        Condition: 'UseToken',
        Properties: {
          ContainerDefinitions: [
            {
              Name: 'app',
              Environment: [{ 'Fn::If': ['UseToken', { Name: 'API_TOKEN', Value: TOKEN }, { Ref: 'AWS::NoValue' }] }]
            }
          ]
        }
      }
    }
  },
  conditionalBatch: {
    Conditions: { UseToken: { 'Fn::Equals': ['enabled', 'enabled'] } },
    Resources: {
      Job: {
        Type: 'AWS::Batch::JobDefinition',
        Properties: {
          ContainerProperties: {
            Environment: [{ 'Fn::If': ['UseToken', { Name: 'API_TOKEN', Value: TOKEN }, { Ref: 'AWS::NoValue' }] }]
          }
        }
      }
    }
  },
  parameter: {
    Parameters: { ApiToken: { Type: 'String', Default: TOKEN, NoEcho: true } },
    Resources: {
      Fn: {
        Type: 'AWS::Lambda::Function',
        Properties: { Environment: { Variables: { API_TOKEN: { Ref: 'ApiToken' } } } }
      }
    }
  },
  mapping: {
    Mappings: { Config: { prod: { Token: TOKEN } } },
    Resources: {
      Fn: {
        Type: 'AWS::Lambda::Function',
        Properties: { Environment: { Variables: { API_TOKEN: { 'Fn::FindInMap': ['Config', 'prod', 'Token'] } } } }
      }
    },
    Outputs: { Token: { Value: { 'Fn::FindInMap': ['Config', 'prod', 'Token'] }, Description: TOKEN } }
  },
  stateMachineSub: {
    Resources: {
      Machine: {
        Type: 'AWS::StepFunctions::StateMachine',
        DependsOn: ['Task'],
        Properties: {
          DefinitionString: {
            'Fn::Sub': JSON.stringify({
              StartAt: 'Run',
              States: {
                Run: {
                  Type: 'Task',
                  Parameters: {
                    Cluster: '${Cluster}',
                    TaskDefinition: '${Task.Arn}',
                    Overrides: {
                      ContainerOverrides: [{ Name: 'app', Environment: [{ Name: 'API_TOKEN', Value: TOKEN }] }]
                    }
                  },
                  End: true
                }
              }
            })
          }
        }
      }
    }
  }
};
/** A YAML template with CloudFormation's short-form tags, as a hand-written stack is often deployed. */
const YAML_TEMPLATE = `AWSTemplateFormatVersion: '2010-09-09'
Conditions:
  UseToken: !Equals [enabled, enabled]
Resources:
  Fn:
    Type: AWS::Lambda::Function
    Properties:
      Role: !GetAtt FnRole.Arn
      Environment:
        Variables:
          API_TOKEN: !If [UseToken, ${TOKEN}, !Ref AWS::NoValue]
          URL: !Sub 'https://${TOKEN}.example.com/\${Api}'
`;

/** S3 objects by key. */
const OBJECTS = {
  'order.json': Buffer.from('{"id":"42","note":"žltý kôň"}'),
  empty: Buffer.from(''),
  'photo.jpg': Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]),
  // Every character is escaped in JSON or takes several bytes, so neither bytes nor characters give the answer's length.
  // The network buffers take the first megabytes even when the client stops reading (2.7 MB on one Linux machine, 4.2 MB
  // on a CI runner), so half of the object has to be well above that.
  'large.txt': Buffer.from('"ž€😀\n'.repeat(2_400_000))
};
/** The bytes the server sent of the first read of `large.txt` before its connection closed. */
const largeObjectSent = Promise.withResolvers<number>();

beforeAll(async () => {
  server = createServer((request, response) => {
    if (request.url?.startsWith('/shop-files/')) {
      const key = new URL(request.url, 'http://s3').pathname.slice('/shop-files/'.length);
      const object: Uint8Array = OBJECTS[key as keyof typeof OBJECTS];
      const range = /^bytes=(\d+)-(\d*)$/.exec(String(request.headers.range ?? ''));
      const start = Number(range?.[1] ?? 0);
      const body = object.subarray(start, range?.[2] ? Number(range[2]) + 1 : undefined);
      response.writeHead(range ? 206 : 200, {
        'content-type': 'application/octet-stream',
        'content-length': body.length,
        // S3 returns the checksum an SDK stored with the object, and the SDK then wraps the stream to verify it.
        ...(range
          ? { 'content-range': `bytes ${start}-${start + body.length - 1}/${object.length}` }
          : { 'x-amz-checksum-crc32': crc32Base64(object), 'x-amz-checksum-type': 'FULL_OBJECT' })
      });
      if (key !== 'large.txt') return void response.end(body);
      const { socket } = response;
      const before = socket?.bytesWritten ?? 0;
      response.on('close', () => largeObjectSent.resolve((socket?.bytesWritten ?? 0) - before));
      Readable.from(chunksOf(body)).pipe(response);
      return;
    }
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      const answer = (contentType: string, payload: string) => {
        response.writeHead(200, { 'content-type': contentType });
        response.end(payload);
      };
      const target = String(request.headers['x-amz-target'] ?? '');
      const operation = target.split('.').at(-1)!;
      const isTimeRead = /^(GetMetric|DescribeAlarmHistory|ListDeployments|FilterLogEvents|StartQuery)/.test(operation);
      if (isTimeRead || RESPONSES[operation] || request.url === '/TraceSummaries') {
        lastBody = JSON.parse(body);
        return answer('application/x-amz-json-1.1', JSON.stringify(RESPONSES[operation] ?? {}));
      }
      if (target.endsWith('.DescribeUserPoolClient')) {
        requests.push('cognito.DescribeUserPoolClient');
        return answer(
          'application/x-amz-json-1.1',
          JSON.stringify({
            UserPoolClient: {
              ClientId: 'shop-dev-client',
              ClientName: 'web',
              ClientSecret: 'cognito_client_secret_value'
            }
          })
        );
      }
      if (request.url?.startsWith('/canary/')) {
        requests.push('synthetics.GetCanary');
        return answer(
          'application/json',
          JSON.stringify({
            Canary: {
              Name: 'shop-dev-check',
              RunConfig: { TimeoutInSeconds: 60, EnvironmentVariables: { API_TOKEN: 'canary_secret_value' } }
            }
          })
        );
      }
      if (new URLSearchParams(body).get('Action') === 'GetTemplate') {
        requests.push('cloudformation.GetTemplate');
        const stackName = new URLSearchParams(body).get('StackName') ?? '';
        const templateBody =
          stackName === 'yaml'
            ? YAML_TEMPLATE
            : stackName === 'garbage'
              ? '{: ['
              : JSON.stringify(TEMPLATES[stackName]);
        const escaped = templateBody.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
        return answer(
          'text/xml',
          `<GetTemplateResponse xmlns="http://cloudformation.amazonaws.com/doc/2010-05-15/"><GetTemplateResult><TemplateBody>${escaped}</TemplateBody><StagesAvailable><member>Original</member></StagesAvailable></GetTemplateResult><ResponseMetadata><RequestId>r2ag</RequestId></ResponseMetadata></GetTemplateResponse>`
        );
      }
      if (request.url === '/v1/describejobs') {
        requests.push('batch.DescribeJobs');
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            jobs: [
              {
                jobId: 'job-1',
                jobName: 'report',
                jobQueue: 'arn:aws:batch:us-west-1:123456789012:job-queue/shop-dev-queue',
                jobDefinition: 'arn:aws:batch:us-west-1:123456789012:job-definition/shop-dev-report-job-definition:3',
                status: 'RUNNING',
                startedAt: 1761660000000,
                container: { environment: [{ name: 'STP_TRIGGER_EVENT_DATA', value: 'override_secret_value' }] },
                eksProperties: {
                  podProperties: { containers: [{ env: [{ name: 'T', value: 'eks_job_secret_value' }] }] }
                }
              }
            ]
          })
        );
        return;
      }
      if (request.url === '/v1/describejobdefinitions') {
        requests.push('batch.DescribeJobDefinitions');
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            jobDefinitions: [
              {
                jobDefinitionName: 'shop-dev-report-job-definition',
                jobDefinitionArn:
                  'arn:aws:batch:us-west-1:123456789012:job-definition/shop-dev-report-job-definition:3',
                revision: 3,
                type: 'container',
                containerProperties: {
                  image: '123456789012.dkr.ecr.us-west-1.amazonaws.com/shop:report',
                  environment: [{ name: 'PAYMENT_TOKEN', value: 'sk_live_batch_secret_value' }],
                  secrets: [
                    { name: 'DB_PASSWORD', valueFrom: 'arn:aws:secretsmanager:us-west-1:123456789012:secret:db' }
                  ]
                }
              },
              {
                jobDefinitionName: 'shop-dev-eks-job-definition',
                type: 'container',
                eksProperties: {
                  podProperties: {
                    containers: [{ name: 'app', env: [{ name: 'EKS_TOKEN', value: 'eks_container_secret_value' }] }],
                    initContainers: [{ name: 'init', env: [{ name: 'INIT_TOKEN', value: 'eks_init_secret_value' }] }]
                  }
                }
              },
              {
                jobDefinitionName: 'shop-dev-multinode-job-definition',
                type: 'multinode',
                nodeProperties: {
                  nodeRangeProperties: [
                    {
                      targetNodes: '0:',
                      container: { environment: [{ name: 'NODE_TOKEN', value: 'node_range_secret_value' }] },
                      eksProperties: {
                        podProperties: { containers: [{ env: [{ name: 'NODE_EKS', value: 'node_eks_secret_value' }] }] }
                      }
                    }
                  ]
                }
              }
            ]
          })
        );
        return;
      }
      requests.push(target);
      const [status, type, message] = target.endsWith('.ListQueues')
        ? [400, 'com.amazon.coral.service#AccessDeniedException', 'User is not authorized to perform: sqs:listqueues']
        : [400, 'com.amazonaws.sqs#QueueDoesNotExist', 'The specified queue does not exist.'];
      response.writeHead(status, {
        'content-type': 'application/x-amz-json-1.0',
        'x-amzn-query-error': `${type.split('#')[1]};Sender`
      });
      response.end(JSON.stringify({ __type: type, message }));
    });
  });
  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.AWS_ENDPOINT_URL = endpoint;
  delete process.env.AWS_IGNORE_CONFIGURED_ENDPOINT_URLS;
});

afterAll(() => {
  delete process.env.AWS_ENDPOINT_URL;
  server.close();
});

const context = () => ({
  region: 'us-west-1',
  credentials: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'example-secret' }
});

test('a failed call says whether the catalog refused it, IAM denied it or AWS reported another error', async () => {
  const notAllowed = await executeAwsSdkCommand('lambda', 'Invoke', {}, context());
  expect(notAllowed).toMatchObject({ ok: false, code: 'OPERATION_NOT_ALLOWED' });
  // A refused operation is never sent.
  expect(requests).toEqual([]);

  const denied = await executeAwsSdkCommand('sqs', 'ListQueues', {}, context());
  expect(denied).toMatchObject({ ok: false, code: 'ACCESS_DENIED' });
  expect(denied.ok === false && denied.error).toContain('not authorized');

  const missing = await executeAwsSdkCommand('sqs', 'GetQueueUrl', { QueueName: 'r2ee-missing' }, context());
  expect(missing).toMatchObject({ ok: false, code: 'NOT_FOUND' });
  expect(requests.map((target) => target.split('.').at(-1))).toEqual(['ListQueues', 'GetQueueUrl']);
});

// r2qq finding 8: a batch job's diagnostics read its job definition; its environment values stay out of the result.
test('Batch job definitions are readable with ECS, EKS and multi-node environment values redacted', async () => {
  const result = await executeAwsSdkCommand(
    'batch',
    'DescribeJobDefinitions',
    { jobDefinitionName: 'shop-dev-report-job-definition' },
    context()
  );
  expect(result.ok).toBeTrue();
  for (const secret of [
    'sk_live_batch_secret_value',
    'eks_container_secret_value',
    'eks_init_secret_value',
    'node_range_secret_value',
    'node_eks_secret_value'
  ]) {
    expect(JSON.stringify(result)).not.toContain(secret);
  }
  // A secret given by reference is an ARN; it stays readable.
  expect(JSON.stringify(result)).toContain('arn:aws:secretsmanager:us-west-1:123456789012:secret:db');
  const [definition] = (result.ok ? (result.data as { jobDefinitions: unknown[] }).jobDefinitions : []) as object[];
  expect(definition).toMatchObject({
    containerProperties: { environment: [{ name: 'PAYMENT_TOKEN', value: '[redacted]' }] }
  });
});

test('Batch jobs keep the container overrides and EKS environment of the run redacted', async () => {
  const result = await executeAwsSdkCommand('batch', 'DescribeJobs', { jobs: ['job-1'] }, context());
  expect(result.ok).toBeTrue();
  for (const secret of ['override_secret_value', 'eks_job_secret_value']) {
    expect(JSON.stringify(result)).not.toContain(secret);
  }
  expect(result).toMatchObject({
    data: { jobs: [{ container: { environment: [{ name: 'STP_TRIGGER_EVENT_DATA', value: '[redacted]' }] } }] }
  });
});

// r2af finding 3: reads the catalog accepts returned a Cognito client secret, a canary's environment and the literal
// values of a template, which `aws call` and the dev agent pass on to the caller's transcript.
test('Cognito client secrets and canary environments are masked', async () => {
  const client = await executeAwsSdkCommand(
    'cognito',
    'DescribeUserPoolClient',
    { UserPoolId: 'us-west-1_pool', ClientId: 'shop-dev-client' },
    context()
  );
  expect(client).toEqual({
    ok: true,
    data: { UserPoolClient: { ClientId: 'shop-dev-client', ClientName: 'web', ClientSecret: '[redacted]' } }
  });

  // The SDK's model of a canary's run configuration leaves its environment out; the executor masks it all the same.
  const canary = await executeAwsSdkCommand('synthetics', 'GetCanary', { Name: 'shop-dev-check' }, context());
  expect(canary).toMatchObject({ ok: true, data: { Canary: { RunConfig: { TimeoutInSeconds: 60 } } } });
  expect(JSON.stringify(canary)).not.toContain('canary_secret_value');
});

/** The template structure a read returns (parsed from JSON, so the tests can read it by path), or the failed result. */
const getTemplate = async (stackName: string) => {
  const result = await executeAwsSdkCommand('cloudformation', 'GetTemplate', { StackName: stackName }, context());
  const text = JSON.stringify(result);
  expect(text).not.toContain(TOKEN);
  return result.ok ? JSON.parse(text).data.Template : result;
};

// r2af finding 3 and the review of #394: masking known places kept missing others (a conditional entry, a parameter
// default, a mapping, a state machine definition), so a template comes back as its structure, without any value.
test('a template comes back as its structure, references kept and every literal value left out', async () => {
  await Promise.all(Object.keys(TEMPLATES).map(getTemplate));

  expect((await getTemplate('conditionalEcs')).Resources.Task).toEqual({
    Type: 'AWS::ECS::TaskDefinition',
    Condition: 'UseToken',
    Properties: {
      ContainerDefinitions: [
        {
          Name: '[value]',
          Environment: [{ 'Fn::If': ['UseToken', { Name: '[value]', Value: '[value]' }, { Ref: 'AWS::NoValue' }] }]
        }
      ]
    }
  });
  const parameter = await getTemplate('parameter');
  expect(parameter.Parameters).toEqual({ ApiToken: { Type: 'String' } });
  expect(parameter.Resources.Fn.Properties.Environment.Variables).toEqual({ API_TOKEN: { Ref: 'ApiToken' } });
  const mapping = await getTemplate('mapping');
  expect(mapping.Mappings).toEqual({ Config: { prod: { Token: '[value]' } } });
  expect(mapping.Outputs).toEqual({
    Token: { Value: { 'Fn::FindInMap': ['Config', '[value]', '[value]'] }, Description: '[value]' }
  });
  // A substitution keeps what it references, not the text around it.
  expect((await getTemplate('stateMachineSub')).Resources.Machine).toEqual({
    Type: 'AWS::StepFunctions::StateMachine',
    DependsOn: ['Task'],
    Properties: { DefinitionString: { 'Fn::Sub': '${Cluster}[value]${Task.Arn}' } }
  });

  // YAML with short-form tags is read as the long form, and returned as JSON.
  expect(await getTemplate('yaml')).toEqual({
    AWSTemplateFormatVersion: '2010-09-09',
    Conditions: { UseToken: { 'Fn::Equals': ['[value]', '[value]'] } },
    Resources: {
      Fn: {
        Type: 'AWS::Lambda::Function',
        Properties: {
          Role: { 'Fn::GetAtt': 'FnRole.Arn' },
          Environment: {
            Variables: {
              API_TOKEN: { 'Fn::If': ['UseToken', '[value]', { Ref: 'AWS::NoValue' }] },
              URL: { 'Fn::Sub': '${Api}' }
            }
          }
        }
      }
    }
  });
  expect(await getTemplate('garbage')).toMatchObject({ ok: false, code: 'OPERATION_NOT_ALLOWED' });
});

type ObjectRead = { Body?: string; Note?: string; ContentLength?: number };
const getObject = async (key: string, input: Record<string, unknown> = {}) => {
  const result = await executeAwsSdkCommand('s3', 'GetObject', { Bucket: 'shop-files', Key: key, ...input }, context());
  if (!result.ok) throw new Error(result.error);
  // What every caller does with it. The SDK's open stream made this throw on a cyclic structure.
  return JSON.parse(JSON.stringify(result.data)) as ObjectRead;
};

test('an S3 object comes back as its text, and a binary one as its metadata', async () => {
  expect(await getObject('order.json')).toMatchObject({
    Body: '{"id":"42","note":"žltý kôň"}',
    ContentLength: OBJECTS['order.json'].length
  });
  expect(await getObject('order.json')).not.toHaveProperty('Note');
  expect(await getObject('empty')).toMatchObject({ Body: '' });

  const photo = await getObject('photo.jpg');
  expect(photo).not.toHaveProperty('Body');
  expect(photo).toMatchObject({ ContentLength: 6, Note: expect.stringContaining('not UTF-8 text') });
});

test('a large S3 object is read in parts that join without a gap, and only as far as it is returned', async () => {
  const whole = Buffer.from(OBJECTS['large.txt']).toString('utf8');
  const first = await getObject('large.txt');
  expect(JSON.stringify(first).length).toBeLessThanOrEqual(28_000);
  expect(first.Body!.length).toBeGreaterThan(5_000);
  expect(first.Note).toContain(`of ${OBJECTS['large.txt'].length}`);
  // The rest of the object is not downloaded.
  expect(await largeObjectSent.promise).toBeLessThan(OBJECTS['large.txt'].length / 2);

  const nextStart = /"Range": "bytes=(\d+)-"/.exec(first.Note!)?.[1];
  const second = await getObject('large.txt', { Range: `bytes=${nextStart}-` });
  expect(whole.startsWith(first.Body! + second.Body!)).toBeTrue();
  expect(second.Body!.length).toBeGreaterThan(5_000);
  expect(second.Note).toContain(`Body holds bytes ${nextStart}-`);

  // A range that ends inside "ž" returns the characters before it.
  expect(await getObject('large.txt', { Range: 'bytes=0-1' })).toMatchObject({ Body: '"' });
});

// The deployment bucket holds the deployed templates, whose literal values GetTemplate leaves out.
test("objects of a stack's deployment bucket are refused before a request is sent", async () => {
  const before = requests.length;
  expect(
    await executeAwsSdkCommand(
      's3',
      'GetObjectCommand',
      { Bucket: 'stp-deployment-bucket-1a2b3c4d', Key: 'cf-template/v000001.yml' },
      context()
    )
  ).toMatchObject({ ok: false, code: 'OPERATION_NOT_ALLOWED', hint: expect.stringContaining('GetTemplate') });
  expect(requests.length).toBe(before);
});

// CloudWatch refused `"StartTime": "2026-12-08T10:00:00Z"` with "STRING_VALUE cannot be converted to Date": the SDK
// sends a string as it is.
test('a time given as a date or as epoch milliseconds reaches AWS as the number it expects', async () => {
  const seconds = Date.UTC(2026, 11, 8, 10) / 1000;
  for (const time of [
    '2026-12-08T10:00:00Z',
    '2026-12-08T10:00:00.000Z',
    '2026-12-08T11:00:00+01:00',
    // Without a zone a time is UTC, whatever the machine's zone.
    '2026-12-08T10:00:00',
    '2026-12-08 10:00',
    String(seconds),
    seconds,
    seconds * 1000
  ]) {
    for (const [service, operation, input, sent] of [
      ['cloudwatch', 'GetMetricData', { StartTime: time, EndTime: time }, { StartTime: seconds, EndTime: seconds }],
      ['cloudwatch', 'DescribeAlarmHistory', { StartDate: time }, { StartDate: seconds }],
      ['xray', 'GetTraceSummaries', { StartTime: time, EndTime: time }, { StartTime: seconds, EndTime: seconds }],
      ['codedeploy', 'ListDeployments', { createTimeRange: { start: time } }, { createTimeRange: { start: seconds } }]
    ] as const) {
      expect(await executeAwsSdkCommand(service, operation, input, context())).toMatchObject({ ok: true });
      expect(lastBody).toMatchObject(sent);
    }
  }
  expect(
    await executeAwsSdkCommand('cloudwatch', 'GetMetricData', { StartTime: '2026-12-08' }, context())
  ).toMatchObject({ ok: true });
  expect(lastBody).toEqual({ StartTime: Date.UTC(2026, 11, 8) / 1000 });
});

test('a log read takes a date too, and keeps the numbers it is given', async () => {
  const milliseconds = Date.UTC(2026, 11, 8, 10);
  const time = '2026-12-08T10:00:00Z';
  await executeAwsSdkCommand('logs', 'FilterLogEvents', { logGroupName: 'app', startTime: time }, context());
  expect(lastBody).toEqual({ logGroupName: 'app', startTime: milliseconds });
  // Logs Insights counts in seconds.
  await executeAwsSdkCommand('logs', 'StartQuery', { startTime: time, endTime: time, queryString: 'x' }, context());
  expect(lastBody).toMatchObject({ startTime: milliseconds / 1000, endTime: milliseconds / 1000 });
  await executeAwsSdkCommand('logs', 'FilterLogEvents', { logGroupName: 'app', startTime: milliseconds }, context());
  expect(lastBody).toEqual({ logGroupName: 'app', startTime: milliseconds });
});

test('a time that cannot be read is refused with the formats that can', async () => {
  lastBody = undefined;
  for (const [service, operation, input] of [
    ['cloudwatch', 'GetMetricData', { StartTime: '-1h' }],
    ['logs', 'FilterLogEvents', { logGroupName: 'app', startTime: 'yesterday' }]
  ] as const) {
    expect(await executeAwsSdkCommand(service, operation, input, context())).toMatchObject({
      ok: false,
      code: 'VALIDATION_ERROR',
      error: expect.stringContaining('2026-12-08T10:00:00Z')
    });
  }
  expect(lastBody).toBeUndefined();
});

// Bytes printed as JSON were an object with one entry per byte.
test('binary values are base64 in results and in a DynamoDB key, as in the AWS CLI', async () => {
  const item = await executeAwsSdkCommand(
    'dynamodb',
    'GetItem',
    { TableName: 'photos', Key: { id: { B: 'aGVsbG8=' }, B: { S: 'text' } } },
    context()
  );
  expect(item).toEqual({ ok: true, data: RESPONSES.GetItem });
  expect(lastBody).toEqual({ TableName: 'photos', Key: { id: { B: 'aGVsbG8=' }, B: { S: 'text' } } });

  const acl = await executeAwsSdkCommand('wafv2', 'GetWebACL', { Name: 'a', Id: 'b', Scope: 'REGIONAL' }, context());
  expect(acl).toEqual({ ok: true, data: RESPONSES.GetWebACL });
});
