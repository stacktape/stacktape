import { type DurableContext, withDurableExecution } from '@aws/durable-execution-sdk-js';
import { LambdaClient, TagResourceCommand } from '@aws-sdk/client-lambda';
import { S3Client } from '@aws-sdk/client-s3';
import { STAGE_RUNTIME_ENV } from '../stage-runtime/contracts';
import { createRuntimeStores } from '../stage-runtime/record-store';
import { EXAMPLE_TAG_NAME, type ExampleFeatureSettings } from './contract';
import { isBackOffError, openRuntimeWriter } from '../stage-runtime/runtime-writer';
import { readStageSettings } from '../stage-runtime/stage-settings';
import { withOperationFailed, withOperationFinished, withOperationStarted } from '../stage-runtime/stage-state';

/**
 * The example internal workflow. It is the smallest workflow that follows every rule a real one must follow, and the
 * foundation's tests and real-AWS scenario run it. No real stack has the `example` feature.
 *
 * What it does: it puts a tag on one function of its own stack. What to copy from it:
 *
 * - The input names an action from a fixed list and nothing else. The function to tag comes from the stage's settings
 *   record, which only a deploy writes. A run started by hand with any JSON cannot make it touch something else.
 * - It takes the stack's lease before it changes anything, and backs off when a deploy or another run holds it.
 * - It records the operation in the state record before the change, and the result after it.
 * - It confirms the lease and the generation right before the change.
 * - It is short: one transition, then it ends.
 */

const ACTIONS = ['touch'] as const;
type Action = (typeof ACTIONS)[number];

export type ExampleResult =
  | { outcome: 'refused' | 'feature-off' | 'backed-off' | 'superseded' }
  | { outcome: 'touched'; touches: number }
  | { outcome: 'failed'; error: string };

const LEASE_ATTEMPTS = 3;
const LEASE_RETRY_SECONDS = 20;

const requestHandler = { requestTimeout: 8000, connectionTimeout: 2000 };
const s3 = new S3Client({ maxAttempts: 3, requestHandler });
const lambda = new LambdaClient({ maxAttempts: 3, requestHandler });

const requiredEnv = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`The example workflow is missing its ${name} setting.`);
  return value;
};

const stores = () => createRuntimeStores({ s3, bucketName: requiredEnv(STAGE_RUNTIME_ENV.deploymentBucket) });

export const exampleWorkflow = async (event: unknown, context: DurableContext): Promise<ExampleResult> => {
  const action = (event as { action?: unknown } | null)?.action;
  if (!ACTIONS.includes(action as Action)) return { outcome: 'refused' };
  // The run's ARN names the writer, so every invocation of this run holds the same lease.
  const holderId = context.executionContext.durableExecutionArn;

  const settings = await context.step('read-settings', async () => {
    const record = await readStageSettings({
      s3,
      bucketName: requiredEnv(STAGE_RUNTIME_ENV.deploymentBucket),
      revision: requiredEnv(STAGE_RUNTIME_ENV.settingsRevision)
    });
    return (record?.features.example as ExampleFeatureSettings | undefined) ?? null;
  });
  if (!settings?.targetFunctionArn) return { outcome: 'feature-off' };

  // Take the lease and record the operation. While a deploy or another run holds the lease: wait, try again, give up.
  let generation: number | undefined;
  for (let attempt = 1; attempt <= LEASE_ATTEMPTS && generation === undefined; attempt++) {
    const begun = await context.step(`begin-${attempt}`, async () => {
      const startedAt = Date.now();
      try {
        const writer = await openRuntimeWriter({
          feature: 'example',
          ...stores(),
          holderId,
          operation: 'example touch'
        });
        try {
          await writer.update((state) =>
            withOperationStarted(state, {
              phase: 'touching',
              operation: {
                id: holderId.slice(-40),
                kind: 'touch',
                startedAt: new Date(startedAt).toISOString(),
                dueBy: new Date(startedAt + ((settings.holdSeconds ?? 0) + 120) * 1000).toISOString(),
                runId: holderId
              },
              before: { touches: (state?.data?.touches as number | undefined) ?? 0 }
            })
          );
        } catch (error) {
          await writer.close();
          throw error;
        }
        // The lease stays held for the next step of this run.
        await writer.close({ keepLease: true });
        return { generation: writer.generation };
      } catch (error) {
        if (isBackOffError(error)) return { busy: true };
        throw error;
      }
    });
    if ('generation' in begun) generation = begun.generation;
    else if (attempt < LEASE_ATTEMPTS) await context.wait(`lease-busy-${attempt}`, { seconds: LEASE_RETRY_SECONDS });
  }
  if (generation === undefined) return { outcome: 'backed-off' };

  if (settings.holdSeconds) await context.wait('hold', { seconds: Math.min(settings.holdSeconds, 90) });

  const result = await context.step('touch', async (): Promise<ExampleResult> => {
    try {
      // A new invocation after the wait: take the lease again under the same name, with the generation of the start.
      const writer = await openRuntimeWriter({
        feature: 'example',
        ...stores(),
        holderId,
        operation: 'example touch',
        expectedGeneration: generation
      });
      try {
        const at = new Date().toISOString();
        // Right before the change: the lease is still ours and no deploy reconciled the stack meanwhile.
        const state = await writer.confirm();
        try {
          await lambda.send(
            new TagResourceCommand({ Resource: settings.targetFunctionArn, Tags: { [EXAMPLE_TAG_NAME]: at } })
          );
        } catch (error) {
          const name = (error as { name?: string }).name ?? 'Error';
          await writer.update((current) =>
            withOperationFailed(current, { phase: 'idle', at, message: `AWS refused to tag the function (${name}).` })
          );
          return { outcome: 'failed', error: name };
        }
        const touches = ((state?.before?.touches as number | undefined) ?? 0) + 1;
        await writer.update((current) => ({
          ...withOperationFinished(current, { phase: 'idle' }),
          before: undefined,
          data: { touches, lastTouchedAt: at }
        }));
        return { outcome: 'touched', touches };
      } finally {
        await writer.close();
      }
    } catch (error) {
      // A deploy took over: it has reconciled what this run left, so the run ends without touching anything.
      if (isBackOffError(error)) return { outcome: 'superseded' };
      throw error;
    }
  });

  if (settings.lingerSeconds) await context.wait('linger', { seconds: settings.lingerSeconds });
  return result;
};

export default withDurableExecution(exampleWorkflow);
