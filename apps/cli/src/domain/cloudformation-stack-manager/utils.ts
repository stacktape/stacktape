import type { OperationEvent, ResourceStatus, StackEvent, StackStatus } from '@aws-sdk/client-cloudformation';
import type { EcsServiceDeploymentStatusPoller } from 'src/aws/ecs-deployment-monitoring';
import type { LambdaProvisionedConcurrencyPoller } from 'src/aws/lambda-provisioned-concurrency-monitoring';
import { globalStateManager } from '@application-services/global-state-manager';
import { tuiManager } from '@application-services/tui-manager';
import { calculatedStackOverviewManager } from '@domain-services/calculated-stack-overview-manager';
import { deployedStackOverviewManager } from '@domain-services/deployed-stack-overview-manager';
import { consoleLinks } from '@stacktape/naming/console-links';
import { cfLogicalNames } from '@stacktape/naming/cloudformation-logical-names';
import { getCloudformationChildResources } from '@utils/stack-info-map';
import { explainDeployLimitsDenial } from 'src/aws/permissions-boundary';

/**
 * A failed resource's stack event, with the resource and the reason it failed. The stack's own event carries a stack
 * status in `ResourceStatus`: CloudFormation reports the stack as one of its resources.
 */
export type FailedStackEvent = Omit<StackEvent, 'ResourceStatus'> & {
  LogicalResourceId: string;
  ResourceStatusReason: string;
  ResourceStatus?: ResourceStatus | StackStatus;
};

