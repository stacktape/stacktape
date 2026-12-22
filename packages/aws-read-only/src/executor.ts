/**
 * Sends one AWS SDK v3 operation by name: the CLI's `aws call`, the dev agent's `/aws/sdk` endpoint and a hosted incident
 * run's `aws_call` all come through here. Callers may sign with a person's own AWS credentials or with an organization's
 * connected-account role, so this is where the reviewed read-only catalog is enforced: an operation outside it is
 * refused before a client is even created. A service's SDK client is loaded only when that service is called.
 */

import type { AwsCredentialIdentity, AwsCredentialIdentityProvider } from '@aws-sdk/types';
import {
  AWS_READ_ONLY_OPERATIONS,
  type AwsReadOnlyService,
  describeAwsCallRefusal,
  resolveAwsServiceName
} from './operations';
import {
  boundTemplateStructure,
  describeInvalidResourceSelection,
  getTemplateSkeleton,
  parseTemplateBody,
  TEMPLATE_RESOURCE_SELECTOR
} from './template-skeleton';

export type AwsSdkContext = {
  region: string;
  credentials: AwsCredentialIdentity | AwsCredentialIdentityProvider;
};

/**
 * Why a call failed, for a caller that decides what to do next: `OPERATION_NOT_ALLOWED` is outside the read-only
 * catalog and never sent, `ACCESS_DENIED` was refused by IAM, and `AWS_ERROR` is any other error AWS returned.
 */
export type AwsSdkErrorCode =
  | 'OPERATION_NOT_ALLOWED'
  | 'ACCESS_DENIED'
  | 'NOT_FOUND'
  | 'VALIDATION_ERROR'
  | 'AWS_ERROR';

export type AwsSdkResult =
  | { ok: true; data?: unknown }
  | { ok: false; code: AwsSdkErrorCode; error: string; hint?: string };

type SdkModule = Record<string, unknown>;

type ClientConfig = {
  load: () => Promise<SdkModule>;
  clientClass: string;
};

/**
 * The client wiring for every service the catalog covers. Keyed by the canonical names in `AWS_READ_ONLY_OPERATIONS`,
 * so the type checker keeps the two in step: a service with reviewed operations always has a client here, and a client
 * here is never one the catalog has never heard of. Alternate spellings (`stepfunctions`, `events`, `elb`) resolve
 * through that module too, rather than being repeated here.
 */
