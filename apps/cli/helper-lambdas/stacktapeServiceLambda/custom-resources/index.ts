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
import { assetReplacer } from './resolvers/asset-replacer';
import { setDatabaseDeletionProtection } from './resolvers/database-deletion-protection';
import { defaultDomain } from './resolvers/default-domain';
import { defaultDomainCert } from './resolvers/default-domain-cert';
import { deregisterTargets } from './resolvers/deregister-targets';
import { disableEcsManagedTerminationProtection } from './resolvers/disable-ecs-managed-termination-protection';
import { edgeFunctions } from './resolvers/edge-functions';
import { edgeLambda } from './resolvers/edge-lambda';
import { edgeLambdaBucket } from './resolvers/edge-lambda-bucket';
import { eventsRule } from './resolvers/events-rule';
import { forceDeleteAsg } from './resolvers/force-delete-asg';
import { generatedSecret } from './resolvers/generated-secret';
import { instanceProfile } from './resolvers/instance-profile';
import { openSearch } from './resolvers/open-search';
import { publishLambdaVersion } from './resolvers/publish-lambda-version';
import { releaseCommand } from './resolvers/release-command';
import { s3Events } from './resolvers/s3-event';
import { scriptFunction } from './resolvers/script-function';
import { sensitiveData } from './resolvers/sensitive-data';
import { sqsQueue } from './resolvers/sqs-queue';
import { sqsQueuePolicy } from './resolvers/sqs-queue-policy';
import { ssmParameterRetrieve } from './resolvers/ssm-parameter-retrieve';
import { kafkaBootstrapBrokers } from './resolvers/kafka-bootstrap-brokers';
import { natRoutes } from './resolvers/nat-routes';
import { transactionSearch } from './resolvers/transaction-search';
import { uptimeMonitoring } from './resolvers/uptime-monitoring';
import { userPoolDetails } from './resolvers/user-pool-details';
import { acceptVpcPeeringConnections } from './resolvers/vpc-peering-connections';
import { webAppFirewall } from './resolvers/web-app-firewall';

type ResolverName = keyof StpServiceCustomResourceProperties;

/** Every custom-resource kind with its resolver. */
const resolversMap: { [Name in ResolverName]: ServiceLambdaResolver<StpServiceCustomResourceProperties[Name]> } = {
  s3Events,
  generatedSecret,
  // @ deprecated - use edgeLambda instead
  edgeFunctions,
  acceptVpcPeeringConnections,
  setDatabaseDeletionProtection,
  sensitiveData,
  scriptFunction,
  publishLambdaVersion,
  webAppFirewall,
  openSearch,
  forceDeleteAsg,
  deregisterTargets,
  disableEcsManagedTerminationProtection,
  defaultDomainCert,
  defaultDomain,
  edgeLambda,
  edgeLambdaBucket,
  assetReplacer,
  userPoolDetails,
  ssmParameterRetrieve,
  kafkaBootstrapBrokers,
  natRoutes,
  instanceProfile,
  sqsQueue,
  sqsQueuePolicy,
  eventsRule,
  uptimeMonitoring,
  transactionSearch,
  releaseCommand
};

/** Runs the resolver of one custom-resource kind with that kind's properties. */
const runResolver = <Name extends ResolverName>(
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
  const resolver: ServiceLambdaResolver<StpServiceCustomResourceProperties[Name]> = resolversMap[resolverName];
  const currentResolverProperties = currentResourceProperties?.[resolverName];
  if (currentResolverProperties === null || currentResolverProperties === undefined) {
    throw new Error(`Missing current properties for Stacktape custom-resource resolver "${resolverName}".`);
  }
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

    Object.keys(resolversMap).forEach((propertyName) => {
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
