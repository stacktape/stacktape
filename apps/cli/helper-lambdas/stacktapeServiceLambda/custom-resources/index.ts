import type {
  ServiceLambdaResolver,
  ServiceLambdaResolverInvocation
} from '@helper-lambdas/stacktapeServiceLambda/custom-resource-types';
import type {
  ResolvedServiceCustomResourceProperties,
  StpServiceCustomResourceProperties
} from '@helper-lambdas/stacktapeServiceLambda/custom-resource-types';
import type { CloudFormationCustomResourceHandler, CloudFormationCustomResourceUpdateEvent, Context } from 'aws-lambda';
import { respondToCloudformation } from 'src/aws/cloudformation';
import { getAwsSdkManager } from '../utils';

type ResolverName = keyof StpServiceCustomResourceProperties;

/** Every custom-resource kind with its resolver, which is loaded only for its own kind. */
const resolverLoaders: {
  [Name in ResolverName]: () => Promise<ServiceLambdaResolver<StpServiceCustomResourceProperties[Name]>>;
} = {
  s3Events: async () => (await import('./resolvers/s3-event')).s3Events,
  generatedSecret: async () => (await import('./resolvers/generated-secret')).generatedSecret,
  // @ deprecated - use edgeLambda instead
  edgeFunctions: async () => (await import('./resolvers/edge-functions')).edgeFunctions,
  acceptVpcPeeringConnections: async () =>
    (await import('./resolvers/vpc-peering-connections')).acceptVpcPeeringConnections,
  setDatabaseDeletionProtection: async () =>
    (await import('./resolvers/database-deletion-protection')).setDatabaseDeletionProtection,
  sensitiveData: async () => (await import('./resolvers/sensitive-data')).sensitiveData,
  scriptFunction: async () => (await import('./resolvers/script-function')).scriptFunction,
  publishLambdaVersion: async () => (await import('./resolvers/publish-lambda-version')).publishLambdaVersion,
  webAppFirewall: async () => (await import('./resolvers/web-app-firewall')).webAppFirewall,
  openSearch: async () => (await import('./resolvers/open-search')).openSearch,
  forceDeleteAsg: async () => (await import('./resolvers/force-delete-asg')).forceDeleteAsg,
  deregisterTargets: async () => (await import('./resolvers/deregister-targets')).deregisterTargets,
  disableEcsManagedTerminationProtection: async () =>
    (await import('./resolvers/disable-ecs-managed-termination-protection')).disableEcsManagedTerminationProtection,
  defaultDomainCert: async () => (await import('./resolvers/default-domain-cert')).defaultDomainCert,
  defaultDomain: async () => (await import('./resolvers/default-domain')).defaultDomain,
  edgeLambda: async () => (await import('./resolvers/edge-lambda')).edgeLambda,
  edgeLambdaBucket: async () => (await import('./resolvers/edge-lambda-bucket')).edgeLambdaBucket,
  assetReplacer: async () => (await import('./resolvers/asset-replacer')).assetReplacer,
  userPoolDetails: async () => (await import('./resolvers/user-pool-details')).userPoolDetails,
  ssmParameterRetrieve: async () => (await import('./resolvers/ssm-parameter-retrieve')).ssmParameterRetrieve,
  kafkaBootstrapBrokers: async () => (await import('./resolvers/kafka-bootstrap-brokers')).kafkaBootstrapBrokers,
  natRoutes: async () => (await import('./resolvers/nat-routes')).natRoutes,
  instanceProfile: async () => (await import('./resolvers/instance-profile')).instanceProfile,
  sqsQueue: async () => (await import('./resolvers/sqs-queue')).sqsQueue,
  sqsQueuePolicy: async () => (await import('./resolvers/sqs-queue-policy')).sqsQueuePolicy,
  eventsRule: async () => (await import('./resolvers/events-rule')).eventsRule,
  uptimeMonitoring: async () => (await import('./resolvers/uptime-monitoring')).uptimeMonitoring,
  transactionSearch: async () => (await import('./resolvers/transaction-search')).transactionSearch,
  releaseCommand: async () => (await import('./resolvers/release-command')).releaseCommand
};

/** Runs the resolver of one custom-resource kind with that kind's properties. */
const runResolver = async <Name extends ResolverName>(
  resolverName: Name,
  currentResourceProperties: ResolvedServiceCustomResourceProperties | undefined,
  previousResourceProperties: ResolvedServiceCustomResourceProperties | undefined,
  operation: 'Create' | 'Update' | 'Delete',
  physicalResourceId: string | undefined,
  lambdaContext: Context,
  invocation: ServiceLambdaResolverInvocation
) => {
  // CloudFormation sends `ResourceProperties` on every operation, so the selected resolver's current payload is
  // always expected to be there. A nullish check rather than a truthy one: an empty array or object is a valid
  // payload, only an absent one is a broken resource.
  const currentResolverProperties = currentResourceProperties?.[resolverName];
  if (currentResolverProperties === null || currentResolverProperties === undefined) {
    throw new Error(`Missing current properties for Stacktape custom-resource resolver "${resolverName}".`);
  }
  const resolver: ServiceLambdaResolver<StpServiceCustomResourceProperties[Name]> =
    await resolverLoaders[resolverName]();
  return resolver(
    currentResolverProperties,
    previousResourceProperties?.[resolverName],
    operation,
    physicalResourceId,
    lambdaContext,
    invocation
  );
};

