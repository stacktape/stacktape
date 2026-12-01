import type { Pluggable } from '@aws-sdk/types';

/** Operations a read-only scan may send. Anything else is refused before it leaves the machine. */
const READ_OPERATION = /^(Describe|List|Get)[A-Z]/;

/**
 * Refuses every AWS operation that is not a read, whatever code path sends it through the client. `stacktape cost`
 * adds it to each client it creates, so a create, change or delete fails locally instead of reaching AWS.
 */
export const readOnlyGuard: Pluggable<object, object> = {
  applyToStack: (stack) => {
    stack.add(
      (next, context) => async (args) => {
        const operation = String(context.commandName ?? '').replace(/Command$/, '');
        if (!READ_OPERATION.test(operation)) {
          throw Object.assign(new Error(`stacktape cost only reads; it refused to send ${operation}.`), {
            name: 'CostScanWriteRefused'
          });
        }
        return next(args);
      },
      { step: 'initialize', name: 'stacktapeCostReadOnly', priority: 'high' }
    );
  }
};