const SERVICE_MAP: Record<AwsReadOnlyService, ClientConfig> = {
  lambda: { load: () => import('@aws-sdk/client-lambda'), clientClass: 'LambdaClient' },
  dynamodb: { load: () => import('@aws-sdk/client-dynamodb'), clientClass: 'DynamoDBClient' },
  s3: { load: () => import('@aws-sdk/client-s3'), clientClass: 'S3Client' },
  logs: { load: () => import('@aws-sdk/client-cloudwatch-logs'), clientClass: 'CloudWatchLogsClient' },
  cloudformation: { load: () => import('@aws-sdk/client-cloudformation'), clientClass: 'CloudFormationClient' },
  cloudwatch: { load: () => import('@aws-sdk/client-cloudwatch'), clientClass: 'CloudWatchClient' },
  sqs: { load: () => import('@aws-sdk/client-sqs'), clientClass: 'SQSClient' },
  sns: { load: () => import('@aws-sdk/client-sns'), clientClass: 'SNSClient' },
  sfn: { load: () => import('@aws-sdk/client-sfn'), clientClass: 'SFNClient' },
  eventbridge: { load: () => import('@aws-sdk/client-eventbridge'), clientClass: 'EventBridgeClient' },
  secretsmanager: { load: () => import('@aws-sdk/client-secrets-manager'), clientClass: 'SecretsManagerClient' },
  ssm: { load: () => import('@aws-sdk/client-ssm'), clientClass: 'SSMClient' },
  sts: { load: () => import('@aws-sdk/client-sts'), clientClass: 'STSClient' },
  iam: { load: () => import('@aws-sdk/client-iam'), clientClass: 'IAMClient' },
  ec2: { load: () => import('@aws-sdk/client-ec2'), clientClass: 'EC2Client' },
  ecs: { load: () => import('@aws-sdk/client-ecs'), clientClass: 'ECSClient' },
  ecr: { load: () => import('@aws-sdk/client-ecr'), clientClass: 'ECRClient' },
  rds: { load: () => import('@aws-sdk/client-rds'), clientClass: 'RDSClient' },
  ses: { load: () => import('@aws-sdk/client-ses'), clientClass: 'SESClient' },
  sesv2: { load: () => import('@aws-sdk/client-sesv2'), clientClass: 'SESv2Client' },
  cloudfront: { load: () => import('@aws-sdk/client-cloudfront'), clientClass: 'CloudFrontClient' },
  route53: { load: () => import('@aws-sdk/client-route-53'), clientClass: 'Route53Client' },
  acm: { load: () => import('@aws-sdk/client-acm'), clientClass: 'ACMClient' },
  cognito: {
    load: () => import('@aws-sdk/client-cognito-identity-provider'),
    clientClass: 'CognitoIdentityProviderClient'
  },
  opensearch: { load: () => import('@aws-sdk/client-opensearch'), clientClass: 'OpenSearchClient' },
  synthetics: { load: () => import('@aws-sdk/client-synthetics'), clientClass: 'SyntheticsClient' },
  wafv2: { load: () => import('@aws-sdk/client-wafv2'), clientClass: 'WAFV2Client' },
  elbv2: {
    load: () => import('@aws-sdk/client-elastic-load-balancing-v2'),
    clientClass: 'ElasticLoadBalancingV2Client'
  },
  autoscaling: { load: () => import('@aws-sdk/client-auto-scaling'), clientClass: 'AutoScalingClient' },
  batch: { load: () => import('@aws-sdk/client-batch'), clientClass: 'BatchClient' },
  budgets: { load: () => import('@aws-sdk/client-budgets'), clientClass: 'BudgetsClient' },
  costexplorer: { load: () => import('@aws-sdk/client-cost-explorer'), clientClass: 'CostExplorerClient' },
  codedeploy: { load: () => import('@aws-sdk/client-codedeploy'), clientClass: 'CodeDeployClient' },
  servicediscovery: { load: () => import('@aws-sdk/client-servicediscovery'), clientClass: 'ServiceDiscoveryClient' },
  xray: { load: () => import('@aws-sdk/client-xray'), clientClass: 'XRayClient' },
  apigatewayv2: { load: () => import('@aws-sdk/client-apigatewayv2'), clientClass: 'ApiGatewayV2Client' },
  kinesis: { load: () => import('@aws-sdk/client-kinesis'), clientClass: 'KinesisClient' },
  firehose: { load: () => import('@aws-sdk/client-firehose'), clientClass: 'FirehoseClient' }
};

/**
 * Execute an AWS SDK command, if it is a reviewed read-only operation for the service.
 *
 * @param service - Service name (e.g., "lambda", "s3", "dynamodb")
 * @param command - Command name without "Command" suffix (e.g., "ListFunctions", "GetObject")
 * @param input - Command input parameters
 * @param context - AWS credentials, or a provider of them, and region
 */