export const cfFailedEventHandlers: {
  eventMatchFunction: (event: FailedStackEvent) => boolean;
  handlerFunction: (
    event: FailedStackEvent,
    additionalProps?: {
      ecsDeploymentStatusPollers?: { [serviceCfLogicalName: string]: EcsServiceDeploymentStatusPoller };
      lambdaProvisionedConcurrencyPollers?: { [aliasCfLogicalName: string]: LambdaProvisionedConcurrencyPoller };
    }
  ) => Promise<{ errorMessage: string; hints?: string[] }>;
}[] = [
  // An action the connection's deploy limits refuse, such as creating an `AWS::IAM::User`.
  {
    eventMatchFunction: (event) => !!explainDeployLimitsDenial(event.ResourceStatusReason),
    handlerFunction: async (event) => ({
      errorMessage: `Resource ${tuiManager.colorize('red', event.LogicalResourceId)} of type ${event.ResourceType} failed: ${event.ResourceStatusReason}`,
      hints: [explainDeployLimitsDenial(event.ResourceStatusReason)!]
    })
  },
  {
    eventMatchFunction: (event) => {
      return event.ResourceStatusReason.includes(
        'Replacement type updates not supported on stack with disable-rollback.'
      );
    },
    handlerFunction: async (event) => {
      return {
        errorMessage: `Resource ${tuiManager.colorize('red', event.LogicalResourceId)} of type ${
          event.ResourceType
        } needs to be replaced. When automatic rollback is disabled, resource replacements during update are not allowed.`
      };
    }
  },
  // deletion of namespace
  {
    eventMatchFunction: (event) => {
      return (
        event.ResourceStatusReason.includes('Namespace has associated services') &&
        event.ResourceStatusReason.includes('delete the services before deleting the namespace') &&
        event.LogicalResourceId === cfLogicalNames.serviceDiscoveryPrivateNamespace()
      );
    },
    handlerFunction: async (event) => {
      return {
        errorMessage: `Failed to delete namespace ${tuiManager.colorize(
          'red',
          event.LogicalResourceId
        )}. This is a helper resource which helps private services to communicate within the stack. In some cases, AWS fails to detect(due to eventual consistency) that the namespace is not in use anymore and refuses to delete it.`,
        hints: [
          `Try running the command ${tuiManager.prettyCommand(globalStateManager.runningCommand)} again in a few minutes`
        ]
      };
    }
  },
  // deletion of database option group
  {
    eventMatchFunction: (event) => {
      return (
        event.ResourceStatusReason.includes('The option group') &&
        event.ResourceStatusReason.includes('cannot be deleted')
      );
    },
    handlerFunction: async (event) => {
      return {
        errorMessage: `Deletion of relational-database option group resource ${tuiManager.colorize(
          'red',
          event.LogicalResourceId
        )} failed. This can happen if there are manual snapshots of your database (associated with this option group) or AWS did not manage to delete automated snapshots during "${
          globalStateManager.runningCommand
        }" operation.`,
        hints: [
          `If you made manual snapshots of the database, delete them first and then re-run ${tuiManager.prettyCommand(
            globalStateManager.runningCommand
          )} command.`,
          `If you did not make manual snapshots of the database, simply re-run ${tuiManager.prettyCommand(
            globalStateManager.runningCommand
          )} command`
        ]
      };
    }
  },
  // VPC has dependencies and cannot be deleted
  {
    eventMatchFunction: (event) => {
      return event.ResourceStatusReason.includes('has dependencies and cannot be deleted');
    },
    handlerFunction: async (event) => {
      // Extract VPC ID from error message if present
      const vpcIdMatch = event.ResourceStatusReason.match(/vpc-[a-z0-9]+/i);
      const vpcId = vpcIdMatch ? vpcIdMatch[0] : null;
      const vpcConsoleUrl = vpcId
        ? `https://${globalStateManager.region}.console.aws.amazon.com/vpcconsole/home?region=${globalStateManager.region}#VpcDetails:VpcId=${vpcId}`
        : null;
      return {
        errorMessage: `Deletion of VPC resource ${tuiManager.colorize(
          'red',
          event.LogicalResourceId
        )} failed. There are still resources attached to this VPC. This can happen when another stack uses this VPC (e.g., via connectTo or vpc.useExisting), or when AWS is still cleaning up resources like ENIs.`,
        hints: [
          'Check if another stack is using this VPC. If so, delete or update that stack first.',
          `Wait a few minutes and re-run ${tuiManager.prettyCommand(globalStateManager.runningCommand)} command.`,
          vpcConsoleUrl
            ? `Check attached resources in AWS console: ${vpcConsoleUrl}`
            : 'Check the AWS VPC console for remaining attached resources.'
        ]
      };
    }
  },
  // update of stack cancelled by user
  {
    eventMatchFunction: (event) => {
      return (
        event.ResourceStatusReason.includes('User Initiated') &&
        event.LogicalResourceId === globalStateManager.targetStack.stackName
      );
    },
    handlerFunction: async (_event) => {
      return {
        errorMessage: 'Update of the stack was cancelled by the user.'
      };
    }
  },
  // lambda blue/green deployment failure
  {
    eventMatchFunction: (event) => {
      return (
        event.ResourceStatusReason.includes('Rollback successful') &&
        deployedStackOverviewManager.deployedFunctions.some(
          ({ nameChain }) =>
            event.LogicalResourceId in
            getCloudformationChildResources({
              resource: deployedStackOverviewManager.getStpResource({ nameChain })
            })
        )
      );
    },
    handlerFunction: async (event) => {
      const deployedFunction = deployedStackOverviewManager.deployedFunctions.find(
        ({ nameChain }) =>
          event.LogicalResourceId in
          getCloudformationChildResources({
            resource: deployedStackOverviewManager.getStpResource({ nameChain })
          })
      );
      if (!deployedFunction) throw new Error(`No deployed function has the resource ${event.LogicalResourceId}.`);
      const { nameChain: functionNameChain } = deployedFunction;
      return {
        errorMessage: `Blue/green deployment of function ${tuiManager.colorize(
          'red',
          functionNameChain.join('.')
        )} failed.`
      };
    }
  },
  {
    eventMatchFunction: (event) => {
      return (
        (event.ResourceType === 'AWS::ECS::Service' && event.ResourceStatusReason.includes('Circuit Breaker')) ||
        (event.ResourceType === 'Stacktape::ECSBlueGreenV1::Service' &&
          event.ResourceStatusReason.includes('deployment timed out'))
      );
    },
    handlerFunction: async (event, additionalProps) => {
      const parentResourceName = calculatedStackOverviewManager.findStpParentNameOfCfResource({
        cfLogicalName: event.LogicalResourceId
      });
      const poller = additionalProps?.ecsDeploymentStatusPollers?.[event.LogicalResourceId];
      const failureDetails = poller?.getFailureMessage();

      // Build a clean error message
      const resourceLabel = parentResourceName || event.LogicalResourceId;
      const baseMessage = `Service ${tuiManager.colorize('red', resourceLabel)} failed to start`;

      return {
        errorMessage: failureDetails
          ? `${baseMessage}\n\n${failureDetails}`
          : `${baseMessage}: ${event.ResourceStatusReason}`
      };
    }
  },
  // Lambda provisioned concurrency failure
  {
    eventMatchFunction: (event) => {
      return (
        event.ResourceType === 'AWS::Lambda::Alias' && event.ResourceStatusReason.includes('Provisioned Concurrency')
      );
    },
    handlerFunction: async (event, additionalProps) => {
      const parentResourceName = calculatedStackOverviewManager.findStpParentNameOfCfResource({
        cfLogicalName: event.LogicalResourceId
      });
      const poller = additionalProps?.lambdaProvisionedConcurrencyPollers?.[event.LogicalResourceId];

      // Wait for logs to be fetched before getting the failure message
      if (poller) {
        await poller.handleFailure(event.ResourceStatusReason);
      }

      const failureDetails = poller?.getFailureMessage();

      const resourceLabel = parentResourceName || event.LogicalResourceId;
      const baseMessage = `Function ${tuiManager.colorize('red', resourceLabel)} provisioned concurrency failed`;

      return {
        errorMessage: failureDetails
          ? `${baseMessage}\n\n${failureDetails}`
          : `${baseMessage}: ${event.ResourceStatusReason}`
      };
    }
  },
  // quota error
  {
    eventMatchFunction: (event) => {
      return (
        event.ResourceStatusReason.includes('The maximum number') &&
        event.ResourceStatusReason.includes('has been reached')
      );
    },
    handlerFunction: async (event) => {
      const parentResourceName = calculatedStackOverviewManager.findStpParentNameOfCfResource({
        cfLogicalName: event.LogicalResourceId
      });
      const cleanedMessageStart = event.ResourceStatusReason.indexOf('The maximum number');
      const cleanedMessageEnd = event.ResourceStatusReason.indexOf('has been reached') + 'has been reached.'.length;
      const cleanedMessage = event.ResourceStatusReason.slice(cleanedMessageStart, cleanedMessageEnd);
      return {
        errorMessage: `Resource ${tuiManager.colorize('red', event.LogicalResourceId)}${
          parentResourceName ? ` (part of ${tuiManager.colorize('red', parentResourceName)})` : ''
        }: ${cleanedMessage}`
      };
    }
  },
  // default behaviour, must be last
  {
    eventMatchFunction: () => {
      return true;
    },
    handlerFunction: async (event) => {
      const parentResourceName = calculatedStackOverviewManager.findStpParentNameOfCfResource({
        cfLogicalName: event.LogicalResourceId
      });

      // Clean up AWS error messages by removing internal metadata
      let cleanedReason = event.ResourceStatusReason;
      // Remove (RequestToken: ..., HandlerErrorCode: ...) pattern first
      cleanedReason = cleanedReason.replace(/\s*\(RequestToken:[^,]+,\s*HandlerErrorCode:[^)]+\)/gi, '');
      // Remove standalone (RequestToken: ...) pattern
      cleanedReason = cleanedReason.replace(/\s*\(RequestToken:[^)]+\)/gi, '');
      // Remove standalone (HandlerErrorCode: ...) pattern
      cleanedReason = cleanedReason.replace(/\s*\(HandlerErrorCode:[^)]+\)/gi, '');
      // Remove "Resource handler returned message: " prefix and extract the quoted message
      const handlerMatch = cleanedReason.match(/^Resource handler returned message:\s*"([\s\S]+)"\.?\s*$/);
      if (handlerMatch) {
        cleanedReason = handlerMatch[1];
      }
      // Remove AWS SDK details like (Service: Lambda, Status Code: 404, Request ID: ..., SDK Attempt Count: 1)
      cleanedReason = cleanedReason.replace(
        /\s*\(Service:[^,]+,\s*Status Code:\s*\d+,\s*Request ID:[^,]+,\s*SDK Attempt Count:\s*\d+\)/gi,
        ''
      );
      // Remove separate (Service: ...) pattern
      cleanedReason = cleanedReason.replace(/\s*\(Service:[^)]+\)/gi, '');
      // Remove separate (SDK Attempt Count: ...) pattern
      cleanedReason = cleanedReason.replace(/\s*\(SDK Attempt Count:\s*\d+\)/gi, '');
      // Clean up any double spaces that might result
      cleanedReason = cleanedReason.replace(/\s{2,}/g, ' ').trim();

      return {
        errorMessage: `Resource ${tuiManager.colorize('red', event.LogicalResourceId)}${
          parentResourceName ? ` (part of ${tuiManager.colorize('red', parentResourceName)})` : ''
        }: ${cleanedReason}`
      };
    }
  }
];

