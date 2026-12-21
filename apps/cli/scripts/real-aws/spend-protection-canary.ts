/**
 * Real-AWS scenario for spend protection (`stackConfig.spendProtection`).
 *
 * It deploys `_test-stacks/spend-protection` twice, on local AWS credentials and without the Console, both on stages
 * the config marks as non-production:
 *
 * - `aa` (`stacktape.yml`): a worker whose only trigger is a queue. Its stops last 10 minutes (a test-only setting).
 * - `bb` (`stacktape-bb.yml`): the same worker with an HTTP route as well, and a second such worker. Its settings aim
 *   lever 3 of `report` at `aa`'s function (a test-only setting).
 *
 * Then it:
 *
 * 1. gives each worker a normal of $0.005 an hour with 48 hours of history in the state record, because a real normal
 *    needs a day of data;
 * 2. sends every queue independent messages (the workers never send one, so AWS's recursion detection plays no part)
 *    while it records how late each meter's data arrives, until `aa`'s worker is stopped by itself and both of `bb`'s
 *    workers have a proposal that waits for a person;
 * 3. checks `aa`'s stop: trigger disabled, messages waiting, its end scheduled in EventBridge Scheduler; and that
 *    nothing of `bb` is stopped;
 * 4. starts the workflow by hand with an approval, a copied generation, an undo and a forged target: all refused;
 * 5. disables `aa`'s stage check and stops its run: the end schedule alone turns the trigger back on at the stop's end;
 * 6. approves and undoes `bb`'s first proposal with the CLI, which answers the run's own callbacks;
 * 7. redeploys `bb`: its second proposal is void and its run stopped, and an approval sent afterwards with the callback
 *    ID from before the deploy changes nothing;
 * 8. approves a proposal on `bb` whose lever the test settings aim at `aa`'s function: AWS must refuse the workflow's
 *    role, and an IAM simulation shows that each role's changing permissions reach only its own stack;
 * 9. reports what the check itself costs, then deletes both stacks and verifies that nothing is left.
 *
 * A run takes about an hour and a few cents.
 */
import {
  CloudFormationClient,
  DeleteStackCommand,
  waitUntilStackDeleteComplete,
  type StackResource
} from '@aws-sdk/client-cloudformation';
import { CloudWatchClient, GetMetricDataCommand, type MetricDataQuery } from '@aws-sdk/client-cloudwatch';
import { CloudWatchLogsClient, FilterLogEventsCommand } from '@aws-sdk/client-cloudwatch-logs';
import { DisableRuleCommand, EnableRuleCommand, EventBridgeClient } from '@aws-sdk/client-eventbridge';
import { GetRoleCommand, IAMClient, SimulatePrincipalPolicyCommand } from '@aws-sdk/client-iam';
import {
  GetDurableExecutionCommand,
  GetDurableExecutionHistoryCommand,
  GetEventSourceMappingCommand,
  GetFunctionCommand,
  GetFunctionConcurrencyCommand,
  InvokeCommand,
  LambdaClient,
  ListDurableExecutionsByFunctionCommand,
  SendDurableExecutionCallbackSuccessCommand,
  StopDurableExecutionCommand,
  type ExecutionStatus
} from '@aws-sdk/client-lambda';
import {
  DeleteBucketCommand,
  GetBucketTaggingCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client
} from '@aws-sdk/client-s3';
import { GetScheduleCommand, SchedulerClient } from '@aws-sdk/client-scheduler';
import { GetQueueAttributesCommand, SendMessageBatchCommand, SQSClient } from '@aws-sdk/client-sqs';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { fromIni } from '@aws-sdk/credential-providers';
import { internalWorkflowResourceName, STAGE_CHECK_RESOURCE_NAME } from '@domain-services/stacktape-features/names';
import {
  buildRunHistory,
  type DurableHistoryEvent,
  pendingCallbacks
} from '@domain-services/durable-workflows/run-history';
import {
  SPEND_TEST_FOREIGN_TARGET_ENV,
  SPEND_TEST_MAX_STOP_MINUTES_ENV,
  spendScheduleGroupName
} from '@domain-services/stacktape-features/spend-protection/feature';
import {
  CHECK_SECONDS_PER_TICK,
  estimateMonitoringCost
} from '@domain-services/stacktape-features/spend-protection/prices';
import { readSpendData, type SpendData } from '@helper-lambdas/spendStop/contract';
import { createLeverClients, otherWaysIn } from '@helper-lambdas/spendStop/levers';
import { buildPlan } from '@helper-lambdas/stageCheck/checks/spend/decide';
import { STAGE_STATE_S3_KEY } from '@helper-lambdas/stage-runtime/contracts';
import { withStageProtocolMarker } from '@helper-lambdas/stage-runtime/record-store';
import type { StageStateRecord } from '@helper-lambdas/stage-runtime/stage-state';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { getGloballyUniqueStackHash } from '@stacktape/naming/stack-identity';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assert,
  assertOwned,
  type BaseState,
  type CanaryOptions,
  CLI_DIRECTORY,
  cleanupCommand,
  createSourceCliRunner,
  deleteLogGroups,
  describeStack,
  emptyBucket,
  type Environment,
  gone,
  isMissing,
  isRecord,
  OWNER_TAG,
  readStackResources,
  readState,
  resolveCanaryOptions,
  sleep,
  writeState
} from './source-cli-canary';
import { asError } from './caught-error';

type StageName = 'aa' | 'bb';
type StackState = {
  stackName: string;
  stackId?: string;
  deploymentBucket: string;
  functionNames: string[];
  roleNames: string[];
  logGroupNames: string[];
};
type State = BaseState & { workDirectory?: string; cliHome?: string; stacks: Record<StageName, StackState> };
type Clients = {
  cloudFormation: CloudFormationClient;
  cloudWatch: CloudWatchClient;
  eventBridge: EventBridgeClient;
  scheduler: SchedulerClient;
  iam: IAMClient;
  lambda: LambdaClient;
  logs: CloudWatchLogsClient;
  s3: S3Client;
  sqs: SQSClient;
  sts: STSClient;
};
type Json = Record<string, unknown>;

const PREFIX = 'STP_AWS_SPEND_PROTECTION_CANARY_';
const SCRIPT = 'test:real-aws-spend-protection-canary';
const STAGES: StageName[] = ['aa', 'bb'];
const CONFIG_FILES: Record<StageName, string> = { aa: 'stacktape.yml', bb: 'stacktape-bb.yml' };
const FIXTURE_DIRECTORY = join(CLI_DIRECTORY, '_test-stacks', 'spend-protection');
const WORKFLOW = internalWorkflowResourceName('spend-stop');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Messages a second to each queue: each takes the worker 2 s at 1 GB, about $0.24 an hour, five times the alert level. */
const MESSAGES_PER_SECOND = 2;
/**
 * How long it may take until the check has stopped and proposed what the scenario needs. Nothing is stopped within 30
 * minutes after a deploy finished, by CloudFormation's own time, which the canary cannot change.
 */
const BURST_LIMIT_MS = 55 * MINUTE;
/** The traffic never runs longer than this. */
const TRAFFIC_LIMIT_MS = 110 * MINUTE;
/** How long `aa`'s stops last (test-only setting), so the scenario sees one end by itself. */
const TEST_STOP_MINUTES = 10;
const NORMAL_USD_PER_HOUR = 0.005;

export const resolveOptions = (env = process.env) =>
  resolveCanaryOptions(env, { prefix: PREFIX, projectPrefix: 'stp-sp-' });

