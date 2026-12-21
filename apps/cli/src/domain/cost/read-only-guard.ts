import type { Pluggable } from '@aws-sdk/types';
import { COST_SCAN_OPERATIONS as SCAN_READS } from '@stacktape/cost/stage-reads';

/**
 * The only AWS operations `stacktape cost` sends, by client: the scan's reads (`@stacktape/cost/stage-reads`, shared with
 * the Console), the caller identity, and the RDS proxy reads of the check whether a database can be resized with a short
 * pause (`./resize-pause`). A read that is not listed (EC2's `GetConsoleScreenshot` wakes an instance) is refused as
 * firmly as a write: a new read in the scan must be added there on purpose.
 */
export const COST_SCAN_OPERATIONS: Readonly<Record<string, readonly string[]>> = Object.values(SCAN_READS).reduce<
  Record<string, string[]>
>(
  (byClient, { client, command }) => {
    (byClient[client] ??= []).push(command);
    return byClient;
  },
  {
    STSClient: ['GetCallerIdentity'],
    RDSClient: ['DescribeDBProxies', 'DescribeDBProxyTargets']
  }
);

/**
 * Refuses every AWS operation outside `COST_SCAN_OPERATIONS`, whatever code path sends it through the client.
 * `stacktape cost` adds it to each client it creates, so anything else fails locally instead of reaching AWS.
 */
export const readOnlyGuard: Pluggable<object, object> = {
  applyToStack: (stack) => {
    stack.add(
      (next, context) => async (args) => {
        const client = String(context.clientName ?? '');
        const operation = String(context.commandName ?? '').replace(/Command$/, '');
        if (!COST_SCAN_OPERATIONS[client]?.includes(operation)) {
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
