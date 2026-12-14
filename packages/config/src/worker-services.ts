import type { ResourceOverrides, SimpleServiceContainer } from './shared';
/**
 * #### Always-on container with no public URL. For background workers, queue processors, and internal tasks.
 *
 * ---
 *
 * Runs 24/7 inside your VPC. Not reachable from the internet. Can connect to databases, queues, and other resources.
 */
export interface WorkerService {
  /**
   * #### The type identifier for a worker service.
   */
  type: 'worker-service';
  properties: WorkerServiceProps;
  overrides?: ResourceOverrides;
}


export interface WorkerServiceProps extends SimpleServiceContainer {}