const createClients = ({ profile, region }: CanaryOptions): Clients => {
  const config = { credentials: fromIni({ profile }), region, maxAttempts: 6, ignoreConfiguredEndpointUrls: true };
  return {
    cloudFormation: new CloudFormationClient(config),
    cloudWatch: new CloudWatchClient(config),
    eventBridge: new EventBridgeClient(config),
    scheduler: new SchedulerClient(config),
    iam: new IAMClient(config),
    lambda: new LambdaClient(config),
    logs: new CloudWatchLogsClient(config),
    s3: new S3Client(config),
    sqs: new SQSClient(config),
    sts: new STSClient(config)
  };
};

const stackStateOf = (options: CanaryOptions, stage: StageName): StackState => {
  const stackName = `${options.projectName}-${stage}`;
  const stackHash = getGloballyUniqueStackHash({
    region: options.region,
    stackName,
    accountId: options.expectedAccountId
  });
  return {
    stackName,
    deploymentBucket: awsResourceNames.deploymentBucket(stackHash),
    functionNames: [
      awsResourceNames.lambda('worker', stackName),
      ...(stage === 'bb' ? [awsResourceNames.lambda('worker2', stackName)] : []),
      awsResourceNames.lambda('report', stackName),
      awsResourceNames.lambda(WORKFLOW, stackName),
      awsResourceNames.lambda(STAGE_CHECK_RESOURCE_NAME, stackName),
      awsResourceNames.stpServiceLambda(stackName)
    ],
    roleNames: [],
    logGroupNames: []
  };
};

const recordOwned = (stack: StackState, resources: StackResource[]) => {
  const physical = (type: string) =>
    resources
      .filter(({ ResourceType }) => ResourceType === type)
      .flatMap(({ PhysicalResourceId }) => PhysicalResourceId ?? []);
  stack.functionNames = [...new Set([...stack.functionNames, ...physical('AWS::Lambda::Function')])];
  stack.roleNames = [...new Set([...stack.roleNames, ...physical('AWS::IAM::Role')])];
  stack.logGroupNames = [...new Set([...stack.logGroupNames, ...physical('AWS::Logs::LogGroup')])];
};

const bucketExists = (clients: Clients, bucket: string) =>
  clients.s3.send(new HeadBucketCommand({ Bucket: bucket })).then(
    () => true,
    (error: unknown) => {
      if (isMissing(error, ['NotFound', 'NoSuchBucket'])) return false;
      throw error;
    }
  );

const readStateRecord = async (clients: Clients, bucket: string) => {
  const response = await clients.s3.send(new GetObjectCommand({ Bucket: bucket, Key: STAGE_STATE_S3_KEY }));
  return {
    etag: response.ETag as string,
    record: JSON.parse((await response.Body?.transformToString()) ?? '{}') as StageStateRecord
  };
};

/** The spend data in the state record, read the way the feature reads it; undefined before the check wrote any. */
const storedSpendData = (data: Record<string, unknown> | undefined) =>
  data === undefined ? undefined : readSpendData(data);

const spendData = async (clients: Clients, bucket: string) =>
  storedSpendData((await readStateRecord(clients, bucket)).record.features['spend-stop']?.data);

/** Changes the spend data in a stage's state record, with a conditional write like every other writer. */
const updateSpendData = async (clients: Clients, bucket: string, change: (data: SpendData) => void) => {
  for (let attempt = 0; attempt < 6; attempt++) {
    const { etag, record } = await readStateRecord(clients, bucket);
    const feature = record.features['spend-stop'] ?? { phase: 'watching' };
    const data: SpendData = storedSpendData(feature.data) ?? {
      formatVersion: 1,
      events: [],
      stops: [],
      baselines: {},
      firstSeen: {},
      deploys: [],
      stackUsdPerHour: null,
      lastWindowEnd: null
    };
    change(data);
    record.features['spend-stop'] = { ...feature, data };
    try {
      // Marked like every writer that knows the stage's records: the bucket refuses other writes to the state record.
      await clients.s3.send(
        withStageProtocolMarker(
          new PutObjectCommand({ Bucket: bucket, Key: STAGE_STATE_S3_KEY, Body: JSON.stringify(record), IfMatch: etag })
        )
      );
      return;
    } catch (error) {
      const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode ?? 0;
      if (![409, 412].includes(status)) throw error;
    }
  }
  throw new Error('The state record kept changing.');
};

const until = async <T>(
  what: string,
  timeoutMs: number,
  probe: () => Promise<T | undefined | false>,
  everyMs = 5000
): Promise<T> => {
  const startedAt = Date.now();
  for (;;) {
    const value = await probe();
    if (value) return value;
    assert(
      Date.now() - startedAt < timeoutMs,
      `Timed out after ${Math.round(timeoutMs / 1000)} s waiting for: ${what}.`
    );
    await sleep(everyMs);
  }
};

const mappingState = async (clients: Clients, uuid: string) =>
  (await clients.lambda.send(new GetEventSourceMappingCommand({ UUID: uuid }))).State;

const queueDepth = async (clients: Clients, queueUrl: string) => {
  const { Attributes = {} } = await clients.sqs.send(
    new GetQueueAttributesCommand({
      QueueUrl: queueUrl,
      AttributeNames: ['ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesNotVisible']
    })
  );
  return (
    Number(Attributes.ApproximateNumberOfMessages ?? 0) + Number(Attributes.ApproximateNumberOfMessagesNotVisible ?? 0)
  );
};

const openRuns = async (clients: Clients, functionName: string) =>
  (
    await Promise.all(
      (['RUNNING', 'PAUSING', 'PAUSED'] as ExecutionStatus[]).map((status) =>
        clients.lambda
          .send(
            new ListDurableExecutionsByFunctionCommand({ FunctionName: functionName, Statuses: [status], MaxItems: 50 })
          )
          .then(
            ({ DurableExecutions = [] }) => DurableExecutions,
            (error: unknown) => {
              if (isMissing(error, ['ResourceNotFoundException'])) return [];
              throw error;
            }
          )
      )
    )
  ).flat();

const withoutConsole = (home: string): Environment => {
  const developerHome = process.env.HOME ?? homedir();
  return {
    HOME: home,
    USERPROFILE: home,
    STACKTAPE_CREDENTIAL_STORE: 'file',
    AWS_CONFIG_FILE: process.env.AWS_CONFIG_FILE ?? join(developerHome, '.aws', 'config'),
    AWS_SHARED_CREDENTIALS_FILE: process.env.AWS_SHARED_CREDENTIALS_FILE ?? join(developerHome, '.aws', 'credentials')
  };
};

/**
 * How late CloudWatch data arrives. CloudWatch shows a minute's data while the minute is still running and adds to it
 * as data comes in, so the probe records, for each one-minute bucket, the last time its value changed, relative to the
 * end of the minute. Polled every 20 seconds while the burst runs and for two minutes after it.
 */
const createLatencyProbe = (clients: Clients, queries: { meter: string; query: Omit<MetricDataQuery, 'Id'> }[]) => {
  const changes = new Map<string, { value: number; changedAt: number }>();
  const poll = async () => {
    const end = new Date(Math.floor(Date.now() / MINUTE) * MINUTE + MINUTE);
    const start = new Date(end.getTime() - 20 * MINUTE);
    const { MetricDataResults = [] } = await clients.cloudWatch.send(
      new GetMetricDataCommand({
        StartTime: start,
        EndTime: end,
        MetricDataQueries: queries.map(({ query }, index) => ({ ...query, Id: `m${index}` }) as MetricDataQuery)
      })
    );
    const now = Date.now();
    for (const result of MetricDataResults) {
      const meter = queries[Number(result.Id!.slice(1))]!.meter;
      (result.Timestamps ?? []).forEach((timestamp, index) => {
        const key = `${meter}@${new Date(timestamp).getTime()}`;
        const value = result.Values?.[index] ?? 0;
        const previous = changes.get(key);
        if (!previous || previous.value !== value) changes.set(key, { value, changedAt: now });
      });
    }
  };
  /** Only minutes that started after `from` and ended before `to`: full minutes of traffic. */
  const summary = (from: number, to: number) => {
    const byMeter: Record<string, number[]> = {};
    for (const [key, { changedAt }] of changes) {
      const [meter, bucket] = key.split('@') as [string, string];
      const bucketStart = Number(bucket);
      if (bucketStart < from || bucketStart + MINUTE > to) continue;
      (byMeter[meter] ??= []).push(Math.round((changedAt - (bucketStart + MINUTE)) / 1000));
    }
    return Object.fromEntries(
      Object.entries(byMeter).map(([meter, delays]) => {
        const sorted = delays.toSorted((a, b) => a - b);
        return [
          meter,
          {
            minutes: sorted.length,
            medianSecondsAfterMinuteEnd: sorted[Math.floor(sorted.length / 2)],
            p90SecondsAfterMinuteEnd: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.9))],
            maxSecondsAfterMinuteEnd: sorted.at(-1)
          }
        ];
      })
    );
  };
  return { poll, summary };
};

