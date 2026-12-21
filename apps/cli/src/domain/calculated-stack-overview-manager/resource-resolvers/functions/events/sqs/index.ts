import type { ResolvedIamRoleStatement } from '@domain-services/config-manager/resolved-types/shared';
import { requirePresent } from '../../../_utils/require-present';
import { configManager } from '@domain-services/config-manager';
import type { Intrinsic } from '@stacktape/cloudformation/intrinsics';
import { cfnResource } from '@stacktape/cloudformation/resource';
import { getAtt, ref } from '@stacktape/cloudformation/intrinsics';
import type {
  StpHelperLambdaFunction,
  StpLambdaFunction
} from '@domain-services/config-manager/resolved-types/functions';
import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { resolveReferenceToSqsQueue } from '@domain-services/config-manager/utils/sqs-queues';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import type { SqsIntegration, SqsIntegrationProps } from '@stacktape/config/events';
import { CliError } from '@utils/errors';

export const resolveSqsEvents = ({
  lambdaFunction
}: {
  lambdaFunction: StpLambdaFunction | StpHelperLambdaFunction;
}): ResolvedIamRoleStatement[] => {
  const { name, cfLogicalName, aliasLogicalName, events, configParentResourceType, nameChain } = lambdaFunction;

  const eventInducedSqsStatement: ResolvedIamRoleStatement & { Resource: (string | Intrinsic)[] } = {
    Effect: 'Allow',
    Action: [
      'sqs:ReceiveMessage',
      'sqs:ChangeMessageVisibility',
      'sqs:GetQueueUrl',
      'sqs:DeleteMessage',
      'sqs:GetQueueAttributes'
    ],
    Resource: []
  };

  const lambdaEndpointArn = aliasLogicalName ? ref(aliasLogicalName) : getAtt(cfLogicalName, 'Arn');
  (events || []).forEach((event: SqsIntegration, index) => {
    if (event.type === 'sqs') {
      if ([event.properties.sqsQueueArn, event.properties.sqsQueueName].filter((element) => element).length !== 1) {
        throw new CliError({
          category: 'CONFIG_VALIDATION',
          code: 'CONFIG_SQS_QUEUE_REFERENCE_INVALID',
          message: `Error in ${configParentResourceType} \`${name}\`. When referencing an SQS queue, specify exactly one of \`sqsQueueName\` or \`sqsQueueArn\`.`
        });
      }
      if (event.properties.sqsQueueName) {
        resolveReferenceToSqsQueue({
          activeConfig: configManager,
          stpResourceReference: event.properties.sqsQueueName,
          referencedFrom: name,
          referencedFromType: configParentResourceType
        });
      }
      const queueArn =
        event.properties.sqsQueueArn ||
        getAtt(cfLogicalNames.sqsQueue(requirePresent(event.properties.sqsQueueName, `SQS queue of ${name}`)), 'Arn');

      calculatedStackOverviewManager.addCfChildResource({
        cfLogicalName: cfLogicalNames.eventSourceMapping(name, index),
        nameChain,
        resource: getEventSourceMapping({ eventDetails: event.properties, lambdaEndpointArn, queueArn })
      });
      eventInducedSqsStatement.Resource.push(queueArn);
    }
  });

  return eventInducedSqsStatement.Resource.length ? [eventInducedSqsStatement] : [];
};

const getEventSourceMapping = ({
  lambdaEndpointArn,
  eventDetails,
  queueArn
}: {
  eventDetails: SqsIntegrationProps;
  lambdaEndpointArn: string | Intrinsic;
  queueArn: string | Intrinsic;
}) => {
  const resource = cfnResource('AWS::Lambda::EventSourceMapping', {
    BatchSize: eventDetails.batchSize,
    MaximumBatchingWindowInSeconds: eventDetails.maxBatchWindowSeconds,
    EventSourceArn: queueArn,
    Enabled: true,
    FunctionName: lambdaEndpointArn,
    FunctionResponseTypes: eventDetails.reportBatchItemFailures ? ['ReportBatchItemFailures'] : undefined,
    ScalingConfig:
      eventDetails.maximumConcurrency === undefined
        ? undefined
        : { MaximumConcurrency: eventDetails.maximumConcurrency }
  });
  return resource;
};