/**
 * Whether CloudFormation stopped the operation in its pre-deployment validation. Its stack event says only "Validation
 * failed with N error(s). Call DescribeEvents…"; the findings are operation events (see `getValidationErrors`).
 */
export const isPreDeploymentValidationFailure = (event: Pick<StackEvent, 'DetailedStatus' | 'ResourceStatusReason'>) =>
  event.DetailedStatus === 'VALIDATION_FAILED' ||
  /^Validation failed with \d+ error/.test(event.ResourceStatusReason ?? '');

/**
 * One finding of CloudFormation's pre-deployment validation, named by the config resource it belongs to. Only failures
 * stop the operation; warnings are left out when there are failures.
 */
export const formatPreDeploymentValidationErrors = (validationErrors: OperationEvent[]) => {
  const failures = validationErrors.filter(({ ValidationFailureMode }) => ValidationFailureMode !== 'WARN');
  return (failures.length ? failures : validationErrors).map(
    ({ LogicalResourceId, ValidationPath, ValidationStatusReason, ValidationName }) => {
      const parentResourceName =
        LogicalResourceId &&
        calculatedStackOverviewManager.findStpParentNameOfCfResource({ cfLogicalName: LogicalResourceId });
      const resource = LogicalResourceId
        ? `Resource ${tuiManager.colorize('red', LogicalResourceId)}${
            parentResourceName ? ` (part of ${tuiManager.colorize('red', parentResourceName)})` : ''
          }`
        : 'Template';
      const reason = ValidationStatusReason ?? ValidationName ?? 'failed validation';
      return { errorMessage: `${resource}: ${reason}${ValidationPath ? ` (at ${ValidationPath})` : ''}` };
    }
  );
};

