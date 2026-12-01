import { type DurableContext, withDurableExecution } from '@aws/durable-execution-sdk-js';
import {
  LambdaClient,
  ListTagsCommand,
  PutFunctionRecursionConfigCommand,
  TagResourceCommand,
  UntagResourceCommand
} from '@aws-sdk/client-lambda';
import { S3Client } from '@aws-sdk/client-s3';
import { authorizedGenerationOf, STAGE_RUNTIME_ENV } from '../stage-runtime/contracts';
import { createRuntimeStores } from '../stage-runtime/record-store';
import { EXAMPLE_TAG_NAME, EXAMPLE_UNUSED_TAG_NAME, type ExampleCall, type ExampleFeatureSettings } from './contract';
import { isBackOffError, openRuntimeWriter, RUNTIME_CALL_TIMEOUT_MS } from '../stage-runtime/runtime-writer';
import { readStageSettings } from '../stage-runtime/stage-settings';
import { withOperationFailed, withOperationFinished, withOperationStarted } from '../stage-runtime/stage-state';

/**
 * The example internal workflow. It is the smallest workflow that follows every rule a real one must follow, and the
 * foundation's tests and real-AWS scenario run it. No real stack has the `example` feature.
 *
 * What it does: it puts a tag on one function of its own stack. What to copy from it:
 *
 * - The input names an action from a fixed list, and the generation the stage check decided on. The function to change
 *   comes from the stage's settings record, which only a deploy writes. A run started by hand with any JSON cannot make
 *   it touch something else.
 * - It takes the stack's lease before it changes anything, and backs off when a deploy or another run holds it.
 * - Its first writer is opened for the generation in the input, so a run that waited for a deploy does not act on what
 *   was decided before that deploy.
 * - It finishes or undoes the operation a run before it left in flight, before it records its own.
 * - It records the operation in the state record before the change, and the result after it.
 * - It confirms the lease, the generation and the release right before the change, and bounds the call by the lease:
 *   the call gets the writer's signal, and its client a timeout shorter than the lease's guard time.
 * - A later step continues only under the lease the earlier step kept (`resume`), once, and only while it is live.
 * - When a call fails without a clear answer, it looks at the resource before it records an outcome.
 * - It is short: one transition, then it ends.
 */

const ACTIONS = ['touch'] as const;
type Action = (typeof ACTIONS)[number];

export type ExampleResult =
  | { outcome: 'refused' | 'feature-off' }
  /** `reason`: the kind of error that told the run to stop, for whoever reads the run's result. */
  | { outcome: 'backed-off' | 'superseded'; reason: string }
  | { outcome: 'touched'; touches: number }
  | { outcome: 'failed'; error: string; refused: ExampleCall[] };

const LEASE_ATTEMPTS = 3;
const LEASE_RETRY_SECONDS = 20;

const requestHandler = { requestTimeout: 8000, connectionTimeout: 2000 };
const s3 = new S3Client({ maxAttempts: 3, requestHandler });
// The client that changes resources gives up within the guard time of the lease. Its retries end with the writer's
// signal, so nothing is sent after the time a confirm covers.
const lambda = new LambdaClient({
  maxAttempts: 3,
  requestHandler: { requestTimeout: Math.min(8000, RUNTIME_CALL_TIMEOUT_MS), connectionTimeout: 2000 }
});

const requiredEnv = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`The example workflow is missing its ${name} setting.`);
  return value;
};

const stores = () => createRuntimeStores({ s3, bucketName: requiredEnv(STAGE_RUNTIME_ENV.deploymentBucket) });

/** The class of an error. Never its message, which can quote a request. */
const kindOf = (error: unknown) => {
  const { constructor, detail } = (error ?? {}) as { constructor?: { name?: string }; detail?: unknown };
  return `${constructor?.name ?? 'Error'}${typeof detail === 'string' ? ` (${detail})` : ''}`;
};

/** AWS said no. Any other error leaves open whether the call was applied. */
const isRefusal = (error: unknown) =>
  ['AccessDeniedException', 'AccessDenied', 'ResourceNotFoundException'].includes(
    (error as { name?: string }).name ?? ''
  );

