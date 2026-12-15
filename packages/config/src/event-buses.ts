import type { ResourceOverrides } from './shared';
/**
 * #### Central event bus for decoupling services. Publish events and trigger functions, queues, or batch jobs.
 *
 * ---
 *
 * Use to build event-driven architectures where producers and consumers are independent.
 * Functions, batch jobs, and other resources can subscribe to specific event patterns.
 *
 * ---
 *
 * **Example (YAML):**
 *
 * ```yaml
 * resources:
 *   # stp-focus
 *   orderEvents:
 *     type: event-bus
 *   # stp-end-focus
 *   orderProcessor:
 *     type: function
 *     properties:
 *       packaging:
 *         type: js-bundle
 *         properties:
 *           entryfilePath: src/process-order.ts
 *       events:
 *         - type: event-bus
 *           properties:
 *             eventBusName: orderEvents
 *             eventPattern:
 *               source:
 *                 - my.orders
 * ```
 *
 * **Example (TypeScript):**
 *
 * ```ts
 * import { EventBus, LambdaFunction, defineConfig } from 'stacktape';
 *
 * export default defineConfig(() => {
 *   // stp-focus
 *   const orderEvents = new EventBus({});
 *   // stp-end-focus
 *
 *   const orderProcessor = new LambdaFunction({
 *     packaging: {
 *       type: 'js-bundle',
 *       properties: { entryfilePath: 'src/process-order.ts' }
 *     },
 *     events: [
 *       {
 *         type: 'event-bus',
 *         properties: {
 *           eventBusName: 'orderEvents',
 *           eventPattern: { source: ['my.orders'] }
 *         }
 *       }
 *     ]
 *   });
 *
 *   return { resources: { orderEvents, orderProcessor } };
 * });
 * ```
 */
export interface EventBus {
  type: 'event-bus';
  properties?: EventBusProps;
  overrides?: ResourceOverrides;
}


export interface EventBusProps {
  /**
   * #### Partner event source name. Only needed for receiving events from third-party SaaS integrations.
   */
  eventSourceName?: string;
  /**
   * #### Archive events to store and replay them later. Useful for debugging, testing, or error recovery.
   */
  archivation?: EventBusArchivation;
}


export interface EventBusArchivation {
  /**
   * #### Enable event archiving. Disabling deletes the archive.
   *
   * @default false
   */
  enabled: boolean;
  /**
   * #### Days to keep archived events. Omit to keep indefinitely.
   */
  retentionDays?: number;
}