export const executeAwsSdkCommand = async (
  service: string,
  command: string,
  input: Record<string, unknown>,
  context: AwsSdkContext
): Promise<AwsSdkResult> => {
  try {
    const refusal = describeAwsCallRefusal(service, command);
    if (refusal) return { ok: false, code: 'OPERATION_NOT_ALLOWED', error: refusal.message, hint: refusal.hint };
    // Accepted by the catalog, so the service has a canonical name.
    const canonicalService = resolveAwsServiceName(service)!;

    const { load, clientClass } = SERVICE_MAP[canonicalService];
    const module = await load();

    // Get client class
    const ClientClass = module[clientClass] as new (cfg: AwsSdkContext) => {
      send: (cmd: unknown) => Promise<unknown>;
      destroy: () => void;
    };

    if (!ClientClass) {
      return { ok: false, code: 'AWS_ERROR', error: `Client class ${clientClass} not found` };
    }

    // Get command class - try with and without "Command" suffix
    const commandName = command.endsWith('Command') ? command : `${command}Command`;
    const CommandClass = module[commandName] as new (input: Record<string, unknown>) => unknown;

    if (!CommandClass) {
      // Suggest from the catalog rather than from the module's exports, which are mostly commands nothing here will
      // send anyway.
      return {
        ok: false,
        code: 'OPERATION_NOT_ALLOWED',
        error: `Unknown command: ${command} for service ${service}`,
        hint: `Accepted commands for ${canonicalService}: ${AWS_READ_ONLY_OPERATIONS[canonicalService].join(', ')}`
      };
    }

    const objectRefusal = canonicalService === 's3' ? refuseDeploymentBucketObject(commandName, input) : undefined;
    if (objectRefusal) return objectRefusal;

    // `GetTemplate` takes Stacktape's own selector of resources (see `boundTemplateStructure`), which AWS never sees.
    let templateSelection: string[] | undefined;
    if (
      canonicalService === 'cloudformation' &&
      commandName === 'GetTemplateCommand' &&
      TEMPLATE_RESOURCE_SELECTOR in input
    ) {
      const { [TEMPLATE_RESOURCE_SELECTOR]: selection, ...rest } = input;
      const invalid = describeInvalidResourceSelection(selection);
      if (invalid) return { ok: false, code: 'VALIDATION_ERROR', error: invalid };
      templateSelection = selection as string[];
      input = rest;
    }

    // Create client and command instances, execute
    const client = new ClientClass({ region: context.region, credentials: context.credentials });
    const result = await client.send(new CommandClass(toSdkInput(canonicalService, commandName, input)));

    // Clean up response (remove $metadata for cleaner output)
    const data =
      result && typeof result === 'object' && '$metadata' in result
        ? (({ $metadata: _, ...rest }) => rest)(result as Record<string, unknown>)
        : result;
    if (canonicalService === 's3') return { ok: true, data: await readObjectBody(data, client) };
    return redactResponse(canonicalService, encodeBinaryValues(data), templateSelection);
  } catch (err: unknown) {
    return handleAwsError(err);
  }
};

const REDACTED_VALUE = '[redacted]';

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;

/** The name every deployment bucket starts with (`awsResourceNames.deploymentBucket`), which never changes. */
const DEPLOYMENT_BUCKET_PREFIX = 'stp-deployment-bucket-';

const refuseDeploymentBucketObject = (commandName: string, input: Record<string, unknown>): AwsSdkResult | undefined =>
  commandName === 'GetObjectCommand' && String(input.Bucket).startsWith(DEPLOYMENT_BUCKET_PREFIX)
    ? {
        ok: false,
        code: 'OPERATION_NOT_ALLOWED',
        error:
          "Objects of a stack's deployment bucket are not returned: its templates hold literal configuration values.",
        hint: "Read the template's structure with the CloudFormation operation GetTemplate."
      }
    : undefined;

/**
 * The most of an S3 object one `GetObject` returns, in characters of JSON. Like `TEMPLATE_STRUCTURE_LIMIT`, it leaves
 * room for the rest of a 30 000-character MCP tool result, here the object's metadata.
 */
const OBJECT_BODY_LIMIT = 24_000;

const isByteStream = (value: unknown): value is AsyncIterable<Uint8Array> =>
  typeof value === 'object' && value !== null && Symbol.asyncIterator in value;

/** `bytes` as text, or `undefined` when they are not UTF-8 text. A character cut off at the end of a part is left out. */
const decodeText = (bytes: Uint8Array, isPart: boolean) => {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes, { stream: isPart });
  } catch {
    return undefined;
  }
};

/** The first bytes of `stream`, enough to tell whether it holds more than `OBJECT_BODY_LIMIT`. */
const readStart = async (stream: AsyncIterable<Uint8Array>) => {
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of stream) {
    chunks.push(chunk);
    length += chunk.length;
    if (length > OBJECT_BODY_LIMIT) break;
  }
  return Buffer.concat(chunks);
};

