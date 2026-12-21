import type { ServiceLambdaResolver } from '@helper-lambdas/stacktapeServiceLambda/custom-resource-types';
import type { StpServiceCustomResourceProperties } from '@helper-lambdas/stacktapeServiceLambda/custom-resource-types';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { requireValue } from '../../utils';

export const ssmParameterRetrieve: ServiceLambdaResolver<
  StpServiceCustomResourceProperties['ssmParameterRetrieve']
> = async (currentProps, _previousProps, _operation) => {
  const ssmClient = new SSMClient({ region: currentProps.region });
  const param = await ssmClient.send(
    new GetParameterCommand({ Name: currentProps.parameterName, WithDecryption: true })
  );
  const value = requireValue(param.Parameter?.Value, `the value of SSM parameter ${currentProps.parameterName}`);
  if (currentProps.parseAsJson) {
    return { data: { ...JSON.parse(value) } };
  }
  return { data: { value } };
};
