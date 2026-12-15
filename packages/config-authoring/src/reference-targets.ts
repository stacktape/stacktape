import type { StacktapeResourceType } from '@stacktape/config/resource-types';

/**
 * Property names whose string values name a resource or a script of the same config, so the object is accepted as well.
 * The tuple lists the accepted resource types, `'*'` is any resource and `'script'` is an entry of `scripts`.
 *
 * `pnpm generate:check` fails when the authored model has a property that looks like such a name and is neither listed
 * here nor explained in `apps/cli/scripts/code-generation/config-options.ts`.
 */
export const REFERENCE_TARGETS = {
  afterTrafficShiftFunction: ['function'],
  assumeRoleOfResource: '*',
  bastionResource: ['bastion'],
  beforeAllowTrafficFunction: ['function'],
  bucketName: ['bucket'],
  definitionName: ['custom-resource-definition'],
  efsFilesystemName: ['efs-filesystem'],
  eventBusName: ['event-bus'],
  function: ['function'],
  functionName: ['function'],
  httpApiGatewayName: ['http-api-gateway'],
  appsyncApiName: ['appsync-api'],
  websocketApiGatewayName: ['websocket-api-gateway'],
  kinesisStreamName: ['kinesis-stream'],
  kafkaClusterName: ['kafka-cluster'],
  keepAwake: '*',
  loadBalancerName: ['application-load-balancer', 'network-load-balancer'],
  onOriginRequest: ['edge-lambda-function'],
  onOriginResponse: ['edge-lambda-function'],
  onRequest: ['edge-lambda-function'],
  onResponse: ['edge-lambda-function'],
  onlyIncludeTargets: ['web-service', 'private-service', 'multi-container-workload'],
  scriptName: 'script',
  snsTopicName: ['sns-topic'],
  sqsQueueName: ['sqs-queue'],
  targetSqsQueueName: ['sqs-queue'],
  useBrowser: ['agentcore-browser'],
  useCodeInterpreter: ['agentcore-code-interpreter'],
  useFirewall: ['web-app-firewall'],
  useGateway: ['agentcore-gateway'],
  useMemory: ['agentcore-memory'],
  userAuthPoolName: ['user-auth-pool'],
  userPool: ['user-auth-pool'],
  userPoolName: ['user-auth-pool']
} as const satisfies Record<string, readonly StacktapeResourceType[] | '*' | 'script'>;