export const exampleWorkflow = async (event: unknown, context: DurableContext): Promise<ExampleResult> => {
  const action = (event as { action?: unknown } | null)?.action;
  if (!ACTIONS.includes(action as Action)) return { outcome: 'refused' };
  // Only the stage check decides when to touch, and it says for which state of the stack it decided.
  const authorizedGeneration = authorizedGenerationOf(event);
  if (authorizedGeneration === undefined) return { outcome: 'refused' };
  // The run's ARN names the writer.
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
  let begun: { generation: number; tenure: string } | undefined;
  let busyBecause = 'Error';
  for (let attempt = 1; attempt <= LEASE_ATTEMPTS && !begun; attempt++) {
    const result = await context.step(`begin-${attempt}`, async () => {
      const startedAt = Date.now();
      try {
        const writer = await openRuntimeWriter({
          feature: 'example',
          ...stores(),
          holderId,
          operation: 'example touch',
          expectedGeneration: authorizedGeneration
        });
        try {
          if (writer.interrupted) {
            // A run before this one recorded a touch and did not record its end. A tag needs no undoing, so the
            // example closes that operation. A real feature restores from `writer.interrupted.before` here.
            await writer.update((state) => withOperationFinished(state, { phase: 'idle' }));
          }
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
        // The lease stays held for the next step of this run, which continues it by its tenure.
        await writer.close({ keepLease: true });
        return { generation: writer.generation, tenure: writer.tenure };
      } catch (error) {
        if (isBackOffError(error)) return { busy: kindOf(error) };
        throw error;
      }
    });
    if (result.tenure !== undefined) begun = { generation: result.generation, tenure: result.tenure };
    else {
      busyBecause = result.busy;
      if (attempt < LEASE_ATTEMPTS) await context.wait(`lease-busy-${attempt}`, { seconds: LEASE_RETRY_SECONDS });
    }
  }
  if (!begun) return { outcome: 'backed-off', reason: busyBecause };
  const { generation, tenure } = begun;

  if (settings.holdSeconds) await context.wait('hold', { seconds: Math.min(settings.holdSeconds, 90) });

  const result = await context.step('touch', async (): Promise<ExampleResult> => {
    try {
      // A new invocation after the wait. It continues the lease the first step kept, or it does not continue at all:
      // if anyone else held the lease in between, this throws.
      const writer = await openRuntimeWriter({
        feature: 'example',
        ...stores(),
        holderId,
        operation: 'example touch',
        expectedGeneration: generation,
        resume: tenure
      });
      try {
        const at = new Date().toISOString();
        const target = settings.targetFunctionArn;
        const refused: ExampleCall[] = [];
        let refusal = 'AccessDeniedException';
        /** One call that changes the function, right after a confirm and bounded by what that confirm covers. */
        const change = async (name: ExampleCall, call: (abortSignal: AbortSignal) => Promise<unknown>) => {
          // The lease is still this run's, no deploy reconciled the stack, and CloudFormation is at rest.
          await writer.confirm();
          try {
            await call(writer.signal());
          } catch (error) {
            if (!isRefusal(error)) throw error;
            refused.push(name);
            refusal = (error as { name: string }).name;
          }
        };

        const state = await writer.confirm();
        await change('tag', async (abortSignal) => {
          try {
            await lambda.send(new TagResourceCommand({ Resource: target, Tags: { [EXAMPLE_TAG_NAME]: at } }), {
              abortSignal
            });
          } catch (error) {
            if (isRefusal(error)) throw error;
            // No clear answer (a timeout, a dropped connection): the tag may be there. Look before recording anything.
            const { Tags } = await lambda.send(new ListTagsCommand({ Resource: target }));
            if (Tags?.[EXAMPLE_TAG_NAME] !== at) throw error;
          }
        });
        // Removing a tag that is never set changes nothing, whether or not it is repeated.
        await change('untag', (abortSignal) =>
          lambda.send(new UntagResourceCommand({ Resource: target, TagKeys: [EXAMPLE_UNUSED_TAG_NAME] }), {
            abortSignal
          })
        );
        // Setting the default again changes nothing either.
        await change('loop-setting', (abortSignal) =>
          lambda.send(new PutFunctionRecursionConfigCommand({ FunctionName: target, RecursiveLoop: 'Terminate' }), {
            abortSignal
          })
        );

        if (refused.length) {
          await writer.update((current) =>
            withOperationFailed(current, {
              phase: 'idle',
              at,
              message: `AWS refused to change the function (${refusal}): ${refused.join(', ')}.`
            })
          );
          return { outcome: 'failed', error: refusal, refused };
        }
        // Counted from what was recorded before the change, so recording it twice gives the same number.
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
      // A deploy or another run took over. What this run recorded stays in the state for them to finish or undo.
      if (isBackOffError(error)) return { outcome: 'superseded', reason: kindOf(error) };
      throw error;
    }
  });

  if (settings.lingerSeconds) await context.wait('linger', { seconds: settings.lingerSeconds });
  return result;
};

export default withDurableExecution(exampleWorkflow);