/** Every matching log event. A page can be empty and still have a next one: CloudWatch Logs scans in slices. */
const filterAllLogEvents = async (clients: Clients, logGroupName: string, filterPattern: string) => {
  const events: { message?: string }[] = [];
  let nextToken: string | undefined;
  do {
    const page = await clients.logs.send(new FilterLogEventsCommand({ logGroupName, filterPattern, nextToken }));
    events.push(...(page.events ?? []));
    nextToken = page.nextToken;
  } while (nextToken && events.length < 1000);
  return events;
};

/** A log line of a function, in plain or JSON log format, as the object the code logged. */
const loggedObject = (message: string): Json | undefined => {
  for (const candidate of [message, message.slice(message.indexOf('{'))]) {
    try {
      const value = JSON.parse(candidate) as unknown;
      if (!isRecord(value)) continue;
      if (typeof value.message === 'string' && value.message.trim().startsWith('{')) return loggedObject(value.message);
      return value;
    } catch {
      // Not this form.
    }
  }
  return undefined;
};

const reservedConcurrency = async (clients: Clients, functionName: string) =>
  (await clients.lambda.send(new GetFunctionConcurrencyCommand({ FunctionName: functionName })))
    .ReservedConcurrentExecutions;

const historyOf = async (clients: Clients, runArn: string) => {
  const events: DurableHistoryEvent[] = [];
  let Marker: string | undefined;
  do {
    const page = await clients.lambda.send(
      new GetDurableExecutionHistoryCommand({
        DurableExecutionArn: runArn,
        IncludeExecutionData: true,
        MaxItems: 1000,
        Marker
      })
    );
    events.push(...((page.Events ?? []) as DurableHistoryEvent[]));
    Marker = page.NextMarker;
  } while (Marker);
  return events;
};

/** Invokes a stage's workflow by hand, as anyone with `lambda:InvokeFunction` could, and returns the run's result. */
const invokeWorkflow = async (clients: Clients, workflow: string, name: string, payload: Json) => {
  const runName = `${name}-${Date.now().toString(36)}`.slice(0, 64);
  await clients.lambda.send(
    new InvokeCommand({
      FunctionName: `${workflow}:stp-live`,
      InvocationType: 'Event',
      DurableExecutionName: runName,
      Payload: Buffer.from(JSON.stringify(payload))
    })
  );
  return until(`the run ${runName} to end`, 3 * MINUTE, async () => {
    const { DurableExecutions = [] } = await clients.lambda.send(
      new ListDurableExecutionsByFunctionCommand({ FunctionName: workflow, DurableExecutionName: runName, MaxItems: 5 })
    );
    const arn = DurableExecutions[0]?.DurableExecutionArn;
    if (!arn) return undefined;
    const execution = await clients.lambda.send(new GetDurableExecutionCommand({ DurableExecutionArn: arn }));
    return execution.Status === 'SUCCEEDED' ? (JSON.parse(execution.Result ?? '{}') as Json) : undefined;
  });
};

/** The stack's `EstimatedSpendUsdPerHour` values of the last hour. */
const costMetric = async (clients: Clients, stackName: string) => {
  const { MetricDataResults = [] } = await clients.cloudWatch.send(
    new GetMetricDataCommand({
      StartTime: new Date(Date.now() - HOUR),
      EndTime: new Date(),
      MetricDataQueries: [
        {
          Id: 'stack',
          MetricStat: {
            Metric: {
              Namespace: 'Stacktape/Cost',
              MetricName: 'EstimatedSpendUsdPerHour',
              Dimensions: [{ Name: 'Stack', Value: stackName }]
            },
            Period: 300,
            Stat: 'Maximum'
          }
        }
      ]
    })
  );
  return MetricDataResults[0]?.Values ?? [];
};

/** Sends each queue independent messages every second and calls the API, until stopped or the hard time limit. */
const startTraffic = (clients: Clients, queueUrls: string[], apiUrl: string) => {
  const startedAt = Date.now();
  const control = { stopped: false };
  let sent = 0;
  const loop = (async () => {
    while (!control.stopped && Date.now() - startedAt < TRAFFIC_LIMIT_MS) {
      const now = Date.now();
      const entries = Array.from({ length: MESSAGES_PER_SECOND }, (_, index) => ({
        Id: `m${index}`,
        MessageBody: JSON.stringify({ n: sent + index, at: now })
      }));
      await Promise.all([
        ...queueUrls.map((QueueUrl) =>
          clients.sqs.send(new SendMessageBatchCommand({ QueueUrl, Entries: entries })).catch(() => undefined)
        ),
        fetch(apiUrl)
          .then((response) => response.arrayBuffer())
          .catch(() => undefined)
      ]);
      sent += MESSAGES_PER_SECOND;
      await sleep(Math.max(0, 1000 - (Date.now() - now)));
    }
  })();
  return {
    stop: async () => {
      control.stopped = true;
      await loop;
      return { messagesPerQueue: sent, seconds: Math.round((Date.now() - startedAt) / 1000) };
    }
  };
};

const latencyQueries = (stage: { worker: string; apiUrl: string; queueUrl: string }) => [
  ...(['Duration', 'Invocations'] as const).map((metricName) => ({
    meter: `lambda-${metricName}`,
    query: {
      MetricStat: {
        Metric: {
          Namespace: 'AWS/Lambda',
          MetricName: metricName,
          Dimensions: [{ Name: 'FunctionName', Value: stage.worker }]
        },
        Period: 60,
        Stat: 'Sum'
      }
    }
  })),
  {
    meter: 'log-ingestion',
    query: {
      MetricStat: {
        Metric: {
          Namespace: 'AWS/Logs',
          MetricName: 'IncomingBytes',
          Dimensions: [{ Name: 'LogGroupName', Value: `/aws/lambda/${stage.worker}` }]
        },
        Period: 60,
        Stat: 'Sum'
      }
    }
  },
  {
    meter: 'http-api',
    query: {
      MetricStat: {
        Metric: {
          Namespace: 'AWS/ApiGateway',
          MetricName: 'Count',
          Dimensions: [{ Name: 'ApiId', Value: stage.apiUrl.slice(8).split('.')[0]! }]
        },
        Period: 60,
        Stat: 'Sum'
      }
    }
  },
  {
    meter: 'sqs-sent',
    query: {
      MetricStat: {
        Metric: {
          Namespace: 'AWS/SQS',
          MetricName: 'NumberOfMessagesSent',
          Dimensions: [{ Name: 'QueueName', Value: stage.queueUrl.split('/').at(-1)! }]
        },
        Period: 60,
        Stat: 'Sum'
      }
    }
  }
];

