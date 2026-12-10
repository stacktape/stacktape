// Compile-time checks, run by `typecheck`. Nothing here executes.
import type { DurableContext } from '@aws/durable-execution-sdk-js';
import { withDurableExecution } from '@aws/durable-execution-sdk-js';
import type { WorkflowPayload } from './index.js';
import { start } from './index.js';

const onboarding = async (event: { userId: string; plan?: 'free' | 'pro' }, context: DurableContext) => {
  await context.step('load-user', async () => event.userId);
  return { welcomed: true };
};
export const handler = withDurableExecution(onboarding);

export const typeChecks = async () => {
  // The payload type comes from the workflow function.
  await start<typeof onboarding>('onboarding', { userId: 'u_1' });
  await start<typeof onboarding>('onboarding', { userId: 'u_1', plan: 'pro' }, { id: 'onboarding-u_1' });
  // @ts-expect-error the payload misses userId
  await start<typeof onboarding>('onboarding', { plan: 'pro' });
  // @ts-expect-error userId has the wrong type
  await start<typeof onboarding>('onboarding', { userId: 1 });

  // The payload type itself works too.
  await start<{ orderId: string }>('fulfilment', { orderId: 'o_1' });
  // @ts-expect-error wrong field
  await start<{ orderId: string }>('fulfilment', { order: 'o_1' });

  // The handler wrapped by withDurableExecution has lost the payload type; the error names what to pass instead.
  // @ts-expect-error the wrapped handler is refused
  await start<typeof handler>('onboarding', { userId: 'u_1' });

  // Without a type argument any payload is accepted.
  await start('onboarding', { anything: true });
};

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
export const payloadOfFunction: Equal<
  WorkflowPayload<typeof onboarding>,
  { userId: string; plan?: 'free' | 'pro' }
> = true;
export const payloadOfType: Equal<WorkflowPayload<{ a: number }>, { a: number }> = true;