const handler: CloudFormationCustomResourceHandler = async (event, context) => {
  let error: any;
  let data: { [dataKey: string]: string | undefined } = {};
  let physicalResourceId: string | undefined;
  let chainInvocation: boolean | undefined = false;
  let chainState: Record<string, unknown> | undefined;
  let noEcho: boolean | undefined;
  const { attempt = 1, chainState: previousChainState } = event as CloudFormationCustomResourceUpdateEvent & {
    attempt?: number;
    chainState?: Record<string, unknown>;
  };
  try {
    const currentResourceProperties = event.ResourceProperties as ResolvedServiceCustomResourceProperties;
    const previousResourceProperties = (event as CloudFormationCustomResourceUpdateEvent)
      .OldResourceProperties as ResolvedServiceCustomResourceProperties;

    const detectedResolvers = new Set<string>();

    Object.keys(resolverLoaders).forEach((propertyName) => {
      if (currentResourceProperties?.[propertyName] || previousResourceProperties?.[propertyName]) {
        detectedResolvers.add(propertyName);
      }
    });

    if (detectedResolvers.size !== 1) {
      throw new Error(
        `Each stacktape custom resource can target only one resolver. This custom resource targets resolvers: ${Array.from(
          detectedResolvers
        )
          .map((resolverName) => `"${resolverName}"`)
          .join(', ')}`
      );
    }

    const resolverName = Array.from(detectedResolvers)[0] as keyof StpServiceCustomResourceProperties;

    // The check below narrows `event`; this keeps the operation CloudFormation sent for the error message.
    const requestType: string = event.RequestType;
    if (!(event.RequestType === 'Create' || event.RequestType === 'Update' || event.RequestType === 'Delete')) {
      throw new Error(`Unsupported custom resource operation: '${requestType}'.`);
    }

    ({ data, physicalResourceId, chainInvocation, chainState, noEcho } = await runResolver(
      resolverName,
      currentResourceProperties,
      previousResourceProperties,
      event.RequestType,
      (event as CloudFormationCustomResourceUpdateEvent).PhysicalResourceId,
      context,
      { requestId: event.RequestId, chainState: previousChainState }
    ));

    if (chainInvocation) {
      console.info('Resolver returned chainInvocation. Attempting to run chained lambda...');
      if (attempt >= 4) {
        console.error('Cannot chain invocation as maximum number of attempts have been reached (4).');
        throw new Error('Creation of custom resource timed out. No more chaining possible.');
      }
      const awsSdkManager = await getAwsSdkManager();
      const payload: CloudFormationCustomResourceUpdateEvent & {
        attempt: number;
        chainState?: Record<string, unknown>;
      } = {
        ...(event as CloudFormationCustomResourceUpdateEvent),
        PhysicalResourceId: physicalResourceId || (event as CloudFormationCustomResourceUpdateEvent).PhysicalResourceId,
        attempt: attempt + 1,
        chainState
      };
      await awsSdkManager.lambda.invoke({
        lambdaResourceName: context.functionName,
        payload,
        asynchronous: true
      });
      console.info('Chained lambda started successfully');
      // return without responding to cloudformation
      return;
    }
  } catch (err) {
    console.error(err);
    error = err;
    // A resolver that created something before it failed names it, so CloudFormation's rollback deletes it.
    physicalResourceId = (err as { physicalResourceId?: string })?.physicalResourceId ?? physicalResourceId;
  }

  await respondToCloudformation({
    event,
    logGroupName: context.logGroupName,
    data,
    noEcho,
    physicalResourceId,
    error
  });
  // url: event.ResponseURL,
  // responseBody: {
  //   LogicalResourceId: event.LogicalResourceId,
  //   PhysicalResourceId: physicalResourceId || 'stpservicecustomresource',
  //   RequestId: event.RequestId,
  //   StackId: event.StackId,
  //   Status: error ? 'FAILED' : 'SUCCESS',
  //   // maximum size for reason is 4k therefore we truncate error response
  //   Reason: error
  //     ? `\n${`${error}`.slice(0, 800)}\n\nSee custom resource logs at:\n${consoleLinks.logGroup(
  //         process.env.AWS_REGION,
  //         context.logGroupName
  //       )}`
  //     : 'Custom resource success',
  //   Data: data || {}
  // }
};

// const respondToCloudformation = async ({
//   url,
//   responseBody
// }: {
//   url: string;
//   responseBody: CloudFormationCustomResourceResponse;
// }) => {
//   const stringifiedBody = JSON.stringify(responseBody);
//   return fetch(url, {
//     headers: { 'content-length': `${stringifiedBody.length}` },
//     method: 'PUT',
//     body: stringifiedBody
//   });
// };

export default handler;
