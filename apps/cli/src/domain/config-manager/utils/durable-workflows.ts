import type { StacktapeConfig } from '@stacktape/config';
import type { DurableWorkflowRuntime } from '@stacktape/config/durable-workflows';
import type { LambdaPackaging } from '@stacktape/config/deployment-artifacts';
import type { StpDurableWorkflow } from '@domain-services/config-manager/resolved-types/durable-workflows';
import { CliError } from '@utils/errors';
import { getLambdaRuntime } from './lambdas';

/** AWS's limit for one invocation of a function, durable or not (raised from 900 s on 19 Nov 2026). */
export const MAX_LAMBDA_TIMEOUT_SECONDS = 1800;
/** The longest run AWS allows: 366 days. */
export const MAX_DURABLE_RUN_TIMEOUT_SECONDS = 31_622_400;
/** Runs started by an event source mapping (queues and streams) end after 30 minutes. */
export const MAX_EVENT_SOURCE_MAPPING_RUN_TIMEOUT_SECONDS = 1800;

const SUPPORTED_RUNTIMES: readonly DurableWorkflowRuntime[] = ['nodejs24.x', 'nodejs22.x', 'python3.14', 'python3.13'];

/** Stacktape regions where AWS does not offer Lambda durable functions. */
export const DURABLE_WORKFLOW_UNSUPPORTED_REGIONS: readonly string[] = ['me-south-1'];

/** Events that start runs through an event source mapping, which AWS caps at 30 minutes per run. */
const EVENT_SOURCE_MAPPING_EVENTS = new Set(['sqs', 'kinesis-stream', 'dynamo-db-stream', 'kafka-topic']);

/** Events that wait for the function's response. A durable function cannot answer them. */
const SYNCHRONOUS_EVENTS: Record<string, string> = {
  'http-api-gateway': 'HTTP API',
  'application-load-balancer': 'load balancer',
  'appsync-api': 'AppSync',
  'websocket-api-gateway': 'WebSocket API'
};

