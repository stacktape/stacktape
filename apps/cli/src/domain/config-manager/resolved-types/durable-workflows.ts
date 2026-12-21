import type { DurableWorkflow } from '@stacktape/config/durable-workflows';

/**
 * A durable workflow as the CLI works with it: the authored properties, with defaults, plus what its Lambda function
 * needs. Every workflow has the `stp-live` alias, so `aliasLogicalName` is always set.
 */
export type StpDurableWorkflow = DurableWorkflow['properties'] & {
  name: string;
  type: DurableWorkflow['type'];
  configParentResourceType: DurableWorkflow['type'];
  nameChain: string[];
  handler: string;
  cfLogicalName: string;
  artifactName: string;
  resourceName: string;
  aliasLogicalName: string;
  memory: number;
  timeout: number;
  runTimeout: number;
  historyRetentionDays: number;
};
