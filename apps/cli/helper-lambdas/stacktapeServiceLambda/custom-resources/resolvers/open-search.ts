import type { ServiceLambdaResolver } from '@helper-lambdas/stacktapeServiceLambda/custom-resource-types';
import type { StpServiceCustomResourceProperties } from '@helper-lambdas/stacktapeServiceLambda/custom-resource-types';
import type { ResourcePolicy } from '@aws-sdk/client-cloudwatch-logs';
import {
  CloudWatchLogsClient,
  DescribeResourcePoliciesCommand,
  PutResourcePolicyCommand
} from '@aws-sdk/client-cloudwatch-logs';
import { requireValue } from '../../utils';

export const openSearch: ServiceLambdaResolver<StpServiceCustomResourceProperties['openSearch']> = async (
  currentProps,
  previousProps,
  operation,
  _resourceId,
  context
) => {
  console.info(
    `Resolver openSearch, event type: ${operation}\n` +
      `Properties: ${JSON.stringify(currentProps, null, 2)}\n` +
      `Previous properties: ${JSON.stringify(previousProps, null, 2)}\n`
  );

  // check if policy exists, create if not
  if (operation === 'Create') {
    const cloudWatch = new CloudWatchLogsClient({ region: process.env.AWS_REGION });
    const resourcePolicies: ResourcePolicy[] = [];
    let describeResponse = await cloudWatch.send(new DescribeResourcePoliciesCommand({}));
    resourcePolicies.push(...requireValue(describeResponse.resourcePolicies, 'the CloudWatch Logs resource policies'));
    while (describeResponse.nextToken) {
      describeResponse = await cloudWatch.send(
        new DescribeResourcePoliciesCommand({ nextToken: describeResponse.nextToken })
      );
      resourcePolicies.push(
        ...requireValue(describeResponse.resourcePolicies, 'the CloudWatch Logs resource policies')
      );
    }
    const accountId = requireValue(context, 'its Lambda context').invokedFunctionArn.split(':')[4];
    if (
      resourcePolicies?.some((policy) => {
        const policyDocument: PolicyDocument = JSON.parse(
          requireValue(policy.policyDocument, `the document of CloudWatch Logs resource policy ${policy.policyName}`)
        );
        return !policyDocument.Statement.some((statement) => {
          return (
            statement.Effect === 'Allow' &&
            statement.Principal?.Service === 'es.amazonaws.com' &&
            statement.Action?.includes('logs:PutLogEvents') &&
            statement.Action?.includes('logs:CreateLogStream') &&
            statement.Resource?.includes(`${accountId}:log-group:/stp/*`)
          );
        });
      })
    ) {
      console.info('Stacktape resource policy for OpenSearch for this account and region not found, adding...');
      const putCommand = new PutResourcePolicyCommand({
        policyName: 'StpOpenSearchLogPolicy',
        policyDocument: JSON.stringify(
          openSearchResourcePolicyDocument({
            accountId
          })
        )
      });
      const putResponse = await cloudWatch.send(putCommand);
      console.info('Stacktape resource policy for OpenSearch added:', JSON.stringify(putResponse));
    }
  }
  return { data: { res: 'ok' } };
};

type PolicyDocument = {
  Version: string;
  Statement: {
    Effect: string;
    Principal: {
      Service: string;
    };
    Action: string[];
    Resource: string[];
  }[];
};

const openSearchResourcePolicyDocument = ({ accountId }: { accountId: string }): PolicyDocument => ({
  Version: '2012-10-17',
  Statement: [
    {
      Effect: 'Allow',
      Principal: {
        Service: 'es.amazonaws.com'
      },
      Action: ['logs:PutLogEvents', 'logs:CreateLogStream'],
      Resource: [`arn:aws:logs:*:${accountId}:log-group:/stp/*`]
    }
  ]
});
