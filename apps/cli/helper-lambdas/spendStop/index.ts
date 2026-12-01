import { type DurableContext, withDurableExecution } from '@aws/durable-execution-sdk-js';
import { CloudFormationClient, ListStackResourcesCommand } from '@aws-sdk/client-cloudformation';
import { S3Client } from '@aws-sdk/client-s3';
import { STAGE_RUNTIME_ENV } from '../stage-runtime/contracts';
import { createRuntimeStores } from '../stage-runtime/record-store';
import { isBackOffError, openRuntimeWriter } from '../stage-runtime/runtime-writer';
import { readStageSettings, type StageSettingsRecord } from '../stage-runtime/stage-settings';
import {
  type FeatureState,
  withOperationFailed,
  withOperationFinished,
  withOperationStarted
} from '../stage-runtime/stage-state';
import { runSpendStop, type SpendStopDependencies, type SpendStopResult } from './run';
import { createLeverClients, type PhysicalIds } from './levers';

/**
 * The `spend-stop` workflow: carries out one decision about one stop, then ends.
 *
 * Its input is `{ "action": "stop" | "approve" | "reject" | "release", "subjectId": "<stop ID>" }` and nothing else is
 * read from it. The stop comes from the stage's state record by its ID; the resource it acts on, and whether the stop
 * may run without a person, come from the settings record the deploy wrote. A run started by hand with any JSON can
 * therefore neither name a resource nor skip an approval. The role reaches only the stack's own resources.
 */

const requestHandler = { requestTimeout: 8000, connectionTimeout: 2000 };
const s3 = new S3Client({ maxAttempts: 3, requestHandler });
const cloudFormation = new CloudFormationClient({ maxAttempts: 3, requestHandler });
const leverClients = createLeverClients({ maxAttempts: 3, requestHandler });

const requiredEnv = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`The spend-stop workflow is missing its ${name} setting.`);
  return value;
};

const listStackResources = async (stackName: string): Promise<PhysicalIds> => {
  const physicalIds: PhysicalIds = {};
  let NextToken: string | undefined;
  do {
    const page = await cloudFormation.send(new ListStackResourcesCommand({ StackName: stackName, NextToken }));
    for (const { LogicalResourceId, PhysicalResourceId, ResourceType, ResourceStatus } of page.StackResourceSummaries ??
      []) {
      if (!LogicalResourceId || !PhysicalResourceId || ResourceStatus?.startsWith('DELETE')) continue;
      physicalIds[LogicalResourceId] = { physicalId: PhysicalResourceId, type: ResourceType ?? '' };
    }
    NextToken = page.NextToken;
  } while (NextToken);
  return physicalIds;
};

const LEASE_ATTEMPTS = 3;
const LEASE_RETRY_SECONDS = 20;

export const spendStopWorkflow = async (event: unknown, context: DurableContext): Promise<SpendStopResult> => {
  const holderId = context.executionContext.durableExecutionArn;
  const bucketName = requiredEnv(STAGE_RUNTIME_ENV.deploymentBucket);
  const stores = () => createRuntimeStores({ s3, bucketName });

  const settings = await context.step(
    'read-settings',
    async () =>
      ((await readStageSettings({
        s3,
        bucketName,
        revision: requiredEnv(STAGE_RUNTIME_ENV.settingsRevision)
      })) ?? null) as StageSettingsRecord | null
  );

  const dependencies: SpendStopDependencies = {
    settings,
    holderId,
    listStackResources,
    leverClients,
    openWriter: ({ expectedGeneration, resume }) =>
      openRuntimeWriter({
        feature: 'spend-stop',
        ...stores(),
        holderId,
        operation: 'spend protection',
        expectedGeneration,
        resume
      }),
    isBackOffError,
    states: { withOperationStarted, withOperationFinished, withOperationFailed } as {
      withOperationStarted: typeof withOperationStarted;
      withOperationFinished: (state: FeatureState | undefined, options: { phase: string }) => FeatureState;
      withOperationFailed: typeof withOperationFailed;
    },
    now: () => Date.now()
  };

  return runSpendStop({
    event,
    dependencies,
    // Every AWS call runs inside a step, so a replay does not repeat it. While another operation holds the lease, the
    // run waits and tries again, then gives up: the check starts another run on a later tick.
    step: (name, work) => context.step(name, work),
    wait: (name, seconds) => context.wait(name, { seconds }),
    leaseAttempts: LEASE_ATTEMPTS,
    leaseRetrySeconds: LEASE_RETRY_SECONDS
  });
};

export default withDurableExecution(spendStopWorkflow);