/**
 * What an S3 read returns. `GetObject` answers with the SDK's open stream, which is not data and cannot be printed: the
 * object's text takes its place as `Body`, up to `OBJECT_BODY_LIMIT`, with a `Note` on how to read on when there is
 * more. The rest is not downloaded. An object that is not text comes back as its metadata only.
 */
const readObjectBody = async (data: unknown, client: { destroy: () => void }) => {
  if (!isPlainObject(data)) return data;
  const { Body: stream, ...metadata } = data;
  if (!isByteStream(stream)) return data;
  // Destroying the client closes the connection of an object that was not read to its end.
  const read = await readStart(stream).finally(() => client.destroy());
  let bytes: Uint8Array = read.subarray(0, OBJECT_BODY_LIMIT);
  // A range the call asked for can end inside a character too.
  let text = decodeText(bytes, read.length > bytes.length || metadata.ContentRange !== undefined);
  // Quotes and line breaks take two characters in JSON, so a part that fits in bytes can still be too long.
  while (text !== undefined && JSON.stringify(text).length > OBJECT_BODY_LIMIT) {
    bytes = bytes.subarray(0, Math.floor((bytes.length * OBJECT_BODY_LIMIT) / JSON.stringify(text).length));
    text = decodeText(bytes, true);
  }
  if (text === undefined) {
    return { ...metadata, Note: 'The object is not UTF-8 text, so its content is not returned.' };
  }
  const returned = Buffer.byteLength(text);
  if (returned === read.length) return { ...metadata, Body: text };

  // `bytes 100-199/5000` when the call asked for a range.
  const [, rangeStart, rangeTotal] = /^bytes (\d+)-\d+\/(\d+)$/.exec(String(metadata.ContentRange)) ?? [];
  const start = Number(rangeStart ?? 0);
  const next = start + returned;
  return {
    ...metadata,
    Body: text,
    Note: `Body holds bytes ${start}-${next - 1} of ${rangeTotal ?? metadata.ContentLength}. To read on, repeat GetObject with "Range": "bytes=${next}-" in its input.`
  };
};

/**
 * Environment variable values where AWS returns them as structured data: Lambda function configurations
 * (`GetFunction`, `GetFunctionConfiguration`, `ListFunctions`, `ListVersionsByFunction`), ECS container environments
 * (`DescribeTaskDefinition`, and the task overrides in `DescribeTasks`) and Batch container environments
 * (`DescribeJobDefinitions`, `DescribeJobs`): `environment` of ECS-style containers, multi-node ranges and overrides, and
 * `env` of EKS pod containers. Secrets given by reference (`secrets[].valueFrom`) are ARNs and stay. Applications keep secrets there, so every
 * caller gets the variable names and the rest of the metadata, never the values. Other content reads are not touched.
 */
const redactEnvironmentValues = (service: 'lambda' | 'ecs' | 'batch', response: unknown): unknown => {
  const visit = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(visit);
    if (!isPlainObject(node)) return node;
    return Object.fromEntries(
      Object.entries(node).map(([key, value]) => {
        if (service === 'lambda' && key === 'Environment' && isPlainObject(value) && isPlainObject(value.Variables)) {
          return [key, { ...value, Variables: redactRecordValues(value.Variables) }];
        }
        const isContainerEnvironment = key === 'environment' || (service === 'batch' && key === 'env');
        if ((service === 'ecs' || service === 'batch') && isContainerEnvironment && Array.isArray(value)) {
          return [key, value.map((entry) => (isPlainObject(entry) ? { ...entry, value: REDACTED_VALUE } : entry))];
        }
        return [key, visit(value)];
      })
    );
  };
  return visit(response);
};

const redactRecordValues = (record: Record<string, unknown>) =>
  Object.fromEntries(Object.keys(record).map((name) => [name, REDACTED_VALUE]));