/**
 * What the stack is left as after a failed create or update, and what the user can do next. `rolledBack` says whether
 * CloudFormation rolls the operation back; `isFirstDeploy` whether no deploy of the stack has ever completed.
 */
export const getHintsAfterStackFailureOperation = ({
  cfStackAction,
  stackId,
  rolledBack,
  isFirstDeploy,
  stillRunning = false,
  failedDelete
}: {
  cfStackAction: 'create' | 'update' | 'delete' | 'rollback';
  stackId: string;
  rolledBack: boolean;
  isFirstDeploy: boolean;
  /** The CLI reported the failure before CloudFormation finished the operation. */
  stillRunning?: boolean;
  /** The stack a delete left in `DELETE_FAILED`, and the resources AWS could not delete. */
  failedDelete?: { stackName: string; logicalResourceIds: string[] };
}) => {
  const eventsLink = consoleLinks.stackUrl(globalStateManager.region, stackId, 'events');
  if (cfStackAction === 'create' || cfStackAction === 'update') {
    if (rolledBack) {
      return [
        cfStackAction === 'create'
          ? `CloudFormation deletes the new stack. Follow the progress at ${eventsLink}.`
          : `CloudFormation rolls the stack back to the last successful deploy. Follow the progress at ${eventsLink}.`
      ];
    }
    const failedStatus = cfStackAction === 'create' ? 'CREATE_FAILED' : 'UPDATE_FAILED';
    return [
      `${stillRunning ? `CloudFormation is still finishing this operation and then leaves the stack in ${failedStatus}` : `The stack is left in ${failedStatus}`}. Resources that were created or updated stay, so the next deploy does not wait for them again.`,
      `Fix the error and run ${tuiManager.prettyCommand('deploy')} again to continue from here${stillRunning ? ' (it waits for CloudFormation to finish)' : ''}.`,
      isFirstDeploy
        ? `To remove everything this deploy created instead, run ${tuiManager.prettyCommand('delete')}.`
        : // Where Stacktape's access is limited, the last successful deploy can be one from before the limits, and
          // recovering to it would remove role boundaries, which the connection may not do. Deploying again adds them.
          globalStateManager.permissionsBoundaryArn
          ? undefined
          : `To return the whole stack to the last successful deploy instead, run ${tuiManager.prettyCommand('stack recover')}.`
    ].filter((hint): hint is string => Boolean(hint));
  }
  if (cfStackAction === 'delete') {
    if (failedDelete?.logicalResourceIds.length) {
      const { stackName, logicalResourceIds } = failedDelete;
      return [
        `AWS could not delete ${logicalResourceIds.join(', ')}. Fix the cause above and run ${tuiManager.prettyCommand('delete')} again.`,
        `If that keeps failing, delete the stack without ${logicalResourceIds.length > 1 ? 'these resources' : 'this resource'}: aws cloudformation delete-stack --stack-name ${stackName} --region ${globalStateManager.region} --retain-resources ${logicalResourceIds.join(' ')}`,
        `What you leave out stays in your AWS account and can cost money, so delete it in the AWS console afterwards.`
      ];
    }
    return ['If some of the resources failed to delete, you can delete them manually in the AWS console.'];
  }
  return [];
};