const cleanupStack = async ({
  clients,
  options,
  runner,
  state,
  stage,
  home
}: {
  clients: Clients;
  options: CanaryOptions;
  runner: ReturnType<typeof createSourceCliRunner>;
  state: State;
  stage: StageName;
  home: string;
}) => {
  const stackState = state.stacks[stage];
  const { stackName } = stackState;
  const verification: Json = {};
  const stack = await describeStack(clients.cloudFormation, stackName);
  if (stack) {
    assertOwned(stack, options.owner, stackState.stackId);
    recordOwned(stackState, await readStackResources(clients.cloudFormation, stackName));
    await writeState(options, state);
    const runs = await openRuns(clients, awsResourceNames.lambda(WORKFLOW, stackName));
    await Promise.all(
      runs.map(({ DurableExecutionArn }) =>
        clients.lambda.send(new StopDurableExecutionCommand({ DurableExecutionArn })).catch(() => {})
      )
    );
    if (stack.StackStatus !== 'DELETE_IN_PROGRESS') {
      try {
        await runner.run({
          args: [
            'delete',
            ...(state.workDirectory ? ['--configPath', join(state.workDirectory, CONFIG_FILES[stage])] : []),
            '--projectName',
            options.projectName,
            '--stage',
            stage,
            '--region',
            options.region,
            '--profile',
            options.profile,
            '--autoConfirmOperation'
          ],
          fixture: withoutConsole(home),
          invocationId: `spend-protection-canary-cleanup-${stage}-${Date.now()}`
        });
        verification.deletedBy = 'stacktape delete';
      } catch (cliError) {
        verification.cliDeleteError = String(cliError).slice(0, 600);
        await clients.cloudFormation.send(new DeleteStackCommand({ StackName: stack.StackId }));
        verification.deletedBy = 'CloudFormation DeleteStack after a failed stacktape delete';
      }
    }
    const waited = await waitUntilStackDeleteComplete(
      { client: clients.cloudFormation, maxWaitTime: 30 * 60, minDelay: 10, maxDelay: 30 },
      { StackName: stack.StackId }
    );
    assert(waited.state === 'SUCCESS', `CloudFormation did not confirm deletion of ${stackName}: ${waited.state}.`);
  }
  assert(!(await describeStack(clients.cloudFormation, stackName)), `${stackName} still exists.`);
  const functionGone = (name: string) =>
    gone(() => clients.lambda.send(new GetFunctionCommand({ FunctionName: name })), ['ResourceNotFoundException']);
  // Lambda deletes a durable function asynchronously, a few minutes after the stack is gone.
  const deadline = Date.now() + 10 * MINUTE;
  for (const name of stackState.functionNames) {
    while (Date.now() < deadline && !(await functionGone(name))) await sleep(15_000);
  }
  const leftovers: string[] = [];
  for (const name of stackState.functionNames) if (!(await functionGone(name))) leftovers.push(`function ${name}`);
  for (const name of stackState.roleNames) {
    if (
      !(await gone(
        () => clients.iam.send(new GetRoleCommand({ RoleName: name })),
        ['NoSuchEntityException', 'NoSuchEntity']
      ))
    ) {
      leftovers.push(`role ${name}`);
    }
  }
  assert(!leftovers.length, `Deleting ${stackName} left owned resources: ${leftovers.join(', ')}.`);
  verification.absent = { functions: stackState.functionNames.length, roles: stackState.roleNames.length };
  verification.logGroups = await deleteLogGroups(clients.logs, [
    ...stackState.logGroupNames,
    ...stackState.functionNames.map((name) => `/aws/lambda/${name}`)
  ]);
  const bucket = stackState.deploymentBucket;
  if (await bucketExists(clients, bucket)) {
    const { TagSet } = await clients.s3.send(new GetBucketTaggingCommand({ Bucket: bucket }));
    const owner = TagSet?.find(({ Key }) => Key === OWNER_TAG)?.Value;
    assert(owner === options.owner, `Refusing to delete bucket ${bucket}: its owner tag is ${owner ?? 'missing'}.`);
    await emptyBucket(clients.s3, bucket);
    await clients.s3.send(new DeleteBucketCommand({ Bucket: bucket }));
    verification.deploymentBucketDeleted = bucket;
  }
  assert(!(await bucketExists(clients, bucket)), `The deployment bucket ${bucket} still exists.`);
  return verification;
};

