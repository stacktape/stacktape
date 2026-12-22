import type { Intrinsic } from '@stacktape/cloudformation/intrinsics';
import type { ResolvedIamRoleStatement } from '@domain-services/config-manager/resolved-types/shared';
import { awsResourceNames } from '@stacktape/naming/aws-resource-names';
export const getLogGroupPolicyDocumentStatements = (
  logGroupRef: (string | Intrinsic)[],
  withCreateLogGroup: boolean
): ResolvedIamRoleStatement[] => [
  {
    Effect: 'Allow',
    Action: ['logs:PutLogEvents', 'logs:DescribeLogGroups', 'logs:DescribeLogStreams', 'logs:CreateLogStream'].concat(
      withCreateLogGroup ? ['logs:CreateLogGroup'] : []
    ),
    Resource: logGroupRef
  }
];

export const getLambdaLogResourceArnsForPermissions = ({
  lambdaResourceName,
  edgeLambda
}: {
  lambdaResourceName: string;
  edgeLambda?: boolean;
}) => {
  return [
    {
      'Fn::Sub': `arn:\${AWS::Partition}:logs:*:\${AWS::AccountId}:log-group:${awsResourceNames.lambdaLogGroup({
        lambdaAwsResourceName: lambdaResourceName,
        edgeLambda
      })}`
    },
    {
      'Fn::Sub': `arn:\${AWS::Partition}:logs:*:\${AWS::AccountId}:log-group:${awsResourceNames.lambdaLogGroup({
        lambdaAwsResourceName: lambdaResourceName,
        edgeLambda
      })}:*`
    },
    {
      'Fn::Sub': `arn:\${AWS::Partition}:logs:*:\${AWS::AccountId}:log-group:${awsResourceNames.lambdaLogGroup({
        lambdaAwsResourceName: lambdaResourceName,
        edgeLambda
      })}:*:*`
    }
  ];
};