/** Replaces the values of the keys `redact` names, anywhere in `node`, with what it returns. */
const redactKeys = (node: unknown, redact: (key: string, value: unknown) => unknown): unknown => {
  if (Array.isArray(node)) return node.map((item) => redactKeys(item, redact));
  if (!isPlainObject(node)) return node;
  return Object.fromEntries(
    Object.entries(node).map(([key, value]) => {
      const redacted = redact(key, value);
      return [key, redacted === undefined ? redactKeys(value, redact) : redacted];
    })
  );
};

/**
 * Masks what a read returns of credentials and configuration values: environment values (see
 * `redactEnvironmentValues`), a Cognito app client's `ClientSecret` (`DescribeUserPoolClient`) and a canary's
 * `RunConfig.EnvironmentVariables` (`GetCanary`, `DescribeCanaries`). A CloudFormation template (`GetTemplate`) comes
 * back as its structure without any literal value (`getTemplateSkeleton`), as data in place of `TemplateBody` whichever
 * format it was deployed in, and bounded in size (`boundTemplateStructure`); a body that parses as neither JSON nor YAML
 * is refused.
 */
const redactResponse = (service: AwsReadOnlyService, data: unknown, templateSelection?: string[]): AwsSdkResult => {
  if (service === 'lambda' || service === 'ecs' || service === 'batch') {
    return { ok: true, data: redactEnvironmentValues(service, data) };
  }
  if (service === 'cognito') {
    return {
      ok: true,
      data: redactKeys(data, (key, value) =>
        key === 'ClientSecret' && typeof value === 'string' ? REDACTED_VALUE : undefined
      )
    };
  }
  if (service === 'synthetics') {
    return {
      ok: true,
      data: redactKeys(data, (key, value) =>
        key === 'EnvironmentVariables' && isPlainObject(value) ? redactRecordValues(value) : undefined
      )
    };
  }
  if (service === 'cloudformation' && isPlainObject(data) && typeof data.TemplateBody === 'string') {
    const template = parseTemplateBody(data.TemplateBody);
    if (!template) {
      return {
        ok: false,
        code: 'OPERATION_NOT_ALLOWED',
        error: 'The template is neither JSON nor YAML, so its literal values cannot be left out. It is not returned.',
        hint: 'Read the stack with DescribeStacks or DescribeStackResources, or the resources it created with their own describe operations.'
      };
    }
    const { TemplateBody: _body, ...rest } = data;
    return { ok: true, data: { ...boundTemplateStructure(getTemplateSkeleton(template), templateSelection), ...rest } };
  }
  return { ok: true, data };
};

/** Bytes as base64, as the AWS CLI prints them. As JSON they would be an object with one entry per byte. */
const encodeBinaryValues = (node: unknown): unknown => {
  if (node instanceof Uint8Array) return Buffer.from(node).toString('base64');
  if (Array.isArray(node)) return node.map(encodeBinaryValues);
  if (!isPlainObject(node)) return node;
  return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, encodeBinaryValues(value)]));
};

/**
 * The input fields the SDK takes as a `Date`, for every service with such an operation in the catalog. It does not
 * convert them itself: a string is sent as it is, and AWS refuses it.
 */
const DATE_INPUTS: Partial<Record<AwsReadOnlyService, readonly string[]>> = {
  cloudwatch: ['StartTime', 'EndTime', 'StartDate', 'EndDate'],
  codedeploy: ['start', 'end'],
  kinesis: ['Timestamp', 'StreamCreationTimestamp'],
  s3: ['IfModifiedSince', 'IfUnmodifiedSince', 'ResponseExpires'],
  xray: ['StartTime', 'EndTime']
};

const EPOCH_PATTERN = /^\d+(\.\d+)?$/;
const DATE_PATTERN = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}:?\d{2})?)?$/i;

/** An ISO 8601 date or time in epoch milliseconds, UTC when it names no zone. */
const parseDate = (field: string, value: string) => {
  const [, day, time = '00:00', zone = 'Z'] = DATE_PATTERN.exec(value) ?? [];
  const milliseconds = Date.parse(`${day}T${time}${zone.toUpperCase()}`);
  if (!Number.isNaN(milliseconds)) return milliseconds;
  throw Object.assign(
    new Error(`${field} is not a time: "${value}". Use a time such as "2026-12-08T10:00:00Z", or an epoch time.`),
    { name: 'ValidationException' }
  );
};