/** Function properties a workflow does not have, with what to do instead. */
const UNSUPPORTED_PROPERTIES: Record<string, string> = {
  url: 'A function URL waits for a response, which a workflow cannot give. Start the run from a function instead.',
  cdn: 'A CDN needs a function URL, which a workflow cannot have. Start the run from a function instead.',
  deployment:
    'Gradual traffic shifting does not apply: each run stays on the code it started with, and new runs use the new code right away.',
  destinations:
    'AWS does not send durable runs to destinations. Failed and timed-out runs raise an alert, and the Console lists every run.',
  provisionedConcurrency:
    'Provisioned concurrency is not supported for workflows. Use `reservedConcurrency` to limit how many invocations run at once.',
  releaseCommand: 'Release commands run only for functions and services.',
  tracing: 'Tracing is not supported for workflows yet.',
  retries: 'Set retries in your workflow code, per step (the `retryStrategy` option of `ctx.step`).'
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const configError = (code: string, message: string, hints?: string | string[]) =>
  new CliError({ category: 'CONFIG_VALIDATION', code, message, hints });

/**
 * Checks that the schema would reject with a generic message: synchronous events and function-only properties on a
 * workflow. Runs before the schema validation so the error says why and what to do instead.
 */
export const validateDurableWorkflowsBeforeSchema = ({ config }: { config: StacktapeConfig | null }) => {
  for (const [name, resource] of Object.entries(config?.resources || {})) {
    if (resource?.type !== 'durable-workflow') continue;
    const properties: Record<string, unknown> = isRecord(resource.properties) ? resource.properties : {};
    for (const [property, explanation] of Object.entries(UNSUPPORTED_PROPERTIES)) {
      if (properties[property] !== undefined) {
        throw configError(
          'CONFIG_DURABLE_WORKFLOW_PROPERTY_UNSUPPORTED',
          `Durable workflow \`${name}\` cannot use \`${property}\`. ${explanation}`
        );
      }
    }
    const events = Array.isArray(properties.events) ? (properties.events as { type?: string }[]) : [];
    for (const event of events) {
      const trigger = event?.type && SYNCHRONOUS_EVENTS[event.type];
      if (trigger) {
        throw configError(
          'CONFIG_DURABLE_WORKFLOW_SYNCHRONOUS_EVENT',
          `Durable workflow \`${name}\` cannot be triggered by a \`${event.type}\` event. A ${trigger} waits for a response, and a workflow runs in the background.`,
          `Handle the request in a function that \`connectTo\`s \`${name}\` and starts a run, then respond right away.`
        );
      }
    }
  }
};

/**
 * A workflow bundles the AWS SDK by default. The durable execution SDK calls `@aws-sdk/client-lambda` to record every
 * step, and the version the Lambda runtime ships may lag behind the one the durable SDK was built for, so the whole
 * stack runs on the versions in the project's lockfile. `bundleAwsSdk: false` opts out.
 */
export const withBundledDurableSdk = <Packaging extends LambdaPackaging>(packaging: Packaging): Packaging => {
  if (packaging.type !== 'js-bundle' || packaging.properties.bundleAwsSdk !== undefined) return packaging;
  return { ...packaging, properties: { ...packaging.properties, bundleAwsSdk: true } };
};

/** Checks of a resolved workflow: limits, runtime, region and queue triggers. */
export const validateDurableWorkflowConfig = ({
  workflow,
  region
}: {
  workflow: StpDurableWorkflow;
  region: string;
}) => {
  const { name, timeout, runTimeout, historyRetentionDays, events } = workflow;
  if (DURABLE_WORKFLOW_UNSUPPORTED_REGIONS.includes(region)) {
    throw configError(
      'CONFIG_DURABLE_WORKFLOW_REGION_UNSUPPORTED',
      `Durable workflow \`${name}\` cannot be deployed to ${region}. AWS does not offer Lambda durable functions in that region.`,
      'Deploy the stack to another region.'
    );
  }
  const runtime = getLambdaRuntime({ name, packaging: workflow.packaging, runtime: workflow.runtime });
  if (!SUPPORTED_RUNTIMES.includes(runtime as DurableWorkflowRuntime)) {
    throw configError(
      'CONFIG_DURABLE_WORKFLOW_RUNTIME_UNSUPPORTED',
      `Durable workflow \`${name}\` uses the \`${runtime}\` runtime. Durable workflows run on ${SUPPORTED_RUNTIMES.map((supported) => `\`${supported}\``).join(', ')}.`,
      'Write the workflow in TypeScript, JavaScript or Python, or set `runtime` to one of these.'
    );
  }
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > MAX_LAMBDA_TIMEOUT_SECONDS) {
    throw configError(
      'CONFIG_DURABLE_WORKFLOW_TIMEOUT_INVALID',
      `Durable workflow \`${name}\` has \`timeout: ${timeout}\`. One invocation can run from 1 to ${MAX_LAMBDA_TIMEOUT_SECONDS} seconds.`,
      'For the whole run, waits included, set `runTimeout`.'
    );
  }
  if (!Number.isInteger(runTimeout) || runTimeout < 1 || runTimeout > MAX_DURABLE_RUN_TIMEOUT_SECONDS) {
    throw configError(
      'CONFIG_DURABLE_WORKFLOW_RUN_TIMEOUT_INVALID',
      `Durable workflow \`${name}\` has \`runTimeout: ${runTimeout}\`. A run can last from 1 to ${MAX_DURABLE_RUN_TIMEOUT_SECONDS} seconds (366 days).`
    );
  }
  if (runTimeout < timeout) {
    throw configError(
      'CONFIG_DURABLE_WORKFLOW_RUN_TIMEOUT_TOO_SHORT',
      `Durable workflow \`${name}\` has \`runTimeout: ${runTimeout}\`, shorter than one invocation (\`timeout: ${timeout}\`).`,
      'Set `runTimeout` to at least `timeout`.'
    );
  }
  if (!Number.isInteger(historyRetentionDays) || historyRetentionDays < 1 || historyRetentionDays > 90) {
    throw configError(
      'CONFIG_DURABLE_WORKFLOW_RETENTION_INVALID',
      `Durable workflow \`${name}\` has \`historyRetentionDays: ${historyRetentionDays}\`. AWS keeps run history for 1 to 90 days.`
    );
  }
  const mappingEvent = (events || []).find(({ type }) => EVENT_SOURCE_MAPPING_EVENTS.has(type));
  if (mappingEvent && runTimeout > MAX_EVENT_SOURCE_MAPPING_RUN_TIMEOUT_SECONDS) {
    throw configError(
      'CONFIG_DURABLE_WORKFLOW_QUEUE_RUN_TIMEOUT',
      `Durable workflow \`${name}\` has a \`${mappingEvent.type}\` event, so its runs can last at most 30 minutes. Its \`runTimeout\` is ${runTimeout} seconds.`,
      [
        `Set \`runTimeout: ${MAX_EVENT_SOURCE_MAPPING_RUN_TIMEOUT_SECONDS}\` or less. AWS caps runs started from queues and streams at 30 minutes.`,
        'For longer runs, process the queue in a function that `connectTo`s the workflow and starts a run for each message.'
      ]
    );
  }
};