const cleanup = async (clients: Clients, options: CanaryOptions, runner: ReturnType<typeof createSourceCliRunner>) => {
  const state = await readState<State>(options, `${options.projectName}-aa`);
  const verification: Json = {};
  const failures: string[] = [];
  const home = await mkdtemp(join(tmpdir(), 'stp-spend-canary-home-'));
  try {
    for (const stage of STAGES) {
      try {
        verification[stage] = await cleanupStack({ clients, options, runner, state, stage, home });
      } catch (error) {
        failures.push(`${stage}: ${String(error)}`);
      }
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
  assert(!failures.length, `Cleanup failed for ${failures.join('; ')}`);
  if (state.workDirectory) await rm(state.workDirectory, { recursive: true, force: true });
  if (state.cliHome) await rm(state.cliHome, { recursive: true, force: true });
  state.cleanupVerifiedAt = new Date().toISOString();
  await writeState(options, state);
  return verification;
};

export const runSpendProtectionCanary = async ({ cleanupOnly = false }: { cleanupOnly?: boolean } = {}) => {
  const options = resolveOptions();
  const clients = createClients(options);
  const runner = createSourceCliRunner(options, `${PREFIX}OWNER`);
  const report: Json = {
    kind: 'stacktape-spend-protection-canary',
    startedAt: new Date().toISOString(),
    region: options.region,
    projectName: options.projectName,
    owner: options.owner,
    steps: {}
  };
  const steps = report.steps as Json;
  const writeReport = () =>
    options.reportFile ? writeFile(options.reportFile, `${JSON.stringify(report, null, 2)}\n`) : Promise.resolve();
  const step = async <T>(name: string, body: () => Promise<T>): Promise<T> => {
    const startedAt = Date.now();
    console.info(`[spend-protection] ${name}`);
    try {
      const value = await body();
      steps[name] = { ...(isRecord(value) ? value : {}), seconds: Math.round((Date.now() - startedAt) / 1000) };
      await writeReport();
      return value;
    } catch (error) {
      steps[name] = { failed: String(error).slice(0, 2000), seconds: Math.round((Date.now() - startedAt) / 1000) };
      await writeReport();
      throw error;
    }
  };
  let deployAttempted = false;
  let bodyError: Error | undefined;
  let cleanupError: Error | undefined;

  try {
    const identity = await clients.sts.send(new GetCallerIdentityCommand({}));
    assert(
      identity.Account === options.expectedAccountId,
      `AWS credentials resolved to account ${identity.Account}, not the expected ${options.expectedAccountId}.`
    );
    report.accountId = identity.Account;
    if (cleanupOnly) {
      report.cleanup = await cleanup(clients, options, runner);
      return;
    }
    const state: State = {
      accountId: options.expectedAccountId,
      region: options.region,
      projectName: options.projectName,
      stage: 'aa',
      stackName: `${options.projectName}-aa`,
      owner: options.owner,
      awsAccountName: 'local credentials',
      stacks: { aa: stackStateOf(options, 'aa'), bb: stackStateOf(options, 'bb') }
    };
    for (const stackState of Object.values(state.stacks)) {
      assert(
        !(await describeStack(clients.cloudFormation, stackState.stackName)),
        `Refusing to mutate existing stack ${stackState.stackName}.`
      );
      assert(!(await bucketExists(clients, stackState.deploymentBucket)), `${stackState.deploymentBucket} exists.`);
    }
    state.workDirectory = await mkdtemp(join(tmpdir(), 'stp-spend-canary-'));
    state.cliHome = await mkdtemp(join(tmpdir(), 'stp-spend-canary-home-'));
    await writeState(options, state);
    await cp(FIXTURE_DIRECTORY, state.workDirectory, { recursive: true });
    const configPath = join(state.workDirectory, CONFIG_FILES.aa);
    const bbConfigPath = join(state.workDirectory, CONFIG_FILES.bb);
    for (const path of [configPath, bbConfigPath]) {
      await writeFile(
        path,
        (await readFile(path, 'utf8')).replace(/(name: stacktape-canary-owner\n\s+value: )local/, `$1${options.owner}`)
      );
    }
    const run = options.owner.replace(/[^\w-]/g, '-').slice(0, 24);
    let invocations = 0;
    const cli = (
      command: string,
      stage: StageName,
      {
        fixture = {},
        args = [],
        configPath: path = stage === 'bb' ? bbConfigPath : configPath
      }: { fixture?: Environment; args?: string[]; configPath?: string } = {}
    ) =>
      runner.run({
        args: [
          command,
          '--configPath',
          path,
          '--projectName',
          options.projectName,
          '--stage',
          stage,
          '--region',
          options.region,
          '--profile',
          options.profile,
          ...args
        ],
        fixture: { ...withoutConsole(state.cliHome!), ...fixture },
        invocationId: `spend-canary-${command.replace(':', '-')}-${stage}-${run}-${++invocations}`
      });
    const cliText = (records: unknown) => JSON.stringify(records);
    const commandResult = (result: Json) => (isRecord(result.data) ? (result.data.result as Json) : {});
    const aaReport = awsResourceNames.lambda('report', state.stacks.aa.stackName);
    const foreign = { [SPEND_TEST_FOREIGN_TARGET_ENV]: `report=${aaReport}` };
    const shortStops = { [SPEND_TEST_MAX_STOP_MINUTES_ENV]: String(TEST_STOP_MINUTES) };
    const checkRulesDisabled = new Set<string>();

    deployAttempted = true;
    const deployed = await step('1 deploy two stages with spend protection', async () => {
      // One after the other: each source-CLI run builds the CLI first.
      const aa = await cli('deploy', 'aa', { args: ['--autoConfirmOperation'], fixture: shortStops });
      const aaDeployedAt = Date.now();
      const bb = await cli('deploy', 'bb', { args: ['--autoConfirmOperation'], fixture: foreign });
      const notice = cliText(aa.records).match(/Spend protection watches [^"]*?a month[^"]*?function\./)?.[0];
      assert(notice, 'The deploy did not print what the monitoring costs.');
      const describe = async (stage: StageName) => {
        const stackState = state.stacks[stage];
        const stack = await describeStack(clients.cloudFormation, stackState.stackName);
        assert(stack?.StackId, `${stackState.stackName} does not exist after the deploy.`);
        assertOwned(stack, options.owner);
        stackState.stackId = stack.StackId;
        const resources = await readStackResources(clients.cloudFormation, stackState.stackName);
        recordOwned(stackState, resources);
        await writeState(options, state);
        const physical = (logicalId: string) =>
          resources.find(({ LogicalResourceId }) => LogicalResourceId === logicalId)?.PhysicalResourceId;
        const mapping = physical(cfLogicalNames.eventSourceMapping('worker', 0));
        const queueUrl = physical(cfLogicalNames.sqsQueue('jobs'));
        const apiId = physical(cfLogicalNames.httpApi('api'));
        const rule = physical(cfLogicalNames.stageCheckScheduleRule());
        assert(
          mapping && queueUrl && apiId && rule,
          `Stage ${stage} is missing its mapping, queue, API or check rule.`
        );
        return {
          stage,
          bucket: stackState.deploymentBucket,
          stackName: stackState.stackName,
          mapping,
          queueUrl,
          mapping2: physical(cfLogicalNames.eventSourceMapping('worker2', 0)),
          queueUrl2: physical(cfLogicalNames.sqsQueue('jobs2')),
          rule,
          apiUrl: `https://${apiId}.execute-api.${options.region}.amazonaws.com/report`,
          worker: awsResourceNames.lambda('worker', stackState.stackName),
          worker2: awsResourceNames.lambda('worker2', stackState.stackName),
          report: awsResourceNames.lambda('report', stackState.stackName),
          workflow: awsResourceNames.lambda(WORKFLOW, stackState.stackName),
          check: awsResourceNames.lambda(STAGE_CHECK_RESOURCE_NAME, stackState.stackName),
          scheduleGroup: spendScheduleGroupName(stackState.stackName)
        };
      };
      const result = { aa: await describe('aa'), bb: await describe('bb') };
      assert(result.bb.mapping2 && result.bb.queueUrl2, 'Stage bb is missing worker2.');
      for (const uuid of [result.aa.mapping, result.bb.mapping, result.bb.mapping2!]) {
        assert((await mappingState(clients, uuid)) === 'Enabled', 'A trigger is not enabled after the deploy.');
      }
      // What the workflow checks before an automatic stop: nothing else invokes aa's worker; bb's has its route.
      const leverClients = createLeverClients({
        credentials: fromIni({ profile: options.profile }),
        region: options.region
      });
      const otherWays = {
        aa: await otherWaysIn({
          functionName: result.aa.worker,
          mappingUuids: [result.aa.mapping],
          clients: leverClients
        }),
        bb: await otherWaysIn({
          functionName: result.bb.worker,
          mappingUuids: [result.bb.mapping],
          clients: leverClients
        })
      };
      for (const client of Object.values(leverClients)) (client as { destroy?: () => void }).destroy?.();
      assert(!otherWays.aa.length && otherWays.bb.length, `Other ways in: ${JSON.stringify(otherWays)}`);
      return { ...result, deployMs: { aa: aa.durationMs, bb: bb.durationMs }, notice, otherWays, aaDeployedAt };
    });
    const { aa, bb } = deployed;
    const bbQueues = [bb.queueUrl, bb.queueUrl2!];

    await step('2 give each worker a normal', async () => {
      // A real normal needs a day of history. Everything after this uses what AWS reports. The deploys stay recorded:
      // the 30 minutes after them hold stops off.
      const past = new Date(Date.now() - 48 * HOUR).toISOString();
      const normal = (data: SpendData, resourceName: string) => {
        data.firstSeen[`${resourceName}:lambda`] = past;
        data.baselines[`${resourceName}:lambda`] = {
          usdPerHour: NORMAL_USD_PER_HOUR,
          historyHours: 48,
          computedAt: new Date().toISOString()
        };
      };
      await updateSpendData(clients, aa.bucket, (data) => normal(data, 'worker'));
      await updateSpendData(clients, bb.bucket, (data) => {
        normal(data, 'worker');
        normal(data, 'worker2');
      });
      return { normalUsdPerHour: NORMAL_USD_PER_HOUR };
    });

    // Independent messages to every queue, until the scenario no longer needs them or the hard time limit.
    const traffic = startTraffic(clients, [aa.queueUrl, ...bbQueues], aa.apiUrl);
    try {
      const found = await step(
        '3 the check alerts on every worker: aa is stopped by itself, bb waits for a person',
        async () => {
          const startedAt = Date.now();
          const latency = createLatencyProbe(clients, latencyQueries(aa));
          const seconds = (at: string | null | undefined) =>
            at ? Math.round((Date.parse(at) - startedAt) / 1000) : null;
          let stopActiveAt: number | undefined;
          const foundInTime = await until(
            'a stop of aa in effect and both proposals of bb waiting',
            BURST_LIMIT_MS,
            async () => {
              await latency.poll().catch((error: unknown) => console.warn(`latency probe: ${String(error)}`));
              const [aaData, bbData] = await Promise.all([
                spendData(clients, aa.bucket),
                spendData(clients, bb.bucket)
              ]);
              const stopOf = (data: SpendData | undefined, resourceName: string) =>
                data?.stops.find((stop) => stop.resourceName === resourceName && stop.meter === 'lambda');
              const eventOf = (data: SpendData | undefined, resourceName: string) =>
                data?.events.find(
                  (event) => event.resourceName === resourceName && event.meter === 'lambda' && event.alertedAt
                );
              const aaStop = stopOf(aaData, 'worker');
              if (aaStop?.state === 'released') throw new Error(`aa's stop ended early: ${JSON.stringify(aaStop)}`);
              if (aaStop?.state === 'active') stopActiveAt ??= Date.now();
              const waiting = ['worker', 'worker2'].map((name) => stopOf(bbData, name));
              for (const stop of waiting) {
                if (stop?.state === 'released')
                  throw new Error(`A proposal of bb ended early: ${JSON.stringify(stop)}`);
              }
              const ready =
                stopActiveAt &&
                Date.now() - stopActiveAt > 60_000 &&
                waiting.every((stop) => stop?.state === 'proposed' && stop.runArn && stop.awaiting === 'approval');
              if (!ready) return undefined;
              return {
                aa: { event: eventOf(aaData, 'worker')!, stop: aaStop! },
                bb: { worker: waiting[0]!, worker2: waiting[1]!, event: eventOf(bbData, 'worker') }
              };
            },
            20_000
          );
          for (let poll = 0; poll < 4; poll++) {
            await sleep(20_000);
            await latency.poll().catch(() => undefined);
          }
          return {
            ...foundInTime,
            alertAfterSeconds: {
              aa: seconds(foundInTime.aa.event?.alertedAt),
              bb: seconds(foundInTime.bb.event?.alertedAt)
            },
            aaStopAfterSeconds: seconds(foundInTime.aa.stop.startedAt),
            dataLatency: latency.summary(startedAt, Date.now())
          };
        }
      );

      await step('4 aa: the queue trigger is disabled with its end scheduled; bb: nothing is stopped', async () => {
        const { stop } = found.aa;
        assert(
          stop.lever === 'disable-trigger' && stop.automatic && stop.scheduleName,
          `aa's stop: ${JSON.stringify(stop)}`
        );
        assert((await mappingState(clients, aa.mapping)) === 'Disabled', "aa's trigger is not disabled.");
        const waitingMessages = await queueDepth(clients, aa.queueUrl);
        assert(waitingMessages > 0, 'No messages wait in the queue during the stop.');
        // P1-5: the grace period counts from the end of the deploy; the runaway seen during it was stopped after it.
        const afterDeployMinutes = (Date.parse(stop.startedAt!) - deployed.aaDeployedAt) / MINUTE;
        assert(afterDeployMinutes >= 29, `aa was stopped ${afterDeployMinutes} minutes after its deploy.`);
        const minutes = (Date.parse(stop.expiresAt!) - Date.parse(stop.startedAt!)) / MINUTE;
        assert(Math.abs(minutes - TEST_STOP_MINUTES) < 1, `aa's stop lasts ${minutes} minutes.`);
        const schedule = await clients.scheduler.send(
          new GetScheduleCommand({ GroupName: aa.scheduleGroup, Name: stop.scheduleName })
        );
        assert(
          schedule.ScheduleExpression === `at(${stop.expiresAt!.slice(0, 19)})` &&
            schedule.Target?.Arn?.endsWith(':aws-sdk:lambda:updateEventSourceMapping') &&
            JSON.parse(schedule.Target.Input ?? '{}').Uuid === aa.mapping,
          `aa's end schedule: ${JSON.stringify({ expression: schedule.ScheduleExpression, target: schedule.Target })}`
        );
        for (const proposal of [found.bb.worker, found.bb.worker2]) {
          assert(
            proposal.lever === 'zero-concurrency' && !proposal.automatic,
            `bb's proposal is not one that waits for a person: ${JSON.stringify(proposal)}`
          );
        }
        assert((await mappingState(clients, bb.mapping)) === 'Enabled', "bb's trigger changed.");
        const concurrency = await reservedConcurrency(clients, bb.worker);
        assert(concurrency === undefined, `bb's worker has reserved concurrency ${concurrency}.`);
        const stackMetric = await costMetric(clients, aa.stackName);
        assert(stackMetric.length, 'No EstimatedSpendUsdPerHour for the stack.');
        return {
          messagesWaiting: waitingMessages,
          stopMinutes: Math.round(minutes * 10) / 10,
          schedule: { expression: schedule.ScheduleExpression, target: schedule.Target?.Arn },
          bbLever: found.bb.worker.lever,
          stoppedMinutesAfterDeploy: Math.round(afterDeployMinutes * 10) / 10,
          stackMetricMax: Math.max(...stackMetric)
        };
      });

      await step('5 runs started by hand, and plain invokes, approve and undo nothing', async () => {
        // The current generation of each stage, copied from its state record as anyone who can read it could.
        const generation = (await readStateRecord(clients, bb.bucket)).record.generation;
        const aaGeneration = (await readStateRecord(clients, aa.bucket)).record.generation;
        const results: Json = {};
        for (const [name, target, payload] of [
          ['approve by plain invoke', bb, { action: 'approve', subjectId: found.bb.worker2.stopId }],
          [
            'stop with a copied generation',
            bb,
            { action: 'stop', subjectId: found.bb.worker2.stopId, authorizedBy: { generation } }
          ],
          ['undo by plain invoke', aa, { action: 'release', subjectId: found.aa.stop.stopId }],
          [
            'forged target',
            aa,
            {
              action: 'stop',
              subjectId: 'forged-stop',
              authorizedBy: { generation: aaGeneration },
              functionName: bb.worker,
              target: `arn:aws:lambda:${options.region}:${options.expectedAccountId}:function:${bb.worker}`
            }
          ]
        ] as const) {
          const outcome = await invokeWorkflow(
            clients,
            target.workflow,
            `forged-${name.replace(/\W+/g, '-')}`,
            payload
          );
          assert(outcome.outcome === 'refused', `${name} was not refused: ${JSON.stringify(outcome)}`);
          results[name] = outcome;
        }
        assert((await mappingState(clients, aa.mapping)) === 'Disabled', "A forged run changed aa's stop.");
        assert((await reservedConcurrency(clients, bb.worker2)) === undefined, 'A forged run stopped bb.');
        const bbData = await spendData(clients, bb.bucket);
        const worker2 = bbData?.stops.find(({ stopId }) => stopId === found.bb.worker2.stopId);
        assert(
          worker2?.state === 'proposed' && worker2.runArn === found.bb.worker2.runArn,
          `worker2: ${JSON.stringify(worker2)}`
        );
        return results;
      });

      await step('6 aa: the stop ends by itself, with the check and the run stopped', async () => {
        const { stop } = found.aa;
        await clients.eventBridge.send(new DisableRuleCommand({ Name: aa.rule }));
        checkRulesDisabled.add(aa.rule);
        await clients.lambda.send(
          new StopDurableExecutionCommand({ DurableExecutionArn: stop.runArn!, Error: { ErrorType: 'CanaryStopped' } })
        );
        const enabledAt = await until(
          "aa's trigger to be enabled by its end schedule",
          Date.parse(stop.expiresAt!) - Date.now() + 5 * MINUTE,
          async () => {
            const current = await mappingState(clients, aa.mapping);
            return (current === 'Enabled' || current === 'Enabling') && Date.now();
          },
          10_000
        );
        const scheduleGone = await until('the end schedule to delete itself', 3 * MINUTE, () =>
          gone(
            () =>
              clients.scheduler.send(new GetScheduleCommand({ GroupName: aa.scheduleGroup, Name: stop.scheduleName! })),
            ['ResourceNotFoundException']
          )
        );
        await clients.eventBridge.send(new EnableRuleCommand({ Name: aa.rule }));
        checkRulesDisabled.delete(aa.rule);
        const recorded = await until(
          'the check to record the end',
          12 * MINUTE,
          async () => {
            const ended = (await spendData(clients, aa.bucket))?.stops.find(({ stopId }) => stopId === stop.stopId);
            return ended?.state === 'released' && ended;
          },
          20_000
        );
        assert(recorded.endedBy === 'expiry', `The stop ended by ${recorded.endedBy}.`);
        return {
          endedSecondsAfterItsEnd: Math.round((enabledAt - Date.parse(stop.expiresAt!)) / 1000),
          scheduleDeletedItself: scheduleGone,
          recorded: { endedBy: recorded.endedBy, note: recorded.note }
        };
      });

      await step('7 bb: approve and undo answer the run’s own callbacks', async () => {
        const stopId = found.bb.worker.stopId;
        const listed = commandResult((await cli('spend:list', 'bb', { configPath: bbConfigPath })).result);
        assert(JSON.stringify(listed.stops).includes(stopId), '`spend list` does not show the proposal.');
        const approved = commandResult(
          (await cli('spend:approve', 'bb', { args: [stopId, '--autoConfirmOperation'], configPath: bbConfigPath }))
            .result
        );
        assert(isRecord(approved.stop) && approved.stop.state === 'active', `Approve: ${JSON.stringify(approved)}`);
        assert(
          (await reservedConcurrency(clients, bb.worker)) === 0,
          "bb's worker is not throttled after the approval."
        );
        const undone = commandResult(
          (await cli('spend:undo', 'bb', { args: [stopId], configPath: bbConfigPath })).result
        );
        assert(
          isRecord(undone.stop) && undone.stop.state === 'released' && undone.stop.endedBy === 'person',
          `Undo: ${JSON.stringify(undone)}`
        );
        const after = await reservedConcurrency(clients, bb.worker);
        assert(after === undefined, `bb's worker has reserved concurrency ${after} after the undo.`);
        return { approved: approved.stop.startedAt, undone: undone.stop.endedAt };
      });

      await step('8 bb: a proposal made before a redeploy does not act after it', async () => {
        const proposal = found.bb.worker2;
        // The callback ID a person with the right permission could still hold from before the deploy.
        const history = buildRunHistory(await historyOf(clients, proposal.runArn!));
        const callbackId = pendingCallbacks(history).find((candidate) => candidate.name === 'approval')?.callbackId;
        assert(callbackId, 'The run of worker2 does not wait on its approval callback.');
        await writeFile(bbConfigPath, (await readFile(bbConfigPath, 'utf8')).replace("value: '1'", "value: '2'"));
        const redeploy = await cli('deploy', 'bb', {
          args: ['--autoConfirmOperation'],
          fixture: foreign,
          configPath: bbConfigPath
        });
        const voided = (await spendData(clients, bb.bucket))?.stops.find(({ stopId }) => stopId === proposal.stopId);
        assert(
          voided?.state === 'released' && voided.endedBy === 'void',
          `After the redeploy: ${JSON.stringify(voided)}`
        );
        const execution = await clients.lambda.send(
          new GetDurableExecutionCommand({ DurableExecutionArn: proposal.runArn! })
        );
        assert(execution.Status === 'STOPPED', `The proposal's run is ${execution.Status} after the redeploy.`);
        const late = await clients.lambda
          .send(
            new SendDurableExecutionCallbackSuccessCommand({
              CallbackId: callbackId,
              Result: Buffer.from(JSON.stringify({ planId: proposal.plan.planId }))
            })
          )
          .then(
            () => 'accepted',
            (error: { name?: string }) => error.name ?? 'Error'
          );
        await sleep(30_000);
        const concurrency = await reservedConcurrency(clients, bb.worker2);
        assert(concurrency === undefined, `worker2 has reserved concurrency ${concurrency} after the late approval.`);
        const refused = await cli('spend:approve', 'bb', {
          args: [proposal.stopId, '--autoConfirmOperation'],
          configPath: bbConfigPath
        }).then(
          () => 'accepted',
          (error: unknown) => String(error).slice(0, 300)
        );
        assert(refused !== 'accepted', 'The CLI approved a void proposal.');
        return { deployMs: redeploy.durationMs, runStatus: execution.Status, lateCallback: late, cliApprove: refused };
      });
    } finally {
      await traffic.stop();
      for (const rule of checkRulesDisabled)
        await clients.eventBridge.send(new EnableRuleCommand({ Name: rule })).catch(() => {});
    }

    await step("9 bb's role is refused on aa's function", async () => {
      const stopId = 'report.lambda.forged.zero-concurrency';
      const { record } = await readStateRecord(clients, bb.bucket);
      const reportLogicalId = cfLogicalNames.lambda('report');
      const physicalId = (await readStackResources(clients.cloudFormation, bb.stackName)).find(
        ({ LogicalResourceId }) => LogicalResourceId === reportLogicalId
      )?.PhysicalResourceId;
      assert(physicalId && record.settingsRevision, 'bb has no report function or settings revision.');
      // A proposal as the check makes one, for the resource whose lever 3 the test settings aim at aa's function.
      await updateSpendData(clients, bb.bucket, (data) => {
        data.stops.unshift({
          stopId,
          eventId: 'report.lambda.forged',
          resourceName: 'report',
          meter: 'lambda',
          lever: 'zero-concurrency',
          state: 'proposed',
          automatic: false,
          plan: buildPlan({
            stopId,
            settingsRevision: record.settingsRevision!,
            generation: record.generation,
            lever: 'zero-concurrency',
            targets: [{ logicalId: reportLogicalId, physicalId }],
            positivelyNonProduction: true,
            automatic: false
          }),
          runArn: null,
          awaiting: null,
          proposedAt: new Date().toISOString(),
          startedAt: null,
          expiresAt: new Date(Date.now() + HOUR).toISOString(),
          scheduleName: null,
          estimatedUsdPerHour: 1,
          heldBack: null,
          projectedUsdNotSpent: null,
          before: null,
          approvedAt: null,
          endedAt: null,
          endedBy: null,
          note: null
        });
      });
      await until(
        'the check to start the proposal’s run',
        8 * MINUTE,
        async () => {
          const stop = (await spendData(clients, bb.bucket))?.stops.find((candidate) => candidate.stopId === stopId);
          if (stop?.state === 'released') throw new Error(`The forged proposal ended: ${JSON.stringify(stop)}`);
          return stop?.awaiting === 'approval';
        },
        20_000
      );
      const approved = commandResult(
        (await cli('spend:approve', 'bb', { args: [stopId, '--autoConfirmOperation'], configPath: bbConfigPath }))
          .result
      );
      assert(
        isRecord(approved.stop) &&
          approved.stop.endedBy === 'refused' &&
          String(approved.stop.note).includes('AccessDenied'),
        `The approval was not refused by AWS: ${JSON.stringify(approved)}`
      );
      assert(
        (await reservedConcurrency(clients, aa.report)) === undefined,
        "aa's function got a reserved concurrency."
      );
      const roleName = (
        await clients.lambda.send(new GetFunctionCommand({ FunctionName: bb.workflow }))
      ).Configuration?.Role?.split('/').at(-1);
      const roleArn = `arn:aws:iam::${options.expectedAccountId}:role/${roleName}`;
      const functionArn = (name: string) =>
        `arn:aws:lambda:${options.region}:${options.expectedAccountId}:function:${name}`;
      const mappingArn = (uuid: string) =>
        `arn:aws:lambda:${options.region}:${options.expectedAccountId}:event-source-mapping:${uuid}`;
      const scheduleArn = (group: string, name: string) =>
        `arn:aws:scheduler:${options.region}:${options.expectedAccountId}:schedule/${group}/${name}`;
      const simulate = async (role: string, action: string, resource: string) => {
        const { EvaluationResults = [] } = await clients.iam.send(
          new SimulatePrincipalPolicyCommand({ PolicySourceArn: role, ActionNames: [action], ResourceArns: [resource] })
        );
        return EvaluationResults[0]?.EvalDecision;
      };
      const aaRoleName = (
        await clients.lambda.send(new GetFunctionCommand({ FunctionName: aa.workflow }))
      ).Configuration?.Role?.split('/').at(-1);
      const aaRole = `arn:aws:iam::${options.expectedAccountId}:role/${aaRoleName}`;
      const decisions = {
        bbPutConcurrencyOwn: await simulate(roleArn, 'lambda:PutFunctionConcurrency', functionArn(bb.worker)),
        bbPutConcurrencyOther: await simulate(roleArn, 'lambda:PutFunctionConcurrency', functionArn(aa.report)),
        aaUpdateMappingOwn: await simulate(aaRole, 'lambda:UpdateEventSourceMapping', mappingArn(aa.mapping)),
        aaUpdateMappingOther: await simulate(aaRole, 'lambda:UpdateEventSourceMapping', mappingArn(bb.mapping)),
        aaCreateScheduleOwn: await simulate(
          aaRole,
          'scheduler:CreateSchedule',
          scheduleArn(aa.scheduleGroup, 'spend-worker')
        ),
        aaCreateScheduleOther: await simulate(
          aaRole,
          'scheduler:CreateSchedule',
          scheduleArn(aa.scheduleGroup, 'spend-report')
        ),
        // No queue lever on bb: its role cannot touch a mapping, not even its own.
        bbUpdateMappingOwn: await simulate(roleArn, 'lambda:UpdateEventSourceMapping', mappingArn(bb.mapping))
      };
      assert(
        decisions.bbPutConcurrencyOwn === 'allowed' &&
          decisions.aaUpdateMappingOwn === 'allowed' &&
          decisions.aaCreateScheduleOwn === 'allowed' &&
          decisions.bbPutConcurrencyOther !== 'allowed' &&
          decisions.aaUpdateMappingOther !== 'allowed' &&
          decisions.aaCreateScheduleOther !== 'allowed' &&
          decisions.bbUpdateMappingOwn !== 'allowed',
        `Unexpected IAM decisions: ${JSON.stringify(decisions)}`
      );
      return { note: approved.stop.note, decisions };
    });

    await step('10 what the check itself cost', async () => {
      const events = await filterAllLogEvents(clients, `/aws/lambda/${aa.check}`, '"spend checked"');
      const ticks = events.flatMap(({ message = '' }) => {
        const entry = loggedObject(message);
        return entry?.message === 'spend checked' ? [entry] : [];
      });
      const tickEvents = await filterAllLogEvents(clients, `/aws/lambda/${aa.check}`, '"stage check ran"');
      // How long the spend check took in each tick, from the tick's own log line.
      const spendCheckMs = tickEvents.flatMap(({ message = '' }) => {
        const checks = loggedObject(message)?.checks;
        return Array.isArray(checks)
          ? checks.flatMap((check) => (isRecord(check) && check.check === 'spend' ? [Number(check.ms)] : []))
          : [];
      });
      const { MetricDataResults = [] } = await clients.cloudWatch.send(
        new GetMetricDataCommand({
          StartTime: new Date(Date.now() - 2 * HOUR),
          EndTime: new Date(),
          MetricDataQueries: (['Average', 'Maximum', 'SampleCount'] as const).map((stat) => ({
            Id: stat.toLowerCase(),
            MetricStat: {
              Metric: {
                Namespace: 'AWS/Lambda',
                MetricName: 'Duration',
                Dimensions: [{ Name: 'FunctionName', Value: aa.check }]
              },
              Period: 7200,
              Stat: stat
            }
          }))
        })
      );
      const value = (id: string) => MetricDataResults.find(({ Id }) => Id === id)?.Values?.[0] ?? null;
      const metrics = Number(ticks.at(-1)?.metrics ?? 0);
      // A stack with 5, 20 and 100 functions: three metrics each (duration, invocations, log ingestion). CloudWatch bills
      // per metric requested, so the bill follows from the count; the time of the batched reads is measured here.
      const sizes: Json = {};
      for (const functions of [5, 20, 100]) {
        const queries = Array.from({ length: functions }, (_, index) => [
          ['AWS/Lambda', 'Duration', 'FunctionName', `${aa.stackName}-f${index}`],
          ['AWS/Lambda', 'Invocations', 'FunctionName', `${aa.stackName}-f${index}`],
          ['AWS/Logs', 'IncomingBytes', 'LogGroupName', `/aws/lambda/${aa.stackName}-f${index}`]
        ])
          .flat()
          .map(([namespace, metricName, dimension, dimensionValue], index) => ({
            Id: `m${index}`,
            MetricStat: {
              Metric: {
                Namespace: namespace,
                MetricName: metricName,
                Dimensions: [{ Name: dimension!, Value: dimensionValue! }]
              },
              Period: 300,
              Stat: 'Sum'
            }
          }));
        const end = Math.floor(Date.now() / 300_000) * 300_000;
        const tickStartedAt = Date.now();
        await clients.cloudWatch.send(
          new GetMetricDataCommand({
            StartTime: new Date(end - 30 * MINUTE),
            EndTime: new Date(end),
            MetricDataQueries: queries
          })
        );
        const tickMs = Date.now() - tickStartedAt;
        const baselineStartedAt = Date.now();
        for (let from = 0; from < queries.length; from += 50) {
          await clients.cloudWatch.send(
            new GetMetricDataCommand({
              StartTime: new Date(end - 7 * 24 * HOUR),
              EndTime: new Date(end),
              MetricDataQueries: queries.slice(from, from + 50).map((query, index) => ({ ...query, Id: `m${index}` }))
            })
          );
        }
        sizes[`${functions} functions`] = {
          metrics: queries.length,
          tickReadMs: tickMs,
          hourlyBaselineReadMs: Date.now() - baselineStartedAt,
          monthly: estimateMonitoringCost({ metrics: queries.length, region: options.region })
        };
      }
      return {
        ...(ticks.length ? {} : { logSample: events[0]?.message?.slice(0, 400) ?? null }),
        sizes,
        ticks: ticks.length,
        metricsPerTick: metrics,
        spendCheckMs,
        checkDurationMs: { average: value('average'), maximum: value('maximum'), invocations: value('samplecount') },
        assumedSecondsPerTick: CHECK_SECONDS_PER_TICK,
        monthlyEstimate: estimateMonitoringCost({ metrics, region: options.region })
      };
    });
  } catch (error) {
    bodyError = asError(error);
  } finally {
    if (!cleanupOnly && deployAttempted) {
      try {
        report.cleanup = await cleanup(clients, options, runner);
      } catch (error) {
        cleanupError = asError(error);
        report.cleanup = { failed: String(error), recoveryCommand: cleanupCommand(options, PREFIX, SCRIPT) };
      }
    }
    await runner.dispose();
    report.finishedAt = new Date().toISOString();
    report.result = bodyError || cleanupError ? 'failed' : 'passed';
    if (bodyError) report.error = String(bodyError);
    await writeReport();
    for (const client of Object.values(clients)) client.destroy();
  }
  if (cleanupError) {
    console.error(
      `Cleanup did not finish. Keep ${options.stateFile} and run:\n${cleanupCommand(options, PREFIX, SCRIPT)}`
    );
  }
  if (bodyError && cleanupError)
    throw new AggregateError([bodyError, cleanupError], 'The canary and its cleanup failed.');
  if (bodyError) throw bodyError;
  if (cleanupError) throw cleanupError;
  console.info(`Spend protection canary passed for project ${options.projectName}, and its deletion was verified.`);
};

if (import.meta.main) {
  runSpendProtectionCanary({ cleanupOnly: process.argv.includes('--cleanup-only') }).catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