/** Epoch seconds fit under 1e11 until the year 5138; milliseconds have been over it since 1973. */
const toDate = (field: string, value: number | string) => {
  if (typeof value === 'string' && !EPOCH_PATTERN.test(value)) return new Date(parseDate(field, value));
  const epoch = Number(value);
  return new Date(epoch > 1e11 ? epoch : epoch * 1000);
};

/** CloudWatch Logs takes numbers: milliseconds, and seconds in `StartQuery`. A number is sent as given. */
const toLogsTime = (commandName: string, field: string, value: string) => {
  if (EPOCH_PATTERN.test(value)) return Number(value);
  const milliseconds = parseDate(field, value);
  return commandName === 'StartQueryCommand' ? Math.floor(milliseconds / 1000) : milliseconds;
};

/** The input as the SDK takes it. Calls arrive as JSON, which has neither the dates nor the bytes some fields need. */
const toSdkInput = (service: AwsReadOnlyService, commandName: string, input: Record<string, unknown>) => {
  const convert = (key: string, value: unknown): unknown => {
    if ((typeof value === 'string' || typeof value === 'number') && DATE_INPUTS[service]?.includes(key)) {
      return toDate(key, value);
    }
    if (service === 'logs' && typeof value === 'string' && (key === 'startTime' || key === 'endTime')) {
      return toLogsTime(commandName, key, value);
    }
    // A binary attribute value, `{ "B": "<base64>" }` or `{ "BS": [...] }`; an attribute of that name holds an object.
    if (service === 'dynamodb' && typeof value === 'string' && (key === 'B' || key === 'BS')) {
      return Buffer.from(value, 'base64');
    }
    if (Array.isArray(value)) return value.map((item) => convert(key, item));
    return isPlainObject(value) ? convertFields(value) : value;
  };
  const convertFields = (fields: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, convert(key, value)]));
  return convertFields(input);
};

const IAM_DENIAL_NAME =
  /^(AccessDenied(Exception)?|UnauthorizedOperation|AuthorizationError(Exception)?|NotAuthorized)$/;

/**
 * Handle AWS SDK errors with helpful messages
 */
const handleAwsError = (err: unknown): AwsSdkResult => {
  if (err && typeof err === 'object' && 'name' in err) {
    const awsErr = err as { name: string; message: string; Code?: string };

    // Services name an IAM denial differently: `AccessDeniedException`, `AccessDenied` (SQS, S3),
    // `UnauthorizedOperation` (EC2), `AuthorizationError` (SNS).
    if ([awsErr.name, awsErr.Code].some((name) => name && IAM_DENIAL_NAME.test(name))) {
      return {
        ok: false,
        code: 'ACCESS_DENIED',
        error: `Access denied: ${awsErr.message}`,
        hint: 'The AWS role or credentials used for this call do not allow this operation.'
      };
    }

    if (
      awsErr.name === 'ResourceNotFoundException' ||
      awsErr.name === 'NoSuchBucket' ||
      awsErr.name === 'NoSuchKey' ||
      awsErr.name === 'NotFoundException' ||
      awsErr.name === 'QueueDoesNotExist'
    ) {
      return { ok: false, code: 'NOT_FOUND', error: `Resource not found: ${awsErr.message}` };
    }

    if (awsErr.name === 'ValidationException' || awsErr.name === 'InvalidParameterException') {
      return { ok: false, code: 'VALIDATION_ERROR', error: `Invalid parameter: ${awsErr.message}` };
    }

    return { ok: false, code: 'AWS_ERROR', error: `${awsErr.name}: ${awsErr.message}` };
  }

  const message = err instanceof Error ? err.message : 'Unknown error';
  return { ok: false, code: 'AWS_ERROR', error: message };
};
