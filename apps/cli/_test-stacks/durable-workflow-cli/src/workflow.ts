import { type DurableContext, withDurableExecution } from '@aws/durable-execution-sdk-js';

export type JobsInput = { case: 'quick' | 'approval' | 'wait' | 'fail'; note?: string };

/** One run per case: a quick step, a wait for approval, a long wait to stop, and a step that always fails. */
export const jobs = async (event: JobsInput, context: DurableContext) => {
  if (event.case === 'approval') {
    const answer = await context.waitForCallback(
      'approval',
      async (callbackId, step) => {
        step.logger.info('waiting for approval', { callbackId });
      },
      { timeout: { minutes: 30 } }
    );
    return context.step('after-approval', async () => ({ answer }));
  }
  if (event.case === 'wait') {
    await context.wait('long-wait', { minutes: 30 });
    return { waited: true };
  }
  if (event.case === 'fail') {
    await context.step(
      'always-fails',
      async () => {
        throw new Error(`canary failure ${event.note ?? ''}`.trim());
      },
      { retryStrategy: () => ({ shouldRetry: false }) }
    );
  }
  return context.step('quick', async () => ({ ok: true, note: event.note ?? null }));
};

export const handler = withDurableExecution(jobs);
